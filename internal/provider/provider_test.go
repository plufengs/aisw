package provider

import (
	"encoding/hex"
	"strings"
	"testing"
)

func TestEnvironStripsAndOverrides(t *testing.T) {
	t.Setenv("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1")
	t.Setenv("HOME", "/real")
	env := Env{Set: map[string]string{"HOME": "/sandbox"}, Unset: []string{"AGY_CLI_FORCE_FILE_TOKEN_STORAGE"}}
	var homes []string
	for _, kv := range env.Environ() {
		if strings.HasPrefix(kv, "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=") {
			t.Fatal("unset variable leaked")
		}
		if strings.HasPrefix(kv, "HOME=") {
			homes = append(homes, kv)
		}
	}
	if len(homes) != 1 || homes[0] != "HOME=/sandbox" {
		t.Fatalf("HOME entries: %v", homes)
	}
}

func TestLookupAliases(t *testing.T) {
	for in, want := range map[string]string{"agy": "agy", "Antigravity": "agy", "openai": "codex", "codex": "codex"} {
		p, ok := Lookup(in)
		if !ok || p.ID() != want {
			t.Fatalf("Lookup(%q) = %v", in, p)
		}
	}
	if _, ok := Lookup("claude"); ok {
		t.Fatal("unknown provider resolved")
	}
}

func TestWindowLabel(t *testing.T) {
	mins := func(v int64) *int64 { return &v }
	cases := map[string]*codexWindow{
		"5h limit remaining":      {WindowDurationMins: mins(300)},
		"Weekly limit remaining":  {WindowDurationMins: mins(10080)},
		"30d limit remaining":     {WindowDurationMins: mins(43200)},
		"45m limit remaining":     {WindowDurationMins: mins(45)},
		"Primary limit remaining": {},
	}
	for want, w := range cases {
		if got := windowLabel(w, "Primary"); got != want {
			t.Fatalf("got %q want %q", got, want)
		}
	}
}

func TestCodexIdentifyAPIKey(t *testing.T) {
	id := Codex{}.Identify(map[string][]byte{"auth.json": []byte(`{"auth_mode":"apikey","OPENAI_API_KEY":"sk-test","tokens":null}`)})
	if id.Kind != "apikey" || !strings.HasPrefix(id.AccountID, "apikey:") || strings.Contains(id.AccountID, "sk-test") {
		t.Fatalf("identity: %+v", id)
	}
}

func TestAgyIdentifyPrefersUnified(t *testing.T) {
	id := Agy{}.Identify(map[string][]byte{
		agySlotLegacy:  []byte(`{"id_token_email":"old@x.com"}`),
		agySlotUnified: []byte(`{"unified":true,"id_token_email":"new@x.com"}`),
	})
	if id.Email != "new@x.com" || id.Kind != "legacy+unified" {
		t.Fatalf("identity: %+v", id)
	}
}

func TestKeychainCodec(t *testing.T) {
	want := `{"token":{"a":1},"id_token_email":"mac@example.com"}`
	enc := encodeKeychainSecret([]byte(want))
	if !strings.HasPrefix(enc, goKeyringB64Prefix) {
		t.Fatalf("expected prefix, got %q", enc)
	}
	for name, raw := range map[string]string{
		"go-keyring-base64":     enc + "\n",
		"hex-go-keyring-base64": hex.EncodeToString([]byte(enc)) + "\n",
		"raw-json":              want + "\n",
		"hex-raw-json":          hex.EncodeToString([]byte(want)),
	} {
		got, err := decodeKeychainSecret(raw)
		if err != nil || string(got) != want {
			t.Fatalf("%s: err=%v got=%q want=%q", name, err, string(got), want)
		}
	}
}
