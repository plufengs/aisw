package provider

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/plufengs/aisw/internal/fsutil"
)

// Agy is the Antigravity CLI (`agy`).
//
// Login state lives in ~/.gemini/antigravity-cli:
//
//	antigravity-oauth-token          legacy sign-in
//	antigravity-oauth-token-unified  "unified" sign-in (agy >= 1.6 default)
//
// agy reads the unified slot only while ~/.gemini/antigravity-unified-session
// exists, and then ignores the legacy slot, so that marker must follow the
// active account. AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 disables the unified slot
// entirely and is therefore always removed.
type Agy struct{}

const (
	agySlotLegacy  = "antigravity-oauth-token"
	agySlotUnified = "antigravity-oauth-token-unified"
	agyMarker      = "antigravity-unified-session"
	agyKeyringNote = "antigravity-keyring-unavailable"
)

func (Agy) ID() string        { return "agy" }
func (Agy) Aliases() []string { return []string{"antigravity", "gemini"} }
func (Agy) Title() string     { return "Antigravity CLI" }
func (Agy) Binary() string    { return binaryPath("agy", "agy") }
func (Agy) Slots() []string   { return []string{agySlotLegacy, agySlotUnified} }

func agyAppDir(root string) string { return filepath.Join(root, ".gemini", "antigravity-cli") }

func (Agy) LiveEnv() (Env, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Env{}, err
	}
	return Env{
		Root:  home,
		Live:  true,
		Unset: []string{"AGY_CLI_FORCE_FILE_TOKEN_STORAGE"},
	}, nil
}

// NewSandbox builds a throwaway HOME. The OS keyring is per user, not per HOME,
// so agy in a sandbox could otherwise read (or overwrite!) the live account's
// keyring token. agy itself skips the keyring for an hour after recording a
// keyring timeout; writing that record inside the sandbox keeps the sandbox on
// file storage only. The user's real agy state is never touched.
func (Agy) NewSandbox(root string) (Env, error) {
	note := filepath.Join(agyAppDir(root), "cache", agyKeyringNote)
	if err := fsutil.WriteFileAtomic(note, []byte(time.Now().UTC().Format("2006-01-02T15:04:05Z")), 0o600); err != nil {
		return Env{}, err
	}
	return Env{
		Root: root,
		Set: map[string]string{
			"HOME":                        root,
			"USERPROFILE":                 root, // Windows
			"AGY_CLI_DISABLE_AUTO_UPDATE": "1",
		},
		Unset: []string{"AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"},
	}, nil
}

func (Agy) SlotPath(env Env, slot string) string { return filepath.Join(agyAppDir(env.Root), slot) }

func (Agy) Finalize(env Env, present map[string]bool) error {
	marker := filepath.Join(env.Root, ".gemini", agyMarker)
	if present[agySlotUnified] {
		return fsutil.Touch(marker)
	}
	return fsutil.RemoveIfExists(marker)
}

// ReadLive reads the live agy credentials. On macOS, agy stores tokens in
// Keychain (`gemini` / `antigravity` or `antigravity-unified`) and prefers
// Keychain over files, so Keychain items overlay any file-based slots.
func (a Agy) ReadLive(env Env) (map[string][]byte, error) {
	c := map[string][]byte{}
	for _, sl := range a.Slots() {
		b, ok, err := fsutil.ReadIfExists(a.SlotPath(env, sl))
		if err != nil {
			return nil, err
		}
		if ok {
			c[sl] = b
		}
	}
	if useMacKeychain() {
		for _, sl := range a.Slots() {
			if acct, ok := agyKeychainAccounts[sl]; ok {
				b, found, err := keychainGet(agyKeychainService, acct)
				if err != nil {
					return nil, err
				}
				if found {
					c[sl] = b
				}
			}
		}
	}
	return c, nil
}

// WriteLive writes target credentials to the live environment. On macOS this
// updates both the local files and macOS Keychain (and removes absent slots
// from both) before syncing the unified-session marker.
func (a Agy) WriteLive(env Env, creds map[string][]byte) error {
	present := map[string]bool{}
	for _, sl := range a.Slots() {
		p := a.SlotPath(env, sl)
		if b, ok := creds[sl]; ok {
			present[sl] = true
			if err := fsutil.WriteFileAtomic(p, b, 0o600); err != nil {
				return err
			}
			if useMacKeychain() {
				if acct, ok := agyKeychainAccounts[sl]; ok {
					if err := keychainSet(agyKeychainService, acct, b); err != nil {
						return err
					}
				}
			}
		} else {
			if err := fsutil.RemoveIfExists(p); err != nil {
				return err
			}
			if useMacKeychain() {
				if acct, ok := agyKeychainAccounts[sl]; ok {
					if err := keychainDelete(agyKeychainService, acct); err != nil {
						return err
					}
				}
			}
		}
	}
	return a.Finalize(env, present)
}

var emailRE = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)

func agyEmail(b []byte) string {
	var m struct {
		Email string `json:"id_token_email"`
	}
	if json.Unmarshal(b, &m) == nil && m.Email != "" {
		return m.Email
	}
	return emailRE.FindString(string(b))
}

func (Agy) Identify(creds map[string][]byte) Identity {
	var id Identity
	var kinds []string
	if b, ok := creds[agySlotLegacy]; ok {
		id.Email = agyEmail(b)
		kinds = append(kinds, "legacy")
	}
	if b, ok := creds[agySlotUnified]; ok {
		if e := agyEmail(b); e != "" { // unified wins: it is what agy reads
			id.Email = e
		}
		kinds = append(kinds, "unified")
	}
	id.Kind = strings.Join(kinds, "+")
	return id
}

