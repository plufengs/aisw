package provider

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/plufengs/aisw/internal/fsutil"
)

// Codex is the OpenAI Codex CLI (`codex`). Its login lives in
// $CODEX_HOME/auth.json (default ~/.codex). CODEX_HOME is the official way to
// point codex at another home, so sandboxes only set that variable.
//
// Quota is read through the official `codex app-server` (stdio JSON-RPC:
// account/read + account/rateLimits/read), the same API the Codex IDE
// extension uses. aisw never contacts OpenAI itself.
type Codex struct{}

const codexSlot = "auth.json"

func (Codex) ID() string        { return "codex" }
func (Codex) Aliases() []string { return []string{"openai", "chatgpt"} }
func (Codex) Title() string     { return "OpenAI Codex CLI" }
func (Codex) Binary() string    { return binaryPath("codex", "codex") }
func (Codex) Slots() []string   { return []string{codexSlot} }

func (Codex) LiveEnv() (Env, error) {
	if v := os.Getenv("CODEX_HOME"); v != "" {
		return Env{Root: v, Live: true}, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return Env{}, err
	}
	return Env{Root: filepath.Join(home, ".codex"), Live: true}, nil
}

// NewSandbox creates a minimal CODEX_HOME. The user's config.toml is NOT
// copied (it could start MCP servers or hooks); the sandbox config only pins
// credential storage to auth.json so nothing goes to the shared OS keyring.
func (Codex) NewSandbox(root string) (Env, error) {
	cfg := "# written by aisw: isolated home, file-based credentials only\ncli_auth_credentials_store = \"file\"\n"
	if err := fsutil.WriteFileAtomic(filepath.Join(root, "config.toml"), []byte(cfg), 0o600); err != nil {
		return Env{}, err
	}
	return Env{Root: root, Set: map[string]string{"CODEX_HOME": root}}, nil
}

func (Codex) SlotPath(env Env, slot string) string { return filepath.Join(env.Root, slot) }
func (Codex) Finalize(Env, map[string]bool) error  { return nil }
func (Codex) LoginArgs(extra []string) []string    { return append([]string{"login"}, extra...) }
func (Codex) LogDirs(env Env) []string             { return []string{filepath.Join(env.Root, "log")} }
func (Codex) LoginHint() string {
	return "Complete the official `codex login` flow in the browser (on a headless/remote machine pass: -- --device-auth)."
}

type codexAuth struct {
	AuthMode string  `json:"auth_mode"`
	APIKey   *string `json:"OPENAI_API_KEY"`
	Tokens   *struct {
		IDToken   string `json:"id_token"`
		AccountID string `json:"account_id"`
	} `json:"tokens"`
}

// jwtClaims decodes a JWT payload locally (no signature check needed: we only
// label accounts, never trust the claims for anything security-relevant).
func jwtClaims(tok string) map[string]any {
	parts := strings.Split(tok, ".")
	if len(parts) < 2 {
		return nil
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return nil
	}
	var m map[string]any
	if json.Unmarshal(b, &m) != nil {
		return nil
	}
	return m
}

func (Codex) Identify(creds map[string][]byte) Identity {
	b, ok := creds[codexSlot]
	if !ok {
		return Identity{}
	}
	var a codexAuth
	if json.Unmarshal(b, &a) != nil {
		return Identity{Kind: "unknown"}
	}
	id := Identity{Kind: a.AuthMode}
	if a.Tokens != nil {
		id.AccountID = a.Tokens.AccountID
		if c := jwtClaims(a.Tokens.IDToken); c != nil {
			if e, _ := c["email"].(string); e != "" {
				id.Email = e
			}
			if auth, _ := c["https://api.openai.com/auth"].(map[string]any); auth != nil {
				if v, _ := auth["chatgpt_account_id"].(string); v != "" && id.AccountID == "" {
					id.AccountID = v
				}
				if v, _ := auth["chatgpt_plan_type"].(string); v != "" {
					id.Plan = v
				}
			}
		}
	}
	if id.Email == "" && id.AccountID == "" && a.APIKey != nil && *a.APIKey != "" {
		sum := sha256.Sum256([]byte(*a.APIKey))
		id.AccountID = "apikey:" + hex.EncodeToString(sum[:])[:12]
		if id.Kind == "" {
			id.Kind = "apikey"
		}
	}
	return id
}

// ---- app-server JSON-RPC client (stdio, one JSON object per line) ----

