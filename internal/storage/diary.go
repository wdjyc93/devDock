package storage

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"devdock/internal/vault"
)

var ErrDiaryLocked = errors.New("私密日记已锁定，请先解锁后再访问或保存")

type DiaryEntry struct {
	ID        string    `json:"id"`
	ScopeType string    `json:"scope_type"` // daily | weekly | monthly
	ScopeKey  string    `json:"scope_key"`  // YYYY-MM-DD | YYYY-WNN | YYYY-MM
	EntryDate string    `json:"entry_date"` // YYYY-MM-DD
	Title     string    `json:"title"`
	Content   string    `json:"content"`
	IsPrivate bool      `json:"is_private"`
	Locked    bool      `json:"locked"`
	Mood      string    `json:"mood"`
	Weather   string    `json:"weather"`
	ProjectID string    `json:"project_id"`
	Pinned    bool      `json:"pinned"`
	Tags      []string  `json:"tags"`
	WordCount int       `json:"word_count"`
	TodoTotal int       `json:"todo_total"`
	TodoDone  int       `json:"todo_done"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type DiaryEntrySummary struct {
	ID          string    `json:"id"`
	ScopeType   string    `json:"scope_type"`
	ScopeKey    string    `json:"scope_key"`
	EntryDate   string    `json:"entry_date"`
	Title       string    `json:"title"`
	Excerpt     string    `json:"excerpt"`
	IsPrivate   bool      `json:"is_private"`
	Locked      bool      `json:"locked"`
	Mood        string    `json:"mood"`
	Weather     string    `json:"weather"`
	ProjectID   string    `json:"project_id"`
	Pinned      bool      `json:"pinned"`
	Tags        []string  `json:"tags"`
	WordCount   int       `json:"word_count"`
	TodoTotal   int       `json:"todo_total"`
	TodoDone    int       `json:"todo_done"`
	MomentCount int       `json:"moment_count"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type DiaryEntryUpsertInput struct {
	ScopeType string   `json:"scope_type"`
	ScopeKey  string   `json:"scope_key"`
	EntryDate string   `json:"entry_date"`
	Title     string   `json:"title"`
	Content   string   `json:"content"`
	IsPrivate bool     `json:"is_private"`
	Mood      string   `json:"mood"`
	Weather   string   `json:"weather"`
	ProjectID string   `json:"project_id"`
	Pinned    bool     `json:"pinned"`
	Tags      []string `json:"tags"`
}

type DiaryListFilter struct {
	Query      string
	Tag        string
	Mood       string
	ProjectID  string
	ScopeType  string
	PinnedOnly bool
	FromDate   string
	ToDate     string
	Limit      int
	Offset     int
}

type DiaryMoment struct {
	ID           string         `json:"id"`
	EntryDate    string         `json:"entry_date"`
	Content      string         `json:"content"`
	Tags         []string       `json:"tags"`
	SourceModule string         `json:"source_module"` // manual | sql | es | http | ssh | ai
	Meta         map[string]any `json:"meta,omitempty"`
	CreatedAt    time.Time      `json:"created_at"`
	UpdatedAt    time.Time      `json:"updated_at"`
}

type DiaryMomentInput struct {
	EntryDate    string         `json:"entry_date"`
	Content      string         `json:"content"`
	Tags         []string       `json:"tags"`
	SourceModule string         `json:"source_module"`
	Meta         map[string]any `json:"meta,omitempty"`
}

type DiaryTemplate struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	ScopeType   string    `json:"scope_type"`
	Description string    `json:"description"`
	Content     string    `json:"content"`
	IsBuiltin   bool      `json:"is_builtin"`
	SortOrder   int       `json:"sort_order"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type DiaryTemplateInput struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	ScopeType   string `json:"scope_type"`
	Description string `json:"description"`
	Content     string `json:"content"`
}

type DiaryTagStat struct {
	Tag   string `json:"tag"`
	Count int    `json:"count"`
}

type DiaryCalendarDay struct {
	Date        string `json:"date"`
	HasEntry    bool   `json:"has_entry"`
	IsPrivate   bool   `json:"is_private"`
	Mood        string `json:"mood,omitempty"`
	WordCount   int    `json:"word_count"`
	TodoTotal   int    `json:"todo_total"`
	TodoDone    int    `json:"todo_done"`
	MomentCount int    `json:"moment_count"`
	Level       int    `json:"level"` // 0..4 heatmap intensity
}

type DiaryStats struct {
	TotalEntries  int                `json:"total_entries"`
	TotalDaily    int                `json:"total_daily"`
	TotalWeekly   int                `json:"total_weekly"`
	TotalMoments  int                `json:"total_moments"`
	TotalWords    int                `json:"total_words"`
	MonthEntries  int                `json:"month_entries"`
	CurrentStreak int                `json:"current_streak"`
	LongestStreak int                `json:"longest_streak"`
	Heatmap       []DiaryCalendarDay `json:"heatmap"`
}

type DiaryWorkAuditItem struct {
	Time           string `json:"time"`
	Module         string `json:"module"`
	Action         string `json:"action"`
	ConnectionName string `json:"connection_name,omitempty"`
	EnvName        string `json:"env_name,omitempty"`
	Summary        string `json:"summary"`
	Status         string `json:"status"`
	DurationMs     int64  `json:"duration_ms"`
}

type DiaryWorkHTTPItem struct {
	Time       string `json:"time"`
	Method     string `json:"method"`
	Endpoint   string `json:"endpoint"`
	StatusCode int    `json:"status_code"`
	DurationMs int64  `json:"duration_ms"`
	Count      int    `json:"count,omitempty"`
}

type DiaryWorkGitItem struct {
	Repo    string `json:"repo"`
	Hash    string `json:"hash"`
	Time    string `json:"time"`
	Subject string `json:"subject"`
	Stats   string `json:"stats,omitempty"`
}

type DiaryWorkGroupSummary struct {
	Module         string         `json:"module"`
	ConnectionName string         `json:"connection_name,omitempty"`
	EnvName        string         `json:"env_name,omitempty"`
	Total          int            `json:"total"`
	Actions        map[string]int `json:"actions,omitempty"`
	Tables         []string       `json:"tables,omitempty"`
}

type DiaryWorkContext struct {
	Date              string                  `json:"date"`
	Moments           []DiaryMoment           `json:"moments"`
	AuditItems        []DiaryWorkAuditItem    `json:"audit_items"`
	HTTPItems         []DiaryWorkHTTPItem     `json:"http_items"`
	GitItems          []DiaryWorkGitItem      `json:"git_items"`
	WorkGroups        []DiaryWorkGroupSummary `json:"work_groups,omitempty"`
	AuditTotal        int                     `json:"audit_total"`
	HTTPTotal         int                     `json:"http_total"`
	GitTotal          int                     `json:"git_total"`
	MaterialCount     int                     `json:"material_count"`
	SourceFingerprint string                  `json:"source_fingerprint"`
	PromptBlock       string                  `json:"prompt_block"`
}

var (
	reDailyScope   = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reWeeklyScope  = regexp.MustCompile(`^(\d{4})-W(\d{2})$`)
	reMonthlyScope = regexp.MustCompile(`^\d{4}-\d{2}$`)
	reTodoLine     = regexp.MustCompile(`^\s*[-*+]\s+\[([ xX])\]\s+`)
)

func ValidateDiaryScope(scopeType, scopeKey string) (string, string, string, error) {
	st := strings.TrimSpace(strings.ToLower(scopeType))
	if st == "" {
		st = "daily"
	}
	sk := strings.TrimSpace(scopeKey)
	switch st {
	case "daily":
		if !reDailyScope.MatchString(sk) {
			return "", "", "", fmt.Errorf("日期格式无效，应为 YYYY-MM-DD")
		}
		if _, err := time.Parse("2006-01-02", sk); err != nil {
			return "", "", "", fmt.Errorf("日期无效: %w", err)
		}
		return st, sk, sk, nil
	case "weekly":
		m := reWeeklyScope.FindStringSubmatch(strings.ToUpper(sk))
		if m == nil {
			return "", "", "", fmt.Errorf("周报标识无效，应为 YYYY-WNN（例如 2026-W52）")
		}
		year, _ := strconv.Atoi(m[1])
		week, _ := strconv.Atoi(m[2])
		if week < 1 || week > 53 {
			return "", "", "", fmt.Errorf("周数应在 01~53 之间")
		}
		monday := isoWeekMonday(year, week)
		return st, fmt.Sprintf("%04d-W%02d", year, week), monday.Format("2006-01-02"), nil
	case "monthly":
		if !reMonthlyScope.MatchString(sk) {
			return "", "", "", fmt.Errorf("月复盘标识无效，应为 YYYY-MM")
		}
		if _, err := time.Parse("2006-01", sk); err != nil {
			return "", "", "", fmt.Errorf("月份无效: %w", err)
		}
		return st, sk, sk + "-01", nil
	default:
		return "", "", "", fmt.Errorf("不支持的日记类型: %s", scopeType)
	}
}

func isoWeekMonday(year, week int) time.Time {
	// Jan 4 is always in ISO week 1.
	jan4 := time.Date(year, time.January, 4, 0, 0, 0, 0, time.UTC)
	wd := int(jan4.Weekday())
	if wd == 0 {
		wd = 7
	}
	week1Mon := jan4.AddDate(0, 0, -(wd - 1))
	return week1Mon.AddDate(0, 0, (week-1)*7)
}

func NormalizeDiaryTags(tags []string) []string {
	seen := make(map[string]struct{}, len(tags))
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		t := strings.TrimSpace(raw)
		t = strings.TrimPrefix(t, "#")
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if len([]rune(t)) > 32 {
			t = string([]rune(t)[:32])
		}
		key := strings.ToLower(t)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, t)
	}
	return out
}

func CountDiaryWords(content string) int {
	count := 0
	inWord := false
	for _, r := range content {
		if unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Hangul, r) {
			count++
			inWord = false
			continue
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			if !inWord {
				count++
				inWord = true
			}
		} else {
			inWord = false
		}
	}
	return count
}

func CountMarkdownTodos(content string) (total int, done int) {
	for _, line := range strings.Split(content, "\n") {
		m := reTodoLine.FindStringSubmatch(line)
		if m != nil {
			total++
			if m[1] == "x" || m[1] == "X" {
				done++
			}
		}
	}
	return total, done
}

func ExtractDiaryExcerpt(content string, maxRunes int) string {
	if maxRunes <= 0 {
		maxRunes = 90
	}
	var parts []string
	inCode := false
	for _, raw := range strings.Split(content, "\n") {
		line := strings.TrimSpace(raw)
		if strings.HasPrefix(line, "```") {
			inCode = !inCode
			continue
		}
		if inCode || line == "" {
			continue
		}
		line = strings.TrimLeft(line, "#>-*+ ")
		line = strings.TrimPrefix(line, "[x] ")
		line = strings.TrimPrefix(line, "[X] ")
		line = strings.TrimPrefix(line, "[ ] ")
		line = strings.ReplaceAll(line, "**", "")
		line = strings.ReplaceAll(line, "`", "")
		line = strings.TrimSpace(line)
		if line != "" {
			parts = append(parts, line)
		}
		if len([]rune(strings.Join(parts, " "))) >= maxRunes+20 {
			break
		}
	}
	joined := strings.Join(parts, " · ")
	runes := []rune(joined)
	if len(runes) > maxRunes {
		return string(runes[:maxRunes]) + "…"
	}
	return joined
}

