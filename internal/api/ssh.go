package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"devdock/internal/guard"
	"devdock/internal/storage"

	"github.com/gorilla/websocket"
	"golang.org/x/crypto/ssh"
)

var wsUpgrader = websocket.Upgrader{
	ReadBufferSize:  8192,
	WriteBufferSize: 8192,
	CheckOrigin: func(r *http.Request) bool {
		origin := r.Header.Get("Origin")
		return origin == "" || isLocalOrigin(origin)
	},
}

type terminalClientMsg struct {
	Type string `json:"type"` // input | resize
	Data string `json:"data,omitempty"`
	Cols int    `json:"cols,omitempty"`
	Rows int    `json:"rows,omitempty"`
}

func (s *Server) resolveSSHTargetContext(targetID string) (envID string, connID string, readOnly bool, isProd bool, err error) {
	if strings.HasPrefix(targetID, "tun_") {
		if _, _, err := s.store.GetTunnelWithSecret(targetID); err != nil {
			return "", "", false, false, err
		}
		return "", targetID, false, false, nil
	}
	conn, _, err := s.store.GetConnectionWithSecret(targetID)
	if err != nil {
		return "", "", false, false, err
	}
	if conn.Type != "ssh" {
		return "", "", false, false, fmt.Errorf("连接 %s 不是 SSH 类型", conn.Name)
	}
	env, err := s.store.GetEnvironment(conn.EnvID)
	if err != nil {
		return conn.EnvID, conn.ID, conn.Config.ReadOnly, false, nil
	}
	return conn.EnvID, conn.ID, env.ReadOnlyDefault || conn.Config.ReadOnly, env.Level == "prod", nil
}

func (s *Server) enforceSFTPWriteGuard(w http.ResponseWriter, targetID string, requireProdConfirm bool, confirmed bool) (envID string, connID string, ok bool) {
	envID, connID, readOnly, isProd, err := s.resolveSSHTargetContext(targetID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return "", "", false
	}
	if readOnly {
		decision := guard.Decision{
			Action:   guard.ActionBlock,
			Risk:     "write",
			Reason:   "当前环境/连接处于只读保护模式，已拦截 SFTP 写入或删除操作",
			ReadOnly: true,
		}
		s.store.AppendAudit(storage.AuditLog{
			EnvID:        envID,
			ConnectionID: connID,
			Module:       "sftp",
			Action:       "WRITE_BLOCKED",
			Summary:      decision.Reason,
			Status:       "blocked",
		})
		writeJSON(w, http.StatusForbidden, map[string]any{"error": decision.Reason, "guard": decision})
		return "", "", false
	}
	if requireProdConfirm && isProd && !confirmed {
		decision := guard.Decision{
			Action: guard.ActionRequireConfirm,
			Risk:   "dangerous",
			Reason: "生产环境执行 SFTP 删除操作前需要二次确认",
		}
		writeJSON(w, http.StatusConflict, map[string]any{"error": decision.Reason, "guard": decision})
		return "", "", false
	}
	return envID, connID, true
}

