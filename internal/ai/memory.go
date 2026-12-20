package ai

import (
	"fmt"
	"sort"
	"strings"
	"unicode"

	esdriver "devdock/internal/drivers/es"
	sqldriver "devdock/internal/drivers/sql"
)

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

// BuildSQLMemoryContext formats connection-wide MySQL schema memory into a high-density,
// relevance-ranked context string suitable for CLI prompts (zero row data, zero secrets).
func BuildSQLMemoryContext(
	connName string,
	snap sqldriver.ConnectionSchemaSnapshot,
	activeDB string,
	notes string,
	userQuery string,
	scope string,
) string {
	var b strings.Builder
	tokens := tokenizeQuery(userQuery)

	b.WriteString(fmt.Sprintf("数据源: MySQL 连接「%s」\n", connName))
	if scope == "current" && activeDB != "" {
		b.WriteString(fmt.Sprintf("上下文范围: 当前库 `%s`（同连接其他业务库: %s）\n", activeDB, strings.Join(snap.Databases, ", ")))
	} else {
		b.WriteString(fmt.Sprintf("上下文范围: 全连接共 %d 个业务库, %d 张表 (%s)\n", len(snap.Databases), len(snap.Tables), strings.Join(snap.Databases, ", ")))
	}

	if strings.TrimSpace(notes) != "" {
		b.WriteString("\n[已记住的库表关键属性与关联笔记]\n")
		b.WriteString(strings.TrimSpace(notes))
		b.WriteString("\n")
	}

	// Group table names per DB for complete directory overview
	byDB := make(map[string][]sqldriver.TableMemory)
	for _, t := range snap.Tables {
		byDB[t.Database] = append(byDB[t.Database], t)
	}

	b.WriteString("\n[全连接库表总览目录]\n")
	for _, dbName := range snap.Databases {
		tbls := byDB[dbName]
		if len(tbls) == 0 {
			continue
		}
		names := make([]string, 0, len(tbls))
		for _, t := range tbls {
			if t.Comment != "" {
				names = append(names, fmt.Sprintf("%s(%s)", t.Name, truncateInline(t.Comment, 18)))
			} else {
				names = append(names, t.Name)
			}
		}
		b.WriteString(fmt.Sprintf("- %s (%d表): %s\n", dbName, len(tbls), strings.Join(names, ", ")))
	}

	// Score candidate tables to expand full columns + comments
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
		for _, tok := range tokens {
			if strings.Contains(tblLower, tok) {
				sc += 40
			}
			if strings.Contains(tblCmtLower, tok) {
				sc += 35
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

	maxDetailed := 60
	if len(candidates) < maxDetailed {
		maxDetailed = len(candidates)
	}
	if maxDetailed > 0 {
		b.WriteString(fmt.Sprintf("\n[高相关表字段详情（展开前 %d 张，含类型与注释）]\n", maxDetailed))
		for i := 0; i < maxDetailed; i++ {
			t := candidates[i].table
			header := fmt.Sprintf("- `%s`.`%s`", t.Database, t.Name)
			if t.Comment != "" {
				header += " [" + t.Comment + "]"
			}
			cols := t.Columns
			colLimit := 45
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
					part += " /*" + truncateInline(c.Comment, 24) + "*/"
				}
				colParts = append(colParts, part)
			}
			suffix := ""
			if len(cols) > colLimit {
				suffix = fmt.Sprintf(", ...共%d列", len(cols))
			}
			b.WriteString(fmt.Sprintf("%s(%s%s)\n", header, strings.Join(colParts, ", "), suffix))
		}
	}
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
	var b strings.Builder
	tokens := tokenizeQuery(userQuery)

	b.WriteString(fmt.Sprintf("数据源: ES/OpenSearch 连接「%s」集群=%s 版本=%s\n", connName, snap.ClusterName, snap.Version))
	b.WriteString(fmt.Sprintf("全连接非系统索引共 %d 个\n", len(snap.Indices)))

	if strings.TrimSpace(notes) != "" {
		b.WriteString("\n[已记住的索引属性与关联笔记]\n")
		b.WriteString(strings.TrimSpace(notes))
		b.WriteString("\n")
	}

	idxNames := make([]string, 0, len(snap.Indices))
	for _, idx := range snap.Indices {
		idxNames = append(idxNames, fmt.Sprintf("%s(%d字段)", idx.Index, len(idx.Fields)))
	}
	if len(idxNames) > 0 {
		b.WriteString("\n[索引总览]\n" + strings.Join(idxNames, ", ") + "\n")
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
		b.WriteString(fmt.Sprintf("\n[高相关索引 Mapping 字段（前 %d 个）]\n", maxIdx))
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
			b.WriteString(fmt.Sprintf("- %s: %s\n", idx.Index, strings.Join(parts, ", ")))
		}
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