type rpcMsg struct {
	ID     *int            `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

type rpcClient struct {
	in  io.Writer
	out *bufio.Scanner
}

func (c *rpcClient) send(id int, method string, params any) error {
	m := map[string]any{"method": method}
	if id > 0 {
		m["id"] = id
	}
	if params != nil {
		m["params"] = params
	}
	b, _ := json.Marshal(m)
	_, err := c.in.Write(append(b, '\n'))
	return err
}

func (c *rpcClient) call(id int, method string, params any, into any) error {
	if err := c.send(id, method, params); err != nil {
		return err
	}
	for c.out.Scan() {
		var m rpcMsg
		if json.Unmarshal(c.out.Bytes(), &m) != nil || m.ID == nil || *m.ID != id {
			continue // notifications and unrelated lines
		}
		if m.Error != nil {
			return fmt.Errorf("%s: %s", method, m.Error.Message)
		}
		if into != nil {
			return json.Unmarshal(m.Result, into)
		}
		return nil
	}
	if err := c.out.Err(); err != nil {
		return err
	}
	return fmt.Errorf("%s: codex app-server exited without a response", method)
}

type codexWindow struct {
	UsedPercent        float64 `json:"usedPercent"`
	WindowDurationMins *int64  `json:"windowDurationMins"`
	ResetsAt           *int64  `json:"resetsAt"`
}

type codexLimits struct {
	LimitID   string       `json:"limitId"`
	LimitName *string      `json:"limitName"`
	Primary   *codexWindow `json:"primary"`
	Secondary *codexWindow `json:"secondary"`
	Credits   *struct {
		HasCredits bool    `json:"hasCredits"`
		Unlimited  bool    `json:"unlimited"`
		Balance    *string `json:"balance"`
	} `json:"credits"`
	PlanType             *string `json:"planType"`
	RateLimitReachedType *string `json:"rateLimitReachedType"`
}

func windowLabel(w *codexWindow, fallback string) string {
	if w.WindowDurationMins == nil {
		return fallback + " limit remaining"
	}
	m := *w.WindowDurationMins
	switch {
	case m == 10080:
		return "Weekly limit remaining"
	case m%1440 == 0:
		return fmt.Sprintf("%dd limit remaining", m/1440)
	case m%60 == 0:
		return fmt.Sprintf("%dh limit remaining", m/60)
	default:
		return fmt.Sprintf("%dm limit remaining", m)
	}
}

func (c Codex) QueryUsage(ctx context.Context, env Env) (Usage, error) {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.Binary(), "app-server")
	cmd.Env = env.Environ()
	cmd.Dir = os.TempDir()
	cmd.WaitDelay = 5 * time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return Usage{}, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return Usage{}, err
	}
	var stderr strings.Builder
	cmd.Stderr = &limitedWriter{w: &stderr, n: 4096}
	if err := cmd.Start(); err != nil {
		return Usage{}, err
	}
	defer func() {
		// Graceful shutdown: EOF on stdin makes app-server exit on its own, so a
		// token refresh in flight is written completely. Kill only as a fallback.
		stdin.Close()
		t := time.AfterFunc(10*time.Second, func() { _ = cmd.Process.Kill() })
		_, _ = io.Copy(io.Discard, stdout)
		_ = cmd.Wait()
		t.Stop()
	}()
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, 64*1024), 32*1024*1024)
	rpc := &rpcClient{in: stdin, out: sc}

	wrap := func(err error) error {
		if ctx.Err() == context.DeadlineExceeded {
			err = errors.New("codex app-server timed out")
		}
		if s := firstLine(stderr.String()); s != "" {
			return fmt.Errorf("%v (stderr: %s)", err, s)
		}
		return err
	}
	if err := rpc.call(1, "initialize", map[string]any{
		"clientInfo": map[string]any{"name": "aisw", "title": "aisw account switcher", "version": "0"},
	}, nil); err != nil {
		return Usage{}, wrap(err)
	}
	if err := rpc.send(0, "initialized", nil); err != nil {
		return Usage{}, wrap(err)
	}
	var acct struct {
		Account *struct {
			Type     string  `json:"type"`
			Email    *string `json:"email"`
			PlanType *string `json:"planType"`
		} `json:"account"`
	}
	if err := rpc.call(2, "account/read", map[string]any{"refreshToken": false}, &acct); err != nil {
		return Usage{}, wrap(err)
	}
	if acct.Account == nil {
		return Usage{}, errors.New("codex reports not signed in (auth.json missing, revoked or expired)")
	}
	u := Usage{}
	if acct.Account.Email != nil {
		u.Email = *acct.Account.Email
	}
	if acct.Account.PlanType != nil {
		u.Plan = *acct.Account.PlanType
	}
	if acct.Account.Type != "chatgpt" {
		u.Notes = append(u.Notes, "account type "+acct.Account.Type+": no subscription quota windows")
		return u, nil
	}
	var rl struct {
		RateLimits          *codexLimits           `json:"rateLimits"`
		RateLimitsByLimitID map[string]codexLimits `json:"rateLimitsByLimitId"`
	}
	if err := rpc.call(3, "account/rateLimits/read", nil, &rl); err != nil {
		return Usage{}, wrap(err)
	}
	var all []codexLimits
	if len(rl.RateLimitsByLimitID) > 0 {
		if v, ok := rl.RateLimitsByLimitID["codex"]; ok {
			all = append(all, v)
		}
		for k, v := range rl.RateLimitsByLimitID {
			if k != "codex" {
				all = append(all, v)
			}
		}
	} else if rl.RateLimits != nil {
		all = append(all, *rl.RateLimits)
	}
	for _, l := range all {
		group := "Codex"
		if l.LimitName != nil && *l.LimitName != "" {
			group = *l.LimitName
		} else if l.LimitID != "" && l.LimitID != "codex" {
			group = l.LimitID
		}
		for _, pw := range []struct {
			w  *codexWindow
			fb string
		}{{l.Primary, "Primary"}, {l.Secondary, "Secondary"}} {
			if pw.w == nil {
				continue
			}
			win := Window{Group: group, Label: windowLabel(pw.w, pw.fb),
				RemainingPercent: pct(math.Max(0, 100-pw.w.UsedPercent))}
			if pw.w.ResetsAt != nil {
				win.ResetsAt = time.Unix(*pw.w.ResetsAt, 0).UTC().Format(time.RFC3339)
			}
			u.Windows = append(u.Windows, win)
		}
		if l.Credits != nil && l.LimitID == "codex" {
			switch {
			case l.Credits.Unlimited:
				u.Notes = append(u.Notes, "credits: unlimited")
			case l.Credits.HasCredits && l.Credits.Balance != nil:
				u.Notes = append(u.Notes, "credits balance: "+*l.Credits.Balance)
			}
		}
		if l.RateLimitReachedType != nil && *l.RateLimitReachedType != "" {
			u.Notes = append(u.Notes, group+": "+*l.RateLimitReachedType)
		}
	}
	return u, nil
}

var credStoreRE = regexp.MustCompile(`(?m)^\s*cli_auth_credentials_store\s*=\s*"([a-z]+)"`)

func (c Codex) Check(env Env) []string {
	var w []string
	if _, err := exec.LookPath(c.Binary()); err != nil {
		w = append(w, "codex not found in PATH")
	}
	cfg, _, _ := fsutil.ReadIfExists(filepath.Join(env.Root, "config.toml"))
	mode := ""
	if m := credStoreRE.FindSubmatch(cfg); m != nil {
		mode = string(m[1])
	}
	_, hasAuth, _ := fsutil.ReadIfExists(c.SlotPath(env, codexSlot))
	switch {
	case strings.HasPrefix(mode, "keyring"):
		w = append(w, `live codex uses cli_auth_credentials_store = "keyring": aisw switches auth.json and cannot take effect; set it to "file"`)
	case mode == "auto" && !hasAuth:
		w = append(w, `live codex uses cli_auth_credentials_store = "auto" and has no auth.json (credential likely in the OS keyring); set it to "file" for aisw`)
	case runtime.GOOS == "darwin" && mode != "file" && !hasAuth:
		if exec.Command("security", "find-generic-password", "-s", "Codex Auth").Run() == nil {
			w = append(w, `live codex login is stored in macOS Keychain (no auth.json): add cli_auth_credentials_store = "file" to ~/.codex/config.toml and re-login so aisw can manage it`)
		}
	}
	return w
}

type limitedWriter struct {
	w io.Writer
	n int
}

func (l *limitedWriter) Write(p []byte) (int, error) {
	if l.n > 0 {
		k := min(len(p), l.n)
		l.w.Write(p[:k])
		l.n -= k
	}
	return len(p), nil
}
