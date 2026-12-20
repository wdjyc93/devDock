package esdriver

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"devdock/internal/storage"
	"devdock/internal/tunnel"
)

const maxResponseBytes = 15 * 1024 * 1024

type TestResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int64  `json:"latency_ms"`
	Version   string `json:"version"`
	Message   string `json:"message,omitempty"`
}

type IndexInfo struct {
	Index          string `json:"index"`
	Health         string `json:"health"`
	Status         string `json:"status"`
	UUID           string `json:"uuid,omitempty"`
	PrimaryShards  int    `json:"pri"`
	ReplicaShards  int    `json:"rep"`
	DocsCount      int64  `json:"docs_count"`
	DocsDeleted    int64  `json:"docs_deleted"`
	StoreSizeBytes int64  `json:"store_size_bytes"`
	IsSystem       bool   `json:"is_system"`
}

type ClusterOverview struct {
	Distribution        string      `json:"distribution"` // elasticsearch | opensearch
	ClusterName         string      `json:"cluster_name"`
	Version             string      `json:"version"`
	Status              string      `json:"status"` // green | yellow | red | unknown
	NumberOfNodes       int         `json:"number_of_nodes"`
	ActivePrimaryShards int         `json:"active_primary_shards"`
	ActiveShards        int         `json:"active_shards"`
	UnassignedShards    int         `json:"unassigned_shards"`
	Indices             []IndexInfo `json:"indices"`
}

type FieldInfo struct {
	Path string `json:"path"`
	Type string `json:"type"`
}

type MappingResult struct {
	Index       string      `json:"index"`
	Fields      []FieldInfo `json:"fields"`
	RawMapping  any         `json:"raw_mapping"`
	RawSettings any         `json:"raw_settings,omitempty"`
}

type HitItem struct {
	Index  string         `json:"_index"`
	ID     string         `json:"_id"`
	Score  *float64       `json:"_score,omitempty"`
	Source map[string]any `json:"_source,omitempty"`
}

type ExecuteRequest struct {
	Method    string `json:"method"`
	Path      string `json:"path"`
	Body      string `json:"body"`
	Confirmed bool   `json:"confirmed"`
}

type ExecuteResult struct {
	StatusCode  int       `json:"status_code"`
	DurationMs  int64     `json:"duration_ms"`
	Method      string    `json:"method"`
	Path        string    `json:"path"`
	IsJSON      bool      `json:"is_json"`
	Formatted   string    `json:"formatted"`
	TookMs      *int64    `json:"took_ms,omitempty"`
	TimedOut    *bool     `json:"timed_out,omitempty"`
	HitsTotal   *int64    `json:"hits_total,omitempty"`
	HitsRel     string    `json:"hits_relation,omitempty"`
	Hits        []HitItem `json:"hits,omitempty"`
	Truncated   bool      `json:"truncated,omitempty"`
	ErrorReason string    `json:"error_reason,omitempty"`
}

type clientEntry struct {
	signature string
	client    *http.Client
	transport *http.Transport
}

type Manager struct {
	tunnels *tunnel.Pool
	mu      sync.Mutex
	clients map[string]*clientEntry
}

func NewManager(tunnels *tunnel.Pool) *Manager {
	return &Manager{
		tunnels: tunnels,
		clients: make(map[string]*clientEntry),
	}
}

