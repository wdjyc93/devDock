package sqldriver

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"devdock/internal/storage"
	"devdock/internal/tunnel"

	"github.com/go-sql-driver/mysql"
)

const (
	DefaultExportMaxRows = 500000
	MaxExportMaxRows     = 1000000
)

type TableInfo struct {
	Name    string `json:"name"`
	Type    string `json:"type"` // TABLE | VIEW
	Engine  string `json:"engine,omitempty"`
	Rows    int64  `json:"rows,omitempty"`
	Comment string `json:"comment,omitempty"`
}

type ColumnInfo struct {
	Name       string `json:"name"`
	DataType   string `json:"data_type"`
	Nullable   bool   `json:"nullable"`
	PrimaryKey bool   `json:"primary_key"`
	DefaultVal string `json:"default_val,omitempty"`
	Comment    string `json:"comment,omitempty"`
}

type TableSchema struct {
	Table   string       `json:"table"`
	Type    string       `json:"type,omitempty"` // TABLE | VIEW
	Columns []ColumnInfo `json:"columns"`
	DDL     string       `json:"ddl"`
}

type RoutineInfo struct {
	Name       string `json:"name"`
	Type       string `json:"type"` // FUNCTION | PROCEDURE
	DataType   string `json:"data_type,omitempty"`
	Definition string `json:"definition,omitempty"`
}

type ExecResult struct {
	IsQuery        bool             `json:"is_query"`
	Columns        []string         `json:"columns"`
	ColumnTypes    []string         `json:"column_types"`
	Rows           []map[string]any `json:"rows"`
	AffectedRows   int64            `json:"affected_rows"`
	StatementCount int              `json:"statement_count,omitempty"`
	DurationMs     int64            `json:"duration_ms"`
	Truncated      bool             `json:"truncated"`
}

type ExportCSVResult struct {
	Columns    []string `json:"columns"`
	RowCount   int64    `json:"row_count"`
	Truncated  bool     `json:"truncated"`
	MaxRows    int      `json:"max_rows"`
	DurationMs int64    `json:"duration_ms"`
}

type ExportCSVProgress struct {
	Phase      string `json:"phase"` // connecting | querying | streaming | finalizing
	RowCount   int64  `json:"row_count"`
	Bytes      int64  `json:"bytes"`
	MaxRows    int    `json:"max_rows"`
	DurationMs int64  `json:"duration_ms"`
}

type TestResult struct {
	OK         bool   `json:"ok"`
	LatencyMs  int64  `json:"latency_ms"`
	Version    string `json:"version"`
	Message    string `json:"message,omitempty"`
}

type Manager struct {
	tunnels *tunnel.Pool
	mu      sync.Mutex
	dbs     map[string]*sql.DB
}

func NewManager(tunnels *tunnel.Pool) *Manager {
	return &Manager{
		tunnels: tunnels,
		dbs:     make(map[string]*sql.DB),
	}
}

func (m *Manager) Evict(connID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, db := range m.dbs {
		if k == connID || strings.HasPrefix(k, connID+"::") {
			_ = db.Close()
			delete(m.dbs, k)
		}
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, db := range m.dbs {
		_ = db.Close()
		delete(m.dbs, k)
	}
}

func (m *Manager) openDB(conn storage.Connection, sec storage.ConnectionSecret, overrideDB string) (*sql.DB, error) {
	return m.openDBWithReadTimeout(conn, sec, overrideDB, 30*time.Second)
}

func (m *Manager) openDBWithReadTimeout(conn storage.Connection, sec storage.ConnectionSecret, overrideDB string, readTimeout time.Duration) (*sql.DB, error) {
	dbName := conn.Config.Database
	if overrideDB != "" {
		dbName = overrideDB
	}
	if readTimeout <= 0 {
		readTimeout = 30 * time.Second
	}
	switch conn.Type {
	case "mysql":
		port := conn.Config.Port
		if port <= 0 {
			port = 3306
		}
		host := conn.Config.Host
		if host == "" {
			host = "127.0.0.1"
		}
		cfg := mysql.NewConfig()
		cfg.User = conn.Config.Username
		cfg.Passwd = sec.Password
		cfg.Addr = net.JoinHostPort(host, fmt.Sprintf("%d", port))
		cfg.DBName = dbName
		cfg.ParseTime = true
		cfg.Timeout = 10 * time.Second
		cfg.ReadTimeout = readTimeout
		cfg.WriteTimeout = 30 * time.Second
		cfg.MultiStatements = false

		if conn.TunnelID != "" {
			netName := "devdock-tun-" + conn.TunnelID
			tunnelID := conn.TunnelID
			mysql.RegisterDialContext(netName, func(ctx context.Context, addr string) (net.Conn, error) {
				return m.tunnels.DialContext(ctx, tunnelID, "tcp", addr)
			})
			cfg.Net = netName
		} else {
			cfg.Net = "tcp"
		}
		db, err := sql.Open("mysql", cfg.FormatDSN())
		if err != nil {
			return nil, err
		}
		db.SetMaxOpenConns(4)
		db.SetConnMaxIdleTime(3 * time.Minute)
		return db, nil

	default:
		return nil, fmt.Errorf("unsupported sql driver type: %s (only mysql is supported)", conn.Type)
	}
}

func (m *Manager) getDB(conn storage.Connection, sec storage.ConnectionSecret, database string) (*sql.DB, error) {
	key := conn.ID + "::" + database
	m.mu.Lock()
	defer m.mu.Unlock()
	if db, ok := m.dbs[key]; ok {
		return db, nil
	}
	db, err := m.openDB(conn, sec, database)
	if err != nil {
		return nil, err
	}
	m.dbs[key] = db
	return db, nil
}

func (m *Manager) Test(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) TestResult {
	start := time.Now()
	db, err := m.openDB(conn, sec, "")
	if err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}
	defer db.Close()

	if err := db.PingContext(ctx); err != nil {
		return TestResult{OK: false, Message: err.Error()}
	}

	var ver string
	if conn.Type == "mysql" {
		_ = db.QueryRowContext(ctx, `SELECT VERSION()`).Scan(&ver)
	}
	return TestResult{
		OK:        true,
		LatencyMs: time.Since(start).Milliseconds(),
		Version:   ver,
	}
}

