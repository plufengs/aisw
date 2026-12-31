// Package cli parses arguments and renders results (text or --json).
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"text/tabwriter"

	"github.com/plufengs/aisw/internal/core"
	"github.com/plufengs/aisw/internal/provider"
	"github.com/plufengs/aisw/internal/store"
)

type app struct {
	out, errw io.Writer
	json      bool
	store     store.Store
	version   string
}

const usageText = `aisw - switch between AI subscription accounts using the official CLIs

Usage:
  aisw [--json] [--store DIR] <command>

Commands (all providers):
  list                         list saved accounts (* = live login)
  usage [target...]            quota via the official CLIs; target = provider or provider/name
  current                      show the live login of every provider
  use <provider>/<name>        same as: aisw <provider> use <name>
  doctor                       check the local setup
  version

Provider commands (provider: agy|antigravity, codex|openai):
  aisw <provider> list
  aisw <provider> current
  aisw <provider> add <name> [--force] [-- <official login args>]
  aisw <provider> save <name> [--force]     save the current live login
  aisw <provider> use <name>                make <name> the live login
  aisw <provider> usage [name...]
  aisw <provider> rename <old> <new>
  aisw <provider> remove <name>
  aisw agy import-agy-acct [dir] [--force]  import a legacy agy-acct store (~/.config/agy-accounts)

Environment:
  AISW_HOME        store directory (default: <user config dir>/aisw)
  AISW_AGY_BIN     agy binary (default: agy in PATH)
  AISW_CODEX_BIN   codex binary (default: codex in PATH)
`

// Main runs the CLI and returns the process exit code.
func Main(args []string, version string) int {
	a := &app{out: os.Stdout, errw: os.Stderr, version: version}
	var rest []string
	storeDir := ""
	for i := 0; i < len(args); i++ {
		switch s := args[i]; {
		case s == "--json":
			a.json = true
		case s == "--store" && i+1 < len(args):
			storeDir = args[i+1]
			i++
		case strings.HasPrefix(s, "--store="):
			storeDir = strings.TrimPrefix(s, "--store=")
		case s == "-h" || s == "--help":
			if len(rest) == 0 {
				fmt.Fprint(a.out, usageText)
				return 0
			}
			rest = append(rest, s)
		case s == "--version" && len(rest) == 0:
			fmt.Fprintln(a.out, "aisw", version)
			return 0
		case s == "--":
			rest = append(rest, args[i:]...)
			i = len(args)
		default:
			rest = append(rest, s)
		}
	}
	var err error
	if storeDir != "" {
		a.store = store.Store{Root: storeDir}
	} else if a.store, err = store.Default(); err != nil {
		return a.fail(err)
	}
	if err := a.run(rest); err != nil {
		return a.fail(err)
	}
	return 0
}

func (a *app) fail(err error) int {
	if a.json {
		a.emit(map[string]string{"error": err.Error()})
	} else {
		fmt.Fprintln(a.errw, "aisw:", err)
	}
	return 1
}

