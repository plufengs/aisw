package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/plufengs/aisw/internal/provider"
	"github.com/plufengs/aisw/internal/store"
)

// fakeAgy mimics agy 1.6.5: the unified slot is read only while the
// ~/.gemini/antigravity-unified-session marker exists (and then the legacy
// slot is ignored); AGY_CLI_FORCE_FILE_TOKEN_STORAGE disables unified.
const fakeAgy = `#!/bin/sh
d="$HOME/.gemini/antigravity-cli"
case "$1" in
usage)
  if [ -f "$HOME/.gemini/antigravity-unified-session" ]; then f="$d/antigravity-oauth-token-unified"; else f="$d/antigravity-oauth-token"; fi
  if [ -n "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" ]; then f="$d/antigravity-oauth-token"; fi
  if [ ! -f "$f" ]; then echo "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in." >&2; exit 1; fi
  email=$(sed -n 's/.*"id_token_email":"\([^"]*\)".*/\1/p' "$f")
  printf 'Gemini Models\tWeekly Limit Remaining\t96%%\t2027-01-06T02:36:56Z\n'
  printf 'Account\t%s\t100%%\t\n' "$email"
  if [ -n "$FAKE_REFRESH" ]; then sed 's/"token":{}/"token":{"r":1}/' "$f" > "$f.tmp" && mv "$f.tmp" "$f"; fi
  ;;
acp)
  if [ -n "$FAKE_ACP_COUNT" ]; then echo x >> "$FAKE_ACP_COUNT"; fi
  while IFS= read -r line; do
    case "$line" in
    *'"id":1'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
    *'"id":2'*)
      tier="${FAKE_AGY_TIER:-Google AI Ultra}"
      mkdir -p "$d/conversations"; touch "$d/conversations/fake-sess-1.db"
      echo "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"sessionId\":\"fake-sess-1\",\"_meta\":{\"antigravity\":{\"tier\":{\"name\":\"$tier\"}}}}}" ;;
    *'"id":3'*) echo '{"jsonrpc":"2.0","id":3,"result":{}}' ;;
    esac
  done
  ;;
*)
  mkdir -p "$d/log"; echo "fake log" > "$d/log/cli.log"
  if [ -n "$FAKE_LOGIN_EMAIL" ]; then
    printf '{"token":{},"unified":true,"id_token_email":"%s"}' "$FAKE_LOGIN_EMAIL" > "$d/antigravity-oauth-token-unified"
  fi
  ;;
esac
`

// fakeCodex mimics `codex login` and the `codex app-server` JSON-RPC subset
// aisw uses; every rate-limit read rotates the refresh token like OpenAI does.
const fakeCodex = `#!/bin/sh
a="$CODEX_HOME/auth.json"
case "$1" in
login)
  printf '{"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{"id_token":"%s","access_token":"a","refresh_token":"r0","account_id":"%s"}}' "$FAKE_JWT" "$FAKE_ACC" > "$a"
  ;;
app-server)
  while IFS= read -r line; do
    case "$line" in
    *'"id":1,'*) echo '{"id":1,"result":{"codexHome":"x"}}' ;;
    *'"id":2,'*)
      if [ -f "$a" ]; then
        acc=$(sed -n 's/.*"account_id":"\([^"]*\)".*/\1/p' "$a")
        echo '{"method":"account/updated","params":{}}'
        echo "{\"id\":2,\"result\":{\"account\":{\"type\":\"chatgpt\",\"email\":\"$acc@example.com\",\"planType\":\"plus\"},\"requiresOpenaiAuth\":true}}"
      else
        echo '{"id":2,"result":{"account":null,"requiresOpenaiAuth":true}}'
      fi ;;
    *'"id":3,'*)
      echo '{"id":3,"result":{"rateLimits":null,"rateLimitsByLimitId":{"codex":{"limitId":"codex","limitName":null,"primary":{"usedPercent":53,"windowDurationMins":300,"resetsAt":1798622906},"secondary":{"usedPercent":8,"windowDurationMins":10080,"resetsAt":1799209706},"credits":{"hasCredits":true,"unlimited":false,"balance":"10.5"},"planType":"plus"}}}}'
      sed 's/"refresh_token":"[^"]*"/"refresh_token":"rotated"/' "$a" > "$a.tmp" && mv "$a.tmp" "$a" ;;
    esac
  done
  ;;
esac
`