func (s *Store) seedDiaryTemplates() error {
	var count int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM diary_templates`).Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		// Upgrade untouched legacy built-in templates to clean plain bullets (no [x]/[ ] checkboxes)
		_, _ = s.db.Exec(`UPDATE diary_templates SET content = ? WHERE id = 'tpl_dev_daily' AND is_builtin = 1 AND content = ?`,
			"## 今日完成\n- \n\n## 问题排查与技术备忘\n- \n\n## 明日计划\n- \n",
			"## 今日完成\n- [ ] \n\n## 问题排查与技术备忘\n- \n\n## 明日计划\n- [ ] \n")
		_, _ = s.db.Exec(`UPDATE diary_templates SET content = ? WHERE id = 'tpl_retro_daily' AND is_builtin = 1 AND content = ?`,
			"## 今天最有成就感的一件事\n\n\n## 遇到的阻力或可以做得更好的地方\n\n\n## 明天最重要的一件事\n- \n",
			"## 今天最有成就感的一件事\n\n\n## 遇到的阻力或可以做得更好的地方\n\n\n## 明天最重要的一件事\n- [ ] \n")
		_, _ = s.db.Exec(`UPDATE diary_templates SET content = ? WHERE id = 'tpl_weekly_review' AND is_builtin = 1 AND content = ?`,
			"## 本周核心产出\n- \n\n## 关键数据与里程碑\n- \n\n## 问题与复盘\n- \n\n## 下周重点计划\n- \n",
			"## 本周核心产出\n- [x] \n\n## 关键数据与里程碑\n- \n\n## 问题与复盘\n- \n\n## 下周重点计划\n- [ ] \n")
		return nil
	}
	now := time.Now().UTC()
	defaults := []DiaryTemplate{
		{
			ID:          "tpl_dev_daily",
			Name:        "开发工作日记",
			ScopeType:   "daily",
			Description: "记录今日开发目标、问题排查、关键 SQL/代码片段与明日计划",
			Content:     "## 今日完成\n- \n\n## 问题排查与技术备忘\n- \n\n## 明日计划\n- \n",
			IsBuiltin:   true,
			SortOrder:   1,
			UpdatedAt:   now,
		},
		{
			ID:          "tpl_retro_daily",
			Name:        "每日三问复盘",
			ScopeType:   "daily",
			Description: "聚焦成就感、阻力反思与明日最重要的一件事",
			Content:     "## 今天最有成就感的一件事\n\n\n## 遇到的阻力或可以做得更好的地方\n\n\n## 明天最重要的一件事\n- \n",
			IsBuiltin:   true,
			SortOrder:   2,
			UpdatedAt:   now,
		},
		{
			ID:          "tpl_free_daily",
			Name:        "极简生活随笔",
			ScopeType:   "daily",
			Description: "轻松记录日常片段、想法与心情",
			Content:     "## 今日片段\n\n\n> 💡 今日一句：\n",
			IsBuiltin:   true,
			SortOrder:   3,
			UpdatedAt:   now,
		},
		{
			ID:          "tpl_weekly_review",
			Name:        "本周复盘周报",
			ScopeType:   "weekly",
			Description: "汇总本周关键产出、踩坑经验与下周重点",
			Content:     "## 本周核心产出\n- \n\n## 关键数据与里程碑\n- \n\n## 问题与复盘\n- \n\n## 下周重点计划\n- \n",
			IsBuiltin:   true,
			SortOrder:   4,
			UpdatedAt:   now,
		},
	}
	for _, t := range defaults {
		builtin := 0
		if t.IsBuiltin {
			builtin = 1
		}
		if _, err := s.db.Exec(
			`INSERT OR IGNORE INTO diary_templates (id, name, scope_type, description, content, is_builtin, sort_order, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			t.ID, t.Name, t.ScopeType, t.Description, t.Content, builtin, t.SortOrder, t.UpdatedAt,
		); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) loadTagsForEntries(entryIDs []string) (map[string][]string, error) {
	result := make(map[string][]string, len(entryIDs))
	if len(entryIDs) == 0 {
		return result, nil
	}
	placeholders := make([]string, len(entryIDs))
	args := make([]any, len(entryIDs))
	for i, id := range entryIDs {
		placeholders[i] = "?"
		args[i] = id
	}
	rows, err := s.db.Query(
		fmt.Sprintf(`SELECT entry_id, tag FROM diary_entry_tags WHERE entry_id IN (%s) ORDER BY tag ASC`, strings.Join(placeholders, ",")),
		args...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var eid, tag string
		if err := rows.Scan(&eid, &tag); err != nil {
			return nil, err
		}
		result[eid] = append(result[eid], tag)
	}
	return result, rows.Err()
}

