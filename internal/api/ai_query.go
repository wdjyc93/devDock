package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"devdock/internal/ai"
	esdriver "devdock/internal/drivers/es"
	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/guard"
	"devdock/internal/jumpserver"
	"devdock/internal/storage"
)

const (
	aiQueryHardTimeout = 60 * time.Second
	aiMaxQueryRounds   = 6
	aiMaxQueriesPerRnd = 5
	aiQueryResultBytes = 3500
	aiTotalRoundBytes  = 20 * 1024
)

func validateAIReadOnlySQL(envLevel, sqlText string) error {
	trimmed := strings.TrimSpace(sqlText)
	if trimmed == "" {
		return errors.New("空的 SQL 查询")
	}
	stmts := sqldriver.SplitSQLStatements(trimmed)
	if len(stmts) == 0 {
		stmts = []string{trimmed}
	}
	for _, stmt := range stmts {
		d := guard.CheckSQL(envLevel, true, stmt)
		if d.Action != guard.ActionAllow || !d.ReadOnly || d.Risk != "safe" {
			reason := strings.TrimSpace(d.Reason)
			if reason == "" {
				reason = "AI 仅允许执行安全只读查询（SELECT / SHOW / DESCRIBE / EXPLAIN）"
			}
			return errors.New(reason)
		}
	}
	return nil
}

func validateAIReadOnlyES(envLevel, method, path string) (string, string, error) {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == "" {
		m = "GET"
	}
	p := strings.TrimSpace(path)
	if p == "" {
		p = "/"
	}
	d := guard.CheckES(envLevel, true, m, p)
	if d.Action != guard.ActionAllow || !d.ReadOnly || d.Risk != "safe" {
		reason := strings.TrimSpace(d.Reason)
		if reason == "" {
			reason = "AI 仅允许执行 ES 只读查询接口（GET / 只读 _search / _count / _cat 等）"
		}
		return m, p, errors.New(reason)
	}
	return m, p, nil
}

func queryDisplayLabel(engine string, spec ai.DevDockQuerySpec) string {
	if engine == "fs" || spec.FSAction != "" {
		return fsQueryDisplayLabel(spec)
	}
	if engine == "es" {
		m := strings.ToUpper(strings.TrimSpace(spec.Method))
		if m == "" {
			m = "GET"
		}
		p := strings.TrimSpace(spec.Path)
		if p == "" {
			p = "/"
		}
		return truncateString(m+" "+p, 84)
	}
	dbPrefix := ""
	if db := strings.TrimSpace(spec.Database); db != "" {
		dbPrefix = "[" + db + "] "
	}
	singleLine := strings.Join(strings.Fields(spec.SQL), " ")
	return truncateString(dbPrefix+singleLine, 84)
}

