package api

import (
	"strings"
	"testing"

	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/storage"
)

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

func TestDescribePacketFallbackHelpers(t *testing.T) {
	db, tbl, ok := parseDescribeTarget("DESCRIBE `mall4cloud_saas_scrm`.`wework_user`;", "default_db")
	if !ok || db != "mall4cloud_saas_scrm" || tbl != "wework_user" {
		t.Fatalf("unexpected parseDescribeTarget result: ok=%v db=%q tbl=%q", ok, db, tbl)
	}
	db2, tbl2, ok2 := parseDescribeTarget("DESC wework_deposit", "mall4cloud_saas_scrm")
	if !ok2 || db2 != "mall4cloud_saas_scrm" || tbl2 != "wework_deposit" {
		t.Fatalf("unexpected parseDescribeTarget default db result: ok=%v db=%q tbl=%q", ok2, db2, tbl2)
	}
	if _, _, bad := parseDescribeTarget("DESCRIBE bad; DROP TABLE x", "db"); bad {
		t.Fatalf("expected malicious DESCRIBE target rejected")
	}
	fb := buildDescribeFallbackSQL("mall4cloud_saas_scrm", "wework_user")
	if fb == "" {
		t.Fatalf("expected fallback SQL")
	}
}

func TestParseKBImportChunks(t *testing.T) {
	md := `# 企微账号关联
sys_user.sys_user_code 关联 wework_user.sys_user_id

## 常见 SQL 模板
` + "```sql\nSELECT * FROM mall4cloud_saas_scrm.wework_user LIMIT 10;\n```"
	items := parseKBImportChunks(md, "doc", "notes.md")
	if len(items) != 2 {
		t.Fatalf("expected 2 parsed KB items, got %d", len(items))
	}
	if items[0].Category != "relation" || items[1].Category != "sql_template" {
		t.Fatalf("unexpected inferred categories: %+v", items)
	}
}

func TestBuildAutoKBEntriesFromSchema(t *testing.T) {
	conn := storage.Connection{
		ID:   "conn-1",
		Type: "mysql",
		Name: "腾讯云_数仓_sharkcloud",
	}
	snapJSON := `{"databases":["mall4cloud_saas_scrm"],"tables":[{"database":"mall4cloud_saas_scrm","name":"sys_user","comment":"员工表","columns":[{"name":"sys_user_id","data_type":"bigint"},{"name":"sys_user_code","data_type":"varchar"}]},{"database":"mall4cloud_saas_scrm","name":"wework_user","comment":"企微表","columns":[{"name":"id","data_type":"bigint"},{"name":"sys_user_id","data_type":"bigint"}]}]}`
	_ = sqldriver.ConnectionSchemaSnapshot{}
	entries := buildAutoKBEntries(conn, storage.SchemaMemoryRecord{
		ConnectionID: "conn-1",
		SourceType:   "mysql",
		SnapshotJSON: snapJSON,
	}, []storage.SavedQuery{
		{Title: "查企微绑定", Kind: "sql", Content: "SELECT * FROM wework_user LIMIT 10"},
	})
	if len(entries) < 4 {
		t.Fatalf("expected dialect rule + db overview + join relation + saved query, got %d", len(entries))
	}
	var hasRule, hasRelation, hasDoc, hasTemplate bool
	for _, e := range entries {
		switch e.Category {
		case "rule":
			hasRule = true
		case "relation":
			if strings.Contains(e.Content, "sys_user_id") {
				hasRelation = true
			}
		case "doc":
			if strings.Contains(e.Title, "mall4cloud_saas_scrm") {
				hasDoc = true
			}
		case "sql_template":
			hasTemplate = true
		}
	}
	if !hasRule || !hasRelation || !hasDoc || !hasTemplate {
		t.Fatalf("missing expected auto KB categories: rule=%v rel=%v doc=%v tpl=%v", hasRule, hasRelation, hasDoc, hasTemplate)
	}
}

