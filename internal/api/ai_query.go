package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
				res, execErr = s.sqlMgr.ExecuteWithHardTimeout(ctx, upConn, upSec, dbName, spec.SQL, 50, aiQueryHardTimeout)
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
