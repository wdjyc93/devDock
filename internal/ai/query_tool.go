package ai

import (
	"encoding/json"
	"regexp"
	"strings"
)

// DevDockQuerySpec represents one read-only query requested by the AI via a ```devdock_query block.
type DevDockQuerySpec struct {
	Database  string `json:"database,omitempty"`
	SQL       string `json:"sql,omitempty"`
	Method    string `json:"method,omitempty"`
	Path      string `json:"path,omitempty"`
	Body      string `json:"body,omitempty"`
	FSAction  string `json:"fs_action,omitempty"`
	Keyword   string `json:"keyword,omitempty"`
	StartLine int    `json:"start_line,omitempty"`
	EndLine   int    `json:"end_line,omitempty"`
	Raw       string `json:"-"`
}

// DevDockDocEditSpec represents one workspace document edit requested by the AI via a devdock_doc_edit block.
type DevDockDocEditSpec struct {
	Mode    string `json:"mode"` // replace | append
	Content string `json:"content"`
	Raw     string `json:"-"`
}

var devdockFenceRe = regexp.MustCompile("(?is)```\\s*devdock_query\\s*\\r?\\n([\\s\\S]*?)```")

// ExtractDevDockQueries parses all completed ```devdock_query ... ``` blocks from model output.
func ExtractDevDockQueries(markdown string) []DevDockQuerySpec {
	matches := devdockFenceRe.FindAllStringSubmatch(markdown, -1)
	if len(matches) == 0 {
		return nil
	}
	out := make([]DevDockQuerySpec, 0, len(matches))
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		raw := strings.TrimSpace(m[1])
		if raw == "" {
			continue
		}
		spec := parseDevDockQueryBody(raw)
		if spec.SQL != "" || spec.Path != "" || spec.FSAction != "" {
			out = append(out, spec)
		}
	}
	return out
}

var docEditModeRe = regexp.MustCompile(`(?i)"mode"\s*:\s*"(append|replace)"`)
var docEditContentRe = regexp.MustCompile(`(?s)"content"\s*:\s*"([\s\S]*)"\s*,?\s*\}?\s*$`)

// ParseDevDockDocEditBody parses the inner body of a devdock_doc_edit block.
func ParseDevDockDocEditBody(raw string) (DevDockDocEditSpec, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return DevDockDocEditSpec{}, false
	}
	spec := DevDockDocEditSpec{Mode: "replace", Raw: raw}
	if strings.HasPrefix(trimmed, "{") {
		var payload struct {
			Mode    string `json:"mode"`
			Content string `json:"content"`
			Text    string `json:"text"`
		}
		if json.Unmarshal([]byte(trimmed), &payload) == nil {
			mode := strings.ToLower(strings.TrimSpace(payload.Mode))
			if mode == "append" || mode == "replace" {
				spec.Mode = mode
			}
			content := payload.Content
			if content == "" {
				content = payload.Text
			}
			if strings.TrimSpace(content) != "" {
				spec.Content = content
				return spec, true
			}
			return DevDockDocEditSpec{}, false
		}
		// Fallback when model wrote raw unescaped newlines inside JSON "content"
		if m := docEditModeRe.FindStringSubmatch(trimmed); len(m) >= 2 {
			spec.Mode = strings.ToLower(m[1])
		}
		if cm := docEditContentRe.FindStringSubmatch(trimmed); len(cm) >= 2 {
			extracted := strings.ReplaceAll(cm[1], `\"`, `"`)
			extracted = strings.ReplaceAll(extracted, `\n`, "\n")
			if strings.TrimSpace(extracted) != "" {
				spec.Content = extracted
				return spec, true
			}
		}
	}
	// Fallback: treat raw body as content when model emitted plain markdown/text.
	spec.Content = raw
	return spec, strings.TrimSpace(spec.Content) != ""
}

