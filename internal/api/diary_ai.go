package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"devdock/internal/ai"
	"devdock/internal/storage"
)

func buildDiaryDirectSummaryPrompt(scopeType, scopeKey, mode, materials, existingContent string) string {
	existing := strings.TrimSpace(existingContent)
	if scopeType == "weekly" {
		if mode == "incremental" && existing != "" {
			return fmt.Sprintf(`你是一位务实的资深研发工程师，正在帮用户把本周公开日记汇总增量更新到本周周报正文中。

【严格输出要求】
1. 直接输出最终的纯 Markdown 周报正文，禁止输出任何开场白（如“好的，以下是周报…”）、解释文字或结尾客套话。
2. 禁止用外层 `+"```markdown"+` 代码块包裹正文。
3. 保留用户在【已有周报正文】中手动撰写或改写的内容与口吻，仅将本周日记里尚未体现的新产出、新问题或待跟进事项自然合并到对应小节中，避免重复堆砌。
4. 列表统一使用普通无序列表（`+"`- `"+`），禁止使用 `+"`[x]`"+`、`+"`[ ]`"+` 等复选框标记（已有正文里的复选框也请一并去掉）。

【已有周报正文】
%s

【本周公开日记素材（%s）】
%s`, existing, scopeKey, materials)
		}
		return fmt.Sprintf(`你是一位务实的资深研发工程师，正在帮用户整理本周工作复盘周报，生成内容将直接写入周报正文。

【严格输出要求】
1. 直接输出纯 Markdown 周报正文，禁止输出任何开场白、解释文字或结尾客套话，禁止用外层 `+"```markdown"+` 代码块包裹。
2. 结构简洁实用，统一使用普通无序列表（`+"`- `"+`），禁止使用 `+"`[x]`"+`、`+"`[ ]`"+` 等复选框标记；无相关内容的小节直接省略：
   - ## 本周核心产出（按业务/系统归类，提炼交付结果）
   - ## 问题排查与复盘（提炼核心排障结论或线上变更经验）
   - ## 下周重点计划（延续未完成事项）
3. 事实全部基于下方素材，严禁编造不存在的数据或项目；将零散日志/参数提炼为人话摘要。

【本周公开日记素材（%s）】
%s`, scopeKey, materials)
	}

	// Daily report prompts
	if mode == "incremental" && existing != "" {
		return fmt.Sprintf(`你是一位务实的资深研发工程师，正在帮用户将今日新增的时间轴记录、工作台操作与 Git 提交增量更新到今日日报正文中。

【严格输出要求】
1. 直接输出更新后的完整纯 Markdown 日报正文，禁止输出任何开场白（如“好的”“已为您更新”）、说明文字或结尾总结，禁止用外层 `+"```markdown"+` 代码块包裹。
2. 列表统一使用普通无序列表（`+"`- `"+`），禁止使用 `+"`[x]`"+`、`+"`[ ]`"+` 等复选框标记（已有正文里如残留 [x] 或 [ ] 也请顺手清理掉）。
3. 务必保留用户在【当前日报正文】中已经手写或修改过的段落与措辞，不要删除用户的个人思考与补充；只把【今日最新素材】中尚未收录的新进展、新排障、新部署或新代码提交自然融合进对应小节（去重、不重复列举）。
4. 面对时间轴里的长串部署参数/环境变量/仓库地址，只提炼出关键环境与服务名（例如“完成鲨鱼会话存档 3 套生产服务部署（yxbyt / bytdyf / bsjb）”），不要把原始大段启动参数照抄进正文。
5. 对工作台 SQL/HTTP 操作，只结合时间轴和业务语境提炼成“做了什么事”，不要机械罗列原始 SQL 语句或接口 URL。

【当前日报正文】
%s

【今日最新素材（%s）】
%s`, existing, scopeKey, materials)
	}

	existingHint := ""
	if existing != "" {
		existingHint = fmt.Sprintf("\n\n【此前正文草稿参考（可吸收其中有效人工补充）】\n%s", existing)
	}
	return fmt.Sprintf(`你是一位务实的资深研发工程师，正在帮用户从今日时间轴、本地 Git 提交和工作台记录中自动总结今日工作日报，生成内容将直接写入日报正文。

【严格输出要求】
1. 直接输出纯 Markdown 日报正文，禁止输出任何开场白（如“好的，以下是今天的日报…”）、解释文字或结尾客套话，禁止用外层 `+"```markdown"+` 代码块包裹。
2. 列表统一使用简洁的普通无序列表（`+"`- `"+`），禁止使用 `+"`[x]`"+`、`+"`[ ]`"+` 等复选框标记。
3. 推荐采用以下精炼结构（没有对应内容的小节直接省略，不要留空占位符）：
   - ## 今日完成（按事情合并归类，简明写清产出结果）
   - ## 问题排查与处理（如有排障记录、数据修复或接口排查则简明写清问题与结论）
   - ## 待跟进 / 明日计划（如有未完事项则列出）
4. 信息提炼原则：
   - 严禁编造素材里没有的工作内容；
   - 时间轴里的多行部署参数/环境变量只概括环境与服务名，不要整段照抄原始配置；
   - 工作台 SQL/HTTP 聚合记录与时间轴相互印证后合并成自然语言（如“在泛微生产库排查付款单数据并导出核对”），不要逐条机械堆砌 SQL。

【今日素材（%s）】
%s%s`, scopeKey, materials, existingHint)
}

