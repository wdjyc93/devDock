package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"devdock/internal/config"
	"devdock/internal/storage"
	"devdock/internal/vault"
)

func TestUISettingsPersistence(t *testing.T) {
	tmpDir := t.TempDir()
	cipher, err := vault.NewFromDir(tmpDir)
	if err != nil {
		t.Fatalf("new cipher: %v", err)
	}
	store, err := storage.Open(tmpDir, cipher)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	srv := NewServer(config.Config{DataDir: tmpDir, SessionToken: "test-tok"}, store, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	handler := srv.Handler()

	// 1. Initially empty
	req := httptest.NewRequest(http.MethodGet, "/api/v1/settings/ui", nil)
	req.Header.Set("X-DevDock-Token", "test-tok")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var initial struct {
		Exists   bool           `json:"exists"`
		Settings map[string]any `json:"settings"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if initial.Exists {
		t.Fatalf("expected exists=false before first save")
	}

	// 2. Save settings
	payload := map[string]any{
		"themePreset":     "daylight",
		"accentPreset":    "emerald",
		"uiFontSize":      14,
		"sqlDefaultLimit": 500,
		"hiddenNavItems":  []string{"mq", "ssh"},
	}
	raw, _ := json.Marshal(payload)
	putReq := httptest.NewRequest(http.MethodPut, "/api/v1/settings/ui", bytes.NewReader(raw))
	putReq.Header.Set("X-DevDock-Token", "test-tok")
	putRec := httptest.NewRecorder()
	handler.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("expected PUT 200, got %d: %s", putRec.Code, putRec.Body.String())
	}

	// 3. Reload and verify
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/settings/ui", nil)
	getReq.Header.Set("X-DevDock-Token", "test-tok")
	getRec := httptest.NewRecorder()
	handler.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected GET 200, got %d", getRec.Code)
	}
	var loaded struct {
		Exists   bool           `json:"exists"`
		Settings map[string]any `json:"settings"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &loaded); err != nil {
		t.Fatal(err)
	}
	if !loaded.Exists {
		t.Fatalf("expected exists=true after save")
	}
	if loaded.Settings["themePreset"] != "daylight" || loaded.Settings["accentPreset"] != "emerald" {
		t.Fatalf("unexpected loaded settings: %+v", loaded.Settings)
	}
}
