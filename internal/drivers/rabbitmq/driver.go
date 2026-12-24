package rabbitmqdriver

import (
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
	"unicode/utf8"

	"devdock/internal/storage"
	"devdock/internal/tunnel"

	amqp "github.com/rabbitmq/amqp091-go"
)

type TestResult struct {
	OK            bool   `json:"ok"`
	LatencyMs     int64  `json:"latency_ms"`
	Version       string `json:"version"`
	MgmtAvailable bool   `json:"mgmt_available"`
	Message       string `json:"message,omitempty"`
}

type ExchangeInfo struct {
	Name       string         `json:"name"`
	VHost      string         `json:"vhost"`
	Type       string         `json:"type"`
	Durable    bool           `json:"durable"`
	AutoDelete bool           `json:"auto_delete"`
	Internal   bool           `json:"internal"`
	Arguments  map[string]any `json:"arguments,omitempty"`
}

type QueueInfo struct {
	Name         string  `json:"name"`
	VHost        string  `json:"vhost"`
	State        string  `json:"state"`
	Durable      bool    `json:"durable"`
	AutoDelete   bool    `json:"auto_delete"`
	Exclusive    bool    `json:"exclusive"`
	Messages     int64   `json:"messages"`
	Ready        int64   `json:"messages_ready"`
	Unacked      int64   `json:"messages_unacknowledged"`
	Consumers    int     `json:"consumers"`
	MemoryBytes  int64   `json:"memory"`
	PublishRate  float64 `json:"publish_rate"`
	DeliverRate  float64 `json:"deliver_rate"`
}

type BindingInfo struct {
	Source          string         `json:"source"`
	VHost           string         `json:"vhost"`
	Destination     string         `json:"destination"`
	DestinationType string         `json:"destination_type"` // queue | exchange
	RoutingKey      string         `json:"routing_key"`
	Arguments       map[string]any `json:"arguments,omitempty"`
}

type Overview struct {
	ClusterName   string         `json:"cluster_name"`
	Version       string         `json:"version"`
	ErlangVersion string         `json:"erlang_version,omitempty"`
	MgmtAvailable bool           `json:"mgmt_available"`
	MgmtNote      string         `json:"mgmt_note,omitempty"`
	VHosts        []string       `json:"vhosts"`
	ActiveVHost   string         `json:"active_vhost"`
	Totals        OverviewTotals `json:"totals"`
	Exchanges     []ExchangeInfo `json:"exchanges"`
	Queues        []QueueInfo    `json:"queues"`
	Bindings      []BindingInfo  `json:"bindings"`
}

type OverviewTotals struct {
	Messages    int64 `json:"messages"`
	Ready       int64 `json:"messages_ready"`
	Unacked     int64 `json:"messages_unacknowledged"`
	Queues      int   `json:"queues"`
	Exchanges   int   `json:"exchanges"`
	Consumers   int   `json:"consumers"`
	Connections int   `json:"connections"`
}

type PeekRequest struct {
	VHost string `json:"vhost"`
	Queue string `json:"queue"`
	Count int    `json:"count"`
}

type PeekMessage struct {
	Index         int            `json:"index"`
	Exchange      string         `json:"exchange"`
	RoutingKey    string         `json:"routing_key"`
	Redelivered   bool           `json:"redelivered"`
	DeliveryMode  uint8          `json:"delivery_mode"`
	ContentType   string         `json:"content_type,omitempty"`
	CorrelationID string         `json:"correlation_id,omitempty"`
	MessageID     string         `json:"message_id,omitempty"`
	ReplyTo       string         `json:"reply_to,omitempty"`
	Timestamp     string         `json:"timestamp,omitempty"`
	Headers       map[string]any `json:"headers,omitempty"`
	Payload       string         `json:"payload"`
	IsBinary      bool           `json:"is_binary,omitempty"`
	SizeBytes     int            `json:"size_bytes"`
}

type PeekResult struct {
	Queue          string        `json:"queue"`
	VHost          string        `json:"vhost"`
	Messages       []PeekMessage `json:"messages"`
	RemainingCount int           `json:"remaining_count"`
	DurationMs     int64         `json:"duration_ms"`
}

type PublishRequest struct {
	VHost         string            `json:"vhost"`
	Exchange      string            `json:"exchange"`
	RoutingKey    string            `json:"routing_key"`
	ContentType   string            `json:"content_type"`
	Persistent    bool              `json:"persistent"`
	CorrelationID string            `json:"correlation_id"`
	MessageID     string            `json:"message_id"`
	Headers       map[string]string `json:"headers,omitempty"`
	Body          string            `json:"body"`
}

