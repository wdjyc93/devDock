package storage

import (
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
	"unicode/utf16"
)

const (
	MaxSQLHistoryItems         = 200
	sqlWebKitMigrationProvider = "sql_webkit_migration_v1"
)

type SQLSubTab struct {
	ID              string  `json:"id"`
	Title           string  `json:"title"`
	Kind            string  `json:"kind"`
	SQL             string  `json:"sql"`
	SavedQueryID    *string `json:"savedQueryId,omitempty"`
	SavedQueryTitle string  `json:"savedQueryTitle,omitempty"`
	TableName       string  `json:"tableName,omitempty"`
}

type SQLHistoryEntry struct {
	ID           string `json:"id"`
	SQL          string `json:"sql"`
	Database     string `json:"database"`
	ExecutedAt   int64  `json:"executedAt"`
	DurationMs   int64  `json:"durationMs"`
	RowCount     *int   `json:"rowCount,omitempty"`
	AffectedRows *int64 `json:"affectedRows,omitempty"`
	IsQuery      bool   `json:"isQuery"`
	OK           bool   `json:"ok"`
	Error        string `json:"error,omitempty"`
	Starred      bool   `json:"starred,omitempty"`
}

type SQLWorkspaceState struct {
	ConnectionID string            `json:"connection_id"`
	Exists       bool              `json:"exists"`
	ActiveDB     string            `json:"active_db"`
	ActiveTabID  string            `json:"active_tab_id"`
	SubTabs      []SQLSubTab       `json:"sub_tabs"`
	History      []SQLHistoryEntry `json:"history"`
	UpdatedAt    time.Time         `json:"updated_at,omitempty"`
}

type SQLWorkspaceStatePatch struct {
	ActiveDB     *string           `json:"active_db,omitempty"`
	ActiveTabID  *string           `json:"active_tab_id,omitempty"`
	SubTabs      *[]SQLSubTab      `json:"sub_tabs,omitempty"`
	History      *[]SQLHistoryEntry `json:"history,omitempty"`
	MergeHistory []SQLHistoryEntry `json:"merge_history,omitempty"`
}

func normalizeSQLSubTabs(tabs []SQLSubTab) []SQLSubTab {
	out := make([]SQLSubTab, 0, len(tabs))
	seen := make(map[string]bool, len(tabs))
	for _, t := range tabs {
		if t.Kind != "" && t.Kind != "query" {
			continue
		}
		id := strings.TrimSpace(t.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		t.ID = id
		t.Kind = "query"
		if strings.TrimSpace(t.Title) == "" {
			t.Title = fmt.Sprintf("查询 %d", len(out)+1)
		}
		out = append(out, t)
	}
	return out
}

func capSQLHistory(items []SQLHistoryEntry) []SQLHistoryEntry {
	if len(items) <= MaxSQLHistoryItems {
		if items == nil {
			return []SQLHistoryEntry{}
		}
		return items
	}
	// Preserve starred items even if total exceeds MaxSQLHistoryItems.
	out := make([]SQLHistoryEntry, 0, MaxSQLHistoryItems)
	starredExtra := make([]SQLHistoryEntry, 0)
	for i, item := range items {
		if i < MaxSQLHistoryItems {
			out = append(out, item)
		} else if item.Starred {
			starredExtra = append(starredExtra, item)
		}
	}
	if len(starredExtra) == 0 {
		return out
	}
	// Replace oldest unstarred entries in out with extra starred entries.
	for _, star := range starredExtra {
		replaced := false
		for j := len(out) - 1; j >= 0; j-- {
			if !out[j].Starred {
				out[j] = star
				replaced = true
				break
			}
		}
		if !replaced {
			break
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].ExecutedAt > out[j].ExecutedAt
	})
	return out
}

// MergeSQLHistory merges multiple SQL execution history slices, deduplicating by
// (trimmed SQL, database), preserving Starred=true if any copy was starred, keeping
// the newest ExecutedAt, and sorting newest-first.
func MergeSQLHistory(groups ...[]SQLHistoryEntry) []SQLHistoryEntry {
	type key struct {
		sql string
		db  string
	}
	byKey := make(map[key]SQLHistoryEntry)
	for _, list := range groups {
		for _, item := range list {
			trimmed := strings.TrimSpace(item.SQL)
			if trimmed == "" {
				continue
			}
			k := key{sql: trimmed, db: item.Database}
			if prev, exists := byKey[k]; exists {
				starred := prev.Starred || item.Starred
				if item.ExecutedAt > prev.ExecutedAt {
					item.Starred = starred
					byKey[k] = item
				} else {
					prev.Starred = starred
					byKey[k] = prev
				}
			} else {
				if strings.TrimSpace(item.ID) == "" {
					item.ID = fmt.Sprintf("h-%d-%d", item.ExecutedAt, len(byKey))
				}
				byKey[k] = item
			}
		}
	}
	merged := make([]SQLHistoryEntry, 0, len(byKey))
	for _, v := range byKey {
		merged = append(merged, v)
	}
	sort.SliceStable(merged, func(i, j int) bool {
		if merged[i].ExecutedAt != merged[j].ExecutedAt {
			return merged[i].ExecutedAt > merged[j].ExecutedAt
		}
		return merged[i].ID > merged[j].ID
	})
	return capSQLHistory(merged)
}

