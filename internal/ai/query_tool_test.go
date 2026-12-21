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
