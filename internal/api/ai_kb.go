package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"

	esdriver "devdock/internal/drivers/es"
	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/storage"
)

var (
	kbHeadingRe   = regexp.MustCompile(`^#{1,3}\s+(.+?)\s*$`)
	kbTableHintRe = regexp.MustCompile(`\b([a-zA-Z][a-zA-Z0-9_]{2,}(?:\.[a-zA-Z][a-zA-Z0-9_]{1,})?)\b`)
	kbSQLFenceRe  = regexp.MustCompile("(?is)```(?:sql|esdsl)?\\s*\\r?\\n([\\s\\S]*?)```")
)

func (s *Server) handleAIKBList(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	conn, _, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	s.ensureAutoKBInitialized(conn)
	entries, err := s.store.ListKBEntries(connID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entries": entries,
		"count":   len(entries),
	})
}

func (s *Server) handleAIKBRebuild(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	conn, _, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	rec, ok, err := s.store.GetSchemaMemory(connID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !ok || rec.SnapshotJSON == "" || rec.SnapshotJSON == "{}" {
		writeError(w, http.StatusBadRequest, "请先同步一次连接库表结构后再重建知识库")
		return
	}
	if err := s.autoPopulateKBFromRecord(conn, rec); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	entries, err := s.store.ListKBEntries(connID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entries": entries,
		"count":   len(entries),
	})
}

func (s *Server) handleAIKBCreate(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	if _, _, err := s.store.GetConnectionWithSecret(connID); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var in storage.KBEntryInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	if strings.TrimSpace(in.Tags) == "" {
		in.Tags = extractAutoKBTags(in.Title + "\n" + in.Content)
	}
	entry, err := s.store.CreateKBEntry(connID, in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	cnt, _ := s.store.CountKBEntries(connID)
	writeJSON(w, http.StatusOK, map[string]any{
		"entry": entry,
		"count": cnt,
	})
}

func (s *Server) handleAIKBUpdate(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	entryID := r.PathValue("entryId")
	var in storage.KBEntryInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	entry, err := s.store.UpdateKBEntry(connID, entryID, in)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "知识条目不存在")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entry": entry,
	})
}

func (s *Server) handleAIKBDelete(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	entryID := r.PathValue("entryId")
	if err := s.store.DeleteKBEntry(connID, entryID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "知识条目不存在")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cnt, _ := s.store.CountKBEntries(connID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "count": cnt})
}

func (s *Server) handleAIKBClear(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	if err := s.store.ClearKBEntries(connID); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "count": 0})
}

