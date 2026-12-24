package kafkadriver

import (
	"reflect"
	"testing"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
)

func TestParseBrokers(t *testing.T) {
	cases := []struct {
		host string
		port int
		want []string
	}{
		{"", 9092, []string{"127.0.0.1:9092"}},
		{"10.0.0.5", 9092, []string{"10.0.0.5:9092"}},
		{"kafka://10.0.0.5", 9093, []string{"10.0.0.5:9093"}},
		{"b1:9092, b2, b3:9094", 9092, []string{"b1:9092", "b2:9092", "b3:9094"}},
	}
	for _, tc := range cases {
		got := parseBrokers(tc.host, tc.port)
		if !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("parseBrokers(%q, %d) = %#v, want %#v", tc.host, tc.port, got, tc.want)
		}
	}
}

func TestToMessageRecord(t *testing.T) {
	ts := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	rec := &kgo.Record{
		Topic:     "orders",
		Partition: 2,
		Offset:    42,
		Timestamp: ts,
		Key:       []byte("k1"),
		Value:     []byte(`{"ok":true}`),
		Headers: []kgo.RecordHeader{
			{Key: "trace", Value: []byte("abc")},
		},
	}
	got := toMessageRecord(rec)
	if got.Topic != "orders" || got.Partition != 2 || got.Offset != 42 || got.IsBinary {
		t.Fatalf("unexpected record: %+v", got)
	}
	if got.Key != "k1" || got.Value != `{"ok":true}` || len(got.Headers) != 1 || got.Headers[0].Key != "trace" {
		t.Fatalf("unexpected payload/headers: %+v", got)
	}
}