func setup(t *testing.T) (home string, st store.Store) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("fake CLIs are POSIX shell scripts")
	}
	home = t.TempDir()
	bin := t.TempDir()
	for name, body := range map[string]string{"agy": fakeAgy, "codex": fakeCodex} {
		p := filepath.Join(bin, name)
		if err := os.WriteFile(p, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
		t.Setenv("AISW_"+strings.ToUpper(name)+"_BIN", p)
	}
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
	t.Setenv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1") // must be stripped by aisw
	t.Setenv("AISW_SECURITY_BIN", "")
	for _, k := range []string{"FAKE_REFRESH", "FAKE_LOGIN_EMAIL", "FAKE_JWT", "FAKE_ACC", "FAKE_AGY_TIER", "FAKE_ACP_COUNT"} {
		t.Setenv(k, "")
	}
	return home, store.Store{Root: filepath.Join(home, "store")}
}

func agyTok(email string, unified bool) []byte {
	if unified {
		return []byte(`{"token":{},"unified":true,"id_token_email":"` + email + `"}`)
	}
	return []byte(`{"token":{},"id_token_email":"` + email + `"}`)
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func mustRead(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestAgyUseTogglesSlotsAndMarker(t *testing.T) {
	home, st := setup(t)
	m := &Manager{Store: st, P: provider.Agy{}}
	if _, err := m.Import("jp", store.Creds{"antigravity-oauth-token": agyTok("jp@x.com", false)}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Import("zb", store.Creds{"antigravity-oauth-token-unified": agyTok("zb@x.com", true)}, false); err != nil {
		t.Fatal(err)
	}
	app := filepath.Join(home, ".gemini", "antigravity-cli")
	marker := filepath.Join(home, ".gemini", "antigravity-unified-session")

	if _, err := m.Use("zb"); err != nil {
		t.Fatal(err)
	}
	if !exists(marker) || !exists(filepath.Join(app, "antigravity-oauth-token-unified")) || exists(filepath.Join(app, "antigravity-oauth-token")) {
		t.Fatal("use zb: want unified token + marker, no legacy token")
	}
	if _, err := m.Use("jp"); err != nil {
		t.Fatal(err)
	}
	if exists(marker) || exists(filepath.Join(app, "antigravity-oauth-token-unified")) || !exists(filepath.Join(app, "antigravity-oauth-token")) {
		t.Fatal("use jp: want legacy token only, no marker")
	}
	accts, err := m.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(accts) != 2 || !accts[0].Active || accts[1].Active || accts[0].Email != "jp@x.com" || accts[1].Kind != "unified" {
		t.Fatalf("list: %+v", accts)
	}
	backups, _ := os.ReadDir(filepath.Join(st.Root, "agy", ".backups"))
	if len(backups) != 1 { // second `use` backed up zb's live files
		t.Fatalf("want 1 backup, got %d", len(backups))
	}
}

func TestAgyLiveRefreshIsSyncedBeforeSwitch(t *testing.T) {
	home, st := setup(t)
	m := &Manager{Store: st, P: provider.Agy{}}
	m.Import("jp", store.Creds{"antigravity-oauth-token": agyTok("jp@x.com", false)}, false)
	m.Import("zb", store.Creds{"antigravity-oauth-token-unified": agyTok("zb@x.com", true)}, false)
	m.Use("jp")
	live := filepath.Join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
	refreshed := `{"token":{"new":1},"id_token_email":"jp@x.com"}`
	os.WriteFile(live, []byte(refreshed), 0o600)
	if _, err := m.Use("zb"); err != nil {
		t.Fatal(err)
	}
	if got := mustRead(t, filepath.Join(st.Root, "agy", "jp", "antigravity-oauth-token")); got != refreshed {
		t.Fatalf("refreshed live token not synced back: %s", got)
	}
}

func TestAgyUsageSandboxAndLive(t *testing.T) {
	_, st := setup(t)
	m := &Manager{Store: st, P: provider.Agy{}}
	m.Import("jp", store.Creds{"antigravity-oauth-token": agyTok("jp@x.com", false)}, false)
	m.Import("zb", store.Creds{"antigravity-oauth-token-unified": agyTok("zb@x.com", true)}, false)
	m.Use("jp")
	t.Setenv("FAKE_REFRESH", "1")
	res, err := m.Usage(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 {
		t.Fatalf("results: %+v", res)
	}
	for _, r := range res {
		if r.Error != "" {
			t.Fatalf("%s: %s", r.Name, r.Error)
		}
		want := map[string]string{"jp": "jp@x.com", "zb": "zb@x.com"}[r.Name]
		if len(r.Windows) != 2 || r.Windows[1].Label != want || *r.Windows[0].RemainingPercent != 96 {
			t.Fatalf("%s queried the wrong account or parsed badly: %+v", r.Name, r.Windows)
		}
	}
	if !res[0].Active || res[1].Active {
		t.Fatalf("active flags: %+v", res)
	}
	// sandbox refresh must be persisted for the non-live account
	if got := mustRead(t, filepath.Join(st.Root, "agy", "zb", "antigravity-oauth-token-unified")); !strings.Contains(got, `"r":1`) {
		t.Fatalf("sandbox refresh not kept: %s", got)
	}
	// live refresh synced too
	if got := mustRead(t, filepath.Join(st.Root, "agy", "jp", "antigravity-oauth-token")); !strings.Contains(got, `"r":1`) {
		t.Fatalf("live refresh not synced: %s", got)
	}
}

func TestAgyAdd(t *testing.T) {
	home, st := setup(t)
	m := &Manager{Store: st, P: provider.Agy{}}
	t.Setenv("FAKE_LOGIN_EMAIL", "new@x.com")
	a, err := m.Add("new", nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if a.Email != "new@x.com" || a.Kind != "unified" {
		t.Fatalf("add: %+v", a)
	}
	if exists(filepath.Join(home, ".gemini", "antigravity-cli")) {
		t.Fatal("add must not touch the live agy home")
	}
	t.Setenv("FAKE_LOGIN_EMAIL", "")
	if _, err := m.Add("fail", nil, false); err == nil || !strings.Contains(err.Error(), "no login saved") {
		t.Fatalf("want no login saved, got %v", err)
	}
	logs, _ := os.ReadDir(filepath.Join(st.Root, "agy", ".add-logs"))
	if len(logs) != 1 || st.Has("agy", "fail") {
		t.Fatal("failed add should keep logs and save nothing")
	}
}

func jwt(claims map[string]any) string {
	b, _ := json.Marshal(claims)
	enc := base64.RawURLEncoding.EncodeToString
	return enc([]byte(`{"alg":"none"}`)) + "." + enc(b) + ".sig"
}

func TestCodexAddUseUsage(t *testing.T) {
	home, st := setup(t)
	m := &Manager{Store: st, P: provider.Codex{}}
	for _, acc := range []string{"a1", "a2"} {
		t.Setenv("FAKE_ACC", acc)
		t.Setenv("FAKE_JWT", jwt(map[string]any{"email": acc + "@example.com",
			"https://api.openai.com/auth": map[string]any{"chatgpt_plan_type": "pro"}}))
		a, err := m.Add(acc, nil, false)
		if err != nil {
			t.Fatal(err)
		}
		if a.Email != acc+"@example.com" || a.AccountID != acc || a.Plan != "pro" || a.Kind != "chatgpt" {
			t.Fatalf("identity: %+v", a)
		}
	}
	if exists(filepath.Join(home, ".codex", "auth.json")) {
		t.Fatal("add must not touch the live CODEX_HOME")
	}
	if _, err := m.Use("a1"); err != nil {
		t.Fatal(err)
	}
	res, err := m.Usage(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range res {
		if r.Error != "" || r.Email != r.Name+"@example.com" || len(r.Windows) != 2 {
			t.Fatalf("%s: %+v", r.Name, r)
		}
		if r.Windows[0].Label != "5h limit remaining" || *r.Windows[0].RemainingPercent != 47 || r.Windows[1].Label != "Weekly limit remaining" {
			t.Fatalf("windows: %+v", r.Windows)
		}
	}
	// Rotated refresh tokens must land in exactly the place that holds the
	// account: live home for a1 (synced into the store), store for a2.
	for _, n := range []string{"a1", "a2"} {
		if got := mustRead(t, filepath.Join(st.Root, "codex", n, "auth.json")); !strings.Contains(got, `"refresh_token":"rotated"`) {
			t.Fatalf("%s: rotated token not persisted: %s", n, got)
		}
	}
	if got := mustRead(t, filepath.Join(home, ".codex", "auth.json")); !strings.Contains(got, `"account_id":"a1"`) {
		t.Fatalf("live account changed by usage: %s", got)
	}
}

func TestSaveRefusesDuplicateAndMismatch(t *testing.T) {
	home, st := setup(t)
	m := &Manager{Store: st, P: provider.Agy{}}
	app := filepath.Join(home, ".gemini", "antigravity-cli")
	os.MkdirAll(app, 0o700)
	os.WriteFile(filepath.Join(app, "antigravity-oauth-token"), agyTok("me@x.com", false), 0o600)
	if _, err := m.Save("me", false); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Save("again", false); err == nil {
		t.Fatal("saving the same login under a second name should fail")
	}
	m.Import("other", store.Creds{"antigravity-oauth-token": agyTok("o@x.com", false)}, false)
	os.WriteFile(filepath.Join(app, "antigravity-oauth-token"), agyTok("new@x.com", false), 0o600)
	if _, err := m.Save("other", false); err == nil {
		t.Fatal("overwriting a different account without --force should fail")
	}
}

func TestAutoAdoptLiveLoginOnFreshMachine(t *testing.T) {
	home, st := setup(t)
	// Existing agy login (unified + marker) on a fresh machine with empty store.
	app := filepath.Join(home, ".gemini", "antigravity-cli")
	os.MkdirAll(app, 0o700)
	os.WriteFile(filepath.Join(app, "antigravity-oauth-token-unified"), agyTok("Alice.Chen@Example.com", true), 0o600)
	os.WriteFile(filepath.Join(home, ".gemini", "antigravity-unified-session"), nil, 0o600)

	agy := &Manager{Store: st, P: provider.Agy{}}
	accts, err := agy.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(accts) != 1 || accts[0].Name != "alice.chen" || !accts[0].Active || accts[0].Email != "Alice.Chen@Example.com" {
		t.Fatalf("expected auto-adopted agy live account, got %+v", accts)
	}
	// Usage works immediately without manual save.
	res, err := agy.Usage(context.Background(), nil)
	if err != nil || len(res) != 1 || res[0].Error != "" || !res[0].Active || res[0].Name != "alice.chen" {
		t.Fatalf("usage after auto-adopt: err=%v res=%+v", err, res)
	}

	// Existing codex login on a fresh machine: auto-adopted via Usage directly too.
	codexDir := filepath.Join(home, ".codex")
	os.MkdirAll(codexDir, 0o700)
	tok := jwt(map[string]any{"email": "dev@acme.io", "https://api.openai.com/auth": map[string]any{"chatgpt_plan_type": "plus"}})
	os.WriteFile(filepath.Join(codexDir, "auth.json"),
		[]byte(`{"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{"id_token":"`+tok+`","access_token":"a","refresh_token":"r0","account_id":"dev"}}`), 0o600)
	cdx := &Manager{Store: st, P: provider.Codex{}}
	cres, err := cdx.Usage(context.Background(), nil)
	if err != nil || len(cres) != 1 || cres[0].Error != "" || !cres[0].Active || cres[0].Name != "dev" {
		t.Fatalf("codex usage auto-adopt: err=%v res=%+v", err, cres)
	}
}

func TestAutoAdoptRespectsRemoveAndPreservesExternalLoginOnUse(t *testing.T) {
	home, st := setup(t)
	app := filepath.Join(home, ".gemini", "antigravity-cli")
	os.MkdirAll(app, 0o700)
	os.WriteFile(filepath.Join(app, "antigravity-oauth-token-unified"), agyTok("me@x.com", true), 0o600)
	os.WriteFile(filepath.Join(home, ".gemini", "antigravity-unified-session"), nil, 0o600)

	m := &Manager{Store: st, P: provider.Agy{}}
	accts, err := m.List()
	if err != nil || len(accts) != 1 || accts[0].Name != "me" {
		t.Fatalf("auto-adopt: err=%v accts=%+v", err, accts)
	}
	// Explicitly removing the live account must NOT resurrect it on next List.
	if err := m.Remove("me"); err != nil {
		t.Fatal(err)
	}
	accts, err = m.List()
	if err != nil || len(accts) != 0 {
		t.Fatalf("removed live account was resurrected: err=%v accts=%+v", err, accts)
	}
	// Explicit Save re-enables it under the chosen name.
	if _, err := m.Save("personal", false); err != nil {
		t.Fatal(err)
	}
	// User logs into a different account directly via official CLI, then switches back via Use:
	// the externally signed-in account must be auto-adopted before switching away so it isn't lost.
	os.WriteFile(filepath.Join(app, "antigravity-oauth-token-unified"), agyTok("other@x.com", true), 0o600)
	if _, err := m.Use("personal"); err != nil {
		t.Fatal(err)
	}
	accts, err = m.List()
	if err != nil || len(accts) != 2 {
		t.Fatalf("expected both personal and auto-adopted other, got err=%v accts=%+v", err, accts)
	}
	if !st.Has("agy", "other") || !st.Has("agy", "personal") {
		t.Fatalf("missing expected accounts in store: %+v", accts)
	}
}

func TestSuggestName(t *testing.T) {
	if got := suggestName(provider.Identity{Email: "Alex+Work@Example.com"}, map[string]bool{}); got != "alex-work" {
		t.Fatalf("got %q", got)
	}
	if got := suggestName(provider.Identity{Email: "alex@x.com"}, map[string]bool{"alex": true, "alex-2": true}); got != "alex-3" {
		t.Fatalf("got %q", got)
	}
	if got := suggestName(provider.Identity{Kind: "apikey"}, map[string]bool{}); got != "apikey" {
		t.Fatalf("got %q", got)
	}
	if got := suggestName(provider.Identity{}, map[string]bool{}); got != "default" {
		t.Fatalf("got %q", got)
	}
}

func TestAgyPlanDiscoveryAndCache(t *testing.T) {
	home, st := setup(t)
	countFile := filepath.Join(home, "acp-count")
	t.Setenv("FAKE_ACP_COUNT", countFile)
	t.Setenv("FAKE_AGY_TIER", "Google AI Pro")

	app := filepath.Join(home, ".gemini", "antigravity-cli")
	os.MkdirAll(app, 0o700)
	os.WriteFile(filepath.Join(app, "antigravity-oauth-token-unified"), agyTok("pro@example.com", true), 0o600)
	os.WriteFile(filepath.Join(home, ".gemini", "antigravity-unified-session"), nil, 0o600)

	m := &Manager{Store: st, P: provider.Agy{}}
	res, err := m.Usage(context.Background(), nil)
	if err != nil || len(res) != 1 || res[0].Error != "" {
		t.Fatalf("usage: err=%v res=%+v", err, res)
	}
	if res[0].Plan != "Google AI Pro" {
		t.Fatalf("want plan Google AI Pro, got %q", res[0].Plan)
	}
	// Empty probe conversation DB must be cleaned up.
	if exists(filepath.Join(app, "conversations", "fake-sess-1.db")) {
		t.Fatal("probe conversation db was not cleaned up")
	}
	// Subsequent List returns cached plan without calling agy.
	accts, err := m.List()
	if err != nil || len(accts) != 1 || accts[0].Plan != "Google AI Pro" {
		t.Fatalf("list after plan cache: err=%v accts=%+v", err, accts)
	}
	// Subsequent Usage within 24h reuses cached plan without spawning agy acp again.
	res2, err := m.Usage(context.Background(), nil)
	if err != nil || len(res2) != 1 || res2[0].Plan != "Google AI Pro" {
		t.Fatalf("second usage: err=%v res=%+v", err, res2)
	}
	if got := strings.Count(mustRead(t, countFile), "x"); got != 1 {
		t.Fatalf("expected agy acp called once (cached), got %d", got)
	}
}

func TestAgyMacKeychainReadAndSwitch(t *testing.T) {
	home, st := setup(t)
	kcDir := t.TempDir()
	// Fake macOS /usr/bin/security storing items in $KC_DIR/<service>__<account>
	fakeSec := filepath.Join(t.TempDir(), "security")
	secBody := `#!/bin/sh
kc="` + kcDir + `"
case "$1" in
find-generic-password)
  svc=""; acct=""
  while [ $# -gt 0 ]; do
    case "$1" in -s) svc="$2"; shift 2;; -a) acct="$2"; shift 2;; *) shift;; esac
  done
  f="$kc/${svc}__${acct}"
  if [ ! -f "$f" ]; then echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2; exit 44; fi
  cat "$f"
  ;;
delete-generic-password)
  svc=""; acct=""
  while [ $# -gt 0 ]; do
    case "$1" in -s) svc="$2"; shift 2;; -a) acct="$2"; shift 2;; *) shift;; esac
  done
  f="$kc/${svc}__${acct}"
  if [ ! -f "$f" ]; then exit 44; fi
  rm -f "$f"
  ;;
-i)
  IFS= read -r line
  # Parse: add-generic-password -U -s "svc" -a "acct" -w "val"
  svc=$(printf '%s' "$line" | sed -n 's/.*-s "\([^"]*\)".*/\1/p')
  acct=$(printf '%s' "$line" | sed -n 's/.*-a "\([^"]*\)".*/\1/p')
  val=$(printf '%s' "$line" | sed -n 's/.*-w "\([^"]*\)".*/\1/p')
  printf '%s\n' "$val" > "$kc/${svc}__${acct}"
  ;;
esac
`
	if err := os.WriteFile(fakeSec, []byte(secBody), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AISW_SECURITY_BIN", fakeSec)

	// Seed macOS Keychain ONLY (no files in ~/.gemini/antigravity-cli/), matching MacBook Air!
	b64 := base64.StdEncoding.EncodeToString(agyTok("macuser@gmail.com", false))
	if err := os.WriteFile(filepath.Join(kcDir, "gemini__antigravity"), []byte("go-keyring-base64:"+b64+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	m := &Manager{Store: st, P: provider.Agy{}}
	accts, err := m.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(accts) != 1 || accts[0].Name != "macuser" || !accts[0].Active || accts[0].Email != "macuser@gmail.com" || accts[0].Kind != "legacy" {
		t.Fatalf("macOS Keychain auto-adopt failed: %+v", accts)
	}
	if w := m.Doctor(); len(w) != 0 {
		t.Fatalf("expected clean doctor with Keychain login, got %v", w)
	}

	// Import a unified account and switch to it: must update Keychain (write unified, delete legacy) + set marker.
	if _, err := m.Import("work", store.Creds{"antigravity-oauth-token-unified": agyTok("work@acme.dev", true)}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Use("work"); err != nil {
		t.Fatal(err)
	}
	if exists(filepath.Join(kcDir, "gemini__antigravity")) {
		t.Fatal("legacy keychain item should have been removed after switching to unified")
	}
	if !exists(filepath.Join(kcDir, "gemini__antigravity-unified")) {
		t.Fatal("unified keychain item was not written")
	}
	if !exists(filepath.Join(home, ".gemini", "antigravity-unified-session")) {
		t.Fatal("unified marker was not created")
	}
	// Switching back to legacy must restore legacy Keychain item and clear unified item + marker.
	if _, err := m.Use("macuser"); err != nil {
		t.Fatal(err)
	}
	if !exists(filepath.Join(kcDir, "gemini__antigravity")) || exists(filepath.Join(kcDir, "gemini__antigravity-unified")) {
		t.Fatal("switching back to legacy did not update keychain slots cleanly")
	}
	if exists(filepath.Join(home, ".gemini", "antigravity-unified-session")) {
		t.Fatal("unified marker should be removed when switching back to legacy")
	}
}