func (s *Server) handleAIKBImport(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	if _, _, err := s.store.GetConnectionWithSecret(connID); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var body struct {
		RawText         string `json:"raw_text"`
		DefaultCategory string `json:"default_category"`
		SourceName      string `json:"source_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	raw := strings.TrimSpace(body.RawText)
	if raw == "" {
		writeError(w, http.StatusBadRequest, "导入内容不能为空")
		return
	}
	items := parseKBImportChunks(raw, body.DefaultCategory, body.SourceName)
	if len(items) == 0 {
		writeError(w, http.StatusBadRequest, "未解析出有效的知识条目")
		return
	}
	created, err := s.store.CreateKBEntriesBatch(connID, items)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cnt, _ := s.store.CountKBEntries(connID)
	writeJSON(w, http.StatusOK, map[string]any{
		"imported": len(created),
		"entries":  created,
		"count":    cnt,
	})
}

func parseKBImportChunks(raw, defaultCat, sourceName string) []storage.KBEntryInput {
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")

	var out []storage.KBEntryInput
	var curTitle string
	var curBody strings.Builder

	flush := func() {
		body := strings.TrimSpace(curBody.String())
		curBody.Reset()
		if curTitle == "" && body == "" {
			return
		}
		title := strings.TrimSpace(curTitle)
		if title == "" {
			title = firstMeaningfulLine(body, sourceName)
		}
		if body == "" {
			body = title
		}
		cat := inferKBCategory(title, body, defaultCat)
		out = append(out, storage.KBEntryInput{
			Category: cat,
			Title:    truncateString(title, 80),
			Content:  body,
			Tags:     extractAutoKBTags(title + "\n" + body),
			Source:   "import",
		})
		curTitle = ""
	}

	inFence := false
	headingCount := 0
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") {
			inFence = !inFence
		}
		if !inFence {
			if m := kbHeadingRe.FindStringSubmatch(trimmed); len(m) == 2 {
				headingCount++
				flush()
				curTitle = strings.TrimSpace(m[1])
				continue
			}
		}
		curBody.WriteString(line)
		curBody.WriteByte('\n')
	}
	flush()

	// If no markdown headings were found and text is very long, split on blank-line separated blocks
	if headingCount == 0 && len(out) == 1 && len(normalized) > 1600 {
		blocks := strings.Split(normalized, "\n\n")
		if len(blocks) > 1 {
			var chunked []storage.KBEntryInput
			var acc strings.Builder
			flushChunk := func() {
				txt := strings.TrimSpace(acc.String())
				acc.Reset()
				if txt == "" {
					return
				}
				title := firstMeaningfulLine(txt, sourceName)
				chunked = append(chunked, storage.KBEntryInput{
					Category: inferKBCategory(title, txt, defaultCat),
					Title:    truncateString(title, 80),
					Content:  txt,
					Tags:     extractAutoKBTags(txt),
					Source:   "import",
				})
			}
			for _, blk := range blocks {
				if acc.Len()+len(blk) > 1000 && acc.Len() > 0 {
					flushChunk()
				}
				if acc.Len() > 0 {
					acc.WriteString("\n\n")
				}
				acc.WriteString(strings.TrimSpace(blk))
			}
			flushChunk()
			if len(chunked) > 0 {
				return chunked
			}
		}
	}

	return out
}

func firstMeaningfulLine(body, fallback string) string {
	for _, line := range strings.Split(body, "\n") {
		t := strings.TrimSpace(strings.TrimLeft(line, "-*#/> "))
		if t != "" {
			return truncateString(t, 60)
		}
	}
	if strings.TrimSpace(fallback) != "" {
		return strings.TrimSpace(fallback)
	}
	return "导入知识条目"
}

func inferKBCategory(title, content, defaultCat string) string {
	combined := strings.ToLower(title + "\n" + content)
	switch {
	case strings.Contains(combined, "join") || strings.Contains(combined, "关联") || strings.Contains(combined, "外键") || strings.Contains(combined, "关系"):
		return "relation"
	case strings.Contains(combined, "枚举") || strings.Contains(combined, "状态码") || strings.Contains(combined, "字典") || strings.Contains(combined, "取值"):
		return "dict"
	case strings.Contains(combined, "select ") || strings.Contains(combined, "```sql") || strings.Contains(combined, "模板") || strings.Contains(combined, "_search"):
		return "sql_template"
	case defaultCat != "":
		return defaultCat
	default:
		return "doc"
	}
}

func extractAutoKBTags(text string) string {
	stop := map[string]bool{
		"select": true, "from": true, "where": true, "join": true, "left": true, "inner": true,
		"right": true, "outer": true, "cross": true, "and": true, "or": true, "group": true,
		"order": true, "limit": true, "as": true, "on": true, "in": true, "not": true, "null": true,
		"desc": true, "asc": true, "sql": true, "json": true, "http": true, "https": true,
		"get": true, "post": true, "information_schema": true, "table_schema": true, "table_name": true,
		"column_name": true, "column_comment": true, "table_comment": true, "data_type": true,
		"group_concat": true, "ordinal_position": true, "is_nullable": true, "column_key": true,
		"column_default": true, "tables": true, "columns": true,
	}
	seen := make(map[string]bool)
	var tags []string
	addTag := func(raw string) bool {
		t := strings.Trim(raw, "`\"' ")
		low := strings.ToLower(t)
		if t == "" || stop[low] || seen[low] {
			return false
		}
		if strings.HasPrefix(low, "information_schema.") || low == "information_schema" {
			return false
		}
		seen[low] = true
		tags = append(tags, t)
		return len(tags) >= 12
	}

	// Pass 1: explicit FROM / JOIN [db.]table references (highest priority)
	for _, m := range fromJoinTableRe.FindAllStringSubmatch(text, 40) {
		if len(m) < 3 {
			continue
		}
		db := strings.TrimSpace(m[1])
		tbl := strings.TrimSpace(m[2])
		if strings.EqualFold(db, "information_schema") || stop[strings.ToLower(tbl)] {
			continue
		}
		if db != "" && tbl != "" {
			if addTag(db + "." + tbl) {
				return strings.Join(tags, ", ")
			}
		} else if tbl != "" {
			if addTag(tbl) {
				return strings.Join(tags, ", ")
			}
		}
	}

	// Pass 2: qualified db.table tokens where left side looks like a real schema name (>= 4 chars)
	allTokens := kbTableHintRe.FindAllString(text, 120)
	for _, m := range allTokens {
		if dot := strings.IndexByte(m, '.'); dot >= 4 {
			left := m[:dot]
			right := m[dot+1:]
			if len(right) >= 3 && !strings.EqualFold(left, "information_schema") {
				if addTag(m) {
					return strings.Join(tags, ", ")
				}
			}
		}
	}

	// Pass 3: remaining snake_case identifiers (e.g. join key columns)
	for _, m := range allTokens {
		if strings.Contains(m, "_") && !strings.Contains(m, ".") {
			if addTag(m) {
				break
			}
		}
	}
	return strings.Join(tags, ", ")
}

