package httpdebug

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const maxResponseBytes = 5 * 1024 * 1024 // 5 MB cap for UI preview

var varPlaceholderRe = regexp.MustCompile(`\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}`)

type KeyValue struct {
	Key     string `json:"key"`
	Value   string `json:"value"`
	Enabled bool   `json:"enabled"`
}

type AuthConfig struct {
	Type     string `json:"type"` // none | bearer | basic | apikey
	Token    string `json:"token,omitempty"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	Key      string `json:"key,omitempty"`
	Value    string `json:"value,omitempty"`
	In       string `json:"in,omitempty"` // header | query
}

type Options struct {
	TimeoutMs       int  `json:"timeout_ms,omitempty"`
	FollowRedirects *bool `json:"follow_redirects,omitempty"`
	SkipTLSVerify   bool `json:"skip_tls_verify,omitempty"`
}

type ExecuteRequest struct {
	EnvID      string     `json:"env_id,omitempty"`
	Method     string     `json:"method"`
	URL        string     `json:"url"`
	Params     []KeyValue `json:"params,omitempty"`
	Headers    []KeyValue `json:"headers,omitempty"`
	Auth       AuthConfig `json:"auth,omitempty"`
	BodyType   string     `json:"body_type,omitempty"` // none | json | raw | urlencoded | multipart
	Body       string     `json:"body,omitempty"`
	FormFields []KeyValue `json:"form_fields,omitempty"`
	RawType    string     `json:"raw_type,omitempty"` // text/plain | application/xml | text/html | application/javascript
	Options    Options    `json:"options,omitempty"`
	Confirmed  bool       `json:"confirmed,omitempty"`
}

type ResponseCookie struct {
	Name     string `json:"name"`
	Value    string `json:"value"`
	Domain   string `json:"domain,omitempty"`
	Path     string `json:"path,omitempty"`
	Expires  string `json:"expires,omitempty"`
	HttpOnly bool   `json:"http_only,omitempty"`
	Secure   bool   `json:"secure,omitempty"`
}

type ExecuteResult struct {
	StatusCode      int              `json:"status_code"`
	StatusText      string           `json:"status_text"`
	DurationMs      int64            `json:"duration_ms"`
	TTFBMs          int64            `json:"ttfb_ms"`
	SizeBytes       int64            `json:"size_bytes"`
	ResolvedURL     string           `json:"resolved_url"`
	MissingVars     []string         `json:"missing_vars,omitempty"`
	Headers         []KeyValue       `json:"headers"`
	Cookies         []ResponseCookie `json:"cookies"`
	ContentType     string           `json:"content_type"`
	Body            string           `json:"body"`
	IsBinary        bool             `json:"is_binary"`
	Truncated       bool             `json:"truncated"`
	RequestHeaders  []KeyValue       `json:"request_headers"`
}

// SubstituteVars replaces {{key}} placeholders from vars and records unresolved variable names.
func SubstituteVars(input string, vars map[string]string, missingSet map[string]bool) string {
	if input == "" || !strings.Contains(input, "{{") {
		return input
	}
	return varPlaceholderRe.ReplaceAllStringFunc(input, func(match string) string {
		sub := varPlaceholderRe.FindStringSubmatch(match)
		if len(sub) < 2 {
			return match
		}
		key := sub[1]
		if vars != nil {
			if val, ok := vars[key]; ok {
				return val
			}
		}
		if missingSet != nil {
			missingSet[key] = true
		}
		return match
	})
}

func sortedMissing(missingSet map[string]bool) []string {
	if len(missingSet) == 0 {
		return nil
	}
	out := make([]string, 0, len(missingSet))
	for k := range missingSet {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func normalizeMethod(m string) (string, error) {
	upper := strings.ToUpper(strings.TrimSpace(m))
	if upper == "" {
		return http.MethodGet, nil
	}
	switch upper {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead, http.MethodOptions:
		return upper, nil
	default:
		return "", fmt.Errorf("不支持的 HTTP 方法: %s", m)
	}
}

func Execute(ctx context.Context, req ExecuteRequest, vars map[string]string) (ExecuteResult, error) {
	method, err := normalizeMethod(req.Method)
	if err != nil {
		return ExecuteResult{}, err
	}

	missingSet := make(map[string]bool)
	rawURL := strings.TrimSpace(SubstituteVars(req.URL, vars, missingSet))
	if rawURL == "" {
		return ExecuteResult{}, errors.New("请求 URL 不能为空")
	}
	if !strings.Contains(rawURL, "://") {
		rawURL = "http://" + rawURL
	}
	parsedURL, err := url.Parse(rawURL)
	if err != nil {
		return ExecuteResult{}, fmt.Errorf("无效 URL: %w", err)
	}
	scheme := strings.ToLower(parsedURL.Scheme)
	if scheme != "http" && scheme != "https" {
		return ExecuteResult{}, fmt.Errorf("仅支持 http / https 协议，收到: %s", parsedURL.Scheme)
	}
	if parsedURL.Host == "" {
		return ExecuteResult{}, errors.New("URL 缺少主机地址")
	}

	// Merge enabled query params & API key (if in query).
	// When req.Params defines enabled entries for a key (e.g. from UI URL<->Params sync),
	// replace any pre-existing values for that key in parsedURL instead of duplicating them,
	// while still preserving intentional multi-value entries within req.Params itself.
	query := parsedURL.Query()
	type resolvedParam struct {
		key string
		val string
	}
	resolvedParams := make([]resolvedParam, 0, len(req.Params))
	clearedKeys := make(map[string]bool)
	for _, p := range req.Params {
		if !p.Enabled {
			continue
		}
		k := strings.TrimSpace(SubstituteVars(p.Key, vars, missingSet))
		if k == "" {
			continue
		}
		v := SubstituteVars(p.Value, vars, missingSet)
		if !clearedKeys[k] {
			query.Del(k)
			clearedKeys[k] = true
		}
		resolvedParams = append(resolvedParams, resolvedParam{key: k, val: v})
	}
	for _, rp := range resolvedParams {
		query.Add(rp.key, rp.val)
	}
	if strings.EqualFold(req.Auth.Type, "apikey") && strings.EqualFold(req.Auth.In, "query") {
		ak := strings.TrimSpace(SubstituteVars(req.Auth.Key, vars, missingSet))
		av := SubstituteVars(req.Auth.Value, vars, missingSet)
		if ak != "" {
			query.Set(ak, av)
		}
	}
	parsedURL.RawQuery = query.Encode()
	resolvedURL := parsedURL.String()

	// Build request body
	var bodyReader io.Reader
	var autoContentType string
	bodyType := strings.ToLower(strings.TrimSpace(req.BodyType))
	if bodyType == "" {
		bodyType = "none"
	}
	if method != http.MethodGet && method != http.MethodHead {
		switch bodyType {
		case "json":
			resolvedBody := SubstituteVars(req.Body, vars, missingSet)
			bodyReader = strings.NewReader(resolvedBody)
			autoContentType = "application/json; charset=utf-8"
		case "raw":
			resolvedBody := SubstituteVars(req.Body, vars, missingSet)
			bodyReader = strings.NewReader(resolvedBody)
			if strings.TrimSpace(req.RawType) != "" {
				autoContentType = strings.TrimSpace(req.RawType)
			} else {
				autoContentType = "text/plain; charset=utf-8"
			}
		case "urlencoded":
			vals := url.Values{}
			for _, f := range req.FormFields {
				if !f.Enabled {
					continue
				}
				k := strings.TrimSpace(SubstituteVars(f.Key, vars, missingSet))
				if k == "" {
					continue
				}
				vals.Add(k, SubstituteVars(f.Value, vars, missingSet))
			}
			bodyReader = strings.NewReader(vals.Encode())
			autoContentType = "application/x-www-form-urlencoded"
		case "multipart":
			var buf bytes.Buffer
			mw := multipart.NewWriter(&buf)
			for _, f := range req.FormFields {
				if !f.Enabled {
					continue
				}
				k := strings.TrimSpace(SubstituteVars(f.Key, vars, missingSet))
				if k == "" {
					continue
				}
				_ = mw.WriteField(k, SubstituteVars(f.Value, vars, missingSet))
			}
			_ = mw.Close()
			bodyReader = &buf
			autoContentType = mw.FormDataContentType()
		}
	}

	timeoutMs := req.Options.TimeoutMs
	if timeoutMs <= 0 {
		timeoutMs = 15000
	} else if timeoutMs < 1000 {
		timeoutMs = 1000
	} else if timeoutMs > 120000 {
		timeoutMs = 120000
	}

	reqCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	var ttfbMs int64
	start := time.Now()
	trace := &httptrace.ClientTrace{
		GotFirstResponseByte: func() {
			if ttfbMs == 0 {
				ttfbMs = time.Since(start).Milliseconds()
			}
		},
	}
	reqCtx = httptrace.WithClientTrace(reqCtx, trace)

	httpReq, err := http.NewRequestWithContext(reqCtx, method, resolvedURL, bodyReader)
	if err != nil {
		return ExecuteResult{}, fmt.Errorf("构造请求失败: %w", err)
	}

	hasContentType := false
	hasAuthHeader := false
	hasUserAgent := false
	for _, h := range req.Headers {
		if !h.Enabled {
			continue
		}
		k := strings.TrimSpace(SubstituteVars(h.Key, vars, missingSet))
		if k == "" {
			continue
		}
		v := SubstituteVars(h.Value, vars, missingSet)
		httpReq.Header.Add(k, v)
		lowerK := strings.ToLower(k)
		switch lowerK {
		case "content-type":
			hasContentType = true
		case "authorization":
			hasAuthHeader = true
		case "user-agent":
			hasUserAgent = true
		}
		if lowerK == "host" {
			httpReq.Host = v
		}
	}

	if autoContentType != "" && !hasContentType {
		httpReq.Header.Set("Content-Type", autoContentType)
	}
	if !hasUserAgent {
		httpReq.Header.Set("User-Agent", "DevDock-HTTP/1.0")
	}

	if !hasAuthHeader {
		switch strings.ToLower(strings.TrimSpace(req.Auth.Type)) {
		case "bearer":
			tok := strings.TrimSpace(SubstituteVars(req.Auth.Token, vars, missingSet))
			if tok != "" {
				httpReq.Header.Set("Authorization", "Bearer "+tok)
			}
		case "basic":
			u := SubstituteVars(req.Auth.Username, vars, missingSet)
			p := SubstituteVars(req.Auth.Password, vars, missingSet)
			if u != "" || p != "" {
				creds := base64.StdEncoding.EncodeToString([]byte(u + ":" + p))
				httpReq.Header.Set("Authorization", "Basic "+creds)
			}
		}
	}
	if strings.EqualFold(req.Auth.Type, "apikey") && !strings.EqualFold(req.Auth.In, "query") {
		ak := strings.TrimSpace(SubstituteVars(req.Auth.Key, vars, missingSet))
		av := SubstituteVars(req.Auth.Value, vars, missingSet)
		if ak != "" {
			httpReq.Header.Set(ak, av)
		}
	}

	tr := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
	}
	if req.Options.SkipTLSVerify {
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	defer tr.CloseIdleConnections()

	followRedirects := true
	if req.Options.FollowRedirects != nil {
		followRedirects = *req.Options.FollowRedirects
	}

	client := &http.Client{
		Transport: tr,
	}
	if !followRedirects {
		client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}
	}

	resp, err := client.Do(httpReq)
	if err != nil {
		return ExecuteResult{
			DurationMs:  time.Since(start).Milliseconds(),
			ResolvedURL: resolvedURL,
			MissingVars: sortedMissing(missingSet),
		}, err
	}
	defer resp.Body.Close()

	limited := io.LimitReader(resp.Body, maxResponseBytes+1)
	rawBytes, readErr := io.ReadAll(limited)
	durationMs := time.Since(start).Milliseconds()
	if readErr != nil {
		return ExecuteResult{
			StatusCode:  resp.StatusCode,
			StatusText:  resp.Status,
			DurationMs:  durationMs,
			TTFBMs:      ttfbMs,
			ResolvedURL: resolvedURL,
			MissingVars: sortedMissing(missingSet),
		}, fmt.Errorf("读取响应失败: %w", readErr)
	}

	truncated := false
	if len(rawBytes) > maxResponseBytes {
		truncated = true
		rawBytes = rawBytes[:maxResponseBytes]
	}

	respHeaders := make([]KeyValue, 0, len(resp.Header))
	headerKeys := make([]string, 0, len(resp.Header))
	for k := range resp.Header {
		headerKeys = append(headerKeys, k)
	}
	sort.Strings(headerKeys)
	for _, k := range headerKeys {
		for _, v := range resp.Header[k] {
			respHeaders = append(respHeaders, KeyValue{Key: k, Value: v, Enabled: true})
		}
	}

	reqHeaders := make([]KeyValue, 0, len(httpReq.Header))
	reqKeys := make([]string, 0, len(httpReq.Header))
	for k := range httpReq.Header {
		reqKeys = append(reqKeys, k)
	}
	sort.Strings(reqKeys)
	for _, k := range reqKeys {
		for _, v := range httpReq.Header[k] {
			reqHeaders = append(reqHeaders, KeyValue{Key: k, Value: v, Enabled: true})
		}
	}

	cookies := make([]ResponseCookie, 0, len(resp.Cookies()))
	for _, c := range resp.Cookies() {
		exp := ""
		if !c.Expires.IsZero() {
			exp = c.Expires.UTC().Format(time.RFC3339)
		}
		cookies = append(cookies, ResponseCookie{
			Name:     c.Name,
			Value:    c.Value,
			Domain:   c.Domain,
			Path:     c.Path,
			Expires:  exp,
			HttpOnly: c.HttpOnly,
			Secure:   c.Secure,
		})
	}

	ct := resp.Header.Get("Content-Type")
	isBinary := !isTextualResponse(ct, rawBytes)
	bodyText := ""
	if isBinary {
		bodyText = fmt.Sprintf("[二进制响应内容：%s，共 %d 字节]", ct, len(rawBytes))
	} else {
		bodyText = string(rawBytes)
	}

	if ttfbMs == 0 {
		ttfbMs = durationMs
	}

	return ExecuteResult{
		StatusCode:     resp.StatusCode,
		StatusText:     resp.Status,
		DurationMs:     durationMs,
		TTFBMs:         ttfbMs,
		SizeBytes:      int64(len(rawBytes)),
		ResolvedURL:    resolvedURL,
		MissingVars:    sortedMissing(missingSet),
		Headers:        respHeaders,
		Cookies:        cookies,
		ContentType:    ct,
		Body:           bodyText,
		IsBinary:       isBinary,
		Truncated:      truncated,
		RequestHeaders: reqHeaders,
	}, nil
}

func isTextualResponse(contentType string, data []byte) bool {
	if len(data) == 0 {
		return true
	}
	lowerCT := strings.ToLower(contentType)
	if strings.Contains(lowerCT, "json") ||
		strings.Contains(lowerCT, "xml") ||
		strings.Contains(lowerCT, "text/") ||
		strings.Contains(lowerCT, "javascript") ||
		strings.Contains(lowerCT, "x-www-form-urlencoded") ||
		strings.Contains(lowerCT, "svg") {
		return true
	}
	if strings.HasPrefix(lowerCT, "image/") ||
		strings.HasPrefix(lowerCT, "audio/") ||
		strings.HasPrefix(lowerCT, "video/") ||
		strings.Contains(lowerCT, "octet-stream") ||
		strings.Contains(lowerCT, "pdf") ||
		strings.Contains(lowerCT, "zip") {
		return false
	}
	if !utf8.Valid(data) {
		return false
	}
	// Check for NUL bytes
	if bytes.IndexByte(data, 0) >= 0 {
		return false
	}
	return true
}
