package ai

import (
	"strings"
	"testing"
)

func TestExtractDevDockQueries(t *testing.T) {
	md := `我先核实流程表和业务表结构：
` + "```devdock_query\n" + `{"database":"ecology","sql":"SELECT id, workflowname, formid FROM ecology.workflow_base WHERE workflowname LIKE '%销售政策%' LIMIT 20"}` + "\n```\n" + `
顺便查一个 ES 索引：
` + "```devdock_query\n" + `POST /orders/_search
{"size":5,"query":{"match_all":{}}}` + "\n```\n" + `
以及普通代码块：
` + "```sql\nSELECT 1;\n```"

	specs := ExtractDevDockQueries(md)
	if len(specs) != 2 {
		t.Fatalf("expected 2 specs, got %d: %+v", len(specs), specs)
	}
	if specs[0].Database != "ecology" || !strings.Contains(specs[0].SQL, "workflow_base") {
		t.Fatalf("unexpected spec[0]: %+v", specs[0])
	}
	if specs[1].Method != "POST" || specs[1].Path != "/orders/_search" || !strings.Contains(specs[1].Body, `"size":5`) {
		t.Fatalf("unexpected spec[1]: %+v", specs[1])
	}
}

func TestDevDockQueryStreamFilter(t *testing.T) {
	starts := 0
	filter := NewDevDockQueryStreamFilter(func() {
		starts++
	})

	chunks := []string{
		"好的，我先",
		"查一下：\n",
		"``",
		"`devdock_query\n",
		"{\"database\":\"ecology\",",
		"\"sql\":\"SELECT 1\"}\n",
		"```\n",
		"这是正常的 SQL：\n",
		"```sql\nSELECT * FROM ecology.workflow_base;\n```",
	}

	var visible strings.Builder
	for _, c := range chunks {
		visible.WriteString(filter.Write(c))
	}
	visible.WriteString(filter.Flush())

	out := visible.String()
	if starts != 1 {
		t.Fatalf("expected 1 start callback, got %d", starts)
	}
	if strings.Contains(out, "devdock_query") || strings.Contains(out, "SELECT 1") {
		t.Fatalf("expected devdock_query fence stripped from stream, got:\n%s", out)
	}
	if !strings.Contains(out, "好的，我先查一下：\n") || !strings.Contains(out, "```sql\nSELECT * FROM ecology.workflow_base;\n```") {
		t.Fatalf("expected prose and normal sql block intact, got:\n%s", out)
	}
}

func TestBuildPromptReadOnlyQueryInstructions(t *testing.T) {
	p := BuildPrompt(StreamRequest{
		CanQueryReadOnly:  true,
		QueryEngine:       "mysql",
		Prompt:            "查询今年销售政策申请流程",
		QueryRoundResults: "Round 1: formid=-123",
		Context:           "schema context",
	})
	if !strings.Contains(p, "devdock_query") || !strings.Contains(p, "Round 1: formid=-123") {
		t.Fatalf("expected read-only query prompt and round results, got:\n%s", p)
	}
	if strings.Contains(p, "不要调用任何文件编辑、本地命令执行或浏览工具；直接输出技术分析") {
		t.Fatalf("expected normal tool-less instruction replaced when CanQueryReadOnly is true")
	}
	if !strings.Contains(p, "workflow_billfield") {
		t.Fatalf("expected Weaver ecology field mapping tip in mysql read-only prompt")
	}

	finalPrompt := BuildPrompt(StreamRequest{
		FinalSummaryOnly:  true,
		Prompt:            "查询今年销售政策申请流程",
		QueryRoundResults: "Round 6: columns ready",
	})
	if !strings.Contains(finalPrompt, "本轮已关闭自动查询") || !strings.Contains(finalPrompt, "Round 6: columns ready") {
		t.Fatalf("expected final synthesis instruction in FinalSummaryOnly prompt, got:\n%s", finalPrompt)
	}
}

func TestDevDockDocEditStreamFilterAndParser(t *testing.T) {
	var edits []DevDockDocEditSpec
	filter := NewDevDockToolStreamFilter(
		[]string{"devdock_query", "devdock_doc_edit"},
		nil,
		func(kind, body string) {
			if kind == "devdock_doc_edit" {
				if spec, ok := ParseDevDockDocEditBody(body); ok {
					edits = append(edits, spec)
				}
			}
		},
	)

	chunks := []string{
		"已经帮你整理好并写入文档：\n",
		"````devdock_doc_edit\n",
		"{\"mode\":\"replace\",\"content\":\"# 标题\\n```mermaid\\nflowchart LR\\nA-->B\\n```\"}\n",
		"````\n",
		"如需调整告诉我。",
	}

	var visible strings.Builder
	for _, c := range chunks {
		visible.WriteString(filter.Write(c))
	}
	visible.WriteString(filter.Flush())

	if len(edits) != 1 {
		t.Fatalf("expected 1 doc edit, got %d", len(edits))
	}
	if edits[0].Mode != "replace" || !strings.Contains(edits[0].Content, "```mermaid") {
		t.Fatalf("unexpected doc edit parsed: %+v", edits[0])
	}
	out := visible.String()
	if strings.Contains(out, "devdock_doc_edit") || strings.Contains(out, "flowchart") {
		t.Fatalf("expected doc edit block stripped from visible prose, got:\n%s", out)
	}
	if !strings.Contains(out, "已经帮你整理好并写入文档：") || !strings.Contains(out, "如需调整告诉我。") {
		t.Fatalf("expected prose intact, got:\n%s", out)
	}

	p := BuildPrompt(StreamRequest{
		CanEditDoc: true,
		Prompt:     "把这段写进文档",
		Context:    "文档标题: 草稿.md",
	})
	if !strings.Contains(p, "devdock_doc_edit") || strings.Contains(p, "内置只读技术助手") {
		t.Fatalf("expected doc edit instructions in BuildPrompt when CanEditDoc=true, got:\n%s", p)
	}
}

func TestExtractDevDockFSQueriesAndPrompt(t *testing.T) {
	raw := "先读取文件：\n```devdock_query\n{\"fs_action\":\"list\",\"path\":\"\"}\n```\n```devdock_query\n{\"fs_action\":\"read\",\"path\":\"notes/day1.md\",\"start_line\":1,\"end_line\":50}\n```\n```devdock_query\n{\"fs_action\":\"search\",\"keyword\":\"周报\"}\n```"
	specs := ExtractDevDockQueries(raw)
	if len(specs) != 3 {
		t.Fatalf("expected 3 fs specs, got %d: %+v", len(specs), specs)
	}
	if specs[0].FSAction != "list" || specs[0].Path != "" {
		t.Fatalf("unexpected list spec: %+v", specs[0])
	}
	if specs[1].FSAction != "read" || specs[1].Path != "notes/day1.md" || specs[1].EndLine != 50 {
		t.Fatalf("unexpected read spec: %+v", specs[1])
	}
	if specs[2].FSAction != "search" || specs[2].Keyword != "周报" {
		t.Fatalf("unexpected search spec: %+v", specs[2])
	}

	p := BuildPrompt(StreamRequest{
		CanEditDoc:         true,
		CanReadWorkspaceFS: true,
		Prompt:             "总结昨天的工作",
		Context:            "已打开本地工作区目录：/tmp/work",
	})
	if !strings.Contains(p, "fs_action") || !strings.Contains(p, "devdock_doc_edit") {
		t.Fatalf("expected workspace FS + doc edit instructions in BuildPrompt, got:\n%s", p)
	}
}