func (a *app) emit(v any) {
	enc := json.NewEncoder(a.out)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

func (a *app) mgr(p provider.Provider) *core.Manager {
	return &core.Manager{Store: a.store, P: p, Log: a.errw}
}

func (a *app) run(args []string) error {
	if len(args) == 0 {
		fmt.Fprint(a.out, usageText)
		return nil
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "help":
		fmt.Fprint(a.out, usageText)
		return nil
	case "version":
		if a.json {
			a.emit(map[string]string{"version": a.version})
		} else {
			fmt.Fprintln(a.out, "aisw", a.version)
		}
		return nil
	case "list", "ls":
		return a.listAll(rest)
	case "usage":
		return a.usageAll(rest)
	case "current":
		return a.currentAll()
	case "doctor":
		return a.doctor()
	case "use":
		if len(rest) != 1 {
			return errors.New("usage: aisw use <provider>/<name>")
		}
		p, name, err := splitTarget(rest[0])
		if err != nil || name == "" {
			return errors.New("usage: aisw use <provider>/<name>")
		}
		return a.providerCmd(p, []string{"use", name})
	}
	if p, ok := provider.Lookup(cmd); ok {
		return a.providerCmd(p, rest)
	}
	return fmt.Errorf("unknown command %q (see aisw --help)", cmd)
}

// splitTarget parses "provider", "provider/name" or "provider:name".
func splitTarget(t string) (provider.Provider, string, error) {
	pn, name, _ := strings.Cut(strings.Replace(t, ":", "/", 1), "/")
	p, ok := provider.Lookup(pn)
	if !ok {
		return nil, "", fmt.Errorf("unknown provider %q", pn)
	}
	return p, name, nil
}

// flags pulls --force out of args and splits off everything after "--".
func flags(args []string) (pos []string, force bool, passthru []string) {
	for i, s := range args {
		switch s {
		case "--force", "-f":
			force = true
		case "--":
			return pos, force, args[i+1:]
		default:
			pos = append(pos, s)
		}
	}
	return pos, force, nil
}

func (a *app) providerCmd(p provider.Provider, args []string) error {
	m := a.mgr(p)
	if len(args) == 0 {
		args = []string{"list"}
	}
	sub := args[0]
	pos, force, passthru := flags(args[1:])
	need := func(n int, usage string) error {
		if len(pos) != n {
			return fmt.Errorf("usage: aisw %s %s", p.ID(), usage)
		}
		return nil
	}
	switch sub {
	case "list", "ls":
		accts, err := m.List()
		if err != nil {
			return err
		}
		return a.printAccounts(accts)
	case "current":
		cur, err := m.Current()
		if err != nil {
			return err
		}
		var list []core.Account
		if cur != nil {
			list = append(list, *cur)
		}
		return a.printAccounts(list)
	case "add":
		if err := need(1, "add <name> [--force] [-- <login args>]"); err != nil {
			return err
		}
		acct, err := m.Add(pos[0], passthru, force)
		if err != nil {
			return err
		}
		return a.done("added", acct)
	case "save":
		if err := need(1, "save <name> [--force]"); err != nil {
			return err
		}
		acct, err := m.Save(pos[0], force)
		if err != nil {
			return err
		}
		return a.done("saved", acct)
	case "use", "switch":
		if err := need(1, "use <name>"); err != nil {
			return err
		}
		acct, err := m.Use(pos[0])
		if err != nil {
			return err
		}
		if !a.json {
			fmt.Fprintf(a.errw, "Restart running %s sessions to pick up the new account.\n", p.Binary())
		}
		return a.done("switched to", acct)
	case "usage":
		res, err := m.Usage(context.Background(), pos)
		if err != nil {
			return err
		}
		return a.printUsage(res)
	case "remove", "rm":
		if err := need(1, "remove <name>"); err != nil {
			return err
		}
		if err := m.Remove(pos[0]); err != nil {
			return err
		}
		return a.ok(fmt.Sprintf("removed %s/%s", p.ID(), pos[0]))
	case "rename", "mv":
		if err := need(2, "rename <old> <new>"); err != nil {
			return err
		}
		if err := m.Rename(pos[0], pos[1]); err != nil {
			return err
		}
		return a.ok(fmt.Sprintf("renamed %s/%s -> %s", p.ID(), pos[0], pos[1]))
	case "import-agy-acct":
		if p.ID() != "agy" {
			return errors.New("import-agy-acct is only available for agy")
		}
		return a.importAgyAcct(m, pos, force)
	}
	return fmt.Errorf("unknown %s command %q (see aisw --help)", p.ID(), sub)
}

func (a *app) ok(msg string) error {
	if a.json {
		a.emit(map[string]string{"result": msg})
	} else {
		fmt.Fprintln(a.out, msg)
	}
	return nil
}

func (a *app) done(verb string, acct core.Account) error {
	if a.json {
		a.emit(map[string]any{"result": verb, "account": acct})
		return nil
	}
	fmt.Fprintf(a.out, "%s %s/%s (%s) [%s]\n", verb, acct.Provider, acct.Name, orDash(acct.Email), orDash(acct.Kind))
	return nil
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

func (a *app) listAll(args []string) error {
	ps := provider.All()
	if len(args) > 0 {
		ps = nil
		for _, t := range args {
			p, ok := provider.Lookup(t)
			if !ok {
				return fmt.Errorf("unknown provider %q", t)
			}
			ps = append(ps, p)
		}
	}
	all := []core.Account{}
	for _, p := range ps {
		accts, err := a.mgr(p).List()
		if err != nil {
			return fmt.Errorf("%s: %w", p.ID(), err)
		}
		all = append(all, accts...)
	}
	return a.printAccounts(all)
}

func (a *app) currentAll() error {
	all := []core.Account{}
	for _, p := range provider.All() {
		cur, err := a.mgr(p).Current()
		if err != nil {
			return fmt.Errorf("%s: %w", p.ID(), err)
		}
		if cur != nil {
			all = append(all, *cur)
		}
	}
	return a.printAccounts(all)
}

func (a *app) printAccounts(accts []core.Account) error {
	if a.json {
		if accts == nil {
			accts = []core.Account{}
		}
		a.emit(map[string]any{"accounts": accts})
		return nil
	}
	if len(accts) == 0 {
		fmt.Fprintln(a.out, "(no accounts)")
		return nil
	}
	tw := tabwriter.NewWriter(a.out, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "  PROVIDER\tNAME\tEMAIL\tTYPE\tPLAN")
	for _, ac := range accts {
		mark := " "
		if ac.Active {
			mark = "*"
		}
		name := ac.Name
		if name == "" {
			name = "(unsaved)"
		}
		fmt.Fprintf(tw, "%s %s\t%s\t%s\t%s\t%s\n", mark, ac.Provider, name, orDash(ac.Email), orDash(ac.Kind), orDash(ac.Plan))
	}
	return tw.Flush()
}

func (a *app) usageAll(args []string) error {
	type job struct {
		p     provider.Provider
		names []string
	}
	var jobs []job
	if len(args) == 0 {
		for _, p := range provider.All() {
			jobs = append(jobs, job{p: p})
		}
	} else {
		idx := map[string]int{}
		for _, t := range args {
			p, name, err := splitTarget(t)
			if err != nil {
				return err
			}
			i, ok := idx[p.ID()]
			if !ok {
				i = len(jobs)
				idx[p.ID()] = i
				jobs = append(jobs, job{p: p, names: []string{}})
			}
			if name != "" {
				jobs[i].names = append(jobs[i].names, name)
			}
		}
	}
	var all []core.UsageResult
	for _, j := range jobs {
		res, err := a.mgr(j.p).Usage(context.Background(), j.names)
		if err != nil {
			return fmt.Errorf("%s: %w", j.p.ID(), err)
		}
		all = append(all, res...)
	}
	return a.printUsage(all)
}

func (a *app) printUsage(res []core.UsageResult) error {
	if a.json {
		if res == nil {
			res = []core.UsageResult{}
		}
		a.emit(map[string]any{"results": res})
		return nil
	}
	if len(res) == 0 {
		fmt.Fprintln(a.out, "(no accounts)")
		return nil
	}
	for _, r := range res {
		mark := ""
		if r.Active {
			mark = " *"
		}
		head := orDash(r.Email)
		if r.Plan != "" {
			head += ", " + r.Plan
		}
		fmt.Fprintf(a.out, "===== %s/%s (%s)%s =====\n", r.Provider, r.Name, head, mark)
		if r.Error != "" {
			fmt.Fprintln(a.out, "Error:", r.Error)
		}
		tw := tabwriter.NewWriter(a.out, 0, 0, 2, ' ', 0)
		for _, w := range r.Windows {
			p := "-"
			if w.RemainingPercent != nil {
				p = fmt.Sprintf("%.0f%%", *w.RemainingPercent)
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", w.Group, w.Label, p, w.ResetsAt)
		}
		tw.Flush()
		for _, n := range r.Notes {
			fmt.Fprintln(a.out, "note:", n)
		}
		fmt.Fprintln(a.out)
	}
	return nil
}

func (a *app) doctor() error {
	type check struct {
		Provider string   `json:"provider"`
		Binary   string   `json:"binary"`
		Warnings []string `json:"warnings"`
	}
	var cs []check
	for _, p := range provider.All() {
		w := a.mgr(p).Doctor()
		if w == nil {
			w = []string{}
		}
		cs = append(cs, check{Provider: p.ID(), Binary: p.Binary(), Warnings: w})
	}
	if a.json {
		a.emit(map[string]any{"store": a.store.Root, "checks": cs})
		return nil
	}
	fmt.Fprintln(a.out, "store:", a.store.Root)
	for _, c := range cs {
		if len(c.Warnings) == 0 {
			fmt.Fprintf(a.out, "%-6s ok\n", c.Provider)
			continue
		}
		for _, w := range c.Warnings {
			fmt.Fprintf(a.out, "%-6s WARN %s\n", c.Provider, w)
		}
	}
	return nil
}

// importAgyAcct imports <name>.json (legacy) / <name>.unified files written by
// the agy-acct shell script. Files are copied; the old store is left as is.
func (a *app) importAgyAcct(m *core.Manager, pos []string, force bool) error {
	dir := ""
	if len(pos) > 0 {
		dir = pos[0]
	} else {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		dir = filepath.Join(home, ".config", "agy-accounts")
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	byName := map[string]store.Creds{}
	for _, e := range ents {
		n := e.Name()
		if e.IsDir() || strings.HasPrefix(n, ".") {
			continue
		}
		var slot string
		switch filepath.Ext(n) {
		case ".json":
			slot = "antigravity-oauth-token"
		case ".unified":
			slot = "antigravity-oauth-token-unified"
		default:
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, n))
		if err != nil {
			return err
		}
		name := strings.TrimSuffix(n, filepath.Ext(n))
		if byName[name] == nil {
			byName[name] = store.Creds{}
		}
		byName[name][slot] = b
	}
	names := make([]string, 0, len(byName))
	for n := range byName {
		names = append(names, n)
	}
	sort.Strings(names)
	var imported []core.Account
	for _, n := range names {
		acct, err := m.Import(n, byName[n], force)
		if err != nil {
			fmt.Fprintf(a.errw, "skip %s: %v\n", n, err)
			continue
		}
		imported = append(imported, acct)
	}
	if !a.json {
		fmt.Fprintf(a.out, "imported %d account(s) from %s\n", len(imported), dir)
	}
	return a.printAccounts(imported)
}
