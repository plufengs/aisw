// Package core implements account operations on top of a provider and the
// store. Design rules (see docs/design.md):
//
//   - The official CLI is the only thing that talks to the vendor.
//   - One account's credentials live in exactly one active place at a time:
//     the live home OR its saved copy, which is synced back before anything
//     overwrites it. This matters for OpenAI, whose refresh tokens rotate:
//     using a stale copy can invalidate the whole login.
//   - Sandboxes are throwaway homes holding exactly one account.
package core

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/plufengs/aisw/internal/fsutil"
	"github.com/plufengs/aisw/internal/provider"
	"github.com/plufengs/aisw/internal/store"
)

type Manager struct {
	Store store.Store
	P     provider.Provider
	Log   io.Writer // human-readable progress (stderr)
}

type Account struct {
	Provider string   `json:"provider"`
	Name     string   `json:"name"`
	Active   bool     `json:"active"`
	Slots    []string `json:"slots"`
	provider.Identity
}

type UsageResult struct {
	Provider string `json:"provider"`
	Name     string `json:"name"`
	Active   bool   `json:"active"`
	provider.Usage
	Error string `json:"error,omitempty"`
}

func (m *Manager) logf(format string, a ...any) {
	if m.Log != nil {
		fmt.Fprintf(m.Log, format+"\n", a...)
	}
}

func (m *Manager) id() string { return m.P.ID() }

