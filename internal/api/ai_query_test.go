package api

import "testing"

func TestValidateAIReadOnlySQL(t *testing.T) {
	allowCases := []string{
		"SELECT id, workflowname, formid FROM ecology.workflow_base WHERE workflowname LIKE '%销售%' LIMIT 20",
		"SHOW FULL COLUMNS FROM ecology.formtable_main_123",
		"DESCRIBE ecology.workflow_requestbase",
		"EXPLAIN SELECT * FROM orders WHERE id = 1",
		"WITH cte AS (SELECT id FROM orders) SELECT * FROM cte LIMIT 10",
	}
	for _, sql := range allowCases {
		if err := validateAIReadOnlySQL("prod", sql); err != nil {
			t.Fatalf("expected read-only SQL allowed in prod, got err=%v for %q", err, sql)
		}
	}

	blockCases := []string{
		"",
		"INSERT INTO t VALUES (1)",
		"UPDATE t SET a = 1 WHERE id = 1",
		"DELETE FROM t WHERE id = 1",
		"DROP TABLE t",
		"TRUNCATE TABLE t",
		"SELECT 1; DELETE FROM t WHERE id = 1",
		"CREATE TABLE x (id INT)",
	}
	for _, sql := range blockCases {
		if err := validateAIReadOnlySQL("local", sql); err == nil {
			t.Fatalf("expected non-read-only SQL blocked even in local env: %q", sql)
		}
	}
}

func TestValidateAIReadOnlyES(t *testing.T) {
	if _, _, err := validateAIReadOnlyES("prod", "GET", "/_cat/indices?v"); err != nil {
		t.Fatalf("expected GET /_cat/indices allowed: %v", err)
	}
	if _, _, err := validateAIReadOnlyES("prod", "POST", "/orders/_search"); err != nil {
		t.Fatalf("expected POST /_search allowed: %v", err)
	}
	for _, tc := range []struct {
		method string
		path   string
	}{
		{"DELETE", "/orders"},
		{"PUT", "/orders/_doc/1"},
		{"POST", "/orders/_delete_by_query"},
		{"POST", "/orders/_update_by_query"},
	} {
		if _, _, err := validateAIReadOnlyES("local", tc.method, tc.path); err == nil {
			t.Fatalf("expected ES mutation blocked even in local env: %s %s", tc.method, tc.path)
		}
	}
}
