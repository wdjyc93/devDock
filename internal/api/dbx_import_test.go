package api

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"devdock/internal/config"
	"devdock/internal/storage"
	"devdock/internal/vault"

	"golang.org/x/crypto/pbkdf2"
	_ "modernc.org/sqlite"
)

func encryptTestDBXPayload(t *testing.T, plaintext []byte, passphrase string) string {
	t.Helper()
	salt := make([]byte, 16)
	iv := make([]byte, 12)
	if _, err := rand.Read(salt); err != nil {
		t.Fatal(err)
	}
	if _, err := rand.Read(iv); err != nil {
		t.Fatal(err)
	}
	key := pbkdf2.Key([]byte(passphrase), salt, dbxEncryptedPBKDF2Iterations, 32, sha256.New)
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext := gcm.Seal(nil, iv, plaintext, nil)

	payload := dbxEncryptedPayload{
		Format:  "dbx-encrypted",
		Version: 1,
		Salt:    base64.StdEncoding.EncodeToString(salt),
		IV:      base64.StdEncoding.EncodeToString(iv),
		Data:    base64.StdEncoding.EncodeToString(ciphertext),
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func newDBXTestServer(t *testing.T) (*Server, *storage.Store, string) {
	t.Helper()
	dir := t.TempDir()
	cph, err := vault.NewFromDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := storage.Open(dir, cph)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	envs, err := store.ListEnvironments("")
	if err != nil || len(envs) == 0 {
		t.Fatalf("expected seeded default environments, got %v", err)
	}
	srv := NewServer(config.Config{DevMode: true}, store, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	return srv, store, envs[0].ID
}

func TestDBXJSONEncryptedPreviewAndImport(t *testing.T) {
	srv, store, envID := newDBXTestServer(t)
	mux := srv.Handler()

	bundleJSON := []byte(`{
		"format": "dbx-config",
		"version": 1,
		"tunnelProfiles": [
			{
				"id": "tun-prof-1",
				"type": "ssh",
				"name": "Prod Bastion",
				"enabled": true,
				"host": "10.0.0.10",
				"port": 2222,
				"user": "ops",
				"password": "bastion-secret",
				"auth_method": "password"
			}
		],
		"connections": [
			{
				"id": "dbx-mysql-1",
				"name": "Order MySQL",
				"db_type": "mysql",
				"host": "127.0.0.1",
				"port": 3306,
				"username": "order_user",
				"password": "db-password-123",
				"database": "orders",
				"read_only": true,
				"transport_layers": [
					{ "id": "layer-1", "type": "ssh", "enabled": true, "profile_id": "tun-prof-1" }
				]
			},
			{
				"id": "dbx-es-1",
				"name": "Search ES",
				"db_type": "elasticsearch",
				"host": "https://es.internal:9243",
				"port": 0,
				"username": "elastic",
				"password": "es-secret"
			},
			{
				"id": "dbx-pg-1",
				"name": "Analytics PG",
				"db_type": "postgres",
				"host": "127.0.0.1",
				"port": 5432,
				"username": "postgres"
			}
		]
	}`)
	encrypted := encryptTestDBXPayload(t, bundleJSON, "my-export-pass")

	// 1. Preview without passphrase -> needs_passphrase: true
	reqNoPass, _ := json.Marshal(map[string]any{
		"source":  "json",
		"content": encrypted,
		"env_id":  envID,
	})
	recNoPass := httptest.NewRecorder()
	mux.ServeHTTP(recNoPass, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/preview", bytes.NewReader(reqNoPass)))
	if recNoPass.Code != http.StatusOK {
		t.Fatalf("expected 200 on needs_passphrase preview, got %d: %s", recNoPass.Code, recNoPass.Body.String())
	}
	var noPassRes struct {
		Encrypted       bool `json:"encrypted"`
		NeedsPassphrase bool `json:"needs_passphrase"`
	}
	_ = json.Unmarshal(recNoPass.Body.Bytes(), &noPassRes)
	if !noPassRes.Encrypted || !noPassRes.NeedsPassphrase {
		t.Fatalf("expected encrypted & needs_passphrase, got %+v", noPassRes)
	}

	// 2. Preview with wrong passphrase -> 400
	reqWrongPass, _ := json.Marshal(map[string]any{
		"source":     "json",
		"content":    encrypted,
		"passphrase": "wrong",
		"env_id":     envID,
	})
	recWrong := httptest.NewRecorder()
	mux.ServeHTTP(recWrong, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/preview", bytes.NewReader(reqWrongPass)))
	if recWrong.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on wrong passphrase, got %d", recWrong.Code)
	}

	// 3. Preview with valid passphrase
	reqOK, _ := json.Marshal(map[string]any{
		"source":     "json",
		"content":    encrypted,
		"passphrase": "my-export-pass",
		"env_id":     envID,
	})
	recOK := httptest.NewRecorder()
	mux.ServeHTTP(recOK, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/preview", bytes.NewReader(reqOK)))
	if recOK.Code != http.StatusOK {
		t.Fatalf("preview failed: %d %s", recOK.Code, recOK.Body.String())
	}
	var prevRes struct {
		SupportedCount   int              `json:"supported_count"`
		UnsupportedCount int              `json:"unsupported_count"`
		Items            []DBXPreviewItem `json:"items"`
	}
	if err := json.Unmarshal(recOK.Body.Bytes(), &prevRes); err != nil {
		t.Fatal(err)
	}
	if prevRes.SupportedCount != 2 || prevRes.UnsupportedCount != 1 {
		t.Fatalf("unexpected counts: %+v", prevRes)
	}
	if prevRes.Items[0].Tunnel == nil || prevRes.Items[0].Tunnel.Host != "10.0.0.10" {
		t.Fatalf("expected SSH tunnel preview on mysql item, got %+v", prevRes.Items[0].Tunnel)
	}
	if prevRes.Items[1].MappedType != "es" || !prevRes.Items[1].TLS || prevRes.Items[1].Port != 9243 {
		t.Fatalf("expected ES URL normalization, got %+v", prevRes.Items[1])
	}

	beforeConns, _ := store.ListConnections(envID)
	// 4. Execute import
	impBody, _ := json.Marshal(map[string]any{
		"source":             "json",
		"content":            encrypted,
		"passphrase":         "my-export-pass",
		"env_id":             envID,
		"selected_ids":       []string{"dbx-mysql-1", "dbx-es-1"},
		"duplicate_strategy": "skip",
	})
	recImp := httptest.NewRecorder()
	mux.ServeHTTP(recImp, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/import", bytes.NewReader(impBody)))
	if recImp.Code != http.StatusOK {
		t.Fatalf("import failed: %d %s", recImp.Code, recImp.Body.String())
	}
	var impRes struct {
		Created        []storage.Connection `json:"created"`
		TunnelsCreated int                  `json:"tunnels_created"`
	}
	_ = json.Unmarshal(recImp.Body.Bytes(), &impRes)
	if len(impRes.Created) != 2 || impRes.TunnelsCreated != 1 {
		t.Fatalf("unexpected import result: %+v", impRes)
	}

	// Verify stored secret & tunnel
	conns, err := store.ListConnections(envID)
	if err != nil || len(conns) != len(beforeConns)+2 {
		t.Fatalf("expected %d connections in store, got %d (%v)", len(beforeConns)+2, len(conns), err)
	}
	_, sec, err := store.GetConnectionWithSecret(impRes.Created[0].ID)
	if err != nil || sec.Password != "db-password-123" {
		t.Fatalf("expected decrypted DB password persisted, got %q (%v)", sec.Password, err)
	}
	tunnels, err := store.ListTunnels()
	if err != nil || len(tunnels) != 1 || tunnels[0].Port != 2222 {
		t.Fatalf("expected 1 ssh tunnel on port 2222, got %+v (%v)", tunnels, err)
	}
}

func TestDBXLocalSQLiteScanWithKeychainAndLegacySecrets(t *testing.T) {
	srv, store, envID := newDBXTestServer(t)
	mux := srv.Handler()

	dbPath := filepath.Join(t.TempDir(), "dbx.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	schema := `
		CREATE TABLE connections (id TEXT PRIMARY KEY, config_json TEXT NOT NULL);
		CREATE TABLE connection_secrets (connection_id TEXT NOT NULL, key TEXT NOT NULL, secret TEXT NOT NULL, secret_enc TEXT, PRIMARY KEY (connection_id, key));
		CREATE TABLE tunnel_profiles (id TEXT PRIMARY KEY, config_json TEXT NOT NULL);
	`
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO tunnel_profiles (id, config_json) VALUES (?, ?)`,
		"tp1", `{"id":"tp1","type":"ssh","name":"JumpBox","host":"bastion.local","port":22,"user":"deploy","auth_method":"password"}`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO connections (id, config_json) VALUES (?, ?)`,
		"c1", `{"id":"c1","name":"Local DBX MySQL","db_type":"mysql","host":"127.0.0.1","port":3306,"username":"root","database":"app"}`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO connections (id, config_json) VALUES (?, ?)`,
		"c2", `{"id":"c2","name":"Sentinel Redis","db_type":"redis","host":"","port":0,"redis_connection_mode":"sentinel","redis_sentinel_master":"mymaster","redis_sentinel_nodes":"10.1.0.5:26379,10.1.0.6:26379","transport_layers":[{"id":"l1","type":"ssh","enabled":true,"profile_id":"tp1"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	// c1 uses OS keychain dbxenc1 (must NOT fail, should mark SecretLocked=true)
	_, err = db.Exec(`INSERT INTO connection_secrets (connection_id, key, secret, secret_enc) VALUES ('c1', 'password', '', 'dbxenc1.AAAA')`)
	if err != nil {
		t.Fatal(err)
	}
	// c2 uses legacy plaintext secret
	_, err = db.Exec(`INSERT INTO connection_secrets (connection_id, key, secret, secret_enc) VALUES ('c2', 'password', 'redis-plain-pass', NULL)`)
	if err != nil {
		t.Fatal(err)
	}
	_ = db.Close()

	beforeConns, _ := store.ListConnections(envID)
	prevBody, _ := json.Marshal(map[string]any{
		"source":  "local",
		"db_path": dbPath,
		"env_id":  envID,
	})
	recPrev := httptest.NewRecorder()
	mux.ServeHTTP(recPrev, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/preview", bytes.NewReader(prevBody)))
	if recPrev.Code != http.StatusOK {
		t.Fatalf("local preview failed: %d %s", recPrev.Code, recPrev.Body.String())
	}
	var prevRes struct {
		Found             bool             `json:"found"`
		SupportedCount    int              `json:"supported_count"`
		LockedSecretCount int              `json:"locked_secret_count"`
		Items             []DBXPreviewItem `json:"items"`
	}
	_ = json.Unmarshal(recPrev.Body.Bytes(), &prevRes)
	if !prevRes.Found || prevRes.SupportedCount != 2 || prevRes.LockedSecretCount != 1 {
		t.Fatalf("unexpected local preview summary: %+v", prevRes)
	}

	impBody, _ := json.Marshal(map[string]any{
		"source":             "local",
		"db_path":            dbPath,
		"env_id":             envID,
		"duplicate_strategy": "skip",
	})
	recImp := httptest.NewRecorder()
	mux.ServeHTTP(recImp, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/import", bytes.NewReader(impBody)))
	if recImp.Code != http.StatusOK {
		t.Fatalf("local import failed: %d %s", recImp.Code, recImp.Body.String())
	}
	var impRes struct {
		Created              []storage.Connection `json:"created"`
		WithoutPasswordCount int                  `json:"without_password_count"`
		TunnelsCreated       int                  `json:"tunnels_created"`
	}
	_ = json.Unmarshal(recImp.Body.Bytes(), &impRes)
	if len(impRes.Created) != 2 || impRes.WithoutPasswordCount != 1 || impRes.TunnelsCreated != 1 {
		t.Fatalf("unexpected local import result: %+v", impRes)
	}

	// Re-import with skip should skip both
	recSkip := httptest.NewRecorder()
	mux.ServeHTTP(recSkip, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/import", bytes.NewReader(impBody)))
	var skipRes struct {
		Created []storage.Connection `json:"created"`
		Skipped []string             `json:"skipped"`
	}
	_ = json.Unmarshal(recSkip.Body.Bytes(), &skipRes)
	if len(skipRes.Created) != 0 || len(skipRes.Skipped) != 2 {
		t.Fatalf("expected 2 skipped on repeat import, got %+v", skipRes)
	}

	conns, _ := store.ListConnections(envID)
	if len(conns) != len(beforeConns)+2 {
		t.Fatalf("expected %d connections after dedup, got %d", len(beforeConns)+2, len(conns))
	}

	// Overwrite mode updates existing connections without duplicating
	ovBody, _ := json.Marshal(map[string]any{
		"source":             "local",
		"db_path":            dbPath,
		"env_id":             envID,
		"duplicate_strategy": "overwrite",
	})
	recOv := httptest.NewRecorder()
	mux.ServeHTTP(recOv, httptest.NewRequest(http.MethodPost, "/api/v1/integrations/dbx/import", bytes.NewReader(ovBody)))
	if recOv.Code != http.StatusOK {
		t.Fatalf("overwrite import failed: %d %s", recOv.Code, recOv.Body.String())
	}
	var ovRes struct {
		Created []storage.Connection `json:"created"`
		Updated []storage.Connection `json:"updated"`
	}
	_ = json.Unmarshal(recOv.Body.Bytes(), &ovRes)
	if len(ovRes.Created) != 0 || len(ovRes.Updated) != 2 {
		t.Fatalf("expected 0 created and 2 updated on overwrite, got %+v", ovRes)
	}
	connsAfterOv, _ := store.ListConnections(envID)
	if len(connsAfterOv) != len(beforeConns)+2 {
		t.Fatalf("expected %d connections after overwrite, got %d", len(beforeConns)+2, len(connsAfterOv))
	}
}