func (m *Manager) readEnv(env provider.Env) (store.Creds, error) {
	if env.Live {
		if ls, ok := m.P.(provider.LiveStore); ok {
			raw, err := ls.ReadLive(env)
			if err != nil {
				return nil, err
			}
			return store.Creds(raw), nil
		}
	}
	c := store.Creds{}
	for _, sl := range m.P.Slots() {
		b, err := os.ReadFile(m.P.SlotPath(env, sl))
		if err == nil {
			c[sl] = b
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	return c, nil
}

// writeEnv places exactly creds into env (absent slots removed) and lets the
// provider fix derived state.
func (m *Manager) writeEnv(env provider.Env, c store.Creds) error {
	if env.Live {
		if ls, ok := m.P.(provider.LiveStore); ok {
			return ls.WriteLive(env, map[string][]byte(c))
		}
	}
	present := map[string]bool{}
	for _, sl := range m.P.Slots() {
		p := m.P.SlotPath(env, sl)
		if b, ok := c[sl]; ok {
			present[sl] = true
			if err := fsutil.WriteFileAtomic(p, b, 0o600); err != nil {
				return err
			}
		} else if err := fsutil.RemoveIfExists(p); err != nil {
			return err
		}
	}
	return m.P.Finalize(env, present)
}

func (m *Manager) account(name string, c store.Creds, liveKey string) Account {
	id := m.P.Identify(c)
	if id.Plan == "" && name != "" {
		if meta, err := m.Store.ReadMeta(m.id(), name); err == nil && meta.Plan != "" {
			id.Plan = meta.Plan
		}
	}
	return Account{Provider: m.id(), Name: name, Identity: id, Slots: c.SlotNames(),
		Active: liveKey != "" && id.Key() == liveKey}
}

// live returns the live env, its credentials and their identity key.
func (m *Manager) live() (provider.Env, store.Creds, string, error) {
	env, err := m.P.LiveEnv()
	if err != nil {
		return env, nil, "", err
	}
	c, err := m.readEnv(env)
	if err != nil {
		return env, nil, "", err
	}
	key := ""
	if len(c) > 0 {
		key = m.P.Identify(c).Key()
	}
	return env, c, key, nil
}

// matchSaved finds the saved account holding the same identity as c.
// Ambiguous matches prefer the one with the same slot layout.
func (m *Manager) matchSaved(c store.Creds) (string, error) {
	key := m.P.Identify(c).Key()
	if key == "" {
		return "", nil
	}
	names, err := m.Store.Names(m.id())
	if err != nil {
		return "", err
	}
	var hits []string
	for _, n := range names {
		sc, err := m.Store.ReadCreds(m.id(), n, m.P.Slots())
		if err != nil {
			return "", err
		}
		if m.P.Identify(sc).Key() == key {
			if fmt.Sprint(sc.SlotNames()) == fmt.Sprint(c.SlotNames()) {
				return n, nil
			}
			hits = append(hits, n)
		}
	}
	if len(hits) == 1 {
		return hits[0], nil
	}
	return "", nil
}

var nonNameCharsRE = regexp.MustCompile(`[^a-z0-9._-]+`)

// suggestName picks a valid, unused account name from an identity (email local
// part, falling back to kind or "default"), matching the Paseo add-account wizard.
func suggestName(id provider.Identity, taken map[string]bool) string {
	raw := id.Email
	if i := strings.IndexByte(raw, '@'); i >= 0 {
		raw = raw[:i]
	}
	clean := func(s string) string {
		s = strings.ToLower(strings.TrimSpace(s))
		s = nonNameCharsRE.ReplaceAllString(s, "-")
		s = strings.TrimFunc(s, func(r rune) bool {
			return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'))
		})
		if len(s) > 56 {
			s = s[:56]
		}
		return s
	}
	base := clean(raw)
	if base == "" {
		base = clean(id.Kind)
	}
	if base == "" {
		base = "default"
	}
	if !taken[base] && store.ValidateName(base) == nil {
		return base
	}
	for n := 2; ; n++ {
		cand := base + "-" + strconv.Itoa(n)
		if !taken[cand] && store.ValidateName(cand) == nil {
			return cand
		}
	}
}

// syncLive copies refreshed live credentials back into their saved account.
// If the live login is identifiable, not yet in the store, and was not
// explicitly removed by the user, it is automatically adopted under a default
// name so existing logins work out of the box.
// Returns the name of the saved account that is live ("" if none).
func (m *Manager) syncLive() (string, error) {
	_, lc, key, err := m.live()
	if err != nil || len(lc) == 0 {
		return "", err
	}
	name, err := m.matchSaved(lc)
	if err != nil {
		return "", err
	}
	if name != "" {
		sc, err := m.Store.ReadCreds(m.id(), name, m.P.Slots())
		if err != nil {
			return "", err
		}
		if !sc.Equal(lc) {
			if err := m.Store.WriteCreds(m.id(), name, m.P.Slots(), lc); err != nil {
				return "", err
			}
		}
		return name, nil
	}
	if key == "" {
		return "", nil
	}
	dismissed, err := m.Store.IsDismissed(m.id(), key)
	if err != nil || dismissed {
		return "", err
	}
	names, err := m.Store.Names(m.id())
	if err != nil {
		return "", err
	}
	taken := make(map[string]bool, len(names))
	for _, n := range names {
		taken[n] = true
	}
	autoName := suggestName(m.P.Identify(lc), taken)
	if err := m.Store.WriteCreds(m.id(), autoName, m.P.Slots(), lc); err != nil {
		return "", err
	}
	return autoName, nil
}

func (m *Manager) lock() (func(), error) { return m.Store.Lock(m.id()) }

// List returns saved accounts, marking the live one.
func (m *Manager) List() ([]Account, error) {
	unlock, err := m.lock()
	if err != nil {
		return nil, err
	}
	defer unlock()
	if _, err := m.syncLive(); err != nil {
		return nil, err
	}
	_, _, key, err := m.live()
	if err != nil {
		return nil, err
	}
	names, err := m.Store.Names(m.id())
	if err != nil {
		return nil, err
	}
	out := []Account{}
	for _, n := range names {
		c, err := m.Store.ReadCreds(m.id(), n, m.P.Slots())
		if err != nil {
			return nil, err
		}
		out = append(out, m.account(n, c, key))
	}
	return out, nil
}

// Current describes the live login, saved or not.
func (m *Manager) Current() (*Account, error) {
	unlock, err := m.lock()
	if err != nil {
		return nil, err
	}
	defer unlock()
	name, err := m.syncLive()
	if err != nil {
		return nil, err
	}
	_, lc, key, err := m.live()
	if err != nil || len(lc) == 0 {
		return nil, err
	}
	a := m.account(name, lc, key)
	return &a, nil
}

// Save stores the live login under name.
func (m *Manager) Save(name string, force bool) (Account, error) {
	if err := store.ValidateName(name); err != nil {
		return Account{}, err
	}
	unlock, err := m.lock()
	if err != nil {
		return Account{}, err
	}
	defer unlock()
	_, lc, key, err := m.live()
	if err != nil {
		return Account{}, err
	}
	if len(lc) == 0 {
		return Account{}, fmt.Errorf("no live %s login found; sign in with `%s` first", m.P.Title(), m.P.Binary())
	}
	if other, _ := m.matchSaved(lc); other != "" && other != name {
		return Account{}, fmt.Errorf("this login is already saved as %q (use `rename` instead)", other)
	}
	if m.Store.Has(m.id(), name) && !force {
		if sc, _ := m.Store.ReadCreds(m.id(), name, m.P.Slots()); m.P.Identify(sc).Key() != key {
			return Account{}, fmt.Errorf("account %q exists with a different login; pass --force to overwrite", name)
		}
	}
	if err := m.Store.WriteCreds(m.id(), name, m.P.Slots(), lc); err != nil {
		return Account{}, err
	}
	_ = m.Store.Undismiss(m.id(), key)
	return m.account(name, lc, key), nil
}

// Import stores credentials obtained elsewhere (e.g. a legacy agy-acct store).
func (m *Manager) Import(name string, c store.Creds, force bool) (Account, error) {
	if err := store.ValidateName(name); err != nil {
		return Account{}, err
	}
	unlock, err := m.lock()
	if err != nil {
		return Account{}, err
	}
	defer unlock()
	if m.Store.Has(m.id(), name) && !force {
		return Account{}, fmt.Errorf("account %q already exists; pass --force to overwrite", name)
	}
	if err := m.Store.WriteCreds(m.id(), name, m.P.Slots(), c); err != nil {
		return Account{}, err
	}
	_ = m.Store.Undismiss(m.id(), m.P.Identify(c).Key())
	_, _, key, _ := m.live()
	return m.account(name, c, key), nil
}

// withSandbox runs fn in a throwaway home seeded with creds, then returns the
// credentials found there afterwards (refreshed or newly created).
func (m *Manager) withSandbox(c store.Creds, keepLogsOnEmpty string, fn func(env provider.Env) error) (store.Creds, error) {
	root, err := os.MkdirTemp("", "aisw-"+m.id()+"-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(root)
	env, err := m.P.NewSandbox(root)
	if err != nil {
		return nil, err
	}
	if err := m.writeEnv(env, c); err != nil {
		return nil, err
	}
	runErr := fn(env)
	after, err := m.readEnv(env)
	if err != nil {
		return nil, err
	}
	if len(after) == 0 && keepLogsOnEmpty != "" {
		m.keepLogs(env, keepLogsOnEmpty)
	}
	return after, runErr
}

func (m *Manager) keepLogs(env provider.Env, name string) {
	dir, err := m.Store.NewSpecialDir(m.id(), ".add-logs", name+"-"+time.Now().Format("20060102-150405"))
	if err != nil {
		return
	}
	for _, d := range m.P.LogDirs(env) {
		_ = fsutil.CopyTree(d, filepath.Join(dir, filepath.Base(d)))
	}
	m.logf("official CLI logs kept in %s", dir)
	m.Store.Prune(m.id(), ".add-logs", 10)
}

// Add signs in a new account with the official CLI inside a sandbox, so the
// live login is untouched.
func (m *Manager) Add(name string, extra []string, force bool) (Account, error) {
	if err := store.ValidateName(name); err != nil {
		return Account{}, err
	}
	if m.Store.Has(m.id(), name) && !force {
		return Account{}, fmt.Errorf("account %q already exists; pass --force to replace it", name)
	}
	if _, err := exec.LookPath(m.P.Binary()); err != nil {
		return Account{}, fmt.Errorf("%s (%s) not found in PATH", m.P.Title(), m.P.Binary())
	}
	m.logf("%s", m.P.LoginHint())
	after, err := m.withSandbox(store.Creds{}, name, func(env provider.Env) error {
		cmd := exec.Command(m.P.Binary(), m.P.LoginArgs(extra)...)
		cmd.Env = env.Environ()
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		// Ctrl-C reaches the official CLI directly (same process group); a SIGTERM sent to aisw
		// (e.g. a GUI cancelling the sign-in) is forwarded. Either way aisw stays alive to collect
		// the sandbox's files and remove the sandbox.
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
		defer signal.Stop(sig)
		if err := cmd.Start(); err != nil {
			return err
		}
		done := make(chan struct{})
		go func() {
			for {
				select {
				case s := <-sig:
					if s != os.Interrupt {
						_ = cmd.Process.Signal(s)
					}
				case <-done:
					return
				}
			}
		}()
		err := cmd.Wait()
		close(done)
		return err
	})
	if len(after) == 0 {
		if err != nil {
			return Account{}, fmt.Errorf("no login saved (%s exited: %v)", m.P.Binary(), err)
		}
		return Account{}, fmt.Errorf("no login saved: %s exited without writing credentials", m.P.Binary())
	}
	unlock, lerr := m.lock()
	if lerr != nil {
		return Account{}, lerr
	}
	defer unlock()
	if other, _ := m.matchSaved(after); other != "" && other != name {
		m.logf("note: this login is also saved as %q", other)
	}
	if err := m.Store.WriteCreds(m.id(), name, m.P.Slots(), after); err != nil {
		return Account{}, err
	}
	_ = m.Store.Undismiss(m.id(), m.P.Identify(after).Key())
	_, _, key, _ := m.live()
	return m.account(name, after, key), nil
}

// Use makes a saved account the live login of the official CLI.
func (m *Manager) Use(name string) (Account, error) {
	if !m.Store.Has(m.id(), name) {
		return Account{}, fmt.Errorf("no saved %s account %q", m.id(), name)
	}
	unlock, err := m.lock()
	if err != nil {
		return Account{}, err
	}
	defer unlock()
	if _, err := m.syncLive(); err != nil {
		return Account{}, err
	}
	sc, err := m.Store.ReadCreds(m.id(), name, m.P.Slots())
	if err != nil {
		return Account{}, err
	}
	if len(sc) == 0 {
		return Account{}, fmt.Errorf("saved account %q has no credential files", name)
	}
	env, lc, _, err := m.live()
	if err != nil {
		return Account{}, err
	}
	if len(lc) > 0 {
		dir, err := m.Store.NewSpecialDir(m.id(), ".backups", time.Now().Format("20060102-150405.000"))
		if err != nil {
			return Account{}, err
		}
		if err := store.WriteDirCreds(dir, m.P.Slots(), lc); err != nil {
			return Account{}, err
		}
		m.Store.Prune(m.id(), ".backups", 20)
	}
	if err := m.writeEnv(env, sc); err != nil {
		return Account{}, err
	}
	return m.account(name, sc, m.P.Identify(sc).Key()), nil
}

// Usage queries quota through the official CLI, sequentially (deliberately:
// no parallel bursts of requests). The live account is queried in the live
// home so no second copy of its tokens is ever refreshed.
func (m *Manager) Usage(ctx context.Context, names []string) ([]UsageResult, error) {
	unlock, err := m.lock()
	if err != nil {
		return nil, err
	}
	defer unlock()
	active, err := m.syncLive()
	if err != nil {
		return nil, err
	}
	if len(names) == 0 {
		if names, err = m.Store.Names(m.id()); err != nil {
			return nil, err
		}
	}
	var out []UsageResult
	for _, n := range names {
		r := UsageResult{Provider: m.id(), Name: n, Active: n == active}
		if !m.Store.Has(m.id(), n) {
			r.Error = "no such saved account"
			out = append(out, r)
			continue
		}
		sc, err := m.Store.ReadCreds(m.id(), n, m.P.Slots())
		if err != nil {
			return nil, err
		}
		id := m.P.Identify(sc)
		meta, _ := m.Store.ReadMeta(m.id(), n)
		needPlan := id.Plan == "" && isPlanStale(meta)
		pq, canQueryPlan := m.P.(provider.PlanQuerier)
		var u provider.Usage
		var qerr error
		if r.Active {
			env, _ := m.P.LiveEnv()
			u, qerr = m.P.QueryUsage(ctx, env)
			if qerr == nil && u.Plan == "" && needPlan && canQueryPlan {
				if plan, perr := pq.QueryPlan(ctx, env); perr == nil && plan != "" {
					u.Plan = plan
				}
			}
			if _, err := m.syncLive(); err != nil {
				return nil, err
			}
		} else {
			var after store.Creds
			after, qerr = m.withSandbox(sc, "", func(env provider.Env) error {
				var e error
				u, e = m.P.QueryUsage(ctx, env)
				if e == nil && u.Plan == "" && needPlan && canQueryPlan {
					if plan, perr := pq.QueryPlan(ctx, env); perr == nil && plan != "" {
						u.Plan = plan
					}
				}
				return e
			})
			// Keep refreshed tokens; never wipe a saved account because a run deleted them.
			if len(after) > 0 && !after.Equal(sc) {
				if err := m.Store.WriteCreds(m.id(), n, m.P.Slots(), after); err != nil {
					return nil, err
				}
			}
		}
		if u.Plan != "" && (u.Plan != meta.Plan || needPlan) {
			_ = m.Store.WriteMeta(m.id(), n, store.Meta{
				Plan:          u.Plan,
				PlanUpdatedAt: time.Now().UTC().Format(time.RFC3339),
			})
		}
		r.Usage = u
		if r.Email == "" {
			r.Email = id.Email
		}
		if r.Plan == "" {
			if id.Plan != "" {
				r.Plan = id.Plan
			} else {
				r.Plan = meta.Plan
			}
		}
		if qerr != nil {
			r.Error = qerr.Error()
		}
		out = append(out, r)
	}
	return out, nil
}

const planCacheTTL = 24 * time.Hour

func isPlanStale(m store.Meta) bool {
	if m.Plan == "" || m.PlanUpdatedAt == "" {
		return true
	}
	t, err := time.Parse(time.RFC3339, m.PlanUpdatedAt)
	if err != nil {
		return true
	}
	return time.Since(t) >= planCacheTTL
}

func (m *Manager) Remove(name string) error {
	if !m.Store.Has(m.id(), name) {
		return fmt.Errorf("no saved %s account %q", m.id(), name)
	}
	unlock, err := m.lock()
	if err != nil {
		return err
	}
	defer unlock()
	if active, _ := m.syncLive(); active == name {
		m.logf("note: %q is the live login; it stays signed in for %s, only the saved copy is removed", name, m.P.Binary())
		if _, _, key, err := m.live(); err == nil && key != "" {
			if err := m.Store.Dismiss(m.id(), key); err != nil {
				return err
			}
		}
	}
	return m.Store.Remove(m.id(), name)
}

func (m *Manager) Rename(from, to string) error {
	if !m.Store.Has(m.id(), from) {
		return fmt.Errorf("no saved %s account %q", m.id(), from)
	}
	unlock, err := m.lock()
	if err != nil {
		return err
	}
	defer unlock()
	return m.Store.Rename(m.id(), from, to)
}

// Doctor reports live-setup warnings.
func (m *Manager) Doctor() []string {
	env, err := m.P.LiveEnv()
	if err != nil {
		return []string{err.Error()}
	}
	return m.P.Check(env)
}