func (s *Server) executeAIReadOnlyQuery(
	ctx context.Context,
	connID string,
	activeTarget string,
	spec ai.DevDockQuerySpec,
) (string, string, error) {
	conn, sec, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		return "", "", fmt.Errorf("连接不存在：%w", err)
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)

	switch conn.Type {
	case "mysql":
		if err := validateAIReadOnlySQL(env.Level, spec.SQL); err != nil {
			s.store.AppendAudit(storage.AuditLog{
				EnvID:        conn.EnvID,
				ConnectionID: conn.ID,
				Module:       "ai",
				Action:       "readonly_query",
				Summary:      truncate(strings.Join(strings.Fields(spec.SQL), " "), 160),
				Status:       "blocked",
			})
			return "", "", err
		}

		dbName := strings.TrimSpace(spec.Database)
		if dbName == "" {
			dbName = strings.TrimSpace(activeTarget)
		}
		if dbName == "" {
			dbName = strings.TrimSpace(conn.Config.Database)
		}

		if preErr := s.preflightValidateSQLAgainstSnapshot(conn.ID, dbName, spec.SQL); preErr != nil {
			s.store.AppendAudit(storage.AuditLog{
				EnvID:        conn.EnvID,
				ConnectionID: conn.ID,
				Module:       "ai",
				Action:       "readonly_query",
				Summary:      truncate(strings.Join(strings.Fields(spec.SQL), " "), 160),
				Status:       "blocked",
			})
			return "", "", preErr
		}

		res, execErr := s.sqlMgr.ExecuteWithHardTimeout(ctx, conn, sec, dbName, spec.SQL, 50, aiQueryHardTimeout)
		if execErr != nil && conn.Config.JumpServerAssetID != "" && isJumpServerAuthOrTokenError(execErr) {
			rcCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			upConn, upSec, rerr := s.refreshJumpServerConnection(rcCtx, conn.ID, "")
			cancel()
			if rerr != nil {
				var mfaErr *jumpserver.MFARequiredError
				if errors.As(rerr, &mfaErr) {
					return "", "", errors.New("JumpServer 临时令牌已过期且需要 MFA 动态码，请先点击连接卡片上的「刷新令牌」后重试")
				}
			} else {
				conn, sec = upConn, upSec
				res, execErr = s.sqlMgr.ExecuteWithHardTimeout(ctx, upConn, upSec, dbName, spec.SQL, 50, aiQueryHardTimeout)
			}
		}
		if execErr != nil && isDescribePacketError(execErr) {
			if targetDB, targetTable, ok := parseDescribeTarget(spec.SQL, dbName); ok {
				fbSQL := buildDescribeFallbackSQL(targetDB, targetTable)
				if fbRes, fbErr := s.sqlMgr.ExecuteWithHardTimeout(ctx, conn, sec, targetDB, fbSQL, 100, aiQueryHardTimeout); fbErr == nil {
					res = fbRes
					execErr = nil
				}
			}
		}

		if execErr != nil {
			status := "error"
			if strings.Contains(execErr.Error(), "60 秒") {
				status = "timeout"
			}
			s.store.AppendAudit(storage.AuditLog{
				EnvID:        conn.EnvID,
				ConnectionID: conn.ID,
				Module:       "ai",
				Action:       "readonly_query",
				Summary:      truncate(strings.Join(strings.Fields(spec.SQL), " "), 160),
				Status:       status,
			})
			if hint := s.buildSchemaErrorHint(conn.ID, dbName, spec.SQL, execErr); hint != "" {
				return "", "", fmt.Errorf("%s%s", execErr.Error(), hint)
			}
			return "", "", execErr
		}

		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "ai",
			Action:       "readonly_query",
			Summary:      truncate(strings.Join(strings.Fields(spec.SQL), " "), 160),
			Status:       "ok",
			DurationMs:   res.DurationMs,
		})

		summary := fmt.Sprintf("%d 行 · %dms", len(res.Rows), res.DurationMs)
		if res.Truncated {
			summary += "（已截断前 50 行）"
		}
		return formatSQLResultForAI(dbName, spec.SQL, res), summary, nil

	case "es":
		method, path, err := validateAIReadOnlyES(env.Level, spec.Method, spec.Path)
		if err != nil {
			s.store.AppendAudit(storage.AuditLog{
				EnvID:        conn.EnvID,
				ConnectionID: conn.ID,
				Module:       "ai",
				Action:       "readonly_query",
				Summary:      truncate(method+" "+path, 160),
				Status:       "blocked",
			})
			return "", "", err
		}

		esCtx, cancel := context.WithTimeout(ctx, aiQueryHardTimeout)
		defer cancel()
		res, execErr := s.esMgr.Execute(esCtx, conn, sec, esdriver.ExecuteRequest{
			Method: method,
			Path:   path,
			Body:   spec.Body,
		})
		if execErr != nil {
			if errors.Is(execErr, context.DeadlineExceeded) || errors.Is(esCtx.Err(), context.DeadlineExceeded) {
				execErr = errors.New("ES 查询超过 60 秒，已断开请求连接")
			}
			s.store.AppendAudit(storage.AuditLog{
				EnvID:        conn.EnvID,
				ConnectionID: conn.ID,
				Module:       "ai",
				Action:       "readonly_query",
				Summary:      truncate(method+" "+path, 160),
				Status:       "error",
			})
			return "", "", execErr
		}
		status := "ok"
		if res.StatusCode >= 400 {
			status = "error"
		}
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "ai",
			Action:       "readonly_query",
			Summary:      truncate(method+" "+path, 160),
			Status:       status,
			DurationMs:   res.DurationMs,
		})
		pill := fmt.Sprintf("HTTP %d · %dms", res.StatusCode, res.DurationMs)
		if res.StatusCode >= 400 {
			return formatESResultForAI(method, path, res), pill, fmt.Errorf("HTTP %d: %s", res.StatusCode, truncateString(res.Formatted, 180))
		}
		return formatESResultForAI(method, path, res), pill, nil

	default:
		return "", "", fmt.Errorf("当前数据源类型 %s 暂不支持 AI 自动直查", conn.Type)
	}
}