func (m *Manager) Evict(connID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if entry, ok := m.clients[connID]; ok {
		entry.transport.CloseIdleConnections()
		delete(m.clients, connID)
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, entry := range m.clients {
		entry.transport.CloseIdleConnections()
		delete(m.clients, id)
	}
}

func (m *Manager) getClient(conn storage.Connection) *http.Client {
	sig := fmt.Sprintf("%s|%v|%v", conn.TunnelID, conn.Config.TLS, conn.Config.SkipTLSVerify)
	if conn.ID != "" {
		m.mu.Lock()
		defer m.mu.Unlock()
		if existing, ok := m.clients[conn.ID]; ok && existing.signature == sig {
			return existing.client
		} else if ok {
			existing.transport.CloseIdleConnections()
		}
		tr := m.newTransport(conn)
		cli := &http.Client{Transport: tr, Timeout: 30 * time.Second}
		m.clients[conn.ID] = &clientEntry{signature: sig, client: cli, transport: tr}
		return cli
	}
	return &http.Client{Transport: m.newTransport(conn), Timeout: 30 * time.Second}
}

func (m *Manager) newTransport(conn storage.Connection) *http.Transport {
	tunnelID := conn.TunnelID
	return &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return m.tunnels.DialContext(ctx, tunnelID, network, addr)
		},
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: conn.Config.SkipTLSVerify, //nolint:gosec // user-controlled toggle for self-signed clusters
		},
		MaxIdleConns:        16,
		IdleConnTimeout:     60 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
	}
}

// BuildBaseURL constructs a clean http(s)://host:port[/prefix] base URL from ConnectionConfig.
func BuildBaseURL(cfg storage.ConnectionConfig) (string, error) {
	rawHost := strings.TrimSpace(cfg.Host)
	if rawHost == "" {
		rawHost = "127.0.0.1"
	}
	// If multiple comma-separated hosts were entered, pick the primary host.
	if idx := strings.Index(rawHost, ","); idx > 0 {
		rawHost = strings.TrimSpace(rawHost[:idx])
	}

	scheme := "http"
	if cfg.TLS {
		scheme = "https"
	}
	if !strings.Contains(rawHost, "://") {
		rawHost = scheme + "://" + rawHost
	} else if cfg.TLS && strings.HasPrefix(strings.ToLower(rawHost), "http://") {
		rawHost = "https://" + rawHost[len("http://"):]
	}

	u, err := url.Parse(rawHost)
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("无效的节点地址: %s", cfg.Host)
	}

	port := cfg.Port
	if port <= 0 {
		port = 9200
	}
	if u.Port() == "" {
		u.Host = net.JoinHostPort(u.Hostname(), strconv.Itoa(port))
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawQuery = ""
	u.Fragment = ""
	return strings.TrimRight(u.String(), "/"), nil
}

func applyAuth(req *http.Request, conn storage.Connection, sec storage.ConnectionSecret) {
	tok := strings.TrimSpace(sec.Token)
	if tok != "" {
		lower := strings.ToLower(tok)
		if strings.HasPrefix(lower, "bearer ") || strings.HasPrefix(lower, "apikey ") || strings.HasPrefix(lower, "basic ") {
			req.Header.Set("Authorization", tok)
		} else {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		return
	}
	if conn.Config.Username != "" || sec.Password != "" {
		req.SetBasicAuth(conn.Config.Username, sec.Password)
	}
}

func normalizeRelativePath(raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		return "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return p
}

func isNDJSONPath(relPath string) bool {
	clean := strings.ToLower(strings.SplitN(relPath, "?", 2)[0])
	return clean == "/_bulk" || strings.HasSuffix(clean, "/_bulk") ||
		clean == "/_msearch" || strings.HasSuffix(clean, "/_msearch")
}

func (m *Manager) doRequest(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, method, relPath string, body []byte, contentType string) (int, []byte, bool, error) {
	base, err := BuildBaseURL(conn.Config)
	if err != nil {
		return 0, nil, false, err
	}
	target := base + normalizeRelativePath(relPath)

	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, target, bodyReader)
	if err != nil {
		return 0, nil, false, err
	}
	req.Header.Set("Accept", "application/json")
	if len(body) > 0 {
		if contentType == "" {
			contentType = "application/json"
		}
		req.Header.Set("Content-Type", contentType)
	}
	applyAuth(req, conn, sec)

	cli := m.getClient(conn)
	resp, err := cli.Do(req)
	if err != nil {
		return 0, nil, false, err
	}
	defer resp.Body.Close()

	limited := io.LimitReader(resp.Body, maxResponseBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		return resp.StatusCode, nil, false, err
	}
	truncated := false
	if len(raw) > maxResponseBytes {
		raw = raw[:maxResponseBytes]
		truncated = true
	}
	return resp.StatusCode, raw, truncated, nil
}

