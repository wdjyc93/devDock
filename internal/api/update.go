package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"devdock/internal/config"
)

type UpdateCheckResult struct {
	CurrentVersion string `json:"current_version"`
	LatestVersion  string `json:"latest_version"`
	HasUpdate      bool   `json:"has_update"`
	CanSelfUpdate  bool   `json:"can_self_update"`
	ForceUpdate    bool   `json:"force_update"`
	ReleaseURL     string `json:"release_url"`
	DownloadURL    string `json:"download_url"`
	AssetName      string `json:"asset_name,omitempty"`
	Notes          string `json:"notes,omitempty"`
	PublishedAt    string `json:"published_at,omitempty"`
}

type UpdateStatus struct {
	State      string `json:"state"` // idle | downloading | ready | installing | restarting | error
	Version    string `json:"version,omitempty"`
	AssetName  string `json:"asset_name,omitempty"`
	Downloaded int64  `json:"downloaded"`
	Total      int64  `json:"total"`
	Percent    int    `json:"percent"`
	Message    string `json:"message,omitempty"`
	Error      string `json:"error,omitempty"`
}

type stagedUpdateAsset struct {
	version     string
	tmpDir      string
	assetPath   string
	autoInstall bool
}

type githubReleaseAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
	Size               int64  `json:"size"`
}

type githubRelease struct {
	TagName     string               `json:"tag_name"`
	HTMLURL     string               `json:"html_url"`
	Body        string               `json:"body"`
	PublishedAt string               `json:"published_at"`
	Assets      []githubReleaseAsset `json:"assets"`
}

var (
	updateMu     sync.Mutex
	updateStatus = UpdateStatus{State: "idle"}
	stagedUpdate *stagedUpdateAsset
)

func getUpdateStatus() UpdateStatus {
	updateMu.Lock()
	defer updateMu.Unlock()
	return updateStatus
}

func setUpdateStatus(fn func(st *UpdateStatus)) {
	updateMu.Lock()
	defer updateMu.Unlock()
	fn(&updateStatus)
}

var releaseAssetHrefRe = regexp.MustCompile(`href="([^"]+/releases/download/[^"]+)"`)

func fetchLatestRelease(ctx context.Context) (*githubRelease, int, error) {
	rel, status, err := fetchLatestReleaseViaWeb(ctx)
	if err == nil {
		return rel, status, nil
	}
	if apiRel, apiStatus, apiErr := fetchLatestReleaseViaAPI(ctx); apiErr == nil {
		return apiRel, apiStatus, nil
	}
	return nil, status, err
}

func fetchLatestReleaseViaWeb(ctx context.Context) (*githubRelease, int, error) {
	latestURL := fmt.Sprintf("https://github.com/%s/releases/latest", config.GitHubRepo)
	noRedirectClient := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodHead, latestURL, nil)
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}
	req.Header.Set("User-Agent", "DevDock/"+config.AppVersion)

	resp, err := noRedirectClient.Do(req)
	if err != nil {
		return nil, http.StatusBadGateway, fmt.Errorf("无法连接 GitHub 检查更新：%w", err)
	}
	_ = resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return nil, http.StatusNotFound, nil
	}
	loc := resp.Header.Get("Location")
	if resp.StatusCode >= 300 && resp.StatusCode < 400 && loc != "" {
		tag := extractTagFromReleaseLocation(loc)
		if tag == "" {
			// No release published yet (redirects to /releases)
			return nil, http.StatusOK, nil
		}
		rel := &githubRelease{
			TagName: tag,
			HTMLURL: fmt.Sprintf("https://github.com/%s/releases/tag/%s", config.GitHubRepo, tag),
		}
		rel.Assets = fetchExpandedReleaseAssets(ctx, tag)
		rel.Body = fetchChangelogSection(ctx, tag)
		return rel, http.StatusOK, nil
	}

	return nil, http.StatusBadGateway, fmt.Errorf("GitHub 返回异常状态 (%d)", resp.StatusCode)
}

func extractTagFromReleaseLocation(loc string) string {
	idx := strings.Index(loc, "/releases/tag/")
	if idx < 0 {
		return ""
	}
	tag := strings.TrimSpace(loc[idx+len("/releases/tag/"):])
	if q := strings.IndexAny(tag, "?#"); q >= 0 {
		tag = tag[:q]
	}
	return strings.Trim(tag, "/")
}

