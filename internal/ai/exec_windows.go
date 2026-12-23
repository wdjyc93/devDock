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

func readWindowsRegistryEnvMap() map[string]string {
	envMap := make(map[string]string)
	for _, src := range []struct {
		root registry.Key
		sub  string
	}{
		{registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`},
		{registry.CURRENT_USER, `Environment`},
		{registry.CURRENT_USER, `Volatile Environment`},
	} {
		k, err := registry.OpenKey(src.root, src.sub, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		names, rerr := k.ReadValueNames(0)
		if rerr == nil {
			for _, name := range names {
				if val, _, gerr := k.GetStringValue(name); gerr == nil && val != "" {
					if expanded, eerr := registry.ExpandString(val); eerr == nil && expanded != "" {
						val = expanded
					}
					envMap[strings.ToUpper(name)] = val
				}
			}
		}
		_ = k.Close()
	}
	return envMap
}

func expandWithRegistryEnv(raw string, regEnv map[string]string) string {
	expanded, _ := registry.ExpandString(raw)
	if expanded == "" {
		expanded = raw
	}
	if !strings.Contains(expanded, "%") || len(regEnv) == 0 {
		return expanded
	}
	return winEnvVarRe.ReplaceAllStringFunc(expanded, func(match string) string {
		key := strings.ToUpper(match[1 : len(match)-1])
		if val, ok := regEnv[key]; ok && val != "" {
			return val
		}
		if val := os.Getenv(match[1 : len(match)-1]); val != "" {
			return val
		}
		return match
	})
}

func platformSearchPaths(home string) []string {
	var out []string
	regEnv := readWindowsRegistryEnvMap()
	getEnvOrReg := func(key string) string {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
		return strings.TrimSpace(regEnv[strings.ToUpper(key)])
	}

	if home == "" {
		home = getEnvOrReg("USERPROFILE")
	}
	localApp := getEnvOrReg("LOCALAPPDATA")
	appData := getEnvOrReg("APPDATA")
	programFiles := getEnvOrReg("ProgramFiles")
	if programFiles == "" {
		programFiles = `C:\Program Files`
	}
	programW6432 := getEnvOrReg("ProgramW6432")
	programFilesX86 := getEnvOrReg("ProgramFiles(x86)")

	// Official Antigravity CLI (`agy.exe`) default Windows install location first.
	if localApp != "" {
		out = append(out,
			filepath.Join(localApp, "agy", "bin"),
			filepath.Join(localApp, "agy"),
		)
	} else if home != "" {
		out = append(out,
			filepath.Join(home, "AppData", "Local", "agy", "bin"),
			filepath.Join(home, "AppData", "Local", "agy"),
		)
	}

	if home != "" {
		out = append(out,
			filepath.Join(home, ".agy", "bin"),
			filepath.Join(home, ".agy"),
			filepath.Join(home, ".gemini", "bin"),
			filepath.Join(home, ".gemini", "antigravity", "bin"),
			filepath.Join(home, ".gemini", "antigravity-cli", "bin"),
			filepath.Join(home, ".antigravity", "bin"),
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, "bin"),
			filepath.Join(home, ".claude", "local"),
			filepath.Join(home, ".cargo", "bin"),
			filepath.Join(home, ".bun", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, "scoop", "shims"),
			filepath.Join(home, "AppData", "Roaming", "npm"),
			filepath.Join(home, "AppData", "Local", "Programs", "agy", "bin"),
			filepath.Join(home, "AppData", "Local", "Programs", "agy"),
			filepath.Join(home, "AppData", "Local", "Programs", "Antigravity", "bin"),
			filepath.Join(home, "AppData", "Local", "Programs", "Antigravity"),
			filepath.Join(home, "AppData", "Local", "Programs", "Ollama"),
		)
	}
	if scoop := getEnvOrReg("SCOOP"); scoop != "" {
		out = append(out, filepath.Join(scoop, "shims"))
	}
	if localApp != "" {
		out = append(out,
			filepath.Join(localApp, "antigravity-cli", "bin"),
			filepath.Join(localApp, "Programs", "agy", "bin"),
			filepath.Join(localApp, "Programs", "agy"),
			filepath.Join(localApp, "Programs", "Antigravity", "bin"),
			filepath.Join(localApp, "Programs", "Antigravity"),
			filepath.Join(localApp, "Programs", "Antigravity", "resources", "app", "bin"),
			filepath.Join(localApp, "Programs", "Antigravity", "resources", "bin"),
			filepath.Join(localApp, "Antigravity", "bin"),
			filepath.Join(localApp, "Programs", "claude"),
			filepath.Join(localApp, "AnthropicClaude"),
			filepath.Join(localApp, "Programs", "Ollama"),
			filepath.Join(localApp, "pnpm"),
			filepath.Join(localApp, "Volta", "bin"),
			filepath.Join(localApp, "Microsoft", "WinGet", "Links"),
			filepath.Join(localApp, "Microsoft", "WindowsApps"),
		)
		for _, pkgPattern := range []string{"*agy*", "*Antigravity*", "*Claude*", "*Codex*", "*Gemini*", "*Ollama*"} {
			if pkgs, err := filepath.Glob(filepath.Join(localApp, "Microsoft", "WinGet", "Packages", pkgPattern)); err == nil {
				for _, pkgDir := range pkgs {
					out = append(out, pkgDir, filepath.Join(pkgDir, "bin"))
				}
			}
		}
	}
	if appData != "" {
		out = append(out,
			filepath.Join(appData, "npm"),
			filepath.Join(appData, "agy", "bin"),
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
	if pnpmHome := getEnvOrReg("PNPM_HOME"); pnpmHome != "" {
		out = append(out, pnpmHome)
	}
	if nvmSymlink := getEnvOrReg("NVM_SYMLINK"); nvmSymlink != "" {
		out = append(out, nvmSymlink)
	}
	if choco := getEnvOrReg("ChocolateyInstall"); choco != "" {
		out = append(out, filepath.Join(choco, "bin"))
	} else {
		out = append(out, `C:\ProgramData\chocolatey\bin`)
	}
	out = append(out,
		filepath.Join(programFiles, "agy", "bin"),
		filepath.Join(programFiles, "agy"),
		filepath.Join(programFiles, "Antigravity", "bin"),
		filepath.Join(programFiles, "Antigravity"),
		filepath.Join(programFiles, "Ollama"),
		filepath.Join(programFiles, "nodejs"),
	)
	if programW6432 != "" {
		out = append(out,
			filepath.Join(programW6432, "agy", "bin"),
			filepath.Join(programW6432, "Antigravity", "bin"),
		)
	}
	if programFilesX86 != "" {
		out = append(out,
			filepath.Join(programFilesX86, "agy", "bin"),
			filepath.Join(programFilesX86, "Antigravity", "bin"),
		)
	}

	// Check Windows App Paths registrations for supported CLIs.
	for _, exeName := range []string{"agy.exe", "claude.exe", "codex.exe", "gemini.exe", "ollama.exe"} {
		for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
			sub := `Software\Microsoft\Windows\CurrentVersion\App Paths\` + exeName
			if k, err := registry.OpenKey(root, sub, registry.QUERY_VALUE); err == nil {
				if val, _, gerr := k.GetStringValue(""); gerr == nil && val != "" {
					cleanVal := strings.Trim(strings.TrimSpace(expandWithRegistryEnv(val, regEnv)), "\"")
					if cleanVal != "" {
						out = append(out, filepath.Dir(cleanVal))
					}
				}
				if pval, _, gerr := k.GetStringValue("Path"); gerr == nil && pval != "" {
					for _, p := range filepath.SplitList(expandWithRegistryEnv(pval, regEnv)) {
						if trimmed := strings.Trim(strings.TrimSpace(p), "\""); trimmed != "" {
							out = append(out, trimmed)
						}
					}
				}
				_ = k.Close()
			}
		}
	}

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
				expanded := expandWithRegistryEnv(rawPath, regEnv)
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
