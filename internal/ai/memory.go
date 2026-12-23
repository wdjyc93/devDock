package ai

import (
	"fmt"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	esdriver "devdock/internal/drivers/es"
	sqldriver "devdock/internal/drivers/sql"
)

const (
	maxNotesBytes         = 2 * 1024
	maxKBSectionBytes     = 5 * 1024
	maxDetailSectionBytes = 10 * 1024
	maxDirectoryBytes     = 5 * 1024
	maxDirectoryAllLimit  = 150
	maxDirectoryTopLimit  = 140
)

type KBEntryContext struct {
	ID       string
	Category string
	Title    string
	Content  string
	Tags     string
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

var domainSynonymHints = []struct {
	cnTerms []string
	enHints []string
}{
	{
		cnTerms: []string{"流程", "审批", "流转", "节点", "在途", "归档", "签核", "待办", "已办"},
		enHints: []string{"workflow", "flow", "process", "node", "request", "bpm", "approve"},
	},
	{
		cnTerms: []string{"申请", "表单", "单据", "明细", "主表"},
		enHints: []string{"formtable", "form", "bill", "apply", "request", "main"},
	},
	{
		cnTerms: []string{"销售", "政策", "价格", "折扣", "促销", "商机", "客户"},
		enHints: []string{"sale", "sales", "policy", "crm", "customer", "price", "promo", "contract"},
	},
	{
		cnTerms: []string{"企业微信", "企微", "微信", "公众号", "小程序", "社群", "活码"},
		enHints: []string{"wework", "wxwork", "wechat", "qw", "corp", "wx", "external", "scrm"},
	},
	{
		cnTerms: []string{"人员", "员工", "工号", "导购", "部门", "组织", "用户", "角色", "权限", "账号", "租户"},
		enHints: []string{"hrm", "resource", "emp", "user", "dept", "org", "staff", "role", "member", "sys_user", "user_code", "emp_no", "job_no", "tenant", "guide"},
	},
	{
		cnTerms: []string{"门店", "店铺", "渠道", "经销商", "加盟"},
		enHints: []string{"store", "shop", "channel", "dealer", "branch", "station"},
	},
	{
		cnTerms: []string{"数仓", "宽表", "明细", "汇总", "指标"},
		enHints: []string{"dwd", "dws", "ads", "ods", "dw", "dim", "fact", "wide"},
	},
	{
		cnTerms: []string{"订单", "商品", "库存", "支付", "回款", "发票", "财务"},
		enHints: []string{"order", "product", "sku", "stock", "pay", "invoice", "fin"},
	},
	{
		cnTerms: []string{"日志", "报错", "异常", "追踪", "审计"},
		enHints: []string{"log", "err", "error", "audit", "trace", "history"},
	},
}

func expandDomainTokens(tokens []string) []string {
	seen := make(map[string]bool, len(tokens))
	for _, t := range tokens {
		seen[t] = true
	}
	var extra []string
	for _, rule := range domainSynonymHints {
		matched := false
		for _, tok := range tokens {
			for _, cn := range rule.cnTerms {
				if strings.Contains(tok, cn) || strings.Contains(cn, tok) {
					matched = true
					break
				}
			}
			if matched {
				break
			}
		}
		if matched {
			for _, hint := range rule.enHints {
				if !seen[hint] {
					seen[hint] = true
					extra = append(extra, hint)
				}
			}
		}
	}
	return extra
}

func tokenizeQuery(q string) []string {
	q = strings.ToLower(strings.TrimSpace(q))
	if q == "" {
		return nil
	}
	seen := make(map[string]bool)
	var tokens []string
	add := func(t string) {
		t = strings.TrimSpace(t)
		if len([]rune(t)) < 2 || seen[t] {
			return
		}
		seen[t] = true
		tokens = append(tokens, t)
	}

	// Split ASCII identifiers and punctuation
	flds := strings.FieldsFunc(q, func(r rune) bool {
		return unicode.IsSpace(r) || r == ',' || r == '，' || r == '.' || r == '。' ||
			r == ':' || r == '：' || r == ';' || r == '；' || r == '(' || r == ')' ||
			r == '`' || r == '"' || r == '\'' || r == '/' || r == '?' || r == '？'
	})
	for _, f := range flds {
		add(f)
		for _, sub := range strings.FieldsFunc(f, func(r rune) bool { return r == '_' || r == '-' }) {
			add(sub)
		}
		// Extract CJK runs and 2-char bigrams for Chinese keyword matching against comments/names
		runes := []rune(f)
		var cjkRun []rune
		flushCJK := func() {
			if len(cjkRun) >= 2 {
				add(string(cjkRun))
				for i := 0; i < len(cjkRun)-1; i++ {
					add(string(cjkRun[i : i+2]))
				}
			}
			cjkRun = cjkRun[:0]
		}
		for _, r := range runes {
			if unicode.Is(unicode.Han, r) {
				cjkRun = append(cjkRun, r)
			} else {
				flushCJK()
			}
		}
		flushCJK()
	}
	return tokens
}

func kbCategoryLabel(cat string) string {
	switch cat {
	case "relation":
		return "表关系"
	case "dict":
		return "字段字典"
	case "sql_template":
		return "查询模板"
	case "doc":
		return "业务文档"
	default:
		return "连接规则"
	}
}

func extractKBTableHints(text string) []string {
	seen := make(map[string]bool)
	var out []string
	cur := make([]byte, 0, 32)
	flush := func() {
		if len(cur) >= 3 {
			tok := strings.ToLower(string(cur))
			if !seen[tok] {
				seen[tok] = true
				out = append(out, tok)
			}
		}
		cur = cur[:0]
	}
	for i := 0; i < len(text); i++ {
		ch := text[i]
		isWord := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-'
		if isWord {
			cur = append(cur, ch)
		} else {
			flush()
		}
	}
	flush()
	return out
}

// BuildKBContext ranks per-connection knowledge base entries against the user query
// and returns the formatted prompt section, table/index identifier hints, and whether a strong relation/template hit occurred.
func BuildKBContext(entries []KBEntryContext, userQuery string, maxBytes int) (string, []string, bool) {
	if len(entries) == 0 {
		return "", nil, false
	}
	if maxBytes <= 0 {
		maxBytes = maxKBSectionBytes
	}
	tokens := tokenizeQuery(userQuery)
	hintTokens := expandDomainTokens(tokens)

	type scoredKB struct {
		entry KBEntryContext
		score int
		idx   int
	}
	scored := make([]scoredKB, 0, len(entries))
	for i, e := range entries {
		sc := 0
		switch e.Category {
		case "relation":
			sc += 12
		case "rule":
			sc += 10
		case "dict", "sql_template":
			sc += 8
		case "doc":
			sc += 4
		}
		titleLower := strings.ToLower(e.Title)
		tagsLower := strings.ToLower(e.Tags)
		contentLower := strings.ToLower(e.Content)
		for _, tok := range tokens {
			if strings.Contains(titleLower, tok) {
				sc += 55
			}
			if strings.Contains(tagsLower, tok) {
				sc += 45
			}
			if strings.Contains(contentLower, tok) {
				sc += 22
			}
		}
		for _, hint := range hintTokens {
			if strings.Contains(titleLower, hint) || strings.Contains(tagsLower, hint) {
				sc += 20
			}
			if strings.Contains(contentLower, hint) {
				sc += 10
			}
		}
		scored = append(scored, scoredKB{entry: e, score: sc, idx: i})
	}

	sort.SliceStable(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		return scored[i].idx < scored[j].idx
	})

	strongHit := false
	if len(scored) > 0 && scored[0].score >= 85 &&
		(scored[0].entry.Category == "relation" || scored[0].entry.Category == "sql_template" || scored[0].entry.Category == "dict") {
		strongHit = true
	}

	var buf strings.Builder
	var hintTexts []string
	included := 0
	maxEntries := 12
	if strongHit {
		maxEntries = 5
	}
	for _, item := range scored {
		if included >= maxEntries {
			break
		}
		e := item.entry
		content := strings.TrimSpace(e.Content)
		if len(content) > 2400 {
			content = truncateUTF8Bytes(content, 2400) + "..."
		}
		tagStr := ""
		if strings.TrimSpace(e.Tags) != "" {
			tagStr = " [" + truncateInline(e.Tags, 60) + "]"
		}
		block := fmt.Sprintf("- 【%s】%s%s\n  %s\n", kbCategoryLabel(e.Category), e.Title, tagStr, strings.ReplaceAll(content, "\n", "\n  "))
		if buf.Len()+len(block) > maxBytes && included > 0 {
			break
		}
		buf.WriteString(block)
		hintTexts = append(hintTexts, e.Title, e.Tags, e.Content)
		included++
	}
	if included == 0 {
		return "", nil, false
	}
	header := fmt.Sprintf("\n[连接知识库（命中 %d/%d 条；请优先直接采用此处的表关联、字段口径与查询模板，无需重复探测已知表）]\n", included, len(entries))
	return header + buf.String(), extractKBTableHints(strings.Join(hintTexts, " ")), strongHit
}