func (s *Store) GetDiaryEntry(scopeType, scopeKey string, lockCipher *vault.Cipher) (DiaryEntry, bool, error) {
	st, sk, _, err := ValidateDiaryScope(scopeType, scopeKey)
	if err != nil {
		return DiaryEntry{}, false, err
	}

	var (
		e            DiaryEntry
		contentEnc   []byte
		isPriv, pin  int
	)
	err = s.db.QueryRow(
		`SELECT id, scope_type, scope_key, entry_date, title, content, content_encrypted, is_private,
		        mood, weather, project_id, pinned, word_count, todo_total, todo_done, created_at, updated_at
		 FROM diary_entries
		 WHERE scope_type = ? AND scope_key = ?`,
		st, sk,
	).Scan(
		&e.ID, &e.ScopeType, &e.ScopeKey, &e.EntryDate, &e.Title, &e.Content, &contentEnc, &isPriv,
		&e.Mood, &e.Weather, &e.ProjectID, &pin, &e.WordCount, &e.TodoTotal, &e.TodoDone, &e.CreatedAt, &e.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return DiaryEntry{}, false, nil
	}
	if err != nil {
		return DiaryEntry{}, false, err
	}
	e.IsPrivate = isPriv == 1
	e.Pinned = pin == 1

	if e.IsPrivate {
		if lockCipher == nil {
			e.Content = ""
			e.Locked = true
		} else if len(contentEnc) > 0 {
			plain, decErr := lockCipher.Decrypt(contentEnc)
			if decErr != nil {
				e.Content = ""
				e.Locked = true
			} else {
				e.Content = string(plain)
				e.Locked = false
			}
		}
	}

	tagMap, err := s.loadTagsForEntries([]string{e.ID})
	if err != nil {
		return DiaryEntry{}, false, err
	}
	if tags, ok := tagMap[e.ID]; ok {
		e.Tags = tags
	} else {
		e.Tags = []string{}
	}
	return e, true, nil
}