func formatSQLResultForAI(dbName, sqlText string, res sqldriver.ExecResult) string {
	var b strings.Builder
	if dbName != "" {
		b.WriteString(fmt.Sprintf("库 `%s` ", dbName))
	}
	b.WriteString(fmt.Sprintf("SQL：%s\n", strings.Join(strings.Fields(sqlText), " ")))
	b.WriteString(fmt.Sprintf("返回 %d 行（耗时 %dms", len(res.Rows), res.DurationMs))
	if res.Truncated {
		b.WriteString("，仅展示前 50 行")
	}
	b.WriteString("）：\n")

	if len(res.Rows) == 0 {
		b.WriteString("(0 行结果)\n")
		return b.String()
	}

	raw, err := json.Marshal(res.Rows)
	if err != nil {
		return b.String() + "(结果序列化失败)\n"
	}
	b.WriteString(truncateUTF8BytesLocal(string(raw), aiQueryResultBytes))
	b.WriteByte('\n')
	return b.String()
}

func formatESResultForAI(method, path string, res esdriver.ExecuteResult) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("%s %s -> HTTP %d (%dms):\n", method, path, res.StatusCode, res.DurationMs))
	b.WriteString(truncateUTF8BytesLocal(res.Formatted, aiQueryResultBytes))
	b.WriteByte('\n')
	return b.String()
}

func truncateUTF8BytesLocal(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "\n...(truncated)"
}

func truncateString(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "..."
}

func isDescribePacketError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "malformed packet") || strings.Contains(msg, "bad connection")
}

func parseDescribeTarget(sqlText, defaultDB string) (dbName, tableName string, ok bool) {
	fields := strings.Fields(strings.TrimRight(strings.TrimSpace(sqlText), ";"))
	if len(fields) != 2 {
		return "", "", false
	}
	verb := strings.ToUpper(fields[0])
	if verb != "DESCRIBE" && verb != "DESC" {
		return "", "", false
	}
	cleanIdent := func(s string) string {
		s = strings.Trim(s, "`\"' ")
		for _, ch := range s {
			if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '$') {
				return ""
			}
		}
		return s
	}
	target := fields[1]
	if dot := strings.IndexByte(target, '.'); dot >= 0 {
		db := cleanIdent(target[:dot])
		tbl := cleanIdent(target[dot+1:])
		if db == "" || tbl == "" {
			return "", "", false
		}
		return db, tbl, true
	}
	tbl := cleanIdent(target)
	if tbl == "" {
		return "", "", false
	}
	return cleanIdent(defaultDB), tbl, true
}

func buildDescribeFallbackSQL(dbName, tableName string) string {
	esc := func(s string) string { return strings.ReplaceAll(s, "'", "''") }
	if dbName != "" {
		return fmt.Sprintf(
			"SELECT column_name AS Field, column_type AS Type, is_nullable AS `Null`, column_key AS `Key`, COALESCE(column_default,'') AS `Default`, COALESCE(column_comment,'') AS Extra FROM information_schema.columns WHERE table_schema = '%s' AND table_name = '%s' ORDER BY ordinal_position",
			esc(dbName), esc(tableName),
		)
	}
	return fmt.Sprintf(
		"SELECT column_name AS Field, column_type AS Type, is_nullable AS `Null`, column_key AS `Key`, COALESCE(column_default,'') AS `Default`, COALESCE(column_comment,'') AS Extra FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = '%s' ORDER BY ordinal_position",
		esc(tableName),
	)
}

