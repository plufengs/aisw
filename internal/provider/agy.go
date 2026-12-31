package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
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

func (Agy) LogDirs(env Env) []string { return []string{filepath.Join(agyAppDir(env.Root), "log")} }

func (a Agy) Check(env Env) []string {
	var w []string
	if _, err := exec.LookPath(a.Binary()); err != nil {
		w = append(w, "agy not found in PATH")
	}
	_, hasU, _ := fsutil.ReadIfExists(a.SlotPath(env, agySlotUnified))
	_, hasL, _ := fsutil.ReadIfExists(a.SlotPath(env, agySlotLegacy))
	_, marker, _ := fsutil.ReadIfExists(filepath.Join(env.Root, ".gemini", agyMarker))
	switch {
	case hasU && !marker:
		w = append(w, "unified token present but ~/.gemini/"+agyMarker+" missing: agy will ignore it (fix: aisw agy use <name>)")
	case marker && !hasU && hasL:
		w = append(w, "~/.gemini/"+agyMarker+" present but only a legacy token exists: agy will report not signed in (fix: aisw agy use <name>)")
	}
	if runtime.GOOS == "darwin" {
		if exec.Command("security", "find-generic-password", "-s", "gemini", "-a", "antigravity").Run() == nil {
			w = append(w, "agy credential found in macOS Keychain: live agy may prefer it over files, so `aisw agy use` might not take effect")
		}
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
