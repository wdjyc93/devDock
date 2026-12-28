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

func TestSQLWorkspaceEndpoints(t *testing.T) {
	tmpDir := t.TempDir()
	cipher, err := vault.NewFromDir(tmpDir)
	if err != nil {
		t.Fatalf("cipher: %v", err)
	}
	store, err := storage.Open(tmpDir, cipher)
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	defer store.Close()

	proj, _ := store.CreateProject("demo", "")
	env, _ := store.CreateEnvironment(proj.ID, "Dev", "dev", "#10b981", false)
	conn, err := store.CreateConnection(storage.ConnectionInput{
		EnvID:  env.ID,
		Type:   "mysql",
		Name:   "test-db",
		Config: storage.ConnectionConfig{Host: "127.0.0.1", Port: 3306},
	})
	if err != nil {
		t.Fatalf("conn: %v", err)
	}

	srv := NewServer(config.Config{DataDir: tmpDir, SessionToken: "tok"}, store, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	handler := srv.Handler()

	doReq := func(method, path string, body any) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rdr)
		req.Header.Set("X-DevDock-Token", "tok")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// Initially exists=false
	rec := doReq(http.MethodGet, "/api/v1/sql/"+conn.ID+"/workspace", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get initial status=%d body=%s", rec.Code, rec.Body.String())
	}
	var st storage.SQLWorkspaceState
	_ = json.Unmarshal(rec.Body.Bytes(), &st)
	if st.Exists {
		t.Fatalf("expected Exists=false initially")
	}

	// Save subTabs + activeDB + history
	rec = doReq(http.MethodPut, "/api/v1/sql/"+conn.ID+"/workspace", map[string]any{
		"active_db":     "ecology",
		"active_tab_id": "q-1",
		"sub_tabs": []map[string]any{
			{"id": "q-1", "title": "查询 1", "kind": "query", "sql": "SELECT 1"},
		},
		"history": []map[string]any{
			{"id": "h-1", "sql": "SELECT 1", "database": "ecology", "executedAt": 1700000001000, "durationMs": 5, "isQuery": true, "ok": true},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("put status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Merge additional legacy history item via merge_history without losing sub_tabs or existing history
	rec = doReq(http.MethodPut, "/api/v1/sql/"+conn.ID+"/workspace", map[string]any{
		"merge_history": []map[string]any{
			{"id": "h-2", "sql": "SELECT 2", "database": "ecology", "executedAt": 1700000002000, "durationMs": 8, "isQuery": true, "ok": true, "starred": true},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("merge status=%d body=%s", rec.Code, rec.Body.String())
	}
	var merged storage.SQLWorkspaceState
	_ = json.Unmarshal(rec.Body.Bytes(), &merged)
	if !merged.Exists || merged.ActiveDB != "ecology" || len(merged.SubTabs) != 1 || len(merged.History) != 2 {
		t.Fatalf("unexpected merged state: %#v", merged)
	}
	if merged.History[0].ID != "h-2" || !merged.History[0].Starred {
		t.Fatalf("expected h-2 newest and starred, got %#v", merged.History[0])
	}
}