func parseExpandedAssetsHTML(htmlBody string) []githubReleaseAsset {
	matches := releaseAssetHrefRe.FindAllStringSubmatch(htmlBody, -1)
	seen := make(map[string]struct{}, len(matches))
	assets := make([]githubReleaseAsset, 0, len(matches))
	for _, m := range matches {
		href := strings.TrimSpace(m[1])
		if href == "" {
			continue
		}
		fullURL := href
		if strings.HasPrefix(href, "/") {
			fullURL = "https://github.com" + href
		}
		name := path.Base(href)
		if name == "" || name == "." || name == "/" {
			continue
		}
		if _, dup := seen[fullURL]; dup {
			continue
		}
		seen[fullURL] = struct{}{}
		assets = append(assets, githubReleaseAsset{
			Name:               name,
			BrowserDownloadURL: fullURL,
		})
	}
	return assets
}

func fetchExpandedReleaseAssets(ctx context.Context, tag string) []githubReleaseAsset {
	subCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	assetsURL := fmt.Sprintf("https://github.com/%s/releases/expanded_assets/%s", config.GitHubRepo, tag)
	req, err := http.NewRequestWithContext(subCtx, http.MethodGet, assetsURL, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", "DevDock/"+config.AppVersion)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return nil
	}
	return parseExpandedAssetsHTML(string(raw))
}

func fetchChangelogSection(ctx context.Context, tag string) string {
	subCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	rawURL := fmt.Sprintf("https://raw.githubusercontent.com/%s/main/CHANGELOG.md", config.GitHubRepo)
	req, err := http.NewRequestWithContext(subCtx, http.MethodGet, rawURL, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", "DevDock/"+config.AppVersion)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		return ""
	}
	return extractChangelogSection(string(raw), tag)
}

func extractChangelogSection(markdown, tag string) string {
	ver := strings.TrimPrefix(strings.TrimSpace(tag), "v")
	if ver == "" {
		return ""
	}
	lines := strings.Split(strings.ReplaceAll(markdown, "\r\n", "\n"), "\n")
	headerPrefix := "## v" + ver
	inSection := false
	var out []string
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "## ") {
			if inSection {
				break
			}
			if trimmed == headerPrefix || strings.HasPrefix(trimmed, headerPrefix+" ") || strings.HasPrefix(trimmed, headerPrefix+"(") {
				inSection = true
				continue
			}
		} else if inSection {
			if trimmed == "---" {
				break
			}
			out = append(out, line)
		}
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func fetchLatestReleaseViaAPI(ctx context.Context) (*githubRelease, int, error) {
	apiURL := fmt.Sprintf("https://api.github.com/repos/%s/releases/latest", config.GitHubRepo)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "DevDock/"+config.AppVersion)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, http.StatusBadGateway, fmt.Errorf("无法连接 GitHub 检查更新：%w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return nil, http.StatusNotFound, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, http.StatusBadGateway, fmt.Errorf("GitHub API 返回异常状态 (%d)", resp.StatusCode)
	}

	var rel githubRelease
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
		return nil, http.StatusBadGateway, fmt.Errorf("解析版本信息失败：%w", err)
	}
	return &rel, http.StatusOK, nil
}

func selectReleaseAsset(rel *githubRelease) (downloadURL, assetName string, size int64) {
	return selectReleaseAssetForOS(rel, runtime.GOOS)
}

func selectReleaseAssetForOS(rel *githubRelease, goos string) (downloadURL, assetName string, size int64) {
	if rel == nil {
		return "", "", 0
	}
	switch goos {
	case "darwin":
		for _, a := range rel.Assets {
			if strings.HasSuffix(strings.ToLower(a.Name), ".dmg") {
				return a.BrowserDownloadURL, a.Name, a.Size
			}
		}
	case "windows":
		// Prefer NSIS installer so Windows ships a single package that keeps shortcuts
		// and Add/Remove Programs version metadata in sync during silent self-updates.
		var fallback *githubReleaseAsset
		for i := range rel.Assets {
			a := &rel.Assets[i]
			lower := strings.ToLower(a.Name)
			if !strings.HasSuffix(lower, ".exe") {
				continue
			}
			if isWindowsInstallerAsset(a.Name) {
				return a.BrowserDownloadURL, a.Name, a.Size
			}
			if fallback == nil {
				fallback = a
			}
		}
		if fallback != nil {
			return fallback.BrowserDownloadURL, fallback.Name, fallback.Size
		}
	}
	return "", "", 0
}

