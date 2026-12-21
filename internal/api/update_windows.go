//go:build windows

package api

import (
	"os/exec"
	"syscall"
)

func hideExecWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}

func detachUpdaterProcess(cmd *exec.Cmd) {
	hideExecWindow(cmd)
}
