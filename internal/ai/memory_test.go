package ai

import (
	"strings"
	"testing"

	esdriver "devdock/internal/drivers/es"
	sqldriver "devdock/internal/drivers/sql"
)

func TestBuildSQLMemoryContextCrossDBRanking(t *testing.T) {
	snap := sqldriver.ConnectionSchemaSnapshot{
		Databases: []string{"ry-cloud", "ry-config", "pms_db"},
		Tables: []sqldriver.TableMemory{
			{
				Database: "ry-cloud",
				Name:     "sys_social",
				Columns: []sqldriver.ColumnInfo{
					{Name: "id", DataType: "bigint", PrimaryKey: true},
				},
			},
			{
				Database: "pms_db",
				Name:     "customer_account",
				Comment:  "客户手机号与账户表",
				Columns: []sqldriver.ColumnInfo{
					{Name: "id", DataType: "bigint", PrimaryKey: true},
					{Name: "phone", DataType: "varchar(20)", Comment: "客户手机号"},
				},
			},
		},
	}

	ctx := BuildSQLMemoryContext("本地mysql", snap, "ry-cloud", "customer_account 关联客户中心", "查找手机号字段在哪个库哪张表", "connection")
	if !strings.Contains(ctx, "pms_db") || !strings.Contains(ctx, "ry-config") {
		t.Fatalf("expected all databases in context, got: %s", ctx)
	}
	if !strings.Contains(ctx, "customer_account") || !strings.Contains(ctx, "客户手机号") {
		t.Fatalf("expected cross-db matched table and comment in context, got: %s", ctx)
	}
	if !strings.Contains(ctx, "customer_account 关联客户中心") {
		t.Fatalf("expected saved notes in context, got: %s", ctx)
	}
}

func TestBuildESMemoryContext(t *testing.T) {
	snap := esdriver.ClusterMappingSnapshot{
		ClusterName: "prod-es",
		Version:     "8.12.0",
		Indices: []esdriver.IndexMappingMemory{
			{
				Index: "orders-2026",
				Fields: []esdriver.FieldInfo{
					{Path: "order_no.keyword", Type: "keyword"},
				},
			},
			{
				Index: "logs-2026",
				Fields: []esdriver.FieldInfo{
					{Path: "trace_id", Type: "keyword"},
				},
			},
		},
	}
	ctx := BuildESMemoryContext("日志ES", snap, "orders-2026", "", "查 trace_id 异常日志", "connection")
	if !strings.Contains(ctx, "logs-2026: trace_id(keyword)") {
		t.Fatalf("expected cross-index matched trace_id, got: %s", ctx)
	}
}