func (m *Manager) ListDatabases(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) ([]string, error) {
	db, err := m.getDB(conn, sec, "")
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx, `SHOW DATABASES`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err == nil {
			out = append(out, name)
		}
	}
	if out == nil {
		out = []string{}
	}
	return out, rows.Err()
}

func (m *Manager) ListTables(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, database string) ([]TableInfo, error) {
	db, err := m.getDB(conn, sec, database)
	if err != nil {
		return nil, err
	}

	if database == "" {
		database = conn.Config.Database
	}
	rows, err := db.QueryContext(ctx, `SELECT table_name, table_type, COALESCE(engine, ''), COALESCE(table_rows, 0), COALESCE(table_comment, '') FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name`, database)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TableInfo
	for rows.Next() {
		var t TableInfo
		var rawType string
		if err := rows.Scan(&t.Name, &rawType, &t.Engine, &t.Rows, &t.Comment); err == nil {
			t.Comment = strings.TrimSpace(t.Comment)
			if strings.Contains(strings.ToUpper(rawType), "VIEW") {
				t.Type = "VIEW"
			} else {
				t.Type = "TABLE"
			}
			out = append(out, t)
		}
	}
	if out == nil {
		out = []TableInfo{}
	}
	return out, rows.Err()
}

// ListColumns fetches all column metadata grouped by table name for a database in one query
// to power fast SQL editor autocomplete.
func (m *Manager) ListColumns(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, database string) (map[string][]ColumnInfo, error) {
	db, err := m.getDB(conn, sec, database)
	if err != nil {
		return nil, err
	}
	if database == "" {
		database = conn.Config.Database
	}
	out := map[string][]ColumnInfo{}
	if database == "" {
		return out, nil
	}

	rows, err := db.QueryContext(ctx,
		`SELECT table_name, column_name, column_type, is_nullable, column_key, COALESCE(column_default, ''), COALESCE(column_comment, '')
		 FROM information_schema.columns
		 WHERE table_schema = ?
		 ORDER BY table_name, ordinal_position`,
		database,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var tableName string
		var c ColumnInfo
		var isNull, key string
		if err := rows.Scan(&tableName, &c.Name, &c.DataType, &isNull, &key, &c.DefaultVal, &c.Comment); err == nil {
			c.Nullable = strings.EqualFold(isNull, "YES")
			c.PrimaryKey = strings.EqualFold(key, "PRI")
			out[tableName] = append(out[tableName], c)
		}
	}
	return out, rows.Err()
}

