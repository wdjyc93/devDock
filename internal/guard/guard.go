package guard

import (
	"regexp"
	"strings"
)

type Action string

const (
	ActionAllow          Action = "allow"
	ActionRequireConfirm Action = "require_confirm"
	ActionBlock          Action = "block"
)

type Decision struct {
	Action   Action `json:"action"`
	Risk     string `json:"risk"` // safe | write | dangerous
	Reason   string `json:"reason,omitempty"`
	ReadOnly bool   `json:"read_only"`
}

var (
	lineCommentRe  = regexp.MustCompile(`(?m)(?:--|#)[^\n]*$`)
	blockCommentRe = regexp.MustCompile(`(?s)/\*.*?\*/`)
	whereClauseRe  = regexp.MustCompile(`(?i)\bWHERE\b`)
	multiSpaceRe   = regexp.MustCompile(`\s+`)
)

func stripSQLComments(s string) string {
	s = blockCommentRe.ReplaceAllString(s, " ")
	s = lineCommentRe.ReplaceAllString(s, " ")
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(s, " "))
}

// CheckSQL inspects a SQL statement against environment level and read-only lock.
func CheckSQL(envLevel string, readOnly bool, sqlText string) Decision {
	cleaned := stripSQLComments(sqlText)
	if cleaned == "" {
		return Decision{Action: ActionAllow, Risk: "safe", ReadOnly: true}
	}
	upper := strings.ToUpper(cleaned)
	firstToken := strings.Fields(upper)[0]

	// Determine whether statement is read-only.
	isRead := false
	switch firstToken {
	case "SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "PRAGMA", "VALUES":
		isRead = true
	case "WITH":
		// CTE could lead into UPDATE/DELETE/INSERT; treat as write if mutation verbs exist.
		if !containsAnyWord(upper, "INSERT", "UPDATE", "DELETE", "MERGE", "DROP", "ALTER", "TRUNCATE") {
			isRead = true
		}
	}

	if isRead {
		return Decision{Action: ActionAllow, Risk: "safe", ReadOnly: true}
	}

	// Detect dangerous statements.
	dangerousReason := ""
	switch firstToken {
	case "DROP":
		dangerousReason = "检测到高危 DDL 操作（DROP），将永久删除数据库对象"
	case "TRUNCATE":
		dangerousReason = "检测到高危操作（TRUNCATE），将清空整张表数据且无法回滚"
	case "DELETE":
		if !whereClauseRe.MatchString(cleaned) {
			dangerousReason = "检测到无 WHERE 条件的 DELETE 语句，将删除整张表所有数据"
		}
	case "UPDATE":
		if !whereClauseRe.MatchString(cleaned) {
			dangerousReason = "检测到无 WHERE 条件的 UPDATE 语句，将修改整张表所有记录"
		}
	}

	if readOnly {
		reason := "当前环境已开启只读保护锁，已拦截写操作；如需执行请先在顶栏解除只读锁"
		if dangerousReason != "" {
			reason = dangerousReason + "（当前环境处于只读保护模式，已拦截）"
		}
		return Decision{
			Action:   ActionBlock,
			Risk:     riskOf(dangerousReason),
			Reason:   reason,
			ReadOnly: false,
		}
	}

	if dangerousReason != "" {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "dangerous",
			Reason:   dangerousReason,
			ReadOnly: false,
		}
	}

	if strings.EqualFold(envLevel, "prod") {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "write",
			Reason:   "当前为生产环境（PROD），执行数据变更语句前需要二次确认",
			ReadOnly: false,
		}
	}

	return Decision{Action: ActionAllow, Risk: "write", ReadOnly: false}
}

var redisReadOnlyCmds = map[string]bool{
	"PING": true, "ECHO": true, "INFO": true, "DBSIZE": true, "TIME": true,
	"EXISTS": true, "TYPE": true, "TTL": true, "PTTL": true, "OBJECT": true,
	"SCAN": true, "HSCAN": true, "SSCAN": true, "ZSCAN": true,
	"GET": true, "MGET": true, "STRLEN": true, "GETRANGE": true,
	"HGET": true, "HMGET": true, "HGETALL": true, "HKEYS": true, "HVALS": true, "HLEN": true, "HEXISTS": true,
	"LRANGE": true, "LLEN": true, "LINDEX": true,
	"SMEMBERS": true, "SCARD": true, "SISMEMBER": true,
	"ZRANGE": true, "ZREVRANGE": true, "ZCARD": true, "ZSCORE": true, "ZRANK": true, "ZCOUNT": true,
	"XLEN": true, "XRANGE": true, "XREVRANGE": true, "XINFO": true,
	"SLOWLOG": true, "CLIENT": true, "MEMORY": true, "CLUSTER": true,
}

