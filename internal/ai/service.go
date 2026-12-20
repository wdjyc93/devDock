package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

type ProviderID string

const (
	ProviderAuto   ProviderID = "auto"
	ProviderAgy    ProviderID = "agy"
	ProviderClaude ProviderID = "claude"
	ProviderCodex  ProviderID = "codex"
	ProviderGemini ProviderID = "gemini"
	ProviderOllama ProviderID = "ollama"
)

type ProviderInfo struct {
	ID         ProviderID `json:"id"`
	Name       string     `json:"name"`
	Binary     string     `json:"binary"`
	BinaryPath string     `json:"binary_path,omitempty"`
	Available  bool       `json:"available"`
	Version    string     `json:"version,omitempty"`
	Priority   int        `json:"priority"`
	Models     []string   `json:"models,omitempty"`
	Note       string     `json:"note,omitempty"`
}

type ChatMessage struct {
	Role    string `json:"role"` // user | assistant
	Content string `json:"content"`
}

type StreamRequest struct {
	Provider          ProviderID        `json:"provider"`
	CustomPaths       map[string]string `json:"custom_paths,omitempty"`
	Model             string            `json:"model,omitempty"`
	Effort            string            `json:"effort,omitempty"` // low | medium | high
	CustomInstruction string            `json:"custom_instruction,omitempty"`
	Task              string            `json:"task,omitempty"` // chat | sql_gen | sql_fix | es_gen | es_fix | ssh_cmd | editor_analyze
	Prompt            string            `json:"prompt"`
	Context           string            `json:"context,omitempty"`
	ConnectionID      string            `json:"connection_id,omitempty"`
	Scope             string            `json:"scope,omitempty"`         // current | connection
	ActiveTarget      string            `json:"active_target,omitempty"` // activeDB or activeIndex
	History           []ChatMessage     `json:"history,omitempty"`
}

type providerSpec struct {
	id     ProviderID
	name   string
	binary string
	prio   int
	note   string
}

var orderedSpecs = []providerSpec{
	{
		id:     ProviderAgy,
		name:   "Antigravity CLI (agy)",
		binary: "agy",
		prio:   1,
		note:   "默认首选：复用本机 Antigravity 登录态与流式输出",
	},
	{
		id:     ProviderClaude,
		name:   "Claude Code (claude)",
		binary: "claude",
		prio:   2,
		note:   "复用本机 Claude Code 凭证",
	},
	{
		id:     ProviderCodex,
		name:   "Codex CLI (codex)",
		binary: "codex",
		prio:   3,
		note:   "使用只读沙箱非交互模式",
	},
	{
		id:     ProviderGemini,
		name:   "Gemini CLI (gemini)",
		binary: "gemini",
		prio:   4,
		note:   "复用本机 Gemini CLI 认证",
	},
	{
		id:     ProviderOllama,
		name:   "Ollama 本地模型",
		binary: "ollama",
		prio:   5,
		note:   "完全离线本地推理（需运行 Ollama 服务）",
	},
}

type Service struct {
	sandboxDir string
}

func NewService(dataDir string) *Service {
	sandbox := filepath.Join(dataDir, "ai_sandbox")
	_ = os.MkdirAll(sandbox, 0o700)
	return &Service{sandboxDir: sandbox}
}

// buildSearchPaths gathers user CLI directories that macOS GUI .app bundles omit from default PATH.
func buildSearchPaths() []string {
	seen := make(map[string]bool)
	var dirs []string
	add := func(d string) {
		d = strings.TrimSpace(d)
		if d == "" || seen[d] {
			return
		}
		if info, err := os.Stat(d); err == nil && info.IsDir() {
			seen[d] = true
			dirs = append(dirs, d)
		}
	}

	home, _ := os.UserHomeDir()
	if home != "" {
		add(filepath.Join(home, ".local", "bin"))
		add(filepath.Join(home, ".gemini", "antigravity", "bin"))
		add(filepath.Join(home, "Library", "Application Support", "Antigravity", "bin"))
		add(filepath.Join(home, ".npm-global", "bin"))
		add(filepath.Join(home, ".cargo", "bin"))
		if nvmBins, err := filepath.Glob(filepath.Join(home, ".nvm", "versions", "node", "*", "bin")); err == nil {
			sort.Sort(sort.Reverse(sort.StringSlice(nvmBins)))
			for _, b := range nvmBins {
				add(b)
			}
		}
		if fnmBins, err := filepath.Glob(filepath.Join(home, ".local", "share", "fnm", "node-versions", "*", "installation", "bin")); err == nil {
			sort.Sort(sort.Reverse(sort.StringSlice(fnmBins)))
			for _, b := range fnmBins {
				add(b)
			}
		}
	}

	if runtime.GOOS == "darwin" {
		add("/opt/homebrew/bin")
		add("/opt/homebrew/sbin")
		add("/usr/local/bin")
	} else if runtime.GOOS == "linux" {
		add("/usr/local/bin")
	}

	for _, part := range filepath.SplitList(os.Getenv("PATH")) {
		add(part)
	}
	return dirs
}

