package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const maxLocalEditorFileBytes = 30 * 1024 * 1024

type LocalFSEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	RelPath string `json:"rel_path"`
	IsDir   bool   `json:"is_dir"`
	Size    int64  `json:"size"`
	ModTime string `json:"mod_time"`
}

func expandUserPath(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("path is required")
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			return "", errors.New("cannot resolve user home directory")
		}
		if trimmed == "~" {
			trimmed = home
		} else {
			trimmed = filepath.Join(home, trimmed[2:])
		}
	}
	return filepath.Abs(filepath.Clean(trimmed))
}

func resolveRootDir(rawRoot string) (string, error) {
	abs, err := expandUserPath(rawRoot)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("workspace root must be a directory")
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return resolved, nil
	}
	return abs, nil
}

func isWithinRoot(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel))
}

// resolveExistingInRoot ensures target exists and resolves inside resolvedRoot (including symlink evaluation).
func resolveExistingInRoot(resolvedRoot, rawTarget string) (string, error) {
	if strings.TrimSpace(rawTarget) == "" {
		return resolvedRoot, nil
	}
	candidate := strings.TrimSpace(rawTarget)
	if !filepath.IsAbs(candidate) {
		candidate = filepath.Join(resolvedRoot, candidate)
	}
	candidate = filepath.Clean(candidate)
	resolved, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", err
	}
	if !isWithinRoot(resolvedRoot, resolved) {
		return "", errors.New("access denied: path outside workspace root")
	}
	return resolved, nil
}

func validateEntryName(name string) (string, error) {
	cleaned := strings.TrimSpace(name)
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return "", errors.New("名称不能为空")
	}
	if strings.ContainsAny(cleaned, "/\\\x00") {
		return "", errors.New("名称不能包含路径分隔符或非法字符")
	}
	return cleaned, nil
}

func isIgnoredJunkFile(name string) bool {
	if name == ".DS_Store" || name == "Thumbs.db" || name == "desktop.ini" {
		return true
	}
	// Hide Microsoft Office / WPS temporary lock files (e.g. ~$report.docx)
	if strings.HasPrefix(name, "~$") {
		return true
	}
	return false
}

func isPDFExt(name string) bool {
	return strings.EqualFold(filepath.Ext(name), ".pdf")
}

func isKnownBinaryExt(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".wps", ".et", ".dps",
		".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".dmg", ".pkg", ".iso",
		".exe", ".dll", ".so", ".dylib", ".bin", ".wasm", ".msi", ".apk", ".ipa",
		".mp3", ".mp4", ".mov", ".avi", ".mkv", ".wav", ".flac", ".m4a", ".webm",
		".ttf", ".otf", ".woff", ".woff2", ".eot",
		".db", ".sqlite", ".sqlite3", ".class", ".jar", ".pyc", ".o", ".a", ".syso":
		return true
	default:
		return false
	}
}

func isRasterImageExt(name string) (string, bool) {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".png":
		return "image/png", true
	case ".jpg", ".jpeg":
		return "image/jpeg", true
	case ".gif":
		return "image/gif", true
	case ".webp":
		return "image/webp", true
	case ".bmp":
		return "image/bmp", true
	case ".ico":
		return "image/x-icon", true
	default:
		return "", false
	}
}

func toLocalFSEntry(resolvedRoot, fullPath string, info os.FileInfo) LocalFSEntry {
	rel, err := filepath.Rel(resolvedRoot, fullPath)
	if err != nil {
		rel = info.Name()
	}
	return LocalFSEntry{
		Name:    info.Name(),
		Path:    fullPath,
		RelPath: filepath.ToSlash(rel),
		IsDir:   info.IsDir(),
		Size:    info.Size(),
		ModTime: info.ModTime().UTC().Format(time.RFC3339),
	}
}

func (s *Server) handleFSHome(w http.ResponseWriter, r *http.Request) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		writeError(w, http.StatusInternalServerError, "无法获取用户主目录")
		return
	}
	type quickDir struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	candidates := []quickDir{
		{Name: "主目录 (~)", Path: home},
		{Name: "桌面 (Desktop)", Path: filepath.Join(home, "Desktop")},
		{Name: "文稿 (Documents)", Path: filepath.Join(home, "Documents")},
		{Name: "下载 (Downloads)", Path: filepath.Join(home, "Downloads")},
	}
	out := make([]quickDir, 0, len(candidates))
	for _, c := range candidates {
		if info, statErr := os.Stat(c.Path); statErr == nil && info.IsDir() {
			out = append(out, c)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"home_dir":   home,
		"quick_dirs": out,
	})
}