// BuildSQLMemoryContext formats connection-wide MySQL schema memory into a high-density,
// relevance-ranked and byte-budgeted context string suitable for CLI prompts (zero row data, zero secrets).
func BuildSQLMemoryContext(
	connName string,
	snap sqldriver.ConnectionSchemaSnapshot,
	activeDB string,
	notes string,
	userQuery string,
	scope string,
) string {
	return BuildSQLMemoryContextWithKB(connName, snap, activeDB, notes, nil, userQuery, scope)
}

// BuildSQLMemoryContextWithKB combines per-connection knowledge base entries with schema memory,
// boosting tables referenced by matched KB entries so their columns expand immediately.
func BuildSQLMemoryContextWithKB(
	connName string,
	snap sqldriver.ConnectionSchemaSnapshot,
	activeDB string,
	notes string,
	kbEntries []KBEntryContext,
	userQuery string,
	scope string,
) string {
	var b strings.Builder
	tokens := tokenizeQuery(userQuery)
	hintTokens := expandDomainTokens(tokens)
	notesLower := strings.ToLower(notes)
	kbSection, kbHints, strongHit := BuildKBContext(kbEntries, userQuery, maxKBSectionBytes)
	kbHintSet := make(map[string]bool, len(kbHints))
	for _, h := range kbHints {
		kbHintSet[h] = true
	}

	b.WriteString(fmt.Sprintf("数据源: MySQL 连接「%s」\n", connName))
	if strongHit {
		b.WriteString(fmt.Sprintf("上下文范围: 全连接共 %d 个有效库 (%s) — 严禁猜测或编造未列出的库名；知识库已精准命中，仅展开高相关表以加速响应\n", len(snap.Databases), strings.Join(snap.Databases, ", ")))
	} else if scope == "current" && activeDB != "" {
		b.WriteString(fmt.Sprintf("上下文范围: 当前库 `%s`（同连接有效业务库: %s）\n", activeDB, strings.Join(snap.Databases, ", ")))
	} else {
		b.WriteString(fmt.Sprintf("上下文范围: 全连接共 %d 个有效业务库, %d 张表 (%s)\n", len(snap.Databases), len(snap.Tables), strings.Join(snap.Databases, ", ")))
	}

	if kbSection != "" {
		b.WriteString(kbSection)
	}

	if trimmedNotes := strings.TrimSpace(notes); trimmedNotes != "" {
		b.WriteString("\n[已记住的库表关键属性与关联笔记]\n")
		b.WriteString(truncateUTF8Bytes(trimmedNotes, maxNotesBytes))
		b.WriteString("\n")
	}

	// Score candidate tables first so both detailed schemas and directory summary stay compact & relevant
	type scoredTable struct {
		table sqldriver.TableMemory
		score int
	}
	candidates := make([]scoredTable, 0, len(snap.Tables))
	for _, t := range snap.Tables {
		if scope == "current" && activeDB != "" && t.Database != activeDB {
			continue
		}
		sc := 0
		if activeDB != "" && t.Database == activeDB {
			sc += 5
		}
		dbLower := strings.ToLower(t.Database)
		tblLower := strings.ToLower(t.Name)
		tblCmtLower := strings.ToLower(t.Comment)
		if notesLower != "" && strings.Contains(notesLower, tblLower) {
			sc += 30
		}
		if kbHintSet[tblLower] {
			sc += 65
		}
		for _, tok := range tokens {
			if strings.Contains(tblLower, tok) {
				sc += 45
			}
			if strings.Contains(tblCmtLower, tok) {
				sc += 38
			}
			if strings.Contains(dbLower, tok) {
				sc += 20
			}
			for _, c := range t.Columns {
				if strings.Contains(strings.ToLower(c.Name), tok) {
					sc += 18
				}
				if c.Comment != "" && strings.Contains(strings.ToLower(c.Comment), tok) {
					sc += 15
				}
			}
		}
		for _, hint := range hintTokens {
			if strings.EqualFold(tblLower, hint) {
				sc += 40
			} else if strings.Contains(tblLower, hint) {
				sc += 16
			}
			if strings.Contains(tblCmtLower, hint) {
				sc += 10
			}
			for _, c := range t.Columns {
				if strings.Contains(strings.ToLower(c.Name), hint) {
					sc += 6
				}
			}
		}
		candidates = append(candidates, scoredTable{table: t, score: sc})
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if candidates[i].table.Database != candidates[j].table.Database {
			return candidates[i].table.Database < candidates[j].table.Database
		}
		return candidates[i].table.Name < candidates[j].table.Name
	})

	// 1. Expand detailed columns within strict byte budget (trimmed when KB hit strongly)
	maxDetailed := 45
	detailBudget := maxDetailSectionBytes
	colCap := 36
	if strongHit {
		maxDetailed = 16
		detailBudget = 9 * 1024
		colCap = 24
	}
	if len(candidates) < maxDetailed {
		maxDetailed = len(candidates)
	}
	if maxDetailed > 0 {
		var detailBuf strings.Builder
		expandedCount := 0
		for i := 0; i < maxDetailed; i++ {
			t := candidates[i].table
			header := fmt.Sprintf("- `%s`.`%s`", t.Database, t.Name)
			if t.Comment != "" {
				header += " [" + truncateInline(t.Comment, 30) + "]"
			}
			cols := t.Columns
			colLimit := colCap
			if len(cols) < colLimit {
				colLimit = len(cols)
			}
			colParts := make([]string, 0, colLimit)
			for ci := 0; ci < colLimit; ci++ {
				c := cols[ci]
				part := c.Name + " " + c.DataType
				if c.PrimaryKey {
					part += " PK"
				}
				if c.Comment != "" {
					part += " /*" + truncateInline(c.Comment, 20) + "*/"
				}
				colParts = append(colParts, part)
			}
			suffix := ""
			if len(cols) > colLimit {
				suffix = fmt.Sprintf(", ...共%d列", len(cols))
			}
			line := fmt.Sprintf("%s(%s%s)\n", header, strings.Join(colParts, ", "), suffix)
			if detailBuf.Len()+len(line) > detailBudget && expandedCount > 0 {
				break
			}
			detailBuf.WriteString(line)
			expandedCount++
		}
		if expandedCount > 0 {
			b.WriteString(fmt.Sprintf("\n[高相关表字段详情（展开前 %d 张，含类型与注释）]\n", expandedCount))
			b.WriteString(detailBuf.String())
		}
	}

	// 2. Compact table directory (omit bulk directory when KB already strongly matched on huge schemas)
	var dirBuf strings.Builder
	if strongHit && len(snap.Tables) > maxDirectoryAllLimit {
		// Still reserve a compact 1.5KB relevant table name list so the model never guesses non-existent table names
		limit := 40
		if len(candidates) < limit {
			limit = len(candidates)
		}
		byDB := make(map[string][]string)
		usedBytes := 0
		for i := 0; i < limit; i++ {
			t := candidates[i].table
			entry := t.Name
			if usedBytes+len(entry)+2 > 1500 && i > 0 {
				break
			}
			byDB[t.Database] = append(byDB[t.Database], entry)
			usedBytes += len(entry) + 2
		}
		dirBuf.WriteString("\n[高相关候选表清单]\n")
		for _, dbName := range snap.Databases {
			names := byDB[dbName]
			if len(names) == 0 {
				continue
			}
			dirBuf.WriteString(fmt.Sprintf("- %s: %s\n", dbName, strings.Join(names, ", ")))
		}
	} else if len(snap.Tables) <= maxDirectoryAllLimit {
		byDB := make(map[string][]sqldriver.TableMemory)
		for _, t := range snap.Tables {
			byDB[t.Database] = append(byDB[t.Database], t)
		}
		dirBuf.WriteString("\n[全连接库表总览目录]\n")
		for _, dbName := range snap.Databases {
			tbls := byDB[dbName]
			if len(tbls) == 0 {
				continue
			}
			names := make([]string, 0, len(tbls))
			for _, t := range tbls {
				if t.Comment != "" {
					names = append(names, fmt.Sprintf("%s(%s)", t.Name, truncateInline(t.Comment, 16)))
				} else {
					names = append(names, t.Name)
				}
			}
			line := fmt.Sprintf("- %s (%d表): %s\n", dbName, len(tbls), strings.Join(names, ", "))
			if dirBuf.Len()+len(line) > maxDirectoryBytes {
				dirBuf.WriteString(truncateUTF8Bytes(line, maxDirectoryBytes-dirBuf.Len()) + "...\n")
				break
			}
			dirBuf.WriteString(line)
		}
	} else {
		limit := maxDirectoryTopLimit
		if len(candidates) < limit {
			limit = len(candidates)
		}
		byDB := make(map[string][]string)
		shown := 0
		usedBytes := 0
		for i := 0; i < limit; i++ {
			t := candidates[i].table
			entry := t.Name
			if t.Comment != "" {
				entry = fmt.Sprintf("%s(%s)", t.Name, truncateInline(t.Comment, 14))
			}
			if usedBytes+len(entry)+4 > maxDirectoryBytes && shown > 0 {
				break
			}
			byDB[t.Database] = append(byDB[t.Database], entry)
			usedBytes += len(entry) + 2
			shown++
		}
		dirBuf.WriteString(fmt.Sprintf("\n[库表相关性摘要目录（全库共 %d 张表，以下为按问题相关性筛选的前 %d 张；未包含的业务表可提示用户补充表名）]\n", len(snap.Tables), shown))
		for _, dbName := range snap.Databases {
			names := byDB[dbName]
			if len(names) == 0 {
				continue
			}
			dirBuf.WriteString(fmt.Sprintf("- %s: %s\n", dbName, strings.Join(names, ", ")))
		}
	}
	b.WriteString(dirBuf.String())
	return b.String()
}

