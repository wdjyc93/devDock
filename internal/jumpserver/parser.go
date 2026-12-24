package jumpserver

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// ParsedConnection represents connection parameters extracted from JumpServer text blocks, CLI commands, or URIs.
type ParsedConnection struct {
	Type     string `json:"type"` // mysql | redis | es | ssh | kafka | rabbitmq
	Name     string `json:"name,omitempty"`
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	Database string `json:"database,omitempty"`
	TLS      bool   `json:"tls,omitempty"`
}

var (
	reHostShort   = regexp.MustCompile(`(?i)(?:^|\s)-h\s+['"]?([^\s'"]+)['"]?`)
	reHostLong    = regexp.MustCompile(`(?i)--host(?:=|\s+)['"]?([^\s'"]+)['"]?`)
	rePortUpper   = regexp.MustCompile(`(?:^|\s)-P\s+(\d+)`)
	rePortLower   = regexp.MustCompile(`(?:^|\s)-p\s+(\d+)`)
	rePortLong    = regexp.MustCompile(`(?i)--port(?:=|\s+)(\d+)`)
	reUserShort   = regexp.MustCompile(`(?i)(?:^|\s)-u\s*['"]?([^\s'"]+)['"]?`)
	reUserLong    = regexp.MustCompile(`(?i)--user(?:name)?(?:=|\s+)['"]?([^\s'"]+)['"]?`)
	rePassMysql   = regexp.MustCompile(`(?:^|\s)-p(?:'([^']*)'|"([^"]*)"|([^\s\d]\S*))`)
	rePassLong    = regexp.MustCompile(`(?i)--password(?:=|\s+)['"]?([^\s'"]+)['"]?`)
	reRedisAuth   = regexp.MustCompile(`(?i)(?:^|\s)-a\s+['"]?([^\s'"]+)['"]?`)
	reDBLong      = regexp.MustCompile(`(?i)(?:--database|-D)(?:=|\s+)['"]?([^\s'"]+)['"]?`)
	reRedisDB     = regexp.MustCompile(`(?i)(?:^|\s)-n\s+(\d+)`)
	reSSHAt       = regexp.MustCompile(`([^\s@]+)@([A-Za-z0-9._-]+)`)
)

// ParseConnectionText parses JumpServer Luna/Magnus connection cards, CLI commands, or connection URIs.
func ParseConnectionText(raw string) ParsedConnection {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ParsedConnection{}
	}

	// 1. Check URI form (mysql://, redis://, rediss://, ssh://, http://, https://)
	if idx := strings.Index(trimmed, "://"); idx > 0 && idx <= 12 && !strings.ContainsAny(trimmed[:idx], " \t\n\r") {
		if parsed, ok := parseURI(trimmed); ok {
			return parsed
		}
	}

	// 2. Check CLI commands (mysql ..., redis-cli ..., ssh ...)
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "mysql") || strings.Contains(lower, "mysql -h") {
		return parseMySQLCLI(trimmed)
	}
	if strings.HasPrefix(lower, "redis-cli") || strings.Contains(lower, "redis-cli ") {
		return parseRedisCLI(trimmed)
	}
	if strings.HasPrefix(lower, "ssh ") {
		return parseSSHCLI(trimmed)
	}

	// 3. Key-value multi-line JumpServer / web modal text
	return parseKeyValueBlock(trimmed)
}

func parseURI(raw string) (ParsedConnection, bool) {
	// Take first non-empty token if extra trailing text exists
	firstLine := strings.Split(raw, "\n")[0]
	u, err := url.Parse(strings.TrimSpace(firstLine))
	if err != nil || u.Hostname() == "" {
		return ParsedConnection{}, false
	}
	out := ParsedConnection{
		Host: u.Hostname(),
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "mysql", "mariadb", "mysql2":
		out.Type = "mysql"
		out.Port = 3306
	case "redis", "rediss":
		out.Type = "redis"
		out.Port = 6379
		out.TLS = scheme == "rediss"
	case "ssh":
		out.Type = "ssh"
		out.Port = 22
	case "http", "https":
		out.Type = "es"
		if scheme == "https" {
			out.Port = 9200
			out.TLS = true
		} else {
			out.Port = 9200
		}
	case "kafka":
		out.Type = "kafka"
		out.Port = 9092
	case "amqp", "amqps":
		out.Type = "rabbitmq"
		out.TLS = scheme == "amqps"
		if out.TLS {
			out.Port = 5671
		} else {
			out.Port = 5672
		}
	default:
		out.Type = "mysql"
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.Atoi(p); err == nil && n > 0 {
			out.Port = n
		}
	}
	if u.User != nil {
		out.Username = u.User.Username()
		if pw, ok := u.User.Password(); ok {
			out.Password = pw
		}
	}
	db := strings.TrimPrefix(u.Path, "/")
	if db != "" {
		out.Database = db
	}
	return out, true
}

func parseMySQLCLI(raw string) ParsedConnection {
	out := ParsedConnection{Type: "mysql", Port: 3306}
	if m := reHostShort.FindStringSubmatch(raw); len(m) > 1 {
		out.Host = m[1]
	} else if m := reHostLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Host = m[1]
	}
	if m := rePortUpper.FindStringSubmatch(raw); len(m) > 1 {
		out.Port, _ = strconv.Atoi(m[1])
	} else if m := rePortLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Port, _ = strconv.Atoi(m[1])
	}
	if m := reUserShort.FindStringSubmatch(raw); len(m) > 1 {
		out.Username = m[1]
	} else if m := reUserLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Username = m[1]
	}
	if m := rePassLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Password = m[1]
	} else if m := rePassMysql.FindStringSubmatch(raw); len(m) > 1 {
		for _, cand := range m[1:] {
			if cand != "" {
				out.Password = cand
				break
			}
		}
	}
	if m := reDBLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Database = m[1]
	} else {
		// Check trailing bare database name token not preceded by flag
		fields := strings.Fields(raw)
		if len(fields) > 1 {
			last := strings.Trim(fields[len(fields)-1], `"'`)
			prev := fields[len(fields)-2]
			if !strings.HasPrefix(last, "-") && !strings.Contains(last, "=") &&
				prev != "-h" && prev != "-P" && prev != "-u" && prev != "-p" &&
				!strings.HasPrefix(prev, "--") {
				out.Database = last
			}
		}
	}
	return out
}

