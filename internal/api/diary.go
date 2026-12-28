package api

import (
	"archive/zip"
	"bytes"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"devdock/internal/storage"
	"devdock/internal/vault"
)

const (
	diaryLockProvider       = "diary_lock"
	diarySettingsProvider   = "diary_settings"
	diaryLockVerifierPlain  = "devdock-diary-lock-v1"
	diaryLockPBKDF2Iter     = 210000
	diaryDefaultLockMinutes = 15
	maxDiaryImageBytes      = 10 << 20 // 10MB
)

type diaryLockConfig struct {
	SaltB64        string `json:"salt_b64"`
	VerifierB64    string `json:"verifier_b64"`
	TimeoutMinutes int    `json:"timeout_minutes"`
}

type diarySettingsConfig struct {
	MirrorEnabled      bool     `json:"mirror_enabled"`
	MirrorDir          string   `json:"mirror_dir"`
	AutoSummaryEnabled *bool    `json:"auto_summary_enabled,omitempty"`
	AutoSummaryTime    string   `json:"auto_summary_time,omitempty"` // HH:MM, default 18:00
	GitRepos           []string `json:"git_repos,omitempty"`
	GitAuthor          string   `json:"git_author,omitempty"`
}

func (c diarySettingsConfig) effectiveAutoSummaryEnabled() bool {
	if c.AutoSummaryEnabled == nil {
		return true
	}
	return *c.AutoSummaryEnabled
}

func (c diarySettingsConfig) effectiveAutoSummaryTime() string {
	t := strings.TrimSpace(c.AutoSummaryTime)
	if len(t) == 5 && t[2] == ':' {
		if h, err1 := strconv.Atoi(t[:2]); err1 == nil && h >= 0 && h <= 23 {
			if m, err2 := strconv.Atoi(t[3:]); err2 == nil && m >= 0 && m <= 59 {
				return t
			}
		}
	}
	return "18:00"
}

type diaryLockSession struct {
	mu        sync.Mutex
	cipher    *vault.Cipher
	expiresAt time.Time
}

func (l *diaryLockSession) getCipher() *vault.Cipher {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.cipher == nil {
		return nil
	}
	if !l.expiresAt.IsZero() && time.Now().After(l.expiresAt) {
		l.cipher = nil
		l.expiresAt = time.Time{}
		return nil
	}
	return l.cipher
}

func (l *diaryLockSession) setCipher(c *vault.Cipher, ttl time.Duration) time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.cipher = c
	if ttl <= 0 {
		ttl = diaryDefaultLockMinutes * time.Minute
	}
	l.expiresAt = time.Now().UTC().Add(ttl)
	return l.expiresAt
}

func (l *diaryLockSession) touch(ttl time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.cipher == nil {
		return
	}
	if !l.expiresAt.IsZero() && time.Now().After(l.expiresAt) {
		l.cipher = nil
		l.expiresAt = time.Time{}
		return
	}
	if ttl <= 0 {
		ttl = diaryDefaultLockMinutes * time.Minute
	}
	l.expiresAt = time.Now().UTC().Add(ttl)
}

func (l *diaryLockSession) lock() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.cipher = nil
	l.expiresAt = time.Time{}
}

func (l *diaryLockSession) status() (unlocked bool, expiresAt string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.cipher == nil {
		return false, ""
	}
	if !l.expiresAt.IsZero() && time.Now().After(l.expiresAt) {
		l.cipher = nil
		l.expiresAt = time.Time{}
		return false, ""
	}
	return true, l.expiresAt.Format(time.RFC3339)
}

func deriveDiaryCipher(pin string, salt []byte) (*vault.Cipher, error) {
	key, err := pbkdf2.Key(sha256.New, pin, salt, diaryLockPBKDF2Iter, 32)
	if err != nil {
		return nil, err
	}
	return vault.New(key)
}

