// Package store keeps saved credentials, one directory per account:
//
//	<root>/<provider>/<name>/<credential files, original names>
//	<root>/<provider>/.backups/<timestamp>/   live credentials replaced by `use`
//	<root>/<provider>/.add-logs/<name>-<ts>/  official CLI logs of a failed `add`
//
// Nothing here talks to the network; files never leave the machine.
package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/plufengs/aisw/internal/fsutil"
)

// Creds maps a credential slot (file name) to its contents. Absent slot = no file.
type Creds map[string][]byte

// Equal reports whether two credential sets are byte-identical.
func (c Creds) Equal(o Creds) bool {
	if len(c) != len(o) {
		return false
	}
	for k, v := range c {
		w, ok := o[k]
		if !ok || !bytes.Equal(v, w) {
			return false
		}
	}
	return true
}

// SlotNames returns the present slots, sorted.
func (c Creds) SlotNames() []string {
	out := make([]string, 0, len(c))
	for k := range c {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

type Store struct{ Root string }

// Default resolves the store root: $AISW_HOME, else <user config dir>/aisw
// (~/.config/aisw on Linux, ~/Library/Application Support/aisw on macOS,
// %AppData%\aisw on Windows).
func Default() (Store, error) {
	if v := os.Getenv("AISW_HOME"); v != "" {
		return Store{Root: v}, nil
	}
	d, err := os.UserConfigDir()
	if err != nil {
		return Store{}, err
	}
	return Store{Root: filepath.Join(d, "aisw")}, nil
}

var nameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// ValidateName restricts account names to safe path components.
func ValidateName(name string) error {
	if !nameRE.MatchString(name) {
		return fmt.Errorf("invalid account name %q (use letters, digits, '.', '_', '-'; must not start with a symbol)", name)
	}
	return nil
}

func (s Store) ProviderDir(p string) string      { return filepath.Join(s.Root, p) }
func (s Store) AccountDir(p, name string) string { return filepath.Join(s.Root, p, name) }

// Names lists saved accounts of a provider (directories not starting with '.').
func (s Store) Names(p string) ([]string, error) {
	ents, err := os.ReadDir(s.ProviderDir(p))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range ents {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out, nil
}

func (s Store) Has(p, name string) bool {
	fi, err := os.Stat(s.AccountDir(p, name))
	return err == nil && fi.IsDir()
}

// ReadCreds reads the given slots of a saved account.
func (s Store) ReadCreds(p, name string, slots []string) (Creds, error) {
	return ReadDirCreds(s.AccountDir(p, name), slots)
}

// Meta holds cached non-secret display metadata (such as subscription plan) for
// providers whose credential files do not include it locally.
type Meta struct {
	Plan          string `json:"plan,omitempty"`
	PlanUpdatedAt string `json:"plan_updated_at,omitempty"`
}

func (s Store) metaPath(p, name string) string {
	return filepath.Join(s.AccountDir(p, name), ".meta.json")
}

// ReadMeta reads cached display metadata for a saved account (empty if absent).
func (s Store) ReadMeta(p, name string) (Meta, error) {
	b, ok, err := fsutil.ReadIfExists(s.metaPath(p, name))
	if err != nil || !ok {
		return Meta{}, err
	}
	var m Meta
	if json.Unmarshal(b, &m) != nil {
		return Meta{}, nil
	}
	return m, nil
}

// WriteMeta writes cached display metadata for a saved account.
func (s Store) WriteMeta(p, name string, m Meta) error {
	if err := ValidateName(name); err != nil {
		return err
	}
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(s.metaPath(p, name), append(b, '\n'), 0o600)
}

// WriteCreds replaces a saved account's credentials (absent slots are removed).
func (s Store) WriteCreds(p, name string, slots []string, c Creds) error {
	if err := ValidateName(name); err != nil {
		return err
	}
	return WriteDirCreds(s.AccountDir(p, name), slots, c)
}

func (s Store) Remove(p, name string) error {
	if err := ValidateName(name); err != nil {
		return err
	}
	return os.RemoveAll(s.AccountDir(p, name))
}

func (s Store) Rename(p, from, to string) error {
	if err := ValidateName(to); err != nil {
		return err
	}
	if s.Has(p, to) {
		return fmt.Errorf("account %q already exists", to)
	}
	return os.Rename(s.AccountDir(p, from), s.AccountDir(p, to))
}

// Lock serializes aisw processes per provider.
func (s Store) Lock(p string) (func(), error) {
	return fsutil.Lock(filepath.Join(s.ProviderDir(p), ".lock"), 3*time.Minute, 15*time.Minute)
}

func (s Store) dismissedPath(p string) string {
	return filepath.Join(s.ProviderDir(p), ".dismissed")
}

func (s Store) readDismissed(p string) (map[string]bool, error) {
	b, ok, err := fsutil.ReadIfExists(s.dismissedPath(p))
	if err != nil || !ok {
		return map[string]bool{}, err
	}
	out := map[string]bool{}
	for _, line := range strings.Split(string(b), "\n") {
		if k := strings.TrimSpace(line); k != "" {
			out[k] = true
		}
	}
	return out, nil
}

func (s Store) writeDismissed(p string, keys map[string]bool) error {
	if len(keys) == 0 {
		return fsutil.RemoveIfExists(s.dismissedPath(p))
	}
	list := make([]string, 0, len(keys))
	for k := range keys {
		list = append(list, k)
	}
	sort.Strings(list)
	return fsutil.WriteFileAtomic(s.dismissedPath(p), []byte(strings.Join(list, "\n")+"\n"), 0o600)
}

// IsDismissed reports whether the user explicitly removed this live identity
// and therefore opted it out of automatic adoption.
func (s Store) IsDismissed(p, key string) (bool, error) {
	if key == "" {
		return false, nil
	}
	m, err := s.readDismissed(p)
	if err != nil {
		return false, err
	}
	return m[key], nil
}

// Dismiss records an identity key so auto-adoption does not resurrect an
// account the user explicitly removed.
func (s Store) Dismiss(p, key string) error {
	if key == "" {
		return nil
	}
	m, err := s.readDismissed(p)
	if err != nil {
		return err
	}
	if m[key] {
		return nil
	}
	m[key] = true
	return s.writeDismissed(p, m)
}

// Undismiss clears an identity key after the user explicitly saves, adds, or
// imports that account again.
func (s Store) Undismiss(p, key string) error {
	if key == "" {
		return nil
	}
	m, err := s.readDismissed(p)
	if err != nil {
		return err
	}
	if !m[key] {
		return nil
	}
	delete(m, key)
	return s.writeDismissed(p, m)
}

// NewSpecialDir creates <provider>/<kind>/<label> (e.g. .backups/20261230-142000).
func (s Store) NewSpecialDir(p, kind, label string) (string, error) {
	d := filepath.Join(s.ProviderDir(p), kind, label)
	return d, os.MkdirAll(d, 0o700)
}

// Prune keeps the newest keep entries of <provider>/<kind>.
func (s Store) Prune(p, kind string, keep int) {
	base := filepath.Join(s.ProviderDir(p), kind)
	ents, err := os.ReadDir(base)
	if err != nil || len(ents) <= keep {
		return
	}
	names := make([]string, 0, len(ents))
	for _, e := range ents {
		names = append(names, e.Name())
	}
	sort.Strings(names) // timestamp labels sort chronologically
	for _, n := range names[:len(names)-keep] {
		os.RemoveAll(filepath.Join(base, n))
	}
}

// ReadDirCreds reads slot files from a directory.
func ReadDirCreds(dir string, slots []string) (Creds, error) {
	c := Creds{}
	for _, sl := range slots {
		b, ok, err := fsutil.ReadIfExists(filepath.Join(dir, sl))
		if err != nil {
			return nil, err
		}
		if ok {
			c[sl] = b
		}
	}
	return c, nil
}

// WriteDirCreds writes present slots and removes absent ones.
func WriteDirCreds(dir string, slots []string, c Creds) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	for _, sl := range slots {
		p := filepath.Join(dir, sl)
		if b, ok := c[sl]; ok {
			if err := fsutil.WriteFileAtomic(p, b, 0o600); err != nil {
				return err
			}
		} else if err := fsutil.RemoveIfExists(p); err != nil {
			return err
		}
	}
	return nil
}