var (
	unknownDBTableRe   = regexp.MustCompile("(?i)(?:`?([a-zA-Z0-9_]+)`?\\s*\\.\\s*`?([a-zA-Z0-9_]+)`?)")
	fromJoinTableRe    = regexp.MustCompile("(?i)\\b(?:FROM|JOIN)\\s+(?:`?([a-zA-Z0-9_]+)`?\\s*\\.\\s*)?`?([a-zA-Z0-9_]+)`?")
	fromJoinAliasRe    = regexp.MustCompile("(?i)\\b(?:FROM|JOIN)\\s+(?:`?([a-zA-Z0-9_]+)`?\\s*\\.\\s*)?`?([a-zA-Z0-9_]+)`?(?:\\s+(?:AS\\s+)?`?([a-zA-Z][a-zA-Z0-9_]*)`?)?")
	aliasColRefRe      = regexp.MustCompile("\\b([a-zA-Z][a-zA-Z0-9_]*)\\.([a-zA-Z_][a-zA-Z0-9_]*)\\b")
	whereClauseSplitRe = regexp.MustCompile("(?is)\\bWHERE\\b([\\s\\S]*?)(?:\\bGROUP\\s+BY\\b|\\bORDER\\s+BY\\b|\\bLIMIT\\b|\\bHAVING\\b|;|$)")
	whereColCompareRe  = regexp.MustCompile("(?i)(?:^|\\bWHERE\\b|\\bAND\\b|\\bOR\\b|\\()\\s*`?([a-zA-Z_][a-zA-Z0-9_]*)`?\\s*(?:=|!=|<>|<=|>=|<|>|\\bIN\\b|\\bNOT\\s+IN\\b|\\bLIKE\\b|\\bIS\\b|\\bBETWEEN\\b)")
	sqlKeywordSet      = map[string]bool{
		"where": true, "on": true, "and": true, "or": true, "as": true, "join": true,
		"left": true, "right": true, "inner": true, "outer": true, "cross": true,
		"group": true, "order": true, "limit": true, "having": true, "union": true, "set": true,
		"not": true, "null": true, "true": true, "false": true, "exists": true, "case": true,
	}
)

func stripSQLStringsAndComments(sqlText string) string {
	var out strings.Builder
	inSingle, inDouble := false, false
	inLineComment, inBlockComment := false, false
	n := len(sqlText)
	for i := 0; i < n; i++ {
		ch := sqlText[i]
		if inLineComment {
			if ch == '\n' {
				inLineComment = false
				out.WriteByte(' ')
			}
			continue
		}
		if inBlockComment {
			if ch == '*' && i+1 < n && sqlText[i+1] == '/' {
				inBlockComment = false
				i++
				out.WriteByte(' ')
			}
			continue
		}
		if inSingle {
			if ch == '\\' {
				i++
				continue
			}
			if ch == '\'' {
				inSingle = false
				out.WriteByte(' ')
			}
			continue
		}
		if inDouble {
			if ch == '\\' {
				i++
				continue
			}
			if ch == '"' {
				inDouble = false
				out.WriteByte(' ')
			}
			continue
		}
		if ch == '-' && i+1 < n && sqlText[i+1] == '-' {
			inLineComment = true
			i++
			continue
		}
		if ch == '#' {
			inLineComment = true
			continue
		}
		if ch == '/' && i+1 < n && sqlText[i+1] == '*' {
			inBlockComment = true
			i++
			continue
		}
		if ch == '\'' {
			inSingle = true
			continue
		}
		if ch == '"' {
			inDouble = true
			continue
		}
		out.WriteByte(ch)
	}
	return out.String()
}

// preflightValidateSQLAgainstSnapshot rejects hallucinated database/table/column names
// before touching the remote DB, immediately returning exact schema facts.
func (s *Server) preflightValidateSQLAgainstSnapshot(connID, defaultDB, sqlText string) error {
	rec, ok, err := s.store.GetSchemaMemory(connID)
	if err != nil || !ok || rec.SnapshotJSON == "" || rec.SnapshotJSON == "{}" {
		return nil
	}
	var snap sqldriver.ConnectionSchemaSnapshot
	if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) != nil || len(snap.Tables) == 0 {
		return nil
	}
	return validateSQLAgainstSnapshot(snap, defaultDB, sqlText)
}

