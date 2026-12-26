package api

import (
	"encoding/json"
	"net/http"

	"devdock/internal/storage"
)

func (s *Server) handleGetStorageStats(w http.ResponseWriter, r *http.Request) {
	stats, err := s.store.GetStorageStats()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (s *Server) handleCleanupStorage(w http.ResponseWriter, r *http.Request) {
	var body storage.CleanupStorageInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid cleanup payload")
		return
	}
	switch body.AuditLogsMode {
	case "", "none", "keep_7d", "keep_30d", "all":
	default:
		writeError(w, http.StatusBadRequest, "invalid audit_logs_mode")
		return
	}
	res, err := s.store.CleanupStorage(body)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}
