package sqldriver

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/csv"
	"fmt"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func TestIsQuerySQL(t *testing.T) {
	cases := []struct {
		name string
		sql  string
		want bool
	}{
		{"plain select", "SELECT * FROM users", true},
		{"leading line comment", "-- CREATE OR REPLACE VIEW foo AS\nSELECT 1", true},
		{"leading hash comment", "# comment\nSELECT 1", true},
		{"leading block comment", "/* header comment */\nSELECT 1", true},
		{"mixed comments", "  /* a */\n  -- b\n  # c\n  WITH cte AS (SELECT 1) SELECT * FROM cte", true},
		{"show create", "SHOW CREATE TABLE users", true},
		{"explain query", "/* trace */\nEXPLAIN SELECT 1", true},
		{"insert with comment", "-- seed\nINSERT INTO t VALUES (1)", false},
		{"update", "UPDATE t SET a = 1 WHERE id = 2", false},
		{"delete", "DELETE FROM t WHERE id = 1", false},
		{"comment only", "-- just a comment", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isQuerySQL(tc.sql); got != tc.want {
				t.Fatalf("isQuerySQL(%q) = %v, want %v", tc.sql, got, tc.want)
			}
		})
	}
}

func TestApplyQueryLimit(t *testing.T) {
	cases := []struct {
		name    string
		sql     string
		maxRows int
		want    string
	}{
		{
			name:    "append limit to plain select",
			sql:     "SELECT * FROM orders",
			maxRows: 100,
			want:    "SELECT * FROM orders LIMIT 101",
		},
		{
			name:    "strip trailing semicolon",
			sql:     "SELECT * FROM orders WHERE id > 1;",
			maxRows: 100,
			want:    "SELECT * FROM orders WHERE id > 1 LIMIT 101",
		},
		{
			name:    "keep existing top level limit",
			sql:     "SELECT * FROM orders LIMIT 20",
			maxRows: 100,
			want:    "SELECT * FROM orders LIMIT 20",
		},
		{
			name:    "append limit when limit is only inside subquery",
			sql:     "SELECT * FROM (SELECT * FROM orders LIMIT 500) t",
			maxRows: 100,
			want:    "SELECT * FROM (SELECT * FROM orders LIMIT 500) t LIMIT 101",
		},
		{
			name:    "do not touch show statement",
			sql:     "SHOW TABLES",
			maxRows: 100,
			want:    "SHOW TABLES",
		},
		{
			name:    "handle trailing line comment",
			sql:     "SELECT * FROM orders -- active",
			maxRows: 100,
			want:    "SELECT * FROM orders -- active\nLIMIT 101",
		},
		{
			name:    "handle leading comment",
			sql:     "-- view draft\nSELECT * FROM orders",
			maxRows: 100,
			want:    "-- view draft\nSELECT * FROM orders LIMIT 101",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := applyQueryLimit(tc.sql, tc.maxRows); got != tc.want {
				t.Fatalf("applyQueryLimit(%q, %d) = %q, want %q", tc.sql, tc.maxRows, got, tc.want)
			}
		})
	}
}

func TestSplitSQLStatements(t *testing.T) {
	script := `
-- batch seed
INSERT INTO sys_user (Id, Name) VALUES (1, 'a;b');
INSERT INTO sys_user (Id, Name) VALUES (2, 'c''d;e'); /* ; */
# trailing comment;
INSERT INTO sys_user (Id, Name) VALUES (3, 'f')
`
	got := SplitSQLStatements(script)
	if len(got) != 3 {
		t.Fatalf("expected 3 statements, got %d: %#v", len(got), got)
	}
}

