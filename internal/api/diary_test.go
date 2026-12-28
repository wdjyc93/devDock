package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"devdock/internal/ai"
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

func TestDiaryEnrichedWorkContextGitAndPrivacyGuard(t *testing.T) {
	tmpDir := t.TempDir()
	cipher, err := vault.NewFromDir(tmpDir)
	if err != nil {
		t.Fatalf("cipher: %v", err)
	}
	store, err := storage.Open(tmpDir, cipher)
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	defer store.Close()

	aiSvc := ai.NewService(tmpDir)
	defer aiSvc.Close()

	srv := NewServer(config.Config{DataDir: tmpDir, SessionToken: "tok"}, store, nil, nil, nil, nil, nil, nil, nil, aiSvc, nil)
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

	// Create a local temp git repo with a commit dated today
	today := time.Now().Format("2006-01-02")
	wsRoot := filepath.Join(tmpDir, "workspace")
	repoDir := filepath.Join(wsRoot, "demo-service")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		t.Fatalf("mkdir repo: %v", err)
	}
	runGit := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-C", repoDir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	runGit("init")
	runGit("config", "user.name", "Tester Dev")
	runGit("config", "user.email", "tester@example.com")
	_ = os.WriteFile(filepath.Join(repoDir, "main.go"), []byte("package main\n"), 0o644)
	runGit("add", "main.go")
	runGit("commit", "-m", "feat: optimize invoice amount calculation")

	// Save diary settings pointing at workspace parent dir (tests recursive depth<=2 discovery)
	rec := doReq(http.MethodPut, "/api/v1/diary/settings", map[string]any{
		"auto_summary_enabled": true,
		"auto_summary_time":    "18:30",
		"git_repos":            []string{wsRoot},
		"git_author":           "tester@example.com",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("save settings failed: %d %s", rec.Code, rec.Body.String())
	}

	// Verify GET settings returns saved AI/Git fields cleanly
	rec = doReq(http.MethodGet, "/api/v1/diary/settings", nil)
	var cfgResp struct {
		AutoSummaryEnabled bool     `json:"auto_summary_enabled"`
		AutoSummaryTime    string   `json:"auto_summary_time"`
		GitRepos           []string `json:"git_repos"`
		GitAuthor          string   `json:"git_author"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &cfgResp)
	if !cfgResp.AutoSummaryEnabled || cfgResp.AutoSummaryTime != "18:30" || len(cfgResp.GitRepos) != 1 || cfgResp.GitAuthor != "tester@example.com" {
		t.Fatalf("unexpected settings response: %+v", cfgResp)
	}

	// Add a moment containing a secret token + add SQL & self-summarize audit logs
	_, _ = store.CreateDiaryMoment(storage.DiaryMomentInput{
		EntryDate: today,
		Content:   "完成会话存档部署 CURRENT_CORP_ID: ww636f4890519cc7a5 服务名 sharkcloud-sessionarchive",
		Meta:      map[string]any{"category": "deploy", "done": true},
	})
	proj, _ := store.CreateProject("core", "")
	env, _ := store.CreateEnvironment(proj.ID, "Prod", "prod", "#ef4444", true)
	conn, _ := store.CreateConnection(storage.ConnectionInput{
		EnvID:  env.ID,
		Type:   "mysql",
		Name:   "泛微",
		Config: storage.ConnectionConfig{Host: "127.0.0.1", Port: 3306},
	})
	store.AppendAudit(storage.AuditLog{
		EnvID:        env.ID,
		ConnectionID: conn.ID,
		Module:       "sql",
		Action:       "execute",
		Summary:      "SELECT * FROM ecology.workflow_requestbase r JOIN ecology.formtable_main_82 m ON r.id = m.id",
		Status:       "ok",
	})
	// This self-audit must be excluded from work-context so summarizing doesn't trigger "new materials"
	store.AppendAudit(storage.AuditLog{
		Module:  "ai",
		Action:  "diary_summarize",
		Summary: "agy 自动总结",
		Status:  "ok",
	})

	rec = doReq(http.MethodGet, "/api/v1/diary/work-context?date="+today, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("work-context failed: %d %s", rec.Code, rec.Body.String())
	}
	var ctxResp storage.DiaryWorkContext
	_ = json.Unmarshal(rec.Body.Bytes(), &ctxResp)
	if ctxResp.GitTotal != 1 || len(ctxResp.GitItems) != 1 || ctxResp.GitItems[0].Repo != "demo-service" {
		t.Fatalf("expected 1 git commit from demo-service, got %+v", ctxResp.GitItems)
	}
	if ctxResp.AuditTotal != 1 {
		t.Fatalf("expected audit_total=1 (excluding diary_summarize), got %d", ctxResp.AuditTotal)
	}
	if ctxResp.MaterialCount != 3 || ctxResp.SourceFingerprint == "" {
		t.Fatalf("expected material_count=3 and non-empty fingerprint, got count=%d fp=%q", ctxResp.MaterialCount, ctxResp.SourceFingerprint)
	}
	if strings.Contains(ctxResp.PromptBlock, "ww636f4890519cc7a5") {
		t.Fatalf("expected CURRENT_CORP_ID to be redacted in prompt_block: %s", ctxResp.PromptBlock)
	}
	if !strings.Contains(ctxResp.PromptBlock, "泛微（Prod）SQL") || !strings.Contains(ctxResp.PromptBlock, "ecology.workflow_requestbase") {
		t.Fatalf("expected aggregated SQL group & table in prompt_block: %s", ctxResp.PromptBlock)
	}

	// Privacy guard: ai-summarize must block private entries with 403
	_ = doReq(http.MethodPost, "/api/v1/diary/lock/setup", map[string]any{"new_pin": "1234", "timeout_minutes": 15})
	_ = doReq(http.MethodPut, "/api/v1/diary/entries/daily/"+today, map[string]any{
		"title":      "私密篇",
		"content":    "机密内容",
		"is_private": true,
	})
	rec = doReq(http.MethodPost, "/api/v1/diary/ai-summarize", map[string]any{
		"scope_type": "daily",
		"scope_key":  today,
		"mode":       "generate",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for private entry ai-summarize, got %d body=%s", rec.Code, rec.Body.String())
	}

	// Verify markdown fence & checkbox stripper
	if got := stripMarkdownOuterFence("```markdown\n## 今日完成\n- [x] 测试已完成\n- [ ] 待跟进项\n```"); got != "## 今日完成\n- 测试已完成\n- 待跟进项" {
		t.Fatalf("stripMarkdownOuterFence got %q", got)
	}
}