func TestExtractAutoKBTagsPrioritizesTables(t *testing.T) {
	sql := `SELECT wu.id AS wework_user_id, wu.wechat_id, wi.name AS wechat_name, wu.sys_user_id, su.code AS sys_user_code, su.nick_name, wu.tenant_id
		FROM mall4cloud_saas_scrm.wework_user wu
		LEFT JOIN mall4cloud_saas_scrm.wechat_info wi ON wi.id = wu.wechat_id
		LEFT JOIN mall4cloud_saas_admin.sys_user su ON su.sys_user_id = wu.sys_user_id`
	tags := extractAutoKBTags(sql)
	if !strings.Contains(tags, "mall4cloud_saas_scrm.wework_user") ||
		!strings.Contains(tags, "mall4cloud_saas_scrm.wechat_info") ||
		!strings.Contains(tags, "mall4cloud_saas_admin.sys_user") {
		t.Fatalf("expected qualified db.table names prioritized in tags, got: %q", tags)
	}
	if strings.Contains(tags, "wu.id") || strings.Contains(tags, "wi.name") {
		t.Fatalf("did not expect table alias columns in tags, got: %q", tags)
	}
}

func TestValidateSQLAgainstSnapshot(t *testing.T) {
	snap := sqldriver.ConnectionSchemaSnapshot{
		Databases: []string{"mall4cloud_saas_admin", "mall4cloud_saas_scrm"},
		Tables: []sqldriver.TableMemory{
			{
				Database: "mall4cloud_saas_admin",
				Name:     "sys_user",
				Columns: []sqldriver.ColumnInfo{
					{Name: "sys_user_id", DataType: "bigint", PrimaryKey: true},
					{Name: "code", DataType: "varchar(64)"},
					{Name: "nick_name", DataType: "varchar(64)"},
				},
			},
			{
				Database: "mall4cloud_saas_scrm",
				Name:     "wework_user",
				Columns: []sqldriver.ColumnInfo{
					{Name: "id", DataType: "bigint", PrimaryKey: true},
					{Name: "wechat_id", DataType: "bigint"},
					{Name: "sys_user_id", DataType: "bigint"},
					{Name: "user_id", DataType: "varchar(64)"},
				},
			},
			{
				Database: "mall4cloud_saas_scrm",
				Name:     "wechat_info",
				Columns: []sqldriver.ColumnInfo{
					{Name: "id", DataType: "bigint", PrimaryKey: true},
					{Name: "name", DataType: "varchar(128)"},
				},
			},
		},
	}

	// Valid multi-table query with output aliases
	okSQL := `SELECT wu.id AS wework_user_id, wi.name AS wechat_name, su.code AS emp_code
		FROM mall4cloud_saas_scrm.wework_user wu
		LEFT JOIN mall4cloud_saas_scrm.wechat_info wi ON wi.id = wu.wechat_id
		LEFT JOIN mall4cloud_saas_admin.sys_user su ON su.sys_user_id = wu.sys_user_id
		WHERE wu.user_id = '13273' LIMIT 20`
	if err := validateSQLAgainstSnapshot(snap, "mall4cloud_saas_scrm", okSQL); err != nil {
		t.Fatalf("expected valid SQL allowed, got: %v", err)
	}

	// Hallucinated DB
	if err := validateSQLAgainstSnapshot(snap, "mall4cloud_saas_scrm", "SELECT * FROM mall4cloud_saas_rbac.sys_user WHERE code = '13273'"); err == nil || !strings.Contains(err.Error(), "mall4cloud_saas_admin.sys_user") {
		t.Fatalf("expected hallucinated DB blocked with hint, got: %v", err)
	}

	// Hallucinated single-table WHERE column (`id` / `mobile` on sys_user)
	if err := validateSQLAgainstSnapshot(snap, "mall4cloud_saas_admin", "SELECT * FROM mall4cloud_saas_admin.sys_user WHERE id IN (1, 2) LIMIT 10"); err == nil || !strings.Contains(err.Error(), "sys_user_id") {
		t.Fatalf("expected hallucinated id column blocked with real columns, got: %v", err)
	}
	if err := validateSQLAgainstSnapshot(snap, "mall4cloud_saas_admin", "SELECT * FROM mall4cloud_saas_admin.sys_user WHERE code = '13273' OR mobile = '185'"); err == nil || !strings.Contains(err.Error(), "mobile") {
		t.Fatalf("expected hallucinated mobile column blocked, got: %v", err)
	}

	// Hallucinated alias.col
	if err := validateSQLAgainstSnapshot(snap, "mall4cloud_saas_scrm", "SELECT su.id FROM mall4cloud_saas_admin.sys_user su WHERE su.code = '13273'"); err == nil || !strings.Contains(err.Error(), "su.id") {
		t.Fatalf("expected hallucinated alias column blocked, got: %v", err)
	}
}
