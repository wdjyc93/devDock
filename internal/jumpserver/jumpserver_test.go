package jumpserver

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseConnectionText(t *testing.T) {
	t.Run("jumpserver multi-line card", func(t *testing.T) {
		raw := `
主机: jumpserver.xjjk.com
端口: 33060
用户名: jms_readonly_01
密码: TmpSecret#2026
数据库: mall4cloud_saas_order
`
		got := ParseConnectionText(raw)
		if got.Type != "mysql" || got.Host != "jumpserver.xjjk.com" || got.Port != 33060 ||
			got.Username != "jms_readonly_01" || got.Password != "TmpSecret#2026" || got.Database != "mall4cloud_saas_order" {
			t.Fatalf("unexpected parse result: %+v", got)
		}
	})

	t.Run("mysql cli command", func(t *testing.T) {
		got := ParseConnectionText(`mysql -h jumpserver.xjjk.com -P 33060 -u jms_user -p's3cr3t!' mall4cloud_saas_biz`)
		if got.Type != "mysql" || got.Host != "jumpserver.xjjk.com" || got.Port != 33060 ||
			got.Username != "jms_user" || got.Password != "s3cr3t!" || got.Database != "mall4cloud_saas_biz" {
			t.Fatalf("unexpected mysql cli parse: %+v", got)
		}
	})

	t.Run("redis cli command", func(t *testing.T) {
		got := ParseConnectionText(`redis-cli -h jumpserver.xjjk.com -p 63790 -a myredispass -n 2`)
		if got.Type != "redis" || got.Host != "jumpserver.xjjk.com" || got.Port != 63790 ||
			got.Password != "myredispass" || got.Database != "2" {
			t.Fatalf("unexpected redis cli parse: %+v", got)
		}
	})

	t.Run("mysql uri", func(t *testing.T) {
		got := ParseConnectionText(`mysql://readonly:pass123@10.0.1.5:3307/orders`)
		if got.Type != "mysql" || got.Host != "10.0.1.5" || got.Port != 3307 ||
			got.Username != "readonly" || got.Password != "pass123" || got.Database != "orders" {
			t.Fatalf("unexpected uri parse: %+v", got)
		}
	})
}

func TestJumpServerClientMFAAndToken(t *testing.T) {
	mfaVerified := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		if !strings.HasPrefix(auth, `Signature keyId="kid-1",algorithm="hmac-sha256"`) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/v1/users/profile/":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":       "u1",
				"name":     "汪达俊",
				"username": "wdj",
			})
		case "/api/v1/perms/users/self/assets/":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"results": []map[string]any{
					{
						"id":       "asset-mysql-1",
						"name":     "生产订单库",
						"address":  "10.10.1.8",
						"category": map[string]any{"value": "database"},
						"type":     map[string]any{"value": "mysql"},
						"spec_info": map[string]any{
							"db_name": "mall4cloud_saas_order",
						},
						"permed_protocols": []map[string]any{
							{"name": "mysql", "port": 3306},
						},
						"permed_accounts": []map[string]any{
							{"id": "acc-1", "name": "readonly", "username": "readonly"},
						},
					},
				},
			})
		case "/api/v1/authentication/mfa/verify/":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["code"] == "654321" {
				mfaVerified = true
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
				return
			}
			w.WriteHeader(http.StatusBadRequest)
		case "/api/v1/authentication/connection-token/":
			if !mfaVerified {
				w.WriteHeader(http.StatusForbidden)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"error": "mfa_required",
					"msg":   "MFA required",
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":    "tok-uuid-123",
				"value": "tok-val-999",
			})
		case "/api/v1/users/connection-token/secret-info/detail/":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"host":     "jumpserver.xjjk.com",
				"port":     33061,
				"username": "jms_tok_user",
				"password": "temp_password_888",
				"database": "mall4cloud_saas_order",
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	jar, _ := cookiejar.New(nil)
	cli, err := NewClient(Config{BaseURL: srv.URL}, Secret{KeyID: "kid-1", SecretKey: "sec-1"})
	if err != nil {
		t.Fatalf("NewClient failed: %v", err)
	}
	cli.httpClient.Jar = jar

	prof, err := cli.VerifyProfile(context.Background())
	if err != nil || prof.Username != "wdj" {
		t.Fatalf("VerifyProfile failed: %v, %+v", err, prof)
	}

	assets, err := cli.ListPermAssets(context.Background(), "")
	if err != nil || len(assets) != 1 || assets[0].DevDockType != "mysql" {
		t.Fatalf("ListPermAssets failed: %v, %+v", err, assets)
	}

	// Without OTP, should trigger MFARequiredError
	_, err = cli.IssueConnectionToken(context.Background(), "asset-mysql-1", "readonly", "mysql", "")
	if _, ok := err.(*MFARequiredError); !ok {
		t.Fatalf("expected MFARequiredError, got: %v", err)
	}

	// With OTP, should succeed and resolve Magnus host/port/username/password
	creds, err := cli.IssueConnectionToken(context.Background(), "asset-mysql-1", "readonly", "mysql", "654321")
	if err != nil {
		t.Fatalf("IssueConnectionToken with MFA failed: %v", err)
	}
	if creds.Host != "jumpserver.xjjk.com" || creds.Port != 33061 || creds.Username != "jms_tok_user" || creds.Password != "temp_password_888" {
		t.Fatalf("unexpected resolved credentials: %+v", creds)
	}
}

