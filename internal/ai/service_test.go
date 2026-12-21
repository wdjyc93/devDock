package ai

import (
	"strings"
	"testing"
)

func TestOrderedSpecsPriorityAgyFirst(t *testing.T) {
	if len(orderedSpecs) == 0 || orderedSpecs[0].id != ProviderAgy {
		t.Fatalf("expected agy to be first priority, got %+v", orderedSpecs)
	}
}

func TestParseStreamLine(t *testing.T) {
	// Antigravity CLI step_update & result fallback
	d, f, err := ParseStreamLine(ProviderAgy, `{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"SELECT 1"}}`, "")
	if d != "SELECT 1" || f != "" || err != "" {
		t.Fatalf("unexpected agy step_update: d=%q f=%q err=%q", d, f, err)
	}
	d, f, err = ParseStreamLine(ProviderAgy, `{"event":"result","result":{"status":"SUCCESS","response":"SELECT 1"}}`, "")
	if f != "SELECT 1" || err != "" {
		t.Fatalf("unexpected agy result fallback: d=%q f=%q err=%q", d, f, err)
	}
	_, _, err = ParseStreamLine(ProviderAgy, `{"event":"result","result":{"status":"ERROR","error":"quota exceeded"}}`, "")
	if err != "quota exceeded" {
		t.Fatalf("expected agy error, got %q", err)
	}

	// Claude Code stream_event
	d, _, err = ParseStreamLine(ProviderClaude, `{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"hello"}}}`, "")
	if d != "hello" || err != "" {
		t.Fatalf("unexpected claude delta: d=%q err=%q", d, err)
	}

	// Codex item.completed
	d, _, err = ParseStreamLine(ProviderCodex, `{"type":"item.completed","item":{"type":"agent_message","text":"SELECT * FROM t"}}`, "SELECT ")
	if d != "* FROM t" || err != "" {
		t.Fatalf("unexpected codex delta: d=%q err=%q", d, err)
	}

	// Gemini assistant message
	d, _, err = ParseStreamLine(ProviderGemini, `{"type":"message","role":"assistant","content":"ok","delta":true}`, "")
	if d != "ok" || err != "" {
		t.Fatalf("unexpected gemini delta: d=%q err=%q", d, err)
	}

	// Ollama NDJSON
	d, _, err = ParseStreamLine(ProviderOllama, `{"message":{"content":"done"}}`, "")
	if d != "done" || err != "" {
		t.Fatalf("unexpected ollama delta: d=%q err=%q", d, err)
	}
}

func TestBuildPromptAndInvocation(t *testing.T) {
	p := BuildPrompt(StreamRequest{
		Task:    "sql_gen",
		Context: "database: pms_db\ntables: orders(id, amount)" + strings.Repeat("x", 30000),
		Prompt:  "查最近 10 条订单",
	})
	if !strings.Contains(p, "```sql") || !strings.Contains(p, "pms_db") || !strings.Contains(p, "查最近 10 条订单") {
		t.Fatalf("unexpected prompt: %s", p)
	}
	reqIdx := strings.Index(p, "当前请求：")
	ctxIdx := strings.Index(p, "--- 当前工作区脱敏上下文 ---")
	if reqIdx < 0 || ctxIdx < 0 || reqIdx > ctxIdx {
		t.Fatalf("expected user prompt before bulk context, reqIdx=%d ctxIdx=%d", reqIdx, ctxIdx)
	}
	if len(p) > 30*1024 {
		t.Fatalf("expected bounded BuildPrompt size <= 30KB, got %d bytes", len(p))
	}

	args, stdin := buildCLIInvocation(ProviderInfo{ID: ProviderAgy}, StreamRequest{Model: "gemini-4-hydrogen", Effort: "low"}, "hi")
	if stdin != "" || args[len(args)-1] != "-p=hi" {
		t.Fatalf("unexpected agy invocation: args=%v stdin=%q", args, stdin)
	}

	winExts := candidateExtensionsForOS("windows")
	if len(winExts) != 3 || winExts[0] != ".exe" || winExts[1] != ".cmd" {
		t.Fatalf("expected windows candidate extensions without extensionless shim, got %v", winExts)
	}
}
