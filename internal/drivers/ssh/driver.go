package sshdriver

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"devdock/internal/storage"
	"devdock/internal/tunnel"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type TestResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int64  `json:"latency_ms"`
	Version   string `json:"version,omitempty"`
	Message   string `json:"message,omitempty"`
}

type SFTPEntry struct {
	Name      string    `json:"name"`
	Path      string    `json:"path"`
	IsDir     bool      `json:"is_dir"`
	IsSymlink bool      `json:"is_symlink"`
	Size      int64     `json:"size"`
	Mode      string    `json:"mode"`
	ModTime   time.Time `json:"mod_time"`
}

type SFTPListResult struct {
	Path    string      `json:"path"`
	Entries []SFTPEntry `json:"entries"`
}

type Manager struct {
	tunnels *tunnel.Pool
	mu      sync.Mutex
	clients map[string]*ssh.Client
}

func NewManager(tunnels *tunnel.Pool) *Manager {
	return &Manager{
		tunnels: tunnels,
		clients: make(map[string]*ssh.Client),
	}
}

func (m *Manager) Test(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) TestResult {
	start := time.Now()
	port := conn.Config.Port
	if port <= 0 {
		port = 22
	}
	user := conn.Config.Username
	if user == "" {
		user = "root"
	}
	client, err := m.tunnels.DialSSH(ctx, conn.TunnelID, conn.Config.Host, port, user, sec.Password, sec.PrivateKey, sec.Passphrase)
	if err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}
	ver := string(client.ServerVersion())
	_ = client.Close()
	return TestResult{
		OK:        true,
		LatencyMs: time.Since(start).Milliseconds(),
		Version:   ver,
	}
}

// GetClientForTarget resolves either a Connection ID (type=ssh) or a Tunnel ID into a live *ssh.Client.
func (m *Manager) GetClientForTarget(ctx context.Context, store *storage.Store, targetID string) (*ssh.Client, string, error) {
	if strings.HasPrefix(targetID, "tun_") {
		client, err := m.tunnels.GetClient(ctx, targetID)
		if err != nil {
			return nil, "", err
		}
		return client, "", nil
	}

	conn, sec, err := store.GetConnectionWithSecret(targetID)
	if err != nil {
		return nil, "", fmt.Errorf("load ssh connection: %w", err)
	}
	if conn.Type != "ssh" {
		return nil, "", fmt.Errorf("connection %s is type %s, expected ssh", targetID, conn.Type)
	}

	m.mu.Lock()
	if existing, ok := m.clients[targetID]; ok {
		_, _, kerr := existing.SendRequest("keepalive@devdock.local", true, nil)
		if kerr == nil {
			m.mu.Unlock()
			return existing, conn.Config.DefaultPath, nil
		}
		_ = existing.Close()
		delete(m.clients, targetID)
	}
	m.mu.Unlock()

	port := conn.Config.Port
	if port <= 0 {
		port = 22
	}
	user := conn.Config.Username
	if user == "" {
		user = "root"
	}
	client, err := m.tunnels.DialSSH(ctx, conn.TunnelID, conn.Config.Host, port, user, sec.Password, sec.PrivateKey, sec.Passphrase)
	if err != nil {
		return nil, "", err
	}

	m.mu.Lock()
	if old, exists := m.clients[targetID]; exists {
		_ = old.Close()
	}
	m.clients[targetID] = client
	m.mu.Unlock()
	return client, conn.Config.DefaultPath, nil
}

func (m *Manager) openSFTP(ctx context.Context, store *storage.Store, targetID string) (*sftp.Client, string, error) {
	client, defaultPath, err := m.GetClientForTarget(ctx, store, targetID)
	if err != nil {
		return nil, "", err
	}
	sc, err := sftp.NewClient(client)
	if err != nil {
		m.Evict(targetID)
		// Retry once on fresh connection
		client, defaultPath, err = m.GetClientForTarget(ctx, store, targetID)
		if err != nil {
			return nil, "", err
		}
		sc, err = sftp.NewClient(client)
		if err != nil {
			return nil, "", err
		}
	}
	return sc, defaultPath, nil
}

