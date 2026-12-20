package esdriver

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	"devdock/internal/storage"
	"devdock/internal/tunnel"
)

func TestBuildBaseURL(t *testing.T) {
	u, err := BuildBaseURL(storage.ConnectionConfig{Host: "127.0.0.1", Port: 9200})
	if err != nil || u != "http://127.0.0.1:9200" {
		t.Fatalf("unexpected url: %s, err=%v", u, err)
	}

	u, err = BuildBaseURL(storage.ConnectionConfig{Host: "es.prod.internal", Port: 9243, TLS: true})
	if err != nil || u != "https://es.prod.internal:9243" {
		t.Fatalf("unexpected https url: %s, err=%v", u, err)
	}

	u, err = BuildBaseURL(storage.ConnectionConfig{Host: "https://search.example.com/proxy/", Port: 0})
	if err != nil || u != "https://search.example.com:9200/proxy" {
		t.Fatalf("unexpected proxy url: %s, err=%v", u, err)
	}
}

func TestESDriverEndToEnd(t *testing.T) {
	var seenAuth string
	var seenBulkCT string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")

		switch r.URL.Path {
		case "/":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"cluster_name": "opensearch-prod",
				"tagline":      "The OpenSearch Project: https://opensearch.org/",
				"version": map[string]any{
					"distribution": "opensearch",
					"number":       "2.11.0",
				},
			})
		case "/_cluster/health":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"cluster_name":          "opensearch-prod",
				"status":                "green",
				"number_of_nodes":       3,
				"active_primary_shards": 10,
				"active_shards":         20,
				"unassigned_shards":     0,
			})
		case "/_cat/indices":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"index":        "orders-2026",
					"health":       "green",
					"status":       "open",
					"pri":          "3",
					"rep":          "1",
					"docs.count":   "420",
					"docs.deleted": "2",
					"store.size":   "1048576",
				},
				{
					"index":      ".kibana",
					"health":     "green",
					"status":     "open",
					"pri":        "1",
					"rep":        "0",
					"docs.count": "12",
					"store.size": "4096",
				},
			})
		case "/orders-2026/_mapping":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"orders-2026": map[string]any{
					"mappings": map[string]any{
						"properties": map[string]any{
							"order_no": map[string]any{
								"type": "text",
								"fields": map[string]any{
									"keyword": map[string]any{"type": "keyword"},
								},
							},
							"customer": map[string]any{
								"properties": map[string]any{
									"id":   map[string]any{"type": "long"},
									"name": map[string]any{"type": "keyword"},
								},
							},
						},
					},
				},
			})
		case "/orders-2026/_settings":
			_ = json.NewEncoder(w).Encode(map[string]any{"orders-2026": map[string]any{"settings": map[string]any{}}})
		case "/orders-2026/_search":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"took":      4,
				"timed_out": false,
				"hits": map[string]any{
					"total": map[string]any{"value": 1, "relation": "eq"},
					"hits": []map[string]any{
						{
							"_index":  "orders-2026",
							"_id":     "doc-1",
							"_score":  1.5,
							"_source": map[string]any{"order_no": "SO-1001"},
						},
					},
				},
			})
		case "/_bulk":
			seenBulkCT = r.Header.Get("Content-Type")
			_, _ = io.ReadAll(r.Body)
			_ = json.NewEncoder(w).Encode(map[string]any{"took": 2, "errors": false})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	parsed, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(parsed.Port())

	mgr := NewManager(tunnel.NewPool(nil))
	defer mgr.CloseAll()

	conn := storage.Connection{
		ID:   "es-test",
		Type: "es",
		Config: storage.ConnectionConfig{
			Host:     parsed.Hostname(),
			Port:     port,
			Username: "elastic",
		},
	}
	sec := storage.ConnectionSecret{Password: "secret123"}

	res := mgr.Test(context.Background(), conn, sec)
	if !res.OK {
		t.Fatalf("expected Test ok, got %+v", res)
	}
	if seenAuth == "" {
		t.Fatalf("expected Basic Auth header to be sent")
	}

	overview, err := mgr.ClusterOverview(context.Background(), conn, sec)
	if err != nil {
		t.Fatalf("ClusterOverview err: %v", err)
	}
	if overview.Distribution != "opensearch" || overview.Status != "green" || len(overview.Indices) != 2 {
		t.Fatalf("unexpected overview: %+v", overview)
	}

	mapping, err := mgr.GetMapping(context.Background(), conn, sec, "orders-2026")
	if err != nil {
		t.Fatalf("GetMapping err: %v", err)
	}
	if len(mapping.Fields) != 5 {
		t.Fatalf("expected 5 flattened fields, got %+v", mapping.Fields)
	}

	execRes, err := mgr.Execute(context.Background(), conn, sec, ExecuteRequest{
		Method: "POST",
		Path:   "/orders-2026/_search",
		Body:   `{"query":{"match_all":{}}}`,
	})
	if err != nil {
		t.Fatalf("Execute err: %v", err)
	}
	if execRes.HitsTotal == nil || *execRes.HitsTotal != 1 || len(execRes.Hits) != 1 || execRes.Hits[0].ID != "doc-1" {
		t.Fatalf("unexpected execute hits: %+v", execRes)
	}

	_, err = mgr.Execute(context.Background(), conn, sec, ExecuteRequest{
		Method: "POST",
		Path:   "/_bulk",
		Body:   `{"index":{"_index":"orders-2026"}}` + "\n" + `{"order_no":"SO-1002"}`,
	})
	if err != nil {
		t.Fatalf("Bulk Execute err: %v", err)
	}
	if seenBulkCT != "application/x-ndjson" {
		t.Fatalf("expected application/x-ndjson for _bulk, got %s", seenBulkCT)
	}
}
