package redisdriver

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"devdock/internal/storage"
	"devdock/internal/tunnel"

	goredis "github.com/redis/go-redis/v9"
)

type KeySummary struct {
	Key  string `json:"key"`
	Type string `json:"type"`
	TTL  int64  `json:"ttl"` // -1 permanent, -2 missing, >=0 seconds
}

type ScanResult struct {
	Cursor uint64       `json:"cursor"`
	Keys   []KeySummary `json:"keys"`
	DBSize int64        `json:"db_size"`
}

type ZSetMember struct {
	Member string  `json:"member"`
	Score  float64 `json:"score"`
}

type KeyDetail struct {
	Key     string            `json:"key"`
	Type    string            `json:"type"`
	TTL     int64             `json:"ttl"`
	Length  int64             `json:"length"`
	String  string            `json:"string,omitempty"`
	Hash    map[string]string `json:"hash,omitempty"`
	List    []string          `json:"list,omitempty"`
	Set     []string          `json:"set,omitempty"`
	ZSet    []ZSetMember      `json:"zset,omitempty"`
}

type SetKeyInput struct {
	Key    string            `json:"key"`
	Type   string            `json:"type"` // string | hash | list | set | zset
	TTL    int64             `json:"ttl"`  // -1 keep/no expire, >0 seconds
	String string            `json:"string,omitempty"`
	Hash   map[string]string `json:"hash,omitempty"`
	List   []string          `json:"list,omitempty"`
	Set    []string          `json:"set,omitempty"`
	ZSet   []ZSetMember      `json:"zset,omitempty"`
}

type InfoSummary struct {
	Version          string         `json:"version"`
	Mode             string         `json:"mode"`
	UptimeSeconds    int64          `json:"uptime_seconds"`
	ConnectedClients int64          `json:"connected_clients"`
	UsedMemoryHuman  string         `json:"used_memory_human"`
	OpsPerSec        int64          `json:"ops_per_sec"`
	HitRate          float64        `json:"hit_rate"`
	Keyspaces        map[string]int `json:"keyspaces"`
}

type TestResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int64  `json:"latency_ms"`
	Version   string `json:"version"`
	Message   string `json:"message,omitempty"`
}

type Manager struct {
	tunnels *tunnel.Pool
	mu      sync.Mutex
	clients map[string]*goredis.Client
}

func NewManager(tunnels *tunnel.Pool) *Manager {
	return &Manager{
		tunnels: tunnels,
		clients: make(map[string]*goredis.Client),
	}
}

func (m *Manager) Evict(connID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, c := range m.clients {
		if k == connID || strings.HasPrefix(k, connID+"::") {
			_ = c.Close()
			delete(m.clients, k)
		}
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, c := range m.clients {
		_ = c.Close()
		delete(m.clients, k)
	}
}

func (m *Manager) buildDialer(tunnelID string) func(ctx context.Context, network, addr string) (net.Conn, error) {
	if tunnelID == "" {
		return nil
	}
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		return m.tunnels.DialContext(ctx, tunnelID, network, addr)
	}
}