func (s *Store) UpsertDiaryEntry(in DiaryEntryUpsertInput, lockCipher *vault.Cipher) (DiaryEntry, error) {
	st, sk, derivedDate, err := ValidateDiaryScope(in.ScopeType, in.ScopeKey)
	if err != nil {
		return DiaryEntry{}, err
	}
	entryDate := strings.TrimSpace(in.EntryDate)
	if !reDailyScope.MatchString(entryDate) {
		entryDate = derivedDate
	}

	tags := NormalizeDiaryTags(in.Tags)
	wordCount := CountDiaryWords(in.Content)
	todoTotal, todoDone := CountMarkdownTodos(in.Content)

	var (
		plainContent string
		encContent   []byte
	)
	if in.IsPrivate {
		if lockCipher == nil {
			return DiaryEntry{}, ErrDiaryLocked
		}
		if len(in.Content) > 0 {
			enc, encErr := lockCipher.Encrypt([]byte(in.Content))
			if encErr != nil {
				return DiaryEntry{}, fmt.Errorf("encrypt diary content: %w", encErr)
			}
			encContent = enc
		}
		plainContent = ""
	} else {
		plainContent = in.Content
		encContent = nil
	}

	now := time.Now().UTC()
	tx, err := s.db.Begin()
	if err != nil {
		return DiaryEntry{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var existingID string
	var existingPrivate int
	var createdAt time.Time
	err = tx.QueryRow(
		`SELECT id, is_private, created_at FROM diary_entries WHERE scope_type = ? AND scope_key = ?`,
		st, sk,
	).Scan(&existingID, &existingPrivate, &createdAt)

	isPrivInt := 0
	if in.IsPrivate {
		isPrivInt = 1
	}
	pinInt := 0
	if in.Pinned {
		pinInt = 1
	}

	if errors.Is(err, sql.ErrNoRows) {
		existingID = newID("diary")
		createdAt = now
		if _, err := tx.Exec(
			`INSERT INTO diary_entries
			 (id, scope_type, scope_key, entry_date, title, content, content_encrypted, is_private,
			  mood, weather, project_id, pinned, word_count, todo_total, todo_done, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			existingID, st, sk, entryDate, strings.TrimSpace(in.Title), plainContent, encContent, isPrivInt,
			strings.TrimSpace(in.Mood), strings.TrimSpace(in.Weather), strings.TrimSpace(in.ProjectID),
			pinInt, wordCount, todoTotal, todoDone, createdAt, now,
		); err != nil {
			return DiaryEntry{}, err
		}
	} else if err != nil {
		return DiaryEntry{}, err
	} else {
		// Prevent overwriting an already-private locked entry without unlock
		if existingPrivate == 1 && lockCipher == nil {
			return DiaryEntry{}, ErrDiaryLocked
		}
		if _, err := tx.Exec(
			`UPDATE diary_entries
			 SET entry_date = ?, title = ?, content = ?, content_encrypted = ?, is_private = ?,
			     mood = ?, weather = ?, project_id = ?, pinned = ?, word_count = ?, todo_total = ?, todo_done = ?, updated_at = ?
			 WHERE id = ?`,
			entryDate, strings.TrimSpace(in.Title), plainContent, encContent, isPrivInt,
			strings.TrimSpace(in.Mood), strings.TrimSpace(in.Weather), strings.TrimSpace(in.ProjectID),
			pinInt, wordCount, todoTotal, todoDone, now, existingID,
		); err != nil {
			return DiaryEntry{}, err
		}
	}

	if _, err := tx.Exec(`DELETE FROM diary_entry_tags WHERE entry_id = ?`, existingID); err != nil {
		return DiaryEntry{}, err
	}
	for _, t := range tags {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO diary_entry_tags (entry_id, tag) VALUES (?, ?)`, existingID, t); err != nil {
			return DiaryEntry{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return DiaryEntry{}, err
	}

	return DiaryEntry{
		ID:        existingID,
		ScopeType: st,
		ScopeKey:  sk,
		EntryDate: entryDate,
		Title:     strings.TrimSpace(in.Title),
		Content:   in.Content,
		IsPrivate: in.IsPrivate,
		Locked:    false,
		Mood:      strings.TrimSpace(in.Mood),
		Weather:   strings.TrimSpace(in.Weather),
		ProjectID: strings.TrimSpace(in.ProjectID),
		Pinned:    in.Pinned,
		Tags:      tags,
		WordCount: wordCount,
		TodoTotal: todoTotal,
		TodoDone:  todoDone,
		CreatedAt: createdAt,
		UpdatedAt: now,
	}, nil
}

func (s *Store) DeleteDiaryEntry(id string) (DiaryEntry, error) {
	var e DiaryEntry
	var isPriv int
	err := s.db.QueryRow(
		`SELECT id, scope_type, scope_key, entry_date, is_private FROM diary_entries WHERE id = ?`,
		id,
	).Scan(&e.ID, &e.ScopeType, &e.ScopeKey, &e.EntryDate, &isPriv)
	if err != nil {
		return DiaryEntry{}, err
	}
	e.IsPrivate = isPriv == 1
	_, err = s.db.Exec(`DELETE FROM diary_entries WHERE id = ?`, id)
	return e, err
}

func (s *Store) ReencryptAllPrivateDiaries(oldCipher, newCipher *vault.Cipher) (int, error) {
	if oldCipher == nil || newCipher == nil {
		return 0, errors.New("old and new cipher are required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.Query(`SELECT id, content_encrypted FROM diary_entries WHERE is_private = 1`)
	if err != nil {
		return 0, err
	}
	type item struct {
		id  string
		enc []byte
	}
	var items []item
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.enc); err != nil {
			rows.Close()
			return 0, err
		}
		items = append(items, it)
	}
	rows.Close()

	updated := 0
	for _, it := range items {
		if len(it.enc) == 0 {
			continue
		}
		plain, err := oldCipher.Decrypt(it.enc)
		if err != nil {
			return 0, fmt.Errorf("decrypt entry %s failed: %w", it.id, err)
		}
		reEnc, err := newCipher.Encrypt(plain)
		if err != nil {
			return 0, fmt.Errorf("re-encrypt entry %s failed: %w", it.id, err)
		}
		if _, err := tx.Exec(`UPDATE diary_entries SET content_encrypted = ? WHERE id = ?`, reEnc, it.id); err != nil {
			return 0, err
		}
		updated++
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return updated, nil
}

func (s *Store) ListDiaryEntries(f DiaryListFilter, isUnlocked bool) ([]DiaryEntrySummary, error) {
	limit := f.Limit
	if limit <= 0 || limit > 500 {
		limit = 120
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	var conds []string
	var args []any

	if f.ScopeType != "" && f.ScopeType != "all" {
		conds = append(conds, `e.scope_type = ?`)
		args = append(args, f.ScopeType)
	}
	if f.Mood != "" {
		conds = append(conds, `e.mood = ?`)
		args = append(args, f.Mood)
	}
	if f.ProjectID != "" {
		conds = append(conds, `e.project_id = ?`)
		args = append(args, f.ProjectID)
	}
	if f.PinnedOnly {
		conds = append(conds, `e.pinned = 1`)
	}
	if f.FromDate != "" {
		conds = append(conds, `e.entry_date >= ?`)
		args = append(args, f.FromDate)
	}
	if f.ToDate != "" {
		conds = append(conds, `e.entry_date <= ?`)
		args = append(args, f.ToDate)
	}
	if t := strings.TrimPrefix(strings.TrimSpace(f.Tag), "#"); t != "" {
		conds = append(conds, `EXISTS (SELECT 1 FROM diary_entry_tags dt WHERE dt.entry_id = e.id AND LOWER(dt.tag) = LOWER(?))`)
		args = append(args, t)
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		// Never search encrypted content; private entries only match title or tags
		conds = append(conds, `(
			LOWER(e.title) LIKE ?
			OR (e.is_private = 0 AND LOWER(e.content) LIKE ?)
			OR EXISTS (SELECT 1 FROM diary_entry_tags dt WHERE dt.entry_id = e.id AND LOWER(dt.tag) LIKE ?)
			OR EXISTS (SELECT 1 FROM diary_moments dm WHERE dm.entry_date = e.entry_date AND e.scope_type = 'daily' AND LOWER(dm.content) LIKE ?)
		)`)
		args = append(args, like, like, like, like)
	}

	whereClause := ""
	if len(conds) > 0 {
		whereClause = "WHERE " + strings.Join(conds, " AND ")
	}

	query := fmt.Sprintf(`
		SELECT e.id, e.scope_type, e.scope_key, e.entry_date, e.title, e.content, e.is_private,
		       e.mood, e.weather, e.project_id, e.pinned, e.word_count, e.todo_total, e.todo_done,
		       e.created_at, e.updated_at,
		       CASE WHEN e.scope_type = 'daily'
		            THEN (SELECT COUNT(*) FROM diary_moments m WHERE m.entry_date = e.entry_date)
		            ELSE 0 END AS moment_count
		FROM diary_entries e
		%s
		ORDER BY e.pinned DESC, e.entry_date DESC, e.updated_at DESC
		LIMIT ? OFFSET ?
	`, whereClause)
	args = append(args, limit, offset)

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DiaryEntrySummary
	var ids []string
	for rows.Next() {
		var (
			item         DiaryEntrySummary
			content      string
			isPriv, pin  int
		)
		if err := rows.Scan(
			&item.ID, &item.ScopeType, &item.ScopeKey, &item.EntryDate, &item.Title, &content, &isPriv,
			&item.Mood, &item.Weather, &item.ProjectID, &pin, &item.WordCount, &item.TodoTotal, &item.TodoDone,
			&item.CreatedAt, &item.UpdatedAt, &item.MomentCount,
		); err != nil {
			return nil, err
		}
		item.IsPrivate = isPriv == 1
		item.Pinned = pin == 1
		item.Locked = item.IsPrivate && !isUnlocked
		if item.IsPrivate {
			item.Excerpt = "已加密私密日记"
		} else {
			item.Excerpt = ExtractDiaryExcerpt(content, 84)
		}
		item.Tags = []string{}
		ids = append(ids, item.ID)
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if out == nil {
		return []DiaryEntrySummary{}, nil
	}

	tagMap, err := s.loadTagsForEntries(ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if tags, ok := tagMap[out[i].ID]; ok {
			out[i].Tags = tags
		}
	}
	return out, nil
}

// ListPlaintextDiaryEntries returns non-private entries for mirror sync, export, or AI weekly summary.
func (s *Store) ListPlaintextDiaryEntries(scopeType, fromDate, toDate string) ([]DiaryEntry, error) {
	var conds = []string{`is_private = 0`}
	var args []any
	if scopeType != "" && scopeType != "all" {
		conds = append(conds, `scope_type = ?`)
		args = append(args, scopeType)
	}
	if fromDate != "" {
		conds = append(conds, `entry_date >= ?`)
		args = append(args, fromDate)
	}
	if toDate != "" {
		conds = append(conds, `entry_date <= ?`)
		args = append(args, toDate)
	}
	q := fmt.Sprintf(`
		SELECT id, scope_type, scope_key, entry_date, title, content, is_private,
		       mood, weather, project_id, pinned, word_count, todo_total, todo_done, created_at, updated_at
		FROM diary_entries
		WHERE %s
		ORDER BY entry_date ASC, scope_key ASC
	`, strings.Join(conds, " AND "))

	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DiaryEntry
	var ids []string
	for rows.Next() {
		var e DiaryEntry
		var isPriv, pin int
		if err := rows.Scan(
			&e.ID, &e.ScopeType, &e.ScopeKey, &e.EntryDate, &e.Title, &e.Content, &isPriv,
			&e.Mood, &e.Weather, &e.ProjectID, &pin, &e.WordCount, &e.TodoTotal, &e.TodoDone, &e.CreatedAt, &e.UpdatedAt,
		); err != nil {
			return nil, err
		}
		e.IsPrivate = isPriv == 1
		e.Pinned = pin == 1
		e.Tags = []string{}
		ids = append(ids, e.ID)
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if out == nil {
		return []DiaryEntry{}, nil
	}
	tagMap, err := s.loadTagsForEntries(ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if tags, ok := tagMap[out[i].ID]; ok {
			out[i].Tags = tags
		}
	}
	return out, nil
}

func (s *Store) GetDiaryOnThisDay(dateStr string, isUnlocked bool) ([]DiaryEntrySummary, error) {
	if !reDailyScope.MatchString(dateStr) {
		return []DiaryEntrySummary{}, nil
	}
	year := dateStr[:4]
	monthDay := dateStr[5:] // MM-DD
	rows, err := s.db.Query(
		`SELECT id, scope_type, scope_key, entry_date, title, content, is_private,
		        mood, weather, project_id, pinned, word_count, todo_total, todo_done, created_at, updated_at
		 FROM diary_entries
		 WHERE scope_type = 'daily' AND SUBSTR(entry_date, 6, 5) = ? AND SUBSTR(entry_date, 1, 4) < ?
		 ORDER BY entry_date DESC
		 LIMIT 10`,
		monthDay, year,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DiaryEntrySummary
	for rows.Next() {
		var item DiaryEntrySummary
		var content string
		var isPriv, pin int
		if err := rows.Scan(
			&item.ID, &item.ScopeType, &item.ScopeKey, &item.EntryDate, &item.Title, &content, &isPriv,
			&item.Mood, &item.Weather, &item.ProjectID, &pin, &item.WordCount, &item.TodoTotal, &item.TodoDone,
			&item.CreatedAt, &item.UpdatedAt,
		); err != nil {
			return nil, err
		}
		item.IsPrivate = isPriv == 1
		item.Pinned = pin == 1
		item.Locked = item.IsPrivate && !isUnlocked
		if item.IsPrivate {
			item.Excerpt = "已加密私密日记"
		} else {
			item.Excerpt = ExtractDiaryExcerpt(content, 72)
		}
		item.Tags = []string{}
		out = append(out, item)
	}
	if out == nil {
		out = []DiaryEntrySummary{}
	}
	return out, rows.Err()
}

func (s *Store) ListDiaryTags() ([]DiaryTagStat, error) {
	rows, err := s.db.Query(`
		SELECT tag, COUNT(*) AS cnt
		FROM diary_entry_tags
		GROUP BY tag
		ORDER BY cnt DESC, tag ASC
		LIMIT 60
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DiaryTagStat
	for rows.Next() {
		var st DiaryTagStat
		if err := rows.Scan(&st.Tag, &st.Count); err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	if out == nil {
		out = []DiaryTagStat{}
	}
	return out, rows.Err()
}

func computeHeatLevel(wordCount, momentCount int, hasEntry bool) int {
	if !hasEntry && momentCount == 0 {
		return 0
	}
	score := wordCount + momentCount*60
	switch {
	case score >= 500:
		return 4
	case score >= 220:
		return 3
	case score >= 80:
		return 2
	default:
		return 1
	}
}

func (s *Store) GetDiaryCalendar(fromDate, toDate string) ([]DiaryCalendarDay, error) {
	dayMap := make(map[string]*DiaryCalendarDay)

	rows, err := s.db.Query(
		`SELECT entry_date, is_private, mood, word_count, todo_total, todo_done
		 FROM diary_entries
		 WHERE scope_type = 'daily' AND entry_date >= ? AND entry_date <= ?`,
		fromDate, toDate,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var d, mood string
		var isPriv, wc, tt, td int
		if err := rows.Scan(&d, &isPriv, &mood, &wc, &tt, &td); err != nil {
			return nil, err
		}
		dayMap[d] = &DiaryCalendarDay{
			Date:      d,
			HasEntry:  true,
			IsPrivate: isPriv == 1,
			Mood:      mood,
			WordCount: wc,
			TodoTotal: tt,
			TodoDone:  td,
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	mRows, err := s.db.Query(
		`SELECT entry_date, COUNT(*) FROM diary_moments
		 WHERE entry_date >= ? AND entry_date <= ?
		 GROUP BY entry_date`,
		fromDate, toDate,
	)
	if err != nil {
		return nil, err
	}
	defer mRows.Close()
	for mRows.Next() {
		var d string
		var cnt int
		if err := mRows.Scan(&d, &cnt); err != nil {
			return nil, err
		}
		if cur, ok := dayMap[d]; ok {
			cur.MomentCount = cnt
		} else {
			dayMap[d] = &DiaryCalendarDay{
				Date:        d,
				MomentCount: cnt,
			}
		}
	}
	if err := mRows.Err(); err != nil {
		return nil, err
	}

	out := make([]DiaryCalendarDay, 0, len(dayMap))
	for _, v := range dayMap {
		v.Level = computeHeatLevel(v.WordCount, v.MomentCount, v.HasEntry)
		out = append(out, *v)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Date < out[j].Date })
	return out, nil
}

func (s *Store) GetDiaryStats(today string) (DiaryStats, error) {
	if !reDailyScope.MatchString(today) {
		today = time.Now().Format("2006-01-02")
	}
	var st DiaryStats
	_ = s.db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(word_count), 0) FROM diary_entries`).Scan(&st.TotalEntries, &st.TotalWords)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM diary_entries WHERE scope_type = 'daily'`).Scan(&st.TotalDaily)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM diary_entries WHERE scope_type = 'weekly'`).Scan(&st.TotalWeekly)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM diary_moments`).Scan(&st.TotalMoments)
	monthPrefix := today[:7] + "%"
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM diary_entries WHERE scope_type = 'daily' AND entry_date LIKE ?`, monthPrefix).Scan(&st.MonthEntries)

	// Collect all distinct active dates (either daily entry or moment) for streak calculation
	rows, err := s.db.Query(`
		SELECT entry_date FROM diary_entries WHERE scope_type = 'daily'
		UNION
		SELECT entry_date FROM diary_moments
		ORDER BY entry_date ASC
	`)
	if err != nil {
		return st, err
	}
	defer rows.Close()
	activeSet := make(map[string]bool)
	var dates []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err == nil && reDailyScope.MatchString(d) {
			activeSet[d] = true
			dates = append(dates, d)
		}
	}

	// Longest streak
	longest := 0
	curRun := 0
	var prev time.Time
	for _, ds := range dates {
		dt, err := time.Parse("2006-01-02", ds)
		if err != nil {
			continue
		}
		if curRun > 0 && dt.Sub(prev) == 24*time.Hour {
			curRun++
		} else {
			curRun = 1
		}
		if curRun > longest {
			longest = curRun
		}
		prev = dt
	}
	st.LongestStreak = longest

	// Current streak (counting back from today, or yesterday if today not yet written)
	todayTime, _ := time.Parse("2006-01-02", today)
	cursor := todayTime
	if !activeSet[cursor.Format("2006-01-02")] {
		cursor = cursor.AddDate(0, 0, -1)
	}
	streak := 0
	for activeSet[cursor.Format("2006-01-02")] {
		streak++
		cursor = cursor.AddDate(0, 0, -1)
	}
	st.CurrentStreak = streak

	// Last 180 days heatmap
	fromDate := todayTime.AddDate(0, 0, -179).Format("2006-01-02")
	heatmap, err := s.GetDiaryCalendar(fromDate, today)
	if err != nil {
		return st, err
	}
	st.Heatmap = heatmap
	return st, nil
}

// --- Diary Moments ---

func (s *Store) ListDiaryMoments(entryDate string) ([]DiaryMoment, error) {
	rows, err := s.db.Query(
		`SELECT id, entry_date, content, tags_json, source_module, meta_json, created_at, updated_at
		 FROM diary_moments
		 WHERE entry_date = ?
		 ORDER BY created_at ASC`,
		entryDate,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DiaryMoment
	for rows.Next() {
		var m DiaryMoment
		var tagsRaw, metaRaw string
		if err := rows.Scan(&m.ID, &m.EntryDate, &m.Content, &tagsRaw, &m.SourceModule, &metaRaw, &m.CreatedAt, &m.UpdatedAt); err != nil {
			return nil, err
		}
		m.Tags = []string{}
		_ = json.Unmarshal([]byte(tagsRaw), &m.Tags)
		if metaRaw != "" && metaRaw != "{}" {
			_ = json.Unmarshal([]byte(metaRaw), &m.Meta)
		}
		out = append(out, m)
	}
	if out == nil {
		out = []DiaryMoment{}
	}
	return out, rows.Err()
}

func (s *Store) CreateDiaryMoment(in DiaryMomentInput) (DiaryMoment, error) {
	entryDate := strings.TrimSpace(in.EntryDate)
	if entryDate == "" {
		entryDate = time.Now().Format("2006-01-02")
	}
	if !reDailyScope.MatchString(entryDate) {
		return DiaryMoment{}, errors.New("无效的日期格式，应为 YYYY-MM-DD")
	}
	content := strings.TrimSpace(in.Content)
	if content == "" {
		return DiaryMoment{}, errors.New("闪念内容不能为空")
	}
	source := strings.TrimSpace(in.SourceModule)
	if source == "" {
		source = "manual"
	}
	tags := NormalizeDiaryTags(in.Tags)
	tagsBytes, _ := json.Marshal(tags)
	metaBytes := []byte("{}")
	if len(in.Meta) > 0 {
		if b, err := json.Marshal(in.Meta); err == nil {
			metaBytes = b
		}
	}
	now := time.Now().UTC()
	m := DiaryMoment{
		ID:           newID("dm"),
		EntryDate:    entryDate,
		Content:      content,
		Tags:         tags,
		SourceModule: source,
		Meta:         in.Meta,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	_, err := s.db.Exec(
		`INSERT INTO diary_moments (id, entry_date, content, tags_json, source_module, meta_json, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		m.ID, m.EntryDate, m.Content, string(tagsBytes), m.SourceModule, string(metaBytes), m.CreatedAt, m.UpdatedAt,
	)
	return m, err
}

func (s *Store) UpdateDiaryMoment(id string, content string, tags []string, meta map[string]any) (DiaryMoment, error) {
	clean := strings.TrimSpace(content)
	if clean == "" {
		return DiaryMoment{}, errors.New("闪念内容不能为空")
	}
	normTags := NormalizeDiaryTags(tags)
	tagsBytes, _ := json.Marshal(normTags)
	now := time.Now().UTC()

	var (
		res sql.Result
		err error
	)
	if meta != nil {
		metaBytes := []byte("{}")
		if len(meta) > 0 {
			if b, mErr := json.Marshal(meta); mErr == nil {
				metaBytes = b
			}
		}
		res, err = s.db.Exec(
			`UPDATE diary_moments SET content = ?, tags_json = ?, meta_json = ?, updated_at = ? WHERE id = ?`,
			clean, string(tagsBytes), string(metaBytes), now, id,
		)
	} else {
		res, err = s.db.Exec(
			`UPDATE diary_moments SET content = ?, tags_json = ?, updated_at = ? WHERE id = ?`,
			clean, string(tagsBytes), now, id,
		)
	}
	if err != nil {
		return DiaryMoment{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return DiaryMoment{}, sql.ErrNoRows
	}
	var m DiaryMoment
	var tagsRaw, metaRaw string
	err = s.db.QueryRow(
		`SELECT id, entry_date, content, tags_json, source_module, meta_json, created_at, updated_at
		 FROM diary_moments WHERE id = ?`,
		id,
	).Scan(&m.ID, &m.EntryDate, &m.Content, &tagsRaw, &m.SourceModule, &metaRaw, &m.CreatedAt, &m.UpdatedAt)
	if err != nil {
		return DiaryMoment{}, err
	}
	m.Tags = []string{}
	_ = json.Unmarshal([]byte(tagsRaw), &m.Tags)
	if metaRaw != "" && metaRaw != "{}" {
		_ = json.Unmarshal([]byte(metaRaw), &m.Meta)
	}
	return m, nil
}

func (s *Store) DeleteDiaryMoment(id string) error {
	_, err := s.db.Exec(`DELETE FROM diary_moments WHERE id = ?`, id)
	return err
}

// --- Diary Templates ---

func (s *Store) ListDiaryTemplates() ([]DiaryTemplate, error) {
	rows, err := s.db.Query(
		`SELECT id, name, scope_type, description, content, is_builtin, sort_order, updated_at
		 FROM diary_templates
		 ORDER BY is_builtin DESC, sort_order ASC, updated_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DiaryTemplate
	for rows.Next() {
		var t DiaryTemplate
		var builtin int
		if err := rows.Scan(&t.ID, &t.Name, &t.ScopeType, &t.Description, &t.Content, &builtin, &t.SortOrder, &t.UpdatedAt); err != nil {
			return nil, err
		}
		t.IsBuiltin = builtin == 1
		out = append(out, t)
	}
	if out == nil {
		out = []DiaryTemplate{}
	}
	return out, rows.Err()
}

func (s *Store) SaveDiaryTemplate(in DiaryTemplateInput) (DiaryTemplate, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return DiaryTemplate{}, errors.New("模板名称不能为空")
	}
	scopeType := strings.TrimSpace(strings.ToLower(in.ScopeType))
	if scopeType != "weekly" && scopeType != "monthly" {
		scopeType = "daily"
	}
	now := time.Now().UTC()
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = newID("dtpl")
		_, err := s.db.Exec(
			`INSERT INTO diary_templates (id, name, scope_type, description, content, is_builtin, sort_order, updated_at)
			 VALUES (?, ?, ?, ?, ?, 0, 100, ?)`,
			id, name, scopeType, strings.TrimSpace(in.Description), in.Content, now,
		)
		if err != nil {
			return DiaryTemplate{}, err
		}
	} else {
		_, err := s.db.Exec(
			`UPDATE diary_templates SET name = ?, scope_type = ?, description = ?, content = ?, updated_at = ? WHERE id = ?`,
			name, scopeType, strings.TrimSpace(in.Description), in.Content, now, id,
		)
		if err != nil {
			return DiaryTemplate{}, err
		}
	}
	return DiaryTemplate{
		ID:          id,
		Name:        name,
		ScopeType:   scopeType,
		Description: strings.TrimSpace(in.Description),
		Content:     in.Content,
		UpdatedAt:   now,
	}, nil
}

func (s *Store) DeleteDiaryTemplate(id string) error {
	_, err := s.db.Exec(`DELETE FROM diary_templates WHERE id = ? AND is_builtin = 0`, id)
	return err
}

// --- Sanitized Work Context Aggregation (for AI Daily Dev-Log Generation) ---

func sanitizeEndpointURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		if idx := strings.Index(trimmed, "?"); idx >= 0 {
			return trimmed[:idx]
		}
		return trimmed
	}
	// Strip userinfo and query parameters that might contain API keys or tokens
	parsed.User = nil
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return parsed.String()
}

func truncateText(s string, maxRunes int) string {
	s = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", " "), "\n", " "))
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "…"
}

var (
	reSQLTableRef   = regexp.MustCompile(`(?i)\b(?:FROM|JOIN|UPDATE|INTO)\s+[` + "`" + `"]?([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)?)[` + "`" + `"]?`)
	reSecretKV      = regexp.MustCompile(`(?i)((?:CURRENT_CORP_ID|CORP_ID|APP_SECRET|API_KEY|ACCESS_TOKEN|SECRET_KEY|PASSWORD|PASSWD|TOKEN|AUTHORIZATION)\s*[:=]\s*)([^\s,;'"}\]]+)`)
	reBearerSecret  = regexp.MustCompile(`(?i)(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}`)
)

func redactSensitiveForAI(s string) string {
	s = reSecretKV.ReplaceAllString(s, `${1}[已脱敏]`)
	s = reBearerSecret.ReplaceAllString(s, `${1}[已脱敏]`)
	return s
}

func extractSQLTablesFromText(sqlText string) []string {
	matches := reSQLTableRef.FindAllStringSubmatch(sqlText, 8)
	if len(matches) == 0 {
		return nil
	}
	seen := make(map[string]bool)
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		name := strings.TrimSpace(m[1])
		lower := strings.ToLower(name)
		if name == "" || lower == "select" || lower == "dual" || lower == "information_schema" || strings.HasPrefix(lower, "information_schema.") {
			continue
		}
		if !seen[lower] {
			seen[lower] = true
			out = append(out, name)
		}
	}
	return out
}

func momentCategoryLabel(meta map[string]any) (catLabel string, done bool) {
	cat := "进展"
	if meta != nil {
		if raw, ok := meta["category"].(string); ok {
			switch strings.ToLower(strings.TrimSpace(raw)) {
			case "troubleshoot":
				cat = "排障"
			case "deploy":
				cat = "部署"
			case "progress":
				cat = "进展"
			}
		}
		if b, ok := meta["done"].(bool); ok {
			done = b
		}
	}
	return cat, done
}

func (c *DiaryWorkContext) RebuildSummaryAndFingerprint() {
	c.GitTotal = len(c.GitItems)
	c.MaterialCount = len(c.Moments) + c.AuditTotal + c.HTTPTotal + c.GitTotal

	// Deterministic fingerprint for new-material detection
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "d=%s|m=%d|a=%d|h=%d|g=%d", c.Date, len(c.Moments), c.AuditTotal, c.HTTPTotal, c.GitTotal)
	for _, m := range c.Moments {
		cat, done := momentCategoryLabel(m.Meta)
		_, _ = fmt.Fprintf(h, "|M:%s:%d:%s:%v:%s", m.ID, m.UpdatedAt.Unix(), cat, done, m.Content)
	}
	if len(c.AuditItems) > 0 {
		_, _ = fmt.Fprintf(h, "|A0:%s:%s:%s", c.AuditItems[0].Time, c.AuditItems[0].Module, c.AuditItems[0].Summary)
	}
	if len(c.HTTPItems) > 0 {
		_, _ = fmt.Fprintf(h, "|H0:%s:%s:%s:%d", c.HTTPItems[0].Time, c.HTTPItems[0].Method, c.HTTPItems[0].Endpoint, c.HTTPItems[0].Count)
	}
	for _, g := range c.GitItems {
		_, _ = fmt.Fprintf(h, "|G:%s:%s", g.Repo, g.Hash)
	}
	c.SourceFingerprint = hex.EncodeToString(h.Sum(nil))[:16]

	// Build a clean, structured, privacy-sanitized prompt block for AI
	var b strings.Builder
	b.WriteString(fmt.Sprintf("日期：%s\n", c.Date))

	if len(c.Moments) > 0 {
		b.WriteString(fmt.Sprintf("\n【今日时间轴记录（共 %d 条）】\n", len(c.Moments)))
		for _, m := range c.Moments {
			cat, done := momentCategoryLabel(m.Meta)
			statusTag := "进行中"
			if done {
				statusTag = "已完成"
			}
			cleanText := redactSensitiveForAI(strings.TrimSpace(m.Content))
			// Cap single huge deployment parameter paste while preserving key service names
			runes := []rune(cleanText)
			if len(runes) > 500 {
				cleanText = string(runes[:500]) + "…（完整原始参数保留在左侧时间轴）"
			}
			b.WriteString(fmt.Sprintf("- %s [%s｜%s] %s\n", m.CreatedAt.In(time.Local).Format("15:04"), cat, statusTag, cleanText))
		}
	}

	if len(c.GitItems) > 0 {
		b.WriteString(fmt.Sprintf("\n【今日 Git 代码提交（共 %d 次）】\n", len(c.GitItems)))
		for _, g := range c.GitItems {
			line := fmt.Sprintf("- %s [%s] %s (%s)", g.Time, g.Repo, g.Subject, g.Hash)
			if g.Stats != "" {
				line += " · " + g.Stats
			}
			b.WriteString(line + "\n")
		}
	}

	if len(c.WorkGroups) > 0 {
		b.WriteString(fmt.Sprintf("\n【今日工作台操作聚合（共 %d 次，按连接/环境汇总）】\n", c.AuditTotal))
		for _, grp := range c.WorkGroups {
			target := strings.ToUpper(grp.Module)
			if grp.ConnectionName != "" {
				if grp.EnvName != "" {
					target = fmt.Sprintf("%s（%s）%s", grp.ConnectionName, grp.EnvName, target)
				} else {
					target = fmt.Sprintf("%s %s", grp.ConnectionName, target)
				}
			}
			actParts := make([]string, 0, len(grp.Actions))
			for act, cnt := range grp.Actions {
				actParts = append(actParts, fmt.Sprintf("%s×%d", act, cnt))
			}
			sort.Strings(actParts)
			line := fmt.Sprintf("- %s：共 %d 次（%s）", target, grp.Total, strings.Join(actParts, ", "))
			if len(grp.Tables) > 0 {
				line += "；涉及表/对象：" + strings.Join(grp.Tables, ", ")
			}
			b.WriteString(line + "\n")
		}
	}

	if len(c.AuditItems) > 0 {
		b.WriteString("\n【代表性工作台操作明细（已去重脱敏）】\n")
		for _, a := range c.AuditItems {
			prefix := strings.ToUpper(a.Module)
			if a.ConnectionName != "" {
				prefix = a.ConnectionName + "/" + prefix
			}
			b.WriteString(fmt.Sprintf("- %s [%s:%s %s] %s\n", a.Time, prefix, a.Action, a.Status, redactSensitiveForAI(a.Summary)))
		}
	}

	if len(c.HTTPItems) > 0 {
		b.WriteString(fmt.Sprintf("\n【今日 HTTP 接口调试（共 %d 次，已去重并去除敏感参数）】\n", c.HTTPTotal))
		for _, item := range c.HTTPItems {
			cntSuffix := ""
			if item.Count > 1 {
				cntSuffix = fmt.Sprintf(" ×%d", item.Count)
			}
			b.WriteString(fmt.Sprintf("- %s %s %s%s -> %d (%dms)\n", item.Time, item.Method, item.Endpoint, cntSuffix, item.StatusCode, item.DurationMs))
		}
	}

	c.PromptBlock = strings.TrimSpace(b.String())
}

func (s *Store) GetDiaryWorkContext(dateStr string) (DiaryWorkContext, error) {
	if !reDailyScope.MatchString(dateStr) {
		dateStr = time.Now().Format("2006-01-02")
	}
	localDay, err := time.ParseInLocation("2006-01-02", dateStr, time.Local)
	if err != nil {
		return DiaryWorkContext{}, err
	}
	startUTC := localDay.UTC()
	endUTC := localDay.AddDate(0, 0, 1).UTC()
	startMs := localDay.UnixMilli()
	endMs := localDay.AddDate(0, 0, 1).UnixMilli()

	ctx := DiaryWorkContext{
		Date:       dateStr,
		Moments:    []DiaryMoment{},
		AuditItems: []DiaryWorkAuditItem{},
		HTTPItems:  []DiaryWorkHTTPItem{},
		GitItems:   []DiaryWorkGitItem{},
		WorkGroups: []DiaryWorkGroupSummary{},
	}

	if moments, err := s.ListDiaryMoments(dateStr); err == nil {
		ctx.Moments = moments
	}

	// Exclude diary's own AI summary audit records so summarizing does not falsely trigger "new materials"
	_ = s.db.QueryRow(
		`SELECT COUNT(*) FROM audit_logs
		 WHERE created_at >= ? AND created_at < ?
		   AND NOT (module = 'ai' AND action = 'diary_summarize')`,
		startUTC, endUTC,
	).Scan(&ctx.AuditTotal)

	type groupAcc struct {
		summary DiaryWorkGroupSummary
		tables  map[string]bool
	}
	groupMap := make(map[string]*groupAcc)
	getGroup := func(module, connName, envName string) *groupAcc {
		key := module + "|" + connName + "|" + envName
		g, ok := groupMap[key]
		if !ok {
			g = &groupAcc{
				summary: DiaryWorkGroupSummary{
					Module:         module,
					ConnectionName: connName,
					EnvName:        envName,
					Actions:        make(map[string]int),
				},
				tables: make(map[string]bool),
			}
			groupMap[key] = g
		}
		return g
	}

	seenAuditDedup := make(map[string]bool)
	if rows, err := s.db.Query(
		`SELECT a.module, a.action, a.summary, a.status, a.duration_ms, a.created_at,
		        COALESCE(c.name, ''), COALESCE(e.name, '')
		 FROM audit_logs a
		 LEFT JOIN connections c ON c.id = a.connection_id
		 LEFT JOIN environments e ON e.id = a.env_id
		 WHERE a.created_at >= ? AND a.created_at < ?
		   AND NOT (a.module = 'ai' AND a.action = 'diary_summarize')
		 ORDER BY a.created_at DESC
		 LIMIT 200`,
		startUTC, endUTC,
	); err == nil {
		defer rows.Close()
		for rows.Next() {
			var it DiaryWorkAuditItem
			var ts time.Time
			if err := rows.Scan(&it.Module, &it.Action, &it.Summary, &it.Status, &it.DurationMs, &ts, &it.ConnectionName, &it.EnvName); err == nil {
				g := getGroup(it.Module, it.ConnectionName, it.EnvName)
				g.summary.Total++
				g.summary.Actions[it.Action]++
				if it.Module == "sql" {
					for _, tbl := range extractSQLTablesFromText(it.Summary) {
						if len(g.tables) < 8 {
							g.tables[tbl] = true
						}
					}
				}
				it.Time = ts.In(time.Local).Format("15:04")
				it.Summary = truncateText(it.Summary, 140)
				dedupKey := it.Module + "|" + it.ConnectionName + "|" + it.Action + "|" + it.Summary
				if !seenAuditDedup[dedupKey] && len(ctx.AuditItems) < 18 {
					seenAuditDedup[dedupKey] = true
					ctx.AuditItems = append(ctx.AuditItems, it)
				}
			}
		}
	}

	// Enrich SQL table references from today's persisted SQL workspace history (full SQL text)
	if rows, err := s.db.Query(
		`SELECT w.history_json, COALESCE(c.name, ''), COALESCE(e.name, '')
		 FROM sql_workspace_state w
		 JOIN connections c ON c.id = w.connection_id
		 LEFT JOIN environments e ON e.id = c.env_id`,
	); err == nil {
		defer rows.Close()
		for rows.Next() {
			var histRaw, connName, envName string
			if rows.Scan(&histRaw, &connName, &envName) != nil {
				continue
			}
			var hist []SQLHistoryEntry
			if json.Unmarshal([]byte(histRaw), &hist) != nil {
				continue
			}
			for _, item := range hist {
				if item.ExecutedAt < startMs || item.ExecutedAt >= endMs {
					continue
				}
				key := "sql|" + connName + "|" + envName
				if g, ok := groupMap[key]; ok {
					for _, tbl := range extractSQLTablesFromText(item.SQL) {
						if len(g.tables) < 8 {
							g.tables[tbl] = true
						}
					}
				}
			}
		}
	}

	for _, g := range groupMap {
		if len(g.tables) > 0 {
			tbls := make([]string, 0, len(g.tables))
			for tbl := range g.tables {
				tbls = append(tbls, tbl)
			}
			sort.Strings(tbls)
			g.summary.Tables = tbls
		}
		ctx.WorkGroups = append(ctx.WorkGroups, g.summary)
	}
	sort.Slice(ctx.WorkGroups, func(i, j int) bool {
		if ctx.WorkGroups[i].Total != ctx.WorkGroups[j].Total {
			return ctx.WorkGroups[i].Total > ctx.WorkGroups[j].Total
		}
		return ctx.WorkGroups[i].ConnectionName < ctx.WorkGroups[j].ConnectionName
	})

	_ = s.db.QueryRow(
		`SELECT COUNT(*) FROM http_history WHERE created_at >= ? AND created_at < ?`,
		startUTC, endUTC,
	).Scan(&ctx.HTTPTotal)

	httpDedup := make(map[string]int)
	if rows, err := s.db.Query(
		`SELECT method, url, status_code, duration_ms, created_at
		 FROM http_history
		 WHERE created_at >= ? AND created_at < ?
		 ORDER BY created_at DESC
		 LIMIT 100`,
		startUTC, endUTC,
	); err == nil {
		defer rows.Close()
		for rows.Next() {
			var it DiaryWorkHTTPItem
			var rawURL string
			var ts time.Time
			if err := rows.Scan(&it.Method, &rawURL, &it.StatusCode, &it.DurationMs, &ts); err == nil {
				it.Time = ts.In(time.Local).Format("15:04")
				it.Endpoint = sanitizeEndpointURL(rawURL)
				key := it.Method + " " + it.Endpoint
				if idx, exists := httpDedup[key]; exists {
					ctx.HTTPItems[idx].Count++
				} else if len(ctx.HTTPItems) < 16 {
					it.Count = 1
					httpDedup[key] = len(ctx.HTTPItems)
					ctx.HTTPItems = append(ctx.HTTPItems, it)
				}
			}
		}
	}

	ctx.RebuildSummaryAndFingerprint()
	return ctx, nil
}
