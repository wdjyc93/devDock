//go:build !windows

package ai

import (
	"context"
	"os/exec"
)

func platformSearchPaths(_ string) []string {
	return nil
}

func execPlatformCLI(ctx context.Context, binPath string, args ...string) *exec.Cmd {
	return exec.CommandContext(ctx, binPath, args...)
}