func (Agy) LoginArgs(extra []string) []string { return extra }
func (Agy) LoginHint() string {
	return "Sign in with the new account in the agy UI, wait until the account is shown, then exit with /exit."
}

func (a Agy) QueryUsage(ctx context.Context, env Env) (Usage, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	out, errOut, err := runCapture(ctx, env, a.Binary(), "usage")
	all := strings.TrimSpace(out + "\n" + errOut)
	if strings.Contains(all, "Please sign in") {
		return Usage{}, fmt.Errorf("agy reports not signed in (token missing, revoked or expired): %s", firstLine(all))
	}
	u := Usage{}
	for _, line := range strings.Split(out, "\n") {
		cols := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(cols) < 3 {
			continue
		}
		w := Window{Group: strings.TrimSpace(cols[0]), Label: strings.TrimSpace(cols[1])}
		if v, e := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(cols[2]), "%"), 64); e == nil {
			w.RemainingPercent = pct(v)
		}
		if len(cols) > 3 {
			w.ResetsAt = strings.TrimSpace(cols[3])
		}
		u.Windows = append(u.Windows, w)
	}
	if err != nil && len(u.Windows) == 0 {
		return Usage{}, fmt.Errorf("agy usage failed: %v: %s", err, firstLine(all))
	}
	if len(u.Windows) == 0 {
		return Usage{}, fmt.Errorf("agy usage returned no quota rows: %s", firstLine(all))
	}
	return u, nil
}

// QueryPlan queries the account's subscription tier (e.g. "Google AI Pro",
// "Google AI Ultra") via the official `agy acp` stdio JSON-RPC server
// (initialize -> session/new -> session/close). No model turn is executed.
func (a Agy) QueryPlan(ctx context.Context, env Env) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, a.Binary(), "acp")
	cmd.Env = env.Environ()
	cmd.Dir = os.TempDir()
	cmd.WaitDelay = 5 * time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return "", err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		return "", err
	}
	defer func() {
		stdin.Close()
		t := time.AfterFunc(5*time.Second, func() { _ = cmd.Process.Kill() })
		_, _ = io.Copy(io.Discard, stdout)
		_ = cmd.Wait()
		t.Stop()
	}()
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	call := func(id int, method string, params any) (json.RawMessage, error) {
		b, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  method,
			"params":  params,
		})
		if _, err := stdin.Write(append(b, '\n')); err != nil {
			return nil, err
		}
		for sc.Scan() {
			var msg struct {
				ID     *int            `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  *struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(sc.Bytes(), &msg) != nil || msg.ID == nil || *msg.ID != id {
				continue
			}
			if msg.Error != nil {
				return nil, fmt.Errorf("%s: %s", method, msg.Error.Message)
			}
			return msg.Result, nil
		}
		if err := sc.Err(); err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("%s: agy acp exited without a response", method)
	}
	if _, err := call(1, "initialize", map[string]any{
		"protocolVersion":    1,
		"clientCapabilities": map[string]any{},
	}); err != nil {
		return "", err
	}
	raw, err := call(2, "session/new", map[string]any{
		"cwd":        os.TempDir(),
		"mcpServers": []any{},
	})
	if err != nil {
		return "", err
	}
	var sess struct {
		SessionID string `json:"sessionId"`
		Meta      struct {
			Antigravity struct {
				Tier struct {
					Name string `json:"name"`
				} `json:"tier"`
			} `json:"antigravity"`
		} `json:"_meta"`
	}
	if err := json.Unmarshal(raw, &sess); err != nil {
		return "", err
	}
	if sess.SessionID != "" {
		_, _ = call(3, "session/close", map[string]any{"sessionId": sess.SessionID})
		// Remove the empty zero-turn probe DB we just created (strictly by exact session ID).
		if !strings.ContainsAny(sess.SessionID, `/\`) && !strings.Contains(sess.SessionID, "..") {
			base := filepath.Join(agyAppDir(env.Root), "conversations", sess.SessionID+".db")
			for _, suffix := range []string{"", "-wal", "-shm"} {
				_ = fsutil.RemoveIfExists(base + suffix)
			}
		}
	}
	return strings.TrimSpace(sess.Meta.Antigravity.Tier.Name), nil
}

func (Agy) LogDirs(env Env) []string { return []string{filepath.Join(agyAppDir(env.Root), "log")} }

func (a Agy) Check(env Env) []string {
	var w []string
	if _, err := exec.LookPath(a.Binary()); err != nil {
		w = append(w, "agy not found in PATH")
	}
	creds, err := a.ReadLive(env)
	if err != nil {
		w = append(w, err.Error())
		return w
	}
	_, hasU := creds[agySlotUnified]
	_, hasL := creds[agySlotLegacy]
	_, marker, _ := fsutil.ReadIfExists(filepath.Join(env.Root, ".gemini", agyMarker))
	switch {
	case hasU && !marker:
		w = append(w, "unified token present but ~/.gemini/"+agyMarker+" missing: agy will ignore it (fix: aisw agy use <name>)")
	case marker && !hasU && hasL:
		w = append(w, "~/.gemini/"+agyMarker+" present but only a legacy token exists: agy will report not signed in (fix: aisw agy use <name>)")
	}
	return w
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 300 {
		s = s[:300] + "..."
	}
	return s
}
