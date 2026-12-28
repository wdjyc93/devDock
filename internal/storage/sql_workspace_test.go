package storage

import (
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"unicode/utf16"

	"devdock/internal/vault"
)

func encodeUTF16LE(s string) []byte {
	u16 := utf16.Encode([]rune(s))
	buf := make([]byte, len(u16)*2)
	for i, c := range u16 {
		binary.LittleEndian.PutUint16(buf[i*2:i*2+2], c)
	}
	return buf
}

func createFakeWebKitOriginDB(t *testing.T, baseDir, originHash string, kv map[string]string) {
	t.Helper()
	dir := filepath.Join(baseDir, originHash, originHash, "LocalStorage")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir webkit origin: %v", err)
	}
	dbPath := filepath.Join(dir, "localstorage.sqlite3")
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)", dbPath))
	if err != nil {
		t.Fatalf("open fake webkit db: %v", err)
	}
	defer db.Close()

	if _, err := db.Exec(`CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL)`); err != nil {
		t.Fatalf("create ItemTable: %v", err)
	}
	for k, v := range kv {
		if _, err := db.Exec(`INSERT INTO ItemTable (key, value) VALUES (?, ?)`, k, encodeUTF16LE(v)); err != nil {
			t.Fatalf("insert %s: %v", k, err)
		}
	}
}

func TestSQLWorkspaceStatePersistenceAndWebKitMigration(t *testing.T) {
	tmpDir := t.TempDir()
	cipher, err := vault.NewFromDir(tmpDir)
	if err != nil {
		t.Fatalf("cipher: %v", err)
	}
	store, err := Open(tmpDir, cipher)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	proj, err := store.CreateProject("demo", "")
	if err != nil {
		t.Fatalf("project: %v", err)
	}
	env, err := store.CreateEnvironment(proj.ID, "Prod", "prod", "#ef4444", true)
	if err != nil {
		t.Fatalf("env: %v", err)
	}
	conn, err := store.CreateConnection(ConnectionInput{
		EnvID: env.ID,
		Type:  "mysql",
		Name:  "泛微生产",
		Config: ConnectionConfig{
			Host: "127.0.0.1",
			Port: 3306,
		},
	})
	if err != nil {
		t.Fatalf("conn: %v", err)
	}

	// Build two simulated WKWebView port origins:
	// Port 19821 (older, 09:58, has starred query + empty query tab)
	// Port 19820 (newer, 17:55, has 2 queries + non-empty query 2 & 3 tabs)
	wkBase := filepath.Join(tmpDir, "webkit_default")
	hist19821, _ := json.Marshal([]SQLHistoryEntry{
		{ID: "h-old-1", SQL: "UPDATE uf_erp_company_sub SET status = 0", Database: "ecology", ExecutedAt: 1798423116892, DurationMs: 12, OK: true, Starred: true},
		{ID: "h-shared", SQL: "SELECT * FROM workflow_requestbase", Database: "ecology", ExecutedAt: 1798420000000, DurationMs: 40, IsQuery: true, OK: true, Starred: true},
	})
	tabs19821, _ := json.Marshal(map[string]any{
		"tabs":     []SQLSubTab{{ID: "query-1", Title: "查询 1", Kind: "query", SQL: ""}},
		"activeId": "query-1",
	})
	createFakeWebKitOriginDB(t, wkBase, "origin_19821", map[string]string{
		"devdock.sql.history.v1." + conn.ID: string(hist19821),
		"devdock.sql.subtabs.v1." + conn.ID: string(tabs19821),
		"devdock.sql.activeDB." + conn.ID:   "emp_app",
		"devdock.sql.history.v1.deleted_conn": string(hist19821), // should be safely ignored
	})

	hist19820, _ := json.Marshal([]SQLHistoryEntry{
		{ID: "h-new-1", SQL: "SELECT r.REQUESTID FROM ecology.workflow_requestbase r", Database: "ecology", ExecutedAt: 1798451741445, DurationMs: 759, IsQuery: true, OK: true},
		{ID: "h-shared-newer", SQL: "SELECT * FROM workflow_requestbase", Database: "ecology", ExecutedAt: 1798451000000, DurationMs: 38, IsQuery: true, OK: true, Starred: false},
	})
	tabs19820, _ := json.Marshal(map[string]any{
		"tabs": []SQLSubTab{
			{ID: "query-2", Title: "查询 2", Kind: "query", SQL: "SELECT 1"},
			{ID: "query-3", Title: "查询 3", Kind: "query", SQL: "SELECT r.REQUESTID FROM ecology.workflow_requestbase r"},
		},
		"activeId": "query-3",
	})
	createFakeWebKitOriginDB(t, wkBase, "origin_19820", map[string]string{
		"devdock.sql.history.v1." + conn.ID: string(hist19820),
		"devdock.sql.subtabs.v1." + conn.ID: string(tabs19820),
		"devdock.sql.activeDB." + conn.ID:   "ecology",
	})

	migrated, err := store.MigrateLegacyWebKitSQLState(wkBase)
	if err != nil {
		t.Fatalf("migrate webkit: %v", err)
	}
	if migrated != 1 {
		t.Fatalf("expected 1 migrated connection, got %d", migrated)
	}

	state, err := store.GetSQLWorkspaceState(conn.ID)
	if err != nil {
		t.Fatalf("get state: %v", err)
	}
	if !state.Exists {
		t.Fatalf("expected state.Exists=true")
	}
	if state.ActiveDB != "ecology" {
		t.Fatalf("expected newest ActiveDB=ecology, got %q", state.ActiveDB)
	}
	if state.ActiveTabID != "query-3" || len(state.SubTabs) != 2 {
		t.Fatalf("expected 2 subTabs with active=query-3, got %d active=%q", len(state.SubTabs), state.ActiveTabID)
	}
	// History should have 3 unique entries merged from both ports, newest first, preserving Starred on shared SQL!
	if len(state.History) != 3 {
		t.Fatalf("expected 3 merged history items, got %d: %#v", len(state.History), state.History)
	}
	if state.History[0].ID != "h-new-1" {
		t.Fatalf("expected newest item first, got %s", state.History[0].ID)
	}
	if state.History[1].ID != "h-shared-newer" || !state.History[1].Starred {
		t.Fatalf("expected shared query to keep newer timestamp and preserved Starred=true, got %#v", state.History[1])
	}
	if state.History[2].ID != "h-old-1" || !state.History[2].Starred {
		t.Fatalf("expected port 19821 entry preserved, got %#v", state.History[2])
	}

	// Second call must be a no-op because migration marker is saved
	migrated2, err := store.MigrateLegacyWebKitSQLState(wkBase)
	if err != nil || migrated2 != 0 {
		t.Fatalf("expected second migration to be no-op, got migrated=%d err=%v", migrated2, err)
	}

	// Partial update: updating ActiveDB must preserve SubTabs & History
	newDB := "federateddb"
	updated, err := store.SaveSQLWorkspaceState(conn.ID, SQLWorkspaceStatePatch{ActiveDB: &newDB})
	if err != nil {
		t.Fatalf("partial save: %v", err)
	}
	if updated.ActiveDB != "federateddb" || len(updated.SubTabs) != 2 || len(updated.History) != 3 {
		t.Fatalf("partial save clobbered fields: %#v", updated)
	}
}