func (s *Store) GetSQLWorkspaceState(connID string) (SQLWorkspaceState, error) {
	state := SQLWorkspaceState{
		ConnectionID: connID,
		Exists:       false,
		SubTabs:      []SQLSubTab{},
		History:      []SQLHistoryEntry{},
	}
	var subTabsRaw, historyRaw string
	err := s.db.QueryRow(
		`SELECT active_db, active_tab_id, sub_tabs_json, history_json, updated_at
		 FROM sql_workspace_state
		 WHERE connection_id = ?`,
		connID,
	).Scan(&state.ActiveDB, &state.ActiveTabID, &subTabsRaw, &historyRaw, &state.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	state.Exists = true
	if strings.TrimSpace(subTabsRaw) != "" {
		var tabs []SQLSubTab
		if json.Unmarshal([]byte(subTabsRaw), &tabs) == nil {
			state.SubTabs = normalizeSQLSubTabs(tabs)
		}
	}
	if strings.TrimSpace(historyRaw) != "" {
		var hist []SQLHistoryEntry
		if json.Unmarshal([]byte(historyRaw), &hist) == nil {
			state.History = capSQLHistory(hist)
		}
	}
	return state, nil
}

func (s *Store) SaveSQLWorkspaceState(connID string, patch SQLWorkspaceStatePatch) (SQLWorkspaceState, error) {
	cur, err := s.GetSQLWorkspaceState(connID)
	if err != nil {
		return SQLWorkspaceState{}, err
	}

	if patch.ActiveDB != nil {
		cur.ActiveDB = strings.TrimSpace(*patch.ActiveDB)
	}
	if patch.SubTabs != nil {
		cur.SubTabs = normalizeSQLSubTabs(*patch.SubTabs)
	}
	if patch.ActiveTabID != nil {
		cur.ActiveTabID = strings.TrimSpace(*patch.ActiveTabID)
	}
	if cur.ActiveTabID != "" && len(cur.SubTabs) > 0 {
		found := false
		for _, t := range cur.SubTabs {
			if t.ID == cur.ActiveTabID {
				found = true
				break
			}
		}
		if !found {
			cur.ActiveTabID = cur.SubTabs[0].ID
		}
	} else if cur.ActiveTabID == "" && len(cur.SubTabs) > 0 {
		cur.ActiveTabID = cur.SubTabs[0].ID
	}

	if patch.History != nil {
		cur.History = capSQLHistory(*patch.History)
	}
	if len(patch.MergeHistory) > 0 {
		cur.History = MergeSQLHistory(cur.History, patch.MergeHistory)
	}

	subTabsJSON, err := json.Marshal(cur.SubTabs)
	if err != nil {
		return SQLWorkspaceState{}, err
	}
	historyJSON, err := json.Marshal(cur.History)
	if err != nil {
		return SQLWorkspaceState{}, err
	}
	now := time.Now().UTC()
	_, err = s.db.Exec(
		`INSERT INTO sql_workspace_state (connection_id, active_db, active_tab_id, sub_tabs_json, history_json, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(connection_id) DO UPDATE SET
			active_db = excluded.active_db,
			active_tab_id = excluded.active_tab_id,
			sub_tabs_json = excluded.sub_tabs_json,
			history_json = excluded.history_json,
			updated_at = excluded.updated_at`,
		connID, cur.ActiveDB, cur.ActiveTabID, string(subTabsJSON), string(historyJSON), now,
	)
	if err != nil {
		return SQLWorkspaceState{}, err
	}
	cur.Exists = true
	cur.UpdatedAt = now
	return cur, nil
}

func decodeWebKitStorageValue(raw any) string {
	switch v := raw.(type) {
	case string:
		return v
	case []byte:
		if len(v) == 0 {
			return ""
		}
		if len(v)%2 == 0 {
			u16 := make([]uint16, len(v)/2)
			for i := 0; i < len(u16); i++ {
				u16[i] = binary.LittleEndian.Uint16(v[i*2 : i*2+2])
			}
			// Strip optional UTF-16 BOM
			if len(u16) > 0 && u16[0] == 0xFEFF {
				u16 = u16[1:]
			}
			return string(utf16.Decode(u16))
		}
		return string(v)
	default:
		return ""
	}
}

func hasNonEmptySQLTab(tabs []SQLSubTab) bool {
	for _, t := range tabs {
		if strings.TrimSpace(t.SQL) != "" {
			return true
		}
	}
	return false
}

// DefaultDarwinWebKitBaseDir returns the default macOS WKWebView WebsiteData directory for DevDock.
func DefaultDarwinWebKitBaseDir() string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, "Library", "WebKit", "com.devdock.desktop", "WebsiteData", "Default")
}

