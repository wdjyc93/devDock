package ai

import (
	"fmt"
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

func TestBuildSQLMemoryContextLargeSchemaBudgetAndDomainRanking(t *testing.T) {
	tables := make([]sqldriver.TableMemory, 0, 6405)
	for i := 0; i < 6400; i++ {
		tables = append(tables, sqldriver.TableMemory{
			Database: "ecology",
			Name:     fmt.Sprintf("aaa_temp_%04d", i),
			Comment:  "临时归档数据表",
			Columns: []sqldriver.ColumnInfo{
				{Name: "id", DataType: "bigint", PrimaryKey: true},
				{Name: "remark", DataType: "varchar(255)"},
			},
		})
	}
	tables = append(tables,
		sqldriver.TableMemory{
			Database: "ecology",
			Name:     "workflow_base",
			Comment:  "流程定义基础表",
			Columns: []sqldriver.ColumnInfo{
				{Name: "id", DataType: "int", PrimaryKey: true},
				{Name: "workflowname", DataType: "varchar(200)", Comment: "流程名称"},
				{Name: "formid", DataType: "int", Comment: "表单ID"},
			},
		},
		sqldriver.TableMemory{
			Database: "ecology",
			Name:     "workflow_requestbase",
			Comment:  "流程请求主表",
			Columns: []sqldriver.ColumnInfo{
				{Name: "requestid", DataType: "int", PrimaryKey: true},
				{Name: "workflowid", DataType: "int"},
				{Name: "createdate", DataType: "varchar(10)"},
			},
		},
	)
	snap := sqldriver.ConnectionSchemaSnapshot{
		Databases: []string{"ecology"},
		Tables:    tables,
	}

	ctx := BuildSQLMemoryContext("泛微", snap, "ecology", "", "帮我写今年销售政策申请流程的SQL", "connection")
	if len(ctx) > 26*1024 {
		t.Fatalf("expected large schema memory context <= 26KB, got %d bytes", len(ctx))
	}
	if !strings.Contains(ctx, "workflow_base") || !strings.Contains(ctx, "workflow_requestbase") {
		t.Fatalf("expected workflow tables to rank into context, got: %s", ctx)
	}
}

func TestBuildSQLMemoryContextWithKBBooosting(t *testing.T) {
	tables := make([]sqldriver.TableMemory, 0, 200)
	for i := 0; i < 180; i++ {
		tables = append(tables, sqldriver.TableMemory{
			Database: "mall4cloud_ods",
			Name:     fmt.Sprintf("ods_noise_%03d", i),
			Columns:  []sqldriver.ColumnInfo{{Name: "id", DataType: "bigint"}},
		})
	}
	tables = append(tables,
		sqldriver.TableMemory{
			Database: "mall4cloud_saas_scrm",
			Name:     "sys_user",
			Comment:  "员工表",
			Columns: []sqldriver.ColumnInfo{
				{Name: "sys_user_id", DataType: "bigint", PrimaryKey: true},
				{Name: "sys_user_code", DataType: "varchar(64)", Comment: "工号"},
			},
		},
		sqldriver.TableMemory{
			Database: "mall4cloud_saas_scrm",
			Name:     "wework_user",
			Comment:  "企微账号表",
			Columns: []sqldriver.ColumnInfo{
				{Name: "id", DataType: "bigint", PrimaryKey: true},
				{Name: "sys_user_id", DataType: "bigint"},
				{Name: "wx_user_id", DataType: "varchar(64)"},
			},
		},
	)
	snap := sqldriver.ConnectionSchemaSnapshot{
		Databases: []string{"mall4cloud_ods", "mall4cloud_saas_scrm"},
		Tables:    tables,
	}
	kb := []KBEntryContext{
		{
			ID:       "kb-1",
			Category: "relation",
			Title:    "工号与企业微信账号关联",
			Tags:     "sys_user, wework_user, 工号, 企微",
			Content:  "sys_user.sys_user_code 为工号，通过 sys_user_id 关联 wework_user",
		},
	}

	ctx := BuildSQLMemoryContextWithKB("腾讯云数仓", snap, "", "", kb, "帮我查工号 13273 关联的企业微信", "connection")
	if !strings.Contains(ctx, "连接知识库") || !strings.Contains(ctx, "工号与企业微信账号关联") {
		t.Fatalf("expected KB section in context, got: %s", ctx)
	}
	if !strings.Contains(ctx, "sys_user_code") || !strings.Contains(ctx, "wx_user_id") {
		t.Fatalf("expected KB-boosted table columns expanded in context, got: %s", ctx)
	}
	if len(ctx) > 8*1024 {
		t.Fatalf("expected strong KB hit to trim context <= 8KB, got %d bytes", len(ctx))
	}
}
