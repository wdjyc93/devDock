package ai

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
	"unicode/utf8"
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

type ImageAttachment struct {
	Name     string `json:"name,omitempty"`
	MimeType string `json:"mime_type"`
	Data     string `json:"data"`
}

type StreamRequest struct {
	Provider          ProviderID        `json:"provider"`
	CustomPaths       map[string]string `json:"custom_paths,omitempty"`
	Model             string            `json:"model,omitempty"`
	Effort            string            `json:"effort,omitempty"` // low | medium | high
	CustomInstruction string            `json:"custom_instruction,omitempty"`
	Task              string            `json:"task,omitempty"` // chat | sql_gen | sql_fix | es_gen | es_fix | ssh_cmd | editor_analyze
	Prompt            string            `json:"prompt"`
	Images            []ImageAttachment `json:"images,omitempty"`
	Context           string            `json:"context,omitempty"`
	ConnectionID       string            `json:"connection_id,omitempty"`
	Scope              string            `json:"scope,omitempty"`          // current | connection
	ActiveTarget       string            `json:"active_target,omitempty"`  // activeDB or activeIndex
	WorkspaceRoot      string            `json:"workspace_root,omitempty"` // Active local folder opened in Text Editor
	CanEditDoc         bool              `json:"can_edit_doc,omitempty"`
	History            []ChatMessage     `json:"history,omitempty"`
	CanQueryReadOnly   bool              `json:"-"` // Server-populated only; never trust client input
	CanReadWorkspaceFS bool              `json:"-"` // Server-populated only when WorkspaceRoot resolves to an existing directory
	FinalSummaryOnly   bool              `json:"-"` // Server-populated on final synthesis round after max query rounds
	QueryEngine       string            `json:"-"` // "mysql" | "es"
	QueryConnection   string            `json:"-"`
	QueryRoundResults string            `json:"-"`
	ImagePaths        []string          `json:"-"` // Server-populated relative paths in sandboxDir
	PromptFilePath    string            `json:"-"` // Server-populated relative path when user prompt is materialized to disk
	ContextFilePath   string            `json:"-"` // Server-populated relative path when workspace context exceeds inline cap
}

const (
	maxInlineUserPromptBytes = 16 * 1024
	maxInlineContextBytes    = 24 * 1024
)

