package api

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"devdock/internal/config"
	sqldriver "devdock/internal/drivers/sql"
	"devdock/internal/guard"
	"devdock/internal/storage"
)

type csvExportRequest struct {
	Filename string           `json:"filename"`
	Columns  []string         `json:"columns"`
	Rows     []map[string]any `json:"rows"`
}

type textExportRequest struct {
	Filename string `json:"filename"`
	Content  string `json:"content"`
}

type cachedExport struct {
	filename    string
	contentType string
	data        []byte
	filePath    string
	size        int64
	expiresAt   time.Time
}

var (
	exportMu    sync.Mutex
	exportCache = map[string]cachedExport{}
)

func cleanupExpiredExportsLocked(now time.Time) {
	for k, v := range exportCache {
		if now.After(v.expiresAt) {
			delete(exportCache, k)
			if v.filePath != "" {
				_ = os.Remove(v.filePath)
			}
		}
	}
}

func sanitizeFilename(raw, fallback string) string {
	name := strings.TrimSpace(raw)
	if name == "" {
		name = fallback
	}
	name = filepath.Base(name)
	name = strings.Map(func(r rune) rune {
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|':
			return '_'
		default:
			return r
		}
	}, name)
	if name == "" || name == "." || name == ".." {
		name = fallback
	}
	return name
}

func storeExportItem(filename, contentType string, data []byte) (string, string) {
	id := config.GenerateToken()[:16]
	now := time.Now()

	exportMu.Lock()
	cleanupExpiredExportsLocked(now)
	exportCache[id] = cachedExport{
		filename:    filename,
		contentType: contentType,
		data:        data,
		size:        int64(len(data)),
		expiresAt:   now.Add(2 * time.Minute),
	}
	exportMu.Unlock()

	return filename, "/api/v1/export/download/" + id
}

func storeExportFile(filename, contentType, filePath string, size int64) (string, string) {
	id := config.GenerateToken()[:16]
	now := time.Now()

	exportMu.Lock()
	cleanupExpiredExportsLocked(now)
	exportCache[id] = cachedExport{
		filename:    filename,
		contentType: contentType,
		filePath:    filePath,
		size:        size,
		expiresAt:   now.Add(5 * time.Minute),
	}
	exportMu.Unlock()

	return filename, "/api/v1/export/download/" + id
}

func (s *Server) handlePrepareCSVExport(w http.ResponseWriter, r *http.Request) {
	var req csvExportRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid export payload")
		return
	}
	if len(req.Columns) == 0 {
		writeError(w, http.StatusBadRequest, "no columns to export")
		return
	}

	var buf bytes.Buffer
	// UTF-8 BOM so Microsoft Excel on macOS / Windows displays Chinese cleanly
	buf.Write([]byte{0xEF, 0xBB, 0xBF})

	cw := csv.NewWriter(&buf)
	if err := cw.Write(req.Columns); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	record := make([]string, len(req.Columns))
	for _, row := range req.Rows {
		for i, col := range req.Columns {
			val, ok := row[col]
			if !ok || val == nil {
				record[i] = ""
			} else {
				record[i] = fmt.Sprint(val)
			}
		}
		if err := cw.Write(record); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	filename := sanitizeFilename(req.Filename, "query_result.csv")
	if !strings.HasSuffix(strings.ToLower(filename), ".csv") {
		filename += ".csv"
	}
	name, dlURL := storeExportItem(filename, "text/csv; charset=utf-8", buf.Bytes())
	writeJSON(w, http.StatusOK, map[string]string{
		"filename":     name,
		"download_url": dlURL,
	})
}

func (s *Server) handlePrepareTextExport(w http.ResponseWriter, r *http.Request) {
	var req textExportRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid export payload")
		return
	}
	filename := sanitizeFilename(req.Filename, "note.txt")
	name, dlURL := storeExportItem(filename, "text/plain; charset=utf-8", []byte(req.Content))
	writeJSON(w, http.StatusOK, map[string]string{
		"filename":     name,
		"download_url": dlURL,
	})
}

func (s *Server) handleDownloadExport(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	exportMu.Lock()
	item, ok := exportCache[id]
	if ok {
		delete(exportCache, id)
	}
	exportMu.Unlock()

	if !ok || time.Now().After(item.expiresAt) {
		if ok && item.filePath != "" {
			_ = os.Remove(item.filePath)
		}
		writeError(w, http.StatusNotFound, "导出文件已过期或不存在，请重新点击导出")
		return
	}

	ct := item.contentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	encoded := url.PathEscape(item.filename)
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"%s\"; filename*=UTF-8''%s", item.filename, encoded))
	w.Header().Set("Cache-Control", "no-store")

	if item.filePath != "" {
		defer os.Remove(item.filePath)
		f, err := os.Open(item.filePath)
		if err != nil {
			writeError(w, http.StatusNotFound, "导出临时文件已失效，请重新点击导出")
			return
		}
		defer f.Close()
		size := item.size
		if st, err := f.Stat(); err == nil {
			size = st.Size()
		}
		w.Header().Set("Content-Length", fmt.Sprintf("%d", size))
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, f)
		return
	}

	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(item.data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(item.data)
}