func (m *Manager) GetTableSchema(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, database, table string) (TableSchema, error) {
	db, err := m.getDB(conn, sec, database)
	if err != nil {
		return TableSchema{}, err
	}

	if database == "" {
		database = conn.Config.Database
	}
	schema := TableSchema{Table: table, Type: "TABLE", Columns: []ColumnInfo{}}
	if database != "" {
		var rawType string
		if err := db.QueryRowContext(ctx, `SELECT table_type FROM information_schema.tables WHERE table_schema = ? AND table_name = ? LIMIT 1`, database, table).Scan(&rawType); err == nil {
			if strings.Contains(strings.ToUpper(rawType), "VIEW") {
				schema.Type = "VIEW"
			}
		}
	}
	rows, err := db.QueryContext(ctx, `SELECT column_name, column_type, is_nullable, column_key, COALESCE(column_default, ''), COALESCE(column_comment, '') FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`, database, table)
	if err != nil {
		return TableSchema{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var c ColumnInfo
		var isNull, key string
		if err := rows.Scan(&c.Name, &c.DataType, &isNull, &key, &c.DefaultVal, &c.Comment); err == nil {
			c.Nullable = strings.EqualFold(isNull, "YES")
			c.PrimaryKey = strings.EqualFold(key, "PRI")
			schema.Columns = append(schema.Columns, c)
		}
	}
	escapedTable := strings.ReplaceAll(table, "`", "``")
	var qualifiedName string
	if database != "" {
		escapedDB := strings.ReplaceAll(database, "`", "``")
		qualifiedName = fmt.Sprintf("`%s`.`%s`", escapedDB, escapedTable)
	} else {
		qualifiedName = fmt.Sprintf("`%s`", escapedTable)
	}

	// SHOW CREATE TABLE returns 2 columns for base tables and 4 columns for views;
	// scan dynamically so view definitions are never dropped.
	createSQL, secondColName := scanCreateSQL(ctx, db, fmt.Sprintf("SHOW CREATE TABLE %s", qualifiedName))
	if strings.Contains(strings.ToUpper(secondColName), "VIEW") {
		schema.Type = "VIEW"
	}
	if createSQL == "" && schema.Type == "VIEW" {
		createSQL, _ = scanCreateSQL(ctx, db, fmt.Sprintf("SHOW CREATE VIEW %s", qualifiedName))
	}
	if createSQL == "" && schema.Type == "VIEW" && database != "" {
		var viewDef string
		if err := db.QueryRowContext(ctx, `SELECT COALESCE(VIEW_DEFINITION, '') FROM information_schema.views WHERE table_schema = ? AND table_name = ? LIMIT 1`, database, table).Scan(&viewDef); err == nil {
			viewDef = strings.TrimSpace(viewDef)
			if viewDef != "" {
				createSQL = fmt.Sprintf("CREATE OR REPLACE VIEW `%s` AS\n%s", escapedTable, viewDef)
			}
		}
	}
	schema.DDL = createSQL
	return schema, nil
}

func scanCreateSQL(ctx context.Context, db *sql.DB, query string) (string, string) {
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return "", ""
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil || len(cols) < 2 {
		return "", ""
	}
	if !rows.Next() {
		return "", cols[1]
	}
	raw := make([]sql.RawBytes, len(cols))
	dest := make([]any, len(cols))
	for i := range raw {
		dest[i] = &raw[i]
	}
	if err := rows.Scan(dest...); err != nil {
		return "", cols[1]
	}
	return string(raw[1]), cols[1]
}

// ListRoutines lists MySQL stored functions and procedures for a database.
func (m *Manager) ListRoutines(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, database string) ([]RoutineInfo, error) {
	db, err := m.getDB(conn, sec, database)
	if err != nil {
		return nil, err
	}
	if database == "" {
		database = conn.Config.Database
	}
	if database == "" {
		return []RoutineInfo{}, nil
	}
	rows, err := db.QueryContext(ctx,
		`SELECT routine_name, routine_type, COALESCE(data_type, ''), COALESCE(routine_definition, '')
		 FROM information_schema.routines
		 WHERE routine_schema = ?
		 ORDER BY routine_type, routine_name`,
		database,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []RoutineInfo{}
	for rows.Next() {
		var r RoutineInfo
		if err := rows.Scan(&r.Name, &r.Type, &r.DataType, &r.Definition); err == nil {
			r.Type = strings.ToUpper(r.Type)
			out = append(out, r)
		}
	}
	return out, rows.Err()
}

type sqlExecutor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func (m *Manager) Execute(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, database, query string, maxRows int) (ExecResult, error) {
	db, err := m.getDB(conn, sec, database)
	if err != nil {
		return ExecResult{}, err
	}
	return m.runSQLStatements(ctx, db, query, maxRows)
}

// ExecuteWithHardTimeout runs SQL on a dedicated ephemeral connection with a strict per-execution
// deadline. If execution exceeds timeout (or ctx is canceled), it immediately closes the TCP socket
// and attempts best-effort MySQL KILL CONNECTION so slow queries do not keep occupying DB resources.
func (m *Manager) ExecuteWithHardTimeout(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret, database, query string, maxRows int, timeout time.Duration) (ExecResult, error) {
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	// Allow driver ReadTimeout slightly above timeout so context deadline triggers cleanly at exactly timeout.
	db, err := m.openDBWithReadTimeout(conn, sec, database, timeout+5*time.Second)
	if err != nil {
		return ExecResult{}, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(0)
	defer db.Close()

	execCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	sqlConn, err := db.Conn(execCtx)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(execCtx.Err(), context.DeadlineExceeded) {
			_ = db.Close()
			return ExecResult{}, fmt.Errorf("SQL 连接/执行超过 %d 秒，已直接断开数据库连接", int(timeout.Seconds()))
		}
		return ExecResult{}, err
	}

	var mysqlConnID int64
	if conn.Type == "mysql" {
		_ = sqlConn.QueryRowContext(execCtx, "SELECT CONNECTION_ID()").Scan(&mysqlConnID)
	}

	res, err := m.runSQLStatements(execCtx, sqlConn, query, maxRows)
	// Always drop this ephemeral connection immediately after execution.
	_ = sqlConn.Close()
	_ = db.Close()

	if err != nil && (errors.Is(err, context.DeadlineExceeded) || errors.Is(execCtx.Err(), context.DeadlineExceeded)) {
		m.killMySQLConnection(conn, sec, mysqlConnID)
		return ExecResult{}, fmt.Errorf("SQL 执行超过 %d 秒，已强制断开数据库连接", int(timeout.Seconds()))
	}
	if err != nil && (errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled)) {
		m.killMySQLConnection(conn, sec, mysqlConnID)
	}
	return res, err
}

func (m *Manager) killMySQLConnection(conn storage.Connection, sec storage.ConnectionSecret, mysqlConnID int64) {
	if conn.Type != "mysql" || mysqlConnID <= 0 {
		return
	}
	killCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	ctrlDB, err := m.openDBWithReadTimeout(conn, sec, "", 3*time.Second)
	if err != nil {
		return
	}
	defer ctrlDB.Close()
	_, _ = ctrlDB.ExecContext(killCtx, fmt.Sprintf("KILL %d", mysqlConnID))
}

// ExportQueryToCSV streams a single read-only SQL query directly into dst as a UTF-8 BOM CSV
// using a dedicated ephemeral database connection, bypassing the 10,000-row UI preview limit
// while bounding memory usage via row-by-row streaming.
func (m *Manager) ExportQueryToCSV(
	ctx context.Context,
	conn storage.Connection,
	sec storage.ConnectionSecret,
	database, query string,
	maxRows int,
	timeout time.Duration,
	dst io.Writer,
) (ExportCSVResult, error) {
	return m.ExportQueryToCSVWithProgress(ctx, conn, sec, database, query, maxRows, timeout, dst, nil)
}

// ExportQueryToCSVWithProgress streams a single read-only SQL query to dst as UTF-8 BOM CSV
// and invokes onProgress (when non-nil) across connecting, querying, streaming, and finalizing phases.
func (m *Manager) ExportQueryToCSVWithProgress(
	ctx context.Context,
	conn storage.Connection,
	sec storage.ConnectionSecret,
	database, query string,
	maxRows int,
	timeout time.Duration,
	dst io.Writer,
	onProgress func(ExportCSVProgress),
) (ExportCSVResult, error) {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return ExportCSVResult{}, errors.New("SQL 语句为空")
	}
	stmts := SplitSQLStatements(trimmed)
	if len(stmts) == 0 {
		return ExportCSVResult{}, errors.New("SQL 语句为空")
	}
	if len(stmts) > 1 {
		return ExportCSVResult{}, errors.New("全量导出仅支持单条只读查询语句，请选中单条 SELECT 语句后导出")
	}
	if !isQuerySQL(stmts[0]) {
		return ExportCSVResult{}, errors.New("全量导出仅支持只读查询语句（SELECT / WITH / SHOW / EXPLAIN）")
	}

	if maxRows <= 0 {
		maxRows = DefaultExportMaxRows
	} else if maxRows > MaxExportMaxRows {
		maxRows = MaxExportMaxRows
	}
	if timeout <= 0 {
		timeout = 5 * time.Minute
	} else if timeout > 15*time.Minute {
		timeout = 15 * time.Minute
	}

	start := time.Now()
	emit := func(p ExportCSVProgress) {
		if onProgress == nil {
			return
		}
		p.MaxRows = maxRows
		p.DurationMs = time.Since(start).Milliseconds()
		onProgress(p)
	}
	emit(ExportCSVProgress{Phase: "connecting"})

	db, err := m.openDBWithReadTimeout(conn, sec, database, timeout+10*time.Second)
	if err != nil {
		return ExportCSVResult{}, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(0)
	defer db.Close()

	execCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	sqlConn, err := db.Conn(execCtx)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(execCtx.Err(), context.DeadlineExceeded) {
			_ = db.Close()
			return ExportCSVResult{}, fmt.Errorf("导出连接超过 %d 秒，已断开数据库连接", int(timeout.Seconds()))
		}
		return ExportCSVResult{}, err
	}

	var mysqlConnID int64
	if conn.Type == "mysql" {
		_ = sqlConn.QueryRowContext(execCtx, "SELECT CONNECTION_ID()").Scan(&mysqlConnID)
	}

	res, err := streamQueryToCSVWithProgress(execCtx, sqlConn, stmts[0], maxRows, dst, start, onProgress)
	_ = sqlConn.Close()
	_ = db.Close()

	if err != nil && (errors.Is(err, context.DeadlineExceeded) || errors.Is(execCtx.Err(), context.DeadlineExceeded)) {
		m.killMySQLConnection(conn, sec, mysqlConnID)
		return ExportCSVResult{}, fmt.Errorf("全量导出超过 %d 秒，已断开数据库连接", int(timeout.Seconds()))
	}
	if err != nil && (errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled)) {
		m.killMySQLConnection(conn, sec, mysqlConnID)
		return ExportCSVResult{}, context.Canceled
	}
	if res.Truncated && mysqlConnID > 0 {
		// Best-effort cleanup if the query had a huge explicit LIMIT beyond maxRows.
		m.killMySQLConnection(conn, sec, mysqlConnID)
	}
	return res, err
}

