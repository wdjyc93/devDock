package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"devdock/internal/config"
	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/storage"
	"devdock/internal/vault"
)

func TestFileBackedExportDownloadAndCleanup(t *testing.T) {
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

	srv := NewServer(config.Config{DataDir: tmpDir, SessionToken: "tok"}, store, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	handler := srv.Handler()

	// Create a temp CSV file
	f, err := os.CreateTemp(tmpDir, "export-*.csv")
	if err != nil {
		t.Fatalf("create temp file: %v", err)
	}
	payload := "\xef\xbb\xbfid,name\n1,泛微流程\n2,全量导出\n"
	if _, err := f.WriteString(payload); err != nil {
		t.Fatalf("write temp file: %v", err)
	}
	tmpPath := f.Name()
	_ = f.Close()

	name, dlURL := storeExportFile("workflow_full.csv", "text/csv; charset=utf-8", tmpPath, int64(len(payload)))
	if name != "workflow_full.csv" || !strings.HasPrefix(dlURL, "/api/v1/export/download/") {
		t.Fatalf("unexpected storeExportFile return: name=%q url=%q", name, dlURL)
	}

	// Download once: should stream exact content and remove temp file
	req := httptest.NewRequest(http.MethodGet, dlURL, nil)
	req.Header.Set("X-DevDock-Token", "tok")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("download status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec.Body.String() != payload {
		t.Fatalf("download body mismatch: got %q", rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Content-Disposition"), "workflow_full.csv") {
		t.Fatalf("missing filename in Content-Disposition: %q", rec.Header().Get("Content-Disposition"))
	}
	if _, statErr := os.Stat(tmpPath); !os.IsNotExist(statErr) {
		t.Fatalf("expected temp export file to be deleted after download, stat err=%v", statErr)
	}

	// Second download of same one-time ID should return 404
	req2 := httptest.NewRequest(http.MethodGet, dlURL, nil)
	req2.Header.Set("X-DevDock-Token", "tok")
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on second download, got %d", rec2.Code)
	}

	// Verify expired temp files are removed during cache cleanup
	expFile, err := os.CreateTemp(tmpDir, "expired-*.csv")
	if err != nil {
		t.Fatalf("create expired temp: %v", err)
	}
	expPath := expFile.Name()
	_ = expFile.Close()

	exportMu.Lock()
	exportCache["expired-test-id"] = cachedExport{
		filename:  "expired.csv",
		filePath:  expPath,
		expiresAt: time.Now().Add(-1 * time.Minute),
	}
	cleanupExpiredExportsLocked(time.Now())
	exportMu.Unlock()

	if _, statErr := os.Stat(expPath); !os.IsNotExist(statErr) {
		t.Fatalf("expected expired temp file to be deleted, stat err=%v", statErr)
	}
}

func TestSQLExportCSVGuardAndValidation(t *testing.T) {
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

	proj, err := store.CreateProject("demo", "")
	if err != nil {
		t.Fatalf("create project: %v", err)
	}
	env, err := store.CreateEnvironment(proj.ID, "Dev", "dev", "#10b981", false)
	if err != nil {
		t.Fatalf("create env: %v", err)
	}
	conn, err := store.CreateConnection(storage.ConnectionInput{
		EnvID: env.ID,
		Name:  "mysql-test",
		Type:  "mysql",
		Config: storage.ConnectionConfig{
			Host:     "127.0.0.1",
			Port:     3306,
			Username: "root",
			ReadOnly: false,
		},
		Password: "pass",
	})
	if err != nil {
		t.Fatalf("create conn: %v", err)
	}

	srv := NewServer(config.Config{DataDir: tmpDir, SessionToken: "tok"}, store, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	handler := srv.Handler()

	postExport := func(body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/sql/"+conn.ID+"/export", bytes.NewReader(b))
		req.Header.Set("X-DevDock-Token", "tok")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// 1. Reject write / DDL SQL even on non-read-only dev connection
	for _, writeSQL := range []string{
		"DELETE FROM users WHERE id = 1",
		"UPDATE users SET name = 'x' WHERE id = 1",
		"DROP TABLE users",
		"WITH cte AS (SELECT 1) DELETE FROM users",
	} {
		rec := postExport(map[string]any{"database": "app", "sql": writeSQL})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for %q, got %d body=%s", writeSQL, rec.Code, rec.Body.String())
		}
	}

	// 2. Reject multi-statement SQL
	rec := postExport(map[string]any{"database": "app", "sql": "SELECT 1; SELECT 2;"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for multi-statement export, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 3. Reject empty SQL
	recEmpty := postExport(map[string]any{"database": "app", "sql": "   -- only comment"})
	if recEmpty.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty sql export, got %d body=%s", recEmpty.Code, recEmpty.Body.String())
	}

	// 4. Streaming export endpoint enforces the exact same guard & validation before SSE begins
	postExportStream := func(body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/sql/"+conn.ID+"/export/stream", bytes.NewReader(b))
		req.Header.Set("X-DevDock-Token", "tok")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	recStreamWrite := postExportStream(map[string]any{"database": "app", "sql": "DELETE FROM users WHERE id = 1"})
	if recStreamWrite.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on /export/stream for DELETE, got %d body=%s", recStreamWrite.Code, recStreamWrite.Body.String())
	}

	recStreamMulti := postExportStream(map[string]any{"database": "app", "sql": "SELECT 1; SELECT 2;"})
	if recStreamMulti.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on /export/stream for multi-statement, got %d body=%s", recStreamMulti.Code, recStreamMulti.Body.String())
	}

	// When sqlMgr is nil, valid read-only SQL returns 503 cleanly instead of panicking
	recStreamNilMgr := postExportStream(map[string]any{"database": "app", "sql": "SELECT 1"})
	if recStreamNilMgr.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when sqlMgr is nil, got %d body=%s", recStreamNilMgr.Code, recStreamNilMgr.Body.String())
	}

	// With sqlMgr initialized, /export/stream opens SSE stream, emits connecting progress, then error on closed port
	srvWithMgr := NewServer(config.Config{DataDir: tmpDir, SessionToken: "tok"}, store, nil, sqldriver.NewManager(nil), nil, nil, nil, nil, nil, nil, nil)
	badConn, err := store.CreateConnection(storage.ConnectionInput{
		EnvID: env.ID,
		Name:  "mysql-closed",
		Type:  "mysql",
		Config: storage.ConnectionConfig{
			Host:     "127.0.0.1",
			Port:     1,
			Username: "root",
		},
		Password: "pass",
	})
	if err != nil {
		t.Fatalf("create badConn: %v", err)
	}
	b, _ := json.Marshal(map[string]any{"database": "app", "sql": "SELECT 1"})
	reqSSE := httptest.NewRequest(http.MethodPost, "/api/v1/sql/"+badConn.ID+"/export/stream", bytes.NewReader(b))
	reqSSE.Header.Set("X-DevDock-Token", "tok")
	reqSSE.Header.Set("Content-Type", "application/json")
	recSSE := httptest.NewRecorder()
	srvWithMgr.Handler().ServeHTTP(recSSE, reqSSE)
	if recSSE.Code != http.StatusOK {
		t.Fatalf("expected 200 SSE stream, got %d body=%s", recSSE.Code, recSSE.Body.String())
	}
	if !strings.Contains(recSSE.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("expected text/event-stream content-type, got %q", recSSE.Header().Get("Content-Type"))
	}
	sseBody := recSSE.Body.String()
	if !strings.Contains(sseBody, "event: progress\n") || !strings.Contains(sseBody, `"phase":"connecting"`) {
		t.Fatalf("expected connecting progress event in SSE body, got:\n%s", sseBody)
	}
	if !strings.Contains(sseBody, "event: error\n") {
		t.Fatalf("expected error event in SSE body on failed dial, got:\n%s", sseBody)
	}
}