func (s *Server) loadDiaryLockConfig() (diaryLockConfig, bool, error) {
	var cfg diaryLockConfig
	exists, _, err := s.store.GetIntegration(diaryLockProvider, &cfg, nil)
	if err != nil {
		return diaryLockConfig{}, false, err
	}
	if !exists || cfg.SaltB64 == "" || cfg.VerifierB64 == "" {
		return diaryLockConfig{TimeoutMinutes: diaryDefaultLockMinutes}, false, nil
	}
	if cfg.TimeoutMinutes <= 0 {
		cfg.TimeoutMinutes = diaryDefaultLockMinutes
	}
	return cfg, true, nil
}

func (s *Server) loadDiarySettings() diarySettingsConfig {
	var cfg diarySettingsConfig
	exists, _, err := s.store.GetIntegration(diarySettingsProvider, &cfg, nil)
	if err != nil || !exists {
		return diarySettingsConfig{
			MirrorEnabled: false,
			MirrorDir:     filepath.Join(s.store.DataDir(), "diary"),
		}
	}
	if strings.TrimSpace(cfg.MirrorDir) == "" {
		cfg.MirrorDir = filepath.Join(s.store.DataDir(), "diary")
	}
	return cfg
}

func (s *Server) activeDiaryCipher() *vault.Cipher {
	c := s.diaryLock.getCipher()
	if c != nil {
		if cfg, ok, err := s.loadDiaryLockConfig(); err == nil && ok {
			s.diaryLock.touch(time.Duration(cfg.TimeoutMinutes) * time.Minute)
		}
	}
	return c
}

// --- Markdown Mirror Helpers ---

func diaryMirrorRelPath(scopeType, scopeKey string) string {
	switch scopeType {
	case "weekly":
		return filepath.Join("weekly", scopeKey+".md")
	case "monthly":
		return filepath.Join("monthly", scopeKey+".md")
	default:
		// daily: YYYY-MM-DD -> YYYY/MM/YYYY-MM-DD.md
		if len(scopeKey) >= 7 {
			return filepath.Join(scopeKey[:4], scopeKey[5:7], scopeKey+".md")
		}
		return scopeKey + ".md"
	}
}

func formatDiaryMarkdownFile(e storage.DiaryEntry, moments []storage.DiaryMoment) string {
	var b strings.Builder
	b.WriteString("---\n")
	b.WriteString(fmt.Sprintf("id: %q\n", e.ID))
	b.WriteString(fmt.Sprintf("type: %s\n", e.ScopeType))
	b.WriteString(fmt.Sprintf("key: %s\n", e.ScopeKey))
	b.WriteString(fmt.Sprintf("date: %s\n", e.EntryDate))
	if e.Title != "" {
		b.WriteString(fmt.Sprintf("title: %q\n", e.Title))
	}
	if e.Mood != "" {
		b.WriteString(fmt.Sprintf("mood: %q\n", e.Mood))
	}
	if e.Weather != "" {
		b.WriteString(fmt.Sprintf("weather: %q\n", e.Weather))
	}
	if e.ProjectID != "" {
		b.WriteString(fmt.Sprintf("project_id: %q\n", e.ProjectID))
	}
	if e.Pinned {
		b.WriteString("pinned: true\n")
	}
	if len(e.Tags) > 0 {
		quoted := make([]string, len(e.Tags))
		for i, t := range e.Tags {
			quoted[i] = fmt.Sprintf("%q", t)
		}
		b.WriteString("tags: [" + strings.Join(quoted, ", ") + "]\n")
	}
	b.WriteString(fmt.Sprintf("updated_at: %s\n", e.UpdatedAt.Format(time.RFC3339)))
	b.WriteString("---\n\n")

	if e.Title != "" {
		b.WriteString("# " + e.Title + "\n\n")
	}
	b.WriteString(strings.TrimRight(e.Content, "\n"))
	b.WriteString("\n")

	if len(moments) > 0 {
		b.WriteString("\n## 闪念时间轴\n\n")
		for _, m := range moments {
			ts := m.CreatedAt.In(time.Local).Format("15:04")
			b.WriteString(fmt.Sprintf("- **%s** `%s` %s\n", ts, m.SourceModule, m.Content))
		}
	}
	return b.String()
}