type exportCountingWriter struct {
	w io.Writer
	n int64
}

func (c *exportCountingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

func streamQueryToCSV(ctx context.Context, exec sqlExecutor, stmt string, maxRows int, dst io.Writer) (ExportCSVResult, error) {
	return streamQueryToCSVWithProgress(ctx, exec, stmt, maxRows, dst, time.Now(), nil)
}

func streamQueryToCSVWithProgress(
	ctx context.Context,
	exec sqlExecutor,
	stmt string,
	maxRows int,
	dst io.Writer,
	start time.Time,
	onProgress func(ExportCSVProgress),
) (ExportCSVResult, error) {
	if maxRows <= 0 {
		maxRows = DefaultExportMaxRows
	} else if maxRows > MaxExportMaxRows {
		maxRows = MaxExportMaxRows
	}
	if start.IsZero() {
		start = time.Now()
	}

	emit := func(phase string, rowCount, bytes int64) {
		if onProgress == nil {
			return
		}
		onProgress(ExportCSVProgress{
			Phase:      phase,
			RowCount:   rowCount,
			Bytes:      bytes,
			MaxRows:    maxRows,
			DurationMs: time.Since(start).Milliseconds(),
		})
	}

	queryCtx, cancelQuery := context.WithCancel(ctx)
	defer cancelQuery()

	emit("querying", 0, 0)

	execSQL := applyQueryLimit(stmt, maxRows)
	rows, err := exec.QueryContext(queryCtx, execSQL)
	if err != nil {
		return ExportCSVResult{}, err
	}
	defer rows.Close()

	cols, err := rows.Columns()
	if err != nil {
		return ExportCSVResult{}, err
	}

	bw := bufio.NewWriterSize(dst, 64*1024)
	counter := &exportCountingWriter{w: bw}
	// UTF-8 BOM so Microsoft Excel on macOS / Windows displays Chinese cleanly.
	if _, err := counter.Write([]byte{0xEF, 0xBB, 0xBF}); err != nil {
		return ExportCSVResult{}, err
	}

	cw := csv.NewWriter(counter)
	if err := cw.Write(cols); err != nil {
		return ExportCSVResult{}, err
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return ExportCSVResult{}, err
	}

	emit("streaming", 0, counter.n)
	lastProgressAt := time.Now()

	rawVals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range rawVals {
		ptrs[i] = &rawVals[i]
	}
	record := make([]string, len(cols))

	var rowCount int64
	truncated := false
	for rows.Next() {
		if rowCount >= int64(maxRows) {
			truncated = true
			// Cancel query context before deferred rows.Close() so the driver aborts immediately
			// instead of draining remaining unread rows over the network.
			cancelQuery()
			break
		}
		if rowCount&2047 == 0 {
			if err := ctx.Err(); err != nil {
				return ExportCSVResult{}, err
			}
		}
		for i := range rawVals {
			rawVals[i] = nil
		}
		if err := rows.Scan(ptrs...); err != nil {
			return ExportCSVResult{}, err
		}
		for i := range cols {
			v := normalizeSQLValue(rawVals[i])
			if v == nil {
				record[i] = ""
			} else {
				record[i] = fmt.Sprint(v)
			}
		}
		if err := cw.Write(record); err != nil {
			return ExportCSVResult{}, err
		}
		rowCount++
		if onProgress != nil && (rowCount == 1 || time.Since(lastProgressAt) >= 150*time.Millisecond) {
			cw.Flush()
			if err := cw.Error(); err != nil {
				return ExportCSVResult{}, err
			}
			emit("streaming", rowCount, counter.n)
			lastProgressAt = time.Now()
		}
	}
	if !truncated {
		if err := rows.Err(); err != nil {
			return ExportCSVResult{}, err
		}
		if err := ctx.Err(); err != nil {
			return ExportCSVResult{}, err
		}
	}

	cw.Flush()
	if err := cw.Error(); err != nil {
		return ExportCSVResult{}, err
	}
	emit("finalizing", rowCount, counter.n)
	if err := bw.Flush(); err != nil {
		return ExportCSVResult{}, err
	}

	return ExportCSVResult{
		Columns:    cols,
		RowCount:   rowCount,
		Truncated:  truncated,
		MaxRows:    maxRows,
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (m *Manager) runSQLStatements(ctx context.Context, exec sqlExecutor, query string, maxRows int) (ExecResult, error) {
	if maxRows <= 0 {
		maxRows = 100
	} else if maxRows > 10000 {
		maxRows = 10000
	}

	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return ExecResult{}, errors.New("empty sql query")
	}

	stmts := SplitSQLStatements(trimmed)
	if len(stmts) == 0 {
		return ExecResult{}, errors.New("empty sql query")
	}

	start := time.Now()

	// Multiple statements: execute sequentially so MultiStatements stays safely disabled.
	if len(stmts) > 1 {
		var totalAffected int64
		var lastResult *ExecResult
		succeeded := 0
		for i, stmt := range stmts {
			res, err := m.executeSingle(ctx, exec, stmt, maxRows, start)
			if err != nil {
				if succeeded > 0 {
					return ExecResult{}, fmt.Errorf("第 %d/%d 条语句执行失败（前 %d 条已成功，累计影响 %d 行）：%w",
						i+1, len(stmts), succeeded, totalAffected, err)
				}
				return ExecResult{}, fmt.Errorf("第 %d/%d 条语句执行失败：%w", i+1, len(stmts), err)
			}
			succeeded++
			if res.IsQuery {
				r := res
				lastResult = &r
			} else {
				totalAffected += res.AffectedRows
			}
		}
		totalDur := time.Since(start).Milliseconds()
		if lastResult != nil {
			lastResult.DurationMs = totalDur
			lastResult.StatementCount = len(stmts)
			lastResult.AffectedRows = totalAffected
			return *lastResult, nil
		}
		return ExecResult{
			IsQuery:        false,
			Columns:        []string{},
			ColumnTypes:    []string{},
			Rows:           []map[string]any{},
			AffectedRows:   totalAffected,
			StatementCount: len(stmts),
			DurationMs:     totalDur,
		}, nil
	}

	res, err := m.executeSingle(ctx, exec, stmts[0], maxRows, start)
	if err != nil {
		return ExecResult{}, err
	}
	res.StatementCount = 1
	return res, nil
}

func (m *Manager) executeSingle(ctx context.Context, db sqlExecutor, stmt string, maxRows int, start time.Time) (ExecResult, error) {
	isQuery := isQuerySQL(stmt)

	if !isQuery {
		res, err := db.ExecContext(ctx, stmt)
		if err != nil {
			return ExecResult{}, err
		}
		aff, _ := res.RowsAffected()
		return ExecResult{
			IsQuery:      false,
			Columns:      []string{},
			ColumnTypes:  []string{},
			Rows:         []map[string]any{},
			AffectedRows: aff,
			DurationMs:   time.Since(start).Milliseconds(),
		}, nil
	}

	execSQL := applyQueryLimit(stmt, maxRows)
	rows, err := db.QueryContext(ctx, execSQL)
	if err != nil {
		return ExecResult{}, err
	}
	defer rows.Close()

	cols, err := rows.Columns()
	if err != nil {
		return ExecResult{}, err
	}
	colTypesObj, _ := rows.ColumnTypes()
	colTypes := make([]string, len(cols))
	for i, ct := range colTypesObj {
		colTypes[i] = ct.DatabaseTypeName()
	}

	outRows := make([]map[string]any, 0, 64)
	truncated := false
	for rows.Next() {
		if len(outRows) >= maxRows {
			truncated = true
			break
		}
		rawVals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range rawVals {
			ptrs[i] = &rawVals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return ExecResult{}, err
		}
		rowMap := make(map[string]any, len(cols))
		for i, col := range cols {
			rowMap[col] = normalizeSQLValue(rawVals[i])
		}
		outRows = append(outRows, rowMap)
	}
	if err := rows.Err(); err != nil {
		return ExecResult{}, err
	}

	return ExecResult{
		IsQuery:     true,
		Columns:     cols,
		ColumnTypes: colTypes,
		Rows:        outRows,
		DurationMs:  time.Since(start).Milliseconds(),
		Truncated:   truncated,
	}, nil
}

// SplitSQLStatements splits a SQL script into individual non-empty statements on top-level
// semicolons while respecting single/double/backtick quotes and SQL comments (-- / # / /* */).
func SplitSQLStatements(sqlText string) []string {
	var out []string
	var cur strings.Builder
	inSingle, inDouble, inBacktick := false, false, false
	inLineComment, inBlockComment := false, false
	n := len(sqlText)
	i := 0

	flush := func() {
		stmt := strings.TrimSpace(cur.String())
		cur.Reset()
		if stmt != "" && stripLeadingSQLComments(stmt) != "" {
			out = append(out, stmt)
		}
	}

	for i < n {
		ch := sqlText[i]
		if inLineComment {
			cur.WriteByte(ch)
			if ch == '\n' {
				inLineComment = false
			}
			i++
			continue
		}
		if inBlockComment {
			cur.WriteByte(ch)
			if ch == '*' && i+1 < n && sqlText[i+1] == '/' {
				cur.WriteByte('/')
				inBlockComment = false
				i += 2
				continue
			}
			i++
			continue
		}
		if inSingle {
			cur.WriteByte(ch)
			if ch == '\\' && i+1 < n {
				cur.WriteByte(sqlText[i+1])
				i += 2
				continue
			}
			if ch == '\'' {
				if i+1 < n && sqlText[i+1] == '\'' {
					cur.WriteByte('\'')
					i += 2
					continue
				}
				inSingle = false
			}
			i++
			continue
		}
		if inDouble {
			cur.WriteByte(ch)
			if ch == '\\' && i+1 < n {
				cur.WriteByte(sqlText[i+1])
				i += 2
				continue
			}
			if ch == '"' {
				if i+1 < n && sqlText[i+1] == '"' {
					cur.WriteByte('"')
					i += 2
					continue
				}
				inDouble = false
			}
			i++
			continue
		}
		if inBacktick {
			cur.WriteByte(ch)
			if ch == '`' {
				inBacktick = false
			}
			i++
			continue
		}

		if ch == '-' && i+1 < n && sqlText[i+1] == '-' {
			cur.WriteString("--")
			inLineComment = true
			i += 2
			continue
		}
		if ch == '#' {
			cur.WriteByte('#')
			inLineComment = true
			i++
			continue
		}
		if ch == '/' && i+1 < n && sqlText[i+1] == '*' {
			cur.WriteString("/*")
			inBlockComment = true
			i += 2
			continue
		}
		if ch == '\'' {
			cur.WriteByte(ch)
			inSingle = true
			i++
			continue
		}
		if ch == '"' {
			cur.WriteByte(ch)
			inDouble = true
			i++
			continue
		}
		if ch == '`' {
			cur.WriteByte(ch)
			inBacktick = true
			i++
			continue
		}
		if ch == ';' {
			flush()
			i++
			continue
		}
		cur.WriteByte(ch)
		i++
	}
	flush()
	return out
}

// stripLeadingSQLComments removes leading whitespace, line comments (-- / #),
// and block comments (/* ... */) so statement classification inspects the first real token.
func stripLeadingSQLComments(s string) string {
	for {
		s = strings.TrimSpace(s)
		switch {
		case strings.HasPrefix(s, "--"), strings.HasPrefix(s, "#"):
			if idx := strings.IndexByte(s, '\n'); idx >= 0 {
				s = s[idx+1:]
			} else {
				return ""
			}
		case strings.HasPrefix(s, "/*"):
			if idx := strings.Index(s, "*/"); idx >= 0 {
				s = s[idx+2:]
			} else {
				return ""
			}
		default:
			return s
		}
	}
}

func isQuerySQL(sqlText string) bool {
	cleaned := stripLeadingSQLComments(sqlText)
	if cleaned == "" {
		return false
	}
	fields := strings.FieldsFunc(strings.ToUpper(cleaned), func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '(' || r == ';'
	})
	if len(fields) == 0 {
		return false
	}
	switch fields[0] {
	case "SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "PRAGMA", "WITH", "VALUES":
		return true
	default:
		return false
	}
}

// applyQueryLimit pushes a LIMIT (maxRows+1) down to SELECT/WITH queries that do not
// already contain a top-level LIMIT clause, preventing warehouses like Doris/MySQL from
// materializing huge result sets in memory. The +1 row detects truncation accurately.
func applyQueryLimit(sqlText string, maxRows int) string {
	cleaned := stripLeadingSQLComments(sqlText)
	fields := strings.FieldsFunc(strings.ToUpper(cleaned), func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '(' || r == ';'
	})
	if len(fields) == 0 || (fields[0] != "SELECT" && fields[0] != "WITH") {
		return sqlText
	}
	// Do not append LIMIT to SELECT ... INTO ... or queries that already have a top-level LIMIT.
	if hasTopLevelLimit(sqlText) || hasTopLevelInto(sqlText) {
		return sqlText
	}
	base := strings.TrimSpace(sqlText)
	base = strings.TrimRight(base, "; \t\r\n")
	// Avoid appending LIMIT after a trailing line comment (-- or #).
	if hasTrailingLineComment(base) {
		base += "\n"
	} else {
		base += " "
	}
	return fmt.Sprintf("%sLIMIT %d", base, maxRows+1)
}

