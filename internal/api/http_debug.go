package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"devdock/internal/guard"
	"devdock/internal/httpdebug"
	"devdock/internal/storage"
)

func (s *Server) handleHTTPExecute(w http.ResponseWriter, r *http.Request) {
	var req httpdebug.ExecuteRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request payload")
		return
	}

	var env storage.Environment
	var vars map[string]string
	if strings.TrimSpace(req.EnvID) != "" {
		if found, err := s.store.GetEnvironment(req.EnvID); err == nil {
			env = found
			vars = found.Variables
		}
	}

	decision := guard.CheckHTTP(env.Level, env.ReadOnlyDefault, req.Method)
	if decision.Action == guard.ActionBlock {
		s.store.AppendAudit(storage.AuditLog{
			EnvID:   req.EnvID,
			Module:  "http",
			Action:  strings.ToUpper(strings.TrimSpace(req.Method)),
			Summary: truncate(req.Method+" "+req.URL, 160),
			Status:  "blocked",
		})
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}
	if decision.Action == guard.ActionRequireConfirm && !req.Confirmed {
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return
	}

	res, execErr := httpdebug.Execute(r.Context(), req, vars)

	// Store compact snapshot in history (without duplicating huge body if > 64KB)
	snapReq := req
	if len(snapReq.Body) > 64*1024 {
		snapReq.Body = snapReq.Body[:64*1024]
	}
	snapBytes, _ := json.Marshal(snapReq)

	errText := ""
	auditStatus := "ok"
	if execErr != nil {
		errText = execErr.Error()
		auditStatus = "error"
	}

	_ = s.store.AppendHTTPHistory(storage.HTTPHistoryRecord{
		EnvID:         req.EnvID,
		Method:        strings.ToUpper(strings.TrimSpace(req.Method)),
		URL:           req.URL,
		ResolvedURL:   res.ResolvedURL,
		StatusCode:    res.StatusCode,
		DurationMs:    res.DurationMs,
		ResponseBytes: res.SizeBytes,
		RequestJSON:   string(snapBytes),
		Error:         errText,
	})

	summaryURL := res.ResolvedURL
	if summaryURL == "" {
		summaryURL = req.URL
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:      req.EnvID,
		Module:     "http",
		Action:     strings.ToUpper(strings.TrimSpace(req.Method)),
		Summary:    truncate(strings.ToUpper(req.Method)+" "+summaryURL, 160),
		Status:     auditStatus,
		DurationMs: res.DurationMs,
	})

	if execErr != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error":  execErr.Error(),
			"result": res,
		})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleListHTTPRequests(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListHTTPRequests()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateHTTPRequest(w http.ResponseWriter, r *http.Request) {
	var body storage.HTTPRequestRecord
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Name) == "" {
		writeError(w, http.StatusBadRequest, "name is required")
		return
	}
	rec, err := s.store.CreateHTTPRequest(body)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, rec)
}

func (s *Server) handleUpdateHTTPRequest(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body storage.HTTPRequestRecord
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Name) == "" {
		writeError(w, http.StatusBadRequest, "name is required")
		return
	}
	rec, err := s.store.UpdateHTTPRequest(id, body)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleDeleteHTTPRequest(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteHTTPRequest(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListHTTPHistory(w http.ResponseWriter, r *http.Request) {
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	list, err := s.store.ListHTTPHistory(limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleClearHTTPHistory(w http.ResponseWriter, r *http.Request) {
	if err := s.store.ClearHTTPHistory(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