type rootBanner struct {
	ClusterName string `json:"cluster_name"`
	Tagline     string `json:"tagline"`
	Version     struct {
		Number       string `json:"number"`
		Distribution string `json:"distribution"`
	} `json:"version"`
}

func detectDistribution(banner rootBanner) string {
	if strings.EqualFold(banner.Version.Distribution, "opensearch") ||
		strings.Contains(strings.ToLower(banner.Tagline), "opensearch") {
		return "opensearch"
	}
	return "elasticsearch"
}

func extractErrorMessage(status int, raw []byte) string {
	var parsed struct {
		Error any `json:"error"`
	}
	if err := json.Unmarshal(raw, &parsed); err == nil && parsed.Error != nil {
		switch v := parsed.Error.(type) {
		case string:
			return fmt.Sprintf("HTTP %d: %s", status, v)
		case map[string]any:
			reason, _ := v["reason"].(string)
			errType, _ := v["type"].(string)
			if reason != "" && errType != "" {
				return fmt.Sprintf("HTTP %d (%s): %s", status, errType, reason)
			}
			if reason != "" {
				return fmt.Sprintf("HTTP %d: %s", status, reason)
			}
		}
	}
	msg := strings.TrimSpace(string(raw))
	if len(msg) > 220 {
		msg = msg[:220] + "..."
	}
	if msg == "" {
		return fmt.Sprintf("HTTP %d", status)
	}
	return fmt.Sprintf("HTTP %d: %s", status, msg)
}

func (m *Manager) Test(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) TestResult {
	start := time.Now()
	status, raw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/", nil, "")
	lat := time.Since(start).Milliseconds()
	if err != nil {
		return TestResult{OK: false, LatencyMs: lat, Message: err.Error()}
	}
	if status >= 400 {
		return TestResult{OK: false, LatencyMs: lat, Message: extractErrorMessage(status, raw)}
	}
	var banner rootBanner
	if err := json.Unmarshal(raw, &banner); err != nil {
		return TestResult{OK: true, LatencyMs: lat, Version: "HTTP " + strconv.Itoa(status)}
	}
	distLabel := "Elasticsearch"
	if detectDistribution(banner) == "opensearch" {
		distLabel = "OpenSearch"
	}
	ver := strings.TrimSpace(fmt.Sprintf("%s %s", distLabel, banner.Version.Number))
	if banner.ClusterName != "" {
		ver = fmt.Sprintf("%s · %s", ver, banner.ClusterName)
	}
	return TestResult{OK: true, LatencyMs: lat, Version: ver}
}

