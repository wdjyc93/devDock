package storage

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

func newID(prefix string) string {
	buf := make([]byte, 6)
	_, _ = rand.Read(buf)
	return fmt.Sprintf("%s_%s", prefix, hex.EncodeToString(buf))
}

// --- Projects & Environments ---

func (s *Store) ListProjects() ([]Project, error) {
	rows, err := s.db.Query(`SELECT id, name, description, created_at FROM projects ORDER BY created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Project
	for rows.Next() {
		var p Project
		if err := rows.Scan(&p.ID, &p.Name, &p.Description, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	if out == nil {
		out = []Project{}
	}
	return out, rows.Err()
}

func (s *Store) CreateProject(name, description string) (Project, error) {
	now := time.Now().UTC()
	p := Project{
		ID:          newID("proj"),
		Name:        name,
		Description: description,
		CreatedAt:   now,
	}
	if _, err := s.db.Exec(
		`INSERT INTO projects (id, name, description, created_at) VALUES (?, ?, ?, ?)`,
		p.ID, p.Name, p.Description, p.CreatedAt,
	); err != nil {
		return Project{}, err
	}
	// Seed standard environments for a new project.
	defaults := []struct {
		name, level, color string
		ro                 bool
	}{
		{"Local", "local", "#64748b", false},
		{"Dev", "dev", "#10b981", false},
		{"Prod", "prod", "#ef4444", true},
	}
	for _, d := range defaults {
		_, _ = s.CreateEnvironment(p.ID, d.name, d.level, d.color, d.ro)
	}
	return p, nil
}

func (s *Store) ListEnvironments(projectID string) ([]Environment, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if projectID != "" {
		rows, err = s.db.Query(`SELECT id, project_id, name, level, color, read_only_default, variables_encrypted, created_at FROM environments WHERE project_id = ? ORDER BY created_at ASC`, projectID)
	} else {
		rows, err = s.db.Query(`SELECT id, project_id, name, level, color, read_only_default, variables_encrypted, created_at FROM environments ORDER BY created_at ASC`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Environment
	for rows.Next() {
		var e Environment
		var ro int
		var encVars []byte
		if err := rows.Scan(&e.ID, &e.ProjectID, &e.Name, &e.Level, &e.Color, &ro, &encVars, &e.CreatedAt); err != nil {
			return nil, err
		}
		e.ReadOnlyDefault = ro == 1
		e.Variables = map[string]string{}
		if len(encVars) > 0 {
			_ = s.cipher.DecryptJSON(encVars, &e.Variables)
		}
		out = append(out, e)
	}
	if out == nil {
		out = []Environment{}
	}
	return out, rows.Err()
}

func (s *Store) GetEnvironment(id string) (Environment, error) {
	var e Environment
	var ro int
	var encVars []byte
	err := s.db.QueryRow(
		`SELECT id, project_id, name, level, color, read_only_default, variables_encrypted, created_at FROM environments WHERE id = ?`,
		id,
	).Scan(&e.ID, &e.ProjectID, &e.Name, &e.Level, &e.Color, &ro, &encVars, &e.CreatedAt)
	if err != nil {
		return Environment{}, err
	}
	e.ReadOnlyDefault = ro == 1
	e.Variables = map[string]string{}
	if len(encVars) > 0 {
		_ = s.cipher.DecryptJSON(encVars, &e.Variables)
	}
	return e, nil
}

func (s *Store) CreateEnvironment(projectID, name, level, color string, readOnly bool) (Environment, error) {
	now := time.Now().UTC()
	e := Environment{
		ID:              newID("env"),
		ProjectID:       projectID,
		Name:            name,
		Level:           level,
		Color:           color,
		ReadOnlyDefault: readOnly,
		Variables:       map[string]string{},
		CreatedAt:       now,
	}
	ro := 0
	if readOnly {
		ro = 1
	}
	_, err := s.db.Exec(
		`INSERT INTO environments (id, project_id, name, level, color, read_only_default, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		e.ID, e.ProjectID, e.Name, e.Level, e.Color, ro, e.CreatedAt,
	)
	return e, err
}

func (s *Store) UpdateEnvironmentReadOnly(id string, readOnly bool) error {
	ro := 0
	if readOnly {
		ro = 1
	}
	_, err := s.db.Exec(`UPDATE environments SET read_only_default = ? WHERE id = ?`, ro, id)
	return err
}

func (s *Store) UpdateEnvironment(id, name, level, color string, readOnly bool) (Environment, error) {
	ro := 0
	if readOnly {
		ro = 1
	}
	if _, err := s.db.Exec(
		`UPDATE environments SET name = ?, level = ?, color = ?, read_only_default = ? WHERE id = ?`,
		name, level, color, ro, id,
	); err != nil {
		return Environment{}, err
	}
	return s.GetEnvironment(id)
}

func (s *Store) UpdateEnvironmentVariables(id string, vars map[string]string) (Environment, error) {
	clean := make(map[string]string, len(vars))
	for k, v := range vars {
		key := strings.TrimSpace(k)
		if key == "" {
			continue
		}
		clean[key] = v
	}
	enc, err := s.cipher.EncryptJSON(clean)
	if err != nil {
		return Environment{}, err
	}
	if _, err := s.db.Exec(`UPDATE environments SET variables_encrypted = ? WHERE id = ?`, enc, id); err != nil {
		return Environment{}, err
	}
	return s.GetEnvironment(id)
}

func (s *Store) CountEnvironments() (int, error) {
	var count int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM environments`).Scan(&count)
	return count, err
}

func (s *Store) DeleteEnvironment(id string) error {
	_, err := s.db.Exec(`DELETE FROM environments WHERE id = ?`, id)
	return err
}

// --- SSH Tunnels ---

func (s *Store) ListTunnels() ([]SSHTunnel, error) {
	rows, err := s.db.Query(`SELECT id, name, host, port, username, auth_type, jump_tunnel_id, encrypted_secret, created_at, updated_at FROM ssh_tunnels ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SSHTunnel
	for rows.Next() {
		var t SSHTunnel
		var enc []byte
		if err := rows.Scan(&t.ID, &t.Name, &t.Host, &t.Port, &t.Username, &t.AuthType, &t.JumpTunnelID, &enc, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, err
		}
		t.HasSecret = len(enc) > 0
		out = append(out, t)
	}
	if out == nil {
		out = []SSHTunnel{}
	}
	return out, rows.Err()
}

func (s *Store) GetTunnelWithSecret(id string) (SSHTunnel, SSHTunnelSecret, error) {
	var t SSHTunnel
	var enc []byte
	err := s.db.QueryRow(
		`SELECT id, name, host, port, username, auth_type, jump_tunnel_id, encrypted_secret, created_at, updated_at FROM ssh_tunnels WHERE id = ?`,
		id,
	).Scan(&t.ID, &t.Name, &t.Host, &t.Port, &t.Username, &t.AuthType, &t.JumpTunnelID, &enc, &t.CreatedAt, &t.UpdatedAt)
	if err != nil {
		return SSHTunnel{}, SSHTunnelSecret{}, err
	}
	t.HasSecret = len(enc) > 0
	var sec SSHTunnelSecret
	if len(enc) > 0 {
		if err := s.cipher.DecryptJSON(enc, &sec); err != nil {
			return SSHTunnel{}, SSHTunnelSecret{}, fmt.Errorf("decrypt tunnel secret: %w", err)
		}
	}
	return t, sec, nil
}

func (s *Store) CreateTunnel(in SSHTunnelInput) (SSHTunnel, error) {
	if in.Port <= 0 {
		in.Port = 22
	}
	if in.AuthType == "" {
		in.AuthType = "password"
	}
	now := time.Now().UTC()
	var enc []byte
	if in.Password != "" || in.PrivateKey != "" || in.Passphrase != "" {
		var err error
		enc, err = s.cipher.EncryptJSON(SSHTunnelSecret{
			Password:   in.Password,
			PrivateKey: in.PrivateKey,
			Passphrase: in.Passphrase,
		})
		if err != nil {
			return SSHTunnel{}, err
		}
	}
	t := SSHTunnel{
		ID:           newID("tun"),
		Name:         in.Name,
		Host:         in.Host,
		Port:         in.Port,
		Username:     in.Username,
		AuthType:     in.AuthType,
		JumpTunnelID: in.JumpTunnelID,
		HasSecret:    len(enc) > 0,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	_, err := s.db.Exec(
		`INSERT INTO ssh_tunnels (id, name, host, port, username, auth_type, jump_tunnel_id, encrypted_secret, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		t.ID, t.Name, t.Host, t.Port, t.Username, t.AuthType, t.JumpTunnelID, enc, t.CreatedAt, t.UpdatedAt,
	)
	return t, err
}

func (s *Store) UpdateTunnel(id string, in SSHTunnelInput) (SSHTunnel, error) {
	existing, oldSec, err := s.GetTunnelWithSecret(id)
	if err != nil {
		return SSHTunnel{}, err
	}
	if in.Port <= 0 {
		in.Port = 22
	}
	sec := oldSec
	if in.Password != "" {
		sec.Password = in.Password
	}
	if in.PrivateKey != "" {
		sec.PrivateKey = in.PrivateKey
	}
	if in.Passphrase != "" {
		sec.Passphrase = in.Passphrase
	}
	var enc []byte
	if sec.Password != "" || sec.PrivateKey != "" || sec.Passphrase != "" {
		enc, err = s.cipher.EncryptJSON(sec)
		if err != nil {
			return SSHTunnel{}, err
		}
	}
	now := time.Now().UTC()
	_, err = s.db.Exec(
		`UPDATE ssh_tunnels SET name=?, host=?, port=?, username=?, auth_type=?, jump_tunnel_id=?, encrypted_secret=?, updated_at=? WHERE id=?`,
		in.Name, in.Host, in.Port, in.Username, in.AuthType, in.JumpTunnelID, enc, now, id,
	)
	if err != nil {
		return SSHTunnel{}, err
	}
	existing.Name = in.Name
	existing.Host = in.Host
	existing.Port = in.Port
	existing.Username = in.Username
	existing.AuthType = in.AuthType
	existing.JumpTunnelID = in.JumpTunnelID
	existing.HasSecret = len(enc) > 0
	existing.UpdatedAt = now
	return existing, nil
}

func (s *Store) DeleteTunnel(id string) error {
	_, err := s.db.Exec(`DELETE FROM ssh_tunnels WHERE id = ?`, id)
	return err
}

// --- Connections ---

func (s *Store) ListConnections(envID string) ([]Connection, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if envID != "" {
		rows, err = s.db.Query(`SELECT id, env_id, type, name, tunnel_id, config_json, encrypted_secret, created_at, updated_at FROM connections WHERE env_id = ? ORDER BY created_at ASC`, envID)
	} else {
		rows, err = s.db.Query(`SELECT id, env_id, type, name, tunnel_id, config_json, encrypted_secret, created_at, updated_at FROM connections ORDER BY created_at ASC`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Connection
	for rows.Next() {
		var c Connection
		var cfgRaw string
		var enc []byte
		if err := rows.Scan(&c.ID, &c.EnvID, &c.Type, &c.Name, &c.TunnelID, &cfgRaw, &enc, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(cfgRaw), &c.Config)
		c.HasSecret = len(enc) > 0
		out = append(out, c)
	}
	if out == nil {
		out = []Connection{}
	}
	return out, rows.Err()
}

func (s *Store) GetConnectionWithSecret(id string) (Connection, ConnectionSecret, error) {
	var c Connection
	var cfgRaw string
	var enc []byte
	err := s.db.QueryRow(
		`SELECT id, env_id, type, name, tunnel_id, config_json, encrypted_secret, created_at, updated_at FROM connections WHERE id = ?`,
		id,
	).Scan(&c.ID, &c.EnvID, &c.Type, &c.Name, &c.TunnelID, &cfgRaw, &enc, &c.CreatedAt, &c.UpdatedAt)
	if err != nil {
		return Connection{}, ConnectionSecret{}, err
	}
	_ = json.Unmarshal([]byte(cfgRaw), &c.Config)
	c.HasSecret = len(enc) > 0
	var sec ConnectionSecret
	if len(enc) > 0 {
		if err := s.cipher.DecryptJSON(enc, &sec); err != nil {
			return Connection{}, ConnectionSecret{}, fmt.Errorf("decrypt connection secret: %w", err)
		}
	}
	return c, sec, nil
}

func (s *Store) CreateConnection(in ConnectionInput) (Connection, error) {
	if in.EnvID == "" {
		return Connection{}, errors.New("env_id is required")
	}
	now := time.Now().UTC()
	cfgBytes, err := json.Marshal(in.Config)
	if err != nil {
		return Connection{}, err
	}
	var enc []byte
	if in.Password != "" || in.Token != "" || in.PrivateKey != "" || in.Passphrase != "" {
		enc, err = s.cipher.EncryptJSON(ConnectionSecret{
			Password:   in.Password,
			Token:      in.Token,
			PrivateKey: in.PrivateKey,
			Passphrase: in.Passphrase,
		})
		if err != nil {
			return Connection{}, err
		}
	}
	c := Connection{
		ID:        newID("conn"),
		EnvID:     in.EnvID,
		Type:      in.Type,
		Name:      in.Name,
		TunnelID:  in.TunnelID,
		Config:    in.Config,
		HasSecret: len(enc) > 0,
		CreatedAt: now,
		UpdatedAt: now,
	}
	_, err = s.db.Exec(
		`INSERT INTO connections (id, env_id, type, name, tunnel_id, config_json, encrypted_secret, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		c.ID, c.EnvID, c.Type, c.Name, c.TunnelID, string(cfgBytes), enc, c.CreatedAt, c.UpdatedAt,
	)
	return c, err
}

func (s *Store) UpdateConnection(id string, in ConnectionInput) (Connection, error) {
	existing, oldSec, err := s.GetConnectionWithSecret(id)
	if err != nil {
		return Connection{}, err
	}
	connType := in.Type
	if connType == "" {
		connType = existing.Type
	}
	cfg := in.Config
	if cfg.JumpServerAssetID == "" && existing.Config.JumpServerAssetID != "" &&
		connType == existing.Type &&
		cfg.Host == existing.Config.Host &&
		cfg.Port == existing.Config.Port {
		cfg.JumpServerAssetID = existing.Config.JumpServerAssetID
		cfg.JumpServerAssetName = existing.Config.JumpServerAssetName
		cfg.JumpServerAccount = existing.Config.JumpServerAccount
		cfg.JumpServerProtocol = existing.Config.JumpServerProtocol
		cfg.JumpServerTokenExpiresAt = existing.Config.JumpServerTokenExpiresAt
		cfg.JumpServerTokenReusable = existing.Config.JumpServerTokenReusable
	}
	cfgBytes, err := json.Marshal(cfg)
	if err != nil {
		return Connection{}, err
	}
	sec := oldSec
	if in.Password != "" {
		sec.Password = in.Password
	}
	if in.Token != "" {
		sec.Token = in.Token
	}
	if in.PrivateKey != "" {
		sec.PrivateKey = in.PrivateKey
	}
	if in.Passphrase != "" {
		sec.Passphrase = in.Passphrase
	}
	var enc []byte
	if sec.Password != "" || sec.Token != "" || sec.PrivateKey != "" || sec.Passphrase != "" {
		enc, err = s.cipher.EncryptJSON(sec)
		if err != nil {
			return Connection{}, err
		}
	}
	now := time.Now().UTC()
	envID := in.EnvID
	if envID == "" {
		envID = existing.EnvID
	}
	_, err = s.db.Exec(
		`UPDATE connections SET env_id=?, type=?, name=?, tunnel_id=?, config_json=?, encrypted_secret=?, updated_at=? WHERE id=?`,
		envID, connType, in.Name, in.TunnelID, string(cfgBytes), enc, now, id,
	)
	if err != nil {
		return Connection{}, err
	}
	existing.EnvID = envID
	existing.Type = connType
	existing.Name = in.Name
	existing.TunnelID = in.TunnelID
	existing.Config = cfg
	existing.HasSecret = len(enc) > 0
	existing.UpdatedAt = now
	return existing, nil
}

func (s *Store) DeleteConnection(id string) error {
	_, err := s.db.Exec(`DELETE FROM connections WHERE id = ?`, id)
	return err
}

// --- Saved Queries & Audit Logs ---

func (s *Store) ListSavedQueries(connectionID string) ([]SavedQuery, error) {
	rows, err := s.db.Query(`SELECT id, connection_id, title, kind, content, updated_at FROM saved_queries WHERE connection_id = ? ORDER BY updated_at DESC`, connectionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SavedQuery
	for rows.Next() {
		var q SavedQuery
		if err := rows.Scan(&q.ID, &q.ConnectionID, &q.Title, &q.Kind, &q.Content, &q.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, q)
	}
	if out == nil {
		out = []SavedQuery{}
	}
	return out, rows.Err()
}

func (s *Store) SaveQuery(connectionID, title, kind, content string) (SavedQuery, error) {
	now := time.Now().UTC()
	q := SavedQuery{
		ID:           newID("qry"),
		ConnectionID: connectionID,
		Title:        title,
		Kind:         kind,
		Content:      content,
		UpdatedAt:    now,
	}
	_, err := s.db.Exec(
		`INSERT INTO saved_queries (id, connection_id, title, kind, content, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
		q.ID, q.ConnectionID, q.Title, q.Kind, q.Content, q.UpdatedAt,
	)
	return q, err
}

func (s *Store) UpdateSavedQuery(id, title, content string) (SavedQuery, error) {
	now := time.Now().UTC()
	if _, err := s.db.Exec(
		`UPDATE saved_queries SET title = ?, content = ?, updated_at = ? WHERE id = ?`,
		title, content, now, id,
	); err != nil {
		return SavedQuery{}, err
	}
	var q SavedQuery
	err := s.db.QueryRow(
		`SELECT id, connection_id, title, kind, content, updated_at FROM saved_queries WHERE id = ?`,
		id,
	).Scan(&q.ID, &q.ConnectionID, &q.Title, &q.Kind, &q.Content, &q.UpdatedAt)
	return q, err
}

func (s *Store) DeleteSavedQuery(id string) error {
	_, err := s.db.Exec(`DELETE FROM saved_queries WHERE id = ?`, id)
	return err
}

func (s *Store) AppendAudit(entry AuditLog) {
	if entry.ID == "" {
		entry.ID = newID("aud")
	}
	if entry.CreatedAt.IsZero() {
		entry.CreatedAt = time.Now().UTC()
	}
	_, _ = s.db.Exec(
		`INSERT INTO audit_logs (id, env_id, connection_id, module, action, summary, status, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID, entry.EnvID, entry.ConnectionID, entry.Module, entry.Action, entry.Summary, entry.Status, entry.DurationMs, entry.CreatedAt,
	)
}

type AuditLogFilter struct {
	Module  string
	Status  string
	Keyword string
	Days    int
	Limit   int
}

func (s *Store) ListAuditLogs(limit int) ([]AuditLog, error) {
	return s.ListAuditLogsFiltered(AuditLogFilter{Limit: limit})
}

func (s *Store) ListAuditLogsFiltered(filter AuditLogFilter) ([]AuditLog, error) {
	limit := filter.Limit
	if limit <= 0 || limit > 500 {
		limit = 150
	}
	var clauses []string
	var args []any

	if mod := strings.ToLower(strings.TrimSpace(filter.Module)); mod != "" && mod != "all" {
		if mod == "mq" {
			clauses = append(clauses, `LOWER(module) IN ('kafka', 'rabbitmq', 'mq')`)
		} else {
			clauses = append(clauses, `LOWER(module) = ?`)
			args = append(args, mod)
		}
	}
	if st := strings.ToLower(strings.TrimSpace(filter.Status)); st != "" && st != "all" {
		clauses = append(clauses, `LOWER(status) = ?`)
		args = append(args, st)
	}
	if kw := strings.TrimSpace(filter.Keyword); kw != "" {
		like := "%" + kw + "%"
		clauses = append(clauses, `(summary LIKE ? OR action LIKE ? OR module LIKE ?)`)
		args = append(args, like, like, like)
	}
	if filter.Days > 0 {
		cutoff := time.Now().UTC().Add(-time.Duration(filter.Days) * 24 * time.Hour)
		clauses = append(clauses, `created_at >= ?`)
		args = append(args, cutoff)
	}

	query := `SELECT id, env_id, connection_id, module, action, summary, status, duration_ms, created_at FROM audit_logs`
	if len(clauses) > 0 {
		query += ` WHERE ` + strings.Join(clauses, ` AND `)
	}
	query += ` ORDER BY created_at DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AuditLog
	for rows.Next() {
		var a AuditLog
		if err := rows.Scan(&a.ID, &a.EnvID, &a.ConnectionID, &a.Module, &a.Action, &a.Summary, &a.Status, &a.DurationMs, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	if out == nil {
		out = []AuditLog{}
	}
	return out, rows.Err()
}

// --- AI Schema Memory ---

func (s *Store) GetSchemaMemory(connectionID string) (SchemaMemoryRecord, bool, error) {
	var r SchemaMemoryRecord
	var kbInit int
	err := s.db.QueryRow(
		`SELECT connection_id, source_type, snapshot_json, notes, db_count, table_count, field_count, COALESCE(kb_initialized, 0), updated_at FROM ai_schema_memory WHERE connection_id = ?`,
		connectionID,
	).Scan(&r.ConnectionID, &r.SourceType, &r.SnapshotJSON, &r.Notes, &r.DBCount, &r.TableCount, &r.FieldCount, &kbInit, &r.UpdatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return SchemaMemoryRecord{}, false, nil
		}
		return SchemaMemoryRecord{}, false, err
	}
	r.KBInitialized = kbInit != 0
	return r, true, nil
}

func (s *Store) SaveSchemaMemorySnapshot(connectionID, sourceType, snapshotJSON string, dbCount, tableCount, fieldCount int) (SchemaMemoryRecord, error) {
	now := time.Now().UTC()
	existingNotes := ""
	if cur, ok, err := s.GetSchemaMemory(connectionID); err == nil && ok {
		existingNotes = cur.Notes
	}
	_, err := s.db.Exec(
		`INSERT INTO ai_schema_memory (connection_id, source_type, snapshot_json, notes, db_count, table_count, field_count, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(connection_id) DO UPDATE SET
		   source_type = excluded.source_type,
		   snapshot_json = excluded.snapshot_json,
		   db_count = excluded.db_count,
		   table_count = excluded.table_count,
		   field_count = excluded.field_count,
		   updated_at = excluded.updated_at`,
		connectionID, sourceType, snapshotJSON, existingNotes, dbCount, tableCount, fieldCount, now,
	)
	if err != nil {
		return SchemaMemoryRecord{}, err
	}
	return SchemaMemoryRecord{
		ConnectionID: connectionID,
		SourceType:   sourceType,
		SnapshotJSON: snapshotJSON,
		Notes:        existingNotes,
		DBCount:      dbCount,
		TableCount:   tableCount,
		FieldCount:   fieldCount,
		UpdatedAt:    now,
	}, nil
}

func (s *Store) UpdateSchemaMemoryNotes(connectionID, sourceType, notes string) (SchemaMemoryRecord, error) {
	now := time.Now().UTC()
	_, err := s.db.Exec(
		`INSERT INTO ai_schema_memory (connection_id, source_type, snapshot_json, notes, db_count, table_count, field_count, updated_at)
		 VALUES (?, ?, '{}', ?, 0, 0, 0, ?)
		 ON CONFLICT(connection_id) DO UPDATE SET
		   notes = excluded.notes,
		   updated_at = excluded.updated_at`,
		connectionID, sourceType, notes, now,
	)
	if err != nil {
		return SchemaMemoryRecord{}, err
	}
	rec, _, err := s.GetSchemaMemory(connectionID)
	return rec, err
}

func (s *Store) DeleteSchemaMemory(connectionID string) error {
	_, err := s.db.Exec(`DELETE FROM ai_schema_memory WHERE connection_id = ?`, connectionID)
	return err
}

// --- AI Connection Knowledge Base ---

func normalizeKBCategory(cat string) string {
	switch strings.ToLower(strings.TrimSpace(cat)) {
	case "relation", "dict", "sql_template", "rule", "doc":
		return strings.ToLower(strings.TrimSpace(cat))
	default:
		return "rule"
	}
}

func normalizeKBSource(src string) string {
	switch strings.ToLower(strings.TrimSpace(src)) {
	case "manual", "auto_remember", "auto_schema", "auto_learned", "import":
		return strings.ToLower(strings.TrimSpace(src))
	default:
		return "manual"
	}
}

func (s *Store) ListKBEntries(connectionID string) ([]KBEntry, error) {
	rows, err := s.db.Query(
		`SELECT id, connection_id, category, title, content, tags, source, updated_at
		 FROM ai_kb_entries
		 WHERE connection_id = ?
		 ORDER BY updated_at DESC, rowid DESC`,
		connectionID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []KBEntry
	for rows.Next() {
		var e KBEntry
		if err := rows.Scan(&e.ID, &e.ConnectionID, &e.Category, &e.Title, &e.Content, &e.Tags, &e.Source, &e.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	if out == nil {
		out = []KBEntry{}
	}
	return out, rows.Err()
}

func (s *Store) CountKBEntries(connectionID string) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM ai_kb_entries WHERE connection_id = ?`, connectionID).Scan(&n)
	return n, err
}

func (s *Store) CreateKBEntry(connectionID string, in KBEntryInput) (KBEntry, error) {
	title := strings.TrimSpace(in.Title)
	content := strings.TrimSpace(in.Content)
	if title == "" {
		return KBEntry{}, errors.New("知识标题不能为空")
	}
	entry := KBEntry{
		ID:           newID("kb"),
		ConnectionID: connectionID,
		Category:     normalizeKBCategory(in.Category),
		Title:        title,
		Content:      content,
		Tags:         strings.TrimSpace(in.Tags),
		Source:       normalizeKBSource(in.Source),
		UpdatedAt:    time.Now().UTC(),
	}
	_, err := s.db.Exec(
		`INSERT INTO ai_kb_entries (id, connection_id, category, title, content, tags, source, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID, entry.ConnectionID, entry.Category, entry.Title, entry.Content, entry.Tags, entry.Source, entry.UpdatedAt,
	)
	if err != nil {
		return KBEntry{}, err
	}
	return entry, nil
}

func (s *Store) CreateKBEntriesBatch(connectionID string, items []KBEntryInput) ([]KBEntry, error) {
	if len(items) == 0 {
		return []KBEntry{}, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.Prepare(
		`INSERT INTO ai_kb_entries (id, connection_id, category, title, content, tags, source, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	)
	if err != nil {
		return nil, err
	}
	defer stmt.Close()

	now := time.Now().UTC()
	out := make([]KBEntry, 0, len(items))
	for _, in := range items {
		title := strings.TrimSpace(in.Title)
		content := strings.TrimSpace(in.Content)
		if title == "" || content == "" {
			continue
		}
		entry := KBEntry{
			ID:           newID("kb"),
			ConnectionID: connectionID,
			Category:     normalizeKBCategory(in.Category),
			Title:        title,
			Content:      content,
			Tags:         strings.TrimSpace(in.Tags),
			Source:       normalizeKBSource(in.Source),
			UpdatedAt:    now,
		}
		if _, err := stmt.Exec(entry.ID, entry.ConnectionID, entry.Category, entry.Title, entry.Content, entry.Tags, entry.Source, entry.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Store) UpdateKBEntry(connectionID, id string, in KBEntryInput) (KBEntry, error) {
	title := strings.TrimSpace(in.Title)
	if title == "" {
		return KBEntry{}, errors.New("知识标题不能为空")
	}
	now := time.Now().UTC()
	cat := normalizeKBCategory(in.Category)
	tags := strings.TrimSpace(in.Tags)
	content := strings.TrimSpace(in.Content)
	res, err := s.db.Exec(
		`UPDATE ai_kb_entries SET category = ?, title = ?, content = ?, tags = ?, updated_at = ?
		 WHERE id = ? AND connection_id = ?`,
		cat, title, content, tags, now, id, connectionID,
	)
	if err != nil {
		return KBEntry{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return KBEntry{}, sql.ErrNoRows
	}
	var out KBEntry
	err = s.db.QueryRow(
		`SELECT id, connection_id, category, title, content, tags, source, updated_at FROM ai_kb_entries WHERE id = ?`,
		id,
	).Scan(&out.ID, &out.ConnectionID, &out.Category, &out.Title, &out.Content, &out.Tags, &out.Source, &out.UpdatedAt)
	return out, err
}

func (s *Store) DeleteKBEntry(connectionID, id string) error {
	res, err := s.db.Exec(`DELETE FROM ai_kb_entries WHERE id = ? AND connection_id = ?`, id, connectionID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (s *Store) ClearKBEntries(connectionID string) error {
	if _, err := s.db.Exec(`DELETE FROM ai_kb_entries WHERE connection_id = ?`, connectionID); err != nil {
		return err
	}
	_, _ = s.db.Exec(`UPDATE ai_schema_memory SET kb_initialized = 1 WHERE connection_id = ?`, connectionID)
	return nil
}

func (s *Store) ReplaceAutoSchemaKBEntries(connectionID string, items []KBEntryInput) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM ai_kb_entries WHERE connection_id = ? AND source = 'auto_schema'`, connectionID); err != nil {
		return err
	}

	if len(items) > 0 {
		stmt, err := tx.Prepare(
			`INSERT INTO ai_kb_entries (id, connection_id, category, title, content, tags, source, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 'auto_schema', ?)`,
		)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		for _, in := range items {
			title := strings.TrimSpace(in.Title)
			content := strings.TrimSpace(in.Content)
			if title == "" || content == "" {
				continue
			}
			if _, err := stmt.Exec(newID("kb"), connectionID, normalizeKBCategory(in.Category), title, content, strings.TrimSpace(in.Tags), now); err != nil {
				_ = stmt.Close()
				return err
			}
		}
		_ = stmt.Close()
	}

	if _, err := tx.Exec(`UPDATE ai_schema_memory SET kb_initialized = 1 WHERE connection_id = ?`, connectionID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) UpsertAutoLearnedKBEntry(connectionID string, in KBEntryInput) (KBEntry, error) {
	title := strings.TrimSpace(in.Title)
	content := strings.TrimSpace(in.Content)
	if title == "" || content == "" {
		return KBEntry{}, errors.New("知识标题和内容不能为空")
	}
	now := time.Now().UTC()
	cat := normalizeKBCategory(in.Category)
	tags := strings.TrimSpace(in.Tags)

	var existingID string
	err := s.db.QueryRow(
		`SELECT id FROM ai_kb_entries WHERE connection_id = ? AND source = 'auto_learned' AND title = ? LIMIT 1`,
		connectionID, title,
	).Scan(&existingID)
	if err == nil && existingID != "" {
		_, uerr := s.db.Exec(
			`UPDATE ai_kb_entries SET category = ?, content = ?, tags = ?, updated_at = ? WHERE id = ?`,
			cat, content, tags, now, existingID,
		)
		if uerr != nil {
			return KBEntry{}, uerr
		}
		return KBEntry{
			ID:           existingID,
			ConnectionID: connectionID,
			Category:     cat,
			Title:        title,
			Content:      content,
			Tags:         tags,
			Source:       "auto_learned",
			UpdatedAt:    now,
		}, nil
	}

	entry := KBEntry{
		ID:           newID("kb"),
		ConnectionID: connectionID,
		Category:     cat,
		Title:        title,
		Content:      content,
		Tags:         tags,
		Source:       "auto_learned",
		UpdatedAt:    now,
	}
	if _, err := s.db.Exec(
		`INSERT INTO ai_kb_entries (id, connection_id, category, title, content, tags, source, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, 'auto_learned', ?)`,
		entry.ID, entry.ConnectionID, entry.Category, entry.Title, entry.Content, entry.Tags, entry.UpdatedAt,
	); err != nil {
		return KBEntry{}, err
	}
	// Keep at most 80 auto_learned entries per connection
	_, _ = s.db.Exec(
		`DELETE FROM ai_kb_entries
		 WHERE connection_id = ? AND source = 'auto_learned'
		   AND id NOT IN (
		     SELECT id FROM ai_kb_entries
		     WHERE connection_id = ? AND source = 'auto_learned'
		     ORDER BY updated_at DESC LIMIT 80
		   )`,
		connectionID, connectionID,
	)
	return entry, nil
}

// --- Integration Configs (JumpServer, etc.) ---

func (s *Store) GetIntegration(provider string, cfgOut any, secOut any) (bool, bool, error) {
	var cfgRaw string
	var enc []byte
	err := s.db.QueryRow(
		`SELECT config_json, encrypted_secret FROM integration_configs WHERE provider = ?`,
		provider,
	).Scan(&cfgRaw, &enc)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	if cfgOut != nil && cfgRaw != "" {
		if err := json.Unmarshal([]byte(cfgRaw), cfgOut); err != nil {
			return false, false, err
		}
	}
	hasSecret := len(enc) > 0
	if hasSecret && secOut != nil {
		if err := s.cipher.DecryptJSON(enc, secOut); err != nil {
			return false, false, fmt.Errorf("decrypt integration secret: %w", err)
		}
	}
	return true, hasSecret, nil
}

func (s *Store) SaveIntegration(provider string, cfg any, encSecret []byte) error {
	cfgBytes, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	_, err = s.db.Exec(
		`INSERT INTO integration_configs (provider, config_json, encrypted_secret, updated_at)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT(provider) DO UPDATE SET
		   config_json = excluded.config_json,
		   encrypted_secret = excluded.encrypted_secret,
		   updated_at = excluded.updated_at`,
		provider, string(cfgBytes), encSecret, now,
	)
	return err
}

func (s *Store) EncryptSecretJSON(v any) ([]byte, error) {
	return s.cipher.EncryptJSON(v)
}

// --- HTTP Requests & History ---

func (s *Store) ListHTTPRequests() ([]HTTPRequestRecord, error) {
	rows, err := s.db.Query(
		`SELECT id, folder, name, method, url, params_json, headers_json, auth_json, body_type, body, options_json, updated_at
		 FROM http_requests ORDER BY updated_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []HTTPRequestRecord
	for rows.Next() {
		var r HTTPRequestRecord
		if err := rows.Scan(&r.ID, &r.Folder, &r.Name, &r.Method, &r.URL, &r.ParamsJSON, &r.HeadersJSON, &r.AuthJSON, &r.BodyType, &r.Body, &r.OptionsJSON, &r.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if out == nil {
		out = []HTTPRequestRecord{}
	}
	return out, rows.Err()
}

func (s *Store) CreateHTTPRequest(in HTTPRequestRecord) (HTTPRequestRecord, error) {
	if in.ID == "" {
		in.ID = newID("http")
	}
	if in.Method == "" {
		in.Method = "GET"
	}
	if in.ParamsJSON == "" {
		in.ParamsJSON = "[]"
	}
	if in.HeadersJSON == "" {
		in.HeadersJSON = "[]"
	}
	if in.AuthJSON == "" {
		in.AuthJSON = "{}"
	}
	if in.BodyType == "" {
		in.BodyType = "none"
	}
	if in.OptionsJSON == "" {
		in.OptionsJSON = "{}"
	}
	in.UpdatedAt = time.Now().UTC()
	_, err := s.db.Exec(
		`INSERT INTO http_requests (id, folder, name, method, url, params_json, headers_json, auth_json, body_type, body, options_json, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.ID, in.Folder, in.Name, in.Method, in.URL, in.ParamsJSON, in.HeadersJSON, in.AuthJSON, in.BodyType, in.Body, in.OptionsJSON, in.UpdatedAt,
	)
	return in, err
}

func (s *Store) UpdateHTTPRequest(id string, in HTTPRequestRecord) (HTTPRequestRecord, error) {
	if in.Method == "" {
		in.Method = "GET"
	}
	if in.ParamsJSON == "" {
		in.ParamsJSON = "[]"
	}
	if in.HeadersJSON == "" {
		in.HeadersJSON = "[]"
	}
	if in.AuthJSON == "" {
		in.AuthJSON = "{}"
	}
	if in.BodyType == "" {
		in.BodyType = "none"
	}
	if in.OptionsJSON == "" {
		in.OptionsJSON = "{}"
	}
	now := time.Now().UTC()
	res, err := s.db.Exec(
		`UPDATE http_requests
		 SET folder = ?, name = ?, method = ?, url = ?, params_json = ?, headers_json = ?, auth_json = ?, body_type = ?, body = ?, options_json = ?, updated_at = ?
		 WHERE id = ?`,
		in.Folder, in.Name, in.Method, in.URL, in.ParamsJSON, in.HeadersJSON, in.AuthJSON, in.BodyType, in.Body, in.OptionsJSON, now, id,
	)
	if err != nil {
		return HTTPRequestRecord{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return HTTPRequestRecord{}, sql.ErrNoRows
	}
	in.ID = id
	in.UpdatedAt = now
	return in, nil
}

func (s *Store) DeleteHTTPRequest(id string) error {
	_, err := s.db.Exec(`DELETE FROM http_requests WHERE id = ?`, id)
	return err
}

func (s *Store) AppendHTTPHistory(entry HTTPHistoryRecord) error {
	if entry.ID == "" {
		entry.ID = newID("hhist")
	}
	if entry.CreatedAt.IsZero() {
		entry.CreatedAt = time.Now().UTC()
	}
	if entry.RequestJSON == "" {
		entry.RequestJSON = "{}"
	}
	if _, err := s.db.Exec(
		`INSERT INTO http_history (id, env_id, method, url, resolved_url, status_code, duration_ms, response_bytes, request_json, error, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID, entry.EnvID, entry.Method, entry.URL, entry.ResolvedURL, entry.StatusCode, entry.DurationMs, entry.ResponseBytes, entry.RequestJSON, entry.Error, entry.CreatedAt,
	); err != nil {
		return err
	}
	// Retain latest 60 entries
	_, _ = s.db.Exec(`DELETE FROM http_history WHERE id NOT IN (SELECT id FROM http_history ORDER BY created_at DESC LIMIT 60)`)
	return nil
}

func (s *Store) ListHTTPHistory(limit int) ([]HTTPHistoryRecord, error) {
	if limit <= 0 || limit > 60 {
		limit = 50
	}
	rows, err := s.db.Query(
		`SELECT id, env_id, method, url, resolved_url, status_code, duration_ms, response_bytes, request_json, error, created_at
		 FROM http_history ORDER BY created_at DESC LIMIT ?`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []HTTPHistoryRecord
	for rows.Next() {
		var r HTTPHistoryRecord
		if err := rows.Scan(&r.ID, &r.EnvID, &r.Method, &r.URL, &r.ResolvedURL, &r.StatusCode, &r.DurationMs, &r.ResponseBytes, &r.RequestJSON, &r.Error, &r.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if out == nil {
		out = []HTTPHistoryRecord{}
	}
	return out, rows.Err()
}

func (s *Store) ClearHTTPHistory() error {
	_, err := s.db.Exec(`DELETE FROM http_history`)
	return err
}
