package api

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"devdock/internal/ai"
)

const (
	aiFSOverviewMaxItems = 120
	aiFSListMaxItems     = 150
	aiFSReadMaxBytes     = 24 * 1024
	aiFSDefaultLines     = 500
	aiFSSearchMaxFiles   = 400
	aiFSSearchMaxMatches = 40
	aiFSSearchMaxBytes   = 12 * 1024
)

var aiFSSkipDirs = map[string]bool{
	".git":         true,
	"node_modules": true,
	"__pycache__":  true,
	".next":        true,
	".venv":        true,
	"venv":         true,
	"dist":         true,
}

func formatHumanBytes(n int64) string {
	switch {
	case n >= 1024*1024:
		return fmt.Sprintf("%.1f MB", float64(n)/(1024*1024))
	case n >= 1024:
		return fmt.Sprintf("%.1f KB", float64(n)/1024)
	default:
		return fmt.Sprintf("%d B", n)
	}
}

// buildWorkspaceFSOverview creates a compact depth<=2 listing of the opened editor folder
// so the AI immediately knows available files without burning an extra round.
func buildWorkspaceFSOverview(resolvedRoot string) string {
	var lines []string
	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if len(lines) >= aiFSOverviewMaxItems || depth > 2 {
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		sort.Slice(entries, func(i, j int) bool {
			di, dj := entries[i].IsDir(), entries[j].IsDir()
			if di != dj {
				return di
			}
			return strings.ToLower(entries[i].Name()) < strings.ToLower(entries[j].Name())
		})
		for _, de := range entries {
			if len(lines) >= aiFSOverviewMaxItems {
				return
			}
			name := de.Name()
			if name == ".DS_Store" {
				continue
			}
			if de.IsDir() && aiFSSkipDirs[name] {
				continue
			}
			full := filepath.Join(dir, name)
			rel, relErr := filepath.Rel(resolvedRoot, full)
			if relErr != nil {
				continue
			}
			relSlash := filepath.ToSlash(rel)
			if de.IsDir() {
				lines = append(lines, "- [DIR] "+relSlash+"/")
				if depth < 2 {
					walk(full, depth+1)
				}
			} else {
				sizeStr := ""
				if info, infoErr := de.Info(); infoErr == nil {
					sizeStr = " (" + formatHumanBytes(info.Size()) + ")"
				}
				lines = append(lines, "- "+relSlash+sizeStr)
			}
		}
	}
	walk(resolvedRoot, 1)

	var b strings.Builder
	b.WriteString(fmt.Sprintf("已打开本地工作区目录：%s（共展示前 %d 项，可使用 `devdock_query` 的 `fs_action` 深入列举/搜索/读取任意文件内容）\n", resolvedRoot, len(lines)))
	if len(lines) == 0 {
		b.WriteString("(当前目录为空)\n")
	} else {
		b.WriteString(strings.Join(lines, "\n"))
		b.WriteByte('\n')
	}
	return b.String()
}

func fsQueryDisplayLabel(spec ai.DevDockQuerySpec) string {
	action := strings.ToLower(strings.TrimSpace(spec.FSAction))
	target := strings.TrimSpace(spec.Path)
	if target == "" {
		target = "."
	}
	switch action {
	case "list":
		return truncateString("列举目录 "+target, 84)
	case "read":
		if spec.StartLine > 0 || spec.EndLine > 0 {
			end := spec.EndLine
			if end <= 0 {
				end = spec.StartLine + aiFSDefaultLines - 1
			}
			return truncateString(fmt.Sprintf("读取文件 %s (L%d-%d)", target, max(1, spec.StartLine), end), 84)
		}
		return truncateString("读取文件 "+target, 84)
	case "search":
		return truncateString(fmt.Sprintf("搜索工作区 \"%s\"", spec.Keyword), 84)
	default:
		return truncateString("工作区只读操作 "+target, 84)
	}
}

