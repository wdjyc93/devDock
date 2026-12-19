package api

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"devdock/internal/config"
)

type csvExportRequest struct {
	Filename string           `json:"filename"`
	Columns  []string         `json:"columns"`
	Rows     []map[string]any `json:"rows"`
}

type cachedExport struct {
	filename  string
	data      []byte
	expiresAt time.Time
}

var (
	exportMu    sync.Mutex
	exportCache = map[string]cachedExport{}
)

func sanitizeCSVFilename(raw string) string {
	name := strings.TrimSpace(raw)
	if name == "" {
		name = "query_result"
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
	if !strings.HasSuffix(strings.ToLower(name), ".csv") {
		name += ".csv"
	}
	return name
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

	id := config.GenerateToken()[:16]
	filename := sanitizeCSVFilename(req.Filename)
	now := time.Now()

	exportMu.Lock()
	for k, v := range exportCache {
		if now.After(v.expiresAt) {
			delete(exportCache, k)
		}
	}
	exportCache[id] = cachedExport{
		filename:  filename,
		data:      buf.Bytes(),
		expiresAt: now.Add(2 * time.Minute),
	}
	exportMu.Unlock()

	writeJSON(w, http.StatusOK, map[string]string{
		"filename":     filename,
		"download_url": "/api/v1/export/download/" + id,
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
		writeError(w, http.StatusNotFound, "导出文件已过期或不存在，请重新点击导出")
		return
	}

	encoded := url.PathEscape(item.filename)
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"%s\"; filename*=UTF-8''%s", item.filename, encoded))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(item.data)))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(item.data)
}