func (s *Server) syncSingleEntryMirror(e storage.DiaryEntry) {
	cfg := s.loadDiarySettings()
	if !cfg.MirrorEnabled || strings.TrimSpace(cfg.MirrorDir) == "" {
		return
	}
	rootDir, err := expandUserPath(cfg.MirrorDir)
	if err != nil {
		return
	}
	target := filepath.Join(rootDir, diaryMirrorRelPath(e.ScopeType, e.ScopeKey))
	if e.IsPrivate {
		// Never keep plaintext mirror of a private entry on disk.
		_ = os.Remove(target)
		return
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return
	}
	var moments []storage.DiaryMoment
	if e.ScopeType == "daily" {
		moments, _ = s.store.ListDiaryMoments(e.EntryDate)
	}
	md := formatDiaryMarkdownFile(e, moments)
	_ = os.WriteFile(target, []byte(md), 0o600)
}

func (s *Server) removeSingleEntryMirror(scopeType, scopeKey string) {
	cfg := s.loadDiarySettings()
	if !cfg.MirrorEnabled || strings.TrimSpace(cfg.MirrorDir) == "" {
		return
	}
	rootDir, err := expandUserPath(cfg.MirrorDir)
	if err != nil {
		return
	}
	_ = os.Remove(filepath.Join(rootDir, diaryMirrorRelPath(scopeType, scopeKey)))
}

// --- Entry Endpoints ---

func (s *Server) handleDiaryListEntries(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))
	filter := storage.DiaryListFilter{
		Query:      q.Get("q"),
		Tag:        q.Get("tag"),
		Mood:       q.Get("mood"),
		ProjectID:  q.Get("project_id"),
		ScopeType:  q.Get("scope_type"),
		PinnedOnly: q.Get("pinned") == "1" || q.Get("pinned") == "true",
		FromDate:   q.Get("from"),
		ToDate:     q.Get("to"),
		Limit:      limit,
		Offset:     offset,
	}
	unlocked := s.activeDiaryCipher() != nil
	items, err := s.store.ListDiaryEntries(filter, unlocked)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": items})
}