func (s *Server) executeAIWorkspaceFSQuery(ctx context.Context, workspaceRoot string, spec ai.DevDockQuerySpec) (string, string, error) {
	resolvedRoot, err := resolveRootDir(workspaceRoot)
	if err != nil {
		return "", "", fmt.Errorf("工作区目录不可用：%w", err)
	}

	action := strings.ToLower(strings.TrimSpace(spec.FSAction))
	switch action {
	case "list":
		targetDir, err := resolveExistingInRoot(resolvedRoot, spec.Path)
		if err != nil {
			return "", "", err
		}
		info, err := os.Stat(targetDir)
		if err != nil {
			return "", "", err
		}
		if !info.IsDir() {
			return "", "", errors.New("目标路径不是目录，请改用 fs_action:\"read\"")
		}
		dirEntries, err := os.ReadDir(targetDir)
		if err != nil {
			return "", "", err
		}
		sort.Slice(dirEntries, func(i, j int) bool {
			di, dj := dirEntries[i].IsDir(), dirEntries[j].IsDir()
			if di != dj {
				return di
			}
			return strings.ToLower(dirEntries[i].Name()) < strings.ToLower(dirEntries[j].Name())
		})
		relDir, _ := filepath.Rel(resolvedRoot, targetDir)
		if relDir == "" || relDir == "." {
			relDir = "."
		} else {
			relDir = filepath.ToSlash(relDir)
		}
		var b strings.Builder
		b.WriteString(fmt.Sprintf("目录 `%s`（共 %d 项）：\n", relDir, len(dirEntries)))
		shown := 0
		for _, de := range dirEntries {
			if de.Name() == ".DS_Store" {
				continue
			}
			if shown >= aiFSListMaxItems {
				b.WriteString(fmt.Sprintf("...(其余 %d 项已省略)\n", len(dirEntries)-shown))
				break
			}
			if de.IsDir() {
				b.WriteString("- [DIR] " + de.Name() + "/\n")
			} else {
				sizeStr := ""
				if fi, fiErr := de.Info(); fiErr == nil {
					sizeStr = " (" + formatHumanBytes(fi.Size()) + ")"
				}
				b.WriteString("- " + de.Name() + sizeStr + "\n")
			}
			shown++
		}
		if shown == 0 {
			b.WriteString("(空目录)\n")
		}
		return b.String(), fmt.Sprintf("%d 项", shown), nil

	case "read":
		if strings.TrimSpace(spec.Path) == "" {
			return "", "", errors.New("read 操作必须指定相对文件路径 path")
		}
		targetFile, err := resolveExistingInRoot(resolvedRoot, spec.Path)
		if err != nil {
			return "", "", err
		}
		info, err := os.Stat(targetFile)
		if err != nil {
			return "", "", err
		}
		if info.IsDir() {
			return "", "", errors.New("目标是一个目录，请改用 fs_action:\"list\"")
		}
		if _, isImg := isRasterImageExt(info.Name()); isImg {
			return "", "", errors.New("目标为图片文件，暂不支持以纯文本方式读取")
		}
		if info.Size() > maxLocalEditorFileBytes {
			return "", "", fmt.Errorf("文件大小 %s 超过 30 MB 限制", formatHumanBytes(info.Size()))
		}
		data, err := os.ReadFile(targetFile)
		if err != nil {
			return "", "", err
		}
		sampleLen := len(data)
		if sampleLen > 8192 {
			sampleLen = 8192
		}
		if bytes.IndexByte(data[:sampleLen], 0) >= 0 || !utf8.Valid(data) {
			return "", "", errors.New("目标为二进制或非 UTF-8 文件，无法作为文本读取")
		}

		allLines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
		totalLines := len(allLines)
		startLine := spec.StartLine
		if startLine <= 0 {
			startLine = 1
		}
		if startLine > totalLines {
			startLine = totalLines
		}
		endLine := spec.EndLine
		if endLine <= 0 {
			endLine = startLine + aiFSDefaultLines - 1
		}
		if endLine > totalLines {
			endLine = totalLines
		}
		if endLine < startLine {
			endLine = startLine
		}

		var snippet strings.Builder
		actualEnd := startLine - 1
		for ln := startLine; ln <= endLine; ln++ {
			lineText := allLines[ln-1]
			formattedLine := fmt.Sprintf("%4d | %s\n", ln, lineText)
			if snippet.Len()+len(formattedLine) > aiFSReadMaxBytes && ln > startLine {
				break
			}
			snippet.WriteString(formattedLine)
			actualEnd = ln
		}

		relFile, _ := filepath.Rel(resolvedRoot, targetFile)
		relSlash := filepath.ToSlash(relFile)
		var out strings.Builder
		out.WriteString(fmt.Sprintf("文件 `%s`（共 %d 行，%s，当前显示第 %d-%d 行）：\n",
			relSlash, totalLines, formatHumanBytes(info.Size()), startLine, actualEnd))
		out.WriteString("```text\n")
		out.WriteString(truncateUTF8BytesLocal(snippet.String(), aiFSReadMaxBytes))
		if !strings.HasSuffix(snippet.String(), "\n") {
			out.WriteByte('\n')
		}
		out.WriteString("```\n")
		if actualEnd < totalLines {
			out.WriteString(fmt.Sprintf("（提示：文件尚未读完，如需继续读取请传入 `\"start_line\": %d`）\n", actualEnd+1))
		}
		return out.String(), fmt.Sprintf("L%d-%d / %d 行", startLine, actualEnd, totalLines), nil

	case "search":
		kw := strings.TrimSpace(spec.Keyword)
		if kw == "" {
			return "", "", errors.New("search 操作必须提供 keyword")
		}
		searchRoot, err := resolveExistingInRoot(resolvedRoot, spec.Path)
		if err != nil {
			return "", "", err
		}
		kwLower := strings.ToLower(kw)
		var matches []string
		filesScanned := 0
		stopErr := errors.New("stop")

		_ = filepath.WalkDir(searchRoot, func(path string, d fs.DirEntry, walkErr error) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if walkErr != nil {
				return nil
			}
			name := d.Name()
			if d.IsDir() {
				if path != searchRoot && aiFSSkipDirs[name] {
					return filepath.SkipDir
				}
				return nil
			}
			if name == ".DS_Store" {
				return nil
			}
			if _, isImg := isRasterImageExt(name); isImg {
				return nil
			}
			if filesScanned >= aiFSSearchMaxFiles || len(matches) >= aiFSSearchMaxMatches {
				return stopErr
			}
			info, infoErr := d.Info()
			if infoErr != nil || info.Size() > 5*1024*1024 {
				return nil
			}
			filesScanned++
			f, openErr := os.Open(path)
			if openErr != nil {
				return nil
			}
			defer f.Close()

			rel, relErr := filepath.Rel(resolvedRoot, path)
			if relErr != nil {
				return nil
			}
			relSlash := filepath.ToSlash(rel)

			scanner := bufio.NewScanner(f)
			scanner.Buffer(make([]byte, 16*1024), 512*1024)
			lineNo := 0
			for scanner.Scan() {
				lineNo++
				lineBytes := scanner.Bytes()
				if lineNo == 1 && bytes.IndexByte(lineBytes, 0) >= 0 {
					return nil
				}
				lineStr := string(lineBytes)
				if strings.Contains(strings.ToLower(lineStr), kwLower) {
					matches = append(matches, fmt.Sprintf("- %s:%d: %s", relSlash, lineNo, truncateString(strings.TrimSpace(lineStr), 140)))
					if len(matches) >= aiFSSearchMaxMatches {
						return stopErr
					}
				}
			}
			return nil
		})

		var out strings.Builder
		out.WriteString(fmt.Sprintf("工作区搜索 `%s`（扫描 %d 个文件，命中 %d 处）：\n", kw, filesScanned, len(matches)))
		if len(matches) == 0 {
			out.WriteString("(未找到匹配行)\n")
		} else {
			out.WriteString(truncateUTF8BytesLocal(strings.Join(matches, "\n"), aiFSSearchMaxBytes))
			out.WriteByte('\n')
		}
		return out.String(), fmt.Sprintf("命中 %d 处", len(matches)), nil

	default:
		return "", "", fmt.Errorf("不支持的工作区文件操作: %s（仅支持 list / read / search）", spec.FSAction)
	}
}
