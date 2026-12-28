package storage

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"devdock/internal/vault"

	_ "modernc.org/sqlite"
)

type Store struct {
	db      *sql.DB
	cipher  *vault.Cipher
	dataDir string
}

func Open(dataDir string, cipher *vault.Cipher) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	dbPath := filepath.Join(dataDir, "devdock.db")
	dsn := fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)&_pragma=busy_timeout(5000)", dbPath)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)

	s := &Store{db: db, cipher: cipher, dataDir: dataDir}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	if err := s.seedDefaults(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("seed defaults: %w", err)
	}
	return s, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) DataDir() string {
	return s.dataDir
}

func (s *Store) migrate() error {
	schema := `
	CREATE TABLE IF NOT EXISTS projects (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS environments (
		id TEXT PRIMARY KEY,
		project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
		name TEXT NOT NULL,
		level TEXT NOT NULL DEFAULT 'dev',
		color TEXT NOT NULL DEFAULT '#10b981',
		read_only_default INTEGER NOT NULL DEFAULT 0,
		variables_encrypted BLOB,
		created_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS ssh_tunnels (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		host TEXT NOT NULL,
		port INTEGER NOT NULL DEFAULT 22,
		username TEXT NOT NULL,
		auth_type TEXT NOT NULL DEFAULT 'password',
		jump_tunnel_id TEXT NOT NULL DEFAULT '',
		encrypted_secret BLOB,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS connections (
		id TEXT PRIMARY KEY,
		env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
		type TEXT NOT NULL,
		name TEXT NOT NULL,
		tunnel_id TEXT NOT NULL DEFAULT '',
		config_json TEXT NOT NULL DEFAULT '{}',
		encrypted_secret BLOB,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS saved_queries (
		id TEXT PRIMARY KEY,
		connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
		title TEXT NOT NULL,
		kind TEXT NOT NULL DEFAULT 'sql',
		content TEXT NOT NULL DEFAULT '',
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS sql_workspace_state (
		connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
		active_db TEXT NOT NULL DEFAULT '',
		active_tab_id TEXT NOT NULL DEFAULT '',
		sub_tabs_json TEXT NOT NULL DEFAULT '[]',
		history_json TEXT NOT NULL DEFAULT '[]',
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS audit_logs (
		id TEXT PRIMARY KEY,
		env_id TEXT NOT NULL DEFAULT '',
		connection_id TEXT NOT NULL DEFAULT '',
		module TEXT NOT NULL,
		action TEXT NOT NULL,
		summary TEXT NOT NULL,
		status TEXT NOT NULL,
		duration_ms INTEGER NOT NULL DEFAULT 0,
		created_at DATETIME NOT NULL
	);

	CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

	CREATE TABLE IF NOT EXISTS ai_schema_memory (
		connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
		source_type TEXT NOT NULL DEFAULT '',
		snapshot_json TEXT NOT NULL DEFAULT '{}',
		notes TEXT NOT NULL DEFAULT '',
		db_count INTEGER NOT NULL DEFAULT 0,
		table_count INTEGER NOT NULL DEFAULT 0,
		field_count INTEGER NOT NULL DEFAULT 0,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS ai_kb_entries (
		id TEXT PRIMARY KEY,
		connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
		category TEXT NOT NULL DEFAULT 'rule',
		title TEXT NOT NULL,
		content TEXT NOT NULL DEFAULT '',
		tags TEXT NOT NULL DEFAULT '',
		source TEXT NOT NULL DEFAULT 'manual',
		updated_at DATETIME NOT NULL
	);

	CREATE INDEX IF NOT EXISTS idx_ai_kb_conn_updated ON ai_kb_entries(connection_id, updated_at DESC);

	CREATE TABLE IF NOT EXISTS integration_configs (
		provider TEXT PRIMARY KEY,
		config_json TEXT NOT NULL DEFAULT '{}',
		encrypted_secret BLOB,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS http_requests (
		id TEXT PRIMARY KEY,
		folder TEXT NOT NULL DEFAULT '',
		name TEXT NOT NULL,
		method TEXT NOT NULL DEFAULT 'GET',
		url TEXT NOT NULL DEFAULT '',
		params_json TEXT NOT NULL DEFAULT '[]',
		headers_json TEXT NOT NULL DEFAULT '[]',
		auth_json TEXT NOT NULL DEFAULT '{}',
		body_type TEXT NOT NULL DEFAULT 'none',
		body TEXT NOT NULL DEFAULT '',
		options_json TEXT NOT NULL DEFAULT '{}',
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS http_history (
		id TEXT PRIMARY KEY,
		env_id TEXT NOT NULL DEFAULT '',
		method TEXT NOT NULL,
		url TEXT NOT NULL,
		resolved_url TEXT NOT NULL DEFAULT '',
		status_code INTEGER NOT NULL DEFAULT 0,
		duration_ms INTEGER NOT NULL DEFAULT 0,
		response_bytes INTEGER NOT NULL DEFAULT 0,
		request_json TEXT NOT NULL DEFAULT '{}',
		error TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL
	);

	CREATE INDEX IF NOT EXISTS idx_http_history_created ON http_history(created_at DESC);

	CREATE TABLE IF NOT EXISTS diary_entries (
		id TEXT PRIMARY KEY,
		scope_type TEXT NOT NULL DEFAULT 'daily',
		scope_key TEXT NOT NULL,
		entry_date TEXT NOT NULL,
		title TEXT NOT NULL DEFAULT '',
		content TEXT NOT NULL DEFAULT '',
		content_encrypted BLOB,
		is_private INTEGER NOT NULL DEFAULT 0,
		mood TEXT NOT NULL DEFAULT '',
		weather TEXT NOT NULL DEFAULT '',
		project_id TEXT NOT NULL DEFAULT '',
		pinned INTEGER NOT NULL DEFAULT 0,
		word_count INTEGER NOT NULL DEFAULT 0,
		todo_total INTEGER NOT NULL DEFAULT 0,
		todo_done INTEGER NOT NULL DEFAULT 0,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL,
		UNIQUE(scope_type, scope_key)
	);

	CREATE INDEX IF NOT EXISTS idx_diary_entries_date ON diary_entries(entry_date DESC);
	CREATE INDEX IF NOT EXISTS idx_diary_entries_scope_date ON diary_entries(scope_type, entry_date DESC);

	CREATE TABLE IF NOT EXISTS diary_entry_tags (
		entry_id TEXT NOT NULL REFERENCES diary_entries(id) ON DELETE CASCADE,
		tag TEXT NOT NULL,
		PRIMARY KEY (entry_id, tag)
	);

	CREATE INDEX IF NOT EXISTS idx_diary_tags_tag ON diary_entry_tags(tag);

	CREATE TABLE IF NOT EXISTS diary_moments (
		id TEXT PRIMARY KEY,
		entry_date TEXT NOT NULL,
		content TEXT NOT NULL,
		tags_json TEXT NOT NULL DEFAULT '[]',
		source_module TEXT NOT NULL DEFAULT 'manual',
		meta_json TEXT NOT NULL DEFAULT '{}',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE INDEX IF NOT EXISTS idx_diary_moments_date ON diary_moments(entry_date DESC, created_at ASC);

	CREATE TABLE IF NOT EXISTS diary_templates (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		scope_type TEXT NOT NULL DEFAULT 'daily',
		description TEXT NOT NULL DEFAULT '',
		content TEXT NOT NULL DEFAULT '',
		is_builtin INTEGER NOT NULL DEFAULT 0,
		sort_order INTEGER NOT NULL DEFAULT 0,
		updated_at DATETIME NOT NULL
	);
	`
	if _, err := s.db.Exec(schema); err != nil {
		return err
	}
	if err := s.ensureColumn("ai_schema_memory", "kb_initialized", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.seedDiaryTemplates(); err != nil {
		return err
	}
	// Clean up legacy built-in SQLite sample connections since only MySQL & Redis are supported.
	_, err := s.db.Exec(`DELETE FROM connections WHERE type = 'sqlite' AND name IN ('示例电商库 (SQLite)', '生产只读演示库 (SQLite)')`)
	return err
}

func (s *Store) ensureColumn(tableName, colName, colDef string) error {
	rows, err := s.db.Query(fmt.Sprintf(`PRAGMA table_info(%s)`, tableName))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err == nil && name == colName {
			return nil
		}
	}
	_, err = s.db.Exec(fmt.Sprintf(`ALTER TABLE %s ADD COLUMN %s %s`, tableName, colName, colDef))
	return err
}