var redisDangerousCmds = map[string]string{
	"FLUSHDB":   "高危命令 FLUSHDB 将清空当前 Redis DB 全部 Key",
	"FLUSHALL":  "高危命令 FLUSHALL 将清空整个 Redis 实例所有 DB 的数据",
	"KEYS":      "KEYS * 在大实例上会阻塞 Redis 主线程，请使用左侧基于 SCAN 的搜索框",
	"SHUTDOWN":  "高危命令 SHUTDOWN 将关闭远程 Redis 服务",
	"SLAVEOF":   "高危命令 SLAVEOF 将变更主从复制拓扑",
	"REPLICAOF": "高危命令 REPLICAOF 将变更主从复制拓扑",
	"DEBUG":     "高危调试命令 DEBUG 可能阻塞或导致实例异常",
}

// CheckRedis inspects a Redis command name against environment level and read-only lock.
func CheckRedis(envLevel string, readOnly bool, commandName string) Decision {
	cmd := strings.ToUpper(strings.TrimSpace(commandName))
	if cmd == "" {
		return Decision{Action: ActionAllow, Risk: "safe", ReadOnly: true}
	}
	if danger, ok := redisDangerousCmds[cmd]; ok {
		if readOnly {
			return Decision{
				Action:   ActionBlock,
				Risk:     "dangerous",
				Reason:   danger + "（当前环境处于只读保护模式，已拦截）",
				ReadOnly: false,
			}
		}
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "dangerous",
			Reason:   danger,
			ReadOnly: false,
		}
	}

	if redisReadOnlyCmds[cmd] {
		return Decision{Action: ActionAllow, Risk: "safe", ReadOnly: true}
	}

	if readOnly {
		return Decision{
			Action:   ActionBlock,
			Risk:     "write",
			Reason:   "当前环境已开启只读保护锁，已拦截 Redis 写命令 " + cmd,
			ReadOnly: false,
		}
	}

	if strings.EqualFold(envLevel, "prod") {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "write",
			Reason:   "当前为生产环境（PROD），执行 Redis 写命令 " + cmd + " 前需要二次确认",
			ReadOnly: false,
		}
	}

	return Decision{Action: ActionAllow, Risk: "write", ReadOnly: false}
}

var esReadOnlyPostSuffixes = []string{
	"/_search",
	"/_msearch",
	"/_count",
	"/_validate/query",
	"/_explain",
	"/_analyze",
	"/_field_caps",
	"/_resolve/index",
	"/_render/template",
	"/_search/template",
	"/_search/scroll",
	"/_termvectors",
	"/_mtermvectors",
	"/_eql/search",
	"/_sql",
	"/_plugins/_sql",
	"/_plugins/_ppl",
	"/_opendistro/_sql",
}

func isESReadOnlyPostPath(lowerPath string) bool {
	for _, suffix := range esReadOnlyPostSuffixes {
		if lowerPath == suffix || strings.HasSuffix(lowerPath, suffix) {
			return true
		}
	}
	return false
}

// CheckES inspects an Elasticsearch/OpenSearch HTTP method + path against environment level and read-only lock.
func CheckES(envLevel string, readOnly bool, method, rawPath string) Decision {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == "" {
		m = "GET"
	}
	cleanPath := strings.SplitN(strings.TrimSpace(rawPath), "?", 2)[0]
	if !strings.HasPrefix(cleanPath, "/") {
		cleanPath = "/" + cleanPath
	}
	lowerPath := strings.ToLower(strings.TrimRight(cleanPath, "/"))
	if lowerPath == "" {
		lowerPath = "/"
	}

	if m == "GET" || m == "HEAD" || (m == "POST" && isESReadOnlyPostPath(lowerPath)) {
		return Decision{Action: ActionAllow, Risk: "safe", ReadOnly: true}
	}

	dangerousReason := ""
	switch {
	case m == "DELETE" && (lowerPath == "/" || lowerPath == "/*" || lowerPath == "/_all"):
		dangerousReason = "检测到高危操作（DELETE /*），将尝试删除全部索引与数据"
	case m == "DELETE":
		trimmed := strings.Trim(lowerPath, "/")
		segs := strings.Split(trimmed, "/")
		if len(segs) == 1 && !strings.HasPrefix(segs[0], "_") {
			dangerousReason = "检测到删除整个索引操作（DELETE /" + segs[0] + "），将永久删除该索引的全部数据与 Mapping"
		} else if strings.HasPrefix(lowerPath, "/_data_stream/") || strings.HasPrefix(lowerPath, "/_index_template/") {
			dangerousReason = "检测到高危删除操作（DELETE " + lowerPath + "）"
		}
	case m == "POST" && (strings.HasSuffix(lowerPath, "/_delete_by_query") || strings.HasSuffix(lowerPath, "/_update_by_query") || lowerPath == "/_reindex"):
		dangerousReason = "检测到批量变更操作（" + m + " " + lowerPath + "），将大面积修改或删除索引文档"
	case (m == "PUT" || m == "POST") && lowerPath == "/_cluster/settings":
		dangerousReason = "检测到集群全局配置变更（" + m + " /_cluster/settings）"
	}

	if readOnly {
		reason := "当前环境已开启只读保护锁，已拦截写操作 " + m + " " + cleanPath
		if dangerousReason != "" {
			reason = dangerousReason + "（当前环境处于只读保护模式，已拦截）"
		}
		return Decision{
			Action:   ActionBlock,
			Risk:     riskOf(dangerousReason),
			Reason:   reason,
			ReadOnly: false,
		}
	}

	if dangerousReason != "" {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "dangerous",
			Reason:   dangerousReason,
			ReadOnly: false,
		}
	}

	if strings.EqualFold(envLevel, "prod") {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "write",
			Reason:   "当前为生产环境（PROD），执行写操作 " + m + " " + cleanPath + " 前需要二次确认",
			ReadOnly: false,
		}
	}

	return Decision{Action: ActionAllow, Risk: "write", ReadOnly: false}
}