var reSummaryCheckboxLine = regexp.MustCompile(`(?m)^(\s*[-*+]\s+)\[[ xX]\]\s+`)

func stripMarkdownOuterFence(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.HasPrefix(trimmed, "```") {
		if nl := strings.IndexByte(trimmed, '\n'); nl >= 0 {
			firstLine := strings.TrimSpace(trimmed[:nl])
			if firstLine == "```" || strings.EqualFold(firstLine, "```markdown") || strings.EqualFold(firstLine, "```md") {
				body := trimmed[nl+1:]
				if strings.HasSuffix(strings.TrimSpace(body), "```") {
					if idx := strings.LastIndex(body, "```"); idx >= 0 {
						body = body[:idx]
					}
				}
				trimmed = strings.TrimSpace(body)
			}
		}
	}
	return strings.TrimSpace(reSummaryCheckboxLine.ReplaceAllString(trimmed, "$1"))
}

func (s *Server) buildEnrichedDiaryWorkContext(ctx context.Context, dateStr string) (storage.DiaryWorkContext, error) {
	ctxData, err := s.store.GetDiaryWorkContext(dateStr)
	if err != nil {
		return storage.DiaryWorkContext{}, err
	}
	cfg := s.loadDiarySettings()
	if len(cfg.GitRepos) > 0 {
		ctxData.GitItems = collectDailyGitCommits(ctx, cfg.GitRepos, cfg.GitAuthor, ctxData.Date)
		ctxData.RebuildSummaryAndFingerprint()
	}
	return ctxData, nil
}