func (r StreamRequest) hasSandboxAttachments() bool {
	return len(r.ImagePaths) > 0 || r.PromptFilePath != "" || r.ContextFilePath != ""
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

type cachedProviders struct {
	sig       string
	list      []ProviderInfo
	defaultID ProviderID
	expiresAt time.Time
}

type Service struct {
	sandboxDir string
	cacheMu    sync.Mutex
	provCache  *cachedProviders
	warmMu     sync.Mutex
	warmSess   *AgySession
	warmSig    string
	warmedAt   time.Time
}

func NewService(dataDir string) *Service {
	sandbox := filepath.Join(dataDir, "ai_sandbox")
	_ = os.MkdirAll(sandbox, 0o700)
	return &Service{sandboxDir: sandbox}
}

func (s *Service) Close() {
	s.warmMu.Lock()
	ws := s.warmSess
	s.warmSess = nil
	s.warmSig = ""
	s.warmMu.Unlock()
	if ws != nil {
		ws.Close()
	}
}

// buildSearchPaths gathers user CLI directories that GUI apps omit from default PATH.
func buildSearchPaths() []string {
	seen := make(map[string]bool)
	var dirs []string
	add := func(d string) {
		d = strings.Trim(strings.TrimSpace(d), "\"")
		if d == "" {
			return
		}
		clean := filepath.Clean(d)
		key := clean
		if runtime.GOOS == "windows" {
			key = strings.ToLower(clean)
		}
		if seen[key] {
			return
		}
		if info, err := os.Stat(clean); err == nil && info.IsDir() {
			seen[key] = true
			dirs = append(dirs, clean)
		}
	}

	home, _ := os.UserHomeDir()
	for _, p := range platformSearchPaths(home) {
		add(p)
	}
	if home != "" {
		add(filepath.Join(home, ".local", "bin"))
		add(filepath.Join(home, ".gemini", "bin"))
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

func candidateExtensionsForOS(goos string) []string {
	if goos == "windows" {
		return []string{".exe", ".cmd", ".bat", ".ps1", ".com"}
	}
	return []string{""}
}

func isWindowsPEBinary(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() || info.Size() < 2 {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var hdr [2]byte
	if _, err := io.ReadFull(f, hdr[:]); err != nil {
		return false
	}
	return hdr[0] == 'M' && hdr[1] == 'Z'
}

var winEnvVarRe = regexp.MustCompile(`%([A-Za-z_][A-Za-z0-9_() -]*)%`)

func expandCustomPath(raw string, goos string) string {
	cp := strings.TrimSpace(raw)
	cp = strings.Trim(cp, "\"'")
	cp = strings.TrimSpace(cp)
	if cp == "" {
		return ""
	}
	if goos == "windows" && strings.Contains(cp, "%") {
		cp = winEnvVarRe.ReplaceAllStringFunc(cp, func(match string) string {
			name := match[1 : len(match)-1]
			if val := os.Getenv(name); val != "" {
				return val
			}
			return match
		})
	}
	if cp == "~" || strings.HasPrefix(cp, "~/") || strings.HasPrefix(cp, `~\`) {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			if cp == "~" {
				cp = home
			} else {
				cp = filepath.Join(home, cp[2:])
			}
		}
	}
	return filepath.Clean(cp)
}

func resolveBinaryInDirs(name string, customPath string, goos string, dirs []string) string {
	exts := candidateExtensionsForOS(goos)
	if cp := expandCustomPath(customPath, goos); cp != "" {
		if info, err := os.Stat(cp); err == nil {
			if !info.IsDir() {
				return cp
			}
			// User pasted a directory path (e.g. %LOCALAPPDATA%\agy\bin) instead of the binary file.
			for _, ext := range exts {
				cand := filepath.Join(cp, name+ext)
				if fi, ferr := os.Stat(cand); ferr == nil && !fi.IsDir() {
					return cand
				}
			}
		} else if goos == "windows" && filepath.Ext(cp) == "" {
			// User omitted .exe/.cmd/.bat extension on Windows.
			for _, ext := range exts {
				cand := cp + ext
				if fi, ferr := os.Stat(cand); ferr == nil && !fi.IsDir() {
					return cand
				}
			}
		}
	}
	for _, d := range dirs {
		for _, ext := range exts {
			cand := filepath.Join(d, name+ext)
			if info, err := os.Stat(cand); err == nil && !info.IsDir() {
				return cand
			}
		}
	}
	// Fallback on Windows: detect extensionless PE binaries (e.g. Git Bash installs) while
	// still ignoring POSIX shell shims generated by npm/pnpm.
	if goos == "windows" {
		for _, d := range dirs {
			cand := filepath.Join(d, name)
			if isWindowsPEBinary(cand) {
				return cand
			}
		}
	}
	if goos == runtime.GOOS {
		if lp, err := exec.LookPath(name); err == nil {
			if info, serr := os.Stat(lp); serr == nil && !info.IsDir() {
				return lp
			}
		}
	}
	return ""
}

func resolveBinary(name string, customPath string) string {
	return resolveBinaryInDirs(name, customPath, runtime.GOOS, buildSearchPaths())
}

var nodeCmdShimRe = regexp.MustCompile(`(?i)"%(?:dp0%|~dp0)[\\/]+([^"]+\.(?:[cm]?js))"`)

func extractNodeScriptFromCmdShim(shimDir string, content string) string {
	matches := nodeCmdShimRe.FindStringSubmatch(content)
	if len(matches) < 2 {
		return ""
	}
	rel := strings.TrimSpace(matches[1])
	if rel == "" {
		return ""
	}
	rel = filepath.FromSlash(strings.ReplaceAll(rel, `\`, "/"))
	return filepath.Clean(filepath.Join(shimDir, rel))
}

func capPromptForWindowsArg(prompt string, maxUTF16 int) string {
	if maxUTF16 <= 0 || len(prompt) <= maxUTF16/2 {
		return prompt
	}
	runes := []rune(prompt)
	if len(utf16.Encode(runes)) <= maxUTF16 {
		return prompt
	}
	const suffix = "\n...(内容超出 Windows 命令行上限，已自动截断尾部上下文)"
	suffixUnits := len(utf16.Encode([]rune(suffix)))
	budget := maxUTF16 - suffixUnits
	if budget <= 0 {
		return ""
	}
	units := 0
	cut := 0
	for i, r := range runes {
		w := 1
		if r > 0xFFFF {
			w = 2
		}
		if units+w > budget {
			break
		}
		units += w
		cut = i + 1
	}
	return string(runes[:cut]) + suffix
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
	vctx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
	defer cancel()
	cmd := execPlatformCLI(vctx, binPath, "--version")
	cmd.Env = enrichedEnv()
	raw, err := cmd.CombinedOutput()
	if err != nil && len(raw) == 0 {
		return ""
	}
	line := ""
	for _, candidate := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
		if trimmed := strings.TrimSpace(candidate); trimmed != "" {
			line = trimmed
			break
		}
	}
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
	list := make([]ProviderInfo, len(orderedSpecs))
	dirs := buildSearchPaths()

	var wg sync.WaitGroup
	for i, spec := range orderedSpecs {
		wg.Add(1)
		go func(idx int, sp providerSpec) {
			defer wg.Done()
			custom := ""
			if customPaths != nil {
				custom = customPaths[string(sp.id)]
			}
			binPath := resolveBinaryInDirs(sp.binary, custom, runtime.GOOS, dirs)
			info := ProviderInfo{
				ID:        sp.id,
				Name:      sp.name,
				Binary:    sp.binary,
				Priority:  sp.prio,
				Note:      sp.note,
				Available: binPath != "",
			}
			if binPath != "" {
				info.BinaryPath = binPath
				info.Version = probeVersion(ctx, binPath)
				if sp.id == ProviderOllama {
					info.Models = probeOllamaModels(ctx)
				}
			} else if sp.id == ProviderOllama {
				if models := probeOllamaModels(ctx); len(models) > 0 {
					info.Available = true
					info.Models = models
					info.BinaryPath = "http://127.0.0.1:11434"
				}
			}
			list[idx] = info
		}(i, spec)
	}
	wg.Wait()

	var defaultID ProviderID
	for _, info := range list {
		if info.Available {
			defaultID = info.ID
			break
		}
	}

	s.cacheMu.Lock()
	if defaultID != "" {
		s.provCache = &cachedProviders{
			sig:       customPathsSignature(customPaths),
			list:      append([]ProviderInfo(nil), list...),
			defaultID: defaultID,
			expiresAt: time.Now().Add(2 * time.Minute),
		}
	} else {
		// Never hold a stale negative cache so newly installed CLIs work immediately.
		s.provCache = nil
	}
	s.cacheMu.Unlock()

	return list, defaultID
}

func customPathsSignature(customPaths map[string]string) string {
	if len(customPaths) == 0 {
		return ""
	}
	b, err := json.Marshal(customPaths)
	if err != nil {
		return ""
	}
	return string(b)
}

// DetectProvidersCached returns cached CLI provider detection results within a short TTL
// so multi-round AI tool queries do not re-spawn `--version` probes on every round.
func (s *Service) DetectProvidersCached(ctx context.Context, customPaths map[string]string) ([]ProviderInfo, ProviderID) {
	sig := customPathsSignature(customPaths)
	s.cacheMu.Lock()
	c := s.provCache
	if c != nil && c.sig == sig && time.Now().Before(c.expiresAt) {
		listCopy := append([]ProviderInfo(nil), c.list...)
		defID := c.defaultID
		s.cacheMu.Unlock()
		return listCopy, defID
	}
	s.cacheMu.Unlock()
	return s.DetectProviders(ctx, customPaths)
}

// BuildPrompt composes a security-conscious, task-specific prompt without including credentials.
// User question & recent history come BEFORE the bulk workspace context so CLI tail limits never drop the question.
func BuildPrompt(req StreamRequest) string {
	var b strings.Builder

	if req.CanEditDoc {
		b.WriteString("你是 DevDock（本地多数据源开发工作台）内置技术助手。请严格遵循：\n")
		if req.CanReadWorkspaceFS {
			b.WriteString("1. 结合下面给出的当前编辑器文档标题、格式、内容以及已打开本地工作区文件夹上下文作答，不要编造不存在的文件内容、业务数据或接口。\n")
		} else {
			b.WriteString("1. 结合下面给出的当前编辑器文档标题、格式与内容上下文作答，不要编造不存在的业务数据或接口。\n")
		}
	} else {
		b.WriteString("你是 DevDock（本地多数据源开发工作台）内置只读技术助手。请严格遵循：\n")
		if req.CanReadWorkspaceFS {
			b.WriteString("1. 仅根据下面给出的工作区文件夹内容与上下文作答，不要编造不存在的文件或数据。\n")
		} else {
			b.WriteString("1. 仅根据下面给出的数据库 Schema / ES Mapping / 日志报错等上下文作答，不要编造不存在的字段或索引。\n")
		}
	}
	if req.FinalSummaryOnly {
		b.WriteString("2. 不要调用本地文件编辑、终端命令执行或浏览工具；本轮已关闭自动查询，严禁再输出任何 ```devdock_query 代码块。请立刻基于下面已查到的 `DevDock 只读查询实查结果`，直接输出最终结论与完整可执行的 SQL / ES DSL 或整理结果（如有个别未确认细节请顺带标注说明，但必须给出完整可用的最终答复）。\n")
		if req.CanEditDoc {
			b.WriteString("   若用户要求写入当前工作区文档，仍可使用 ````devdock_doc_edit 代码块。\n")
		}
	} else if req.CanEditDoc {
		b.WriteString("2. 不要调用本地文件系统编辑、终端命令执行或浏览工具；但当用户要求你在当前工作区文档中写入、追加、改写、补充、整理或修改内容时（例如“放在文档里”“写入文档”“帮我改一下”），请直接在回复中输出如下专用代码块，DevDock 会自动把内容写入工作区文档（禁止声称自己处于只读模式或无法修改工作区文档）：\n")
		b.WriteString("   ````devdock_doc_edit\n")
		b.WriteString("   {\"mode\":\"replace\",\"content\":\"写入文档后的完整内容（换行使用 \\n 转义）\"}\n")
		b.WriteString("   ````\n")
		b.WriteString("   - `mode` 取值：`\"replace\"` 表示替换当前文档内容（适合改写/整理/空文档直接写入），`\"append\"` 表示追加到当前文档末尾。\n")
		b.WriteString("   - 若 `content` 中需要包含 Markdown 代码块，请确保外层使用四个反引号 ````devdock_doc_edit 并将内容以合法 JSON 字符串写入 `content`。\n")
		b.WriteString("   - 输出该代码块后，再用 1~2 句话简要说明已修改或写入的内容。\n")
		if req.CanReadWorkspaceFS {
			appendWorkspaceFSQueryInstructions(&b)
		}
		if req.hasSandboxAttachments() && req.Provider != ProviderCodex && req.Provider != ProviderOllama {
			b.WriteString("   - 若需要查看下方用户附加的图片或超长文本沙箱文件，允许使用只读文件查看工具读取。\n")
		}
	} else if req.CanReadWorkspaceFS {
		if req.hasSandboxAttachments() && req.Provider != ProviderCodex && req.Provider != ProviderOllama {
			b.WriteString("2. 不要调用任何文件编辑、终端命令执行或浏览工具（若下方附带了沙箱图片或超长文本文件，允许使用只读文件查看工具读取）；但你可以通过 DevDock 后端代理【只读】访问用户当前在编辑器中打开的工作区文件夹。\n")
		} else {
			b.WriteString("2. 不要调用任何文件编辑、终端命令执行或浏览工具；但你可以通过 DevDock 后端代理【只读】访问用户当前在编辑器中打开的工作区文件夹。\n")
		}
		appendWorkspaceFSQueryInstructions(&b)
	} else if req.CanQueryReadOnly {
		if req.hasSandboxAttachments() && req.Provider != ProviderCodex && req.Provider != ProviderOllama {
			b.WriteString("2. 不要调用本地文件编辑、终端命令执行或浏览工具（若下方附带了沙箱图片或超长文本文件，允许使用只读文件查看工具读取）；但你可以且应当在需要核实真实表名/字段/关联关系/样例数据时，通过 DevDock 后端代理执行【严格只读】数据库/ES查询（写入/DDL 会被平台强制拦截，且不会暴露任何连接凭据）。\n")
		} else {
			b.WriteString("2. 不要调用本地文件编辑、终端命令执行或浏览工具；但你可以且应当在需要核实真实表名/字段/关联关系/样例数据时，通过 DevDock 后端代理执行【严格只读】数据库/ES查询（写入/DDL 会被平台强制拦截，且不会暴露任何连接凭据）。\n")
		}
		switch req.QueryEngine {
		case "es":
			b.WriteString("   只读查询调用方式：当你需要实时查询 Elasticsearch / OpenSearch（例如 `_cat/indices`、`_mapping` 或只读 `_search`/`_count`）时，在回复中输出如下专用代码块：\n")
			b.WriteString("   ```devdock_query\n")
			b.WriteString("   {\"method\":\"GET\",\"path\":\"/_cat/indices?v\"}\n")
			b.WriteString("   ```\n")
			b.WriteString("   如果需要带 JSON 请求体的只读检索，可填写 `\"method\":\"POST\",\"path\":\"/<index>/_search\",\"body\":{\"size\":5}`。尽量在单次回复中合并列出独立查询（最多 5 条）以减少轮次；发出后请等待回传结果，绝对不要声称没有查询权限。\n")
		default:
			b.WriteString("   只读查询调用方式 & 【严禁猜测规则】：\n")
			b.WriteString("   - SQL 中使用的每一个库名、表名和字段名，必须严格来自上方「连接知识库」或「高相关表字段详情」明确给出的名称；严禁凭常规命名习惯猜测 `id`、`mobile`、`user_account` 或未列出的库名。\n")
			b.WriteString("   - 若目标表未在上方展开字段详情，必须先查该表的 `information_schema.columns` 获取真实列名后再写业务 SQL；若已展开，第 1 轮直接查业务数据（勿重复查 `information_schema`），拿到数据后直接输出最终结论。\n")
			b.WriteString("   ```devdock_query\n")
			b.WriteString("   {\"database\":\"可选默认库名\",\"sql\":\"SELECT ... LIMIT 20\"}\n")
			b.WriteString("   ```\n")
			b.WriteString("   支持一次输出 1~5 条独立的 `SELECT`/`SHOW`/`DESCRIBE`/`EXPLAIN`（后端会并发执行并 `LIMIT 50` 脱敏返回，请尽量合并到同一轮以减少轮次）。若遇 Doris/StarRocks 等数仓或 `DESCRIBE` 返回 `malformed packet`，请勿继续尝试 `DESCRIBE`，改用 `information_schema.columns` 或 `SHOW CREATE TABLE`。若上下文涉及泛微 `ecology` 表单，字段中文名通常位于 `workflow_billfield` JOIN `HtmlLabelInfo(id=fieldlabel AND languageid=7)`，选项位于 `workflow_selectitem`。信息足够后请直接给出最终结论或完整 SQL，绝对不要声称没有权限执行查询。\n")
		}
	} else {
		if req.hasSandboxAttachments() && req.Provider != ProviderCodex && req.Provider != ProviderOllama {
			b.WriteString("2. 不要调用任何文件编辑、本地命令执行或浏览工具；仅允许使用只读文件查看工具读取下方用户附加的图片或超长文本沙箱文件，直接输出技术分析与可执行代码。\n")
		} else {
			b.WriteString("2. 不要调用任何文件编辑、本地命令执行或浏览工具；直接输出技术分析与可执行代码。\n")
		}
	}
	b.WriteString("3. 默认用精简中文回答（结论控制在精简表格 + 1~3 句核心说明 + 必要 SQL；若结果字段多，表格只保留最关键的 4~5 列，避免宽表拖慢输出），代码段使用标准 Markdown 代码块。\n")

	switch req.Task {
	case "sql_gen", "sql_fix":
		b.WriteString("4. 当前任务为 SQL 编写/排障：请先给出一个可直接放进 SQL 编辑器运行的 ```sql 代码块，再用 1~3 句话说明关键逻辑或修复原因。\n")
	case "es_gen", "es_fix":
		b.WriteString("4. 当前任务为 Elasticsearch / OpenSearch DSL 编写/排障：请严格使用 Kibana DevTools 格式（首行 METHOD /path，后续为标准 JSON 请求体）包在 ```esdsl 代码块中。\n")
	case "ssh_cmd":
		b.WriteString("4. 当前任务为 Linux/macOS 运维命令翻译：请把最安全、单行可直接填入终端的命令放在首个 ```bash 代码块中，避免危险破坏性参数；如需解释，控制在 2 句话内。\n")
	case "editor_analyze":
		b.WriteString("4. 当前任务为日志/文本/配置诊断：请提炼核心报错根因、关键字段异常与可操作排查建议。\n")
	case "diary_daily":
		b.WriteString("4. 当前任务为开发日记整理：请结合用户提供的今日闪念与脱敏工作操作摘要，用清晰精炼的中文 Markdown 输出结构化工作日记（包含「## 今日完成」「## 问题排查与备忘」「## 明日计划」及可勾选待办 `- [ ]`），语言自然真实、不要编造未提及的工作内容。\n")
	case "diary_weekly":
		b.WriteString("4. 当前任务为周报与复盘生成：请基于本周公开日记提炼「## 本周核心产出」「## 关键问题与复盘」「## 下周重点计划」，条目克制聚焦成果，直接输出可粘贴的 Markdown。\n")
	case "diary_assist":
		b.WriteString("4. 当前任务为个人日记写作与复盘辅助：请用真诚、简洁、有启发性的中文 Markdown 协助润色、提炼待办或给出温和的复盘提问，避免说教和空话。\n")
	}

	if ci := strings.TrimSpace(req.CustomInstruction); ci != "" {
		b.WriteString("用户偏好补充：" + ci + "\n")
	}

	b.WriteString("\n当前请求：\n")
	trimmedPrompt := strings.TrimSpace(req.Prompt)
	if req.PromptFilePath != "" && len(trimmedPrompt) > maxInlineUserPromptBytes {
		head := truncateUTF8Bytes(trimmedPrompt, 4*1024)
		tail := truncateUTF8Tail(trimmedPrompt, 4*1024)
		lineCount := strings.Count(trimmedPrompt, "\n") + 1
		b.WriteString(head)
		b.WriteString(fmt.Sprintf(
			"\n\n...(中间部分已折叠：用户共输入 %d 字节 / %d 行，完整未截断原文已保存至当前沙箱工作目录文件 `%s`，请务必先使用只读文件查看工具读取完整内容后再作答)...\n\n",
			len(trimmedPrompt), lineCount, req.PromptFilePath,
		))
		b.WriteString(tail)
		b.WriteString("\n")
	} else {
		b.WriteString(trimmedPrompt)
		b.WriteString("\n")
	}

	if len(req.ImagePaths) > 0 {
		if req.Provider == ProviderCodex || req.Provider == ProviderOllama {
			b.WriteString(fmt.Sprintf("\n[用户随本条消息附加了 %d 张图片，请结合图片内容与上下文作答]\n", len(req.ImagePaths)))
		} else {
			b.WriteString("\n--- 用户附加图片 ---\n")
			b.WriteString("用户随本条消息附带了以下图片文件（位于当前沙箱工作目录，请先调用只读文件查看工具读取图片内容，再结合图片与工作区上下文回答）：\n")
			for _, rel := range req.ImagePaths {
				b.WriteString("- " + rel + "\n")
			}
			b.WriteString("--- 图片列表结束 ---\n")
		}
	}

	if qr := strings.TrimSpace(req.QueryRoundResults); qr != "" {
		b.WriteString("\n--- DevDock 只读查询实查结果（已由工作台后端安全执行） ---\n")
		b.WriteString(qr)
		if req.CanReadWorkspaceFS && !req.CanQueryReadOnly {
			if req.FinalSummaryOnly {
				b.WriteString("\n本轮只读读取已结束，严禁再输出任何 ```devdock_query 代码块。请立刻基于以上已读取的文件内容给出最终整理与答复")
				if req.CanEditDoc {
					b.WriteString("（若用户要求写入当前工作区文档，请输出 ````devdock_doc_edit 代码块）")
				}
				b.WriteString("。\n")
			} else {
				b.WriteString("\n请基于以上工作区文件内容继续推理：若信息已足够，请直接输出最终结果")
				if req.CanEditDoc {
					b.WriteString("（若需写入当前工作区文档，请输出 ````devdock_doc_edit 代码块）")
				}
				b.WriteString("；若仍需读取其他文件，可继续输出 1~5 条 ```devdock_query 代码块。\n")
			}
		} else if req.FinalSummaryOnly {
			b.WriteString("\n本轮只读查询已结束，请直接根据以上全部实查结果给出最终结论、字段映射与完整可执行的 SQL/DSL（禁止输出 devdock_query 代码块）。\n")
		} else {
			b.WriteString("\n请基于以上实查结果继续推理：若仍需查询下钻，可继续输出 ```devdock_query 代码块；若信息已充分，请直接输出最终分析或完整可执行 SQL/DSL（勿重复此前已输出的前言，也不要输出 devdock_query 块）。\n")
		}
		b.WriteString("--- 实查结果结束 ---\n")
	}

	if len(req.History) > 0 {
		b.WriteString("\n--- 最近对话记录 ---\n")
		start := 0
		if len(req.History) > 6 {
			start = len(req.History) - 6
		}
		var histBuf strings.Builder
		for _, m := range req.History[start:] {
			role := "用户"
			limit := 800
			if m.Role == "assistant" {
				role = "助手"
				limit = 1200
			}
			line := role + "：" + truncateInline(m.Content, limit) + "\n"
			if histBuf.Len()+len(line) > 5*1024 && histBuf.Len() > 0 {
				break
			}
			histBuf.WriteString(line)
		}
		b.WriteString(histBuf.String())
		b.WriteString("--- 对话记录结束 ---\n")
	}

	if ctxText := strings.TrimSpace(req.Context); ctxText != "" {
		b.WriteString("\n--- 当前工作区脱敏上下文 ---\n")
		if req.ContextFilePath != "" && len(ctxText) > maxInlineContextBytes {
			head := truncateUTF8Bytes(ctxText, 18*1024)
			tail := truncateUTF8Tail(ctxText, 4*1024)
			lineCount := strings.Count(ctxText, "\n") + 1
			b.WriteString(head)
			b.WriteString(fmt.Sprintf(
				"\n\n...(中间部分已折叠：上下文共 %d 字节 / %d 行，完整未截断原文已保存至当前沙箱工作目录文件 `%s`，请优先使用只读文件查看/搜索工具读取完整内容后再给出全局结论)...\n\n",
				len(ctxText), lineCount, req.ContextFilePath,
			))
			b.WriteString(tail)
		} else {
			b.WriteString(truncateUTF8Bytes(ctxText, maxInlineContextBytes))
		}
		b.WriteString("\n--- 上下文结束 ---\n")
	}

	return b.String()
}

// BuildFollowUpPrompt composes a lightweight subsequent-round prompt for persistent CLI sessions
// without re-sending the 24KB schema/history context.
func BuildFollowUpPrompt(roundResults string, finalSummaryOnly bool) string {
	return BuildFollowUpPromptForRequest(StreamRequest{FinalSummaryOnly: finalSummaryOnly}, roundResults)
}

// BuildFollowUpPromptForRequest composes a task-appropriate follow-up prompt after executing a round of read-only queries.
func BuildFollowUpPromptForRequest(req StreamRequest, roundResults string) string {
	var b strings.Builder
	b.WriteString("--- DevDock 只读查询实查结果（已由工作台后端安全执行） ---\n")
	b.WriteString(strings.TrimSpace(roundResults))
	b.WriteString("\n--- 实查结果结束 ---\n")
	if req.CanReadWorkspaceFS && !req.CanQueryReadOnly {
		if req.FinalSummaryOnly {
			b.WriteString("本轮只读读取已关闭，严禁再输出任何 ```devdock_query 代码块。请立刻基于以上已读取的文件内容给出最终整理与答复")
			if req.CanEditDoc {
				b.WriteString("（若用户要求写入当前工作区文档，请输出 ````devdock_doc_edit 代码块）")
			}
			b.WriteString("。")
			return b.String()
		}
		b.WriteString("请基于以上工作区文件内容继续推理：若关键信息已足够，请直接输出最终结果")
		if req.CanEditDoc {
			b.WriteString("（若需写入当前工作区文档，请输出 ````devdock_doc_edit 代码块）")
		}
		b.WriteString("；若仍需读取其他文件，可继续输出 1~5 条 ```devdock_query 代码块。")
		return b.String()
	}
	if req.FinalSummaryOnly {
		b.WriteString("本轮只读查询已关闭，严禁再输出任何 ```devdock_query 代码块。请立刻基于以上全部实查结果给出精简结论（核心 4~5 列紧凑表格 + 1~3 句说明 + 必要 SQL）。")
	} else {
		b.WriteString("请严格使用知识库或实查结果中明确存在的库名、表名与字段名（严禁盲猜列名）。若关键结论已明确，请直接给出精简最终结论（核心 4~5 列紧凑表格 + 1~3 句说明 + 必要 SQL），不要做多余核查轮次；仅在确实缺少关键数据时再输出 1~3 条 ```devdock_query 代码块。")
	}
	return b.String()
}

func appendWorkspaceFSQueryInstructions(b *strings.Builder) {
	b.WriteString("   - 【只读工作区文件访问】：用户当前已在编辑器中打开本地文件夹，你可以按需【只读】列举目录、搜索关键词或读取该文件夹内的本地文本文件（仅限当前打开的文件夹内部，无法越权读取外部目录）。\n")
	b.WriteString("   - 若目标文件较长（超过几百行），请优先使用 `fs_action:\"search\"` 搜索标题/关键词定位行号，再对关键区间调用 `read`，避免逐段顺序翻阅全文件。\n")
	b.WriteString("   - 需要读取工作区文件时，请在回复中输出 ```devdock_query 代码块（支持单轮并发输出 1~5 条，发出后等待回传结果，绝对不要声称自己无法读取当前工作区文件夹中的文件）：\n")
	b.WriteString("     ```devdock_query\n")
	b.WriteString("     {\"fs_action\":\"list\",\"path\":\"可选相对子目录，留空表示根目录\"}\n")
	b.WriteString("     ```\n")
	b.WriteString("     ```devdock_query\n")
	b.WriteString("     {\"fs_action\":\"read\",\"path\":\"相对文件路径\",\"start_line\":1,\"end_line\":250}\n")
	b.WriteString("     ```\n")
	b.WriteString("     ```devdock_query\n")
	b.WriteString("     {\"fs_action\":\"search\",\"keyword\":\"关键词\",\"path\":\"可选相对子目录\"}\n")
	b.WriteString("     ```\n")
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

// streamLineTracker aggregates streaming CLI lines across multi-message turns
// (notably Codex `item.completed` / `item.updated` emitting commentary and tool blocks as distinct items).
type streamLineTracker struct {
	emitted       strings.Builder
	codexItemID   string
	codexItemText string
}

func (t *streamLineTracker) consume(provider ProviderID, line string) (chunk string, errMsg string) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
		return "", ""
	}

	if provider == ProviderCodex {
		var ev struct {
			Type  string `json:"type"`
			Delta string `json:"delta"`
			Item  *struct {
				ID   string `json:"id"`
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"item"`
			Message string `json:"message"`
		}
		if json.Unmarshal([]byte(trimmed), &ev) != nil {
			return "", ""
		}
		if ev.Type == "error" && ev.Message != "" {
			return "", ev.Message
		}
		if ev.Delta != "" {
			t.emitted.WriteString(ev.Delta)
			return ev.Delta, ""
		}
		if ev.Item != nil && ev.Item.Type == "agent_message" && ev.Item.Text != "" {
			if ev.Item.ID != "" {
				if ev.Item.ID == t.codexItemID {
					if strings.HasPrefix(ev.Item.Text, t.codexItemText) {
						rem := ev.Item.Text[len(t.codexItemText):]
						t.codexItemText = ev.Item.Text
						if rem != "" {
							t.emitted.WriteString(rem)
						}
						return rem, ""
					}
					t.codexItemText = ev.Item.Text
					return "", ""
				}
				t.codexItemID = ev.Item.ID
				t.codexItemText = ev.Item.Text
				prefix := ""
				if t.emitted.Len() > 0 && !strings.HasSuffix(t.emitted.String(), "\n") {
					prefix = "\n\n"
				} else if t.emitted.Len() > 0 && !strings.HasSuffix(t.emitted.String(), "\n\n") {
					prefix = "\n"
				}
				out := prefix + ev.Item.Text
				t.emitted.WriteString(out)
				return out, ""
			}

			// Fallback when item.id is absent: append new agent_message blocks while deduplicating incremental updates.
			if t.codexItemText == "" && strings.HasPrefix(ev.Item.Text, t.emitted.String()) {
				rem := ev.Item.Text[t.emitted.Len():]
				t.codexItemText = ev.Item.Text
				if rem != "" {
					t.emitted.WriteString(rem)
				}
				return rem, ""
			}
			if t.codexItemText != "" && strings.HasPrefix(ev.Item.Text, t.codexItemText) {
				rem := ev.Item.Text[len(t.codexItemText):]
				t.codexItemText = ev.Item.Text
				if rem != "" {
					t.emitted.WriteString(rem)
				}
				return rem, ""
			}
			if ev.Item.Text != t.codexItemText {
				t.codexItemText = ev.Item.Text
				prefix := ""
				if t.emitted.Len() > 0 && !strings.HasSuffix(t.emitted.String(), "\n") {
					prefix = "\n\n"
				} else if t.emitted.Len() > 0 && !strings.HasSuffix(t.emitted.String(), "\n\n") {
					prefix = "\n"
				}
				out := prefix + ev.Item.Text
				t.emitted.WriteString(out)
				return out, ""
			}
		}
		return "", ""
	}

	delta, full, eMsg := ParseStreamLine(provider, line, t.emitted.String())
	if delta != "" {
		t.emitted.WriteString(delta)
		return delta, eMsg
	}
	if full != "" {
		if strings.HasPrefix(full, t.emitted.String()) {
			rem := full[t.emitted.Len():]
			if rem != "" {
				t.emitted.WriteString(rem)
			}
			return rem, eMsg
		}
		if t.emitted.Len() == 0 {
			t.emitted.WriteString(full)
			return full, eMsg
		}
	}
	return "", eMsg
}

const (
	maxAIImagesPerReq  = 4
	maxAIImageBytes    = 6 * 1024 * 1024
	maxAIImagesTotalSz = 16 * 1024 * 1024
)

func imageExtForMime(mime string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(mime)) {
	case "image/png":
		return ".png", true
	case "image/jpeg", "image/jpg":
		return ".jpg", true
	case "image/webp":
		return ".webp", true
	case "image/gif":
		return ".gif", true
	default:
		return "", false
	}
}

func decodeBase64Image(raw string) ([]byte, string, error) {
	s := strings.TrimSpace(raw)
	detectedMime := ""
	if strings.HasPrefix(s, "data:") {
		comma := strings.IndexByte(s, ',')
		if comma < 0 {
			return nil, "", errors.New("invalid image data URL")
		}
		header := s[5:comma]
		if semi := strings.IndexByte(header, ';'); semi >= 0 {
			detectedMime = strings.TrimSpace(header[:semi])
		} else {
			detectedMime = strings.TrimSpace(header)
		}
		s = s[comma+1:]
	}
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", "")
	if s == "" {
		return nil, detectedMime, errors.New("empty image payload")
	}
	data, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		data, err = base64.RawStdEncoding.DecodeString(s)
		if err != nil {
			return nil, detectedMime, fmt.Errorf("invalid base64 image: %w", err)
		}
	}
	return data, detectedMime, nil
}

func (s *Service) materializeImages(images []ImageAttachment) (relPaths []string, rawBase64 []string, cleanup func(), err error) {
	cleanup = func() {}
	if len(images) == 0 {
		return nil, nil, cleanup, nil
	}
	if len(images) > maxAIImagesPerReq {
		return nil, nil, cleanup, fmt.Errorf("单次最多支持附加 %d 张图片", maxAIImagesPerReq)
	}

	attDir := filepath.Join(s.sandboxDir, "attachments")
	if mkErr := os.MkdirAll(attDir, 0o700); mkErr != nil {
		return nil, nil, cleanup, fmt.Errorf("创建图片临时目录失败: %w", mkErr)
	}

	var created []string
	cleanup = func() {
		for _, p := range created {
			_ = os.Remove(p)
		}
		_ = os.Remove(attDir)
	}

	var totalBytes int
	for idx, img := range images {
		rawBytes, dataMime, decErr := decodeBase64Image(img.Data)
		if decErr != nil {
			cleanup()
			return nil, nil, func() {}, decErr
		}
		if len(rawBytes) == 0 || len(rawBytes) > maxAIImageBytes {
			cleanup()
			return nil, nil, func() {}, fmt.Errorf("第 %d 张图片大小超出限制（最大 6MB）", idx+1)
		}
		totalBytes += len(rawBytes)
		if totalBytes > maxAIImagesTotalSz {
			cleanup()
			return nil, nil, func() {}, errors.New("附加图片总大小超出限制（最大 16MB）")
		}

		mime := strings.TrimSpace(img.MimeType)
		if mime == "" {
			mime = dataMime
		}
		ext, ok := imageExtForMime(mime)
		if !ok {
			cleanup()
			return nil, nil, func() {}, fmt.Errorf("不支持的图片格式: %s", mime)
		}

		var rnd [6]byte
		_, _ = rand.Read(rnd[:])
		fileName := fmt.Sprintf("img-%d-%s-%d%s", time.Now().UnixNano(), hex.EncodeToString(rnd[:]), idx, ext)
		absPath := filepath.Join(attDir, fileName)
		if wErr := os.WriteFile(absPath, rawBytes, 0o600); wErr != nil {
			cleanup()
			return nil, nil, func() {}, fmt.Errorf("写入临时图片失败: %w", wErr)
		}
		created = append(created, absPath)
		relPaths = append(relPaths, filepath.ToSlash(filepath.Join("attachments", fileName)))
		rawBase64 = append(rawBase64, base64.StdEncoding.EncodeToString(rawBytes))
	}

	return relPaths, rawBase64, cleanup, nil
}

func truncateUTF8Tail(s string, maxBytes int) string {
	if maxBytes <= 0 {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	start := len(s) - maxBytes
	for start < len(s) && !utf8.RuneStart(s[start]) {
		start++
	}
	return s[start:]
}

func (s *Service) materializeLargeInputs(provider ProviderID, prompt string, ctxText string) (promptRel, ctxRel string, cleanup func(), err error) {
	cleanup = func() {}
	if provider == ProviderOllama {
		return "", "", cleanup, nil
	}
	trimmedPrompt := strings.TrimSpace(prompt)
	trimmedCtx := strings.TrimSpace(ctxText)
	needPrompt := len(trimmedPrompt) > maxInlineUserPromptBytes
	needCtx := len(trimmedCtx) > maxInlineContextBytes
	if !needPrompt && !needCtx {
		return "", "", cleanup, nil
	}

	attDir := filepath.Join(s.sandboxDir, "attachments")
	if mkErr := os.MkdirAll(attDir, 0o700); mkErr != nil {
		return "", "", cleanup, fmt.Errorf("创建长文本临时目录失败: %w", mkErr)
	}

	var created []string
	cleanup = func() {
		for _, p := range created {
			_ = os.Remove(p)
		}
		_ = os.Remove(attDir)
	}

	writeText := func(prefix, content string) (string, error) {
		var rnd [6]byte
		_, _ = rand.Read(rnd[:])
		fileName := fmt.Sprintf("%s-%d-%s.txt", prefix, time.Now().UnixNano(), hex.EncodeToString(rnd[:]))
		absPath := filepath.Join(attDir, fileName)
		if wErr := os.WriteFile(absPath, []byte(content), 0o600); wErr != nil {
			return "", wErr
		}
		created = append(created, absPath)
		return filepath.ToSlash(filepath.Join("attachments", fileName)), nil
	}

	if needPrompt {
		rel, wErr := writeText("prompt", trimmedPrompt)
		if wErr != nil {
			cleanup()
			return "", "", func() {}, fmt.Errorf("写入超长用户输入临时文件失败: %w", wErr)
		}
		promptRel = rel
	}
	if needCtx {
		rel, wErr := writeText("context", trimmedCtx)
		if wErr != nil {
			cleanup()
			return "", "", func() {}, fmt.Errorf("写入超长上下文临时文件失败: %w", wErr)
		}
		ctxRel = rel
	}
	return promptRel, ctxRel, cleanup, nil
}

func (s *Service) Stream(
	ctx context.Context,
	req StreamRequest,
	onMeta func(p ProviderInfo),
	onDelta func(text string),
) error {
	if strings.TrimSpace(req.Prompt) == "" && len(req.Images) == 0 {
		return errors.New("prompt is required")
	}
	if strings.TrimSpace(req.Prompt) == "" && len(req.Images) > 0 {
		req.Prompt = "请查看我附带的图片，并结合上下文进行分析。"
	}

	providers, defaultID := s.DetectProvidersCached(ctx, req.CustomPaths)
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
		if req.Provider != "" && req.Provider != ProviderAuto && defaultID != "" && chosen != nil {
			return fmt.Errorf("未在本机检测到 %s，请在偏好设置「AI 助手」中检查自定义路径或切换为自动首选", chosen.Name)
		}
		return errors.New("未在本机检测到可用的 AI CLI（如 agy / claude / codex / gemini），请在偏好设置「AI 助手」中检查路径或安装情况")
	}

	if onMeta != nil {
		onMeta(*chosen)
	}

	relPaths, rawBase64, cleanupImages, err := s.materializeImages(req.Images)
	if err != nil {
		return err
	}
	defer cleanupImages()

	promptRel, ctxRel, cleanupTexts, err := s.materializeLargeInputs(chosen.ID, req.Prompt, req.Context)
	if err != nil {
		return err
	}
	defer cleanupTexts()

	effectiveReq := req
	effectiveReq.Provider = chosen.ID
	effectiveReq.ImagePaths = relPaths
	effectiveReq.PromptFilePath = promptRel
	effectiveReq.ContextFilePath = ctxRel

	fullPrompt := BuildPrompt(effectiveReq)
	if chosen.ID == ProviderOllama {
		return s.streamOllama(ctx, *chosen, effectiveReq, fullPrompt, rawBase64, onDelta)
	}

	args, stdinData := buildCLIInvocation(*chosen, effectiveReq, fullPrompt)
	cmd := execPlatformCLI(ctx, chosen.BinaryPath, args...)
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

	var tracker streamLineTracker
	var nonJSONFallback strings.Builder
	var streamErr string

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		chunk, eMsg := tracker.consume(chosen.ID, line)
		if eMsg != "" {
			streamErr = eMsg
		}
		if chunk != "" {
			onDelta(chunk)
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
	if tracker.emitted.Len() == 0 && nonJSONFallback.Len() > 0 && waitErr == nil && streamErr == "" {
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

// AgySession maintains a single live `agy --input-format stream-json --output-format stream-json`
// process across multiple query rounds so round 1..N pay zero CLI/server cold-start and zero schema re-upload.
type AgySession struct {
	provider        ProviderInfo
	cmd             *exec.Cmd
	stdin           io.WriteCloser
	lines           chan string
	stderr          *bytes.Buffer
	waitDone        chan error
	imagePaths      []string
	promptFilePath  string
	contextFilePath string
	cleanupImages   func()
	cleanupTexts    func()
	mu              sync.Mutex
	closed          bool
}

func (s *Service) spawnAgySession(ctx context.Context, chosen ProviderInfo, model, eff string) (*AgySession, error) {
	args := []string{
		"--disable-slash-commands",
		"--sandbox",
		"--input-format", "stream-json",
		"--output-format", "stream-json",
	}
	if model != "" {
		args = append(args, "--model", model)
	}
	if eff != "" {
		args = append(args, "--effort", eff)
	}

	cmd := execPlatformCLI(ctx, chosen.BinaryPath, args...)
	cmd.Dir = s.sandboxDir
	cmd.Env = enrichedEnv()

	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdinPipe.Close()
		return nil, err
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		_ = stdinPipe.Close()
		return nil, fmt.Errorf("启动 %s 失败: %w", chosen.Name, err)
	}

	lines := make(chan string, 64)
	waitDone := make(chan error, 1)
	go func() {
		scanner := bufio.NewScanner(stdoutPipe)
		scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
		close(lines)
		waitDone <- cmd.Wait()
	}()

	return &AgySession{
		provider: chosen,
		cmd:      cmd,
		stdin:    stdinPipe,
		lines:    lines,
		stderr:   &stderrBuf,
		waitDone: waitDone,
	}, nil
}

// PrewarmAgy boots one idle `agy` standby session in the background so the next chat turn
// skips the ~4-5s embedded language server initialization.
func (s *Service) PrewarmAgy(model, effort string, customPaths map[string]string) {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	providers, _ := s.DetectProvidersCached(ctx, customPaths)
	cancel()

	var agyInfo *ProviderInfo
	for i := range providers {
		if providers[i].ID == ProviderAgy && providers[i].Available {
			agyInfo = &providers[i]
			break
		}
	}
	if agyInfo == nil {
		return
	}

	m := strings.TrimSpace(model)
	eff := strings.TrimSpace(effort)
	if eff == "" {
		eff = "low"
	}
	sig := agyInfo.BinaryPath + "|" + m + "|" + eff

	s.warmMu.Lock()
	if s.warmSess != nil {
		select {
		case <-s.warmSess.waitDone:
			s.warmSess.Close()
			s.warmSess = nil
		default:
			if s.warmSig == sig && time.Since(s.warmedAt) < 4*time.Minute {
				s.warmMu.Unlock()
				return
			}
			old := s.warmSess
			s.warmSess = nil
			go old.Close()
		}
	}
	s.warmMu.Unlock()

	sess, err := s.spawnAgySession(context.Background(), *agyInfo, m, eff)
	if err != nil {
		return
	}

	s.warmMu.Lock()
	if s.warmSess != nil {
		s.warmMu.Unlock()
		sess.Close()
		return
	}
	s.warmSess = sess
	s.warmSig = sig
	s.warmedAt = time.Now()
	s.warmMu.Unlock()
}

func (s *Service) takeWarmAgySession(sig string) *AgySession {
	s.warmMu.Lock()
	ws := s.warmSess
	wsSig := s.warmSig
	wsAt := s.warmedAt
	s.warmSess = nil
	s.warmSig = ""
	s.warmMu.Unlock()

	if ws == nil {
		return nil
	}
	select {
	case <-ws.waitDone:
		ws.Close()
		return nil
	default:
	}
	if wsSig != sig || time.Since(wsAt) >= 4*time.Minute {
		go ws.Close()
		return nil
	}
	return ws
}

// TryStartAgySession starts (or reuses a pre-warmed) persistent multi-round `agy` process
// if the selected provider resolves to `agy`. For other providers, it returns (nil, nil).
func (s *Service) TryStartAgySession(
	ctx context.Context,
	req StreamRequest,
	onMeta func(p ProviderInfo),
) (*AgySession, error) {
	providers, defaultID := s.DetectProvidersCached(ctx, req.CustomPaths)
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
		if req.Provider != "" && req.Provider != ProviderAuto && defaultID != "" && chosen != nil {
			return nil, fmt.Errorf("未在本机检测到 %s，请在偏好设置「AI 助手」中检查自定义路径或切换为自动首选", chosen.Name)
		}
		return nil, errors.New("未在本机检测到可用的 AI CLI（如 agy / claude / codex / gemini），请在偏好设置「AI 助手」中检查路径或安装情况")
	}
	if chosen.ID != ProviderAgy {
		return nil, nil
	}

	if onMeta != nil {
		onMeta(*chosen)
	}

	relPaths, _, cleanupImages, err := s.materializeImages(req.Images)
	if err != nil {
		return nil, err
	}
	promptRel, ctxRel, cleanupTexts, err := s.materializeLargeInputs(ProviderAgy, req.Prompt, req.Context)
	if err != nil {
		cleanupImages()
		return nil, err
	}

	model := strings.TrimSpace(req.Model)
	eff := strings.TrimSpace(req.Effort)
	if eff == "" {
		eff = "low"
	}
	sig := chosen.BinaryPath + "|" + model + "|" + eff

	if warm := s.takeWarmAgySession(sig); warm != nil {
		warm.imagePaths = relPaths
		warm.promptFilePath = promptRel
		warm.contextFilePath = ctxRel
		warm.cleanupImages = cleanupImages
		warm.cleanupTexts = cleanupTexts
		return warm, nil
	}

	sess, err := s.spawnAgySession(ctx, *chosen, model, eff)
	if err != nil {
		cleanupImages()
		cleanupTexts()
		return nil, err
	}
	sess.imagePaths = relPaths
	sess.promptFilePath = promptRel
	sess.contextFilePath = ctxRel
	sess.cleanupImages = cleanupImages
	sess.cleanupTexts = cleanupTexts
	return sess, nil
}

func (a *AgySession) ImagePaths() []string {
	return a.imagePaths
}

func (a *AgySession) PromptFilePath() string {
	return a.promptFilePath
}

func (a *AgySession) ContextFilePath() string {
	return a.contextFilePath
}

func marshalAgyUserMessage(promptText string) ([]byte, error) {
	return json.Marshal(struct {
		Event   string `json:"event"`
		Message struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"message"`
	}{
		Event: "user",
		Message: struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		}{
			Role:    "user",
			Content: promptText,
		},
	})
}

func (a *AgySession) SendRound(ctx context.Context, promptText string, onDelta func(text string)) error {
	payload, err := marshalAgyUserMessage(promptText)
	if err != nil {
		return err
	}

	a.mu.Lock()
	closed := a.closed
	if !closed {
		_, err = a.stdin.Write(append(payload, '\n'))
	}
	a.mu.Unlock()
	if closed {
		return errors.New("AI 会话已关闭")
	}
	if err != nil {
		return fmt.Errorf("发送指令到 %s 失败: %w", a.provider.Name, err)
	}

	var emitted strings.Builder
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case line, ok := <-a.lines:
			if !ok {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				var waitErr error
				select {
				case waitErr = <-a.waitDone:
				default:
				}
				errText := strings.TrimSpace(a.stderr.String())
				if errText == "" && waitErr != nil {
					errText = waitErr.Error()
				}
				if errText == "" {
					errText = "进程提前结束"
				}
				return fmt.Errorf("%s 执行失败: %s", a.provider.Name, errText)
			}
			trimmed := strings.TrimSpace(line)
			if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
				continue
			}
			var ev struct {
				Event      string `json:"event"`
				StepUpdate *struct {
					StepType  string `json:"step_type"`
					TextDelta string `json:"text_delta"`
				} `json:"step_update"`
				Result *struct {
					Status   string `json:"status"`
					Response string `json:"response"`
					Error    string `json:"error"`
				} `json:"result"`
			}
			if json.Unmarshal([]byte(trimmed), &ev) != nil {
				continue
			}
			if ev.Event == "step_update" && ev.StepUpdate != nil && ev.StepUpdate.StepType == "agent_response" {
				if ev.StepUpdate.TextDelta != "" {
					emitted.WriteString(ev.StepUpdate.TextDelta)
					onDelta(ev.StepUpdate.TextDelta)
				}
				continue
			}
			if ev.Event == "result" && ev.Result != nil {
				if ev.Result.Status != "" && !strings.EqualFold(ev.Result.Status, "SUCCESS") {
					msg := ev.Result.Error
					if msg == "" {
						msg = ev.Result.Status
					}
					return errors.New(msg)
				}
				if ev.Result.Response != "" && strings.TrimSpace(emitted.String()) == "" {
					emitted.WriteString(ev.Result.Response)
					onDelta(ev.Result.Response)
				}
				return nil
			}
		}
	}
}

func (a *AgySession) Close() {
	if a == nil {
		return
	}
	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return
	}
	a.closed = true
	_ = a.stdin.Close()
	a.mu.Unlock()

	select {
	case <-a.waitDone:
	case <-time.After(350 * time.Millisecond):
		if a.cmd != nil && a.cmd.Process != nil {
			_ = a.cmd.Process.Kill()
		}
	}
	if a.cleanupImages != nil {
		a.cleanupImages()
	}
	if a.cleanupTexts != nil {
		a.cleanupTexts()
	}
}

