package jumpserver

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Config stores non-secret JumpServer integration metadata.
type Config struct {
	BaseURL        string `json:"base_url"`
	DefaultEnvID   string `json:"default_env_id,omitempty"`
	SkipTLSVerify  bool   `json:"skip_tls_verify,omitempty"`
	ProxyURL       string `json:"proxy_url,omitempty"`
	PreferReusable *bool  `json:"prefer_reusable,omitempty"`
}

// BoolPtr returns a pointer to v.
func BoolPtr(v bool) *bool { return &v }

// ShouldPreferReusable defaults to true when unset (including legacy saved configs),
// and respects explicit false when the user turns it off.
func (c Config) ShouldPreferReusable() bool {
	return c.PreferReusable == nil || *c.PreferReusable
}

// Secret stores encrypted JumpServer API Access Key credentials.
type Secret struct {
	KeyID     string `json:"key_id"`
	SecretKey string `json:"secret_key"`
}

type UserProfile struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Username string `json:"username"`
	Email    string `json:"email"`
}

type AssetAccount struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Username string `json:"username"`
	Alias    string `json:"alias"`
	HasSecret bool  `json:"has_secret"`
}

type Asset struct {
	ID         string         `json:"id"`
	Name       string         `json:"name"`
	Address    string         `json:"address"`
	Category   string         `json:"category"` // database | host | ...
	Type       string         `json:"type"`     // mysql | redis | linux | ...
	DevDockType string        `json:"devdock_type"` // mysql | redis | ssh | es
	Protocol   string         `json:"protocol"`
	Port       int            `json:"port"`
	DBName     string         `json:"db_name,omitempty"`
	Accounts   []AssetAccount `json:"accounts"`
	Comment    string         `json:"comment,omitempty"`
}