// detectAppBundlePath returns the enclosing .app bundle path on macOS when running
// inside DevDock.app/Contents/Resources/devdock; returns "" for standalone CLI binaries.
func detectAppBundlePath() string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	dir := filepath.Dir(exe)
	for {
		if strings.HasSuffix(dir, ".app") {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

func isWindowsInstallerAsset(assetName string) bool {
	lower := strings.ToLower(assetName)
	return strings.HasSuffix(lower, ".exe") && (strings.Contains(lower, "setup") || strings.Contains(lower, "installer"))
}

func canSelfUpdate(assetName string) bool {
	if assetName == "" {
		return false
	}
	switch runtime.GOOS {
	case "darwin":
		return detectAppBundlePath() != ""
	case "windows":
		return strings.HasSuffix(strings.ToLower(assetName), ".exe")
	default:
		return false
	}
}

func hasOptionalUpdateMarker(notes string) bool {
	lower := strings.ToLower(notes)
	for _, marker := range []string{
		"<!-- optional-update -->",
		"<!-- no-force-update -->",
		"[optional-update]",
		"[no-force]",
	} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

func shouldForceUpdate(hasUpdate, canSelfUpdate, devMode bool, assetName, notes string) bool {
	if !hasUpdate || !canSelfUpdate || devMode || strings.TrimSpace(assetName) == "" {
		return false
	}
	return !hasOptionalUpdateMarker(notes)
}

func (s *Server) handleCheckUpdate(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	rel, status, err := fetchLatestRelease(ctx)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	if rel == nil {
		writeJSON(w, http.StatusOK, UpdateCheckResult{
			CurrentVersion: config.AppVersion,
			LatestVersion:  config.AppVersion,
			HasUpdate:      false,
			ReleaseURL:     fmt.Sprintf("https://github.com/%s/releases", config.GitHubRepo),
		})
		return
	}

	latest := strings.TrimPrefix(strings.TrimSpace(rel.TagName), "v")
	dlURL, assetName, _ := selectReleaseAsset(rel)
	if dlURL == "" {
		dlURL = rel.HTMLURL
	}
	hasUpdate := isNewerVersion(latest, config.AppVersion)
	selfUpdatable := !s.cfg.DevMode && canSelfUpdate(assetName)
	notes := strings.TrimSpace(rel.Body)
	result := UpdateCheckResult{
		CurrentVersion: config.AppVersion,
		LatestVersion:  latest,
		HasUpdate:      hasUpdate,
		CanSelfUpdate:  selfUpdatable,
		ForceUpdate:    shouldForceUpdate(hasUpdate, selfUpdatable, s.cfg.DevMode, assetName, notes),
		ReleaseURL:     rel.HTMLURL,
		DownloadURL:    dlURL,
		AssetName:      assetName,
		Notes:          notes,
		PublishedAt:    rel.PublishedAt,
	}

	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleUpdateStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, getUpdateStatus())
}

func (s *Server) handleApplyUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		StageOnly bool `json:"stage_only"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body)
	}
	stageOnly := body.StageOnly || r.URL.Query().Get("stage_only") == "1"

	updateMu.Lock()
	cur := updateStatus
	staged := stagedUpdate
	if cur.State == "downloading" {
		if !stageOnly && staged != nil {
			staged.autoInstall = true
		}
		updateMu.Unlock()
		writeJSON(w, http.StatusOK, cur)
		return
	}
	if cur.State == "installing" || cur.State == "restarting" {
		updateMu.Unlock()
		writeJSON(w, http.StatusOK, cur)
		return
	}
	if cur.State == "ready" && staged != nil {
		if _, statErr := os.Stat(staged.assetPath); statErr == nil {
			if stageOnly {
				updateMu.Unlock()
				writeJSON(w, http.StatusOK, cur)
				return
			}
			tmpDir := staged.tmpDir
			assetPath := staged.assetPath
			updateStatus.State = "installing"
			updateStatus.Percent = 100
			updateStatus.Message = "安装包已就绪，正在准备替换并重启..."
			next := updateStatus
			updateMu.Unlock()
			go s.installPreparedUpdate(tmpDir, assetPath)
			writeJSON(w, http.StatusAccepted, next)
			return
		}
		stagedUpdate = nil
		updateStatus = UpdateStatus{State: "idle"}
	}
	updateMu.Unlock()

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	rel, status, err := fetchLatestRelease(ctx)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	if rel == nil {
		writeError(w, http.StatusNotFound, "未找到可用的发布版本")
		return
	}

	latest := strings.TrimPrefix(strings.TrimSpace(rel.TagName), "v")
	if !isNewerVersion(latest, config.AppVersion) {
		writeError(w, http.StatusConflict, "当前已是最新版本 v"+config.AppVersion)
		return
	}

	dlURL, assetName, assetSize := selectReleaseAsset(rel)
	if dlURL == "" || assetName == "" {
		writeError(w, http.StatusBadRequest, "最新 Release 中未找到适用于当前系统的安装包")
		return
	}
	if !canSelfUpdate(assetName) {
		writeError(w, http.StatusBadRequest, "当前为命令行运行模式，不支持应用内自动替换，请手动下载更新")
		return
	}

	switch runtime.GOOS {
	case "darwin":
		appPath := detectAppBundlePath()
		if err := ensureDirWritable(filepath.Dir(appPath)); err != nil {
			writeError(w, http.StatusForbidden, "当前安装目录不可写，请手动下载更新："+err.Error())
			return
		}
	case "windows":
		if targetExe, err := os.Executable(); err == nil {
			if err := ensureDirWritable(filepath.Dir(targetExe)); err != nil {
				writeError(w, http.StatusForbidden, "当前程序目录不可写，请将 DevDock 移至用户目录或手动下载更新："+err.Error())
				return
			}
		}
	}

	setUpdateStatus(func(st *UpdateStatus) {
		*st = UpdateStatus{
			State:     "downloading",
			Version:   latest,
			AssetName: assetName,
			Total:     assetSize,
			Message:   fmt.Sprintf("正在后台下载 v%s 安装包...", latest),
		}
		stagedUpdate = &stagedUpdateAsset{
			version:     latest,
			autoInstall: !stageOnly,
		}
	})

	go s.downloadAndInstallUpdate(latest, dlURL, assetName, assetSize, stageOnly)
	writeJSON(w, http.StatusAccepted, getUpdateStatus())
}

func ensureDirWritable(dir string) error {
	f, err := os.CreateTemp(dir, ".devdock-write-test-*")
	if err != nil {
		return err
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return nil
}

func (s *Server) downloadAndInstallUpdate(version, dlURL, assetName string, expectedSize int64, stageOnly bool) {
	fail := func(msg string, err error) {
		detail := msg
		if err != nil {
			detail = msg + "：" + err.Error()
		}
		setUpdateStatus(func(st *UpdateStatus) {
			st.State = "error"
			st.Error = detail
			st.Message = detail
			stagedUpdate = nil
		})
	}

	tmpDir, err := createUpdateTempDir(s.cfg.DataDir)
	if err != nil {
		fail("创建临时目录失败", err)
		return
	}
	assetPath := filepath.Join(tmpDir, assetName)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dlURL, nil)
	if err != nil {
		fail("创建下载请求失败", err)
		return
	}
	req.Header.Set("User-Agent", "DevDock/"+config.AppVersion)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		fail("下载安装包失败", err)
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		fail(fmt.Sprintf("下载返回异常状态 (%d)", resp.StatusCode), nil)
		return
	}

	total := resp.ContentLength
	if total <= 0 {
		total = expectedSize
	}

	out, err := os.Create(assetPath)
	if err != nil {
		fail("创建临时文件失败", err)
		return
	}

	buf := make([]byte, 64*1024)
	var downloaded int64
	lastUpdate := time.Time{}

	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := out.Write(buf[:n]); werr != nil {
				_ = out.Close()
				fail("写入安装包失败", werr)
				return
			}
			downloaded += int64(n)
			if time.Since(lastUpdate) > 120*time.Millisecond || (total > 0 && downloaded >= total) {
				lastUpdate = time.Now()
				pct := 0
				if total > 0 {
					pct = int(downloaded * 100 / total)
					if pct > 100 {
						pct = 100
					}
				}
				setUpdateStatus(func(st *UpdateStatus) {
					st.Downloaded = downloaded
					st.Total = total
					st.Percent = pct
					st.Message = fmt.Sprintf("正在下载 v%s (%d%%)...", version, pct)
				})
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			_ = out.Close()
			fail("下载中断", rerr)
			return
		}
	}
	if err := out.Close(); err != nil {
		fail("保存安装包失败", err)
		return
	}

	shouldInstallNow := !stageOnly
	setUpdateStatus(func(st *UpdateStatus) {
		if stagedUpdate != nil && stagedUpdate.autoInstall {
			shouldInstallNow = true
		}
		stagedUpdate = &stagedUpdateAsset{
			version:     version,
			tmpDir:      tmpDir,
			assetPath:   assetPath,
			autoInstall: shouldInstallNow,
		}
		st.Downloaded = downloaded
		st.Total = downloaded
		st.Percent = 100
		if shouldInstallNow {
			st.State = "installing"
			st.Message = "下载完成，正在准备替换并重启..."
		} else {
			st.State = "ready"
			st.Message = fmt.Sprintf("v%s 安装包已下载就绪，即将重启安装...", version)
		}
	})

	if !shouldInstallNow {
		return
	}
	s.installPreparedUpdate(tmpDir, assetPath)
}

func (s *Server) installPreparedUpdate(tmpDir, assetPath string) {
	fail := func(msg string, err error) {
		detail := msg
		if err != nil {
			detail = msg + "：" + err.Error()
		}
		setUpdateStatus(func(st *UpdateStatus) {
			st.State = "error"
			st.Error = detail
			st.Message = detail
		})
	}

	logPath := filepath.Join(s.cfg.DataDir, "update.log")
	switch runtime.GOOS {
	case "darwin":
		if err := launchMacUpdater(tmpDir, assetPath, detectAppBundlePath(), logPath); err != nil {
			fail("启动更新程序失败", err)
			return
		}
	case "windows":
		if err := launchWindowsUpdater(tmpDir, assetPath, logPath); err != nil {
			fail("启动更新程序失败", err)
			return
		}
	default:
		fail("当前平台不支持自动替换", nil)
		return
	}

	setUpdateStatus(func(st *UpdateStatus) {
		st.State = "restarting"
		st.Percent = 100
		st.Message = "正在替换并重启 DevDock..."
	})

	// Give the frontend a short window to poll the "restarting" status before exiting cleanly.
	if runtime.GOOS == "windows" {
		time.Sleep(1200 * time.Millisecond)
		if s.onShutdown != nil {
			s.onShutdown()
			// Fallback hard exit if graceful shutdown stalls so the updater can replace the exe.
			time.Sleep(3 * time.Second)
		}
		os.Exit(0)
	}
}

// createUpdateTempDir creates a temporary working directory for self-update downloads.
// If the process inherited a dangling TMPDIR (e.g. a deleted devdock-update-* dir from
// an earlier macOS updater), it falls back to the parent/system temp directory or DataDir
// and repairs TMPDIR for the running process.
func createUpdateTempDir(dataDir string) (string, error) {
	dir, err := os.MkdirTemp("", "devdock-update-*")
	if err == nil {
		return dir, nil
	}

	var candidates []string
	curTmp := filepath.Clean(os.TempDir())
	if strings.HasPrefix(filepath.Base(curTmp), "devdock-update-") {
		parent := filepath.Dir(curTmp)
		if parent != "" && parent != "." && parent != curTmp {
			candidates = append(candidates, parent)
		}
	}
	if runtime.GOOS != "windows" {
		candidates = append(candidates, "/tmp")
	}
	if dataDir != "" {
		candidates = append(candidates, filepath.Join(dataDir, "tmp"))
	}

	for _, base := range candidates {
		if base == "" {
			continue
		}
		if info, statErr := os.Stat(base); statErr != nil || !info.IsDir() {
			if mkErr := os.MkdirAll(base, 0o700); mkErr != nil {
				continue
			}
		}
		if fallbackDir, mkErr := os.MkdirTemp(base, "devdock-update-*"); mkErr == nil {
			if runtime.GOOS != "windows" {
				_ = os.Setenv("TMPDIR", base)
			}
			return fallbackDir, nil
		}
	}
	return "", err
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}

func launchMacUpdater(tmpDir, dmgPath, targetApp, logPath string) error {
	parentPID := os.Getppid()
	backendPID := os.Getpid()
	mountPoint := filepath.Join(tmpDir, "mnt")
	scriptPath := filepath.Join(tmpDir, "apply-update.sh")

	script := buildMacUpdateScript(logPath, dmgPath, mountPoint, targetApp, tmpDir, parentPID, backendPID)
	if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
		return err
	}

	cmd := exec.Command("bash", scriptPath)
	detachUpdaterProcess(cmd)
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
	return cmd.Start()
}

func buildMacUpdateScript(logPath, dmgPath, mountPoint, targetApp, workDir string, parentPID, backendPID int) string {
	return fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail
trap '' HUP TERM

LOG=%s
DMG=%s
MNT=%s
TARGET=%s
WORK_DIR=%s
PARENT_PID=%d
BACKEND_PID=%d

exec >>"$LOG" 2>&1
echo "=== DevDock update started at $(date) ==="
echo "TARGET=$TARGET DMG=$DMG PARENT_PID=$PARENT_PID BACKEND_PID=$BACKEND_PID"

# Give UI a moment to display the restarting state
sleep 1

# Gracefully quit the parent DevDock.app wrapper
if [ "$PARENT_PID" -gt 1 ] && kill -0 "$PARENT_PID" 2>/dev/null; then
  kill -TERM "$PARENT_PID" 2>/dev/null || true
fi
if [ "$BACKEND_PID" -gt 1 ] && kill -0 "$BACKEND_PID" 2>/dev/null; then
  kill -TERM "$BACKEND_PID" 2>/dev/null || true
fi

for _ in $(seq 1 20); do
  if ! kill -0 "$PARENT_PID" 2>/dev/null && ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    break
  fi
  sleep 0.5
done

# Force kill if still alive
kill -9 "$PARENT_PID" 2>/dev/null || true
kill -9 "$BACKEND_PID" 2>/dev/null || true

echo "Stopped old process, mounting DMG..."
mkdir -p "$MNT"
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$DMG"

SRC_APP="$MNT/DevDock.app"
if [ ! -d "$SRC_APP" ]; then
  echo "ERROR: DevDock.app not found in mounted DMG"
  hdiutil detach "$MNT" -force || true
  exit 1
fi

STAGE_APP="${TARGET}.new"
BACKUP_APP="${TARGET}.old"
rm -rf "$STAGE_APP" "$BACKUP_APP"
ditto "$SRC_APP" "$STAGE_APP"

hdiutil detach "$MNT" -force || true

xattr -cr "$STAGE_APP" || true
codesign --force --deep --sign - "$STAGE_APP" || true

if [ -d "$TARGET" ]; then
  mv "$TARGET" "$BACKUP_APP"
fi
mv "$STAGE_APP" "$TARGET"
rm -rf "$BACKUP_APP"

echo "Update installed successfully, relaunching $TARGET"
# Ensure relaunched app does not inherit a stale/deleted TMPDIR from older updaters
if [ -n "${TMPDIR:-}" ] && { [ ! -d "$TMPDIR" ] || [[ "$(basename "$TMPDIR")" == devdock-update-* ]]; }; then
  unset TMPDIR
fi
if [ -z "${TMPDIR:-}" ] && command -v getconf >/dev/null 2>&1; then
  SYS_TMPDIR="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || true)"
  if [ -n "$SYS_TMPDIR" ] && [ -d "$SYS_TMPDIR" ]; then
    export TMPDIR="$SYS_TMPDIR"
  fi
fi
open -n "$TARGET"
rm -rf "$WORK_DIR" || true
`,
		shellQuote(logPath),
		shellQuote(dmgPath),
		shellQuote(mountPoint),
		shellQuote(targetApp),
		shellQuote(workDir),
		parentPID,
		backendPID,
	)
}

