//go:build windows

package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
)

func encodePSCommand(script string) string {
	u16 := utf16.Encode([]rune(script))
	buf := make([]byte, len(u16)*2)
	for i, v := range u16 {
		buf[i*2] = byte(v)
		buf[i*2+1] = byte(v >> 8)
	}
	return base64.StdEncoding.EncodeToString(buf)
}

func runHiddenPowerShell(ctx context.Context, script string) (string, error) {
	encoded := encodePSCommand(script)
	cmd := exec.CommandContext(ctx, "powershell.exe",
		"-NoProfile",
		"-NonInteractive",
		"-ExecutionPolicy", "Bypass",
		"-EncodedCommand", encoded,
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = strings.TrimSpace(stdout.String())
		}
		if msg == "" {
			msg = err.Error()
		}
		return "", fmt.Errorf("powershell error: %s", msg)
	}
	return strings.TrimSpace(stdout.String()), nil
}

func psSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func currentExecutableResolved() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if resolved, rerr := filepath.EvalSymlinks(exe); rerr == nil && resolved != "" {
		exe = resolved
	}
	return filepath.Clean(exe), nil
}

func getWindowsShortcutsStatus(ctx context.Context) (ShortcutsStatus, error) {
	exePath, err := currentExecutableResolved()
	if err != nil {
		return ShortcutsStatus{Supported: true}, err
	}
	tctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()

	script := `
$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$desktopDir = [Environment]::GetFolderPath('Desktop')
$startMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) ''
$deskPath = Join-Path $desktopDir 'DevDock.lnk'
$startPath = Join-Path $startMenuDir 'DevDock.lnk'

function Read-ShortcutInfo([string]$p) {
  if (Test-Path -LiteralPath $p) {
    try {
      $sc = $ws.CreateShortcut($p)
      return @{ exists = $true; path = $p; target = [string]$sc.TargetPath }
    } catch {
      return @{ exists = $true; path = $p; target = '' }
    }
  }
  return @{ exists = $false; path = $p; target = '' }
}

$out = @{
  desktop = Read-ShortcutInfo $deskPath
  start_menu = Read-ShortcutInfo $startPath
}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$out | ConvertTo-Json -Depth 4 -Compress
`
	raw, err := runHiddenPowerShell(tctx, script)
	if err != nil {
		return ShortcutsStatus{Supported: true, ExecutablePath: exePath}, err
	}
	var parsed struct {
		Desktop struct {
			Exists bool   `json:"exists"`
			Path   string `json:"path"`
			Target string `json:"target"`
		} `json:"desktop"`
		StartMenu struct {
			Exists bool   `json:"exists"`
			Path   string `json:"path"`
			Target string `json:"target"`
		} `json:"start_menu"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return ShortcutsStatus{Supported: true, ExecutablePath: exePath}, err
	}

	normExe := strings.ToLower(filepath.Clean(exePath))
	matches := func(target string) bool {
		if strings.TrimSpace(target) == "" {
			return false
		}
		return strings.ToLower(filepath.Clean(target)) == normExe
	}

	return ShortcutsStatus{
		Supported:      true,
		ExecutablePath: exePath,
		Desktop: ShortcutEntry{
			Exists:         parsed.Desktop.Exists,
			Path:           parsed.Desktop.Path,
			TargetPath:     parsed.Desktop.Target,
			MatchesCurrent: parsed.Desktop.Exists && matches(parsed.Desktop.Target),
		},
		StartMenu: ShortcutEntry{
			Exists:         parsed.StartMenu.Exists,
			Path:           parsed.StartMenu.Path,
			TargetPath:     parsed.StartMenu.Target,
			MatchesCurrent: parsed.StartMenu.Exists && matches(parsed.StartMenu.Target),
		},
	}, nil
}

func createWindowsShortcuts(ctx context.Context, desktop, startMenu bool) (ShortcutsStatus, error) {
	exePath, err := currentExecutableResolved()
	if err != nil {
		return ShortcutsStatus{Supported: true}, err
	}
	workDir := filepath.Dir(exePath)

	var lines []string
	lines = append(lines,
		"$ErrorActionPreference = 'Stop'",
		"$ws = New-Object -ComObject WScript.Shell",
		fmt.Sprintf("$target = %s", psSingleQuote(exePath)),
		fmt.Sprintf("$workDir = %s", psSingleQuote(workDir)),
		"function New-DevDockLnk([string]$lnkPath) {",
		"  $dir = Split-Path -Parent $lnkPath",
		"  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }",
		"  $sc = $ws.CreateShortcut($lnkPath)",
		"  $sc.TargetPath = $target",
		"  $sc.WorkingDirectory = $workDir",
		"  $sc.IconLocation = \"$target,0\"",
		"  $sc.Description = 'DevDock 开发者一体化工作台'",
		"  $sc.Save()",
		"}",
	)
	if desktop {
		lines = append(lines, "New-DevDockLnk (Join-Path ([Environment]::GetFolderPath('Desktop')) 'DevDock.lnk')")
	}
	if startMenu {
		lines = append(lines, "New-DevDockLnk (Join-Path ([Environment]::GetFolderPath('Programs')) 'DevDock.lnk')")
	}

	tctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	if _, err := runHiddenPowerShell(tctx, strings.Join(lines, "\n")); err != nil {
		return ShortcutsStatus{Supported: true, ExecutablePath: exePath}, err
	}
	return getWindowsShortcutsStatus(ctx)
}

func removeWindowsShortcuts(ctx context.Context, desktop, startMenu bool) (ShortcutsStatus, error) {
	var lines []string
	lines = append(lines, "$ErrorActionPreference = 'Stop'")
	if desktop {
		lines = append(lines,
			"$p = Join-Path ([Environment]::GetFolderPath('Desktop')) 'DevDock.lnk'",
			"if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }",
		)
	}
	if startMenu {
		lines = append(lines,
			"$p = Join-Path ([Environment]::GetFolderPath('Programs')) 'DevDock.lnk'",
			"if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }",
		)
	}

	tctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	if _, err := runHiddenPowerShell(tctx, strings.Join(lines, "\n")); err != nil {
		return ShortcutsStatus{Supported: true}, err
	}
	return getWindowsShortcutsStatus(ctx)
}