func (m *Manager) ListDir(ctx context.Context, store *storage.Store, targetID, dirPath string) (SFTPListResult, error) {
	sc, defaultPath, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return SFTPListResult{}, err
	}
	defer sc.Close()

	target := strings.TrimSpace(dirPath)
	if target == "" {
		target = strings.TrimSpace(defaultPath)
	}
	if target == "" || target == "~" {
		wd, err := sc.Getwd()
		if err != nil || wd == "" {
			target = "/"
		} else {
			target = wd
		}
	} else if strings.HasPrefix(target, "~/") {
		wd, err := sc.Getwd()
		if err == nil && wd != "" {
			target = path.Join(wd, strings.TrimPrefix(target, "~/"))
		}
	}
	target = path.Clean(target)

	infos, err := sc.ReadDir(target)
	if err != nil {
		return SFTPListResult{}, fmt.Errorf("读取目录 %s 失败: %w", target, err)
	}

	entries := make([]SFTPEntry, 0, len(infos))
	for _, info := range infos {
		isSymlink := info.Mode()&os.ModeSymlink != 0
		isDir := info.IsDir()
		fullPath := path.Join(target, info.Name())
		if isSymlink && !isDir {
			if st, serr := sc.Stat(fullPath); serr == nil && st.IsDir() {
				isDir = true
			}
		}
		entries = append(entries, SFTPEntry{
			Name:      info.Name(),
			Path:      fullPath,
			IsDir:     isDir,
			IsSymlink: isSymlink,
			Size:      info.Size(),
			Mode:      info.Mode().String(),
			ModTime:   info.ModTime().UTC(),
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	return SFTPListResult{Path: target, Entries: entries}, nil
}

func (m *Manager) ReadTextFile(ctx context.Context, store *storage.Store, targetID, filePath string, maxBytes int64) (string, int64, error) {
	if maxBytes <= 0 {
		maxBytes = 2 * 1024 * 1024
	}
	sc, _, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return "", 0, err
	}
	defer sc.Close()

	st, err := sc.Stat(filePath)
	if err != nil {
		return "", 0, err
	}
	if st.IsDir() {
		return "", 0, errors.New("目标是一个目录，无法作为文本打开")
	}
	if st.Size() > maxBytes {
		return "", st.Size(), fmt.Errorf("文件过大 (%d MB)，在线编辑限制为 %d MB 以内，请使用下载功能", st.Size()/(1024*1024), maxBytes/(1024*1024))
	}

	f, err := sc.Open(filePath)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return "", 0, err
	}
	if !utf8.Valid(data) {
		return "", st.Size(), errors.New("该文件包含二进制或非 UTF-8 内容，请直接下载查看")
	}
	return string(data), st.Size(), nil
}

func (m *Manager) WriteTextFile(ctx context.Context, store *storage.Store, targetID, filePath, content string) error {
	sc, _, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return err
	}
	defer sc.Close()

	f, err := sc.OpenFile(filePath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return err
	}
	defer f.Close()

	_, err = io.WriteString(f, content)
	return err
}

func (m *Manager) Mkdir(ctx context.Context, store *storage.Store, targetID, dirPath string) error {
	sc, _, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return err
	}
	defer sc.Close()
	return sc.MkdirAll(dirPath)
}

func (m *Manager) Rename(ctx context.Context, store *storage.Store, targetID, oldPath, newPath string) error {
	sc, _, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return err
	}
	defer sc.Close()
	return sc.Rename(oldPath, newPath)
}

func (m *Manager) Delete(ctx context.Context, store *storage.Store, targetID, targetPath string, isDir bool) error {
	cleaned := path.Clean(targetPath)
	if cleaned == "/" || cleaned == "." || cleaned == "" {
		return errors.New("禁止删除根目录")
	}
	sc, _, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return err
	}
	defer sc.Close()

	if !isDir {
		return sc.Remove(cleaned)
	}
	return removeDirRecursive(sc, cleaned)
}

func removeDirRecursive(sc *sftp.Client, dir string) error {
	entries, err := sc.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		child := path.Join(dir, entry.Name())
		if entry.IsDir() {
			if err := removeDirRecursive(sc, child); err != nil {
				return err
			}
		} else {
			if err := sc.Remove(child); err != nil {
				return err
			}
		}
	}
	return sc.RemoveDirectory(dir)
}

func (m *Manager) UploadFile(ctx context.Context, store *storage.Store, targetID, remoteDir, filename string, r io.Reader) (string, int64, error) {
	sc, _, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return "", 0, err
	}
	defer sc.Close()

	safeName := path.Base(strings.ReplaceAll(filename, "\\", "/"))
	if safeName == "" || safeName == "." || safeName == "/" {
		return "", 0, errors.New("无效的文件名")
	}
	destPath := path.Join(path.Clean(remoteDir), safeName)

	f, err := sc.OpenFile(destPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()

	n, err := io.Copy(f, r)
	if err != nil {
		return "", n, err
	}
	return destPath, n, nil
}

func (m *Manager) DownloadFile(ctx context.Context, store *storage.Store, targetID, remotePath string, w io.Writer) (string, int64, error) {
	sc, _, err := m.openSFTP(ctx, store, targetID)
	if err != nil {
		return "", 0, err
	}
	defer sc.Close()

	st, err := sc.Stat(remotePath)
	if err != nil {
		return "", 0, err
	}
	if st.IsDir() {
		return "", 0, errors.New("暂不支持直接下载目录，请进入目录选择文件下载")
	}
	f, err := sc.Open(remotePath)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()

	n, err := io.Copy(w, f)
	return path.Base(remotePath), n, err
}

func (m *Manager) Evict(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if c, ok := m.clients[id]; ok {
		_ = c.Close()
		delete(m.clients, id)
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, c := range m.clients {
		_ = c.Close()
		delete(m.clients, id)
	}
}