func parseSentinelAddrs(host string, port int) []string {
	if port <= 0 {
		port = 26379
	}
	rawParts := strings.Split(host, ",")
	addrs := make([]string, 0, len(rawParts))
	for _, p := range rawParts {
		item := strings.TrimSpace(p)
		if item == "" {
			continue
		}
		if strings.Contains(item, ":") {
			addrs = append(addrs, item)
		} else {
			addrs = append(addrs, net.JoinHostPort(item, strconv.Itoa(port)))
		}
	}
	if len(addrs) == 0 {
		addrs = append(addrs, net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	}
	return addrs
}

// resolveSentinelMasterName queries the configured sentinel nodes for the first master name
// when MasterName is left blank by the user.
func (m *Manager) resolveSentinelMasterName(ctx context.Context, addrs []string, conn storage.Connection, sec storage.ConnectionSecret) (string, error) {
	var lastErr error
	for _, addr := range addrs {
		scOpts := &goredis.Options{
			Addr:         addr,
			DialTimeout:  6 * time.Second,
			ReadTimeout:  6 * time.Second,
			WriteTimeout: 6 * time.Second,
			Dialer:       m.buildDialer(conn.TunnelID),
		}
		if conn.Config.TLS {
			scOpts.TLSConfig = &tls.Config{InsecureSkipVerify: true}
		}
		sc := goredis.NewClient(scOpts)
		val, err := sc.Do(ctx, "SENTINEL", "MASTERS").Result()
		_ = sc.Close()
		if err != nil {
			// Some sentinels require ACL/auth; retry with provided credentials once.
			scOpts.Username = conn.Config.Username
			scOpts.Password = sec.Password
			scAuth := goredis.NewClient(scOpts)
			val, err = scAuth.Do(ctx, "SENTINEL", "MASTERS").Result()
			_ = scAuth.Close()
		}
		if err != nil {
			lastErr = err
			continue
		}
		if name := extractFirstMasterName(val); name != "" {
			return name, nil
		}
		lastErr = errors.New("sentinel returned no master nodes")
	}
	if lastErr == nil {
		lastErr = errors.New("failed to resolve sentinel master name")
	}
	return "", lastErr
}

func extractFirstMasterName(val any) string {
	masters, ok := val.([]any)
	if !ok || len(masters) == 0 {
		return ""
	}
	first := masters[0]
	switch m := first.(type) {
	case map[any]any:
		for k, v := range m {
			if strings.EqualFold(fmt.Sprint(k), "name") {
				return fmt.Sprint(v)
			}
		}
	case map[string]any:
		if v, ok := m["name"]; ok {
			return fmt.Sprint(v)
		}
	case []any:
		for i := 0; i+1 < len(m); i += 2 {
			if strings.EqualFold(fmt.Sprint(m[i]), "name") {
				return fmt.Sprint(m[i+1])
			}
		}
	}
	return ""
}

func (m *Manager) newClientWithContext(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, dbOverride int) (*goredis.Client, string, error) {
	host := conn.Config.Host
	if host == "" {
		host = "127.0.0.1"
	}
	port := conn.Config.Port
	dbIdx := dbOverride
	if dbIdx < 0 {
		dbIdx, _ = strconv.Atoi(conn.Config.Database)
	}

	var tlsCfg *tls.Config
	if conn.Config.TLS {
		tlsCfg = &tls.Config{InsecureSkipVerify: true}
	}
	dialer := m.buildDialer(conn.TunnelID)

	if conn.Config.Sentinel {
		addrs := parseSentinelAddrs(host, port)
		masterName := strings.TrimSpace(conn.Config.MasterName)
		if masterName == "" {
			resolved, err := m.resolveSentinelMasterName(ctx, addrs, conn, sec)
			if err != nil {
				return nil, "", fmt.Errorf("sentinel auto-discover master failed: %w", err)
			}
			masterName = resolved
		}
		foOpts := &goredis.FailoverOptions{
			MasterName:    masterName,
			SentinelAddrs: addrs,
			Username:      conn.Config.Username,
			Password:      sec.Password,
			DB:            dbIdx,
			DialTimeout:   6 * time.Second,
			ReadTimeout:   10 * time.Second,
			WriteTimeout:  10 * time.Second,
			TLSConfig:     tlsCfg,
			Dialer:        dialer,
		}
		return goredis.NewFailoverClient(foOpts), masterName, nil
	}

	if port <= 0 {
		port = 6379
	}
	opts := &goredis.Options{
		Addr:         net.JoinHostPort(host, strconv.Itoa(port)),
		Username:     conn.Config.Username,
		Password:     sec.Password,
		DB:           dbIdx,
		DialTimeout:  6 * time.Second,
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 10 * time.Second,
		TLSConfig:    tlsCfg,
		Dialer:       dialer,
	}
	return goredis.NewClient(opts), "", nil
}

func (m *Manager) getClient(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int) (*goredis.Client, error) {
	key := fmt.Sprintf("%s::%d", conn.ID, db)
	m.mu.Lock()
	if c, ok := m.clients[key]; ok {
		m.mu.Unlock()
		return c, nil
	}
	m.mu.Unlock()

	c, _, err := m.newClientWithContext(ctx, conn, sec, db)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if existing, ok := m.clients[key]; ok {
		m.mu.Unlock()
		_ = c.Close()
		return existing, nil
	}
	m.clients[key] = c
	m.mu.Unlock()
	return c, nil
}

func (m *Manager) Test(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) TestResult {
	start := time.Now()
	c, masterName, err := m.newClientWithContext(ctx, conn, sec, -1)
	if err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}
	defer c.Close()

	if err := c.Ping(ctx).Err(); err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}
	infoText, _ := c.Info(ctx, "server").Result()
	mode := parseInfoField(infoText, "redis_mode")
	ver := parseInfoField(infoText, "redis_version")
	if ver != "" {
		ver = "Redis " + ver
	}
	if conn.Config.Sentinel {
		if ver != "" {
			ver += fmt.Sprintf(" (Sentinel · %s)", masterName)
		} else {
			ver = fmt.Sprintf("Sentinel · %s", masterName)
		}
	} else if strings.EqualFold(mode, "sentinel") {
		return TestResult{
			OK:        false,
			LatencyMs: time.Since(start).Milliseconds(),
			Version:   ver,
			Message:   "检测到目标为 Redis Sentinel（哨兵）节点，请勾选「启用哨兵模式」后保存再连接",
		}
	}
	return TestResult{
		OK:        true,
		LatencyMs: time.Since(start).Milliseconds(),
		Version:   ver,
	}
}

