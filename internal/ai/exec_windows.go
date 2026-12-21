//go:build windows

package ai

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"

	"golang.org/x/sys/windows/registry"
)

func platformSearchPaths(home string) []string {
	var out []string
	localApp := strings.TrimSpace(os.Getenv("LOCALAPPDATA"))
	appData := strings.TrimSpace(os.Getenv("APPDATA"))
	programFiles := strings.TrimSpace(os.Getenv("ProgramFiles"))
	if programFiles == "" {
		programFiles = `C:\Program Files`
	}

	if home != "" {
		out = append(out,
			filepath.Join(home, ".gemini", "bin"),
			filepath.Join(home, ".gemini", "antigravity", "bin"),
			filepath.Join(home, ".antigravity", "bin"),
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".bun", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, "AppData", "Roaming", "npm"),
			filepath.Join(home, "AppData", "Local", "Programs", "Antigravity", "bin"),
			filepath.Join(home, "AppData", "Local", "Programs", "Antigravity"),
			filepath.Join(home, "AppData", "Local", "Programs", "Ollama"),
		)
	}
	if localApp != "" {
		out = append(out,
			filepath.Join(localApp, "Programs", "Antigravity", "bin"),
			filepath.Join(localApp, "Programs", "Antigravity"),
			filepath.Join(localApp, "Antigravity", "bin"),
			filepath.Join(localApp, "Programs", "claude"),
			filepath.Join(localApp, "AnthropicClaude"),
			filepath.Join(localApp, "Programs", "Ollama"),
			filepath.Join(localApp, "pnpm"),
			filepath.Join(localApp, "Volta", "bin"),
		)
	}
	if appData != "" {
		out = append(out,
			filepath.Join(appData, "npm"),
			filepath.Join(appData, "Antigravity", "bin"),
		)
		if nvmBins, err := filepath.Glob(filepath.Join(appData, "nvm", "v*")); err == nil {
			sort.Sort(sort.Reverse(sort.StringSlice(nvmBins)))
			out = append(out, nvmBins...)
		}
	}
	if pnpmHome := strings.TrimSpace(os.Getenv("PNPM_HOME")); pnpmHome != "" {
		out = append(out, pnpmHome)
	}
	if nvmSymlink := strings.TrimSpace(os.Getenv("NVM_SYMLINK")); nvmSymlink != "" {
		out = append(out, nvmSymlink)
	}
	out = append(out,
		filepath.Join(programFiles, "Antigravity", "bin"),
		filepath.Join(programFiles, "Ollama"),
		filepath.Join(programFiles, "nodejs"),
	)

	// Read persisted User and System PATH from Registry in case GUI process inherited a stale environment.
	for _, src := range []struct {
		root registry.Key
		sub  string
	}{
		{registry.CURRENT_USER, `Environment`},
		{registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`},
	} {
		if k, err := registry.OpenKey(src.root, src.sub, registry.QUERY_VALUE); err == nil {
			if rawPath, _, gerr := k.GetStringValue("Path"); gerr == nil && rawPath != "" {
				expanded, _ := registry.ExpandString(rawPath)
				if expanded == "" {
					expanded = rawPath
				}
				for _, p := range filepath.SplitList(expanded) {
					if trimmed := strings.TrimSpace(p); trimmed != "" {
						out = append(out, trimmed)
					}
				}
			}
			_ = k.Close()
		}
	}
	return out
}

func execPlatformCLI(ctx context.Context, binPath string, args ...string) *exec.Cmd {
	lower := strings.ToLower(strings.TrimSpace(binPath))
	var cmd *exec.Cmd
	if strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".bat") {
		wrapped := append([]string{"/d", "/c", binPath}, args...)
		cmd = exec.CommandContext(ctx, "cmd.exe", wrapped...)
	} else {
		cmd = exec.CommandContext(ctx, binPath, args...)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd
}
