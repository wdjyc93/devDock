package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestIsNewerVersion(t *testing.T) {
	cases := []struct {
		latest  string
		current string
		want    bool
	}{
		{"0.2.0", "0.1.0", true},
		{"v0.1.1", "0.1.0", true},
		{"1.0.0", "0.9.9", true},
		{"0.1.0", "0.1.0", false},
		{"v0.1.0", "0.1.0-phase1", false},
		{"0.0.9", "0.1.0", false},
	}
	for _, tc := range cases {
		if got := isNewerVersion(tc.latest, tc.current); got != tc.want {
			t.Fatalf("isNewerVersion(%q, %q) = %v, want %v", tc.latest, tc.current, got, tc.want)
		}
	}
}

func TestExtractTagFromReleaseLocation(t *testing.T) {
	if got := extractTagFromReleaseLocation("https://github.com/wdjyc93/devDock/releases/tag/v0.1.5"); got != "v0.1.5" {
		t.Fatalf("got %q, want v0.1.5", got)
	}
	if got := extractTagFromReleaseLocation("https://github.com/wdjyc93/devDock/releases"); got != "" {
		t.Fatalf("got %q, want empty", got)
	}
}

func TestParseExpandedAssetsHTML(t *testing.T) {
	sample := `
	<a href="/wdjyc93/devDock/releases/download/v0.1.5/DevDock-macOS-arm64.dmg" rel="nofollow">dmg</a>
	<a href="/wdjyc93/devDock/releases/download/v0.1.5/DevDock-macOS-arm64.dmg" rel="nofollow">dup</a>
	<a href="/wdjyc93/devDock/releases/download/v0.1.5/devdock-windows-amd64.exe" rel="nofollow">exe</a>
	`
	assets := parseExpandedAssetsHTML(sample)
	if len(assets) != 2 {
		t.Fatalf("expected 2 unique assets, got %d", len(assets))
	}
	if assets[0].Name != "DevDock-macOS-arm64.dmg" || assets[1].Name != "devdock-windows-amd64.exe" {
		t.Fatalf("unexpected assets: %+v", assets)
	}
}

func TestExtractChangelogSection(t *testing.T) {
	md := "# Changelog\n\n## v0.1.5 (2026-12-19)\n\n- 优化一\n- 优化二\n\n---\n\n## v0.1.4\n- 旧版本\n"
	got := extractChangelogSection(md, "v0.1.5")
	if !strings.Contains(got, "优化一") || strings.Contains(got, "旧版本") {
		t.Fatalf("unexpected section: %q", got)
	}
}

func TestBuildWindowsUpdateScript(t *testing.T) {
	// Standalone binary fallback mode
	script := buildWindowsUpdateScript(
		`C:\Users\张三\.devdock\update.log`,
		`C:\Temp\devdock-new.exe`,
		`D:\工具\DevDock's App\devdock.exe`,
		`C:\Temp\devdock-upd`,
		12345,
	)
	if !strings.Contains(script, "$pidToWait = 12345") {
		t.Fatalf("missing pid in script: %s", script)
	}
	if !strings.Contains(script, `'D:\工具\DevDock''s App\devdock.exe'`) {
		t.Fatalf("expected single quote escaping in script: %s", script)
	}
	if !strings.Contains(script, "-WorkingDirectory $dstDir") || !strings.Contains(script, "Move-Item -LiteralPath $dst -Destination $backup") {
		t.Fatalf("expected safe backup/retry replacement in script: %s", script)
	}

	// NSIS silent installer mode
	instScript := buildWindowsUpdateScript(
		`C:\Users\张三\.devdock\update.log`,
		`C:\Temp\setup-devdock-amd64.exe`,
		`C:\Users\张三\AppData\Local\Programs\DevDock\DevDock.exe`,
		`C:\Temp\devdock-upd`,
		67890,
	)
	if !strings.Contains(instScript, "$pidToWait = 67890") {
		t.Fatalf("missing pid in installer script: %s", instScript)
	}
	if !strings.Contains(instScript, `ProcessStartInfo`) || !strings.Contains(instScript, `"/S /D=$dstDir"`) {
		t.Fatalf("expected raw NSIS silent /S /D= launch via ProcessStartInfo: %s", instScript)
	}
	if !strings.Contains(instScript, "Start-Process -FilePath $dst -WorkingDirectory $dstDir") {
		t.Fatalf("expected app relaunch after silent install: %s", instScript)
	}
}

