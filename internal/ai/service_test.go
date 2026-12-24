package ai

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
	"unicode/utf8"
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

func TestStreamTrackerCodexMultiAgentMessages(t *testing.T) {
	var tracker streamLineTracker
	var out strings.Builder
	lines := []string{
		`{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"还没写好，日报.txt 目前是空的。"}}`,
		`{"type":"item.updated","item":{"id":"item_1","type":"agent_message","text":"` + "```" + `devdock_query\n{\"fs_action\":\"read\","}}`,
		`{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"` + "```" + `devdock_query\n{\"fs_action\":\"read\",\"path\":\".codex/skills/daily-work-report/SKILL.md\"}\n` + "```" + `"}}`,
	}
	for _, ln := range lines {
		chunk, errMsg := tracker.consume(ProviderCodex, ln)
		if errMsg != "" {
			t.Fatalf("unexpected error: %s", errMsg)
		}
		out.WriteString(chunk)
	}

	full := out.String()
	if !strings.Contains(full, "还没写好") {
		t.Fatalf("expected item_0 commentary preserved, got %q", full)
	}
	specs := ExtractDevDockQueries(full)
	if len(specs) != 1 || specs[0].FSAction != "read" || specs[0].Path != ".codex/skills/daily-work-report/SKILL.md" {
		t.Fatalf("expected item_1 devdock_query preserved and parsed, got %+v (full=%q)", specs, full)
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
	if !strings.Contains(strings.Join(args, " "), "--input-format stream-json") || strings.Contains(strings.Join(args, " "), "-p=hi") {
		t.Fatalf("expected agy to use stdin stream-json without -p= arg: args=%v", args)
	}
	if !strings.Contains(stdin, `"content":"hi"`) || !strings.HasSuffix(stdin, "\n") {
		t.Fatalf("unexpected agy stdin NDJSON payload: %q", stdin)
	}

	gemArgs, gemStdin := buildCLIInvocation(ProviderInfo{ID: ProviderGemini}, StreamRequest{Model: "gemini-2.5-pro"}, "long prompt body")
	if gemStdin != "long prompt body" || strings.Join(gemArgs, " ") != "-p  -o stream-json -m gemini-2.5-pro" {
		t.Fatalf("expected gemini prompt on stdin with empty -p arg: args=%v stdin=%q", gemArgs, gemStdin)
	}

	claudeArgsTextFile, _ := buildCLIInvocation(ProviderInfo{ID: ProviderClaude}, StreamRequest{PromptFilePath: "attachments/prompt-1.txt"}, "hi")
	if !strings.Contains(strings.Join(claudeArgsTextFile, " "), "--allowedTools Read") {
		t.Fatalf("expected claude Read tool enabled when PromptFilePath is set: %v", claudeArgsTextFile)
	}

	winExts := candidateExtensionsForOS("windows")
	if len(winExts) != 5 || winExts[0] != ".exe" || winExts[1] != ".cmd" || winExts[3] != ".ps1" {
		t.Fatalf("expected windows candidate extensions (.exe .cmd .bat .ps1 .com), got %v", winExts)
	}
	for _, ext := range winExts {
		if ext == "" {
			t.Fatalf("expected no extensionless entry in windows candidate extensions, got %v", winExts)
		}
	}

	fu := BuildFollowUpPrompt("### 第 1 轮只读查询结果\n返回 1 行", false)
	if !strings.Contains(fu, "返回 1 行") || strings.Contains(fu, "当前工作区脱敏上下文") {
		t.Fatalf("unexpected follow-up prompt: %s", fu)
	}
	fuFinal := BuildFollowUpPrompt("结果", true)
	if !strings.Contains(fuFinal, "严禁再输出任何") {
		t.Fatalf("expected final summary restriction in follow-up prompt: %s", fuFinal)
	}
}

func TestResolveBinaryWindowsCustomPath(t *testing.T) {
	tmp := t.TempDir()
	binDir := filepath.Join(tmp, "agy", "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	agyExe := filepath.Join(binDir, "agy.exe")
	if err := os.WriteFile(agyExe, []byte("stub"), 0o755); err != nil {
		t.Fatal(err)
	}

	// Quoted full path (e.g. Windows Explorer "Copy as path")
	if got := resolveBinaryInDirs("agy", `"`+agyExe+`"`, "windows", nil); got != agyExe {
		t.Fatalf("expected quoted path to resolve to %q, got %q", agyExe, got)
	}
	// Directory path instead of binary path
	if got := resolveBinaryInDirs("agy", binDir, "windows", nil); got != agyExe {
		t.Fatalf("expected dir path to resolve to %q, got %q", agyExe, got)
	}
	// Extensionless path
	if got := resolveBinaryInDirs("agy", filepath.Join(binDir, "agy"), "windows", nil); got != agyExe {
		t.Fatalf("expected extensionless path to resolve to %q, got %q", agyExe, got)
	}
	// Environment variable expansion (%VAR%)
	t.Setenv("DEVDOCK_TEST_AGY_DIR", binDir)
	if got := resolveBinaryInDirs("agy", filepath.Join("%DEVDOCK_TEST_AGY_DIR%", "agy.exe"), "windows", nil); got != agyExe {
		t.Fatalf("expected env var path to resolve to %q, got %q", agyExe, got)
	}
	// Auto-discovery from search dirs
	if got := resolveBinaryInDirs("agy", "", "windows", []string{binDir}); got != agyExe {
		t.Fatalf("expected dir search to resolve to %q, got %q", agyExe, got)
	}
}

func TestExtractNodeScriptFromCmdShim(t *testing.T) {
	npmShim := "@ECHO off\r\nGOTO start\r\n:start\r\n\"%_prog%\"  \"%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.js\" %*\r\n"
	got := extractNodeScriptFromCmdShim(`C:\Users\demo\AppData\Roaming\npm`, npmShim)
	want := filepath.Clean(filepath.Join(`C:\Users\demo\AppData\Roaming\npm`, "node_modules", "@google", "gemini-cli", "dist", "index.js"))
	if got != want {
		t.Fatalf("npm shim parse mismatch: got %q want %q", got, want)
	}

	pnpmShim := "@echo off\r\nnode \"%~dp0\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.mjs\" %*\r\n"
	got2 := extractNodeScriptFromCmdShim(`C:\Users\demo\AppData\Local\pnpm`, pnpmShim)
	want2 := filepath.Clean(filepath.Join(`C:\Users\demo\AppData\Local\pnpm`, "global", "5", "node_modules", "@openai", "codex", "bin", "codex.mjs"))
	if got2 != want2 {
		t.Fatalf("pnpm shim parse mismatch: got %q want %q", got2, want2)
	}

	if nonNode := extractNodeScriptFromCmdShim(`C:\bin`, "@echo off\r\nfoo.exe %*\r\n"); nonNode != "" {
		t.Fatalf("expected empty result for non-node bat, got %q", nonNode)
	}
}

func TestCapPromptForWindowsArg(t *testing.T) {
	short := "SELECT * FROM users;"
	if got := capPromptForWindowsArg(short, 28000); got != short {
		t.Fatalf("expected short prompt unchanged, got %q", got)
	}
	huge := "当前请求：查订单\n" + strings.Repeat("中文上下文测试数据", 5000)
	capped := capPromptForWindowsArg(huge, 4000)
	if !utf8.ValidString(capped) {
		t.Fatalf("capped prompt must remain valid UTF-8")
	}
	if !strings.HasPrefix(capped, "当前请求：查订单") {
		t.Fatalf("capped prompt must keep user question prefix")
	}
	if units := len(utf16.Encode([]rune(capped))); units > 4000 {
		t.Fatalf("expected <= 4000 UTF-16 units, got %d", units)
	}
}

func TestImageMaterializeAndPrompt(t *testing.T) {
	svc := NewService(t.TempDir())
	// Minimal 1x1 PNG encoded in base64 data URL
	pngB64 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
	rels, rawB64, cleanup, err := svc.materializeImages([]ImageAttachment{
		{Name: "shot.png", MimeType: "image/png", Data: pngB64},
	})
	if err != nil {
		t.Fatalf("materializeImages failed: %v", err)
	}
	if len(rels) != 1 || len(rawB64) != 1 {
		t.Fatalf("unexpected image counts: rels=%v raw=%d", rels, len(rawB64))
	}
	absPath := filepath.Join(svc.sandboxDir, filepath.FromSlash(rels[0]))
	if _, err := os.Stat(absPath); err != nil {
		t.Fatalf("expected materialized image at %s: %v", absPath, err)
	}

	// Prompt includes attachment instructions for agy/claude, and Codex receives --image
	agyPrompt := BuildPrompt(StreamRequest{
		Provider:   ProviderAgy,
		Prompt:     "看下报错截图",
		ImagePaths: rels,
	})
	if !strings.Contains(agyPrompt, rels[0]) || !strings.Contains(agyPrompt, "只读文件查看工具") {
		t.Fatalf("expected agy prompt to mention image path, got: %s", agyPrompt)
	}

	codexArgs, _ := buildCLIInvocation(ProviderInfo{ID: ProviderCodex}, StreamRequest{ImagePaths: rels}, "hi")
	joinedCodex := strings.Join(codexArgs, " ")
	if !strings.Contains(joinedCodex, "--image "+rels[0]) {
		t.Fatalf("expected codex args to include --image %s, got %v", rels[0], codexArgs)
	}

	claudeArgs, _ := buildCLIInvocation(ProviderInfo{ID: ProviderClaude}, StreamRequest{ImagePaths: rels}, "hi")
	joinedClaude := strings.Join(claudeArgs, " ")
	if !strings.Contains(joinedClaude, "--tools Read") || !strings.Contains(joinedClaude, "--allowedTools Read") {
		t.Fatalf("expected claude args to allow Read tool for images, got %v", claudeArgs)
	}

	cleanup()
	if _, err := os.Stat(absPath); !os.IsNotExist(err) {
		t.Fatalf("expected cleanup to remove %s", absPath)
	}

	// Reject invalid mime
	if _, _, _, err := svc.materializeImages([]ImageAttachment{{MimeType: "image/svg+xml", Data: pngB64}}); err == nil {
		t.Fatalf("expected error for unsupported svg mime")
	}
}

func TestResolveBinaryWindowsPs1AndPEFallback(t *testing.T) {
	psDir := t.TempDir()
	agyPs1 := filepath.Join(psDir, "agy.ps1")
	if err := os.WriteFile(agyPs1, []byte("Write-Output '1.6.3'"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := resolveBinaryInDirs("agy", "", "windows", []string{psDir}); got != agyPs1 {
		t.Fatalf("expected .ps1 wrapper to resolve to %q, got %q", agyPs1, got)
	}

	shimDir := t.TempDir()
	posixShim := filepath.Join(shimDir, "agy")
	if err := os.WriteFile(posixShim, []byte("#!/bin/sh\necho hi\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := resolveBinaryInDirs("agy", "", "windows", []string{shimDir}); got != "" {
		t.Fatalf("expected extensionless POSIX shim to be ignored on windows, got %q", got)
	}

	peDir := t.TempDir()
	peBin := filepath.Join(peDir, "agy")
	if err := os.WriteFile(peBin, []byte("MZ\x90\x00stub"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := resolveBinaryInDirs("agy", "", "windows", []string{peDir}); got != peBin {
		t.Fatalf("expected extensionless Windows PE binary to resolve to %q, got %q", peBin, got)
	}
}

func TestMaterializeLargeInputsAndBuildPrompt(t *testing.T) {
	svc := NewService(t.TempDir())
	hugePrompt := "HEAD_MARKER\n" + strings.Repeat("日志行 detail=abc123\n", 2500) + "TAIL_MARKER"
	hugeCtx := "CTX_HEAD\n" + strings.Repeat("field_col varchar(64)\n", 1800) + "CTX_TAIL"

	promptRel, ctxRel, cleanup, err := svc.materializeLargeInputs(ProviderAgy, hugePrompt, hugeCtx)
	if err != nil {
		t.Fatalf("materializeLargeInputs failed: %v", err)
	}
	if promptRel == "" || ctxRel == "" {
		t.Fatalf("expected both prompt and context sandbox files, got prompt=%q ctx=%q", promptRel, ctxRel)
	}

	rawPrompt, err := os.ReadFile(filepath.Join(svc.sandboxDir, filepath.FromSlash(promptRel)))
	if err != nil || string(rawPrompt) != hugePrompt {
		t.Fatalf("expected full untruncated prompt persisted on disk (%d bytes), got len=%d err=%v", len(hugePrompt), len(rawPrompt), err)
	}
	rawCtx, err := os.ReadFile(filepath.Join(svc.sandboxDir, filepath.FromSlash(ctxRel)))
	if err != nil || string(rawCtx) != hugeCtx {
		t.Fatalf("expected full untruncated context persisted on disk (%d bytes), got len=%d err=%v", len(hugeCtx), len(rawCtx), err)
	}

	built := BuildPrompt(StreamRequest{
		Provider:        ProviderAgy,
		Prompt:          hugePrompt,
		Context:         hugeCtx,
		PromptFilePath:  promptRel,
		ContextFilePath: ctxRel,
	})
	if !strings.Contains(built, "HEAD_MARKER") || !strings.Contains(built, "TAIL_MARKER") {
		t.Fatalf("expected both head and tail preserved inline in BuildPrompt")
	}
	if !strings.Contains(built, promptRel) || !strings.Contains(built, ctxRel) {
		t.Fatalf("expected sandbox file references in BuildPrompt")
	}
	if !strings.Contains(built, "只读文件查看工具") {
		t.Fatalf("expected read-only file tool permission note when sandbox text files exist")
	}

	cleanup()
	if _, statErr := os.Stat(filepath.Join(svc.sandboxDir, filepath.FromSlash(promptRel))); !os.IsNotExist(statErr) {
		t.Fatalf("expected prompt temp file removed on cleanup, err=%v", statErr)
	}
}