func parseDevDockQueryBody(raw string) DevDockQuerySpec {
	spec := DevDockQuerySpec{Raw: raw}
	if strings.HasPrefix(raw, "{") {
		var payload struct {
			Database  string          `json:"database"`
			DB        string          `json:"db"`
			SQL       string          `json:"sql"`
			Query     string          `json:"query"`
			Method    string          `json:"method"`
			Path      string          `json:"path"`
			Body      json.RawMessage `json:"body"`
			FSAction  string          `json:"fs_action"`
			Action    string          `json:"action"`
			Keyword   string          `json:"keyword"`
			Pattern   string          `json:"pattern"`
			StartLine int             `json:"start_line"`
			EndLine   int             `json:"end_line"`
		}
		if json.Unmarshal([]byte(raw), &payload) == nil {
			fsAction := strings.ToLower(strings.TrimSpace(payload.FSAction))
			if fsAction == "" {
				fsAction = strings.ToLower(strings.TrimSpace(payload.Action))
			}
			if fsAction == "list" || fsAction == "read" || fsAction == "search" {
				spec.FSAction = fsAction
				spec.Path = strings.TrimSpace(payload.Path)
				spec.Keyword = strings.TrimSpace(payload.Keyword)
				if spec.Keyword == "" {
					spec.Keyword = strings.TrimSpace(payload.Pattern)
				}
				if spec.Keyword == "" {
					spec.Keyword = strings.TrimSpace(payload.Query)
				}
				spec.StartLine = payload.StartLine
				spec.EndLine = payload.EndLine
				return spec
			}
			spec.Database = strings.TrimSpace(payload.Database)
			if spec.Database == "" {
				spec.Database = strings.TrimSpace(payload.DB)
			}
			sqlText := strings.TrimSpace(payload.SQL)
			if sqlText == "" {
				sqlText = strings.TrimSpace(payload.Query)
			}
			if sqlText != "" {
				spec.SQL = sqlText
				return spec
			}
			pathText := strings.TrimSpace(payload.Path)
			methodText := strings.ToUpper(strings.TrimSpace(payload.Method))
			if pathText != "" || methodText != "" {
				if methodText == "" {
					methodText = "GET"
				}
				if pathText == "" {
					pathText = "/"
				}
				spec.Method = methodText
				spec.Path = pathText
				if len(payload.Body) > 0 && string(payload.Body) != "null" {
					bodyStr := strings.TrimSpace(string(payload.Body))
					if strings.HasPrefix(bodyStr, "\"") {
						var unquoted string
						if json.Unmarshal(payload.Body, &unquoted) == nil {
							bodyStr = unquoted
						}
					}
					spec.Body = strings.TrimSpace(bodyStr)
				}
				return spec
			}
		}
	}

	// Kibana DevTools fallback: first line is "GET /_cat/indices" or "POST /idx/_search"
	lines := strings.Split(raw, "\n")
	first := strings.TrimSpace(lines[0])
	fields := strings.Fields(first)
	if len(fields) >= 2 {
		verb := strings.ToUpper(fields[0])
		if (verb == "GET" || verb == "POST" || verb == "HEAD" || verb == "PUT" || verb == "DELETE") && strings.HasPrefix(fields[1], "/") {
			spec.Method = verb
			spec.Path = fields[1]
			if len(lines) > 1 {
				spec.Body = strings.TrimSpace(strings.Join(lines[1:], "\n"))
			}
			return spec
		}
	}

	// Plain SQL fallback
	spec.SQL = raw
	return spec
}

// DevDockToolStreamFilter incrementally filters ```devdock_query / ```devdock_doc_edit blocks out of streamed prose.
type DevDockToolStreamFilter struct {
	lineBuf      string
	activeFence  string
	fenceLen     int
	pendingBlock strings.Builder
	targets      map[string]bool
	onStartBlock func(kind string)
	onEndBlock   func(kind, body string)
}

// DevDockQueryStreamFilter aliases DevDockToolStreamFilter for backwards compatibility.
type DevDockQueryStreamFilter = DevDockToolStreamFilter

// NewDevDockQueryStreamFilter builds a stream filter that swallows devdock_query fences.
func NewDevDockQueryStreamFilter(onStartBlock func()) *DevDockQueryStreamFilter {
	return NewDevDockToolStreamFilter([]string{"devdock_query"}, func(string) {
		if onStartBlock != nil {
			onStartBlock()
		}
	}, nil)
}

