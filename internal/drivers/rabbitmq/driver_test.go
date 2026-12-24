package rabbitmqdriver

import (
	"testing"

	"devdock/internal/storage"
)

func TestCleanHostPortAndVHost(t *testing.T) {
	h, p := cleanHostPort("amqps://mq.internal:5671/", 5671)
	if h != "mq.internal" || p != 5671 {
		t.Fatalf("unexpected host/port: %s:%d", h, p)
	}

	conn := storage.Connection{
		Config: storage.ConnectionConfig{
			Host:     "10.0.0.2",
			Port:     5672,
			Username: "admin",
			Database: "/prod",
		},
	}
	if vh := resolveVHost(conn, ""); vh != "/prod" {
		t.Fatalf("expected /prod, got %q", vh)
	}
	if vh := resolveVHost(storage.Connection{}, ""); vh != "/" {
		t.Fatalf("expected /, got %q", vh)
	}

	u := buildAMQPURL(conn, storage.ConnectionSecret{Password: "secret"}, "/prod")
	if u != "amqp://admin:secret@10.0.0.2:5672/prod" {
		t.Fatalf("unexpected amqp url: %q", u)
	}
}
