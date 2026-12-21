//go:build !windows

package api

import (
	"os/exec"
	"syscall"
)

func hideExecWindow(_ *exec.Cmd) {}

func detachUpdaterProcess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}