type PurgeRequest struct {
	VHost string `json:"vhost"`
	Queue string `json:"queue"`
}

type Manager struct {
	tunnels *tunnel.Pool
	mu      sync.Mutex
}

func NewManager(tunnels *tunnel.Pool) *Manager {
	return &Manager{tunnels: tunnels}
}

func (m *Manager) Evict(_ string) {}
func (m *Manager) CloseAll()      {}

func cleanHostPort(rawHost string, defaultPort int) (string, int) {
	h := strings.TrimSpace(rawHost)
	h = strings.TrimPrefix(h, "amqps://")
	h = strings.TrimPrefix(h, "amqp://")
	h = strings.TrimPrefix(h, "https://")
	h = strings.TrimPrefix(h, "http://")
	if idx := strings.IndexByte(h, '/'); idx >= 0 {
		h = h[:idx]
	}
	if h == "" {
		h = "127.0.0.1"
	}
	if parsedHost, parsedPortStr, err := net.SplitHostPort(h); err == nil {
		if p, pErr := strconv.Atoi(parsedPortStr); pErr == nil && p > 0 {
			return parsedHost, p
		}
		return parsedHost, defaultPort
	}
	return h, defaultPort
}

func resolveVHost(conn storage.Connection, override string) string {
	vh := strings.TrimSpace(override)
	if vh != "" {
		return vh
	}
	vh = strings.TrimSpace(conn.Config.Database)
	if vh != "" {
		return vh
	}
	return "/"
}

func buildAMQPURL(conn storage.Connection, sec storage.ConnectionSecret, vhost string) string {
	defaultPort := 5672
	if conn.Config.TLS {
		defaultPort = 5671
	}
	port := conn.Config.Port
	if port <= 0 {
		port = defaultPort
	}
	host, resolvedPort := cleanHostPort(conn.Config.Host, port)
	scheme := "amqp"
	if conn.Config.TLS {
		scheme = "amqps"
	}
	user := strings.TrimSpace(conn.Config.Username)
	if user == "" {
		user = "guest"
	}
	pass := sec.Password
	if pass == "" && user == "guest" {
		pass = "guest"
	}
	u := &url.URL{
		Scheme: scheme,
		User:   url.UserPassword(user, pass),
		Host:   net.JoinHostPort(host, strconv.Itoa(resolvedPort)),
		Path:   "/" + strings.TrimPrefix(vhost, "/"),
	}
	if vhost == "/" {
		u.Path = "/"
	}
	return u.String()
}

func (m *Manager) dialAMQP(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, vhost string) (*amqp.Connection, error) {
	amqpURL := buildAMQPURL(conn, sec, vhost)
	cfg := amqp.Config{
		Vhost:     vhost,
		Heartbeat: 10 * time.Second,
		Locale:    "en_US",
		Dial: func(network, addr string) (net.Conn, error) {
			return m.tunnels.DialContext(ctx, conn.TunnelID, network, addr)
		},
	}
	if conn.Config.TLS {
		host, _ := cleanHostPort(conn.Config.Host, 5671)
		cfg.TLSClientConfig = &tls.Config{
			ServerName:         host,
			InsecureSkipVerify: conn.Config.SkipTLSVerify,
		}
	}
	return amqp.DialConfig(amqpURL, cfg)
}

func (m *Manager) mgmtBaseURL(conn storage.Connection) string {
	host, _ := cleanHostPort(conn.Config.Host, 5672)
	mgmtPort := conn.Config.MgmtPort
	if mgmtPort <= 0 {
		mgmtPort = 15672
	}
	scheme := "http"
	if conn.Config.MgmtTLS {
		scheme = "https"
	}
	return fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(host, strconv.Itoa(mgmtPort)))
}

func (m *Manager) newMgmtHTTPClient(conn storage.Connection) *http.Client {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return m.tunnels.DialContext(ctx, conn.TunnelID, network, addr)
		},
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: conn.Config.SkipTLSVerify,
		},
	}
	return &http.Client{
		Transport: tr,
		Timeout:   8 * time.Second,
	}
}

