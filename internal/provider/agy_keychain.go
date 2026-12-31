package provider

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
)

const (
	agyKeychainService = "gemini"
	goKeyringB64Prefix = "go-keyring-base64:"
)

var agyKeychainAccounts = map[string]string{
	agySlotLegacy:  "antigravity",
	agySlotUnified: "antigravity-unified",
}

func useMacKeychain() bool {
	if os.Getenv("AISW_SECURITY_BIN") != "" {
		return true
	}
	return runtime.GOOS == "darwin"
}

func securityBin() string {
	if v := os.Getenv("AISW_SECURITY_BIN"); v != "" {
		return v
	}
	return "security"
}

// decodeKeychainSecret decodes output from `security find-generic-password -w`,
// matching zalando/go-keyring's macOS encoding (optional hex dump + optional
// "go-keyring-base64:" prefix).
func decodeKeychainSecret(raw string) ([]byte, error) {
	s := strings.TrimRight(raw, "\r\n")
	if s == "" {
		return nil, nil
	}
	// macOS `security -w` prints hex when the stored bytes contain newlines or
	// non-ASCII characters. Decode hex only if it yields recognizable text/JSON.
	if len(s)%2 == 0 && isHex(s) {
		if hb, err := hex.DecodeString(s); err == nil {
			hs := string(hb)
			if strings.HasPrefix(hs, goKeyringB64Prefix) || strings.HasPrefix(strings.TrimSpace(hs), "{") {
				s = hs
			}
		}
	}
	if strings.HasPrefix(s, goKeyringB64Prefix) {
		return base64.StdEncoding.DecodeString(strings.TrimPrefix(s, goKeyringB64Prefix))
	}
	return []byte(s), nil
}

// encodeKeychainSecret matches zalando/go-keyring's macOS format so `agy` can
// read items written by aisw identically to items written by agy itself.
func encodeKeychainSecret(data []byte) string {
	return goKeyringB64Prefix + base64.StdEncoding.EncodeToString(data)
}

func isHex(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

func keychainGet(service, account string) ([]byte, bool, error) {
	cmd := exec.Command(securityBin(), "find-generic-password", "-s", service, "-a", account, "-w")
	var out, errBuf bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) && ee.ExitCode() == 44 {
			return nil, false, nil // errSecItemNotFound
		}
		if strings.Contains(errBuf.String(), "could not be found") {
			return nil, false, nil
		}
		return nil, false, fmt.Errorf("keychain read (%s/%s): %v: %s", service, account, err, firstLine(errBuf.String()))
	}
	b, err := decodeKeychainSecret(out.String())
	if err != nil {
		return nil, false, fmt.Errorf("keychain decode (%s/%s): %w", service, account, err)
	}
	if len(b) == 0 {
		return nil, false, nil
	}
	return b, true, nil
}

// keychainSet writes via `security -i` (stdin), keeping the secret out of argv.
func keychainSet(service, account string, data []byte) error {
	encoded := encodeKeychainSecret(data)
	cmd := exec.Command(securityBin(), "-i")
	line := fmt.Sprintf("add-generic-password -U -s %q -a %q -w %q\n", service, account, encoded)
	cmd.Stdin = strings.NewReader(line)
	var errBuf bytes.Buffer
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil || strings.Contains(errBuf.String(), "security:") {
		return fmt.Errorf("keychain write (%s/%s): %v: %s", service, account, err, firstLine(errBuf.String()))
	}
	return nil
}

func keychainDelete(service, account string) error {
	cmd := exec.Command(securityBin(), "delete-generic-password", "-s", service, "-a", account)
	var errBuf bytes.Buffer
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) && ee.ExitCode() == 44 {
			return nil
		}
		if strings.Contains(errBuf.String(), "could not be found") {
			return nil
		}
		return fmt.Errorf("keychain delete (%s/%s): %v: %s", service, account, err, firstLine(errBuf.String()))
	}
	return nil
}