func buildCLIInvocation(p ProviderInfo, req StreamRequest, fullPrompt string) (args []string, stdin string) {
	model := strings.TrimSpace(req.Model)
	switch p.ID {
	case ProviderAgy:
		args = []string{
			"--disable-slash-commands",
			"--sandbox",
			"--input-format", "stream-json",
			"--output-format", "stream-json",
		}
		if model != "" {
			args = append(args, "--model", model)
		}
		eff := strings.TrimSpace(req.Effort)
		if eff == "" {
			eff = "low"
		}
		args = append(args, "--effort", eff)
		if payload, err := marshalAgyUserMessage(fullPrompt); err == nil {
			return args, string(payload) + "\n"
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
		}
		if req.hasSandboxAttachments() {
			args = append(args, "--tools", "Read", "--allowedTools", "Read")
		} else {
			args = append(args, "--tools", "")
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
		for _, imgPath := range req.ImagePaths {
			args = append(args, "--image", imgPath)
		}
		if model != "" {
			args = append(args, "--model", model)
		}
		args = append(args, "-")
		return args, fullPrompt

	case ProviderGemini:
		args = []string{
			"-p", "",
			"-o", "stream-json",
		}
		if model != "" {
			args = append(args, "-m", model)
		}
		return args, fullPrompt
	}
	return []string{fullPrompt}, ""
}

func (s *Service) streamOllama(
	ctx context.Context,
	p ProviderInfo,
	req StreamRequest,
	fullPrompt string,
	rawImages []string,
	onDelta func(text string),
) error {
	model := strings.TrimSpace(req.Model)
	if model == "" && len(p.Models) > 0 {
		model = p.Models[0]
	}
	if model == "" {
		return errors.New("Ollama 已安装但未检测到本地模型，请先运行 `ollama pull <model>` 或在设置中填写模型名")
	}

	userMsg := map[string]any{
		"role":    "user",
		"content": fullPrompt,
	}
	if len(rawImages) > 0 {
		userMsg["images"] = rawImages
	}

	bodyBytes, err := json.Marshal(map[string]any{
		"model":    model,
		"stream":   true,
		"messages": []map[string]any{userMsg},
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
