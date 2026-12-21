package ai

import (
	"encoding/json"
	"regexp"
	"strings"
)

// DevDockQuerySpec represents one read-only query requested by the AI via a ```devdock_query block.
type DevDockQuerySpec struct {
	Database string `json:"database,omitempty"`
	SQL      string `json:"sql,omitempty"`
	Method   string `json:"method,omitempty"`
	Path     string `json:"path,omitempty"`
	Body     string `json:"body,omitempty"`
	Raw      string `json:"-"`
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
		if spec.SQL != "" || spec.Path != "" {
			out = append(out, spec)
		}
	}
	return out
}

func parseDevDockQueryBody(raw string) DevDockQuerySpec {
	spec := DevDockQuerySpec{Raw: raw}
	if strings.HasPrefix(raw, "{") {
		var payload struct {
			Database string          `json:"database"`
			DB       string          `json:"db"`
			SQL      string          `json:"sql"`
			Query    string          `json:"query"`
			Method   string          `json:"method"`
			Path     string          `json:"path"`
			Body     json.RawMessage `json:"body"`
		}
		if json.Unmarshal([]byte(raw), &payload) == nil {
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

// DevDockQueryStreamFilter incrementally filters ```devdock_query ... ``` blocks out of streamed prose.
type DevDockQueryStreamFilter struct {
	lineBuf      string
	inQueryFence bool
	pendingBlock strings.Builder
	onStartBlock func()
}

// NewDevDockQueryStreamFilter builds a stream filter that swallows devdock_query fences.
func NewDevDockQueryStreamFilter(onStartBlock func()) *DevDockQueryStreamFilter {
	return &DevDockQueryStreamFilter{onStartBlock: onStartBlock}
}

// Write consumes a delta chunk and returns text safe to emit immediately to the UI.
func (f *DevDockQueryStreamFilter) Write(chunk string) string {
	var out strings.Builder
	f.lineBuf += chunk

	for {
		idx := strings.IndexByte(f.lineBuf, '\n')
		if idx == -1 {
			// Still accumulating partial line: flush immediately only if outside query fence
			// and it clearly cannot turn into a opening ```devdock_query fence.
			if !f.inQueryFence && !couldBecomeQueryFenceStart(f.lineBuf) {
				out.WriteString(f.lineBuf)
				f.lineBuf = ""
			}
			break
		}

		lineWithNL := f.lineBuf[:idx+1]
		f.lineBuf = f.lineBuf[idx+1:]
		trimmed := strings.TrimSpace(lineWithNL)

		if f.inQueryFence {
			if strings.HasPrefix(trimmed, "```") && strings.Trim(trimmed, "`") == "" {
				f.inQueryFence = false
				f.pendingBlock.Reset()
			} else {
				f.pendingBlock.WriteString(lineWithNL)
			}
			continue
		}

		if isQueryFenceStartLine(trimmed) {
			f.inQueryFence = true
			f.pendingBlock.Reset()
			if f.onStartBlock != nil {
				f.onStartBlock()
			}
			continue
		}

		out.WriteString(lineWithNL)
	}

	return out.String()
}

// Flush drains any remaining buffered text when a stream finishes.
func (f *DevDockQueryStreamFilter) Flush() string {
	if f.inQueryFence {
		// Unclosed devdock_query fence at EOF: hide incomplete tool fence cleanly.
		f.inQueryFence = false
		f.pendingBlock.Reset()
		f.lineBuf = ""
		return ""
	}
	rem := f.lineBuf
	f.lineBuf = ""
	return rem
}

func isQueryFenceStartLine(trimmed string) bool {
	if !strings.HasPrefix(trimmed, "```") {
		return false
	}
	lang := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(trimmed, "```")))
	return lang == "devdock_query" || strings.HasPrefix(lang, "devdock_query ")
}

func couldBecomeQueryFenceStart(partial string) bool {
	if partial == "" {
		return false
	}
	trimmed := strings.TrimLeft(partial, " \t\r")
	if trimmed == "" {
		// Wait briefly on leading spaces at start of line
		return len(partial) <= 4
	}
	if !strings.HasPrefix(trimmed, "`") {
		return false
	}
	const target = "```devdock_query"
	lower := strings.ToLower(trimmed)
	if len(lower) <= len(target) {
		return strings.HasPrefix(target, lower)
	}
	return isQueryFenceStartLine(lower)
}