func validateSQLAgainstSnapshot(snap sqldriver.ConnectionSchemaSnapshot, defaultDB, sqlText string) error {
	cleaned := stripSQLStringsAndComments(sqlText)
	upper := strings.ToUpper(strings.TrimSpace(cleaned))
	if upper == "" ||
		strings.HasPrefix(upper, "SHOW ") ||
		strings.HasPrefix(upper, "DESCRIBE ") ||
		strings.HasPrefix(upper, "DESC ") ||
		strings.HasPrefix(upper, "EXPLAIN ") ||
		strings.HasPrefix(upper, "WITH ") ||
		strings.Contains(upper, "INFORMATION_SCHEMA") ||
		strings.Contains(upper, "(SELECT") ||
		strings.Contains(upper, "( SELECT") {
		return nil
	}

	dbSet := make(map[string]bool, len(snap.Databases))
	for _, d := range snap.Databases {
		dbSet[strings.ToLower(d)] = true
	}
	tableMap := make(map[string]sqldriver.TableMemory, len(snap.Tables))
	byTableOnly := make(map[string][]sqldriver.TableMemory)
	for _, t := range snap.Tables {
		key := strings.ToLower(t.Database + "." + t.Name)
		tableMap[key] = t
		byTableOnly[strings.ToLower(t.Name)] = append(byTableOnly[strings.ToLower(t.Name)], t)
	}

	type resolvedRef struct {
		alias string
		table sqldriver.TableMemory
	}
	var refs []resolvedRef
	aliasToTable := make(map[string]sqldriver.TableMemory)

	for _, m := range fromJoinAliasRe.FindAllStringSubmatch(cleaned, 12) {
		if len(m) < 4 {
			continue
		}
		db := strings.TrimSpace(m[1])
		tbl := strings.TrimSpace(m[2])
		alias := strings.TrimSpace(m[3])
		if tbl == "" || sqlKeywordSet[strings.ToLower(tbl)] {
			continue
		}
		if db != "" && !dbSet[strings.ToLower(db)] {
			var matches []string
			for _, t := range byTableOnly[strings.ToLower(tbl)] {
				matches = append(matches, formatTableColsHint(t))
			}
			msg := fmt.Sprintf("拦截未知库名 `%s`（有效库名: %s）", db, strings.Join(snap.Databases, ", "))
			if len(matches) > 0 {
				msg += "；真实表位置: " + strings.Join(matches, "; ")
			}
			return errors.New(msg)
		}

		var resolved sqldriver.TableMemory
		found := false
		if db != "" {
			resolved, found = tableMap[strings.ToLower(db+"."+tbl)]
			if !found {
				return fmt.Errorf("拦截未知表 `%s.%s`（请先核对库中真实表名）", db, tbl)
			}
		} else if defaultDB != "" {
			resolved, found = tableMap[strings.ToLower(defaultDB+"."+tbl)]
			if !found {
				cands := byTableOnly[strings.ToLower(tbl)]
				if len(cands) == 1 {
					resolved, found = cands[0], true
				} else if len(cands) > 1 {
					var locs []string
					for _, c := range cands {
						locs = append(locs, c.Database+"."+c.Name)
					}
					return fmt.Errorf("表 `%s` 不在默认库 `%s` 中（存在于: %s，请显式写库名.表名）", tbl, defaultDB, strings.Join(locs, ", "))
				} else {
					return fmt.Errorf("拦截未知表 `%s`（请先从知识库或 information_schema 确认真实表名）", tbl)
				}
			}
		} else {
			cands := byTableOnly[strings.ToLower(tbl)]
			if len(cands) == 1 {
				resolved, found = cands[0], true
			} else if len(cands) == 0 {
				return fmt.Errorf("拦截未知表 `%s`（请先从知识库或 information_schema 确认真实表名）", tbl)
			}
		}

		if found {
			if alias != "" && !sqlKeywordSet[strings.ToLower(alias)] {
				aliasToTable[strings.ToLower(alias)] = resolved
			}
			aliasToTable[strings.ToLower(resolved.Name)] = resolved
			refs = append(refs, resolvedRef{alias: alias, table: resolved})
		}
	}

	if len(refs) == 0 {
		return nil
	}

	// Build column sets per resolved table
	hasCol := func(t sqldriver.TableMemory, col string) bool {
		low := strings.ToLower(col)
		for _, c := range t.Columns {
			if strings.ToLower(c.Name) == low {
				return true
			}
		}
		return false
	}

	// Check qualified alias.col references
	for _, m := range aliasColRefRe.FindAllStringSubmatch(cleaned, 80) {
		if len(m) < 3 {
			continue
		}
		qualifier := strings.ToLower(m[1])
		col := m[2]
		if dbSet[qualifier] {
			continue // qualifier is a db name in db.table
		}
		if t, ok := aliasToTable[qualifier]; ok {
			if !hasCol(t, col) {
				return fmt.Errorf("拦截不存在字段 `%s.%s`；真实结构: %s", m[1], col, formatTableColsHint(t))
			}
		}
	}

	// For single-table queries, also verify WHERE column comparisons
	if len(refs) == 1 {
		t := refs[0].table
		if wm := whereClauseSplitRe.FindStringSubmatch(cleaned); len(wm) >= 2 {
			wherePart := wm[1]
			for _, cm := range whereColCompareRe.FindAllStringSubmatch(wherePart, 20) {
				if len(cm) < 2 {
					continue
				}
				col := cm[1]
				if sqlKeywordSet[strings.ToLower(col)] {
					continue
				}
				if !hasCol(t, col) {
					return fmt.Errorf("拦截不存在字段 `%s.%s`；真实结构: %s", t.Name, col, formatTableColsHint(t))
				}
			}
		}
	}
	return nil
}