func (s *Server) handleDiaryGetEntry(w http.ResponseWriter, r *http.Request) {
	scopeType := r.PathValue("scopeType")
	scopeKey := r.PathValue("scopeKey")
	st, sk, derivedDate, err := storage.ValidateDiaryScope(scopeType, scopeKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	cipher := s.activeDiaryCipher()
	entry, exists, err := s.store.GetDiaryEntry(st, sk, cipher)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	moments := []storage.DiaryMoment{}
	onThisDay := []storage.DiaryEntrySummary{}
	if st == "daily" {
		if list, mErr := s.store.ListDiaryMoments(derivedDate); mErr == nil {
			moments = list
		}
		if otd, oErr := s.store.GetDiaryOnThisDay(derivedDate, cipher != nil); oErr == nil {
			onThisDay = otd
		}
	}
	if !exists {
		writeJSON(w, http.StatusOK, map[string]any{
			"exists":      false,
			"scope_type":  st,
			"scope_key":   sk,
			"entry_date":  derivedDate,
			"moments":     moments,
			"on_this_day": onThisDay,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"exists":      true,
		"entry":       entry,
		"moments":     moments,
		"on_this_day": onThisDay,
	})
}

func (s *Server) handleDiaryUpsertEntry(w http.ResponseWriter, r *http.Request) {
	scopeType := r.PathValue("scopeType")
	scopeKey := r.PathValue("scopeKey")
	var in storage.DiaryEntryUpsertInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid diary entry payload")
		return
	}
	in.ScopeType = scopeType
	in.ScopeKey = scopeKey

	if in.IsPrivate {
		_, configured, err := s.loadDiaryLockConfig()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if !configured {
			writeError(w, http.StatusPreconditionRequired, "请先设置日记私密锁密码，再将日记标记为私密")
			return
		}
	}

	cipher := s.activeDiaryCipher()
	entry, err := s.store.UpsertDiaryEntry(in, cipher)
	if errors.Is(err, storage.ErrDiaryLocked) {
		writeError(w, http.StatusLocked, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.syncSingleEntryMirror(entry)
	writeJSON(w, http.StatusOK, entry)
}

func (s *Server) handleDiaryDeleteEntry(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	deleted, err := s.store.DeleteDiaryEntry(id)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "日记不存在")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.removeSingleEntryMirror(deleted.ScopeType, deleted.ScopeKey)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Calendar, Stats, Tags, On-This-Day ---

func (s *Server) handleDiaryCalendar(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	fromDate := strings.TrimSpace(q.Get("from"))
	toDate := strings.TrimSpace(q.Get("to"))
	if fromDate == "" || toDate == "" {
		now := time.Now()
		year, _ := strconv.Atoi(q.Get("year"))
		month, _ := strconv.Atoi(q.Get("month"))
		if year < 1970 || year > 2100 {
			year = now.Year()
		}
		if month < 1 || month > 12 {
			month = int(now.Month())
		}
		first := time.Date(year, time.Month(month), 1, 0, 0, 0, 0, time.Local)
		last := first.AddDate(0, 1, -1)
		fromDate = first.Format("2006-01-02")
		toDate = last.Format("2006-01-02")
	}
	days, err := s.store.GetDiaryCalendar(fromDate, toDate)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"from": fromDate,
		"to":   toDate,
		"days": days,
	})
}

func (s *Server) handleDiaryStats(w http.ResponseWriter, r *http.Request) {
	today := strings.TrimSpace(r.URL.Query().Get("today"))
	if today == "" {
		today = time.Now().Format("2006-01-02")
	}
	stats, err := s.store.GetDiaryStats(today)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (s *Server) handleDiaryTags(w http.ResponseWriter, r *http.Request) {
	tags, err := s.store.ListDiaryTags()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tags": tags})
}

// --- Moments Endpoints ---

func (s *Server) handleDiaryListMoments(w http.ResponseWriter, r *http.Request) {
	dateStr := strings.TrimSpace(r.URL.Query().Get("date"))
	if dateStr == "" {
		dateStr = time.Now().Format("2006-01-02")
	}
	list, err := s.store.ListDiaryMoments(dateStr)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"moments": list})
}

func (s *Server) handleDiaryCreateMoment(w http.ResponseWriter, r *http.Request) {
	var in storage.DiaryMomentInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid moment payload")
		return
	}
	m, err := s.store.CreateDiaryMoment(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// If daily entry exists and is mirrored, keep mirror fresh
	if entry, ok, err := s.store.GetDiaryEntry("daily", m.EntryDate, nil); err == nil && ok && !entry.IsPrivate {
		s.syncSingleEntryMirror(entry)
	}
	writeJSON(w, http.StatusCreated, m)
}