func (m *Manager) mgmtGetJSON(ctx context.Context, client *http.Client, conn storage.Connection, sec storage.ConnectionSecret, apiPath string, out any) error {
	base := m.mgmtBaseURL(conn)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+apiPath, nil)
	if err != nil {
		return err
	}
	user := strings.TrimSpace(conn.Config.Username)
	if user == "" {
		user = "guest"
	}
	pass := sec.Password
	if pass == "" && user == "guest" {
		pass = "guest"
	}
	req.SetBasicAuth(user, pass)

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	if err != nil {
		return err
	}
	if resp.StatusCode >= 400 {
		return fmt.Errorf("Management API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return json.Unmarshal(body, out)
}

func (m *Manager) Test(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) TestResult {
	start := time.Now()
	vhost := resolveVHost(conn, "")
	amqpConn, err := m.dialAMQP(ctx, conn, sec, vhost)
	if err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}
	ver := "RabbitMQ"
	if v, ok := amqpConn.Properties["version"]; ok {
		ver = fmt.Sprintf("RabbitMQ %v", v)
	}
	_ = amqpConn.Close()

	// Best-effort probe of Management HTTP API
	mgmtOK := false
	client := m.newMgmtHTTPClient(conn)
	var ov struct {
		RabbitMQVersion string `json:"rabbitmq_version"`
		ClusterName     string `json:"cluster_name"`
	}
	if m.mgmtGetJSON(ctx, client, conn, sec, "/api/overview", &ov) == nil {
		mgmtOK = true
		if ov.RabbitMQVersion != "" {
			ver = "RabbitMQ " + ov.RabbitMQVersion
		}
		if ov.ClusterName != "" {
			ver += " · " + ov.ClusterName
		}
	}

	return TestResult{
		OK:            true,
		LatencyMs:     time.Since(start).Milliseconds(),
		Version:       ver,
		MgmtAvailable: mgmtOK,
	}
}