func (m *Manager) ClusterOverview(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) (ClusterOverview, error) {
	out := ClusterOverview{
		Distribution: "elasticsearch",
		Status:       "unknown",
		Indices:      []IndexInfo{},
	}

	// 1. Root banner
	status, raw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/", nil, "")
	if err != nil {
		return out, err
	}
	if status >= 400 {
		return out, errors.New(extractErrorMessage(status, raw))
	}
	var banner rootBanner
	if err := json.Unmarshal(raw, &banner); err == nil {
		out.Distribution = detectDistribution(banner)
		out.ClusterName = banner.ClusterName
		out.Version = banner.Version.Number
	}

	// 2. Cluster health (best-effort if RBAC restricts _cluster/health)
	if hStatus, hRaw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/_cluster/health", nil, ""); err == nil && hStatus == 200 {
		var health struct {
			ClusterName         string `json:"cluster_name"`
			Status              string `json:"status"`
			NumberOfNodes       int    `json:"number_of_nodes"`
			ActivePrimaryShards int    `json:"active_primary_shards"`
			ActiveShards        int    `json:"active_shards"`
			UnassignedShards    int    `json:"unassigned_shards"`
		}
		if json.Unmarshal(hRaw, &health) == nil {
			if health.ClusterName != "" {
				out.ClusterName = health.ClusterName
			}
			if health.Status != "" {
				out.Status = health.Status
			}
			out.NumberOfNodes = health.NumberOfNodes
			out.ActivePrimaryShards = health.ActivePrimaryShards
			out.ActiveShards = health.ActiveShards
			out.UnassignedShards = health.UnassignedShards
		}
	}

	// 3. Indices via _cat/indices?format=json&bytes=b
	cStatus, cRaw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/_cat/indices?format=json&bytes=b&s=index:asc", nil, "")
	if err == nil && cStatus == 200 {
		var catRows []map[string]any
		if json.Unmarshal(cRaw, &catRows) == nil {
			for _, row := range catRows {
				idxName := strVal(row["index"])
				if idxName == "" {
					continue
				}
				out.Indices = append(out.Indices, IndexInfo{
					Index:          idxName,
					Health:         strVal(row["health"]),
					Status:         strVal(row["status"]),
					UUID:           strVal(row["uuid"]),
					PrimaryShards:  int(int64Val(row["pri"])),
					ReplicaShards:  int(int64Val(row["rep"])),
					DocsCount:      int64Val(row["docs.count"]),
					DocsDeleted:    int64Val(row["docs.deleted"]),
					StoreSizeBytes: int64Val(row["store.size"]),
					IsSystem:       strings.HasPrefix(idxName, "."),
				})
			}
			return out, nil
		}
	}

	// Fallback if _cat/indices is disallowed: list via /_aliases
	if aStatus, aRaw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/_aliases", nil, ""); err == nil && aStatus == 200 {
		var aliasMap map[string]any
		if json.Unmarshal(aRaw, &aliasMap) == nil {
			names := make([]string, 0, len(aliasMap))
			for k := range aliasMap {
				names = append(names, k)
			}
			sort.Strings(names)
			for _, name := range names {
				out.Indices = append(out.Indices, IndexInfo{
					Index:    name,
					Health:   "unknown",
					Status:   "open",
					IsSystem: strings.HasPrefix(name, "."),
				})
			}
		}
	}
	return out, nil
}

func (m *Manager) GetMapping(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, indexName string) (MappingResult, error) {
	idx := strings.TrimSpace(indexName)
	if idx == "" {
		return MappingResult{}, errors.New("index is required")
	}
	escaped := url.PathEscape(idx)
	status, raw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/"+escaped+"/_mapping", nil, "")
	if err != nil {
		return MappingResult{}, err
	}
	if status >= 400 {
		return MappingResult{}, errors.New(extractErrorMessage(status, raw))
	}

	var rawMap map[string]any
	if err := json.Unmarshal(raw, &rawMap); err != nil {
		return MappingResult{}, err
	}

	fieldMap := make(map[string]string)
	for _, v := range rawMap {
		idxObj, ok := v.(map[string]any)
		if !ok {
			continue
		}
		mappings, ok := idxObj["mappings"].(map[string]any)
		if !ok {
			continue
		}
		// ES 7/8/OpenSearch: mappings.properties; ES 6: mappings.<type>.properties
		if props, ok := mappings["properties"].(map[string]any); ok {
			extractMappingProperties("", props, fieldMap)
		} else {
			for _, mv := range mappings {
				if sub, ok := mv.(map[string]any); ok {
					if props, ok := sub["properties"].(map[string]any); ok {
						extractMappingProperties("", props, fieldMap)
					}
				}
			}
		}
	}

	fields := make([]FieldInfo, 0, len(fieldMap))
	for p, t := range fieldMap {
		fields = append(fields, FieldInfo{Path: p, Type: t})
	}
	sort.Slice(fields, func(i, j int) bool {
		return fields[i].Path < fields[j].Path
	})

	var rawSettings any
	if sStatus, sRaw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/"+escaped+"/_settings", nil, ""); err == nil && sStatus == 200 {
		_ = json.Unmarshal(sRaw, &rawSettings)
	}

	return MappingResult{
		Index:       idx,
		Fields:      fields,
		RawMapping:  rawMap,
		RawSettings: rawSettings,
	}, nil
}

