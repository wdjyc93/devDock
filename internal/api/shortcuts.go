package api

import (
	"encoding/json"
	"net/http"
)

type ShortcutEntry struct {
	Exists         bool   `json:"exists"`
	Path           string `json:"path,omitempty"`
	TargetPath     string `json:"target_path,omitempty"`
	MatchesCurrent bool   `json:"matches_current"`
}

type ShortcutsStatus struct {
	Supported      bool          `json:"supported"`
	ExecutablePath string        `json:"executable_path,omitempty"`
	Desktop        ShortcutEntry `json:"desktop"`
	StartMenu      ShortcutEntry `json:"start_menu"`
}

func (s *Server) handleGetShortcuts(w http.ResponseWriter, r *http.Request) {
	st, err := getWindowsShortcutsStatus(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "查询快捷方式状态失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleCreateShortcuts(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Desktop   bool `json:"desktop"`
		StartMenu bool `json:"start_menu"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request payload")
		return
	}
	if !body.Desktop && !body.StartMenu {
		writeError(w, http.StatusBadRequest, "请至少选择一种快捷方式")
		return
	}
	st, err := createWindowsShortcuts(r.Context(), body.Desktop, body.StartMenu)
	if err != nil {
		writeError(w, http.StatusBadRequest, "创建快捷方式失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleDeleteShortcuts(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Desktop   bool `json:"desktop"`
		StartMenu bool `json:"start_menu"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request payload")
		return
	}
	if !body.Desktop && !body.StartMenu {
		writeError(w, http.StatusBadRequest, "请至少选择一种快捷方式")
		return
	}
	st, err := removeWindowsShortcuts(r.Context(), body.Desktop, body.StartMenu)
	if err != nil {
		writeError(w, http.StatusBadRequest, "移除快捷方式失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, st)
}