func resolveBinary(name string, customPath string) string {
	if cp := strings.TrimSpace(customPath); cp != "" {
		if info, err := os.Stat(cp); err == nil && !info.IsDir() {
			return cp
		}
	}
	dirs := buildSearchPaths()
	exts := []string{""}
	if runtime.GOOS == "windows" {
		exts = []string{"", ".exe", ".cmd", ".bat"}
	}
	for _, d := range dirs {
		for _, ext := range exts {
			cand := filepath.Join(d, name+ext)
			if info, err := os.Stat(cand); err == nil && !info.IsDir() {
				return cand
			}
		}
	}
	if lp, err := exec.LookPath(name); err == nil {
		return lp
	}
	return ""
}

func enrichedEnv() []string {
	dirs := buildSearchPaths()
	joined := strings.Join(dirs, string(os.PathListSeparator))
	env := os.Environ()
	out := make([]string, 0, len(env)+2)
	replacedPath := false
	for _, kv := range env {
		if strings.HasPrefix(strings.ToUpper(kv), "PATH=") {
			out = append(out, "PATH="+joined)
			replacedPath = true
		} else {
			out = append(out, kv)
		}
	}
	if !replacedPath {
		out = append(out, "PATH="+joined)
	}
	return out
}

func probeVersion(ctx context.Context, binPath string) string {
	vctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(vctx, binPath, "--version")
	cmd.Env = enrichedEnv()
	raw, err := cmd.CombinedOutput()
	if err != nil && len(raw) == 0 {
		return ""
	}
	line := strings.TrimSpace(strings.Split(string(raw), "\n")[0])
	if len(line) > 80 {
		line = line[:80]
	}
	return line
}

