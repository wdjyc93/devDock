package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"devdock/internal/config"
	"devdock/internal/storage"
	"devdock/internal/vault"
)

func TestStorageStatsAndCleanup(t *testing.T) {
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

	// Create a real connection so foreign key constraint on ai_schema_memory is satisfied
	envs, err := store.ListEnvironments("")
	if err != nil || len(envs) == 0 {
		t.Fatalf("list envs: %v (count=%d)", err, len(envs))
	}
	conn, err := store.CreateConnection(storage.ConnectionInput{
		EnvID: envs[0].ID,
		Type:  "mysql",
		Name:  "test-mysql",
		Config: storage.ConnectionConfig{
			Host: "127.0.0.1",
			Port: 3306,
		},
	})
	if err != nil {
		t.Fatalf("create connection: %v", err)
	}

	// Seed schema snapshot + manual notes
	if _, err := store.SaveSchemaMemorySnapshot(conn.ID, "mysql", `{"tables":["orders","users"]}`, 1, 2, 12); err != nil {
		t.Fatalf("save snapshot: %v", err)
	}
	if _, err := store.UpdateSchemaMemoryNotes(conn.ID, "mysql", "核心业务库备注不可丢"); err != nil {
		t.Fatalf("save notes: %v", err)
	}
	// Seed audit log & log file
	store.AppendAudit(storage.AuditLog{
		Module:  "sql",
		Action:  "execute",
		Summary: "SELECT 1",
		Status:  "ok",
	})
	if err := os.WriteFile(filepath.Join(tmpDir, "update.log"), []byte(strings.Repeat("log-line\n", 100)), 0o600); err != nil {
		t.Fatalf("write update.log: %v", err)
	}

	srv := NewServer(config.Config{DataDir: tmpDir, SessionToken: "test-tok"}, store, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	handler := srv.Handler()

	// 1. Check initial stats
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/system/storage", nil)
	getReq.Header.Set("X-DevDock-Token", "test-tok")
	getRec := httptest.NewRecorder()
	handler.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", getRec.Code, getRec.Body.String())
	}
	var stats storage.StorageStats
	if err := json.Unmarshal(getRec.Body.Bytes(), &stats); err != nil {
		t.Fatal(err)
	}
	if stats.AISchemaCache.Count != 1 || stats.AISchemaCache.Bytes == 0 {
		t.Fatalf("expected 1 schema cache entry, got %+v", stats.AISchemaCache)
	}
	if stats.Logs.Count != 1 || stats.Logs.Bytes == 0 {
		t.Fatalf("expected 1 log file, got %+v", stats.Logs)
	}
	if stats.AuditLogs.Count != 1 {
		t.Fatalf("expected 1 audit log, got %+v", stats.AuditLogs)
	}

	// 2. Cleanup schema cache + logs + all audits + vacuum
	payload, _ := json.Marshal(storage.CleanupStorageInput{
		AISchemaCache: true,
		Logs:          true,
		AuditLogsMode: "all",
		Vacuum:        true,
	})
	postReq := httptest.NewRequest(http.MethodPost, "/api/v1/system/storage/cleanup", bytes.NewReader(payload))
	postReq.Header.Set("X-DevDock-Token", "test-tok")
	postRec := httptest.NewRecorder()
	handler.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", postRec.Code, postRec.Body.String())
	}
	var res storage.CleanupStorageResult
	if err := json.Unmarshal(postRec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.RemovedSchemas != 1 || res.RemovedLogs != 1 || res.RemovedAudits != 1 || !res.Vacuumed {
		t.Fatalf("unexpected cleanup result: %+v", res)
	}
	if res.Stats.AISchemaCache.Count != 0 || res.Stats.Logs.Count != 0 || res.Stats.AuditLogs.Count != 0 {
		t.Fatalf("expected zero remaining cache stats, got %+v", res.Stats)
	}

	// 3. Verify manual notes were preserved!
	rec, ok, err := store.GetSchemaMemory(conn.ID)
	if err != nil || !ok {
		t.Fatalf("expected schema memory row preserved for notes, ok=%v err=%v", ok, err)
	}
	if rec.Notes != "核心业务库备注不可丢" {
		t.Fatalf("expected manual notes preserved, got %q", rec.Notes)
	}
	if rec.SnapshotJSON != "" {
		t.Fatalf("expected snapshot_json cleared, got %q", rec.SnapshotJSON)
	}
}