// BuildESMemoryContext formats connection-wide ES/OpenSearch mapping memory for AI queries.
func BuildESMemoryContext(
	connName string,
	snap esdriver.ClusterMappingSnapshot,
	activeIndex string,
	notes string,
	userQuery string,
	scope string,
) string {
	return BuildESMemoryContextWithKB(connName, snap, activeIndex, notes, nil, userQuery, scope)
}

// BuildESMemoryContextWithKB combines per-connection knowledge base entries with ES mapping memory.
func BuildESMemoryContextWithKB(
	connName string,
	snap esdriver.ClusterMappingSnapshot,
	activeIndex string,
	notes string,
	kbEntries []KBEntryContext,
	userQuery string,
	scope string,
) string {
	var b strings.Builder
	tokens := tokenizeQuery(userQuery)
	kbSection, kbHints, _ := BuildKBContext(kbEntries, userQuery, maxKBSectionBytes)
	kbHintSet := make(map[string]bool, len(kbHints))
	for _, h := range kbHints {
		kbHintSet[h] = true
	}

	b.WriteString(fmt.Sprintf("数据源: ES/OpenSearch 连接「%s」集群=%s 版本=%s\n", connName, snap.ClusterName, snap.Version))
	b.WriteString(fmt.Sprintf("全连接非系统索引共 %d 个\n", len(snap.Indices)))

	if kbSection != "" {
		b.WriteString(kbSection)
	}

	if trimmedNotes := strings.TrimSpace(notes); trimmedNotes != "" {
		b.WriteString("\n[已记住的索引属性与关联笔记]\n")
		b.WriteString(truncateUTF8Bytes(trimmedNotes, maxNotesBytes))
		b.WriteString("\n")
	}

	type scoredIdx struct {
		idx   esdriver.IndexMappingMemory
		score int
	}
	candidates := make([]scoredIdx, 0, len(snap.Indices))
	for _, idx := range snap.Indices {
		if scope == "current" && activeIndex != "" && idx.Index != activeIndex {
			continue
		}
		sc := 0
		if activeIndex != "" && idx.Index == activeIndex {
			sc += 15
		}
		idxLower := strings.ToLower(idx.Index)
		if kbHintSet[idxLower] {
			sc += 65
		}
		for _, tok := range tokens {
			if strings.Contains(idxLower, tok) {
				sc += 40
			}
			for _, f := range idx.Fields {
				if strings.Contains(strings.ToLower(f.Path), tok) {
					sc += 15
				}
			}
		}
		candidates = append(candidates, scoredIdx{idx: idx, score: sc})
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		return candidates[i].idx.Index < candidates[j].idx.Index
	})

	maxIdx := 35
	if len(candidates) < maxIdx {
		maxIdx = len(candidates)
	}
	if maxIdx > 0 {
		var detailBuf strings.Builder
		expanded := 0
		for i := 0; i < maxIdx; i++ {
			idx := candidates[i].idx
			fLimit := 60
			if len(idx.Fields) < fLimit {
				fLimit = len(idx.Fields)
			}
			parts := make([]string, 0, fLimit)
			for fi := 0; fi < fLimit; fi++ {
				parts = append(parts, fmt.Sprintf("%s(%s)", idx.Fields[fi].Path, idx.Fields[fi].Type))
			}
			line := fmt.Sprintf("- %s: %s\n", idx.Index, strings.Join(parts, ", "))
			if detailBuf.Len()+len(line) > maxDetailSectionBytes && expanded > 0 {
				break
			}
			detailBuf.WriteString(line)
			expanded++
		}
		if expanded > 0 {
			b.WriteString(fmt.Sprintf("\n[高相关索引 Mapping 字段（前 %d 个）]\n", expanded))
			b.WriteString(detailBuf.String())
		}
	}

	if len(snap.Indices) > 0 {
		var idxNames []string
		used := 0
		for _, item := range candidates {
			entry := fmt.Sprintf("%s(%d字段)", item.idx.Index, len(item.idx.Fields))
			if used+len(entry)+2 > maxDirectoryBytes && len(idxNames) > 0 {
				break
			}
			idxNames = append(idxNames, entry)
			used += len(entry) + 2
		}
		b.WriteString("\n[索引总览]\n" + strings.Join(idxNames, ", ") + "\n")
	}
	return b.String()
}

func truncateInline(s string, maxRunes int) string {
	s = strings.ReplaceAll(strings.TrimSpace(s), "\n", " ")
	r := []rune(s)
	if len(r) <= maxRunes {
		return s
	}
	return string(r[:maxRunes]) + ".."
}