func (s *Server) handleFSPickFolder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		InitialDir string `json:"initial_dir"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)

	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()

	initial := ""
	if strings.TrimSpace(body.InitialDir) != "" {
		if resolved, err := resolveRootDir(body.InitialDir); err == nil {
			initial = resolved
		}
	}

	picked, canceled, unsupported, err := pickLocalFolder(ctx, initial)
	if unsupported {
		writeJSON(w, http.StatusOK, map[string]any{
			"unsupported": true,
			"canceled":    false,
			"path":        "",
		})
		return
	}
	if canceled {
		writeJSON(w, http.StatusOK, map[string]any{
			"canceled": true,
			"path":     "",
		})
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	resolved, err := resolveRootDir(picked)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"canceled":  false,
		"path":      resolved,
		"root_name": filepath.Base(resolved),
	})
}

func (s *Server) handleFSList(w http.ResponseWriter, r *http.Request) {
	rawRoot := r.URL.Query().Get("root")
	resolvedRoot, err := resolveRootDir(rawRoot)
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	rawPath := r.URL.Query().Get("path")
	targetDir, err := resolveExistingInRoot(resolvedRoot, rawPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	dirEntries, err := os.ReadDir(targetDir)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	entries := make([]LocalFSEntry, 0, len(dirEntries))
	for _, de := range dirEntries {
		name := de.Name()
		if isIgnoredJunkFile(name) {
			continue
		}
		info, infoErr := de.Info()
		if infoErr != nil {
			continue
		}
		fullPath := filepath.Join(targetDir, name)
		entries = append(entries, toLocalFSEntry(resolvedRoot, fullPath, info))
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		li := strings.ToLower(entries[i].Name)
		lj := strings.ToLower(entries[j].Name)
		if li != lj {
			return li < lj
		}
		return entries[i].Name < entries[j].Name
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"root":      resolvedRoot,
		"root_name": filepath.Base(resolvedRoot),
		"path":      targetDir,
		"entries":   entries,
	})
}

func (s *Server) handleFSReadFile(w http.ResponseWriter, r *http.Request) {
	resolvedRoot, err := resolveRootDir(r.URL.Query().Get("root"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	targetPath, err := resolveExistingInRoot(resolvedRoot, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := os.Stat(targetPath)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if info.IsDir() {
		writeError(w, http.StatusBadRequest, "目标是一个文件夹，无法作为文件打开")
		return
	}
	if mimeType, ok := isRasterImageExt(info.Name()); ok {
		writeJSON(w, http.StatusOK, map[string]any{
			"path":      targetPath,
			"name":      info.Name(),
			"size":      info.Size(),
			"mod_time":  info.ModTime().UTC().Format(time.RFC3339),
			"is_image":  true,
			"is_pdf":    false,
			"is_binary": false,
			"mime_type": mimeType,
			"content":   "",
		})
		return
	}
	if isPDFExt(info.Name()) {
		writeJSON(w, http.StatusOK, map[string]any{
			"path":      targetPath,
			"name":      info.Name(),
			"size":      info.Size(),
			"mod_time":  info.ModTime().UTC().Format(time.RFC3339),
			"is_image":  false,
			"is_pdf":    true,
			"is_binary": false,
			"mime_type": "application/pdf",
			"content":   "",
		})
		return
	}
	if isKnownBinaryExt(info.Name()) {
		writeJSON(w, http.StatusOK, map[string]any{
			"path":      targetPath,
			"name":      info.Name(),
			"size":      info.Size(),
			"mod_time":  info.ModTime().UTC().Format(time.RFC3339),
			"is_image":  false,
			"is_pdf":    false,
			"is_binary": true,
			"content":   "",
		})
		return
	}
	if info.Size() > maxLocalEditorFileBytes {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("文件大小 %.1f MB，超过本地文本编辑限制（30 MB）", float64(info.Size())/(1024*1024)))
		return
	}
	data, err := os.ReadFile(targetPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	sampleLen := len(data)
	if sampleLen > 8192 {
		sampleLen = 8192
	}
	if bytes.IndexByte(data[:sampleLen], 0) >= 0 || !utf8.Valid(data) {
		writeJSON(w, http.StatusOK, map[string]any{
			"path":      targetPath,
			"name":      info.Name(),
			"size":      info.Size(),
			"mod_time":  info.ModTime().UTC().Format(time.RFC3339),
			"is_image":  false,
			"is_binary": true,
			"content":   "",
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"path":      targetPath,
		"name":      info.Name(),
		"size":      info.Size(),
		"mod_time":  info.ModTime().UTC().Format(time.RFC3339),
		"is_image":  false,
		"is_binary": false,
		"content":   string(data),
	})
}

func (s *Server) handleFSRawFile(w http.ResponseWriter, r *http.Request) {
	resolvedRoot, err := resolveRootDir(r.URL.Query().Get("root"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	targetPath, err := resolveExistingInRoot(resolvedRoot, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := os.Stat(targetPath)
	if err != nil || info.IsDir() {
		writeError(w, http.StatusNotFound, "文件不存在")
		return
	}
	ct, ok := isRasterImageExt(info.Name())
	if !ok {
		if isPDFExt(info.Name()) {
			ct = "application/pdf"
			w.Header().Set("Content-Disposition", "inline")
		} else {
			ct = mime.TypeByExtension(filepath.Ext(info.Name()))
			if ct == "" {
				ct = "application/octet-stream"
			}
		}
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-store")
	http.ServeFile(w, r, targetPath)
}

func (s *Server) handleFSWriteFile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Root    string `json:"root"`
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	resolvedRoot, err := resolveRootDir(body.Root)
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	targetPath, err := resolveExistingInRoot(resolvedRoot, body.Path)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := os.Stat(targetPath)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if info.IsDir() {
		writeError(w, http.StatusBadRequest, "不能写入文件夹")
		return
	}
	if err := os.WriteFile(targetPath, []byte(body.Content), info.Mode().Perm()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	updatedInfo, _ := os.Stat(targetPath)
	modTime := time.Now().UTC().Format(time.RFC3339)
	size := int64(len(body.Content))
	if updatedInfo != nil {
		modTime = updatedInfo.ModTime().UTC().Format(time.RFC3339)
		size = updatedInfo.Size()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"path":     targetPath,
		"size":     size,
		"mod_time": modTime,
	})
}

func (s *Server) handleFSCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Root       string `json:"root"`
		ParentPath string `json:"parent_path"`
		Name       string `json:"name"`
		IsDir      bool   `json:"is_dir"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	resolvedRoot, err := resolveRootDir(body.Root)
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	parentDir, err := resolveExistingInRoot(resolvedRoot, body.ParentPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	pInfo, err := os.Stat(parentDir)
	if err != nil || !pInfo.IsDir() {
		writeError(w, http.StatusBadRequest, "父目录不存在")
		return
	}
	cleanName, err := validateEntryName(body.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	targetPath := filepath.Join(parentDir, cleanName)
	if _, statErr := os.Lstat(targetPath); statErr == nil {
		writeError(w, http.StatusConflict, fmt.Sprintf("「%s」已存在", cleanName))
		return
	}

	if body.IsDir {
		if err := os.Mkdir(targetPath, 0755); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	} else {
		f, err := os.OpenFile(targetPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		_ = f.Close()
	}

	info, err := os.Stat(targetPath)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entry": toLocalFSEntry(resolvedRoot, targetPath, info),
	})
}