func (s *Server) handleSQLExportCSV(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	conn, sec, err := s.store.GetConnectionWithSecret(connID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	env, _ := s.store.GetEnvironment(conn.EnvID)

	var body struct {
		Database string `json:"database"`
		SQL      string `json:"sql"`
		Filename string `json:"filename"`
		MaxRows  int    `json:"max_rows"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid export payload")
		return
	}

	stmts := sqldriver.SplitSQLStatements(strings.TrimSpace(body.SQL))
	if len(stmts) == 0 {
		writeError(w, http.StatusBadRequest, "SQL 语句为空，无法导出")
		return
	}
	if len(stmts) > 1 {
		writeError(w, http.StatusBadRequest, "全量导出仅支持单条只读查询语句，请选中单条 SELECT 语句后重试")
		return
	}

	// Strictly enforce read-only guard regardless of environment lock state.
	decision := guard.CheckSQL(env.Level, true, stmts[0])
	if decision.Action != guard.ActionAllow || !decision.ReadOnly {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "sql",
			Action:       "export",
			Summary:      truncate(stmts[0], 160),
			Status:       "blocked",
		})
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error": "全量导出仅允许执行只读查询语句（SELECT / WITH / SHOW / EXPLAIN），已拦截变更语句",
			"guard": decision,
		})
		return
	}

	maxRows := body.MaxRows
	if maxRows <= 0 {
		maxRows = sqldriver.DefaultExportMaxRows
	} else if maxRows > sqldriver.MaxExportMaxRows {
		maxRows = sqldriver.MaxExportMaxRows
	}

	type exportAttempt struct {
		res     sqldriver.ExportCSVResult
		tmpPath string
		size    int64
	}

	attempt, written, err := callWithJumpServerRenew(s, w, r.Context(), conn, sec, func(c storage.Connection, sc storage.ConnectionSecret) (exportAttempt, error) {
		tmpFile, createErr := os.CreateTemp("", "devdock-sql-export-*.csv")
		if createErr != nil {
			return exportAttempt{}, createErr
		}
		tmpPath := tmpFile.Name()
		expRes, expErr := s.sqlMgr.ExportQueryToCSV(r.Context(), c, sc, body.Database, stmts[0], maxRows, 5*time.Minute, tmpFile)
		closeErr := tmpFile.Close()
		if expErr != nil {
			_ = os.Remove(tmpPath)
			return exportAttempt{}, expErr
		}
		if closeErr != nil {
			_ = os.Remove(tmpPath)
			return exportAttempt{}, closeErr
		}
		st, statErr := os.Stat(tmpPath)
		if statErr != nil {
			_ = os.Remove(tmpPath)
			return exportAttempt{}, statErr
		}
		return exportAttempt{res: expRes, tmpPath: tmpPath, size: st.Size()}, nil
	})
	if written {
		if attempt.tmpPath != "" {
			_ = os.Remove(attempt.tmpPath)
		}
		return
	}
	if err != nil {
		if attempt.tmpPath != "" {
			_ = os.Remove(attempt.tmpPath)
		}
		if errors.Is(err, context.Canceled) || errors.Is(r.Context().Err(), context.Canceled) {
			s.store.AppendAudit(storage.AuditLog{
				EnvID:        conn.EnvID,
				ConnectionID: conn.ID,
				Module:       "sql",
				Action:       "export",
				Summary:      truncate("[已取消] "+stmts[0], 160),
				Status:       "error",
			})
			writeError(w, 499, "已取消全量导出")
			return
		}
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        conn.EnvID,
			ConnectionID: conn.ID,
			Module:       "sql",
			Action:       "export",
			Summary:      truncate(stmts[0], 160),
			Status:       "error",
		})
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	filename := sanitizeFilename(body.Filename, "query_export.csv")
	if !strings.HasSuffix(strings.ToLower(filename), ".csv") {
		filename += ".csv"
	}
	name, dlURL := storeExportFile(filename, "text/csv; charset=utf-8", attempt.tmpPath, attempt.size)

	s.store.AppendAudit(storage.AuditLog{
		EnvID:        conn.EnvID,
		ConnectionID: conn.ID,
		Module:       "sql",
		Action:       "export",
		Summary:      truncate(fmt.Sprintf("全量导出 %d 行: %s", attempt.res.RowCount, stmts[0]), 160),
		Status:       "ok",
		DurationMs:   attempt.res.DurationMs,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"filename":     name,
		"download_url": dlURL,
		"row_count":    attempt.res.RowCount,
		"truncated":    attempt.res.Truncated,
		"max_rows":     attempt.res.MaxRows,
		"size_bytes":   attempt.size,
		"duration_ms":  attempt.res.DurationMs,
	})
}