// NewDevDockToolStreamFilter builds a stream filter that swallows specified devdock tool fences.
func NewDevDockToolStreamFilter(
	fences []string,
	onStartBlock func(kind string),
	onEndBlock func(kind, body string),
) *DevDockToolStreamFilter {
	targets := make(map[string]bool, len(fences))
	for _, f := range fences {
		name := strings.ToLower(strings.TrimSpace(f))
		if name != "" {
			targets[name] = true
		}
	}
	return &DevDockToolStreamFilter{
		targets:      targets,
		onStartBlock: onStartBlock,
		onEndBlock:   onEndBlock,
	}
}

// Write consumes a delta chunk and returns text safe to emit immediately to the UI.
func (f *DevDockToolStreamFilter) Write(chunk string) string {
	var out strings.Builder
	f.lineBuf += chunk

	for {
		idx := strings.IndexByte(f.lineBuf, '\n')
		if idx == -1 {
			if f.activeFence == "" && !couldBecomeToolFenceStart(f.lineBuf, f.targets) {
				out.WriteString(f.lineBuf)
				f.lineBuf = ""
			}
			break
		}

		lineWithNL := f.lineBuf[:idx+1]
		f.lineBuf = f.lineBuf[idx+1:]
		trimmed := strings.TrimSpace(lineWithNL)

		if f.activeFence != "" {
			tickCount := countLeadingBackticks(trimmed)
			if tickCount >= f.fenceLen && strings.Trim(trimmed, "`") == "" {
				kind := f.activeFence
				body := f.pendingBlock.String()
				f.activeFence = ""
				f.fenceLen = 0
				f.pendingBlock.Reset()
				if f.onEndBlock != nil {
					f.onEndBlock(kind, body)
				}
			} else {
				f.pendingBlock.WriteString(lineWithNL)
			}
			continue
		}

		if kind, tickCount, ok := matchToolFenceStart(trimmed, f.targets); ok {
			f.activeFence = kind
			f.fenceLen = tickCount
			f.pendingBlock.Reset()
			if f.onStartBlock != nil {
				f.onStartBlock(kind)
			}
			continue
		}

		out.WriteString(lineWithNL)
	}

	return out.String()
}

// Flush drains any remaining buffered text when a stream finishes.
func (f *DevDockToolStreamFilter) Flush() string {
	if f.activeFence != "" {
		f.activeFence = ""
		f.fenceLen = 0
		f.pendingBlock.Reset()
		f.lineBuf = ""
		return ""
	}
	rem := f.lineBuf
	f.lineBuf = ""
	return rem
}

func countLeadingBackticks(s string) int {
	n := 0
	for n < len(s) && s[n] == '`' {
		n++
	}
	return n
}

func matchToolFenceStart(trimmed string, targets map[string]bool) (string, int, bool) {
	tickCount := countLeadingBackticks(trimmed)
	if tickCount < 3 {
		return "", 0, false
	}
	rest := strings.ToLower(strings.TrimSpace(trimmed[tickCount:]))
	if rest == "" {
		return "", 0, false
	}
	lang := rest
	if sp := strings.IndexAny(rest, " \t"); sp >= 0 {
		lang = rest[:sp]
	}
	if targets[lang] {
		return lang, tickCount, true
	}
	return "", 0, false
}

func couldBecomeToolFenceStart(partial string, targets map[string]bool) bool {
	if partial == "" {
		return false
	}
	trimmed := strings.TrimLeft(partial, " \t\r")
	if trimmed == "" {
		return len(partial) <= 4
	}
	if !strings.HasPrefix(trimmed, "`") {
		return false
	}
	tickCount := countLeadingBackticks(trimmed)
	rest := strings.ToLower(strings.TrimLeft(trimmed[tickCount:], " \t"))
	if rest == "" {
		// Wait until backtick run + language name begins
		return tickCount <= 6
	}
	for name := range targets {
		if len(rest) <= len(name) && strings.HasPrefix(name, rest) {
			return true
		}
		if strings.HasPrefix(rest, name+" ") || strings.HasPrefix(rest, name+"\t") || rest == name {
			return tickCount >= 3
		}
	}
	return false
}