func (s *Server) handleDiaryAISummarize(w http.ResponseWriter, r *http.Request) {
	if s.aiSvc == nil {
		writeError(w, http.StatusServiceUnavailable, "AI 服务未初始化")
		return
	}

	var body struct {
		ScopeType         string            `json:"scope_type"`
		ScopeKey          string            `json:"scope_key"`
		Mode              string            `json:"mode"` // generate | incremental | regenerate
		ExistingContent   string            `json:"existing_content"`
		Provider          ai.ProviderID     `json:"provider"`
		Model             string            `json:"model"`
		Effort            string            `json:"effort"`
		CustomPaths       map[string]string `json:"custom_paths"`
		CustomInstruction string            `json:"custom_instruction"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid ai summarize payload")
		return
	}

	st, sk, _, err := storage.ValidateDiaryScope(body.ScopeType, body.ScopeKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if st != "daily" && st != "weekly" {
		writeError(w, http.StatusBadRequest, "仅支持总结每日日记或每周周报")
		return
	}

	// Strictly enforce privacy protection: never send private entries to AI
	if existing, found, gErr := s.store.GetDiaryEntry(st, sk, nil); gErr == nil && found && existing.IsPrivate {
		writeError(w, http.StatusForbidden, "私密日记已启用隐私保护，严禁发送给 AI")
		return
	}

	mode := strings.ToLower(strings.TrimSpace(body.Mode))
	if mode != "incremental" && mode != "regenerate" {
		mode = "generate"
	}

	var (
		materials   string
		metaPayload map[string]any
	)

	if st == "weekly" {
		_, _, mondayStr, _ := storage.ValidateDiaryScope("weekly", sk)
		mon, _ := time.Parse("2006-01-02", mondayStr)
		sunStr := mon.AddDate(0, 0, 6).Format("2006-01-02")
		entries, err := s.store.ListPlaintextDiaryEntries("daily", mondayStr, sunStr)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if len(entries) == 0 {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("%s 暂无公开日记可汇总（私密日记已自动排除）", sk))
			return
		}
		var b strings.Builder
		b.WriteString(fmt.Sprintf("周报周期：%s（%s ~ %s），共 %d 篇公开日记\n", sk, mondayStr, sunStr, len(entries)))
		for _, e := range entries {
			b.WriteString(fmt.Sprintf("\n### %s %s\n", e.EntryDate, e.Title))
			b.WriteString(strings.TrimSpace(e.Content) + "\n")
		}
		materials = strings.TrimSpace(b.String())
		metaPayload = map[string]any{
			"scope_type":     st,
			"scope_key":      sk,
			"entry_count":    len(entries),
			"material_count": len(entries),
		}
	} else {
		workCtx, err := s.buildEnrichedDiaryWorkContext(r.Context(), sk)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if workCtx.MaterialCount == 0 && strings.TrimSpace(body.ExistingContent) == "" {
			writeError(w, http.StatusBadRequest, "今日暂无时间轴、工作台操作或 Git 提交素材")
			return
		}
		materials = workCtx.PromptBlock
		metaPayload = map[string]any{
			"scope_type":         st,
			"scope_key":          sk,
			"moments_count":      len(workCtx.Moments),
			"audit_total":        workCtx.AuditTotal,
			"http_total":         workCtx.HTTPTotal,
			"git_total":          workCtx.GitTotal,
			"material_count":     workCtx.MaterialCount,
			"source_fingerprint": workCtx.SourceFingerprint,
		}
	}

	prompt := buildDiaryDirectSummaryPrompt(st, sk, mode, materials, body.ExistingContent)

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	sendEvent := func(event string, payload any) {
		b, _ := json.Marshal(payload)
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		flusher.Flush()
	}

	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
	defer cancel()

	start := time.Now()
	usedProvider := string(body.Provider)
	var rawBuf strings.Builder

	req := ai.StreamRequest{
		Provider:          body.Provider,
		CustomPaths:       body.CustomPaths,
		Model:             body.Model,
		Effort:            body.Effort,
		CustomInstruction: body.CustomInstruction,
		Task:              "diary_summarize",
		Prompt:            prompt,
	}

	err = s.aiSvc.Stream(
		ctx,
		req,
		func(p ai.ProviderInfo) {
			usedProvider = string(p.ID)
			metaPayload["provider"] = p.ID
			metaPayload["provider_name"] = p.Name
			sendEvent("meta", metaPayload)
		},
		func(delta string) {
			if delta == "" {
				return
			}
			rawBuf.WriteString(delta)
			sendEvent("delta", map[string]string{"text": delta})
		},
	)

	durMs := time.Since(start).Milliseconds()
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			sendEvent("error", map[string]any{"message": err.Error()})
		}
		s.store.AppendAudit(storage.AuditLog{
			Module:     "ai",
			Action:     "diary_summarize",
			Summary:    fmt.Sprintf("%s %s (%s): 失败", usedProvider, sk, mode),
			Status:     "error",
			DurationMs: durMs,
		})
		return
	}

	cleanedFinal := stripMarkdownOuterFence(rawBuf.String())
	s.store.AppendAudit(storage.AuditLog{
		Module:     "ai",
		Action:     "diary_summarize",
		Summary:    fmt.Sprintf("%s 自动总结 %s (%s)", usedProvider, sk, mode),
		Status:     "ok",
		DurationMs: durMs,
	})

	donePayload := map[string]any{
		"duration_ms": durMs,
		"content":     cleanedFinal,
	}
	if fp, ok := metaPayload["source_fingerprint"]; ok {
		donePayload["source_fingerprint"] = fp
	}
	if mc, ok := metaPayload["material_count"]; ok {
		donePayload["material_count"] = mc
	}
	sendEvent("done", donePayload)
}