func (s *Server) handleDiaryUpdateMoment(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Content string         `json:"content"`
		Tags    []string       `json:"tags"`
		Meta    map[string]any `json:"meta"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid moment payload")
		return
	}
	m, err := s.store.UpdateDiaryMoment(id, body.Content, body.Tags, body.Meta)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "闪念不存在")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, m)
}

func (s *Server) handleDiaryDeleteMoment(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteDiaryMoment(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Templates Endpoints ---

func (s *Server) handleDiaryListTemplates(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListDiaryTemplates()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"templates": list})
}

func (s *Server) handleDiarySaveTemplate(w http.ResponseWriter, r *http.Request) {
	var in storage.DiaryTemplateInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid template payload")
		return
	}
	tpl, err := s.store.SaveDiaryTemplate(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, tpl)
}

func (s *Server) handleDiaryDeleteTemplate(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteDiaryTemplate(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Work Context & Weekly Digest Endpoints (Privacy-safe for AI) ---

func (s *Server) handleDiaryWorkContext(w http.ResponseWriter, r *http.Request) {
	dateStr := strings.TrimSpace(r.URL.Query().Get("date"))
	if dateStr == "" {
		dateStr = time.Now().Format("2006-01-02")
	}
	ctxData, err := s.buildEnrichedDiaryWorkContext(r.Context(), dateStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, ctxData)
}

func (s *Server) handleDiaryWeeklySource(w http.ResponseWriter, r *http.Request) {
	weekKey := strings.TrimSpace(r.URL.Query().Get("week"))
	if weekKey == "" {
		y, wk := time.Now().ISOWeek()
		weekKey = fmt.Sprintf("%04d-W%02d", y, wk)
	}
	_, sk, mondayStr, err := storage.ValidateDiaryScope("weekly", weekKey)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	mon, _ := time.Parse("2006-01-02", mondayStr)
	sunStr := mon.AddDate(0, 0, 6).Format("2006-01-02")

	// Strictly non-private entries only
	entries, err := s.store.ListPlaintextDiaryEntries("daily", mondayStr, sunStr)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	var b strings.Builder
	b.WriteString(fmt.Sprintf("周报周期：%s（%s ~ %s），共 %d 篇公开日记（私密日记已自动排除）\n", sk, mondayStr, sunStr, len(entries)))
	for _, e := range entries {
		b.WriteString(fmt.Sprintf("\n### %s %s\n", e.EntryDate, e.Title))
		if len(e.Tags) > 0 {
			b.WriteString("标签：" + strings.Join(e.Tags, ", ") + "\n")
		}
		b.WriteString(strings.TrimSpace(e.Content) + "\n")
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"week_key":    sk,
		"from":        mondayStr,
		"to":          sunStr,
		"entry_count": len(entries),
		"prompt_text": strings.TrimSpace(b.String()),
	})
}

// --- Privacy Lock Endpoints ---

func (s *Server) handleDiaryLockStatus(w http.ResponseWriter, r *http.Request) {
	cfg, configured, err := s.loadDiaryLockConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	unlocked, expiresAt := s.diaryLock.status()
	writeJSON(w, http.StatusOK, map[string]any{
		"configured":      configured,
		"unlocked":        unlocked,
		"expires_at":      expiresAt,
		"timeout_minutes": cfg.TimeoutMinutes,
	})
}

func (s *Server) handleDiaryLockSetup(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CurrentPIN     string `json:"current_pin"`
		NewPIN         string `json:"new_pin"`
		TimeoutMinutes int    `json:"timeout_minutes"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid lock setup payload")
		return
	}
	newPIN := strings.TrimSpace(body.NewPIN)
	if len(newPIN) < 4 || len(newPIN) > 64 {
		writeError(w, http.StatusBadRequest, "私密锁密码长度需为 4~64 位")
		return
	}
	timeout := body.TimeoutMinutes
	if timeout < 1 || timeout > 240 {
		timeout = diaryDefaultLockMinutes
	}

	existingCfg, configured, err := s.loadDiaryLockConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	var oldCipher *vault.Cipher
	if configured {
		curPIN := strings.TrimSpace(body.CurrentPIN)
		if curPIN == "" {
			writeError(w, http.StatusBadRequest, "修改密码时需提供当前私密锁密码")
			return
		}
		oldSalt, err := base64.StdEncoding.DecodeString(existingCfg.SaltB64)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "锁配置损坏")
			return
		}
		oldVerifier, err := base64.StdEncoding.DecodeString(existingCfg.VerifierB64)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "锁配置损坏")
			return
		}
		oldCipher, err = deriveDiaryCipher(curPIN, oldSalt)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		plain, err := oldCipher.Decrypt(oldVerifier)
		if err != nil || string(plain) != diaryLockVerifierPlain {
			writeError(w, http.StatusUnauthorized, "当前私密锁密码不正确")
			return
		}
	}

	newSalt := make([]byte, 16)
	if _, err := io.ReadFull(rand.Reader, newSalt); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	newCipher, err := deriveDiaryCipher(newPIN, newSalt)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	verifier, err := newCipher.Encrypt([]byte(diaryLockVerifierPlain))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	reencrypted := 0
	if configured && oldCipher != nil {
		n, err := s.store.ReencryptAllPrivateDiaries(oldCipher, newCipher)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "重加密私密日记失败: "+err.Error())
			return
		}
		reencrypted = n
	}

	newCfg := diaryLockConfig{
		SaltB64:        base64.StdEncoding.EncodeToString(newSalt),
		VerifierB64:    base64.StdEncoding.EncodeToString(verifier),
		TimeoutMinutes: timeout,
	}
	if err := s.store.SaveIntegration(diaryLockProvider, newCfg, nil); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	exp := s.diaryLock.setCipher(newCipher, time.Duration(timeout)*time.Minute)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"configured":      true,
		"unlocked":        true,
		"expires_at":      exp.Format(time.RFC3339),
		"timeout_minutes": timeout,
		"reencrypted":     reencrypted,
	})
}

