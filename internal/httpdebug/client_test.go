package httpdebug

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSubstituteVars(t *testing.T) {
	vars := map[string]string{
		"base_url": "https://api.example.com",
		"token":    "sec-123",
	}
	missing := map[string]bool{}
	got := SubstituteVars("{{ base_url }}/v1/users?t={{token}}&x={{unknown_var}}", vars, missing)
	want := "https://api.example.com/v1/users?t=sec-123&x={{unknown_var}}"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	if !missing["unknown_var"] || len(missing) != 1 {
		t.Fatalf("unexpected missing vars: %v", missing)
	}
}

func TestExecuteWithEnvVarsAndAuth(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/orders" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		if r.URL.Query().Get("page") != "2" {
			t.Fatalf("expected page=2, got %q", r.URL.Query().Get("page"))
		}
		if r.Header.Get("Authorization") != "Bearer tok-xyz" {
			t.Fatalf("expected bearer token, got %q", r.Header.Get("Authorization"))
		}
		raw, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc", Path: "/"})
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":     true,
			"echo":   string(raw),
			"method": r.Method,
		})
	}))
	defer srv.Close()

	res, err := Execute(context.Background(), ExecuteRequest{
		Method: "POST",
		URL:    "{{base_url}}/v1/orders",
		Params: []KeyValue{
			{Key: "page", Value: "{{page_num}}", Enabled: true},
			{Key: "ignored", Value: "1", Enabled: false},
		},
		Auth: AuthConfig{
			Type:  "bearer",
			Token: "{{token}}",
		},
		BodyType: "json",
		Body:     `{"env":"{{env_name}}"}`,
	}, map[string]string{
		"base_url": srv.URL,
		"token":    "tok-xyz",
		"page_num": "2",
		"env_name": "staging",
	})
	if err != nil {
		t.Fatalf("Execute failed: %v", err)
	}
	if res.StatusCode != 200 {
		t.Fatalf("expected 200, got %d", res.StatusCode)
	}
	if !strings.Contains(res.Body, `"echo":"{\"env\":\"staging\"}"`) {
		t.Fatalf("unexpected response body: %s", res.Body)
	}
	if len(res.Cookies) != 1 || res.Cookies[0].Name != "sid" {
		t.Fatalf("expected cookie sid, got %+v", res.Cookies)
	}
}