func (m *Manager) Info(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int) (InfoSummary, error) {
	c, err := m.getClient(ctx, conn, sec, db)
	if err != nil {
		return InfoSummary{}, err
	}
	raw, err := c.Info(ctx).Result()
	if err != nil {
		return InfoSummary{}, err
	}
	hits, _ := strconv.ParseFloat(parseInfoField(raw, "keyspace_hits"), 64)
	misses, _ := strconv.ParseFloat(parseInfoField(raw, "keyspace_misses"), 64)
	hitRate := 0.0
	if hits+misses > 0 {
		hitRate = (hits / (hits + misses)) * 100
	}
	uptime, _ := strconv.ParseInt(parseInfoField(raw, "uptime_in_seconds"), 10, 64)
	clients, _ := strconv.ParseInt(parseInfoField(raw, "connected_clients"), 10, 64)
	ops, _ := strconv.ParseInt(parseInfoField(raw, "instantaneous_ops_per_sec"), 10, 64)

	keyspaces := map[string]int{}
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "db") && strings.Contains(line, ":keys=") {
			parts := strings.SplitN(line, ":", 2)
			dbName := parts[0]
			for _, kv := range strings.Split(parts[1], ",") {
				if strings.HasPrefix(kv, "keys=") {
					cnt, _ := strconv.Atoi(strings.TrimPrefix(kv, "keys="))
					keyspaces[dbName] = cnt
				}
			}
		}
	}

	return InfoSummary{
		Version:          parseInfoField(raw, "redis_version"),
		Mode:             parseInfoField(raw, "redis_mode"),
		UptimeSeconds:    uptime,
		ConnectedClients: clients,
		UsedMemoryHuman:  parseInfoField(raw, "used_memory_human"),
		OpsPerSec:        ops,
		HitRate:          hitRate,
		Keyspaces:        keyspaces,
	}, nil
}

func (m *Manager) ScanKeys(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int, pattern string, cursor uint64, count int64) (ScanResult, error) {
	if pattern == "" {
		pattern = "*"
	}
	if count <= 0 || count > 500 {
		count = 200
	}
	c, err := m.getClient(ctx, conn, sec, db)
	if err != nil {
		return ScanResult{}, err
	}
	dbSize, _ := c.DBSize(ctx).Result()

	keys, nextCursor, err := c.Scan(ctx, cursor, pattern, count).Result()
	if err != nil {
		return ScanResult{}, err
	}

	// Pipeline TYPE and TTL for all scanned keys in a single round-trip.
	pipe := c.Pipeline()
	typeCmds := make([]*goredis.StatusCmd, len(keys))
	ttlCmds := make([]*goredis.DurationCmd, len(keys))
	for i, k := range keys {
		typeCmds[i] = pipe.Type(ctx, k)
		ttlCmds[i] = pipe.TTL(ctx, k)
	}
	_, _ = pipe.Exec(ctx)

	out := make([]KeySummary, 0, len(keys))
	for i, k := range keys {
		ttlSec := int64(-1)
		d := ttlCmds[i].Val()
		if d == -2 {
			ttlSec = -2
		} else if d >= 0 {
			ttlSec = int64(d.Seconds())
		}
		out = append(out, KeySummary{
			Key:  k,
			Type: typeCmds[i].Val(),
			TTL:  ttlSec,
		})
	}
	return ScanResult{
		Cursor: nextCursor,
		Keys:   out,
		DBSize: dbSize,
	}, nil
}

