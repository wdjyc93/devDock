package redisdriver

import (
	"reflect"
	"testing"
)

func TestParseSentinelAddrs(t *testing.T) {
	got := parseSentinelAddrs("10.0.0.10, 10.0.0.11:26379", 26380)
	want := []string{"10.0.0.10:26380", "10.0.0.11:26379"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("parseSentinelAddrs = %v, want %v", got, want)
	}
}

func TestExtractFirstMasterName(t *testing.T) {
	// RESP2 array format
	resp2 := []any{
		[]any{"name", "mymaster", "ip", "127.0.0.1", "port", "6379"},
	}
	if got := extractFirstMasterName(resp2); got != "mymaster" {
		t.Fatalf("resp2 extractFirstMasterName = %q, want %q", got, "mymaster")
	}

	// RESP3 map format
	resp3 := []any{
		map[any]any{"name": "prod-master", "ip": "10.0.0.1"},
	}
	if got := extractFirstMasterName(resp3); got != "prod-master" {
		t.Fatalf("resp3 extractFirstMasterName = %q, want %q", got, "prod-master")
	}
}