func TestBuildMacUpdateScript(t *testing.T) {
	script := buildMacUpdateScript(
		"/Users/test/.devdock/update.log",
		"/tmp/DevDock.dmg",
		"/tmp/mnt",
		"/Applications/DevDock.app",
		"/tmp/upd",
		100,
		200,
	)
	if !strings.Contains(script, "trap '' HUP TERM") {
		t.Fatalf("expected HUP/TERM signal trap in mac updater script: %s", script)
	}
	if !strings.Contains(script, "PARENT_PID=100") || !strings.Contains(script, "BACKEND_PID=200") {
		t.Fatalf("missing PIDs in mac updater script: %s", script)
	}
	if strings.Contains(script, "\nTMPDIR=") {
		t.Fatalf("mac updater script must not overwrite TMPDIR env var: %s", script)
	}
	if !strings.Contains(script, "WORK_DIR='/tmp/upd'") || !strings.Contains(script, `rm -rf "$WORK_DIR"`) {
		t.Fatalf("expected WORK_DIR staging variable in mac updater script: %s", script)
	}
}

func TestCreateUpdateTempDirWithDanglingTMPDIR(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("TMPDIR override behavior is Unix/macOS specific")
	}
	root := t.TempDir()
	dangling := filepath.Join(root, "devdock-update-1805673913")
	t.Setenv("TMPDIR", dangling)

	dataDir := filepath.Join(root, "data")
	created, err := createUpdateTempDir(dataDir)
	if err != nil {
		t.Fatalf("createUpdateTempDir failed with dangling TMPDIR: %v", err)
	}
	defer os.RemoveAll(created)

	if filepath.Dir(created) != root {
		t.Fatalf("expected fallback to parent temp dir %q, got %q", root, created)
	}
	if got := os.Getenv("TMPDIR"); got != root {
		t.Fatalf("expected TMPDIR to be repaired to %q, got %q", root, got)
	}
}

func TestSelectReleaseAssetPrefersSetupInstaller(t *testing.T) {
	rel := &githubRelease{
		Assets: []githubReleaseAsset{
			{Name: "DevDock-macOS-arm64.dmg", BrowserDownloadURL: "https://example.com/mac.dmg"},
			{Name: "devdock-windows-amd64.exe", BrowserDownloadURL: "https://example.com/app.exe"},
			{Name: "setup-devdock-amd64.exe", BrowserDownloadURL: "https://example.com/setup.exe"},
		},
	}
	dl, name, _ := selectReleaseAssetForOS(rel, "windows")
	if name != "setup-devdock-amd64.exe" || dl != "https://example.com/setup.exe" {
		t.Fatalf("expected setup installer for windows, got name=%q url=%q", name, dl)
	}
	if !isWindowsInstallerAsset(name) {
		t.Fatalf("expected %q to be recognized as installer", name)
	}
	macDL, macName, _ := selectReleaseAssetForOS(rel, "darwin")
	if macName != "DevDock-macOS-arm64.dmg" || macDL != "https://example.com/mac.dmg" {
		t.Fatalf("expected mac dmg, got name=%q url=%q", macName, macDL)
	}
}