func TestJumpServerClientURLDecode(t *testing.T) {
	payload := map[string]any{
		"version":  2,
		"id":       "tok-v4-id",
		"value":    "tok-v4-secret",
		"protocol": "mysql",
		"token": map[string]any{
			"id":    "tok-v4-id",
			"value": "tok-v4-secret",
		},
		"asset": map[string]any{
			"info": map[string]any{"db_name": "dw"},
		},
		"endpoint": map[string]any{
			"host": "jumpserver.xjjk.com",
			"port": 5525,
		},
	}
	rawJSON, _ := json.Marshal(payload)
	jmsURL := "jms://" + base64.StdEncoding.EncodeToString(rawJSON)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/authentication/connection-token/":
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "tok-v4-id", "value": "tok-v4-secret"})
		case "/api/v1/authentication/connection-token/tok-v4-id/client-url/":
			_ = json.NewEncoder(w).Encode(map[string]any{"url": jmsURL})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	cli, err := NewClient(Config{BaseURL: srv.URL}, Secret{KeyID: "k", SecretKey: "s"})
	if err != nil {
		t.Fatal(err)
	}
	creds, err := cli.IssueConnectionToken(context.Background(), "asset-1", "alias-uuid-1", "mysql", "")
	if err != nil {
		t.Fatal(err)
	}
	if creds.Host != "jumpserver.xjjk.com" || creds.Port != 5525 ||
		creds.Username != "tok-v4-id" || creds.Password != "tok-v4-secret" || creds.Database != "dw" {
		t.Fatalf("unexpected v4 client-url creds: %+v", creds)
	}
}

func TestJumpServerPreferReusableFallbackAndExpiry(t *testing.T) {
	attempts := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/authentication/connection-token/":
			attempts++
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, has := body["is_reusable"]; has {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]any{"detail": "is_reusable is not allowed"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":           "tok-short-1",
				"value":        "sec-1",
				"date_expired": "2026-12-21T02:25:00Z",
				"is_reusable":  false,
			})
		case "/api/v1/authentication/connection-token/tok-short-1/client-url/":
			raw, _ := json.Marshal(map[string]any{
				"endpoint": map[string]any{"host": "jumpserver.xjjk.com", "port": 5525},
				"token":    map[string]any{"id": "tok-short-1", "value": "sec-1"},
			})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"url": "jms://" + base64.StdEncoding.EncodeToString(raw),
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	cli, err := NewClient(Config{BaseURL: srv.URL, PreferReusable: BoolPtr(true)}, Secret{KeyID: "k", SecretKey: "s"})
	if err != nil {
		t.Fatal(err)
	}
	creds, err := cli.IssueConnectionToken(context.Background(), "asset-1", "dev", "mysql", "")
	if err != nil {
		t.Fatalf("expected fallback to succeed, got: %v", err)
	}
	if attempts != 2 {
		t.Fatalf("expected 2 attempts (reusable + fallback), got %d", attempts)
	}
	if creds.DateExpired != "2026-12-21T02:25:00Z" || creds.IsReusable {
		t.Fatalf("unexpected expiry/reusable fields: %+v", creds)
	}
}

func TestConfigShouldPreferReusableDefault(t *testing.T) {
	var legacy Config
	if err := json.Unmarshal([]byte(`{"base_url":"https://jumpserver.xjjk.com"}`), &legacy); err != nil {
		t.Fatal(err)
	}
	if !legacy.ShouldPreferReusable() {
		t.Fatalf("expected legacy config without prefer_reusable to default to true")
	}
	var disabled Config
	if err := json.Unmarshal([]byte(`{"base_url":"https://jumpserver.xjjk.com","prefer_reusable":false}`), &disabled); err != nil {
		t.Fatal(err)
	}
	if disabled.ShouldPreferReusable() {
		t.Fatalf("expected explicit prefer_reusable=false to stay false")
	}
}

func TestParseWindowsProxyServerAndOverrides(t *testing.T) {
	if u := parseWindowsProxyServer("127.0.0.1:7890"); u == nil || u.String() != "http://127.0.0.1:7890" {
		t.Fatalf("unexpected simple proxy: %v", u)
	}
	if u := parseWindowsProxyServer("http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892"); u == nil || u.String() != "http://127.0.0.1:7891" {
		t.Fatalf("expected https proxy preferred, got %v", u)
	}
	if u := parseWindowsProxyServer("socks=127.0.0.1:1080"); u == nil || u.String() != "socks5://127.0.0.1:1080" {
		t.Fatalf("expected socks5 proxy, got %v", u)
	}
	rules := parseWindowsProxyOverrides("localhost;127.*;*.corp.local;<local>")
	if !shouldBypassWindowsProxy("127.0.0.1", rules) || !shouldBypassWindowsProxy("api.corp.local", rules) || !shouldBypassWindowsProxy("intranet", rules) {
		t.Fatalf("expected local/corp hosts to bypass proxy")
	}
	if shouldBypassWindowsProxy("jumpserver.example.com", rules) {
		t.Fatalf("expected external host to use proxy")
	}
}