func (m *Manager) GetKey(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int, key string) (KeyDetail, error) {
	c, err := m.getClient(ctx, conn, sec, db)
	if err != nil {
		return KeyDetail{}, err
	}
	kType, err := c.Type(ctx, key).Result()
	if err != nil {
		return KeyDetail{}, err
	}
	if kType == "none" {
		return KeyDetail{}, errors.New("key does not exist")
	}
	ttlDur, _ := c.TTL(ctx, key).Result()
	ttlSec := int64(-1)
	if ttlDur >= 0 {
		ttlSec = int64(ttlDur.Seconds())
	}

	detail := KeyDetail{
		Key:  key,
		Type: kType,
		TTL:  ttlSec,
	}

	switch kType {
	case "string":
		val, err := c.Get(ctx, key).Result()
		if err != nil {
			return KeyDetail{}, err
		}
		detail.String = val
		detail.Length = int64(len(val))
	case "hash":
		val, err := c.HGetAll(ctx, key).Result()
		if err != nil {
			return KeyDetail{}, err
		}
		detail.Hash = val
		detail.Length = int64(len(val))
	case "list":
		n, _ := c.LLen(ctx, key).Result()
		val, err := c.LRange(ctx, key, 0, 199).Result()
		if err != nil {
			return KeyDetail{}, err
		}
		detail.List = val
		detail.Length = n
	case "set":
		n, _ := c.SCard(ctx, key).Result()
		val, err := c.SMembers(ctx, key).Result()
		if err != nil {
			return KeyDetail{}, err
		}
		detail.Set = val
		detail.Length = n
	case "zset":
		n, _ := c.ZCard(ctx, key).Result()
		val, err := c.ZRangeWithScores(ctx, key, 0, 199).Result()
		if err != nil {
			return KeyDetail{}, err
		}
		zs := make([]ZSetMember, 0, len(val))
		for _, item := range val {
			zs = append(zs, ZSetMember{
				Member: fmt.Sprint(item.Member),
				Score:  item.Score,
			})
		}
		detail.ZSet = zs
		detail.Length = n
	}
	return detail, nil
}

func (m *Manager) SetKey(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int, in SetKeyInput) error {
	if in.Key == "" {
		return errors.New("key is required")
	}
	c, err := m.getClient(ctx, conn, sec, db)
	if err != nil {
		return err
	}
	var exp time.Duration
	if in.TTL > 0 {
		exp = time.Duration(in.TTL) * time.Second
	}

	switch strings.ToLower(in.Type) {
	case "string", "":
		return c.Set(ctx, in.Key, in.String, exp).Err()
	case "hash":
		pipe := c.TxPipeline()
		pipe.Del(ctx, in.Key)
		if len(in.Hash) > 0 {
			args := make([]any, 0, len(in.Hash)*2)
			for k, v := range in.Hash {
				args = append(args, k, v)
			}
			pipe.HSet(ctx, in.Key, args...)
		}
		if exp > 0 {
			pipe.Expire(ctx, in.Key, exp)
		}
		_, err := pipe.Exec(ctx)
		return err
	case "list":
		pipe := c.TxPipeline()
		pipe.Del(ctx, in.Key)
		if len(in.List) > 0 {
			args := make([]any, len(in.List))
			for i, v := range in.List {
				args[i] = v
			}
			pipe.RPush(ctx, in.Key, args...)
		}
		if exp > 0 {
			pipe.Expire(ctx, in.Key, exp)
		}
		_, err := pipe.Exec(ctx)
		return err
	case "set":
		pipe := c.TxPipeline()
		pipe.Del(ctx, in.Key)
		if len(in.Set) > 0 {
			args := make([]any, len(in.Set))
			for i, v := range in.Set {
				args[i] = v
			}
			pipe.SAdd(ctx, in.Key, args...)
		}
		if exp > 0 {
			pipe.Expire(ctx, in.Key, exp)
		}
		_, err := pipe.Exec(ctx)
		return err
	case "zset":
		pipe := c.TxPipeline()
		pipe.Del(ctx, in.Key)
		if len(in.ZSet) > 0 {
			members := make([]goredis.Z, len(in.ZSet))
			for i, item := range in.ZSet {
				members[i] = goredis.Z{Score: item.Score, Member: item.Member}
			}
			pipe.ZAdd(ctx, in.Key, members...)
		}
		if exp > 0 {
			pipe.Expire(ctx, in.Key, exp)
		}
		_, err := pipe.Exec(ctx)
		return err
	default:
		return fmt.Errorf("unsupported redis type: %s", in.Type)
	}
}