func (s *Server) handleFSRename(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Root    string `json:"root"`
		Path    string `json:"path"`
		NewName string `json:"new_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	resolvedRoot, err := resolveRootDir(body.Root)
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	targetPath, err := resolveExistingInRoot(resolvedRoot, body.Path)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if targetPath == resolvedRoot {
		writeError(w, http.StatusBadRequest, "不能重命名工作区根目录")
		return
	}
	cleanName, err := validateEntryName(body.NewName)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	newPath := filepath.Join(filepath.Dir(targetPath), cleanName)
	if newPath == targetPath {
		info, _ := os.Stat(targetPath)
		writeJSON(w, http.StatusOK, map[string]any{
			"old_path": targetPath,
			"entry":    toLocalFSEntry(resolvedRoot, targetPath, info),
		})
		return
	}
	if _, statErr := os.Lstat(newPath); statErr == nil {
		writeError(w, http.StatusConflict, fmt.Sprintf("目标「%s」已存在", cleanName))
		return
	}
	if err := os.Rename(targetPath, newPath); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	info, err := os.Stat(newPath)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"old_path": targetPath,
		"entry":    toLocalFSEntry(resolvedRoot, newPath, info),
	})
}

func (s *Server) handleFSDelete(w http.ResponseWriter, r *http.Request) {
	resolvedRoot, err := resolveRootDir(r.URL.Query().Get("root"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	targetPath, err := resolveExistingInRoot(resolvedRoot, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if targetPath == resolvedRoot {
		writeError(w, http.StatusBadRequest, "不能删除工作区根目录")
		return
	}
	if err := os.RemoveAll(targetPath); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFSReveal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Root string `json:"root"`
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	resolvedRoot, err := resolveRootDir(body.Root)
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	targetPath, err := resolveExistingInRoot(resolvedRoot, body.Path)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	if err := revealLocalPath(ctx, targetPath); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFSOpen(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Root string `json:"root"`
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	resolvedRoot, err := resolveRootDir(body.Root)
	if err != nil {
		writeError(w, http.StatusBadRequest, "无效的工作区目录: "+err.Error())
		return
	}
	targetPath, err := resolveExistingInRoot(resolvedRoot, body.Path)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	if err := openLocalPath(ctx, targetPath); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