func hasTrailingLineComment(s string) bool {
	lastNL := strings.LastIndexByte(s, '\n')
	lastLine := s
	if lastNL >= 0 {
		lastLine = s[lastNL+1:]
	}
	// Quick scan for -- or # outside quotes on the last line.
	inSingle, inDouble, inBacktick := false, false, false
	for i := 0; i < len(lastLine); i++ {
		ch := lastLine[i]
		if ch == '\\' && (inSingle || inDouble) {
			i++
			continue
		}
		if ch == '\'' && !inDouble && !inBacktick {
			inSingle = !inSingle
		} else if ch == '"' && !inSingle && !inBacktick {
			inDouble = !inDouble
		} else if ch == '`' && !inSingle && !inDouble {
			inBacktick = !inBacktick
		} else if !inSingle && !inDouble && !inBacktick {
			if ch == '#' || (ch == '-' && i+1 < len(lastLine) && lastLine[i+1] == '-') {
				return true
			}
		}
	}
	return false
}

func hasTopLevelLimit(s string) bool {
	return hasTopLevelKeyword(s, "LIMIT")
}

func hasTopLevelInto(s string) bool {
	return hasTopLevelKeyword(s, "INTO")
}

func hasTopLevelKeyword(s string, kw string) bool {
	depth := 0
	inSingle, inDouble, inBacktick := false, false, false
	inLineComment, inBlockComment := false, false
	n := len(s)
	i := 0

	for i < n {
		ch := s[i]
		if inLineComment {
			if ch == '\n' {
				inLineComment = false
			}
			i++
			continue
		}
		if inBlockComment {
			if ch == '*' && i+1 < n && s[i+1] == '/' {
				inBlockComment = false
				i += 2
				continue
			}
			i++
			continue
		}
		if inSingle {
			if ch == '\\' {
				i += 2
				continue
			}
			if ch == '\'' {
				inSingle = false
			}
			i++
			continue
		}
		if inDouble {
			if ch == '\\' {
				i += 2
				continue
			}
			if ch == '"' {
				inDouble = false
			}
			i++
			continue
		}
		if inBacktick {
			if ch == '`' {
				inBacktick = false
			}
			i++
			continue
		}

		if ch == '-' && i+1 < n && s[i+1] == '-' {
			inLineComment = true
			i += 2
			continue
		}
		if ch == '#' {
			inLineComment = true
			i++
			continue
		}
		if ch == '/' && i+1 < n && s[i+1] == '*' {
			inBlockComment = true
			i += 2
			continue
		}
		if ch == '\'' {
			inSingle = true
			i++
			continue
		}
		if ch == '"' {
			inDouble = true
			i++
			continue
		}
		if ch == '`' {
			inBacktick = true
			i++
			continue
		}
		if ch == '(' {
			depth++
			i++
			continue
		}
		if ch == ')' {
			if depth > 0 {
				depth--
			}
			i++
			continue
		}

		if depth == 0 && isIdentStart(ch) {
			j := i + 1
			for j < n && isIdentPart(s[j]) {
				j++
			}
			if strings.EqualFold(s[i:j], kw) {
				return true
			}
			i = j
			continue
		}
		i++
	}
	return false
}

