//go:build !windows

package api

import (
	"context"
	"errors"
)

func getWindowsShortcutsStatus(_ context.Context) (ShortcutsStatus, error) {
	return ShortcutsStatus{Supported: false}, nil
}

func createWindowsShortcuts(_ context.Context, _, _ bool) (ShortcutsStatus, error) {
	return ShortcutsStatus{Supported: false}, errors.New("仅 Windows 客户端支持快捷方式管理")
}

func removeWindowsShortcuts(_ context.Context, _, _ bool) (ShortcutsStatus, error) {
	return ShortcutsStatus{Supported: false}, errors.New("仅 Windows 客户端支持快捷方式管理")
}