func (s *Server) handleDiaryLockUnlock(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PIN string `json:"pin"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid unlock payload")
		return
	}
	cfg, configured, err := s.loadDiaryLockConfig()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !configured {
		writeError(w, http.StatusPreconditionRequired, "尚未设置日记私密锁密码")
		return
	}
	salt, err := base64.StdEncoding.DecodeString(cfg.SaltB64)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "锁配置损坏")
		return
	}
	verifier, err := base64.StdEncoding.DecodeString(cfg.VerifierB64)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "锁配置损坏")
		return
	}
	c, err := deriveDiaryCipher(strings.TrimSpace(body.PIN), salt)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	plain, err := c.Decrypt(verifier)
	if err != nil || string(plain) != diaryLockVerifierPlain {
		writeError(w, http.StatusUnauthorized, "私密锁密码不正确")
		return
	}
	exp := s.diaryLock.setCipher(c, time.Duration(cfg.TimeoutMinutes)*time.Minute)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"unlocked":        true,
		"expires_at":      exp.Format(time.RFC3339),
		"timeout_minutes": cfg.TimeoutMinutes,
	})
}

func (s *Server) handleDiaryLockLock(w http.ResponseWriter, r *http.Request) {
	s.diaryLock.lock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "unlocked": false})
}

// --- Settings, Markdown Mirror & ZIP Export ---

func (s *Server) handleDiaryGetSettings(w http.ResponseWriter, r *http.Request) {
	cfg := s.loadDiarySettings()
	lockCfg, lockConfigured, _ := s.loadDiaryLockConfig()
	unlocked, expiresAt := s.diaryLock.status()
	repos := cfg.GitRepos
	if repos == nil {
		repos = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mirror_enabled":       cfg.MirrorEnabled,
		"mirror_dir":           cfg.MirrorDir,
		"auto_summary_enabled": cfg.effectiveAutoSummaryEnabled(),
		"auto_summary_time":    cfg.effectiveAutoSummaryTime(),
		"git_repos":            repos,
		"git_author":           strings.TrimSpace(cfg.GitAuthor),
		"lock_configured":      lockConfigured,
		"lock_unlocked":        unlocked,
		"lock_expires_at":      expiresAt,
		"timeout_minutes":      lockCfg.TimeoutMinutes,
	})
}

func (s *Server) handleDiarySaveSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		MirrorEnabled      *bool     `json:"mirror_enabled"`
		MirrorDir          *string   `json:"mirror_dir"`
		AutoSummaryEnabled *bool     `json:"auto_summary_enabled"`
		AutoSummaryTime    *string   `json:"auto_summary_time"`
		GitRepos           *[]string `json:"git_repos"`
		GitAuthor          *string   `json:"git_author"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid settings payload")
		return
	}
	cfg := s.loadDiarySettings()
	if body.MirrorEnabled != nil {
		cfg.MirrorEnabled = *body.MirrorEnabled
	}
	if body.MirrorDir != nil {
		dir := strings.TrimSpace(*body.MirrorDir)
		if dir == "" {
			dir = filepath.Join(s.store.DataDir(), "diary")
		}
		cfg.MirrorDir = dir
	}
	if body.AutoSummaryEnabled != nil {
		v := *body.AutoSummaryEnabled
		cfg.AutoSummaryEnabled = &v
	}
	if body.AutoSummaryTime != nil {
		cfg.AutoSummaryTime = strings.TrimSpace(*body.AutoSummaryTime)
	}
	if body.GitRepos != nil {
		cleaned := make([]string, 0, len(*body.GitRepos))
		seen := make(map[string]bool)
		for _, p := range *body.GitRepos {
			p = strings.TrimSpace(p)
			if p == "" || seen[p] {
				continue
			}
			seen[p] = true
			cleaned = append(cleaned, p)
		}
		cfg.GitRepos = cleaned
	}
	if body.GitAuthor != nil {
		cfg.GitAuthor = strings.TrimSpace(*body.GitAuthor)
	}
	if err := s.store.SaveIntegration(diarySettingsProvider, cfg, nil); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	synced := 0
	if cfg.MirrorEnabled && body.MirrorEnabled != nil {
		if n, err := s.syncAllPlaintextMirrors(cfg.MirrorDir); err == nil {
			synced = n
		}
	}
	repos := cfg.GitRepos
	if repos == nil {
		repos = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                   true,
		"mirror_enabled":       cfg.MirrorEnabled,
		"mirror_dir":           cfg.MirrorDir,
		"auto_summary_enabled": cfg.effectiveAutoSummaryEnabled(),
		"auto_summary_time":    cfg.effectiveAutoSummaryTime(),
		"git_repos":            repos,
		"git_author":           cfg.GitAuthor,
		"synced_count":         synced,
	})
}