func isIdentStart(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || b == '_'
}

func isIdentPart(b byte) bool {
	return isIdentStart(b) || (b >= '0' && b <= '9') || b == '$'
}

func normalizeSQLValue(v any) any {
	switch val := v.(type) {
	case nil:
		return nil
	case []byte:
		if utf8.Valid(val) {
			return string(val)
		}
		return fmt.Sprintf("0x%x", val)
	case time.Time:
		return val.Format("2006-01-02 15:04:05")
	default:
		return val
	}
}

type TableMemory struct {
	Database string       `json:"database"`
	Name     string       `json:"name"`
	Type     string       `json:"type"`
	Comment  string       `json:"comment,omitempty"`
	Rows     int64        `json:"rows,omitempty"`
	Columns  []ColumnInfo `json:"columns"`
}

type ConnectionSchemaSnapshot struct {
	Databases []string      `json:"databases"`
	Tables    []TableMemory `json:"tables"`
}

// InspectAllSchemas reads non-system databases, tables, table comments, and columns
// across the whole SQL connection in two fast metadata queries for persistent AI memory.
func (m *Manager) InspectAllSchemas(ctx context.Context, conn storage.Connection, sec storage.ConnectionSecret) (ConnectionSchemaSnapshot, error) {
	db, err := m.getDB(conn, sec, "")
	if err != nil {
		return ConnectionSchemaSnapshot{}, err
	}

	const sysFilter = `'information_schema','mysql','performance_schema','sys','__internal_schema','_statistics_','ndbinfo'`

	tRows, err := db.QueryContext(ctx, fmt.Sprintf(`
		SELECT table_schema, table_name, table_type, COALESCE(table_comment, ''), COALESCE(table_rows, 0)
		FROM information_schema.tables
		WHERE table_schema NOT IN (%s)
		ORDER BY table_schema, table_name`, sysFilter))
	if err != nil {
		return ConnectionSchemaSnapshot{}, err
	}
	defer tRows.Close()

	dbSet := make(map[string]bool)
	var databases []string
	tableIndex := make(map[string]int)
	var tables []TableMemory

	for tRows.Next() {
		var schemaName, tableName, rawType, comment string
		var rowsCount int64
		if err := tRows.Scan(&schemaName, &tableName, &rawType, &comment, &rowsCount); err != nil {
			continue
		}
		if !dbSet[schemaName] {
			dbSet[schemaName] = true
			databases = append(databases, schemaName)
		}
		kind := "TABLE"
		if strings.Contains(strings.ToUpper(rawType), "VIEW") {
			kind = "VIEW"
		}
		key := schemaName + "." + tableName
		tableIndex[key] = len(tables)
		tables = append(tables, TableMemory{
			Database: schemaName,
			Name:     tableName,
			Type:     kind,
			Comment:  strings.TrimSpace(comment),
			Rows:     rowsCount,
			Columns:  []ColumnInfo{},
		})
	}
	if err := tRows.Err(); err != nil {
		return ConnectionSchemaSnapshot{}, err
	}

	cRows, err := db.QueryContext(ctx, fmt.Sprintf(`
		SELECT table_schema, table_name, column_name, column_type, is_nullable, column_key, COALESCE(column_comment, '')
		FROM information_schema.columns
		WHERE table_schema NOT IN (%s)
		ORDER BY table_schema, table_name, ordinal_position`, sysFilter))
	if err != nil {
		return ConnectionSchemaSnapshot{}, err
	}
	defer cRows.Close()

	for cRows.Next() {
		var schemaName, tableName, isNull, colKey string
		var c ColumnInfo
		if err := cRows.Scan(&schemaName, &tableName, &c.Name, &c.DataType, &isNull, &colKey, &c.Comment); err != nil {
			continue
		}
		c.Nullable = strings.EqualFold(isNull, "YES")
		c.PrimaryKey = strings.EqualFold(colKey, "PRI")
		if idx, ok := tableIndex[schemaName+"."+tableName]; ok {
			tables[idx].Columns = append(tables[idx].Columns, c)
		}
	}
	if databases == nil {
		databases = []string{}
	}
	if tables == nil {
		tables = []TableMemory{}
	}
	return ConnectionSchemaSnapshot{Databases: databases, Tables: tables}, cRows.Err()
}
