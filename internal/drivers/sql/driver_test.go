package sqldriver

import "testing"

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