type TokenCredentials struct {
	TokenID     string `json:"token_id"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Username    string `json:"username"`
	Password    string `json:"password"`
	Database    string `json:"database,omitempty"`
	Protocol    string `json:"protocol,omitempty"`
	DateExpired string `json:"date_expired,omitempty"`
	IsReusable  bool   `json:"is_reusable,omitempty"`
}

// MFARequiredError indicates JumpServer requires a 6-digit OTP/MFA verification code before issuing a connection token.
type MFARequiredError struct {
	Message string
	Choices []string
}

func (e *MFARequiredError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return "JumpServer 需要 MFA 动态验证码"
}

// Client talks to JumpServer v2/v3/v4 REST API using official HTTPSignature (HMAC-SHA256) + stateful CookieJar.
type Client struct {
	baseURL        string
	keyID          string
	secretKey      string
	preferReusable bool
	httpClient     *http.Client
}

func NewClient(cfg Config, sec Secret) (*Client, error) {
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if base == "" {
		return nil, errors.New("JumpServer 地址不能为空")
	}
	if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		base = "https://" + base
	}
	if strings.TrimSpace(sec.KeyID) == "" || strings.TrimSpace(sec.SecretKey) == "" {
		return nil, errors.New("JumpServer Access Key ID 与 Secret 不能为空")
	}

	jar, _ := cookiejar.New(nil)
	proxyFn := http.ProxyFromEnvironment
	if p := strings.TrimSpace(cfg.ProxyURL); p != "" {
		if parsed, perr := url.Parse(p); perr == nil {
			proxyFn = http.ProxyURL(parsed)
		}
	} else if sysProxyFn := detectSystemProxyFunc(); sysProxyFn != nil {
		proxyFn = sysProxyFn
	}
	tr := &http.Transport{
		Proxy: proxyFn,
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: cfg.SkipTLSVerify, //nolint:gosec
		},
	}
	return &Client{
		baseURL:        base,
		keyID:          strings.TrimSpace(sec.KeyID),
		secretKey:      strings.TrimSpace(sec.SecretKey),
		preferReusable: cfg.ShouldPreferReusable(),
		httpClient: &http.Client{
			Timeout:   20 * time.Second,
			Jar:       jar,
			Transport: tr,
		},
	}, nil
}

func parseWindowsProxyServer(raw string) *url.URL {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	if !strings.Contains(trimmed, "=") {
		cand := trimmed
		if !strings.Contains(cand, "://") {
			cand = "http://" + cand
		}
		if u, err := url.Parse(cand); err == nil && u.Host != "" {
			return u
		}
		return nil
	}
	byScheme := map[string]string{}
	for _, entry := range strings.Split(trimmed, ";") {
		parts := strings.SplitN(strings.TrimSpace(entry), "=", 2)
		if len(parts) != 2 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(parts[0]))
		v := strings.TrimSpace(parts[1])
		if k != "" && v != "" {
			byScheme[k] = v
		}
	}
	for _, key := range []string{"https", "http", "socks"} {
		val := byScheme[key]
		if val == "" {
			continue
		}
		cand := val
		if !strings.Contains(cand, "://") {
			if key == "socks" {
				cand = "socks5://" + cand
			} else {
				cand = "http://" + cand
			}
		}
		if u, err := url.Parse(cand); err == nil && u.Host != "" {
			return u
		}
	}
	return nil
}

func parseWindowsProxyOverrides(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ";") {
		if t := strings.ToLower(strings.TrimSpace(part)); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func shouldBypassWindowsProxy(host string, overrides []string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" {
		return false
	}
	if h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return true
	}
	for _, rule := range overrides {
		if rule == "<local>" {
			if !strings.Contains(h, ".") {
				return true
			}
			continue
		}
		if rule == h {
			return true
		}
		if strings.HasPrefix(rule, "*.") && strings.HasSuffix(h, rule[1:]) {
			return true
		}
		if strings.HasSuffix(rule, "*") && strings.HasPrefix(h, strings.TrimSuffix(rule, "*")) {
			return true
		}
	}
	return false
}

func (c *Client) doSigned(ctx context.Context, method, apiPath string, body any) (int, []byte, error) {
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}

	fullURL := c.baseURL + apiPath
	req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
	if err != nil {
		return 0, nil, err
	}

	dateStr := time.Now().UTC().Format(http.TimeFormat)
	req.Header.Set("Date", dateStr)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	// Attach CSRF token cookie if server sets one
	if parsedURL, perr := url.Parse(fullURL); perr == nil && c.httpClient.Jar != nil {
		for _, ck := range c.httpClient.Jar.Cookies(parsedURL) {
			if ck.Name == "jms_csrftoken" || ck.Name == "csrftoken" {
				req.Header.Set("X-CSRFToken", ck.Value)
			}
		}
	}

	requestTarget := fmt.Sprintf("%s %s", strings.ToLower(req.Method), req.URL.RequestURI())
	stringToSign := fmt.Sprintf("(request-target): %s\naccept: %s\ndate: %s", requestTarget, "application/json", dateStr)

	mac := hmac.New(sha256.New, []byte(c.secretKey))
	mac.Write([]byte(stringToSign))
	sig := base64.StdEncoding.EncodeToString(mac.Sum(nil))

	authHeader := fmt.Sprintf(
		`Signature keyId="%s",algorithm="hmac-sha256",headers="(request-target) accept date",signature="%s"`,
		c.keyID, sig,
	)
	req.Header.Set("Authorization", authHeader)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	return resp.StatusCode, respBytes, err
}

// VerifyProfile validates the Access Key against JumpServer /api/v1/users/profile/.
func (c *Client) VerifyProfile(ctx context.Context) (UserProfile, error) {
	status, raw, err := c.doSigned(ctx, http.MethodGet, "/api/v1/users/profile/", nil)
	if err != nil {
		return UserProfile{}, err
	}
	if status < 200 || status >= 300 {
		return UserProfile{}, fmt.Errorf("JumpServer 认证失败 (HTTP %d): %s", status, extractErrorMsg(raw))
	}
	var prof UserProfile
	if err := json.Unmarshal(raw, &prof); err != nil {
		return UserProfile{}, err
	}
	return prof, nil
}

// ListPermAssets lists database/redis/ssh assets authorized for the current JumpServer user.
func (c *Client) ListPermAssets(ctx context.Context, search string) ([]Asset, error) {
	q := url.Values{}
	q.Set("limit", "100")
	q.Set("offset", "0")
	if strings.TrimSpace(search) != "" {
		q.Set("search", strings.TrimSpace(search))
	}
	endpoint := "/api/v1/perms/users/self/assets/?" + q.Encode()
	status, raw, err := c.doSigned(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("拉取 JumpServer 资产失败 (HTTP %d): %s", status, extractErrorMsg(raw))
	}

	// Support both paginated {"results": [...]} and direct [...] JSON array
	var items []map[string]any
	var paged struct {
		Results []map[string]any `json:"results"`
	}
	if err := json.Unmarshal(raw, &paged); err == nil && paged.Results != nil {
		items = paged.Results
	} else if err := json.Unmarshal(raw, &items); err != nil {
		return nil, fmt.Errorf("解析资产响应失败: %w", err)
	}

	assets := make([]Asset, 0, len(items))
	for _, it := range items {
		a := normalizeAsset(it)
		if a.ID == "" || a.DevDockType == "" {
			continue
		}
		assets = append(assets, a)
	}
	return assets, nil
}

// GetAssetDetail fetches authorized accounts, protocol port, and spec_info for an asset.
func (c *Client) GetAssetDetail(ctx context.Context, assetID string) (Asset, error) {
	status, raw, err := c.doSigned(ctx, http.MethodGet, "/api/v1/perms/users/self/assets/"+url.PathEscape(assetID)+"/", nil)
	if err != nil {
		return Asset{}, err
	}
	if status < 200 || status >= 300 {
		return Asset{}, fmt.Errorf("获取资产详情失败 (HTTP %d): %s", status, extractErrorMsg(raw))
	}
	var item map[string]any
	if err := json.Unmarshal(raw, &item); err != nil {
		return Asset{}, err
	}
	return normalizeAsset(item), nil
}

// VerifyMFA submits a 6-digit TOTP/OTP code on the current JumpServer session.
func (c *Client) VerifyMFA(ctx context.Context, otpCode string) error {
	code := strings.TrimSpace(otpCode)
	if code == "" {
		return &MFARequiredError{Message: "请输入 6 位 MFA 动态验证码"}
	}
	// JumpServer v3/v4 accepts /api/v1/authentication/mfa/verify/ or /api/v1/authentication/confirm/
	payload := map[string]any{
		"type":         "otp",
		"confirm_type": "mfa",
		"secret_key":   code,
		"code":         code,
	}
	status, raw, err := c.doSigned(ctx, http.MethodPost, "/api/v1/authentication/mfa/verify/", payload)
	if err != nil {
		return err
	}
	if status >= 200 && status < 300 {
		return nil
	}
	// Fallback to /api/v1/authentication/confirm/ (JumpServer v3/v4 user-confirm flow)
	status2, raw2, err2 := c.doSigned(ctx, http.MethodPost, "/api/v1/authentication/confirm/", map[string]any{
		"confirm_type": "mfa",
		"secret_key":   code,
		"mfa_type":     "otp",
	})
	if err2 == nil && status2 >= 200 && status2 < 300 {
		return nil
	}
	msg := extractErrorMsg(raw2)
	if msg == "" {
		msg = extractErrorMsg(raw)
	}
	return fmt.Errorf("MFA 校验失败: %s", msg)
}

// IssueConnectionToken requests a short-lived JumpServer connection token and resolves Magnus/proxy runtime credentials.
func (c *Client) IssueConnectionToken(ctx context.Context, assetID, account, protocol, otpCode string) (TokenCredentials, error) {
	if strings.TrimSpace(assetID) == "" || strings.TrimSpace(account) == "" {
		return TokenCredentials{}, errors.New("资产 ID 与账号不能为空")
	}
	proto := strings.ToLower(strings.TrimSpace(protocol))
	if proto == "" {
		proto = "mysql"
	}

	if strings.TrimSpace(otpCode) != "" {
		if err := c.VerifyMFA(ctx, otpCode); err != nil {
			return TokenCredentials{}, err
		}
	}

	connectMethod := "db_client"
	switch proto {
	case "ssh", "sftp":
		connectMethod = "ssh_client"
	case "redis":
		connectMethod = "db_client"
	}

	payload := map[string]any{
		"asset":          assetID,
		"account":        account,
		"protocol":       proto,
		"connect_method": connectMethod,
	}
	if c.preferReusable {
		payload["is_reusable"] = true
	}

	status, raw, err := c.doSigned(ctx, http.MethodPost, "/api/v1/authentication/connection-token/", payload)
	if err != nil {
		return TokenCredentials{}, err
	}
	if c.preferReusable && status == http.StatusBadRequest && !isMFAChallenge(raw) {
		delete(payload, "is_reusable")
		status, raw, err = c.doSigned(ctx, http.MethodPost, "/api/v1/authentication/connection-token/", payload)
		if err != nil {
			return TokenCredentials{}, err
		}
	}

	// Detect MFA / confirm requirement in JumpServer error payload
	if status == http.StatusUnauthorized || status == http.StatusForbidden || status == http.StatusBadRequest {
		if isMFAChallenge(raw) {
			return TokenCredentials{}, &MFARequiredError{Message: extractErrorMsg(raw)}
		}
		return TokenCredentials{}, fmt.Errorf("申请 JumpServer 连接令牌失败 (HTTP %d): %s", status, extractErrorMsg(raw))
	}
	if status < 200 || status >= 300 {
		return TokenCredentials{}, fmt.Errorf("申请 JumpServer 连接令牌失败 (HTTP %d): %s", status, extractErrorMsg(raw))
	}

	var tokenObj map[string]any
	if err := json.Unmarshal(raw, &tokenObj); err != nil {
		return TokenCredentials{}, fmt.Errorf("解析连接令牌响应失败: %w", err)
	}

	tokenID := pickStr(tokenObj, "id")
	tokenSecret := pickStr(tokenObj, "value", "secret")

	parsedURL, _ := url.Parse(c.baseURL)
	defaultHost := parsedURL.Hostname()

	creds := TokenCredentials{
		TokenID:     tokenID,
		Host:        defaultHost,
		Username:    tokenID,
		Password:    tokenSecret,
		Protocol:    proto,
		DateExpired: normalizeTimestamp(pickStr(tokenObj, "date_expired")),
		IsReusable:  pickBool(tokenObj, "is_reusable"),
	}

	// Resolve runtime host/port/username/secret from client-url (JumpServer v3/v4 jms:// payload) or secret-info fallback
	if tokenID != "" {
		resolved := false
		if detail, ok := c.fetchClientURLInfo(ctx, tokenID); ok {
			if h := pickStr(detail, "host"); h != "" {
				creds.Host = h
			}
			if p := pickInt(detail, "port"); p > 0 {
				creds.Port = p
			}
			if u := pickStr(detail, "username"); u != "" {
				creds.Username = u
			}
			if v := pickStr(detail, "password"); v != "" {
				creds.Password = v
			}
			if db := pickStr(detail, "database"); db != "" {
				creds.Database = db
			}
			if creds.DateExpired == "" {
				if exp := normalizeTimestamp(pickStr(detail, "date_expired")); exp != "" {
					creds.DateExpired = exp
				}
			}
			if !creds.IsReusable && pickBool(detail, "is_reusable") {
				creds.IsReusable = true
			}
			resolved = creds.Port > 0
		}
		if !resolved {
			if detail, ok := c.fetchSecretInfo(ctx, tokenID); ok {
				if h := pickStr(detail, "host", "ip", "address"); h != "" {
					creds.Host = h
				}
				if p := pickInt(detail, "port"); p > 0 {
					creds.Port = p
				}
				if u := pickStr(detail, "username", "user"); u != "" {
					creds.Username = u
				}
				if v := pickStr(detail, "password", "value", "secret", "token"); v != "" {
					creds.Password = v
				}
				if db := pickStr(detail, "database", "db_name", "db"); db != "" {
					creds.Database = db
				}
			}
		}
	}

	if creds.Port == 0 {
		switch proto {
		case "redis":
			creds.Port = 63790
		case "ssh":
			creds.Port = 2222
		default:
			creds.Port = 33060
		}
	}
	return creds, nil
}

func (c *Client) fetchClientURLInfo(ctx context.Context, tokenID string) (map[string]any, bool) {
	st, raw, err := c.doSigned(ctx, http.MethodGet, "/api/v1/authentication/connection-token/"+url.PathEscape(tokenID)+"/client-url/", nil)
	if err != nil || st < 200 || st >= 300 {
		return nil, false
	}
	var resp struct {
		URL string `json:"url"`
	}
	if json.Unmarshal(raw, &resp) != nil || !strings.HasPrefix(resp.URL, "jms://") {
		return nil, false
	}
	b64 := strings.TrimPrefix(resp.URL, "jms://")
	decoded, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		decoded, err = base64.RawStdEncoding.DecodeString(strings.TrimRight(b64, "="))
		if err != nil {
			return nil, false
		}
	}
	var payload map[string]any
	if json.Unmarshal(decoded, &payload) != nil {
		return nil, false
	}

	out := map[string]any{}
	if ep, ok := payload["endpoint"].(map[string]any); ok {
		if h := pickStr(ep, "host"); h != "" {
			out["host"] = h
		}
		if p := pickInt(ep, "port"); p > 0 {
			out["port"] = p
		}
	}
	if tok, ok := payload["token"].(map[string]any); ok {
		if u := pickStr(tok, "id"); u != "" {
			out["username"] = u
		}
		if v := pickStr(tok, "value"); v != "" {
			out["password"] = v
		}
		if exp := pickStr(tok, "date_expired"); exp != "" {
			out["date_expired"] = exp
		}
		if _, has := tok["is_reusable"]; has {
			out["is_reusable"] = pickBool(tok, "is_reusable")
		}
	}
	if pickStr(out, "username") == "" {
		if u := pickStr(payload, "id"); u != "" {
			out["username"] = u
		}
	}
	if pickStr(out, "password") == "" {
		if v := pickStr(payload, "value"); v != "" {
			out["password"] = v
		}
	}
	if assetMap, ok := payload["asset"].(map[string]any); ok {
		if info, ok := assetMap["info"].(map[string]any); ok {
			if db := pickStr(info, "db_name", "database"); db != "" {
				out["database"] = db
			}
		}
	}
	return out, len(out) > 0
}

func (c *Client) fetchSecretInfo(ctx context.Context, tokenID string) (map[string]any, bool) {
	// JumpServer v3/v4 endpoint 1: POST /api/v1/users/connection-token/secret-info/detail/
	st, raw, err := c.doSigned(ctx, http.MethodPost, "/api/v1/users/connection-token/secret-info/detail/", map[string]string{
		"token": tokenID,
	})
	if err == nil && st >= 200 && st < 300 {
		var m map[string]any
		if json.Unmarshal(raw, &m) == nil {
			if d := flattenSecretDetail(m); len(d) > 0 {
				return d, true
			}
		}
	}
	// Fallback endpoint 2: GET /api/v1/authentication/connection-token/{id}/secret-info/
	st2, raw2, err2 := c.doSigned(ctx, http.MethodGet, "/api/v1/authentication/connection-token/"+url.PathEscape(tokenID)+"/secret-info/", nil)
	if err2 == nil && st2 >= 200 && st2 < 300 {
		var m map[string]any
		if json.Unmarshal(raw2, &m) == nil {
			if d := flattenSecretDetail(m); len(d) > 0 {
				return d, true
			}
		}
	}
	return nil, false
}

func flattenSecretDetail(m map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range m {
		out[k] = v
	}
	for _, nestedKey := range []string{"data", "connect_info", "gateway", "magnus", "secret"} {
		if sub, ok := m[nestedKey].(map[string]any); ok {
			for k, v := range sub {
				if _, exists := out[k]; !exists {
					out[k] = v
				}
			}
		}
	}
	// Also parse CLI command string if JumpServer includes `command` / `cmd`
	for _, cmdKey := range []string{"command", "cmd", "cli"} {
		if cmdStr, ok := out[cmdKey].(string); ok && strings.TrimSpace(cmdStr) != "" {
			parsed := ParseConnectionText(cmdStr)
			if parsed.Host != "" && pickStr(out, "host") == "" {
				out["host"] = parsed.Host
			}
			if parsed.Port > 0 && pickInt(out, "port") == 0 {
				out["port"] = parsed.Port
			}
			if parsed.Username != "" && pickStr(out, "username") == "" {
				out["username"] = parsed.Username
			}
			if parsed.Password != "" && pickStr(out, "password", "value") == "" {
				out["password"] = parsed.Password
			}
			if parsed.Database != "" && pickStr(out, "database", "db_name") == "" {
				out["database"] = parsed.Database
			}
		}
	}
	return out
}

func normalizeAsset(it map[string]any) Asset {
	a := Asset{
		ID:      pickStr(it, "id"),
		Name:    pickStr(it, "name"),
		Address: pickStr(it, "address", "ip"),
		Comment: pickStr(it, "comment"),
	}

	a.Category = extractNestedLabel(it["category"])
	a.Type = extractNestedLabel(it["type"])

	if spec, ok := it["spec_info"].(map[string]any); ok {
		if dbName := pickStr(spec, "db_name", "database"); dbName != "" {
			a.DBName = dbName
		}
	}

	// Collect protocols & ports
	var firstProto string
	var firstPort int
	for _, protoKey := range []string{"permed_protocols", "protocols"} {
		if arr, ok := it[protoKey].([]any); ok {
			for _, rawP := range arr {
				pm, ok := rawP.(map[string]any)
				if !ok {
					continue
				}
				pname := strings.ToLower(pickStr(pm, "name"))
				pport := pickInt(pm, "port")
				if firstProto == "" && pname != "" {
					firstProto = pname
					firstPort = pport
				}
				if pname == "mysql" || pname == "mariadb" || pname == "redis" || pname == "ssh" {
					firstProto = pname
					firstPort = pport
					break
				}
			}
			if firstProto != "" {
				break
			}
		}
	}
	a.Protocol = firstProto
	a.Port = firstPort

	// Map to DevDock supported connection types
	joined := strings.ToLower(a.Type + " " + a.Protocol + " " + a.Category)
	switch {
	case strings.Contains(joined, "redis"):
		a.DevDockType = "redis"
		if a.Protocol == "" {
			a.Protocol = "redis"
		}
	case strings.Contains(joined, "mysql") || strings.Contains(joined, "mariadb"):
		a.DevDockType = "mysql"
		if a.Protocol == "" {
			a.Protocol = "mysql"
		}
	case strings.Contains(joined, "elasticsearch") || strings.Contains(joined, "opensearch"):
		a.DevDockType = "es"
		if a.Protocol == "" {
			a.Protocol = "http"
		}
	case strings.Contains(joined, "ssh") || strings.Contains(joined, "linux") || strings.Contains(joined, "unix") || a.Category == "host":
		a.DevDockType = "ssh"
		if a.Protocol == "" {
			a.Protocol = "ssh"
		}
	}

	// Collect authorized accounts
	for _, accKey := range []string{"permed_accounts", "accounts"} {
		if arr, ok := it[accKey].([]any); ok {
			for _, rawA := range arr {
				am, ok := rawA.(map[string]any)
				if !ok {
					continue
				}
				acc := AssetAccount{
					ID:        pickStr(am, "id"),
					Name:      pickStr(am, "name"),
					Username:  pickStr(am, "username"),
					Alias:     pickStr(am, "alias"),
					HasSecret: true,
				}
				if acc.Username == "" {
					acc.Username = acc.Name
				}
				if acc.Name == "" {
					acc.Name = acc.Username
				}
				if acc.Username != "" {
					a.Accounts = append(a.Accounts, acc)
				}
			}
			if len(a.Accounts) > 0 {
				break
			}
		}
	}
	return a
}

func extractNestedLabel(v any) string {
	switch x := v.(type) {
	case string:
		return strings.ToLower(strings.TrimSpace(x))
	case map[string]any:
		if s := pickStr(x, "value", "label", "name"); s != "" {
			return strings.ToLower(s)
		}
	}
	return ""
}

func pickStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func pickBool(m map[string]any, keys ...string) bool {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			switch b := v.(type) {
			case bool:
				return b
			case string:
				return strings.EqualFold(strings.TrimSpace(b), "true")
			case float64:
				return b != 0
			}
		}
	}
	return false
}

func normalizeTimestamp(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05.999999Z07:00",
		"2006-01-02 15:04:05 -0700 MST",
		"2006-01-02 15:04:05 -0700",
		"2006/01/02 15:04:05 -0700",
		"2006-01-02 15:04:05",
		"2006/01/02 15:04:05",
	}
	for _, layout := range layouts {
		if layout == "2006-01-02 15:04:05" || layout == "2006/01/02 15:04:05" {
			if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
				return t.UTC().Format(time.RFC3339)
			}
			continue
		}
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC().Format(time.RFC3339)
		}
	}
	return ""
}

func pickInt(m map[string]any, keys ...string) int {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			switch n := v.(type) {
			case float64:
				return int(n)
			case int:
				return n
			case string:
				if parsed, err := strconv.Atoi(strings.TrimSpace(n)); err == nil {
					return parsed
				}
			}
		}
	}
	return 0
}

func isMFAChallenge(raw []byte) bool {
	s := strings.ToLower(string(raw))
	return strings.Contains(s, "mfa") || strings.Contains(s, "otp") || strings.Contains(s, "confirm_required") || strings.Contains(s, "验证码")
}

func extractErrorMsg(raw []byte) string {
	var m map[string]any
	if json.Unmarshal(raw, &m) == nil {
		for _, k := range []string{"detail", "msg", "message", "error"} {
			if s, ok := m[k].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 220 {
		s = s[:220] + "..."
	}
	return s
}
