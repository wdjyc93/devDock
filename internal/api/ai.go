package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"devdock/internal/ai"
	esdriver "devdock/internal/drivers/es"
	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/storage"
)

func (s *Server) handleAIProviders(w http.ResponseWriter, r *http.Request) {
	var customPaths map[string]string
	if raw := r.URL.Query().Get("custom_paths"); raw != "" {
		_ = json.Unmarshal([]byte(raw), &customPaths)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	list, defID := s.aiSvc.DetectProviders(ctx, customPaths)
	writeJSON(w, http.StatusOK, map[string]any{
		"providers":        list,
		"default_provider": defID,
	})
}

func (s *Server) handleAIPrewarm(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Provider    string            `json:"provider"`
		Model       string            `json:"model"`
		Effort      string            `json:"effort"`
		CustomPaths map[string]string `json:"custom_paths"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if body.Provider == "" || body.Provider == "auto" || body.Provider == "agy" {
		go s.aiSvc.PrewarmAgy(body.Model, body.Effort, body.CustomPaths)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) syncAndSaveSchemaMemory(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) (storage.SchemaMemoryRecord, error) {
	switch conn.Type {
	case "mysql":
		snap, err := s.sqlMgr.InspectAllSchemas(ctx, conn, sec)
		if err != nil {
			return storage.SchemaMemoryRecord{}, err
		}
		fieldCount := 0
		for _, t := range snap.Tables {
			fieldCount += len(t.Columns)
		}
		raw, err := json.Marshal(snap)
		if err != nil {
			return storage.SchemaMemoryRecord{}, err
		}
		rec, saveErr := s.store.SaveSchemaMemorySnapshot(conn.ID, "mysql", string(raw), len(snap.Databases), len(snap.Tables), fieldCount)
		if saveErr == nil {
			_ = s.autoPopulateKBFromRecord(conn, rec)
			rec.KBInitialized = true
		}
		return rec, saveErr

	case "es":
		snap, err := s.esMgr.InspectAllMappings(ctx, conn, sec)
		if err != nil {
			return storage.SchemaMemoryRecord{}, err
		}
		fieldCount := 0
		for _, idx := range snap.Indices {
			fieldCount += len(idx.Fields)
		}
		raw, err := json.Marshal(snap)
		if err != nil {
			return storage.SchemaMemoryRecord{}, err
		}
		rec, saveErr := s.store.SaveSchemaMemorySnapshot(conn.ID, "es", string(raw), 1, len(snap.Indices), fieldCount)
		if saveErr == nil {
			_ = s.autoPopulateKBFromRecord(conn, rec)
			rec.KBInitialized = true
		}
		return rec, saveErr

	default:
		return storage.SchemaMemoryRecord{}, fmt.Errorf("连接类型 %s 暂不支持自动 Schema 记忆", conn.Type)
	}
}

func buildMemoryOverviewItems(rec storage.SchemaMemoryRecord) []string {
	if rec.SnapshotJSON == "" || rec.SnapshotJSON == "{}" {
		return nil
	}
	if rec.SourceType == "mysql" {
		var snap sqldriver.ConnectionSchemaSnapshot
		if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) == nil {
			counts := make(map[string]int)
			for _, t := range snap.Tables {
				counts[t.Database]++
			}
			var out []string
			for _, d := range snap.Databases {
				out = append(out, fmt.Sprintf("%s (%d表)", d, counts[d]))
			}
			return out
		}
	} else if rec.SourceType == "es" {
		var snap esdriver.ClusterMappingSnapshot
		if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) == nil {
			var out []string
			for _, idx := range snap.Indices {
				out = append(out, fmt.Sprintf("%s (%d字段)", idx.Index, len(idx.Fields)))
			}
			return out
		}
	}
	return nil
}

func memorySummaryPayload(rec storage.SchemaMemoryRecord, exists bool, kbCount int) map[string]any {
	if !exists {
		return map[string]any{
			"exists":   false,
			"kb_count": kbCount,
		}
	}
	return map[string]any{
		"exists":        true,
		"connection_id": rec.ConnectionID,
		"source_type":   rec.SourceType,
		"notes":         rec.Notes,
		"db_count":      rec.DBCount,
		"table_count":   rec.TableCount,
		"field_count":   rec.FieldCount,
		"kb_count":      kbCount,
		"updated_at":    rec.UpdatedAt,
		"items":         buildMemoryOverviewItems(rec),
	}
}

func (s *Server) handleAIMemoryGet(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	rec, ok, err := s.store.GetSchemaMemory(connID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	kbCount, _ := s.store.CountKBEntries(connID)
	writeJSON(w, http.StatusOK, memorySummaryPayload(rec, ok, kbCount))
}

func (s *Server) handleAIMemorySync(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	conn, sec, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()

	rec, err := s.syncAndSaveSchemaMemory(ctx, conn, sec)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	kbCount, _ := s.store.CountKBEntries(connID)
	writeJSON(w, http.StatusOK, memorySummaryPayload(rec, true, kbCount))
}

func (s *Server) handleAIMemoryUpdateNotes(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	conn, _, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var body struct {
		Notes  string `json:"notes"`
		Append bool   `json:"append"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	finalNotes := strings.TrimSpace(body.Notes)
	if body.Append {
		if existing, ok, _ := s.store.GetSchemaMemory(connID); ok && strings.TrimSpace(existing.Notes) != "" {
			if finalNotes != "" {
				finalNotes = strings.TrimSpace(existing.Notes) + "\n\n" + finalNotes
			} else {
				finalNotes = existing.Notes
			}
		}
	}
	rec, err := s.store.UpdateSchemaMemoryNotes(connID, conn.Type, finalNotes)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	kbCount, _ := s.store.CountKBEntries(connID)
	writeJSON(w, http.StatusOK, memorySummaryPayload(rec, true, kbCount))
}

func (s *Server) handleAIMemoryDelete(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	if err := s.store.DeleteSchemaMemory(connID); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) enrichRequestWithMemory(ctx context.Context, req *ai.StreamRequest) map[string]any {
	if req.ConnectionID == "" || strings.TrimSpace(req.Context) == "" && req.Scope == "none" {
		return nil
	}
	// If user explicitly unchecked "携带当前上下文", frontend leaves Context == "" and Scope == "none"
	if req.Scope == "none" {
		return nil
	}

	conn, sec, err := s.store.GetConnectionWithSecret(req.ConnectionID)
	if err != nil || (conn.Type != "mysql" && conn.Type != "es") {
		return nil
	}
	req.CanQueryReadOnly = true
	req.QueryEngine = conn.Type
	req.QueryConnection = conn.Name

	scope := req.Scope
	if scope == "" {
		scope = "connection"
	}

	rec, exists, _ := s.store.GetSchemaMemory(conn.ID)
	if !exists || rec.SnapshotJSON == "" || rec.SnapshotJSON == "{}" {
		// First read on this connection: scan all non-system schemas/indices & persist to SQLite!
		syncCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		synced, syncErr := s.syncAndSaveSchemaMemory(syncCtx, conn, sec)
		cancel()
		if syncErr == nil {
			rec = synced
			exists = true
		}
	} else if !rec.KBInitialized {
		s.ensureAutoKBInitialized(conn)
	}

	kbRows, _ := s.store.ListKBEntries(conn.ID)
	kbCtxEntries := make([]ai.KBEntryContext, 0, len(kbRows))
	for _, row := range kbRows {
		kbCtxEntries = append(kbCtxEntries, ai.KBEntryContext{
			ID:       row.ID,
			Category: row.Category,
			Title:    row.Title,
			Content:  row.Content,
			Tags:     row.Tags,
		})
	}

	// Include recent user turns when user sends short follow-ups like "继续" so schema search retains topic keywords
	var histPrompt strings.Builder
	for i := len(req.History) - 1; i >= 0 && histPrompt.Len() < 400; i-- {
		if req.History[i].Role == "user" {
			histPrompt.WriteString(req.History[i].Content)
			histPrompt.WriteByte('\n')
		}
	}
	searchInput := req.Prompt + "\n" + histPrompt.String() + "\n" + req.Context

	var memCtx string
	if exists {
		if conn.Type == "mysql" {
			var snap sqldriver.ConnectionSchemaSnapshot
			if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) == nil && len(snap.Tables) > 0 {
				memCtx = ai.BuildSQLMemoryContextWithKB(conn.Name, snap, req.ActiveTarget, rec.Notes, kbCtxEntries, searchInput, scope)
			}
		} else if conn.Type == "es" {
			var snap esdriver.ClusterMappingSnapshot
			if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) == nil && len(snap.Indices) > 0 {
				memCtx = ai.BuildESMemoryContextWithKB(conn.Name, snap, req.ActiveTarget, rec.Notes, kbCtxEntries, searchInput, scope)
			}
		}
	}

	if memCtx == "" && len(kbCtxEntries) > 0 {
		if kbOnly, _, _ := ai.BuildKBContext(kbCtxEntries, searchInput, 8*1024); kbOnly != "" {
			memCtx = kbOnly
		}
	}

	if memCtx != "" {
		liveSnippet := extractLiveEditorSnippet(req.Context)
		if liveSnippet != "" {
			// Place live editor SQL / request block right at the top of context before schema memory
			req.Context = "--- 当前编辑器实时片段 ---\n" + liveSnippet + "\n\n" + memCtx
		} else {
			req.Context = memCtx
		}
		return memorySummaryPayload(rec, exists, len(kbRows))
	}
	if len(kbRows) > 0 || exists {
		return memorySummaryPayload(rec, exists, len(kbRows))
	}
	return nil
}