func containsAnyWord(upper string, words ...string) bool {
	tokens := strings.Fields(upper)
	for _, t := range tokens {
		for _, w := range words {
			if t == w {
				return true
			}
		}
	}
	return false
}

func riskOf(dangerousReason string) string {
	if dangerousReason != "" {
		return "dangerous"
	}
	return "write"
}

// RefineReadOnlyDecision rewrites a read-only block reason so users can distinguish
// between the top-bar environment read-only lock and a per-connection read-only flag.
func RefineReadOnlyDecision(d Decision, envReadOnly, connReadOnly bool, connName string) Decision {
	if d.Action != ActionBlock || !connReadOnly {
		return d
	}
	label := "当前连接"
	if name := strings.TrimSpace(connName); name != "" {
		label = "当前连接「" + name + "」"
	}
	if !envReadOnly {
		r := d.Reason
		r = strings.ReplaceAll(r, "当前环境已开启只读保护锁", label+"已开启连接级只读保护")
		r = strings.ReplaceAll(r, "当前环境处于只读保护模式", label+"处于连接级只读保护模式")
		r = strings.ReplaceAll(r, "如需执行请先在顶栏解除只读锁", "如需执行请前往「连接中心」编辑该连接取消「只读保护」")
		if !strings.Contains(r, "连接中心") {
			r += "；如需执行请前往「连接中心」编辑该连接取消「只读保护」"
		}
		d.Reason = r
		return d
	}
	if !strings.Contains(d.Reason, "连接级只读保护") {
		d.Reason += "（同时" + label + "也开启了连接级只读保护）"
	}
	return d
}

// CheckHTTP evaluates HTTP method safety against environment read-only lock and level.
func CheckHTTP(envLevel string, readOnly bool, method string) Decision {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == "" {
		m = "GET"
	}
	switch m {
	case "GET", "HEAD", "OPTIONS":
		return Decision{Action: ActionAllow, Risk: "safe", ReadOnly: true}
	}

	isDelete := m == "DELETE"
	risk := "write"
	if isDelete {
		risk = "dangerous"
	}

	if readOnly {
		if m == "POST" {
			// POST is often used for read-only search/query APIs; require confirmation rather than hard-blocking.
			return Decision{
				Action:   ActionRequireConfirm,
				Risk:     "write",
				Reason:   "当前环境已开启只读保护锁，发送 POST 请求前请确认该接口不会修改线上数据",
				ReadOnly: false,
			}
		}
		return Decision{
			Action:   ActionBlock,
			Risk:     risk,
			Reason:   "当前环境已开启只读保护锁，已拦截 " + m + " 请求；如需执行请先在顶栏解除只读锁",
			ReadOnly: false,
		}
	}

	if strings.EqualFold(envLevel, "prod") {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     risk,
			Reason:   "当前为生产环境（PROD），发送 " + m + " 请求前需要二次确认",
			ReadOnly: false,
		}
	}

	if isDelete {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "dangerous",
			Reason:   "检测到 DELETE 请求，可能删除远端资源，请确认后发送",
			ReadOnly: false,
		}
	}

	return Decision{Action: ActionAllow, Risk: "write", ReadOnly: false}
}

// CheckMQ evaluates Kafka / RabbitMQ operations against environment read-only lock and level.
func CheckMQ(envLevel string, readOnly bool, actionLabel string, dangerous bool) Decision {
	risk := "write"
	if dangerous {
		risk = "dangerous"
	}
	if readOnly {
		reason := "当前环境已开启只读保护锁，已拦截 MQ 写操作（" + actionLabel + "）"
		if dangerous {
			reason = "检测到高危 MQ 操作（" + actionLabel + "）（当前环境处于只读保护模式，已拦截）"
		}
		return Decision{
			Action:   ActionBlock,
			Risk:     risk,
			Reason:   reason,
			ReadOnly: false,
		}
	}
	if dangerous {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "dangerous",
			Reason:   "检测到高危 MQ 操作（" + actionLabel + "），将永久删除 Topic 或清空队列消息，请确认",
			ReadOnly: false,
		}
	}
	if strings.EqualFold(envLevel, "prod") {
		return Decision{
			Action:   ActionRequireConfirm,
			Risk:     "write",
			Reason:   "当前为生产环境（PROD），执行 MQ 写操作（" + actionLabel + "）前需要二次确认",
			ReadOnly: false,
		}
	}
	return Decision{Action: ActionAllow, Risk: "write", ReadOnly: false}
}