func probeOllamaModels(ctx context.Context) []string {
	hctx, cancel := context.WithTimeout(ctx, 700*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(hctx, http.MethodGet, "http://127.0.0.1:11434/api/tags", nil)
	if err != nil {
		return nil
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}
	var payload struct {
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if json.NewDecoder(resp.Body).Decode(&payload) != nil {
		return nil
	}
	out := make([]string, 0, len(payload.Models))
	for _, m := range payload.Models {
		if m.Name != "" {
			out = append(out, m.Name)
		}
	}
	return out
}

func (s *Service) DetectProviders(ctx context.Context, customPaths map[string]string) ([]ProviderInfo, ProviderID) {
	list := make([]ProviderInfo, 0, len(orderedSpecs))
	var defaultID ProviderID
	for _, spec := range orderedSpecs {
		custom := ""
		if customPaths != nil {
			custom = customPaths[string(spec.id)]
		}
		binPath := resolveBinary(spec.binary, custom)
		info := ProviderInfo{
			ID:        spec.id,
			Name:      spec.name,
			Binary:    spec.binary,
			Priority:  spec.prio,
			Note:      spec.note,
			Available: binPath != "",
		}
		if binPath != "" {
			info.BinaryPath = binPath
			info.Version = probeVersion(ctx, binPath)
			if spec.id == ProviderOllama {
				info.Models = probeOllamaModels(ctx)
			}
			if defaultID == "" {
				defaultID = spec.id
			}
		} else if spec.id == ProviderOllama {
			if models := probeOllamaModels(ctx); len(models) > 0 {
				info.Available = true
				info.Models = models
				info.BinaryPath = "http://127.0.0.1:11434"
				if defaultID == "" {
					defaultID = spec.id
				}
			}
		}
		list = append(list, info)
	}
	return list, defaultID
}

// BuildPrompt composes a security-conscious, task-specific prompt without including credentials.
func BuildPrompt(req StreamRequest) string {
	var b strings.Builder

	b.WriteString("你是 DevDock（本地多数据源开发工作台）内置只读技术助手。请严格遵循：\n")
	b.WriteString("1. 仅根据下面给出的数据库 Schema / ES Mapping / 日志报错等上下文作答，不要编造不存在的字段或索引。\n")
	b.WriteString("2. 不要调用任何文件编辑、本地命令执行或浏览工具；直接输出技术分析与可执行代码。\n")
	b.WriteString("3. 默认用简洁中文回答，代码段使用标准 Markdown 代码块。\n")

	switch req.Task {
	case "sql_gen", "sql_fix":
		b.WriteString("4. 当前任务为 SQL 编写/排障：请先给出一个可直接放进 SQL 编辑器运行的 ```sql 代码块，再用 1~3 句话说明关键逻辑或修复原因。\n")
	case "es_gen", "es_fix":
		b.WriteString("4. 当前任务为 Elasticsearch / OpenSearch DSL 编写/排障：请严格使用 Kibana DevTools 格式（首行 METHOD /path，后续为标准 JSON 请求体）包在 ```esdsl 代码块中。\n")
	case "ssh_cmd":
		b.WriteString("4. 当前任务为 Linux/macOS 运维命令翻译：请把最安全、单行可直接填入终端的命令放在首个 ```bash 代码块中，避免危险破坏性参数；如需解释，控制在 2 句话内。\n")
	case "editor_analyze":
		b.WriteString("4. 当前任务为日志/文本/配置诊断：请提炼核心报错根因、关键字段异常与可操作排查建议。\n")
	}

	if ci := strings.TrimSpace(req.CustomInstruction); ci != "" {
		b.WriteString("用户偏好补充：" + ci + "\n")
	}

	if ctxText := strings.TrimSpace(req.Context); ctxText != "" {
		b.WriteString("\n--- 当前工作区脱敏上下文 ---\n")
		b.WriteString(ctxText)
		b.WriteString("\n--- 上下文结束 ---\n")
	}

	if len(req.History) > 0 {
		b.WriteString("\n--- 最近对话记录 ---\n")
		start := 0
		if len(req.History) > 8 {
			start = len(req.History) - 8
		}
		for _, m := range req.History[start:] {
			role := "用户"
			if m.Role == "assistant" {
				role = "助手"
			}
			b.WriteString(role + "：" + strings.TrimSpace(m.Content) + "\n")
		}
		b.WriteString("--- 对话记录结束 ---\n")
	}

	b.WriteString("\n当前请求：\n")
	b.WriteString(strings.TrimSpace(req.Prompt))
	return b.String()
}

// ParseStreamLine extracts incremental text and error info from one NDJSON line emitted by a CLI.
func ParseStreamLine(provider ProviderID, line string, emittedSoFar string) (delta string, finalFull string, errMsg string) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
		return "", "", ""
	}

	switch provider {
	case ProviderAgy:
		var ev struct {
			Event      string `json:"event"`
			StepUpdate *struct {
				StepType  string `json:"step_type"`
				State     string `json:"state"`
				TextDelta string `json:"text_delta"`
			} `json:"step_update"`
			Result *struct {
				Status   string `json:"status"`
				Response string `json:"response"`
				Error    string `json:"error"`
			} `json:"result"`
		}
		if json.Unmarshal([]byte(trimmed), &ev) != nil {
			return "", "", ""
		}
		if ev.Event == "step_update" && ev.StepUpdate != nil && ev.StepUpdate.StepType == "agent_response" {
			return ev.StepUpdate.TextDelta, "", ""
		}
		if ev.Event == "result" && ev.Result != nil {
			if ev.Result.Status != "" && !strings.EqualFold(ev.Result.Status, "SUCCESS") {
				msg := ev.Result.Error
				if msg == "" {
					msg = ev.Result.Status
				}
				return "", "", msg
			}
			if ev.Result.Response != "" && strings.TrimSpace(emittedSoFar) == "" {
				return "", ev.Result.Response, ""
			}
		}
		return "", "", ""

	case ProviderClaude:
		var ev struct {
			Type  string `json:"type"`
			Event *struct {
				Delta *struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"delta"`
			} `json:"event"`
			Message *struct {
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"message"`
			Result  string `json:"result"`
			IsError bool   `json:"is_error"`
		}
		if json.Unmarshal([]byte(trimmed), &ev) != nil {
			return "", "", ""
		}
		if ev.Type == "stream_event" && ev.Event != nil && ev.Event.Delta != nil && ev.Event.Delta.Text != "" {
			return ev.Event.Delta.Text, "", ""
		}
		if ev.Type == "assistant" && ev.Message != nil && strings.TrimSpace(emittedSoFar) == "" {
			var sb strings.Builder
			for _, part := range ev.Message.Content {
				if part.Type == "text" {
					sb.WriteString(part.Text)
				}
			}
			if sb.Len() > 0 {
				return "", sb.String(), ""
			}
		}
		if ev.Type == "result" {
			if ev.IsError && ev.Result != "" {
				return "", "", ev.Result
			}
			if ev.Result != "" && strings.TrimSpace(emittedSoFar) == "" {
				return "", ev.Result, ""
			}
		}
		return "", "", ""

	case ProviderCodex:
		var ev struct {
			Type  string `json:"type"`
			Delta string `json:"delta"`
			Item  *struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"item"`
			Message string `json:"message"`
		}
		if json.Unmarshal([]byte(trimmed), &ev) != nil {
			return "", "", ""
		}
		if ev.Delta != "" {
			return ev.Delta, "", ""
		}
		if ev.Item != nil && ev.Item.Type == "agent_message" && ev.Item.Text != "" {
			if strings.HasPrefix(ev.Item.Text, emittedSoFar) {
				return ev.Item.Text[len(emittedSoFar):], "", ""
			}
			return "", ev.Item.Text, ""
		}
		if ev.Type == "error" && ev.Message != "" {
			return "", "", ev.Message
		}
		return "", "", ""

	case ProviderGemini:
		var ev struct {
			Type     string `json:"type"`
			Role     string `json:"role"`
			Content  string `json:"content"`
			Delta    bool   `json:"delta"`
			Response string `json:"response"`
			Error    *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal([]byte(trimmed), &ev) != nil {
			return "", "", ""
		}
		if ev.Type == "error" && ev.Error != nil {
			return "", "", ev.Error.Message
		}
		if ev.Type == "message" && ev.Role == "assistant" && ev.Content != "" {
			if ev.Delta {
				return ev.Content, "", ""
			}
			if strings.TrimSpace(emittedSoFar) == "" {
				return "", ev.Content, ""
			}
		}
		if ev.Type == "result" && ev.Response != "" && strings.TrimSpace(emittedSoFar) == "" {
			return "", ev.Response, ""
		}
		return "", "", ""

	case ProviderOllama:
		var ev struct {
			Message *struct {
				Content string `json:"content"`
			} `json:"message"`
			Error string `json:"error"`
		}
		if json.Unmarshal([]byte(trimmed), &ev) != nil {
			return "", "", ""
		}
		if ev.Error != "" {
			return "", "", ev.Error
		}
		if ev.Message != nil && ev.Message.Content != "" {
			return ev.Message.Content, "", ""
		}
		return "", "", ""
	}
	return "", "", ""
}

func (s *Service) Stream(
	ctx context.Context,
	req StreamRequest,
	onMeta func(p ProviderInfo),
	onDelta func(text string),
) error {
	if strings.TrimSpace(req.Prompt) == "" {
		return errors.New("prompt is required")
	}

	providers, defaultID := s.DetectProviders(ctx, req.CustomPaths)
	selectedID := req.Provider
	if selectedID == "" || selectedID == ProviderAuto {
		selectedID = defaultID
	}

	var chosen *ProviderInfo
	for i := range providers {
		if providers[i].ID == selectedID {
			chosen = &providers[i]
			break
		}
	}
	if chosen == nil || !chosen.Available {
		return errors.New("未在本机检测到可用的 AI CLI（如 agy / claude / codex / gemini），请在偏好设置「AI 助手」中检查路径或安装情况")
	}

	if onMeta != nil {
		onMeta(*chosen)
	}

	fullPrompt := BuildPrompt(req)
	if chosen.ID == ProviderOllama {
		return s.streamOllama(ctx, *chosen, req, fullPrompt, onDelta)
	}

	args, stdinData := buildCLIInvocation(*chosen, req, fullPrompt)
	cmd := exec.CommandContext(ctx, chosen.BinaryPath, args...)
	cmd.Dir = s.sandboxDir
	cmd.Env = enrichedEnv()
	if stdinData != "" {
		cmd.Stdin = strings.NewReader(stdinData)
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动 %s 失败: %w", chosen.Name, err)
	}

	var emitted strings.Builder
	var nonJSONFallback strings.Builder
	var streamErr string

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		delta, full, eMsg := ParseStreamLine(chosen.ID, line, emitted.String())
		if eMsg != "" {
			streamErr = eMsg
		}
		if delta != "" {
			emitted.WriteString(delta)
			onDelta(delta)
		} else if full != "" {
			if strings.HasPrefix(full, emitted.String()) {
				rem := full[len(emitted.String()):]
				if rem != "" {
					emitted.WriteString(rem)
					onDelta(rem)
				}
			} else if emitted.Len() == 0 {
				emitted.WriteString(full)
				onDelta(full)
			}
		} else {
			trimmed := strings.TrimSpace(line)
			if trimmed != "" && !strings.HasPrefix(trimmed, "{") {
				nonJSONFallback.WriteString(line)
				nonJSONFallback.WriteByte('\n')
			}
		}
	}

	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if emitted.Len() == 0 && nonJSONFallback.Len() > 0 && waitErr == nil && streamErr == "" {
		onDelta(nonJSONFallback.String())
	}
	if streamErr != "" {
		return errors.New(streamErr)
	}
	if waitErr != nil {
		errText := strings.TrimSpace(stderrBuf.String())
		if errText == "" {
			errText = waitErr.Error()
		}
		return fmt.Errorf("%s 执行失败: %s", chosen.Name, errText)
	}
	return nil
}

func buildCLIInvocation(p ProviderInfo, req StreamRequest, fullPrompt string) (args []string, stdin string) {
	model := strings.TrimSpace(req.Model)
	switch p.ID {
	case ProviderAgy:
		args = []string{
			"--disable-slash-commands",
			"--sandbox",
			"--mode", "plan",
			"--output-format", "stream-json",
		}
		if model != "" {
			args = append(args, "--model", model)
		}
		if eff := strings.TrimSpace(req.Effort); eff != "" {
			args = append(args, "--effort", eff)
		}
		args = append(args, "-p="+fullPrompt)
		return args, ""

	case ProviderClaude:
		args = []string{
			"-p",
			"--output-format", "stream-json",
			"--verbose",
			"--include-partial-messages",
			"--permission-mode", "plan",
			"--tools", "",
		}
		if model != "" {
			args = append(args, "--model", model)
		}
		return args, fullPrompt

	case ProviderCodex:
		args = []string{
			"exec",
			"--skip-git-repo-check",
			"--sandbox", "read-only",
			"--json",
		}
		if model != "" {
			args = append(args, "--model", model)
		}
		args = append(args, "-")
		return args, fullPrompt

	case ProviderGemini:
		args = []string{
			"-p", fullPrompt,
			"-o", "stream-json",
		}
		if model != "" {
			args = append(args, "-m", model)
		}
		return args, ""
	}
	return []string{fullPrompt}, ""
}

func (s *Service) streamOllama(
	ctx context.Context,
	p ProviderInfo,
	req StreamRequest,
	fullPrompt string,
	onDelta func(text string),
) error {
	model := strings.TrimSpace(req.Model)
	if model == "" && len(p.Models) > 0 {
		model = p.Models[0]
	}
	if model == "" {
		return errors.New("Ollama 已安装但未检测到本地模型，请先运行 `ollama pull <model>` 或在设置中填写模型名")
	}

	bodyBytes, err := json.Marshal(map[string]any{
		"model":  model,
		"stream": true,
		"messages": []map[string]string{
			{"role": "user", "content": fullPrompt},
		},
	})
	if err != nil {
		return err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://127.0.0.1:11434/api/chat", bytes.NewReader(bodyBytes))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(httpReq)
	if err != nil {
		return fmt.Errorf("无法连接本地 Ollama 服务 (127.0.0.1:11434): %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("Ollama 返回 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 32*1024), 2*1024*1024)
	for scanner.Scan() {
		delta, _, eMsg := ParseStreamLine(ProviderOllama, scanner.Text(), "")
		if eMsg != "" {
			return errors.New(eMsg)
		}
		if delta != "" {
			onDelta(delta)
		}
	}
	return scanner.Err()
}