func (s *Server) handleSSHTerminal(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	envID, connID, _, _, err := s.resolveSSHTargetContext(targetID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}

	cols, _ := strconv.Atoi(r.URL.Query().Get("cols"))
	rows, _ := strconv.Atoi(r.URL.Query().Get("rows"))
	if cols <= 0 || cols > 500 {
		cols = 120
	}
	if rows <= 0 || rows > 200 {
		rows = 34
	}

	ws, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()

	var wsWriteMu sync.Mutex
	writeWS := func(msgType int, data []byte) error {
		wsWriteMu.Lock()
		defer wsWriteMu.Unlock()
		_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
		return ws.WriteMessage(msgType, data)
	}

	dialCtx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	client, _, err := s.sshMgr.GetClientForTarget(dialCtx, s.store, targetID)
	cancel()
	if err != nil {
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[31m[DevDock SSH 连接失败] "+err.Error()+"\x1b[0m\r\n"))
		return
	}

	session, err := client.NewSession()
	if err != nil {
		s.sshMgr.Evict(targetID)
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[31m[打开 SSH 会话失败] "+err.Error()+"\x1b[0m\r\n"))
		return
	}
	defer session.Close()

	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := session.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[31m[分配 PTY 失败] "+err.Error()+"\x1b[0m\r\n"))
		return
	}

	stdin, err := session.StdinPipe()
	if err != nil {
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[31m[绑定 Stdin 失败] "+err.Error()+"\x1b[0m\r\n"))
		return
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[31m[绑定 Stdout 失败] "+err.Error()+"\x1b[0m\r\n"))
		return
	}
	stderr, err := session.StderrPipe()
	if err != nil {
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[31m[绑定 Stderr 失败] "+err.Error()+"\x1b[0m\r\n"))
		return
	}

	if err := session.Shell(); err != nil {
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[31m[启动 Shell 失败] "+err.Error()+"\x1b[0m\r\n"))
		return
	}

	s.store.AppendAudit(storage.AuditLog{
		EnvID:        envID,
		ConnectionID: connID,
		Module:       "ssh",
		Action:       "TERMINAL_OPEN",
		Summary:      fmt.Sprintf("打开交互式 SSH 终端 (%dx%d)", cols, rows),
		Status:       "ok",
	})

	done := make(chan struct{})
	var closeOnce sync.Once
	signalDone := func() {
		closeOnce.Do(func() { close(done) })
	}

	pumpPipe := func(rdr io.Reader) {
		buf := make([]byte, 8192)
		for {
			n, rerr := rdr.Read(buf)
			if n > 0 {
				if werr := writeWS(websocket.BinaryMessage, buf[:n]); werr != nil {
					signalDone()
					return
				}
			}
			if rerr != nil {
				return
			}
		}
	}

	go func() {
		pumpPipe(stdout)
		signalDone()
	}()
	go pumpPipe(stderr)

	go func() {
		_ = session.Wait()
		_ = writeWS(websocket.TextMessage, []byte("\r\n\x1b[90m[SSH 会话已结束]\x1b[0m\r\n"))
		signalDone()
	}()

	// Read input / resize frames from client
	go func() {
		defer signalDone()
		for {
			msgType, payload, rerr := ws.ReadMessage()
			if rerr != nil {
				return
			}
			if msgType == websocket.BinaryMessage {
				if _, werr := stdin.Write(payload); werr != nil {
					return
				}
				continue
			}
			var msg terminalClientMsg
			if jerr := json.Unmarshal(payload, &msg); jerr == nil && msg.Type != "" {
				switch msg.Type {
				case "input":
					if msg.Data != "" {
						if _, werr := io.WriteString(stdin, msg.Data); werr != nil {
							return
						}
					}
				case "resize":
					if msg.Cols > 0 && msg.Rows > 0 {
						_ = session.WindowChange(msg.Rows, msg.Cols)
					}
				}
			} else {
				if _, werr := stdin.Write(payload); werr != nil {
					return
				}
			}
		}
	}()

	<-done
	_ = stdin.Close()
}

// --- SFTP Handlers ---

func (s *Server) handleSFTPList(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	dirPath := r.URL.Query().Get("path")
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	res, err := s.sshMgr.ListDir(ctx, s.store, targetID, dirPath)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSFTPReadFile(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	filePath := r.URL.Query().Get("path")
	if strings.TrimSpace(filePath) == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	content, size, err := s.sshMgr.ReadTextFile(ctx, s.store, targetID, filePath, 2*1024*1024)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":    filePath,
		"size":    size,
		"content": content,
	})
}

func (s *Server) handleSFTPWriteFile(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	var body struct {
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Path) == "" {
		writeError(w, http.StatusBadRequest, "path and content are required")
		return
	}
	envID, connID, ok := s.enforceSFTPWriteGuard(w, targetID, false, true)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	start := time.Now()
	if err := s.sshMgr.WriteTextFile(ctx, s.store, targetID, body.Path, body.Content); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        envID,
		ConnectionID: connID,
		Module:       "sftp",
		Action:       "EDIT_FILE",
		Summary:      truncate("保存文件 "+body.Path, 160),
		Status:       "ok",
		DurationMs:   time.Since(start).Milliseconds(),
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSFTPMkdir(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Path) == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	envID, connID, ok := s.enforceSFTPWriteGuard(w, targetID, false, true)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := s.sshMgr.Mkdir(ctx, s.store, targetID, body.Path); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        envID,
		ConnectionID: connID,
		Module:       "sftp",
		Action:       "MKDIR",
		Summary:      truncate("新建目录 "+body.Path, 160),
		Status:       "ok",
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSFTPRename(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	var body struct {
		OldPath string `json:"old_path"`
		NewPath string `json:"new_path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.OldPath) == "" || strings.TrimSpace(body.NewPath) == "" {
		writeError(w, http.StatusBadRequest, "old_path and new_path are required")
		return
	}
	envID, connID, ok := s.enforceSFTPWriteGuard(w, targetID, false, true)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := s.sshMgr.Rename(ctx, s.store, targetID, body.OldPath, body.NewPath); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        envID,
		ConnectionID: connID,
		Module:       "sftp",
		Action:       "RENAME",
		Summary:      truncate(fmt.Sprintf("%s -> %s", body.OldPath, body.NewPath), 160),
		Status:       "ok",
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSFTPDelete(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	targetPath := r.URL.Query().Get("path")
	isDir := r.URL.Query().Get("is_dir") == "true"
	confirmed := r.URL.Query().Get("confirmed") == "true"
	if strings.TrimSpace(targetPath) == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	envID, connID, ok := s.enforceSFTPWriteGuard(w, targetID, true, confirmed)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if err := s.sshMgr.Delete(ctx, s.store, targetID, targetPath, isDir); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        envID,
		ConnectionID: connID,
		Module:       "sftp",
		Action:       "DELETE",
		Summary:      truncate("删除 "+targetPath, 160),
		Status:       "ok",
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSFTPUpload(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	envID, connID, ok := s.enforceSFTPWriteGuard(w, targetID, false, true)
	if !ok {
		return
	}
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		writeError(w, http.StatusBadRequest, "解析上传文件失败："+err.Error())
		return
	}
	remoteDir := r.FormValue("dir")
	if strings.TrimSpace(remoteDir) == "" {
		remoteDir = "/"
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "请选择要上传的文件")
		return
	}
	defer file.Close()

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	start := time.Now()
	destPath, written, err := s.sshMgr.UploadFile(ctx, s.store, targetID, remoteDir, header.Filename, file)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.store.AppendAudit(storage.AuditLog{
		EnvID:        envID,
		ConnectionID: connID,
		Module:       "sftp",
		Action:       "UPLOAD",
		Summary:      truncate(fmt.Sprintf("上传 %s (%d bytes)", destPath, written), 160),
		Status:       "ok",
		DurationMs:   time.Since(start).Milliseconds(),
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"path": destPath,
		"size": written,
	})
}

func (s *Server) handleSFTPDownload(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	remotePath := r.URL.Query().Get("path")
	if strings.TrimSpace(remotePath) == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()

	// Stream into response only after verifying access via SFTP Stat inside DownloadFile
	var pr, pw = io.Pipe()
	type dlRes struct {
		name string
		err  error
	}
	resCh := make(chan dlRes, 1)
	go func() {
		name, _, err := s.sshMgr.DownloadFile(ctx, s.store, targetID, remotePath, pw)
		_ = pw.CloseWithError(err)
		resCh <- dlRes{name: name, err: err}
	}()

	// Peek first chunk so errors return clean JSON instead of broken download
	buf := make([]byte, 4096)
	n, rerr := pr.Read(buf)
	if rerr != nil && rerr != io.EOF {
		res := <-resCh
		if res.err != nil {
			writeError(w, http.StatusBadGateway, res.err.Error())
		} else {
			writeError(w, http.StatusBadGateway, rerr.Error())
		}
		return
	}

	filename := remotePath
	if idx := strings.LastIndex(remotePath, "/"); idx >= 0 && idx+1 < len(remotePath) {
		filename = remotePath[idx+1:]
	}
	encoded := url.PathEscape(filename)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"%s\"; filename*=UTF-8''%s", filename, encoded))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if n > 0 {
		_, _ = w.Write(buf[:n])
	}
	if rerr != io.EOF {
		_, _ = io.Copy(w, pr)
	}
	<-resCh
}
