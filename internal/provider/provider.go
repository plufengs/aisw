// Package provider describes how each official CLI stores its login and how to
// run it against an isolated home. Providers never call vendor APIs directly:
// every network interaction goes through the vendor's own binary.
package provider

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strings"
	"time"
)

// Env is where an official CLI runs: either the user's live home or a
// throwaway sandbox home holding exactly one account's credentials.
type Env struct {
	Root  string            // provider-specific root (agy: a HOME; codex: a CODEX_HOME)
	Live  bool              // true = the user's real environment
	Set   map[string]string // environment overrides
	Unset []string          // environment variables removed
}

// Environ builds the child process environment.
func (e Env) Environ() []string {
	drop := map[string]bool{}
	for _, k := range e.Unset {
		drop[k] = true
	}
	for k := range e.Set {
		drop[k] = true
	}
	var out []string
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if !drop[k] {
			out = append(out, kv)
		}
	}
	keys := make([]string, 0, len(e.Set))
	for k := range e.Set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		out = append(out, k+"="+e.Set[k])
	}
	return out
}

// Identity is what we can tell about an account from its local credential
// files alone (no network).
type Identity struct {
	Email     string `json:"email,omitempty"`
	AccountID string `json:"account_id,omitempty"`
	Kind      string `json:"kind,omitempty"` // e.g. legacy/unified, chatgpt/apikey
	Plan      string `json:"plan,omitempty"`
}

// Key identifies the same account across saved and live credentials.
func (i Identity) Key() string {
	if i.Email == "" && i.AccountID == "" {
		return ""
	}
	return strings.ToLower(i.Email) + "|" + i.AccountID
}

// Window is one quota window reported by the official CLI.
type Window struct {
	Group            string   `json:"group"`
	Label            string   `json:"label"`
	RemainingPercent *float64 `json:"remaining_percent,omitempty"`
	ResetsAt         string   `json:"resets_at,omitempty"`
}

// Usage is the normalized quota of one account.
type Usage struct {
	Email   string   `json:"email,omitempty"`
	Plan    string   `json:"plan,omitempty"`
	Windows []Window `json:"windows"`
	Notes   []string `json:"notes,omitempty"`
}

type Provider interface {
	ID() string
	Aliases() []string
	Title() string
	Binary() string
	// Slots are the credential file names the official CLI uses.
	Slots() []string
	LiveEnv() (Env, error)
	// NewSandbox prepares an empty isolated home under root.
	NewSandbox(root string) (Env, error)
	SlotPath(env Env, slot string) string
	// Finalize adjusts derived state after credentials were placed in env
	// (e.g. Antigravity's unified-session marker).
	Finalize(env Env, present map[string]bool) error
	Identify(creds map[string][]byte) Identity
	// LoginArgs are the official CLI arguments for an interactive sign-in.
	LoginArgs(extra []string) []string
	LoginHint() string
	QueryUsage(ctx context.Context, env Env) (Usage, error)
	// LogDirs are the official CLI's log directories inside env (diagnostics).
	LogDirs(env Env) []string
	// Check returns warnings about the live setup (doctor).
	Check(env Env) []string
}

// LiveStore may be implemented by providers whose live credentials can reside
// outside plain files (for example macOS Keychain). Sandboxes always use files.
type LiveStore interface {
	ReadLive(env Env) (map[string][]byte, error)
	WriteLive(env Env, creds map[string][]byte) error
}

// PlanQuerier may be implemented by providers whose subscription tier is
// queried via the official CLI rather than present in local credential files.
type PlanQuerier interface {
	QueryPlan(ctx context.Context, env Env) (string, error)
}

var registry = []Provider{Agy{}, Codex{}}

func All() []Provider { return registry }

// Lookup resolves a provider by id or alias.
func Lookup(name string) (Provider, bool) {
	n := strings.ToLower(name)
	for _, p := range registry {
		if p.ID() == n {
			return p, true
		}
		for _, a := range p.Aliases() {
			if a == n {
				return p, true
			}
		}
	}
	return nil, false
}

// binaryPath honours AISW_<ID>_BIN (e.g. AISW_AGY_BIN) for tests/custom installs.
func binaryPath(id, def string) string {
	if v := os.Getenv("AISW_" + strings.ToUpper(id) + "_BIN"); v != "" {
		return v
	}
	return def
}

// runCapture runs the official CLI non-interactively in env.
func runCapture(ctx context.Context, env Env, bin string, args ...string) (stdout, stderr string, err error) {
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = env.Environ()
	cmd.Dir = os.TempDir()
	var o, e bytes.Buffer
	cmd.Stdout, cmd.Stderr = &o, &e
	cmd.WaitDelay = 5 * time.Second
	err = cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		err = fmt.Errorf("%s timed out", bin)
	}
	return o.String(), e.String(), err
}

func pct(v float64) *float64 { return &v }