func extractMappingProperties(prefix string, props map[string]any, out map[string]string) {
	for name, val := range props {
		def, ok := val.(map[string]any)
		if !ok {
			continue
		}
		fullPath := name
		if prefix != "" {
			fullPath = prefix + "." + name
		}
		fieldType, _ := def["type"].(string)
		if fieldType == "" {
			if _, hasProps := def["properties"]; hasProps {
				fieldType = "object"
			} else {
				fieldType = "unknown"
			}
		}
		out[fullPath] = fieldType

		// Multi-fields such as title.keyword
		if subFields, ok := def["fields"].(map[string]any); ok {
			for sfName, sfVal := range subFields {
				if sfDef, ok := sfVal.(map[string]any); ok {
					sfType, _ := sfDef["type"].(string)
					if sfType == "" {
						sfType = "keyword"
					}
					out[fullPath+"."+sfName] = sfType
				}
			}
		}

		// Nested object/nested properties
		if nestedProps, ok := def["properties"].(map[string]any); ok {
			extractMappingProperties(fullPath, nestedProps, out)
		}
	}
}

func (m *Manager) Execute(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, req ExecuteRequest) (ExecuteResult, error) {
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = http.MethodGet
	}
	relPath := normalizeRelativePath(req.Path)

	var payload []byte
	contentType := "application/json"
	trimmedBody := strings.TrimSpace(req.Body)
	if trimmedBody != "" {
		if isNDJSONPath(relPath) {
			contentType = "application/x-ndjson"
			if !strings.HasSuffix(trimmedBody, "\n") {
				trimmedBody += "\n"
			}
			payload = []byte(trimmedBody)
		} else {
			payload = []byte(trimmedBody)
		}
	}

	start := time.Now()
	status, raw, truncated, err := m.doRequest(ctx, conn, sec, method, relPath, payload, contentType)
	dur := time.Since(start).Milliseconds()
	if err != nil {
		return ExecuteResult{}, err
	}

	return ParseExecuteResult(method, relPath, status, dur, raw, truncated), nil
}

func ParseExecuteResult(method, relPath string, status int, durMs int64, raw []byte, truncated bool) ExecuteResult {
	res := ExecuteResult{
		StatusCode: status,
		DurationMs: durMs,
		Method:     method,
		Path:       relPath,
		Truncated:  truncated,
	}

	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		res.Formatted = ""
		return res
	}

	var anyVal any
	if !truncated && json.Unmarshal(trimmed, &anyVal) == nil {
		res.IsJSON = true
		if pretty, err := json.MarshalIndent(anyVal, "", "  "); err == nil {
			res.Formatted = string(pretty)
		} else {
			res.Formatted = string(trimmed)
		}
		if obj, ok := anyVal.(map[string]any); ok {
			if took, ok := numToInt64(obj["took"]); ok {
				res.TookMs = &took
			}
			if to, ok := obj["timed_out"].(bool); ok {
				res.TimedOut = &to
			}
			if hitsObj, ok := obj["hits"].(map[string]any); ok {
				switch tv := hitsObj["total"].(type) {
				case float64:
					n := int64(tv)
					res.HitsTotal = &n
				case map[string]any:
					if n, ok := numToInt64(tv["value"]); ok {
						res.HitsTotal = &n
					}
					if rel, ok := tv["relation"].(string); ok {
						res.HitsRel = rel
					}
				}
				if rawHits, ok := hitsObj["hits"].([]any); ok {
					items := make([]HitItem, 0, len(rawHits))
					for _, h := range rawHits {
						hm, ok := h.(map[string]any)
						if !ok {
							continue
						}
						item := HitItem{
							Index: strVal(hm["_index"]),
							ID:    strVal(hm["_id"]),
						}
						if sc, ok := hm["_score"].(float64); ok {
							s := sc
							item.Score = &s
						}
						if src, ok := hm["_source"].(map[string]any); ok {
							item.Source = src
						}
						items = append(items, item)
					}
					res.Hits = items
				}
			}
			if status >= 400 {
				res.ErrorReason = extractErrorMessage(status, raw)
			}
		}
		return res
	}

	res.Formatted = string(raw)
	if status >= 400 {
		res.ErrorReason = extractErrorMessage(status, raw)
	}
	return res
}

