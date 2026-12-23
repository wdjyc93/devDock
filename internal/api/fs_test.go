package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

func TestLocalFSEndpoints(t *testing.T) {
	root := t.TempDir()
	sub := filepath.Join(root, "docs")
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "hello.md"), []byte("# Hi\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".DS_Store"), []byte("junk"), 0644); err != nil {
		t.Fatal(err)
	}

	s := &Server{}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/fs/list", s.handleFSList)
	mux.HandleFunc("GET /api/v1/fs/file", s.handleFSReadFile)
	mux.HandleFunc("PUT /api/v1/fs/file", s.handleFSWriteFile)
	mux.HandleFunc("POST /api/v1/fs/create", s.handleFSCreate)
	mux.HandleFunc("POST /api/v1/fs/rename", s.handleFSRename)
	mux.HandleFunc("DELETE /api/v1/fs/entry", s.handleFSDelete)

	// 1. List root: folders first, .DS_Store hidden
	req := httptest.NewRequest(http.MethodGet, "/api/v1/fs/list?root="+url.QueryEscape(root), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("list failed: %d %s", rec.Code, rec.Body.String())
	}
	var listRes struct {
		Entries []LocalFSEntry `json:"entries"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listRes); err != nil {
		t.Fatal(err)
	}
	if len(listRes.Entries) != 2 || listRes.Entries[0].Name != "docs" || !listRes.Entries[0].IsDir || listRes.Entries[1].Name != "hello.md" {
		t.Fatalf("unexpected entries: %#v", listRes.Entries)
	}

	// 2. Reject traversal outside root
	reqEsc := httptest.NewRequest(http.MethodGet, "/api/v1/fs/file?root="+url.QueryEscape(root)+"&path="+url.QueryEscape("../etc/passwd"), nil)
	recEsc := httptest.NewRecorder()
	mux.ServeHTTP(recEsc, reqEsc)
	if recEsc.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on traversal, got %d", recEsc.Code)
	}

	// 3. Create file in subdir, write content, read back, rename, delete
	createBody, _ := json.Marshal(map[string]any{
		"root":        root,
		"parent_path": sub,
		"name":        "note.txt",
		"is_dir":      false,
	})
	recCreate := httptest.NewRecorder()
	mux.ServeHTTP(recCreate, httptest.NewRequest(http.MethodPost, "/api/v1/fs/create", bytes.NewReader(createBody)))
	if recCreate.Code != http.StatusOK {
		t.Fatalf("create failed: %d %s", recCreate.Code, recCreate.Body.String())
	}
	var created struct {
		Entry LocalFSEntry `json:"entry"`
	}
	_ = json.Unmarshal(recCreate.Body.Bytes(), &created)

	writeBody, _ := json.Marshal(map[string]any{
		"root":    root,
		"path":    created.Entry.Path,
		"content": "hello devdock",
	})
	recWrite := httptest.NewRecorder()
	mux.ServeHTTP(recWrite, httptest.NewRequest(http.MethodPut, "/api/v1/fs/file", bytes.NewReader(writeBody)))
	if recWrite.Code != http.StatusOK {
		t.Fatalf("write failed: %d %s", recWrite.Code, recWrite.Body.String())
	}

	recRead := httptest.NewRecorder()
	mux.ServeHTTP(recRead, httptest.NewRequest(http.MethodGet, "/api/v1/fs/file?root="+url.QueryEscape(root)+"&path="+url.QueryEscape(created.Entry.Path), nil))
	if recRead.Code != http.StatusOK {
		t.Fatalf("read failed: %d %s", recRead.Code, recRead.Body.String())
	}
	var readRes struct {
		Content string `json:"content"`
	}
	_ = json.Unmarshal(recRead.Body.Bytes(), &readRes)
	if readRes.Content != "hello devdock" {
		t.Fatalf("unexpected content: %q", readRes.Content)
	}

	renameBody, _ := json.Marshal(map[string]any{
		"root":     root,
		"path":     created.Entry.Path,
		"new_name": "renamed.txt",
	})
	recRename := httptest.NewRecorder()
	mux.ServeHTTP(recRename, httptest.NewRequest(http.MethodPost, "/api/v1/fs/rename", bytes.NewReader(renameBody)))
	if recRename.Code != http.StatusOK {
		t.Fatalf("rename failed: %d %s", recRename.Code, recRename.Body.String())
	}

	newPath := filepath.Join(sub, "renamed.txt")
	recDel := httptest.NewRecorder()
	mux.ServeHTTP(recDel, httptest.NewRequest(http.MethodDelete, "/api/v1/fs/entry?root="+url.QueryEscape(root)+"&path="+url.QueryEscape(newPath), nil))
	if recDel.Code != http.StatusOK {
		t.Fatalf("delete failed: %d %s", recDel.Code, recDel.Body.String())
	}
	if _, err := os.Stat(newPath); !os.IsNotExist(err) {
		t.Fatalf("expected file to be deleted")
	}
}