func parseRedisCLI(raw string) ParsedConnection {
	out := ParsedConnection{Type: "redis", Port: 6379}
	if m := reHostShort.FindStringSubmatch(raw); len(m) > 1 {
		out.Host = m[1]
	} else if m := reHostLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Host = m[1]
	}
	if m := rePortLower.FindStringSubmatch(raw); len(m) > 1 {
		out.Port, _ = strconv.Atoi(m[1])
	} else if m := rePortUpper.FindStringSubmatch(raw); len(m) > 1 {
		out.Port, _ = strconv.Atoi(m[1])
	} else if m := rePortLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Port, _ = strconv.Atoi(m[1])
	}
	if m := reUserLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Username = m[1]
	}
	if m := reRedisAuth.FindStringSubmatch(raw); len(m) > 1 {
		out.Password = m[1]
	} else if m := rePassLong.FindStringSubmatch(raw); len(m) > 1 {
		out.Password = m[1]
	}
	if m := reRedisDB.FindStringSubmatch(raw); len(m) > 1 {
		out.Database = m[1]
	}
	if strings.Contains(strings.ToLower(raw), "--tls") {
		out.TLS = true
	}
	return out
}

func parseSSHCLI(raw string) ParsedConnection {
	out := ParsedConnection{Type: "ssh", Port: 22}
	if m := rePortLower.FindStringSubmatch(raw); len(m) > 1 {
		out.Port, _ = strconv.Atoi(m[1])
	} else if m := rePortUpper.FindStringSubmatch(raw); len(m) > 1 {
		out.Port, _ = strconv.Atoi(m[1])
	}
	if m := reSSHAt.FindStringSubmatch(raw); len(m) == 3 {
		out.Username = m[1]
		out.Host = m[2]
	}
	return out
}

func parseKeyValueBlock(raw string) ParsedConnection {
	out := ParsedConnection{}
	lines := strings.Split(raw, "\n")
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		// Normalize full-width colon to ASCII colon
		normalized := strings.ReplaceAll(line, "：", ":")
		sep := strings.IndexAny(normalized, ":=")
		if sep <= 0 {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(normalized[:sep]))
		val := strings.TrimSpace(normalized[sep+1:])
		val = strings.Trim(val, `"'`+"`")
		if val == "" {
			continue
		}

		switch {
		case matchesAny(key, "名称", "name", "资产", "asset", "连接名"):
			out.Name = val
		case matchesAny(key, "协议", "protocol", "类型", "type", "引擎", "engine"):
			lv := strings.ToLower(val)
			switch {
			case strings.Contains(lv, "redis"):
				out.Type = "redis"
			case strings.Contains(lv, "es") || strings.Contains(lv, "elastic") || strings.Contains(lv, "opensearch"):
				out.Type = "es"
			case strings.Contains(lv, "ssh"):
				out.Type = "ssh"
			case strings.Contains(lv, "mysql") || strings.Contains(lv, "maria") || strings.Contains(lv, "sql"):
				out.Type = "mysql"
			}
		case matchesAny(key, "主机", "地址", "host", "hostname", "ip", "server", "endpoint", "服务器"):
			// Support host:port inline
			if h, p, ok := splitHostPortSafe(val); ok {
				out.Host = h
				if out.Port == 0 {
					out.Port = p
				}
			} else {
				out.Host = val
			}
		case matchesAny(key, "端口", "port"):
			if n, err := strconv.Atoi(val); err == nil && n > 0 && n <= 65535 {
				out.Port = n
			}
		case matchesAny(key, "用户名", "账号", "用户", "user", "username", "account", "login"):
			out.Username = val
		case matchesAny(key, "密码", "口令", "令牌", "token", "password", "pass", "pwd", "secret", "value"):
			out.Password = val
		case matchesAny(key, "数据库", "库名", "db", "database", "schema"):
			out.Database = val
		}
	}

	// Infer type if unspecified
	if out.Type == "" {
		switch out.Port {
		case 6379, 63790, 6380:
			out.Type = "redis"
		case 9200, 9201:
			out.Type = "es"
		case 22, 2222:
			out.Type = "ssh"
		default:
			out.Type = "mysql"
		}
	}
	if out.Port == 0 {
		switch out.Type {
		case "redis":
			out.Port = 6379
		case "es":
			out.Port = 9200
		case "ssh":
			out.Port = 22
		default:
			out.Port = 3306
		}
	}
	return out
}

func matchesAny(key string, candidates ...string) bool {
	for _, c := range candidates {
		if key == c || strings.Contains(key, c) {
			return true
		}
	}
	return false
}

func splitHostPortSafe(val string) (string, int, bool) {
	if strings.Count(val, ":") != 1 {
		return "", 0, false
	}
	parts := strings.SplitN(val, ":", 2)
	p, err := strconv.Atoi(strings.TrimSpace(parts[1]))
	if err != nil || p <= 0 || p > 65535 {
		return "", 0, false
	}
	return strings.TrimSpace(parts[0]), p, true
}
