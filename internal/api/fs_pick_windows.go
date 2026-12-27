//go:build windows

package api

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
)

func pickLocalFolder(ctx context.Context, initialDir string) (path string, canceled bool, unsupported bool, err error) {
	escapedInit := strings.ReplaceAll(initialDir, `'`, `''`)
	psScript := fmt.Sprintf(`
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = '选择要在编辑器中打开的文件夹'
$dlg.ShowNewFolderButton = $true
if ('%s' -ne '') { $dlg.SelectedPath = '%s' }
$res = $dlg.ShowDialog()
if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }
`, escapedInit, escapedInit)
	cmd := exec.CommandContext(ctx, "powershell", "-NoProfile", "-STA", "-Command", psScript)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if runErr := cmd.Run(); runErr != nil {
		errText := strings.TrimSpace(stderr.String())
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
	return exec.CommandContext(ctx, "explorer.exe", "/select,"+targetPath).Run()
}

func openLocalPath(ctx context.Context, targetPath string) error {
	return exec.CommandContext(ctx, "rundll32.exe", "url.dll,FileProtocolHandler", targetPath).Run()
}