// MigrateLegacyWebKitSQLState performs a one-time, read-only scan across all macOS WKWebView
// port-isolated LocalStorage databases (e.g. 127.0.0.1:19820, 19821, ...) and merges all
// scattered SQL execution histories, sub-tabs, and active databases into SQLite.
func (s *Store) MigrateLegacyWebKitSQLState(webkitBaseDir string) (int, error) {
	var marker map[string]any
	done, _, err := s.GetIntegration(sqlWebKitMigrationProvider, &marker, nil)
	if err != nil {
		return 0, err
	}
	if done {
		return 0, nil
	}

	if strings.TrimSpace(webkitBaseDir) == "" {
		webkitBaseDir = DefaultDarwinWebKitBaseDir()
	}
	if webkitBaseDir == "" {
		_ = s.SaveIntegration(sqlWebKitMigrationProvider, map[string]any{"migrated": 0, "skipped": true}, nil)
		return 0, nil
	}

	pattern := filepath.Join(webkitBaseDir, "*", "*", "LocalStorage", "localstorage.sqlite3")
	dbFiles, err := filepath.Glob(pattern)
	if err != nil || len(dbFiles) == 0 {
		_ = s.SaveIntegration(sqlWebKitMigrationProvider, map[string]any{"migrated": 0, "files": 0}, nil)
		return 0, nil
	}

	// Load currently valid connection IDs so foreign-key inserts never fail on deleted connections.
	validConns := make(map[string]bool)
	cRows, err := s.db.Query(`SELECT id FROM connections`)
	if err != nil {
		return 0, err
	}
	for cRows.Next() {
		var id string
		if cRows.Scan(&id) == nil {
			validConns[id] = true
		}
	}
	_ = cRows.Close()

	type originSnap struct {
		freshness    int64
		hasDraftText bool
		subTabs      []SQLSubTab
		activeTabID  string
		activeDB     string
		history      []SQLHistoryEntry
	}

	perConn := make(map[string][]originSnap)

	for _, dbPath := range dbFiles {
		info, statErr := os.Stat(dbPath)
		if statErr != nil || info.IsDir() {
			continue
		}
		fileModMs := info.ModTime().UnixMilli()

		wkDB, cleanupCopy, openErr := openSQLiteSnapshotCopy(dbPath)
		if openErr != nil {
			continue
		}
		rows, qErr := wkDB.Query(`SELECT key, value FROM ItemTable WHERE key LIKE 'devdock.sql.%'`)
		if qErr != nil {
			_ = wkDB.Close()
			cleanupCopy()
			continue
		}

		// Group keys inside this single origin file by connection ID.
		byConn := make(map[string]*originSnap)
		getSnap := func(connID string) *originSnap {
			sn, ok := byConn[connID]
			if !ok {
				sn = &originSnap{freshness: fileModMs}
				byConn[connID] = sn
			}
			return sn
		}

		for rows.Next() {
			var k string
			var rawVal any
			if rows.Scan(&k, &rawVal) != nil {
				continue
			}
			val := decodeWebKitStorageValue(rawVal)
			switch {
			case strings.HasPrefix(k, "devdock.sql.history.v1."):
				connID := strings.TrimPrefix(k, "devdock.sql.history.v1.")
				if !validConns[connID] {
					continue
				}
				var list []SQLHistoryEntry
				if json.Unmarshal([]byte(val), &list) == nil && len(list) > 0 {
					sn := getSnap(connID)
					sn.history = list
					for _, item := range list {
						if item.ExecutedAt > sn.freshness {
							sn.freshness = item.ExecutedAt
						}
					}
				}
			case strings.HasPrefix(k, "devdock.sql.subtabs.v1."):
				connID := strings.TrimPrefix(k, "devdock.sql.subtabs.v1.")
				if !validConns[connID] {
					continue
				}
				var parsed struct {
					Tabs     []SQLSubTab `json:"tabs"`
					ActiveID string      `json:"activeId"`
				}
				if json.Unmarshal([]byte(val), &parsed) == nil {
					tabs := normalizeSQLSubTabs(parsed.Tabs)
					if len(tabs) > 0 {
						sn := getSnap(connID)
						sn.subTabs = tabs
						sn.activeTabID = parsed.ActiveID
						sn.hasDraftText = hasNonEmptySQLTab(tabs)
					}
				}
			case strings.HasPrefix(k, "devdock.sql.draft."):
				connID := strings.TrimPrefix(k, "devdock.sql.draft.")
				if !validConns[connID] || strings.TrimSpace(val) == "" {
					continue
				}
				sn := getSnap(connID)
				if len(sn.subTabs) == 0 {
					sn.subTabs = []SQLSubTab{{
						ID:    "query-1",
						Title: "查询 1",
						Kind:  "query",
						SQL:   val,
					}}
					sn.activeTabID = "query-1"
					sn.hasDraftText = true
				}
			case strings.HasPrefix(k, "devdock.sql.activeDB."):
				connID := strings.TrimPrefix(k, "devdock.sql.activeDB.")
				if !validConns[connID] || strings.TrimSpace(val) == "" {
					continue
				}
				sn := getSnap(connID)
				sn.activeDB = strings.TrimSpace(val)
			}
		}
		_ = rows.Close()
		_ = wkDB.Close()
		cleanupCopy()

		for connID, sn := range byConn {
			perConn[connID] = append(perConn[connID], *sn)
		}
	}

	migratedCount := 0
	for connID, snaps := range perConn {
		// Merge ALL histories from ALL port origins!
		histGroups := make([][]SQLHistoryEntry, 0, len(snaps))
		var bestTabsSnap *originSnap
		var bestDBSnap *originSnap

		for i := range snaps {
			sn := &snaps[i]
			if len(sn.history) > 0 {
				histGroups = append(histGroups, sn.history)
			}
			if len(sn.subTabs) > 0 {
				if bestTabsSnap == nil ||
					(sn.hasDraftText && !bestTabsSnap.hasDraftText) ||
					(sn.hasDraftText == bestTabsSnap.hasDraftText && sn.freshness > bestTabsSnap.freshness) {
					bestTabsSnap = sn
				}
			}
			if sn.activeDB != "" {
				if bestDBSnap == nil || sn.freshness > bestDBSnap.freshness {
					bestDBSnap = sn
				}
			}
		}

		mergedHist := MergeSQLHistory(histGroups...)
		patch := SQLWorkspaceStatePatch{
			MergeHistory: mergedHist,
		}
		if bestTabsSnap != nil {
			tabs := bestTabsSnap.subTabs
			activeID := bestTabsSnap.activeTabID
			patch.SubTabs = &tabs
			patch.ActiveTabID = &activeID
		}
		if bestDBSnap != nil {
			db := bestDBSnap.activeDB
			patch.ActiveDB = &db
		}
		if len(patch.MergeHistory) == 0 && patch.SubTabs == nil && patch.ActiveDB == nil {
			continue
		}
		if _, saveErr := s.SaveSQLWorkspaceState(connID, patch); saveErr == nil {
			migratedCount++
		}
	}

	_ = s.SaveIntegration(sqlWebKitMigrationProvider, map[string]any{
		"migrated": migratedCount,
		"files":    len(dbFiles),
		"at":       time.Now().UTC().Format(time.RFC3339),
	}, nil)

	return migratedCount, nil
}

func copyFileIfExists(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

// openSQLiteSnapshotCopy copies a SQLite database (plus any -wal/-shm sidecars) into a temp
// directory so we can safely read WKWebView WAL databases without locking or mutating live files.
func openSQLiteSnapshotCopy(srcPath string) (*sql.DB, func(), error) {
	tmpDir, err := os.MkdirTemp("", "devdock-wk-mig-*")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() { _ = os.RemoveAll(tmpDir) }

	dstMain := filepath.Join(tmpDir, "localstorage.sqlite3")
	if err := copyFileIfExists(srcPath, dstMain); err != nil {
		cleanup()
		return nil, nil, err
	}
	_ = copyFileIfExists(srcPath+"-wal", dstMain+"-wal")
	_ = copyFileIfExists(srcPath+"-shm", dstMain+"-shm")

	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(1000)", dstMain))
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	return db, cleanup, nil
}
