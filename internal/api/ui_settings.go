package api

import (
	"encoding/json"
	"net/http"
)

const uiSettingsProvider = "ui_settings"

func (s *Server) handleGetUISettings(w http.ResponseWriter, r *http.Request) {
	var settings map[string]any
	exists, _, err := s.store.GetIntegration(uiSettingsProvider, &settings, nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !exists || settings == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"exists":   false,
			"settings": map[string]any{},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"exists":   true,
		"settings": settings,
	})
}

func (s *Server) handleSaveUISettings(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid settings payload")
		return
	}
	if body == nil {
		body = map[string]any{}
	}
	if err := s.store.SaveIntegration(uiSettingsProvider, body, nil); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
