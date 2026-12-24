package api

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"devdock/internal/ai"
)

func TestExecuteAIWorkspaceFSQuery(t *testing.T) {
	root := t.TempDir()
	sub := filepath.Join(root, "周报")
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sub, "2026-12-23.md"), []byte("# 昨日总结\n- 完成文件夹资源管理器\n- 修复全屏白条\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "bin.dat"), []byte{0x00, 0x01, 0x02}, 0644); err != nil {
		t.Fatal(err)
	}

	overview := buildWorkspaceFSOverview(root)
	if !strings.Contains(overview, "周报/") || !strings.Contains(overview, "2026-12-23.md") {
		t.Fatalf("unexpected overview:\n%s", overview)
	}

	s := &Server{}
	ctx := context.Background()

	// 1. list subdir
	outList, _, err := s.executeAIWorkspaceFSQuery(ctx, root, ai.DevDockQuerySpec{
		FSAction: "list",
		Path:     "周报",
	})
	if err != nil {
		t.Fatalf("list failed: %v", err)
	}
	if !strings.Contains(outList, "2026-12-23.md") {
		t.Fatalf("expected file in list output: %s", outList)
	}

	// 2. read file
	outRead, _, err := s.executeAIWorkspaceFSQuery(ctx, root, ai.DevDockQuerySpec{
		FSAction:  "read",
		Path:      "周报/2026-12-23.md",
		StartLine: 1,
		EndLine:   2,
	})
	if err != nil {
		t.Fatalf("read failed: %v", err)
	}
	if !strings.Contains(outRead, "完成文件夹资源管理器") || !strings.Contains(outRead, "共 4 行") {
		t.Fatalf("unexpected read output:\n%s", outRead)
	}

	// 3. search keyword
	outSearch, _, err := s.executeAIWorkspaceFSQuery(ctx, root, ai.DevDockQuerySpec{
		FSAction: "search",
		Keyword:  "全屏白条",
	})
	if err != nil {
		t.Fatalf("search failed: %v", err)
	}
	if !strings.Contains(outSearch, "周报/2026-12-23.md:3:") {
		t.Fatalf("unexpected search output:\n%s", outSearch)
	}

	// 4. block traversal outside workspace root
	if _, _, err := s.executeAIWorkspaceFSQuery(ctx, root, ai.DevDockQuerySpec{
		FSAction: "read",
		Path:     "../etc/passwd",
	}); err == nil {
		t.Fatalf("expected traversal error")
	}

	// 5. reject binary file read
	if _, _, err := s.executeAIWorkspaceFSQuery(ctx, root, ai.DevDockQuerySpec{
		FSAction: "read",
		Path:     "bin.dat",
	}); err == nil {
		t.Fatalf("expected binary file rejection")
	}
}