func (s *Server) ensureAutoKBInitialized(conn storage.Connection) {
	rec, ok, err := s.store.GetSchemaMemory(conn.ID)
	if err != nil || !ok || rec.KBInitialized {
		return
	}
	if rec.SnapshotJSON == "" || rec.SnapshotJSON == "{}" {
		return
	}
	_ = s.autoPopulateKBFromRecord(conn, rec)
}

func (s *Server) autoPopulateKBFromRecord(conn storage.Connection, rec storage.SchemaMemoryRecord) error {
	saved, _ := s.store.ListSavedQueries(conn.ID)
	items := buildAutoKBEntries(conn, rec, saved)
	return s.store.ReplaceAutoSchemaKBEntries(conn.ID, items)
}

func buildAutoKBEntries(conn storage.Connection, rec storage.SchemaMemoryRecord, saved []storage.SavedQuery) []storage.KBEntryInput {
	var out []storage.KBEntryInput

	nameLower := strings.ToLower(conn.Name + " " + conn.Config.Notes)
	if conn.Type == "mysql" && (strings.Contains(nameLower, "数仓") ||
		strings.Contains(nameLower, "doris") ||
		strings.Contains(nameLower, "starrocks") ||
		strings.Contains(nameLower, "clickhouse") ||
		strings.Contains(nameLower, "selectdb") ||
		strings.Contains(nameLower, "olap")) {
		out = append(out, storage.KBEntryInput{
			Category: "rule",
			Title:    "数仓连接方言与查询规范",
			Tags:     "information_schema, SHOW CREATE TABLE",
			Content:  "本连接为数仓/OLAP 环境，避免发送 DESCRIBE（部分代理/数仓会报 malformed packet），优先直接使用上下文已知字段或查询 information_schema.columns。",
		})
	}

	if conn.Type == "mysql" && rec.SnapshotJSON != "" && rec.SnapshotJSON != "{}" {
		var snap sqldriver.ConnectionSchemaSnapshot
		if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) == nil && len(snap.Tables) > 0 {
			byDB := make(map[string][]sqldriver.TableMemory)
			for _, t := range snap.Tables {
				byDB[t.Database] = append(byDB[t.Database], t)
			}

			// 1. Per-database domain overview (prioritize databases with more tables)
			dbList := append([]string(nil), snap.Databases...)
			sort.SliceStable(dbList, func(i, j int) bool {
				return len(byDB[dbList[i]]) > len(byDB[dbList[j]])
			})
			maxDBEntries := 24
			if len(dbList) < maxDBEntries {
				maxDBEntries = len(dbList)
			}
			for _, dbName := range dbList[:maxDBEntries] {
				tbls := byDB[dbName]
				if len(tbls) == 0 {
					continue
				}
				var lines []string
				var tagList []string
				tagList = append(tagList, dbName)
				limit := 18
				if len(tbls) < limit {
					limit = len(tbls)
				}
				// Sort tables with comments first so key business tables appear at the top
				sortedTbls := append([]sqldriver.TableMemory(nil), tbls...)
				sort.SliceStable(sortedTbls, func(i, j int) bool {
					hasCmtI := sortedTbls[i].Comment != ""
					hasCmtJ := sortedTbls[j].Comment != ""
					if hasCmtI != hasCmtJ {
						return hasCmtI
					}
					return sortedTbls[i].Rows > sortedTbls[j].Rows
				})
				for _, t := range sortedTbls[:limit] {
					if len(tagList) < 10 {
						tagList = append(tagList, t.Name)
					}
					if t.Comment != "" {
						lines = append(lines, fmt.Sprintf("%s（%s）", t.Name, truncateString(t.Comment, 24)))
					} else {
						lines = append(lines, t.Name)
					}
				}
				suffix := ""
				if len(tbls) > limit {
					suffix = fmt.Sprintf(" 等共 %d 张表", len(tbls))
				}
				out = append(out, storage.KBEntryInput{
					Category: "doc",
					Title:    fmt.Sprintf("库「%s」核心表概览（%d 张表）", dbName, len(tbls)),
					Tags:     strings.Join(tagList, ", "),
					Content:  "包含主要业务表：" + strings.Join(lines, "、") + suffix,
				})
			}

			// 2. Automatically inferred join keys across tables
			ignoreCols := map[string]bool{
				"id": true, "tenant_id": true, "create_by": true, "update_by": true,
				"created_by": true, "updated_by": true, "del_flag": true, "is_deleted": true,
				"app_id": true, "shop_id": true,
			}
			type colRef struct {
				fullName string
				comment  string
			}
			keyRefs := make(map[string][]colRef)
			for _, t := range snap.Tables {
				for _, c := range t.Columns {
					low := strings.ToLower(c.Name)
					if ignoreCols[low] {
						continue
					}
					if strings.HasSuffix(low, "_id") || strings.HasSuffix(low, "_code") || low == "userid" || low == "openid" || low == "unionid" {
						ref := t.Database + "." + t.Name
						keyRefs[low] = append(keyRefs[low], colRef{fullName: ref, comment: t.Comment})
					}
				}
			}
			type keyGroup struct {
				col  string
				refs []colRef
			}
			var groups []keyGroup
			for col, refs := range keyRefs {
				if len(refs) >= 2 && len(refs) <= 45 {
					groups = append(groups, keyGroup{col: col, refs: refs})
				}
			}
			sort.Slice(groups, func(i, j int) bool {
				if len(groups[i].refs) != len(groups[j].refs) {
					return len(groups[i].refs) > len(groups[j].refs)
				}
				return groups[i].col < groups[j].col
			})
			if len(groups) > 0 {
				const batchSize = 8
				maxGroups := 24
				if len(groups) < maxGroups {
					maxGroups = len(groups)
				}
				for start := 0; start < maxGroups; start += batchSize {
					end := start + batchSize
					if end > maxGroups {
						end = maxGroups
					}
					var bodyLines []string
					tagSet := make(map[string]bool)
					var tags []string
					addTag := func(s string) {
						if !tagSet[s] && len(tags) < 14 {
							tagSet[s] = true
							tags = append(tags, s)
						}
					}
					for _, g := range groups[start:end] {
						addTag(g.col)
						tblNames := make([]string, 0, len(g.refs))
						for ri, r := range g.refs {
							if ri >= 6 {
								tblNames = append(tblNames, fmt.Sprintf("等%d张表", len(g.refs)))
								break
							}
							short := r.fullName
							if dot := strings.LastIndexByte(short, '.'); dot >= 0 {
								addTag(short[dot+1:])
							}
							if r.comment != "" {
								tblNames = append(tblNames, fmt.Sprintf("%s(%s)", short, truncateString(r.comment, 14)))
							} else {
								tblNames = append(tblNames, short)
							}
						}
						bodyLines = append(bodyLines, fmt.Sprintf("- `%s` 可关联：%s", g.col, strings.Join(tblNames, " <-> ")))
					}
					out = append(out, storage.KBEntryInput{
						Category: "relation",
						Title:    fmt.Sprintf("自动识别的跨表关联键（%d~%d）", start+1, end),
						Tags:     strings.Join(tags, ", "),
						Content:  strings.Join(bodyLines, "\n"),
					})
				}
			}
		}
	} else if conn.Type == "es" && rec.SnapshotJSON != "" && rec.SnapshotJSON != "{}" {
		var snap esdriver.ClusterMappingSnapshot
		if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) == nil && len(snap.Indices) > 0 {
			var lines []string
			var tags []string
			limit := 20
			if len(snap.Indices) < limit {
				limit = len(snap.Indices)
			}
			for _, idx := range snap.Indices[:limit] {
				tags = append(tags, idx.Index)
				var fNames []string
				for fi, f := range idx.Fields {
					if fi >= 6 {
						break
					}
					fNames = append(fNames, f.Path)
				}
				lines = append(lines, fmt.Sprintf("- %s（%d字段）：%s", idx.Index, len(idx.Fields), strings.Join(fNames, ", ")))
			}
			out = append(out, storage.KBEntryInput{
				Category: "doc",
				Title:    fmt.Sprintf("ES 集群「%s」索引结构概览（%d 个索引）", snap.ClusterName, len(snap.Indices)),
				Tags:     strings.Join(tags, ", "),
				Content:  strings.Join(lines, "\n"),
			})
		}
	}

	// 3. Include user's saved SQL/DSL snippets on this connection
	maxSaved := 8
	if len(saved) < maxSaved {
		maxSaved = len(saved)
	}
	for _, q := range saved[:maxSaved] {
		if strings.TrimSpace(q.Content) == "" {
			continue
		}
		out = append(out, storage.KBEntryInput{
			Category: "sql_template",
			Title:    "常用查询：" + truncateString(q.Title, 50),
			Tags:     extractAutoKBTags(q.Title + "\n" + q.Content),
			Content:  truncateString(strings.TrimSpace(q.Content), 1000),
		})
	}

	return out
}