func TestStreamQueryToCSVExceeds10kAndTruncatesCleanly(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()

	if _, err := db.Exec(`CREATE TABLE orders (id INTEGER PRIMARY KEY, company TEXT, note TEXT)`); err != nil {
		t.Fatalf("create table: %v", err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO orders (id, company, note) VALUES (?, ?, ?)`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	const totalRows = 12500
	for i := 1; i <= totalRows; i++ {
		var note any
		if i%3 == 0 {
			note = nil
		} else {
			note = fmt.Sprintf(`备注,%d "含引号"`, i)
		}
		if _, err := stmt.Exec(i, fmt.Sprintf("公司_%d", i), note); err != nil {
			t.Fatalf("insert %d: %v", i, err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	// 1. Export all 12,500 rows (exceeds UI 10,000 limit)
	var buf bytes.Buffer
	res, err := streamQueryToCSV(context.Background(), db, "SELECT id, company, note FROM orders ORDER BY id", 500000, &buf)
	if err != nil {
		t.Fatalf("streamQueryToCSV full failed: %v", err)
	}
	if res.RowCount != totalRows || res.Truncated {
		t.Fatalf("expected %d rows truncated=false, got rows=%d truncated=%v", totalRows, res.RowCount, res.Truncated)
	}
	raw := buf.Bytes()
	if !bytes.HasPrefix(raw, []byte{0xEF, 0xBB, 0xBF}) {
		t.Fatalf("missing UTF-8 BOM prefix")
	}
	records, err := csv.NewReader(bytes.NewReader(raw[3:])).ReadAll()
	if err != nil {
		t.Fatalf("parse csv: %v", err)
	}
	if len(records) != totalRows+1 {
		t.Fatalf("expected %d csv lines (header+rows), got %d", totalRows+1, len(records))
	}
	if records[0][0] != "id" || records[0][1] != "company" || records[0][2] != "note" {
		t.Fatalf("unexpected header: %#v", records[0])
	}
	if records[1][1] != "公司_1" || records[1][2] != `备注,1 "含引号"` {
		t.Fatalf("unexpected row 1: %#v", records[1])
	}
	if records[3][2] != "" {
		t.Fatalf("expected NULL note on row 3 to be empty string, got %q", records[3][2])
	}

	// 2. Cap at maxRows=120 -> truncated=true, exact 120 data rows
	buf.Reset()
	resCap, err := streamQueryToCSV(context.Background(), db, "SELECT id, company, note FROM orders ORDER BY id", 120, &buf)
	if err != nil {
		t.Fatalf("streamQueryToCSV capped failed: %v", err)
	}
	if resCap.RowCount != 120 || !resCap.Truncated {
		t.Fatalf("expected 120 rows truncated=true, got rows=%d truncated=%v", resCap.RowCount, resCap.Truncated)
	}
	capRecords, err := csv.NewReader(bytes.NewReader(buf.Bytes()[3:])).ReadAll()
	if err != nil {
		t.Fatalf("parse capped csv: %v", err)
	}
	if len(capRecords) != 121 {
		t.Fatalf("expected 121 csv lines (header+120), got %d", len(capRecords))
	}

	// 3. Progress callback reports querying -> streaming -> finalizing with accurate final rows & bytes
	buf.Reset()
	var events []ExportCSVProgress
	resProg, err := streamQueryToCSVWithProgress(
		context.Background(),
		db,
		"SELECT id, company, note FROM orders ORDER BY id",
		500000,
		&buf,
		time.Time{},
		func(p ExportCSVProgress) {
			events = append(events, p)
		},
	)
	if err != nil {
		t.Fatalf("streamQueryToCSVWithProgress failed: %v", err)
	}
	if len(events) < 3 {
		t.Fatalf("expected at least 3 progress events (querying, streaming, finalizing), got %d: %#v", len(events), events)
	}
	if events[0].Phase != "querying" {
		t.Fatalf("expected first phase querying, got %q", events[0].Phase)
	}
	last := events[len(events)-1]
	if last.Phase != "finalizing" || last.RowCount != resProg.RowCount || last.Bytes != int64(buf.Len()) {
		t.Fatalf("unexpected finalizing event: %#v (buf len=%d)", last, buf.Len())
	}
	var prevRows, prevBytes int64
	for _, ev := range events {
		if ev.RowCount < prevRows || ev.Bytes < prevBytes {
			t.Fatalf("progress went backwards: prev=(%d,%d) curr=%#v", prevRows, prevBytes, ev)
		}
		prevRows = ev.RowCount
		prevBytes = ev.Bytes
	}
}