func (s *Server) syncAllPlaintextMirrors(rawDir string) (int, error) {
	rootDir, err := expandUserPath(rawDir)
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(rootDir, 0o700); err != nil {
		return 0, err
	}
	entries, err := s.store.ListPlaintextDiaryEntries("all", "", "")
	if err != nil {
		return 0, err
	}
	count := 0
	for _, e := range entries {
		target := filepath.Join(rootDir, diaryMirrorRelPath(e.ScopeType, e.ScopeKey))
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			continue
		}
		var moments []storage.DiaryMoment
		if e.ScopeType == "daily" {
			moments, _ = s.store.ListDiaryMoments(e.EntryDate)
		}
		if err := os.WriteFile(target, []byte(formatDiaryMarkdownFile(e, moments)), 0o600); err == nil {
			count++
		}
	}
	return count, nil
}

func (s *Server) handleDiarySyncMirror(w http.ResponseWriter, r *http.Request) {
	cfg := s.loadDiarySettings()
	n, err := s.syncAllPlaintextMirrors(cfg.MirrorDir)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"mirror_dir":   cfg.MirrorDir,
		"synced_count": n,
	})
}

func (s *Server) handleDiaryExportZIP(w http.ResponseWriter, r *http.Request) {
	entries, err := s.store.ListPlaintextDiaryEntries("all", "", "")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, e := range entries {
		var moments []storage.DiaryMoment
		if e.ScopeType == "daily" {
			moments, _ = s.store.ListDiaryMoments(e.EntryDate)
		}
		rel := filepath.ToSlash(diaryMirrorRelPath(e.ScopeType, e.ScopeKey))
		fw, err := zw.Create(rel)
		if err != nil {
			continue
		}
		_, _ = fw.Write([]byte(formatDiaryMarkdownFile(e, moments)))
	}

	// Include local diary assets if present
	assetsRoot := filepath.Join(s.store.DataDir(), "diary", "assets")
	_ = filepath.Walk(assetsRoot, func(path string, info os.FileInfo, walkErr error) error {
		if walkErr != nil || info == nil || info.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(filepath.Join(s.store.DataDir(), "diary"), path)
		if err != nil {
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		if fw, err := zw.Create(filepath.ToSlash(rel)); err == nil {
			_, _ = fw.Write(raw)
		}
		return nil
	})
	_ = zw.Close()

	filename := fmt.Sprintf("devdock-diary-%s.zip", time.Now().Format("20060102"))
	savedName, dlURL := storeExportItem(filename, "application/zip", buf.Bytes())
	writeJSON(w, http.StatusOK, map[string]any{
		"filename":     savedName,
		"download_url": dlURL,
		"entry_count":  len(entries),
		"size_bytes":   buf.Len(),
	})
}

// --- Image Assets Upload & Serving ---

var (
	reAssetYM   = regexp.MustCompile(`^\d{4}-\d{2}$`)
	reAssetFile = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)
)