func (m *Manager) UpdateTTL(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int, key string, ttlSeconds int64) error {
	c, err := m.getClient(ctx, conn, sec, db)
	if err != nil {
		return err
	}
	if ttlSeconds < 0 {
		return c.Persist(ctx, key).Err()
	}
	return c.Expire(ctx, key, time.Duration(ttlSeconds)*time.Second).Err()
}

func (m *Manager) DeleteKey(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int, key string) error {
	c, err := m.getClient(ctx, conn, sec, db)
	if err != nil {
		return err
	}
	return c.Del(ctx, key).Err()
}

func (m *Manager) ExecCommand(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, db int, args []string) (string, int64, error) {
	if len(args) == 0 {
		return "", 0, errors.New("empty command")
	}
	c, err := m.getClient(ctx, conn, sec, db)
	if err != nil {
		return "", 0, err
	}
	start := time.Now()
	anyArgs := make([]any, len(args))
	for i, a := range args {
		anyArgs[i] = a
	}
	val, err := c.Do(ctx, anyArgs...).Result()
	dur := time.Since(start).Milliseconds()
	if err != nil {
		if errors.Is(err, goredis.Nil) {
			return "(nil)", dur, nil
		}
		return "", dur, err
	}
	return formatRedisValue(val, 0), dur, nil
}

// ParseCommand splits a raw Redis CLI line respecting single and double quotes.
func ParseCommand(raw string) []string {
	var args []string
	var cur strings.Builder
	inQuote := rune(0)
	escaped := false

	for _, r := range raw {
		if escaped {
			cur.WriteRune(r)
			escaped = false
			continue
		}
		if r == '\\' && inQuote != '\'' {
			escaped = true
			continue
		}
		if inQuote != 0 {
			if r == inQuote {
				inQuote = 0
			} else {
				cur.WriteRune(r)
			}
			continue
		}
		if r == '"' || r == '\'' {
			inQuote = r
			continue
		}
		if r == ' ' || r == '\t' || r == '\n' {
			if cur.Len() > 0 {
				args = append(args, cur.String())
				cur.Reset()
			}
			continue
		}
		cur.WriteRune(r)
	}
	if cur.Len() > 0 {
		args = append(args, cur.String())
	}
	return args
}

func formatRedisValue(v any, depth int) string {
	indent := strings.Repeat("  ", depth)
	switch val := v.(type) {
	case nil:
		return "(nil)"
	case string:
		return val
	case []byte:
		return string(val)
	case int64:
		return fmt.Sprintf("(integer) %d", val)
	case []any:
		if len(val) == 0 {
			return "(empty array)"
		}
		var sb strings.Builder
		for i, item := range val {
			if i > 0 {
				sb.WriteString("\n")
			}
			sb.WriteString(fmt.Sprintf("%s%d) %s", indent, i+1, formatRedisValue(item, depth+1)))
		}
		return sb.String()
	case map[any]any:
		var sb strings.Builder
		idx := 0
		for k, item := range val {
			if idx > 0 {
				sb.WriteString("\n")
			}
			sb.WriteString(fmt.Sprintf("%s%v => %s", indent, k, formatRedisValue(item, depth+1)))
			idx++
		}
		return sb.String()
	default:
		return fmt.Sprint(val)
	}
}

func parseInfoField(raw, field string) string {
	prefix := field + ":"
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, prefix) {
			return strings.TrimPrefix(line, prefix)
		}
	}
	return ""
}