func buildWindowsUpdateScript(logPath, newAssetPath, targetExe, tmpDir string, pid int) string {
	psEscape := func(s string) string {
		return "'" + strings.ReplaceAll(s, "'", "''") + "'"
	}
	if isWindowsInstallerAsset(filepath.Base(newAssetPath)) {
		return fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$log = %s
$pidToWait = %d
$src = %s
$dst = %s
$tmpDir = %s
$dstDir = (Split-Path -Parent $dst).TrimEnd('\')

Start-Transcript -Path $log -Append | Out-Null
Write-Output "=== DevDock Windows silent installer update started $(Get-Date) ==="
Write-Output "SRC=$src DST=$dst DIR=$dstDir PID=$pidToWait"

for ($i = 0; $i -lt 50; $i++) {
  if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 300
}

# Use ProcessStartInfo so NSIS receives raw "/S /D=<dir>" without PowerShell quoting /D=.
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $src
$psi.Arguments = "/S /D=$dstDir"
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$proc = [System.Diagnostics.Process]::Start($psi)
if (-not $proc) {
  throw "无法启动安装程序 $src"
}
$proc.WaitForExit()
Write-Output "Installer exit code: $($proc.ExitCode)"
if ($proc.ExitCode -ne 0) {
  throw "安装程序返回异常退出码 ($($proc.ExitCode))"
}
if (-not (Test-Path -LiteralPath $dst)) {
  throw "安装完成后未找到目标程序 $dst"
}

Start-Process -FilePath $dst -WorkingDirectory $dstDir -WindowStyle Normal
Start-Sleep -Milliseconds 800
Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
Stop-Transcript | Out-Null
`,
			psEscape(logPath),
			pid,
			psEscape(newAssetPath),
			psEscape(targetExe),
			psEscape(tmpDir),
		)
	}
	return fmt.Sprintf(`$ErrorActionPreference = 'Stop'
$log = %s
$pidToWait = %d
$src = %s
$dst = %s
$tmpDir = %s
$dstDir = Split-Path -Parent $dst
$backup = "$dst.old"

Start-Transcript -Path $log -Append | Out-Null
Write-Output "=== DevDock Windows update started $(Get-Date) ==="

for ($i = 0; $i -lt 40; $i++) {
  if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 300
}

$replaced = $false
for ($attempt = 1; $attempt -le 15; $attempt++) {
  try {
    if (Test-Path -LiteralPath $backup) {
      Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $dst) {
      Move-Item -LiteralPath $dst -Destination $backup -Force
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
    $replaced = $true
    break
  } catch {
    Write-Output "Replace attempt $attempt waiting for file unlock: $($_.Exception.Message)"
    if (-not (Test-Path -LiteralPath $dst) -and (Test-Path -LiteralPath $backup)) {
      Move-Item -LiteralPath $backup -Destination $dst -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 400
  }
}

if (-not $replaced) {
  throw "无法覆盖目标文件 $dst，请手动用 $src 替换后双击启动。"
}

Start-Process -FilePath $dst -WorkingDirectory $dstDir -WindowStyle Normal
Start-Sleep -Milliseconds 800
Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
Stop-Transcript | Out-Null
`,
		psEscape(logPath),
		pid,
		psEscape(newAssetPath),
		psEscape(targetExe),
		psEscape(tmpDir),
	)
}

func launchWindowsUpdater(tmpDir, newExePath, logPath string) error {
	targetExe, err := os.Executable()
	if err != nil {
		return err
	}
	if resolved, rerr := filepath.EvalSymlinks(targetExe); rerr == nil && resolved != "" {
		targetExe = resolved
	}
	pid := os.Getpid()
	scriptPath := filepath.Join(tmpDir, "apply-update.ps1")

	// Prepend UTF-8 BOM so Windows PowerShell 5.1 parses non-ASCII/Chinese paths accurately.
	utf8BOM := []byte{0xEF, 0xBB, 0xBF}
	scriptBytes := append(utf8BOM, []byte(buildWindowsUpdateScript(logPath, newExePath, targetExe, tmpDir, pid))...)
	if err := os.WriteFile(scriptPath, scriptBytes, 0o644); err != nil {
		return err
	}

	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath)
	hideExecWindow(cmd)
	return cmd.Start()
}

func isNewerVersion(latest, current string) bool {
	l := parseSemverParts(latest)
	c := parseSemverParts(current)
	for i := 0; i < 3; i++ {
		if l[i] != c[i] {
			return l[i] > c[i]
		}
	}
	return false
}

func parseSemverParts(v string) [3]int {
	var parts [3]int
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	if idx := strings.IndexAny(v, "-+"); idx >= 0 {
		v = v[:idx]
	}
	segs := strings.Split(v, ".")
	for i := 0; i < 3 && i < len(segs); i++ {
		n, err := strconv.Atoi(strings.TrimSpace(segs[i]))
		if err == nil && n >= 0 {
			parts[i] = n
		}
	}
	return parts
}
