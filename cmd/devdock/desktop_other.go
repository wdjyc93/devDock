//go:build !windows

package main

import "log"

func runDesktopUI(_ string, _ string, _ string, _ bool, _ []string, doneCh <-chan struct{}, _ func()) {
	<-doneCh
}

func showFatalStartupError(format string, args ...any) {
	log.Fatalf(format, args...)
}
