//go:build !darwin && !windows

package api

import (
	"context"
	"errors"
)

func pickLocalFolder(_ context.Context, _ string) (path string, canceled bool, unsupported bool, err error) {
	return "", false, true, nil
}

func revealLocalPath(_ context.Context, _ string) error {
	return errors.New("当前系统暂不支持在文件管理器中定位")
}

func openLocalPath(_ context.Context, _ string) error {
	return errors.New("当前系统暂不支持调用系统默认应用打开")
}