func (m *Manager) Overview(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, vhostOverride string) (Overview, error) {
	activeVHost := resolveVHost(conn, vhostOverride)

	// Always verify AMQP connectivity if Management API fails
	client := m.newMgmtHTTPClient(conn)
	var rawOverview struct {
		ClusterName     string `json:"cluster_name"`
		RabbitMQVersion string `json:"rabbitmq_version"`
		ErlangVersion   string `json:"erlang_version"`
		QueueTotals     struct {
			Messages int64 `json:"messages"`
			Ready    int64 `json:"messages_ready"`
			Unacked  int64 `json:"messages_unacknowledged"`
		} `json:"queue_totals"`
		ObjectTotals struct {
			Queues      int `json:"queues"`
			Exchanges   int `json:"exchanges"`
			Consumers   int `json:"consumers"`
			Connections int `json:"connections"`
		} `json:"object_totals"`
	}

	if err := m.mgmtGetJSON(ctx, client, conn, sec, "/api/overview", &rawOverview); err != nil {
		// Fallback: verify AMQP port still connects cleanly so user can still Safe Peek / Publish manually
		amqpConn, amqpErr := m.dialAMQP(ctx, conn, sec, activeVHost)
		if amqpErr != nil {
			return Overview{}, amqpErr
		}
		ver := ""
		if v, ok := amqpConn.Properties["version"]; ok {
			ver = fmt.Sprint(v)
		}
		_ = amqpConn.Close()
		return Overview{
			Version:       ver,
			MgmtAvailable: false,
			MgmtNote:      fmt.Sprintf("未检测到 RabbitMQ Management HTTP API（端口 %d）：%v；仍可通过下方 AMQP 安全 Peek 与发送消息。", effectiveMgmtPort(conn), err),
			VHosts:        []string{activeVHost},
			ActiveVHost:   activeVHost,
			Exchanges:     []ExchangeInfo{},
			Queues:        []QueueInfo{},
			Bindings:      []BindingInfo{},
		}, nil
	}

	var rawVHosts []struct {
		Name string `json:"name"`
	}
	vhosts := []string{activeVHost}
	if m.mgmtGetJSON(ctx, client, conn, sec, "/api/vhosts", &rawVHosts) == nil && len(rawVHosts) > 0 {
		vhosts = make([]string, 0, len(rawVHosts))
		for _, vh := range rawVHosts {
			vhosts = append(vhosts, vh.Name)
		}
		sort.Strings(vhosts)
	}

	vhEsc := url.PathEscape(activeVHost)

	var rawExchanges []ExchangeInfo
	_ = m.mgmtGetJSON(ctx, client, conn, sec, "/api/exchanges/"+vhEsc, &rawExchanges)
	sort.Slice(rawExchanges, func(i, j int) bool {
		if rawExchanges[i].Name == "" || rawExchanges[j].Name == "" {
			return rawExchanges[i].Name < rawExchanges[j].Name
		}
		return rawExchanges[i].Name < rawExchanges[j].Name
	})

	var rawQueues []struct {
		Name       string `json:"name"`
		VHost      string `json:"vhost"`
		State      string `json:"state"`
		Durable    bool   `json:"durable"`
		AutoDelete bool   `json:"auto_delete"`
		Exclusive  bool   `json:"exclusive"`
		Messages   int64  `json:"messages"`
		Ready      int64  `json:"messages_ready"`
		Unacked    int64  `json:"messages_unacknowledged"`
		Consumers  int    `json:"consumers"`
		Memory     int64  `json:"memory"`
		MsgStats   struct {
			PublishDetails struct {
				Rate float64 `json:"rate"`
			} `json:"publish_details"`
			DeliverGetDetails struct {
				Rate float64 `json:"rate"`
			} `json:"deliver_get_details"`
		} `json:"message_stats"`
	}
	_ = m.mgmtGetJSON(ctx, client, conn, sec, "/api/queues/"+vhEsc, &rawQueues)
	queues := make([]QueueInfo, 0, len(rawQueues))
	for _, q := range rawQueues {
		queues = append(queues, QueueInfo{
			Name:        q.Name,
			VHost:       q.VHost,
			State:       q.State,
			Durable:     q.Durable,
			AutoDelete:  q.AutoDelete,
			Exclusive:   q.Exclusive,
			Messages:    q.Messages,
			Ready:       q.Ready,
			Unacked:     q.Unacked,
			Consumers:   q.Consumers,
			MemoryBytes: q.Memory,
			PublishRate: q.MsgStats.PublishDetails.Rate,
			DeliverRate: q.MsgStats.DeliverGetDetails.Rate,
		})
	}
	sort.Slice(queues, func(i, j int) bool { return queues[i].Name < queues[j].Name })

	var rawBindings []BindingInfo
	_ = m.mgmtGetJSON(ctx, client, conn, sec, "/api/bindings/"+vhEsc, &rawBindings)
	if rawBindings == nil {
		rawBindings = []BindingInfo{}
	}
	if rawExchanges == nil {
		rawExchanges = []ExchangeInfo{}
	}

	return Overview{
		ClusterName:   rawOverview.ClusterName,
		Version:       rawOverview.RabbitMQVersion,
		ErlangVersion: rawOverview.ErlangVersion,
		MgmtAvailable: true,
		VHosts:        vhosts,
		ActiveVHost:   activeVHost,
		Totals: OverviewTotals{
			Messages:    rawOverview.QueueTotals.Messages,
			Ready:       rawOverview.QueueTotals.Ready,
			Unacked:     rawOverview.QueueTotals.Unacked,
			Queues:      rawOverview.ObjectTotals.Queues,
			Exchanges:   rawOverview.ObjectTotals.Exchanges,
			Consumers:   rawOverview.ObjectTotals.Consumers,
			Connections: rawOverview.ObjectTotals.Connections,
		},
		Exchanges: rawExchanges,
		Queues:    queues,
		Bindings:  rawBindings,
	}, nil
}

func effectiveMgmtPort(conn storage.Connection) int {
	if conn.Config.MgmtPort > 0 {
		return conn.Config.MgmtPort
	}
	return 15672
}

