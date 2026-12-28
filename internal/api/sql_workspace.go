package api

import (
	"encoding/json"
	"net/http"

	"devdock/internal/storage"
)

func (s *Server) handleGetSQLWorkspace(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	if _, _, err := s.store.GetConnectionWithSecret(connID); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	state, err := s.store.GetSQLWorkspaceState(connID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handleSaveSQLWorkspace(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	if _, _, err := s.store.GetConnectionWithSecret(connID); err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	var patch storage.SQLWorkspaceStatePatch
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*1024*1024)).Decode(&patch); err != nil {
		writeError(w, http.StatusBadRequest, "invalid sql workspace payload")
		return
	}
	state, err := s.store.SaveSQLWorkspaceState(connID, patch)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, state)
}
