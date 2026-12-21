//go:build !windows

package api

import "os/exec"

func hideExecWindow(_ *exec.Cmd) {}
