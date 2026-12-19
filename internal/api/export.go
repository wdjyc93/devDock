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

type textExportRequest struct {
	Filename string `json:"filename"`
	Content  string `json:"content"`
}

type cachedExport struct {
	filename    string
	contentType string
	data        []byte
	expiresAt   time.Time
}

var (
	exportMu    sync.Mutex
	exportCache = map[string]cachedExport{}
)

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
	for k, v := range exportCache {
		if now.After(v.expiresAt) {
			delete(exportCache, k)
		}
	}
	exportCache[id] = cachedExport{
		filename:    filename,
		contentType: contentType,
		data:        data,
		expiresAt:   now.Add(2 * time.Minute),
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
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(item.data)))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(item.data)
}