func extractLiveEditorSnippet(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	for _, marker := range []string{"当前编辑器 SQL:", "当前光标请求块:", "当前索引 Mapping 字段:"} {
		if idx := strings.Index(trimmed, marker); idx >= 0 {
			return strings.TrimSpace(trimmed[idx:])
		}
	}
	// If frontend already did not include bulk table dump, keep trimmed context up to 3KB
	if !strings.Contains(trimmed, "当前表结构(") {
		return trimmed
	}
	return ""
}

func (s *Server) handleAIStream(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 24<<20)
	var req ai.StreamRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request payload")
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	var mu sync.Mutex
	sendEvent := func(eventName string, data any) {
		payload, err := json.Marshal(data)
		if err != nil {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", eventName, payload)
		flusher.Flush()
	}

	ctx, cancel := context.WithTimeout(r.Context(), 300*time.Second)
	defer cancel()

	// Enrich prompt with persistent cross-DB / cross-index schema memory when connected
	memMeta := s.enrichRequestWithMemory(ctx, &req)

	// Enable read-only local workspace folder browsing when Text Editor has an open folder
	if req.Scope != "none" && strings.TrimSpace(req.WorkspaceRoot) != "" {
		if resolvedRoot, fsErr := resolveRootDir(req.WorkspaceRoot); fsErr == nil {
			req.WorkspaceRoot = resolvedRoot
			req.CanReadWorkspaceFS = true
			if req.QueryEngine == "" {
				req.QueryEngine = "fs"
			}
			overview := buildWorkspaceFSOverview(resolvedRoot)
			if strings.TrimSpace(req.Context) != "" {
				req.Context = strings.TrimSpace(req.Context) + "\n\n--- 当前打开的本地工作区文件夹 ---\n" + overview
			} else {
				req.Context = "--- 当前打开的本地工作区文件夹 ---\n" + overview
			}
		}
	}

	start := time.Now()
	var usedProvider string
	var metaSent bool
	var roundResults strings.Builder
	var visibleAnswer strings.Builder
	var succeededQueryLabels []string
	var hasVisibleText bool
	var trailingNLs int
	var needSepBeforeNextText bool

	emitVisibleDelta := func(raw string) {
		text := raw
		if needSepBeforeNextText {
			text = strings.TrimLeft(text, "\r\n")
			if text == "" {
				return
			}
			if hasVisibleText && trailingNLs < 2 {
				sep := strings.Repeat("\n", 2-trailingNLs)
				visibleAnswer.WriteString(sep)
				sendEvent("delta", map[string]any{"text": sep})
				trailingNLs = 2
			}
			needSepBeforeNextText = false
		}
		if text == "" {
			return
		}
		// Avoid emitting excess consecutive blank lines around stripped query blocks.
		if trailingNLs >= 2 && strings.TrimLeft(text, "\r\n") != text {
			text = strings.TrimLeft(text, "\r\n")
			if text == "" {
				return
			}
		}
		hasVisibleText = true
		nonNL := false
		tailCount := 0
		for i := len(text) - 1; i >= 0; i-- {
			if text[i] == '\n' {
				tailCount++
			} else if text[i] != '\r' {
				nonNL = true
				break
			}
		}
		if nonNL {
			trailingNLs = tailCount
		} else {
			trailingNLs += tailCount
		}
		if trailingNLs > 2 {
			trailingNLs = 2
		}
		visibleAnswer.WriteString(text)
		sendEvent("delta", map[string]any{"text": text})
	}

	var err error
	onMeta := func(p ai.ProviderInfo) {
		usedProvider = string(p.ID)
		if !metaSent {
			metaSent = true
			sendEvent("meta", map[string]any{
				"provider":           p.ID,
				"name":               p.Name,
				"version":            p.Version,
				"path":               p.BinaryPath,
				"memory":             memMeta,
				"can_query_readonly": req.CanQueryReadOnly || req.CanReadWorkspaceFS,
				"query_engine":       req.QueryEngine,
			})
		}
	}

	var agySess *ai.AgySession
	agySess, err = s.aiSvc.TryStartAgySession(ctx, req, onMeta)
	if agySess != nil {
		defer func() {
			agySess.Close()
			if err == nil {
				go s.aiSvc.PrewarmAgy(req.Model, req.Effort, req.CustomPaths)
			}
		}()
	}

	for round := 0; err == nil && round <= aiMaxQueryRounds; round++ {
		if round == aiMaxQueryRounds {
			// Final synthesis round: disable additional devdock_query blocks so AI always delivers a complete answer.
			req.CanQueryReadOnly = false
			req.CanReadWorkspaceFS = false
			req.FinalSummaryOnly = true
		}

		var roundRaw strings.Builder
		var prepSent bool
		var docEditPrepSent bool
		toolFences := []string{"devdock_query"}
		if req.CanEditDoc {
			toolFences = append(toolFences, "devdock_doc_edit")
		}
		filter := ai.NewDevDockToolStreamFilter(
			toolFences,
			func(kind string) {
				if kind == "devdock_doc_edit" {
					if !docEditPrepSent {
						docEditPrepSent = true
						sendEvent("tool", map[string]any{
							"id":      fmt.Sprintf("r%d-docedit-prep", round),
							"phase":   "running",
							"engine":  "editor",
							"label":   "AI 正在写入工作区文档...",
							"summary": "",
						})
					}
					return
				}
				if !prepSent {
					prepSent = true
					sendEvent("tool", map[string]any{
						"id":      fmt.Sprintf("r%d-prep", round),
						"phase":   "running",
						"engine":  req.QueryEngine,
						"label":   "AI 正在组织只读查询...",
						"summary": "",
					})
				}
			},
			func(kind, body string) {
				if kind != "devdock_doc_edit" {
					return
				}
				if spec, ok := ai.ParseDevDockDocEditBody(body); ok {
					sendEvent("doc_edit", map[string]any{
						"mode":    spec.Mode,
						"content": spec.Content,
					})
					sendEvent("tool", map[string]any{
						"id":      fmt.Sprintf("r%d-docedit-prep", round),
						"phase":   "done",
						"engine":  "editor",
						"label":   "已写入工作区文档",
						"summary": "",
					})
					docEditPrepSent = false
					needSepBeforeNextText = true
				}
			},
		)

		onChunk := func(chunk string) {
			roundRaw.WriteString(chunk)
			visible := filter.Write(chunk)
			if visible != "" {
				emitVisibleDelta(visible)
			}
		}

		if agySess != nil {
			var roundPrompt string
			if round == 0 {
				effReq := req
				effReq.Provider = ai.ProviderAgy
				effReq.ImagePaths = agySess.ImagePaths()
				effReq.PromptFilePath = agySess.PromptFilePath()
				effReq.ContextFilePath = agySess.ContextFilePath()
				roundPrompt = ai.BuildPrompt(effReq)
			} else {
				roundPrompt = ai.BuildFollowUpPromptForRequest(req, roundResults.String())
			}
			err = agySess.SendRound(ctx, roundPrompt, onChunk)
		} else {
			err = s.aiSvc.Stream(ctx, req, onMeta, onChunk)
		}
		if rem := filter.Flush(); rem != "" {
			emitVisibleDelta(rem)
		}
		if docEditPrepSent {
			sendEvent("tool", map[string]any{
				"id":      fmt.Sprintf("r%d-docedit-prep", round),
				"phase":   "error",
				"engine":  "editor",
				"label":   "文档写入指令未闭合",
				"summary": "请重试或手动插入",
			})
		}
		if prepSent {
			sendEvent("tool", map[string]any{
				"id":      fmt.Sprintf("r%d-prep", round),
				"phase":   "done",
				"engine":  req.QueryEngine,
				"label":   "已解析只读查询指令",
				"summary": "",
			})
		}
		if err != nil {
			break
		}

		specs := ai.ExtractDevDockQueries(roundRaw.String())
		if len(specs) == 0 || (!req.CanQueryReadOnly && !req.CanReadWorkspaceFS) {
			break
		}

		if len(specs) > aiMaxQueriesPerRnd {
			specs = specs[:aiMaxQueriesPerRnd]
		}
		if roundResults.Len() > 0 {
			roundResults.WriteByte('\n')
		}
		roundResults.WriteString(fmt.Sprintf("### 第 %d 轮只读查询结果\n", round+1))

		// Execute all queries in the same round concurrently while keeping deterministic output order.
		type queryOutcome struct {
			formatted string
			errLine   string
			okRaw     string
		}
		outcomes := make([]queryOutcome, len(specs))
		for idx, spec := range specs {
			qID := fmt.Sprintf("r%d-q%d", round, idx)
			label := queryDisplayLabel(req.QueryEngine, spec)
			sendEvent("tool", map[string]any{
				"id":      qID,
				"phase":   "running",
				"engine":  req.QueryEngine,
				"label":   label,
				"summary": "只读并发执行中（单条超过 60 秒自动断连）...",
			})
		}

		var qWG sync.WaitGroup
		for idx, spec := range specs {
			qWG.Add(1)
			go func(i int, sp ai.DevDockQuerySpec) {
				defer qWG.Done()
				qID := fmt.Sprintf("r%d-q%d", round, i)
				label := queryDisplayLabel(req.QueryEngine, sp)
				qStart := time.Now()
				var formatted, pillSummary string
				var qErr error
				if sp.FSAction != "" {
					if !req.CanReadWorkspaceFS {
						qErr = errors.New("当前会话未开启工作区本地文件只读权限")
					} else {
						formatted, pillSummary, qErr = s.executeAIWorkspaceFSQuery(ctx, req.WorkspaceRoot, sp)
					}
				} else if !req.CanQueryReadOnly {
					qErr = errors.New("当前会话未绑定数据库连接，无法执行数据库查询")
				} else {
					formatted, pillSummary, qErr = s.executeAIReadOnlyQuery(ctx, req.ConnectionID, req.ActiveTarget, sp)
				}
				wallMs := time.Since(qStart).Milliseconds()
				if qErr != nil {
					errMsg := truncateString(qErr.Error(), 110)
					sendEvent("tool", map[string]any{
						"id":          qID,
						"phase":       "error",
						"engine":      req.QueryEngine,
						"label":       label,
						"summary":     fmt.Sprintf("%s · %dms", errMsg, wallMs),
						"duration_ms": wallMs,
					})
					outcomes[i] = queryOutcome{
						errLine: fmt.Sprintf("- 查询 `%s` 失败：%s\n", label, qErr.Error()),
					}
					return
				}
				sendEvent("tool", map[string]any{
					"id":          qID,
					"phase":       "done",
					"engine":      req.QueryEngine,
					"label":       label,
					"summary":     pillSummary,
					"duration_ms": wallMs,
				})
				rawQuery := strings.TrimSpace(sp.SQL)
				if rawQuery == "" {
					rawQuery = label
				} else if sp.Database != "" && !strings.Contains(strings.ToLower(rawQuery), strings.ToLower(sp.Database)+".") {
					rawQuery = "-- db:" + sp.Database + "\n" + rawQuery
				}
				outcomes[i] = queryOutcome{formatted: formatted, okRaw: rawQuery}
			}(idx, spec)
		}
		qWG.Wait()

		for _, out := range outcomes {
			if out.errLine != "" {
				roundResults.WriteString(out.errLine)
			} else if out.formatted != "" {
				roundResults.WriteString(out.formatted)
				if out.okRaw != "" {
					succeededQueryLabels = append(succeededQueryLabels, out.okRaw)
				}
			}
		}

		roundLimit := aiTotalRoundBytes
		if req.CanReadWorkspaceFS {
			roundLimit = 36 * 1024
		}
		req.QueryRoundResults = truncateUTF8BytesLocal(roundResults.String(), roundLimit)
		if hasVisibleText {
			needSepBeforeNextText = true
		}
	}

	durMs := time.Since(start).Milliseconds()
	taskName := req.Task
	if taskName == "" {
		taskName = "chat"
	}

	auditPrompt := strings.TrimSpace(req.Prompt)
	if len(req.Images) > 0 {
		prefix := fmt.Sprintf("[图片 x%d]", len(req.Images))
		if auditPrompt != "" {
			auditPrompt = prefix + " " + auditPrompt
		} else {
			auditPrompt = prefix
		}
	}

	if err != nil {
		status := "error"
		if errors.Is(err, context.Canceled) {
			status = "ok"
		} else {
			sendEvent("error", map[string]any{"message": err.Error()})
		}
		s.store.AppendAudit(storage.AuditLog{
			ConnectionID: req.ConnectionID,
			Module:       "ai",
			Action:       taskName,
			Summary:      truncate(usedProvider+": "+auditPrompt, 160),
			Status:       status,
			DurationMs:   durMs,
		})
		return
	}

	if learned, ok := s.autoLearnFromCompletedTurn(req.ConnectionID, req.Prompt, visibleAnswer.String(), succeededQueryLabels); ok {
		if cnt, err := s.store.CountKBEntries(req.ConnectionID); err == nil {
			sendEvent("kb_update", map[string]any{
				"count": cnt,
				"title": learned.Title,
			})
		}
	}

	s.store.AppendAudit(storage.AuditLog{
		ConnectionID: req.ConnectionID,
		Module:       "ai",
		Action:       taskName,
		Summary:      truncate(usedProvider+": "+auditPrompt, 160),
		Status:       "ok",
		DurationMs:   durMs,
	})
	sendEvent("done", map[string]any{"duration_ms": durMs})
}
