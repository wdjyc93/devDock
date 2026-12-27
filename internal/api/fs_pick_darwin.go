//go:build darwin

package api

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
)

func pickLocalFolder(ctx context.Context, initialDir string) (path string, canceled bool, unsupported bool, err error) {
	script := `POSIX path of (choose folder with prompt "选择要在编辑器中打开的文件夹")`
	if initialDir != "" {
		escaped := strings.ReplaceAll(initialDir, `\`, `\\`)
		escaped = strings.ReplaceAll(escaped, `"`, `\"`)
		script = fmt.Sprintf(`POSIX path of (choose folder with prompt "选择要在编辑器中打开的文件夹" default location (POSIX file "%s"))`, escaped)
	}
	cmd := exec.CommandContext(ctx, "osascript", "-e", script)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	if runErr != nil {
		errText := strings.TrimSpace(stderr.String())
		if strings.Contains(errText, "(-128)") || strings.Contains(strings.ToLower(errText), "user canceled") {
			return "", true, false, nil
		}
		if errText == "" {
			errText = runErr.Error()
		}
		return "", false, false, fmt.Errorf("打开文件夹选择器失败: %s", errText)
	}
	picked := strings.TrimSpace(stdout.String())
	if picked == "" {
		return "", true, false, nil
	}
	return picked, false, false, nil
}

func revealLocalPath(ctx context.Context, targetPath string) error {
	return exec.CommandContext(ctx, "open", "-R", targetPath).Run()
}

func openLocalPath(ctx context.Context, targetPath string) error {
	return exec.CommandContext(ctx, "open", targetPath).Run()
}