func strVal(v any) string {
	if v == nil {
		return ""
	}
	switch s := v.(type) {
	case string:
		return s
	default:
		return fmt.Sprintf("%v", s)
	}
}

func int64Val(v any) int64 {
	if n, ok := numToInt64(v); ok {
		return n
	}
	return 0
}

func numToInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case float64:
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	case json.Number:
		if i, err := n.Int64(); err == nil {
			return i, true
		}
	case string:
		s := strings.TrimSpace(n)
		if s == "" || s == "null" {
			return 0, false
		}
		if i, err := strconv.ParseInt(s, 10, 64); err == nil {
			return i, true
		}
	}
	return 0, false
}

type IndexMappingMemory struct {
	Index     string      `json:"index"`
	DocsCount int64       `json:"docs_count,omitempty"`
	Fields    []FieldInfo `json:"fields"`
}

type ClusterMappingSnapshot struct {
	ClusterName string               `json:"cluster_name"`
	Version     string               `json:"version"`
	Indices     []IndexMappingMemory `json:"indices"`
}

// InspectAllMappings fetches all non-system indices and their flattened mapping fields for persistent AI memory.
func (m *Manager) InspectAllMappings(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) (ClusterMappingSnapshot, error) {
	ov, err := m.ClusterOverview(ctx, conn, sec)
	if err != nil {
		return ClusterMappingSnapshot{}, err
	}

	docsByIdx := make(map[string]int64, len(ov.Indices))
	for _, idx := range ov.Indices {
		if !idx.IsSystem {
			docsByIdx[idx.Index] = idx.DocsCount
		}
	}

	status, raw, _, err := m.doRequest(ctx, conn, sec, http.MethodGet, "/_mapping", nil, "")
	if err != nil {
		return ClusterMappingSnapshot{}, err
	}
	if status >= 400 {
		return ClusterMappingSnapshot{}, errors.New(extractErrorMessage(status, raw))
	}

	var rawMap map[string]any
	if err := json.Unmarshal(raw, &rawMap); err != nil {
		return ClusterMappingSnapshot{}, err
	}

	out := ClusterMappingSnapshot{
		ClusterName: ov.ClusterName,
		Version:     ov.Version,
		Indices:     []IndexMappingMemory{},
	}

	names := make([]string, 0, len(rawMap))
	for k := range rawMap {
		if strings.HasPrefix(k, ".") {
			continue
		}
		names = append(names, k)
	}
	sort.Strings(names)

	for _, name := range names {
		idxObj, ok := rawMap[name].(map[string]any)
		if !ok {
			continue
		}
		mappings, ok := idxObj["mappings"].(map[string]any)
		if !ok {
			continue
		}
		fieldMap := make(map[string]string)
		if props, ok := mappings["properties"].(map[string]any); ok {
			extractMappingProperties("", props, fieldMap)
		} else {
			for _, mv := range mappings {
				if sub, ok := mv.(map[string]any); ok {
					if props, ok := sub["properties"].(map[string]any); ok {
						extractMappingProperties("", props, fieldMap)
					}
				}
			}
		}
		fields := make([]FieldInfo, 0, len(fieldMap))
		for p, t := range fieldMap {
			fields = append(fields, FieldInfo{Path: p, Type: t})
		}
		sort.Slice(fields, func(i, j int) bool {
			return fields[i].Path < fields[j].Path
		})
		out.Indices = append(out.Indices, IndexMappingMemory{
			Index:     name,
			DocsCount: docsByIdx[name],
			Fields:    fields,
		})
	}
	return out, nil
}