func (s *Server) buildSchemaErrorHint(connID, defaultDB, sqlText string, execErr error) string {
	if execErr == nil {
		return ""
	}
	low := strings.ToLower(execErr.Error())
	isMissingDB := strings.Contains(low, "does not exist") || strings.Contains(low, "unknown database")
	isMissingCol := strings.Contains(low, "unknown column")
	if !isMissingDB && !isMissingCol {
		return ""
	}
	rec, ok, err := s.store.GetSchemaMemory(connID)
	if err != nil || !ok || rec.SnapshotJSON == "" || rec.SnapshotJSON == "{}" {
		return ""
	}
	var snap sqldriver.ConnectionSchemaSnapshot
	if json.Unmarshal([]byte(rec.SnapshotJSON), &snap) != nil || len(snap.Databases) == 0 {
		return ""
	}
	dbSet := make(map[string]bool, len(snap.Databases))
	for _, d := range snap.Databases {
		dbSet[strings.ToLower(d)] = true
	}

	if isMissingDB {
		var missingTables []string
		seenTbl := make(map[string]bool)
		for _, m := range unknownDBTableRe.FindAllStringSubmatch(sqlText, 10) {
			if len(m) >= 3 && !dbSet[strings.ToLower(m[1])] {
				tblLow := strings.ToLower(m[2])
				if !seenTbl[tblLow] {
					seenTbl[tblLow] = true
					missingTables = append(missingTables, tblLow)
				}
			}
		}
		var matches []string
		for _, tblLow := range missingTables {
			for _, t := range snap.Tables {
				if strings.ToLower(t.Name) == tblLow {
					matches = append(matches, formatTableColsHint(t))
				}
			}
		}
		hint := "（有效库名: " + strings.Join(snap.Databases, ", ") + "）"
		if len(matches) > 0 {
			hint += "；真实表位置: " + strings.Join(matches, "; ")
		}
		return hint
	}

	// Unknown column: attach exact columns of tables referenced in the SQL
	type tblRef struct{ db, tbl string }
	var refs []tblRef
	seen := make(map[string]bool)
	for _, m := range fromJoinTableRe.FindAllStringSubmatch(sqlText, 8) {
		if len(m) < 3 {
			continue
		}
		db := strings.ToLower(strings.TrimSpace(m[1]))
		if db == "" {
			db = strings.ToLower(strings.TrimSpace(defaultDB))
		}
		tbl := strings.ToLower(strings.TrimSpace(m[2]))
		key := db + "." + tbl
		if tbl != "" && !seen[key] {
			seen[key] = true
			refs = append(refs, tblRef{db: db, tbl: tbl})
		}
	}
	var hints []string
	for _, r := range refs {
		for _, t := range snap.Tables {
			if strings.ToLower(t.Name) == r.tbl && (r.db == "" || strings.ToLower(t.Database) == r.db) {
				hints = append(hints, formatTableColsHint(t))
				if len(hints) >= 3 {
					break
				}
			}
		}
	}
	if len(hints) == 0 {
		return ""
	}
	return "；相关表真实字段: " + strings.Join(hints, "; ")
}

func formatTableColsHint(t sqldriver.TableMemory) string {
	cols := make([]string, 0, len(t.Columns))
	for i, c := range t.Columns {
		if i >= 24 {
			cols = append(cols, fmt.Sprintf("...共%d列", len(t.Columns)))
			break
		}
		cols = append(cols, c.Name)
	}
	return fmt.Sprintf("%s.%s(%s)", t.Database, t.Name, strings.Join(cols, ", "))
}