func extForImageMime(mimeType string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png":
		return ".png", true
	case "image/jpeg", "image/jpg":
		return ".jpg", true
	case "image/webp":
		return ".webp", true
	case "image/gif":
		return ".gif", true
	default:
		return "", false
	}
}

func (s *Server) handleDiaryUploadAsset(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxDiaryImageBytes+256*1024)
	var (
		data     []byte
		mimeType string
	)
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(maxDiaryImageBytes); err != nil {
			writeError(w, http.StatusBadRequest, "图片超过 10MB 限制或格式错误")
			return
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			writeError(w, http.StatusBadRequest, "缺少 file 字段")
			return
		}
		defer file.Close()
		raw, err := io.ReadAll(io.LimitReader(file, maxDiaryImageBytes+1))
		if err != nil || len(raw) > maxDiaryImageBytes {
			writeError(w, http.StatusBadRequest, "图片体积不能超过 10MB")
			return
		}
		data = raw
		mimeType = header.Header.Get("Content-Type")
		if mimeType == "" {
			mimeType = http.DetectContentType(data)
		}
	} else {
		var body struct {
			DataURL string `json:"data_url"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || !strings.HasPrefix(body.DataURL, "data:") {
			writeError(w, http.StatusBadRequest, "请提供有效的图片 data_url 或 multipart 上传")
			return
		}
		comma := strings.Index(body.DataURL, ",")
		if comma < 0 {
			writeError(w, http.StatusBadRequest, "无效的 data_url 格式")
			return
		}
		meta := body.DataURL[5:comma]
		semi := strings.Index(meta, ";")
		if semi > 0 {
			mimeType = meta[:semi]
		} else {
			mimeType = meta
		}
		decoded, err := base64.StdEncoding.DecodeString(body.DataURL[comma+1:])
		if err != nil || len(decoded) == 0 || len(decoded) > maxDiaryImageBytes {
			writeError(w, http.StatusBadRequest, "图片解码失败或超过 10MB")
			return
		}
		data = decoded
	}

	detected := http.DetectContentType(data)
	ext, ok := extForImageMime(mimeType)
	if !ok {
		ext, ok = extForImageMime(detected)
	}
	if !ok {
		writeError(w, http.StatusBadRequest, "仅支持 PNG / JPEG / WebP / GIF 图片")
		return
	}

	ym := time.Now().Format("2006-01")
	randBuf := make([]byte, 8)
	_, _ = rand.Read(randBuf)
	filename := fmt.Sprintf("img_%s_%s%s", time.Now().Format("20060102_150405"), hex.EncodeToString(randBuf[:4]), ext)

	dir := filepath.Join(s.store.DataDir(), "diary", "assets", ym)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	fullPath := filepath.Join(dir, filename)
	if err := os.WriteFile(fullPath, data, 0o600); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"url":      fmt.Sprintf("/api/v1/diary/assets/%s/%s", ym, filename),
		"rel_path": fmt.Sprintf("assets/%s/%s", ym, filename),
		"size":     len(data),
	})
}

func (s *Server) handleDiaryGetAsset(w http.ResponseWriter, r *http.Request) {
	ym := r.PathValue("ym")
	filename := r.PathValue("filename")
	if !reAssetYM.MatchString(ym) || !reAssetFile.MatchString(filename) || strings.Contains(filename, "..") {
		writeError(w, http.StatusBadRequest, "invalid asset path")
		return
	}
	fullPath := filepath.Join(s.store.DataDir(), "diary", "assets", ym, filename)
	raw, err := os.ReadFile(fullPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "asset not found")
		return
	}
	ct := http.DetectContentType(raw)
	if strings.HasSuffix(strings.ToLower(filename), ".webp") {
		ct = "image/webp"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}