func TestShouldForceUpdate(t *testing.T) {
	cases := []struct {
		name          string
		hasUpdate     bool
		canSelfUpdate bool
		devMode       bool
		assetName     string
		notes         string
		want          bool
	}{
		{
			name:          "forces when newer version and platform asset ready",
			hasUpdate:     true,
			canSelfUpdate: true,
			assetName:     "DevDock-macOS-arm64.dmg",
			notes:         "- fix bug",
			want:          true,
		},
		{
			name:          "does not force when platform asset not uploaded yet",
			hasUpdate:     true,
			canSelfUpdate: true,
			assetName:     "",
			notes:         "- fix bug",
			want:          false,
		},
		{
			name:          "does not force in dev mode or non-self-updatable binary",
			hasUpdate:     true,
			canSelfUpdate: false,
			assetName:     "DevDock-macOS-arm64.dmg",
			want:          false,
		},
		{
			name:          "does not force in dev mode even if canSelfUpdate true",
			hasUpdate:     true,
			canSelfUpdate: true,
			devMode:       true,
			assetName:     "setup-devdock-amd64.exe",
			want:          false,
		},
		{
			name:          "respects optional-update HTML comment opt-out",
			hasUpdate:     true,
			canSelfUpdate: true,
			assetName:     "DevDock-macOS-arm64.dmg",
			notes:         "<!-- optional-update -->\n- minor ui tweak",
			want:          false,
		},
		{
			name:          "respects no-force marker opt-out",
			hasUpdate:     true,
			canSelfUpdate: true,
			assetName:     "setup-devdock-amd64.exe",
			notes:         "[no-force] minor patch",
			want:          false,
		},
		{
			name:          "does not force when already on latest",
			hasUpdate:     false,
			canSelfUpdate: true,
			assetName:     "DevDock-macOS-arm64.dmg",
			want:          false,
		},
	}

	for _, tc := range cases {
		if got := shouldForceUpdate(tc.hasUpdate, tc.canSelfUpdate, tc.devMode, tc.assetName, tc.notes); got != tc.want {
			t.Fatalf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

func resetUpdateGlobalsForTest(t *testing.T) {
	t.Helper()
	updateMu.Lock()
	prevStatus := updateStatus
	prevStaged := stagedUpdate
	updateMu.Unlock()
	t.Cleanup(func() {
		updateMu.Lock()
		updateStatus = prevStatus
		stagedUpdate = prevStaged
		updateMu.Unlock()
	})
}

func TestHandleApplyUpdateDownloadingFlipsAutoInstall(t *testing.T) {
	resetUpdateGlobalsForTest(t)

	updateMu.Lock()
	updateStatus = UpdateStatus{
		State:   "downloading",
		Version: "0.2.24",
		Percent: 42,
	}
	stagedUpdate = &stagedUpdateAsset{
		version:     "0.2.24",
		autoInstall: false,
	}
	updateMu.Unlock()

	srv := &Server{}

	reqStage := httptest.NewRequest(http.MethodPost, "/api/v1/update/apply", strings.NewReader(`{"stage_only":true}`))
	recStage := httptest.NewRecorder()
	srv.handleApplyUpdate(recStage, reqStage)
	if recStage.Code != http.StatusOK {
		t.Fatalf("stage_only while downloading: expected 200, got %d", recStage.Code)
	}
	var gotStage UpdateStatus
	if err := json.Unmarshal(recStage.Body.Bytes(), &gotStage); err != nil {
		t.Fatalf("decode stage response: %v", err)
	}
	if gotStage.State != "downloading" || gotStage.Percent != 42 {
		t.Fatalf("unexpected stage status: %+v", gotStage)
	}

	updateMu.Lock()
	stillDeferred := stagedUpdate != nil && !stagedUpdate.autoInstall
	updateMu.Unlock()
	if !stillDeferred {
		t.Fatalf("expected autoInstall to stay false during stage_only request")
	}

	reqNow := httptest.NewRequest(http.MethodPost, "/api/v1/update/apply", strings.NewReader(`{"stage_only":false}`))
	recNow := httptest.NewRecorder()
	srv.handleApplyUpdate(recNow, reqNow)
	if recNow.Code != http.StatusOK {
		t.Fatalf("apply while downloading: expected 200, got %d", recNow.Code)
	}

	updateMu.Lock()
	promoted := stagedUpdate != nil && stagedUpdate.autoInstall
	updateMu.Unlock()
	if !promoted {
		t.Fatalf("expected autoInstall to flip to true when stage_only=false")
	}
}

func TestHandleApplyUpdateReadyStageOnlyReturnsReadyStatus(t *testing.T) {
	resetUpdateGlobalsForTest(t)

	tmpDir := t.TempDir()
	assetPath := filepath.Join(tmpDir, "DevDock-macOS-arm64.dmg")
	if err := os.WriteFile(assetPath, []byte("stub"), 0o600); err != nil {
		t.Fatalf("write stub asset: %v", err)
	}

	updateMu.Lock()
	updateStatus = UpdateStatus{
		State:   "ready",
		Version: "0.2.24",
		Percent: 100,
		Message: "安装包已就绪，等待重启安装",
	}
	stagedUpdate = &stagedUpdateAsset{
		version:   "0.2.24",
		tmpDir:    tmpDir,
		assetPath: assetPath,
	}
	updateMu.Unlock()

	srv := &Server{}

	for _, url := range []string{"/api/v1/update/apply", "/api/v1/update/apply?stage_only=1"} {
		body := `{"stage_only":true}`
		if strings.Contains(url, "stage_only=1") {
			body = ``
		}
		req := httptest.NewRequest(http.MethodPost, url, strings.NewReader(body))
		rec := httptest.NewRecorder()
		srv.handleApplyUpdate(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: expected 200, got %d", url, rec.Code)
		}
		var got UpdateStatus
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("%s: decode response: %v", url, err)
		}
		if got.State != "ready" || got.Percent != 100 {
			t.Fatalf("%s: expected ready status at 100%%, got %+v", url, got)
		}
	}
}
