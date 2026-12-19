package vault

import (
	"bytes"
	"testing"
)

func TestVaultRoundTrip(t *testing.T) {
	dir := t.TempDir()
	c, err := NewFromDir(dir)
	if err != nil {
		t.Fatalf("NewFromDir: %v", err)
	}
	plain := []byte("super-secret-db-password-2026")
	enc, err := c.Encrypt(plain)
	if err != nil {
		t.Fatalf("Encrypt: %v", err)
	}
	if bytes.Equal(plain, enc) {
		t.Fatalf("ciphertext should differ from plaintext")
	}

	// Reload from disk to ensure master.key persistence works.
	c2, err := NewFromDir(dir)
	if err != nil {
		t.Fatalf("reload NewFromDir: %v", err)
	}
	dec, err := c2.Decrypt(enc)
	if err != nil {
		t.Fatalf("Decrypt: %v", err)
	}
	if !bytes.Equal(plain, dec) {
		t.Fatalf("decrypted mismatch: got %q want %q", dec, plain)
	}
}
