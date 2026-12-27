package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"devdock/internal/config"
	"devdock/internal/storage"
	"devdock/internal/vault"
)

func TestDiaryFullLifecycleAndPrivacyLock(t *testing.T) {
	tmpDir := t.TempDir()
	cipher, err := vault.NewFromDir(tmpDir)
	if err != nil {
		t.Fatalf("new cipher: %v", err)
	}
	store, err := storage.Open(tmpDir, cipher)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	srv := NewServer(config.Config{DataDir: tmpDir, SessionToken: "tok"}, store, nil, nil, nil, nil, nil, nil, nil, nil, nil)
	handler := srv.Handler()

	doReq := func(method, path string, body any) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rdr)
		req.Header.Set("X-DevDock-Token", "tok")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// 1. Built-in templates seeded automatically
	rec := doReq(http.MethodGet, "/api/v1/diary/templates", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("templates status=%d body=%s", rec.Code, rec.Body.String())
	}
	var tplResp struct {
		Templates []storage.DiaryTemplate `json:"templates"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &tplResp)
	if len(tplResp.Templates) < 4 {
		t.Fatalf("expected >=4 seeded templates, got %d", len(tplResp.Templates))
	}

	// 2. Enable local Markdown mirror
	mirrorDir := filepath.Join(tmpDir, "md_mirror")
	rec = doReq(http.MethodPut, "/api/v1/diary/settings", map[string]any{
		"mirror_enabled": true,
		"mirror_dir":     mirrorDir,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("save settings failed: %d %s", rec.Code, rec.Body.String())
	}

	// 3. Upsert daily entries (2025-12-27 for On-This-Day, 2026-12-26 & 2026-12-27 for streak)
	for _, item := range []struct {
		date, title, content string
		tags                 []string
	}{
		{"2025-12-27", "去年今日复盘", "去年的愿望清单", []string{"年度"}},
		{"2026-12-26", "周六优化", "- [x] 优化 ES Mapping\n- [ ] 补单测", []string{"es", "性能"}},
		{"2026-12-27", "日记模块落地", "## 今日完成\n- [x] 完成数据库表设计\n- [ ] 完成前端联调\n\n排查订单慢查询。", []string{"#devdock", "复盘"}},
	} {
		r := doReq(http.MethodPut, "/api/v1/diary/entries/daily/"+item.date, map[string]any{
			"title":   item.title,
			"content": item.content,
			"mood":    "great",
			"tags":    item.tags,
		})
		if r.Code != http.StatusOK {
			t.Fatalf("upsert %s failed: %d %s", item.date, r.Code, r.Body.String())
		}
	}

	// Verify Markdown mirror file was created
	mirrorFile := filepath.Join(mirrorDir, "2026", "12", "2026-12-27.md")
	if raw, err := os.ReadFile(mirrorFile); err != nil || !strings.Contains(string(raw), "完成数据库表设计") {
		t.Fatalf("expected mirror file with content, err=%v", err)
	}

	// 4. Create quick moment and verify GET entry includes moment + on_this_day
	rec = doReq(http.MethodPost, "/api/v1/diary/moments", map[string]any{
		"entry_date":    "2026-12-27",
		"content":       "发现 FTS5 中文搜索要点",
		"source_module": "manual",
		"tags":          []string{"灵感"},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create moment failed: %d %s", rec.Code, rec.Body.String())
	}

	rec = doReq(http.MethodGet, "/api/v1/diary/entries/daily/2026-12-27", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get entry failed: %d", rec.Code)
	}
	var getResp struct {
		Exists    bool                        `json:"exists"`
		Entry     storage.DiaryEntry          `json:"entry"`
		Moments   []storage.DiaryMoment       `json:"moments"`
		OnThisDay []storage.DiaryEntrySummary `json:"on_this_day"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &getResp)
	if !getResp.Exists || getResp.Entry.TodoTotal != 2 || getResp.Entry.TodoDone != 1 {
		t.Fatalf("unexpected entry stats: %+v", getResp.Entry)
	}
	if len(getResp.Moments) != 1 || len(getResp.OnThisDay) != 1 {
		t.Fatalf("expected 1 moment & 1 on_this_day, got moments=%d otd=%d", len(getResp.Moments), len(getResp.OnThisDay))
	}

	// 5. Verify stats & streak
	rec = doReq(http.MethodGet, "/api/v1/diary/stats?today=2026-12-27", nil)
	var stats storage.DiaryStats
	_ = json.Unmarshal(rec.Body.Bytes(), &stats)
	if stats.CurrentStreak != 2 || stats.TotalDaily != 3 {
		t.Fatalf("unexpected stats: %+v", stats)
	}

	// 6. Privacy lock: cannot save private entry before configuring PIN
	rec = doReq(http.MethodPut, "/api/v1/diary/entries/daily/2026-12-24", map[string]any{
		"title":      "秘密计划",
		"content":    "高度机密内容XYZ",
		"is_private": true,
	})
	if rec.Code != http.StatusPreconditionRequired {
		t.Fatalf("expected 428 before lock setup, got %d", rec.Code)
	}

	// Setup PIN
	rec = doReq(http.MethodPost, "/api/v1/diary/lock/setup", map[string]any{
		"new_pin":         "2468",
		"timeout_minutes": 15,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("lock setup failed: %d %s", rec.Code, rec.Body.String())
	}

	// Save private entry while unlocked
	rec = doReq(http.MethodPut, "/api/v1/diary/entries/daily/2026-12-24", map[string]any{
		"title":      "秘密计划",
		"content":    "高度机密内容XYZ",
		"is_private": true,
		"tags":       []string{"私密"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("save private entry failed: %d %s", rec.Code, rec.Body.String())
	}

	// Ensure private entry was NOT written to plaintext mirror
	if _, err := os.Stat(filepath.Join(mirrorDir, "2026", "12", "2026-12-24.md")); !os.IsNotExist(err) {
		t.Fatalf("private diary must not exist in plaintext mirror")
	}

	// Search must NEVER match private content
	rec = doReq(http.MethodGet, "/api/v1/diary/entries?q=高度机密内容XYZ", nil)
	var listResp struct {
		Entries []storage.DiaryEntrySummary `json:"entries"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listResp)
	if len(listResp.Entries) != 0 {
		t.Fatalf("private content leaked into search results: %+v", listResp.Entries)
	}

	// Weekly AI source must exclude private entries
	rec = doReq(http.MethodGet, "/api/v1/diary/weekly-source?week=2026-W52", nil)
	if strings.Contains(rec.Body.String(), "高度机密内容XYZ") {
		t.Fatalf("private diary leaked into weekly-source")
	}

	// Lock session -> GET private entry must return locked=true & empty content
	_ = doReq(http.MethodPost, "/api/v1/diary/lock/lock", nil)
	rec = doReq(http.MethodGet, "/api/v1/diary/entries/daily/2026-12-24", nil)
	var lockedResp struct {
		Entry storage.DiaryEntry `json:"entry"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &lockedResp)
	if !lockedResp.Entry.Locked || lockedResp.Entry.Content != "" {
		t.Fatalf("expected locked private entry, got %+v", lockedResp.Entry)
	}

	// Wrong PIN rejected
	rec = doReq(http.MethodPost, "/api/v1/diary/lock/unlock", map[string]any{"pin": "0000"})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong PIN, got %d", rec.Code)
	}

	// Correct PIN unlocks & decrypts
	rec = doReq(http.MethodPost, "/api/v1/diary/lock/unlock", map[string]any{"pin": "2468"})
	if rec.Code != http.StatusOK {
		t.Fatalf("unlock failed: %d", rec.Code)
	}
	rec = doReq(http.MethodGet, "/api/v1/diary/entries/daily/2026-12-24", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &lockedResp)
	if lockedResp.Entry.Locked || lockedResp.Entry.Content != "高度机密内容XYZ" {
		t.Fatalf("expected decrypted private content, got %+v", lockedResp.Entry)
	}

	// Change PIN -> re-encrypts private entries
	rec = doReq(http.MethodPost, "/api/v1/diary/lock/setup", map[string]any{
		"current_pin":     "2468",
		"new_pin":         "9999",
		"timeout_minutes": 10,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("change PIN failed: %d %s", rec.Code, rec.Body.String())
	}
	_ = doReq(http.MethodPost, "/api/v1/diary/lock/lock", nil)
	_ = doReq(http.MethodPost, "/api/v1/diary/lock/unlock", map[string]any{"pin": "9999"})
	rec = doReq(http.MethodGet, "/api/v1/diary/entries/daily/2026-12-24", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &lockedResp)
	if lockedResp.Entry.Content != "高度机密内容XYZ" {
		t.Fatalf("re-encrypted private content mismatch: %+v", lockedResp.Entry)
	}

	// 7. Image asset upload & retrieval (1x1 transparent PNG)
	tinyPNG, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(tinyPNG)
	rec = doReq(http.MethodPost, "/api/v1/diary/assets", map[string]any{"data_url": dataURL})
	if rec.Code != http.StatusCreated {
		t.Fatalf("upload asset failed: %d %s", rec.Code, rec.Body.String())
	}
	var assetResp struct {
		URL string `json:"url"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &assetResp)
	imgRec := doReq(http.MethodGet, assetResp.URL, nil)
	if imgRec.Code != http.StatusOK || !strings.HasPrefix(imgRec.Header().Get("Content-Type"), "image/png") {
		t.Fatalf("fetch asset failed: %d ct=%s", imgRec.Code, imgRec.Header().Get("Content-Type"))
	}

	// 8. ZIP export works
	rec = doReq(http.MethodPost, "/api/v1/diary/export", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "/api/v1/export/download/") {
		t.Fatalf("export zip failed: %d %s", rec.Code, rec.Body.String())
	}
}