func (s *Store) seedDefaults() error {
	var count int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM projects`).Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		return nil
	}

	now := time.Now().UTC()
	projID := "proj_default"
	if _, err := s.db.Exec(
		`INSERT INTO projects (id, name, description, created_at) VALUES (?, ?, ?, ?)`,
		projID, "核心电商业务", "默认本地与多环境开发工作区，可按需修改或新建项目", now,
	); err != nil {
		return err
	}

	envs := []struct {
		id, name, level, color string
		ro                     int
	}{
		{"env_local", "Local 本地", "local", "#64748b", 0},
		{"env_dev", "Dev 开发", "dev", "#10b981", 0},
		{"env_test", "Test 测试", "test", "#3b82f6", 0},
		{"env_prod", "Prod 生产", "prod", "#ef4444", 1},
	}
	for _, e := range envs {
		if _, err := s.db.Exec(
			`INSERT INTO environments (id, project_id, name, level, color, read_only_default, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			e.id, projID, e.name, e.level, e.color, e.ro, now,
		); err != nil {
			return err
		}
	}

	// Pre-register local MySQL and Redis templates pointing to localhost defaults.
	_, err := s.CreateConnection(ConnectionInput{
		EnvID: "env_local",
		Type:  "mysql",
		Name:  "本机 MySQL (3306)",
		Config: ConnectionConfig{
			Host:     "127.0.0.1",
			Port:     3306,
			Username: "root",
			Notes:    "连接本机默认 MySQL 实例（可点击编辑修改地址、账号或跳板机）",
		},
	})
	if err != nil {
		return err
	}

	_, err = s.CreateConnection(ConnectionInput{
		EnvID: "env_local",
		Type:  "redis",
		Name:  "本机 Redis (6379)",
		Config: ConnectionConfig{
			Host:     "127.0.0.1",
			Port:     6379,
			Database: "0",
			Notes:    "连接本机默认 Redis 实例（若未启动可本地运行 redis-server 或修改地址）",
		},
	})
	return err
}