func (s *Server) autoLearnFromCompletedTurn(connID, userPrompt, visibleAnswer string, succeededQueryLabels []string) (storage.KBEntry, bool) {
	if connID == "" || len(succeededQueryLabels) == 0 || strings.TrimSpace(visibleAnswer) == "" {
		return storage.KBEntry{}, false
	}
	title := strings.TrimSpace(strings.Join(strings.Fields(userPrompt), " "))
	if title == "" {
		return storage.KBEntry{}, false
	}
	title = truncateString(title, 48)

	// Filter out metadata exploration queries so KB only retains real business tables & relations
	bizQueries := make([]string, 0, len(succeededQueryLabels))
	for _, lbl := range succeededQueryLabels {
		low := strings.ToLower(lbl)
		if strings.Contains(low, "information_schema") ||
			strings.HasPrefix(low, "show ") ||
			strings.HasPrefix(low, "describe ") ||
			strings.HasPrefix(low, "desc ") {
			continue
		}
		bizQueries = append(bizQueries, lbl)
	}
	if len(bizQueries) == 0 {
		bizQueries = succeededQueryLabels
	}

	// Extract verified table/index tags from full business queries + SQL blocks + answer
	combinedForTags := strings.Join(bizQueries, "\n") + "\n" + visibleAnswer
	tags := extractAutoKBTags(combinedForTags)
	if tags == "" {
		return storage.KBEntry{}, false
	}

	// Prefer the most complete SQL/DSL code block (without truncating mid-statement)
	sqlBlock := ""
	if matches := kbSQLFenceRe.FindAllStringSubmatch(visibleAnswer, -1); len(matches) > 0 {
		for _, m := range matches {
			cand := strings.TrimSpace(m[0])
			if len(cand) > len(sqlBlock) && len(cand) <= 1800 {
				sqlBlock = cand
			}
		}
		if sqlBlock == "" {
			sqlBlock = truncateString(strings.TrimSpace(matches[0][0]), 1600)
		}
	}
	proseRaw := strings.TrimSpace(kbSQLFenceRe.ReplaceAllString(visibleAnswer, ""))
	var proseLines []string
	for _, ln := range strings.Split(proseRaw, "\n") {
		t := strings.TrimSpace(ln)
		if t == "" || strings.HasPrefix(t, "|") {
			continue
		}
		proseLines = append(proseLines, t)
		if len(proseLines) >= 4 {
			break
		}
	}
	prose := truncateString(strings.Join(proseLines, "\n"), 260)
	content := prose
	if sqlBlock != "" {
		if content != "" {
			content += "\n\n" + sqlBlock
		} else {
			content = sqlBlock
		}
	}
	if strings.TrimSpace(content) == "" {
		return storage.KBEntry{}, false
	}

	cat := "rule"
	low := strings.ToLower(visibleAnswer)
	if strings.Contains(low, "join") || strings.Contains(low, "关联") || strings.Count(tags, ",") >= 1 {
		cat = "relation"
	} else if sqlBlock != "" {
		cat = "sql_template"
	}

	entry, err := s.store.UpsertAutoLearnedKBEntry(connID, storage.KBEntryInput{
		Category: cat,
		Title:    title,
		Content:  content,
		Tags:     tags,
		Source:   "auto_learned",
	})
	if err != nil {
		return storage.KBEntry{}, false
	}
	return entry, true
}