// SafePeek fetches up to req.Count messages using basic.get(autoAck=false) and
// requeues all unacked messages via Nack(multiple=true, requeue=true) before closing.
func (m *Manager) SafePeek(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, req PeekRequest) (PeekResult, error) {
	queue := strings.TrimSpace(req.Queue)
	if queue == "" {
		return PeekResult{}, errors.New("queue 名称不能为空")
	}
	vhost := resolveVHost(conn, req.VHost)
	count := req.Count
	if count <= 0 {
		count = 10
	} else if count > 50 {
		count = 50
	}

	start := time.Now()
	amqpConn, err := m.dialAMQP(ctx, conn, sec, vhost)
	if err != nil {
		return PeekResult{}, err
	}
	defer amqpConn.Close()

	ch, err := amqpConn.Channel()
	if err != nil {
		return PeekResult{}, err
	}
	defer ch.Close()

	deliveries := make([]amqp.Delivery, 0, count)
	remaining := 0
	for i := 0; i < count; i++ {
		if ctx.Err() != nil {
			break
		}
		d, ok, getErr := ch.Get(queue, false)
		if getErr != nil {
			// Requeue anything fetched so far before returning error
			if len(deliveries) > 0 {
				_ = deliveries[len(deliveries)-1].Nack(true, true)
			}
			return PeekResult{}, getErr
		}
		if !ok {
			break
		}
		remaining = int(d.MessageCount)
		deliveries = append(deliveries, d)
	}

	// Requeue all peeked deliveries immediately so zero messages are consumed.
	if len(deliveries) > 0 {
		if nackErr := deliveries[len(deliveries)-1].Nack(true, true); nackErr != nil {
			return PeekResult{}, fmt.Errorf("消息已读取但回滚入队失败: %w", nackErr)
		}
	}

	msgs := make([]PeekMessage, 0, len(deliveries))
	for idx, d := range deliveries {
		payload := ""
		isBin := false
		if len(d.Body) > 0 {
			if utf8.Valid(d.Body) {
				payload = string(d.Body)
			} else {
				isBin = true
				payload = fmt.Sprintf("<binary %d bytes>", len(d.Body))
			}
		}
		ts := ""
		if !d.Timestamp.IsZero() {
			ts = d.Timestamp.UTC().Format(time.RFC3339)
		}
		var headers map[string]any
		if len(d.Headers) > 0 {
			headers = make(map[string]any, len(d.Headers))
			for k, v := range d.Headers {
				headers[k] = v
			}
		}
		msgs = append(msgs, PeekMessage{
			Index:         idx + 1,
			Exchange:      d.Exchange,
			RoutingKey:    d.RoutingKey,
			Redelivered:   d.Redelivered,
			DeliveryMode:  d.DeliveryMode,
			ContentType:   d.ContentType,
			CorrelationID: d.CorrelationId,
			MessageID:     d.MessageId,
			ReplyTo:       d.ReplyTo,
			Timestamp:     ts,
			Headers:       headers,
			Payload:       payload,
			IsBinary:      isBin,
			SizeBytes:     len(d.Body),
		})
	}

	return PeekResult{
		Queue:          queue,
		VHost:          vhost,
		Messages:       msgs,
		RemainingCount: remaining + len(msgs),
		DurationMs:     time.Since(start).Milliseconds(),
	}, nil
}

func (m *Manager) Publish(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, req PublishRequest) error {
	vhost := resolveVHost(conn, req.VHost)
	amqpConn, err := m.dialAMQP(ctx, conn, sec, vhost)
	if err != nil {
		return err
	}
	defer amqpConn.Close()

	ch, err := amqpConn.Channel()
	if err != nil {
		return err
	}
	defer ch.Close()

	var deliveryMode uint8 = amqp.Transient
	if req.Persistent {
		deliveryMode = amqp.Persistent
	}
	ct := strings.TrimSpace(req.ContentType)
	if ct == "" {
		ct = "application/json"
	}
	var table amqp.Table
	if len(req.Headers) > 0 {
		table = amqp.Table{}
		for k, v := range req.Headers {
			if strings.TrimSpace(k) != "" {
				table[strings.TrimSpace(k)] = v
			}
		}
	}

	pub := amqp.Publishing{
		Headers:       table,
		ContentType:   ct,
		DeliveryMode:  deliveryMode,
		CorrelationId: strings.TrimSpace(req.CorrelationID),
		MessageId:     strings.TrimSpace(req.MessageID),
		Timestamp:     time.Now(),
		Body:          []byte(req.Body),
	}
	return ch.PublishWithContext(ctx, strings.TrimSpace(req.Exchange), strings.TrimSpace(req.RoutingKey), false, false, pub)
}

func (m *Manager) PurgeQueue(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, req PurgeRequest) (int, error) {
	queue := strings.TrimSpace(req.Queue)
	if queue == "" {
		return 0, errors.New("queue 名称不能为空")
	}
	vhost := resolveVHost(conn, req.VHost)
	amqpConn, err := m.dialAMQP(ctx, conn, sec, vhost)
	if err != nil {
		return 0, err
	}
	defer amqpConn.Close()

	ch, err := amqpConn.Channel()
	if err != nil {
		return 0, err
	}
	defer ch.Close()

	return ch.QueuePurge(queue, false)
}
