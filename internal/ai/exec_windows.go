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

	// Official Antigravity CLI (`agy.exe`) default Windows install location first.
	if localApp != "" {
		out = append(out, filepath.Join(localApp, "agy", "bin"))
	} else if home != "" {
		out = append(out, filepath.Join(home, "AppData", "Local", "agy", "bin"))
	}

	if home != "" {
		out = append(out,
			filepath.Join(home, ".gemini", "bin"),
			filepath.Join(home, ".gemini", "antigravity", "bin"),
			filepath.Join(home, ".antigravity", "bin"),
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".claude", "local"),
			filepath.Join(home, ".cargo", "bin"),
			filepath.Join(home, ".bun", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, "scoop", "shims"),
			filepath.Join(home, "AppData", "Roaming", "npm"),
			filepath.Join(home, "AppData", "Local", "Programs", "Antigravity", "bin"),
			filepath.Join(home, "AppData", "Local", "Programs", "Antigravity"),
			filepath.Join(home, "AppData", "Local", "Programs", "Ollama"),
		)
	}
	if scoop := strings.TrimSpace(os.Getenv("SCOOP")); scoop != "" {
		out = append(out, filepath.Join(scoop, "shims"))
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
			filepath.Join(localApp, "Microsoft", "WinGet", "Links"),
			filepath.Join(localApp, "Microsoft", "WindowsApps"),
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
		if fnmBins, err := filepath.Glob(filepath.Join(appData, "fnm", "node-versions", "*", "installation")); err == nil {
			sort.Sort(sort.Reverse(sort.StringSlice(fnmBins)))
			out = append(out, fnmBins...)
		}
	}
	if pnpmHome := strings.TrimSpace(os.Getenv("PNPM_HOME")); pnpmHome != "" {
		out = append(out, pnpmHome)
	}
	if nvmSymlink := strings.TrimSpace(os.Getenv("NVM_SYMLINK")); nvmSymlink != "" {
		out = append(out, nvmSymlink)
	}
	if choco := strings.TrimSpace(os.Getenv("ChocolateyInstall")); choco != "" {
		out = append(out, filepath.Join(choco, "bin"))
	} else {
		out = append(out, `C:\ProgramData\chocolatey\bin`)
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
					if trimmed := strings.Trim(strings.TrimSpace(p), "\""); trimmed != "" {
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
	cleanBin := strings.Trim(strings.TrimSpace(binPath), "\"")
	lower := strings.ToLower(cleanBin)
	var cmd *exec.Cmd
	switch {
	case strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".bat"):
		// Unwrap npm/pnpm Node.js .cmd shims to invoke node.exe directly so multiline
		// prompts and >8191-char arguments bypass cmd.exe parsing and length limits.
		if nodeExe, scriptPath, ok := resolveNodeCmdShim(cleanBin); ok {
			nodeArgs := append([]string{scriptPath}, args...)
			cmd = exec.CommandContext(ctx, nodeExe, nodeArgs...)
		} else {
			wrapped := append([]string{"/d", "/c", cleanBin}, args...)
			cmd = exec.CommandContext(ctx, "cmd.exe", wrapped...)
		}
	case strings.HasSuffix(lower, ".ps1"):
		wrapped := append([]string{"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", cleanBin}, args...)
		cmd = exec.CommandContext(ctx, "powershell.exe", wrapped...)
	default:
		cmd = exec.CommandContext(ctx, cleanBin, args...)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd
}

func resolveNodeCmdShim(cmdPath string) (nodeExe string, scriptPath string, ok bool) {
	info, err := os.Stat(cmdPath)
	if err != nil || info.IsDir() || info.Size() <= 0 || info.Size() > 32*1024 {
		return "", "", false
	}
	raw, err := os.ReadFile(cmdPath)
	if err != nil {
		return "", "", false
	}
	scriptPath = extractNodeScriptFromCmdShim(filepath.Dir(cmdPath), string(raw))
	if scriptPath == "" {
		return "", "", false
	}
	if st, err := os.Stat(scriptPath); err != nil || st.IsDir() {
		return "", "", false
	}
	// Prefer node.exe alongside the shim, then search enriched PATH.
	localNode := filepath.Join(filepath.Dir(cmdPath), "node.exe")
	if st, err := os.Stat(localNode); err == nil && !st.IsDir() {
		return localNode, scriptPath, true
	}
	if found := resolveBinary("node", ""); found != "" && strings.HasSuffix(strings.ToLower(found), ".exe") {
		return found, scriptPath, true
	}
	if lp, err := exec.LookPath("node.exe"); err == nil {
		return lp, scriptPath, true
	}
	return "", "", false
}
