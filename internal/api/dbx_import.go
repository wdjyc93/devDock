package api

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"devdock/internal/storage"

	"golang.org/x/crypto/pbkdf2"
	_ "modernc.org/sqlite"
)

const dbxEncryptedPBKDF2Iterations = 100_000

var (
	errDBXWrongPassphrase = errors.New("导出文件密码不正确")
	errDBXInvalidPayload  = errors.New("无法识别的 DBX 导出文件格式")
)

type dbxEncryptedPayload struct {
	Format  string `json:"format"`
	Version int    `json:"version"`
	Salt    string `json:"salt"`
	IV      string `json:"iv"`
	Data    string `json:"data"`
}

type dbxBundle struct {
	Connections    []dbxRawConnection    `json:"connections"`
	TunnelProfiles []dbxTransportLayer   `json:"tunnelProfiles"`
	Secrets        map[string]dbxSecrets `json:"-"` // connID -> secret values
}

type dbxSecrets struct {
	Values       map[string]string
	HasKeychain  bool
}

type dbxRawConnection struct {
	ID                     string              `json:"id"`
	Name                   string              `json:"name"`
	Note                   string              `json:"note"`
	DBType                 string              `json:"db_type"`
	Host                   string              `json:"host"`
	Port                   int                 `json:"port"`
	Username               string              `json:"username"`
	Password               string              `json:"password"`
	Database               string              `json:"database"`
	DefaultSchema          string              `json:"default_schema"`
	SSL                    bool                `json:"ssl"`
	ConnectionString       string              `json:"connection_string"`
	RedisConnectionMode    string              `json:"redis_connection_mode"`
	RedisSentinelMaster    string              `json:"redis_sentinel_master"`
	RedisSentinelNodes     string              `json:"redis_sentinel_nodes"`
	RedisSentinelPassword  string              `json:"redis_sentinel_password"`
	RedisSentinelTLS       bool                `json:"redis_sentinel_tls"`
	RedisClusterNodes      string              `json:"redis_cluster_nodes"`
	ReadOnly               bool                `json:"read_only"`
	IsProduction           bool                `json:"is_production"`
	TransportLayers        []dbxTransportLayer `json:"transport_layers"`
	ConnectionSecrets      map[string]string   `json:"connection_secrets"`
}

type dbxTransportLayer struct {
	ID            string `json:"id"`
	Type          string `json:"type"` // ssh | proxy | http_tunnel
	Name          string `json:"name"`
	ProfileID     string `json:"profile_id"`
	Enabled       *bool  `json:"enabled"`
	Host          string `json:"host"`
	Port          int    `json:"port"`
	User          string `json:"user"`
	Username      string `json:"username"`
	Password      string `json:"password"`
	KeyPath       string `json:"key_path"`
	KeyPassphrase string `json:"key_passphrase"`
	AuthMethod    string `json:"auth_method"`
	UseSSHAgent   bool   `json:"use_ssh_agent"`
}

type DBXTunnelPreview struct {
	SourceID      string `json:"source_id"`
	Name          string `json:"name"`
	Host          string `json:"host"`
	Port          int    `json:"port"`
	Username      string `json:"username"`
	AuthType      string `json:"auth_type"`
	HasSecret     bool   `json:"has_secret"`
	NeedsKeyInput bool   `json:"needs_key_input,omitempty"`
	ExistingID    string `json:"existing_id,omitempty"`
}

type DBXPreviewItem struct {
	SourceID       string            `json:"source_id"`
	SourceType     string            `json:"source_type"`
	Name           string            `json:"name"`
	MappedType     string            `json:"mapped_type,omitempty"`
	Host           string            `json:"host"`
	Port           int               `json:"port"`
	Username       string            `json:"username,omitempty"`
	Database       string            `json:"database,omitempty"`
	ReadOnly       bool              `json:"read_only,omitempty"`
	TLS            bool              `json:"tls,omitempty"`
	HasPassword    bool              `json:"has_password"`
	SecretLocked   bool              `json:"secret_locked,omitempty"`
	Supported      bool              `json:"supported"`
	SkipReason     string            `json:"skip_reason,omitempty"`
	Duplicate      bool              `json:"duplicate,omitempty"`
	ExistingID     string            `json:"existing_id,omitempty"`
	ExistingName   string            `json:"existing_name,omitempty"`
	Warnings       []string          `json:"warnings,omitempty"`
	Tunnel         *DBXTunnelPreview `json:"tunnel,omitempty"`
}

type dbxMappedEntry struct {
	Preview DBXPreviewItem
	Input   storage.ConnectionInput
	Tunnels []dbxResolvedSSHTunnel
}

type dbxResolvedSSHTunnel struct {
	SourceID      string
	Name          string
	Host          string
	Port          int
	Username      string
	AuthType      string
	Password      string
	Passphrase    string
	NeedsKeyInput bool
}

type dbxPreviewRequest struct {
	Source     string `json:"source"` // local | json
	DBPath     string `json:"db_path"`
	Content    string `json:"content"`
	Passphrase string `json:"passphrase"`
	EnvID      string `json:"env_id"`
}

type dbxImportRequest struct {
	Source            string   `json:"source"` // local | json
	DBPath            string   `json:"db_path"`
	Content           string   `json:"content"`
	Passphrase        string   `json:"passphrase"`
	EnvID             string   `json:"env_id"`
	SelectedIDs       []string `json:"selected_ids"`
	DuplicateStrategy string   `json:"duplicate_strategy"` // skip | overwrite
}

func (s *Server) handleDBXPreview(w http.ResponseWriter, r *http.Request) {
	var body dbxPreviewRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数无效")
		return
	}

	source := strings.ToLower(strings.TrimSpace(body.Source))
	if source == "" {
		source = "local"
	}

	var (
		bundle          dbxBundle
		detectedPath    string
		pathFound       bool
		encrypted       bool
		needsPassphrase bool
		err             error
	)

	switch source {
	case "local":
		detectedPath, pathFound = resolveDBXDBPath(body.DBPath)
		if !pathFound {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":                true,
				"source":            "local",
				"detected_path":     detectedPath,
				"found":             false,
				"items":             []DBXPreviewItem{},
				"supported_count":   0,
				"unsupported_count": 0,
			})
			return
		}
		bundle, err = loadDBXBundleFromSQLite(detectedPath)
		if err != nil {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("读取本机 DBX 数据库失败: %v", err))
			return
		}
	case "json":
		if strings.TrimSpace(body.Content) == "" {
			writeError(w, http.StatusBadRequest, "请上传或粘贴 dbx-connections.json 文件内容")
			return
		}
		bundle, encrypted, needsPassphrase, err = loadDBXBundleFromJSON(body.Content, body.Passphrase)
		if needsPassphrase {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":                true,
				"source":            "json",
				"encrypted":         true,
				"needs_passphrase":  true,
				"items":             []DBXPreviewItem{},
				"supported_count":   0,
				"unsupported_count": 0,
			})
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	default:
		writeError(w, http.StatusBadRequest, "不支持的导入来源，请使用 local 或 json")
		return
	}

	existingConns, _ := s.store.ListConnections(body.EnvID)
	existingTunnels, _ := s.store.ListTunnels()
	mapped := buildDBXMappedEntries(bundle, existingConns, existingTunnels)

	items := make([]DBXPreviewItem, 0, len(mapped))
	supportedCount := 0
	unsupportedCount := 0
	lockedSecretCount := 0
	for _, m := range mapped {
		items = append(items, m.Preview)
		if m.Preview.Supported {
			supportedCount++
			if m.Preview.SecretLocked && !m.Preview.HasPassword {
				lockedSecretCount++
			}
		} else {
			unsupportedCount++
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                  true,
		"source":              source,
		"detected_path":       detectedPath,
		"found":               source != "local" || pathFound,
		"encrypted":           encrypted,
		"needs_passphrase":    false,
		"items":               items,
		"supported_count":     supportedCount,
		"unsupported_count":   unsupportedCount,
		"locked_secret_count": lockedSecretCount,
	})
}

func (s *Server) handleDBXImport(w http.ResponseWriter, r *http.Request) {
	var body dbxImportRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数无效")
		return
	}
	if strings.TrimSpace(body.EnvID) == "" {
		writeError(w, http.StatusBadRequest, "请选择目标环境")
		return
	}

	envs, err := s.store.ListEnvironments("")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	envExists := false
	for _, e := range envs {
		if e.ID == body.EnvID {
			envExists = true
			break
		}
	}
	if !envExists {
		writeError(w, http.StatusBadRequest, "目标环境不存在")
		return
	}

	source := strings.ToLower(strings.TrimSpace(body.Source))
	if source == "" {
		source = "local"
	}

	var bundle dbxBundle
	switch source {
	case "local":
		detectedPath, found := resolveDBXDBPath(body.DBPath)
		if !found {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("未找到 DBX 本地数据库: %s", detectedPath))
			return
		}
		bundle, err = loadDBXBundleFromSQLite(detectedPath)
		if err != nil {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("读取本机 DBX 数据库失败: %v", err))
			return
		}
	case "json":
		var needsPassphrase bool
		bundle, _, needsPassphrase, err = loadDBXBundleFromJSON(body.Content, body.Passphrase)
		if needsPassphrase {
			writeError(w, http.StatusBadRequest, "该导出文件已加密，请输入解密密码")
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	default:
		writeError(w, http.StatusBadRequest, "不支持的导入来源")
		return
	}

	strategy := strings.ToLower(strings.TrimSpace(body.DuplicateStrategy))
	if strategy == "" {
		strategy = "skip"
	}

	selectedSet := make(map[string]bool, len(body.SelectedIDs))
	for _, id := range body.SelectedIDs {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			selectedSet[trimmed] = true
		}
	}

	existingConns, err := s.store.ListConnections(body.EnvID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	existingTunnels, err := s.store.ListTunnels()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	mapped := buildDBXMappedEntries(bundle, existingConns, existingTunnels)
	tunnelCache := make(map[string]string) // host|port|username -> tunnelID

	created := make([]storage.Connection, 0)
	updated := make([]storage.Connection, 0)
	skipped := make([]string, 0)
	tunnelsCreated := 0
	withoutPasswordCount := 0

	for _, entry := range mapped {
		if !entry.Preview.Supported {
			continue
		}
		if len(selectedSet) > 0 && !selectedSet[entry.Preview.SourceID] {
			continue
		}

		if entry.Preview.Duplicate && strategy == "skip" {
			skipped = append(skipped, entry.Preview.Name)
			continue
		}

		tunnelID := ""
		if len(entry.Tunnels) > 0 {
			resolvedID, createdNew, err := s.ensureDBXTunnelChain(entry.Tunnels, &existingTunnels, tunnelCache)
			if err != nil {
				writeError(w, http.StatusInternalServerError, fmt.Sprintf("创建 SSH 隧道失败 (%s): %v", entry.Preview.Name, err))
				return
			}
			tunnelID = resolvedID
			tunnelsCreated += createdNew
		}

		in := entry.Input
		in.EnvID = body.EnvID
		in.TunnelID = tunnelID

		if entry.Preview.Duplicate && strategy == "overwrite" && entry.Preview.ExistingID != "" {
			// Preserve existing password if imported entry has no plaintext password.
			up, err := s.store.UpdateConnection(entry.Preview.ExistingID, in)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			s.evictAllDrivers(entry.Preview.ExistingID)
			updated = append(updated, up)
			if !up.HasSecret {
				withoutPasswordCount++
			}
		} else {
			cr, err := s.store.CreateConnection(in)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			created = append(created, cr)
			if !cr.HasSecret {
				withoutPasswordCount++
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                     true,
		"created":                created,
		"updated":                updated,
		"skipped":                skipped,
		"tunnels_created":        tunnelsCreated,
		"without_password_count": withoutPasswordCount,
	})
}

func (s *Server) ensureDBXTunnelChain(
	hops []dbxResolvedSSHTunnel,
	existing *[]storage.SSHTunnel,
	cache map[string]string,
) (string, int, error) {
	jumpID := ""
	createdCount := 0
	for _, hop := range hops {
		key := tunnelDedupKey(hop.Host, hop.Port, hop.Username)
		if id, ok := cache[key]; ok {
			jumpID = id
			continue
		}
		if matchID := findExistingTunnelID(*existing, hop.Host, hop.Port, hop.Username); matchID != "" {
			cache[key] = matchID
			jumpID = matchID
			continue
		}
		name := strings.TrimSpace(hop.Name)
		if name == "" {
			name = fmt.Sprintf("DBX-%s@%s:%d", hop.Username, hop.Host, hop.Port)
		}
		created, err := s.store.CreateTunnel(storage.SSHTunnelInput{
			Name:         name,
			Host:         hop.Host,
			Port:         hop.Port,
			Username:     hop.Username,
			AuthType:     hop.AuthType,
			JumpTunnelID: jumpID,
			Password:     hop.Password,
			Passphrase:   hop.Passphrase,
		})
		if err != nil {
			return "", createdCount, err
		}
		*existing = append(*existing, created)
		cache[key] = created.ID
		jumpID = created.ID
		createdCount++
	}
	return jumpID, createdCount, nil
}

func resolveDBXDBPath(explicitPath string) (string, bool) {
	trimmed := strings.TrimSpace(explicitPath)
	if trimmed != "" {
		expanded := expandHomePath(trimmed)
		if info, err := os.Stat(expanded); err == nil && !info.IsDir() {
			return expanded, true
		}
		return expanded, false
	}

	var candidates []string
	if envDir := strings.TrimSpace(os.Getenv("DBX_DATA_DIR")); envDir != "" {
		candidates = append(candidates, filepath.Join(expandHomePath(envDir), "dbx.db"))
	}

	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		if home != "" {
			candidates = append(candidates, filepath.Join(home, "Library", "Application Support", "com.dbx.app", "dbx.db"))
		}
	case "windows":
		if appData := os.Getenv("APPDATA"); appData != "" {
			candidates = append(candidates, filepath.Join(appData, "com.dbx.app", "dbx.db"))
		}
		if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
			candidates = append(candidates, filepath.Join(cfgDir, "com.dbx.app", "dbx.db"))
		}
	default:
		if xdgData := os.Getenv("XDG_DATA_HOME"); xdgData != "" {
			candidates = append(candidates, filepath.Join(xdgData, "com.dbx.app", "dbx.db"))
		}
		if home != "" {
			candidates = append(candidates,
				filepath.Join(home, ".local", "share", "com.dbx.app", "dbx.db"),
				filepath.Join(home, ".config", "com.dbx.app", "dbx.db"),
			)
		}
	}

	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c, true
		}
	}
	if len(candidates) > 0 {
		return candidates[0], false
	}
	return "", false
}

func expandHomePath(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			if p == "~" {
				return home
			}
			return filepath.Join(home, p[2:])
		}
	}
	return p
}

// loadDBXBundleFromSQLite snapshots dbx.db (+ WAL/SHM sidecars when present) into
// an isolated temporary directory so it never locks or mutates a running DBX instance
// and never reads OS Keychain entries.
func loadDBXBundleFromSQLite(dbPath string) (dbxBundle, error) {
	tmpDir, err := os.MkdirTemp("", "devdock-dbx-scan-*")
	if err != nil {
		return dbxBundle{}, err
	}
	defer os.RemoveAll(tmpDir)

	tmpDB := filepath.Join(tmpDir, "dbx.db")
	if err := copyFileContents(dbPath, tmpDB); err != nil {
		return dbxBundle{}, err
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		sidecar := dbPath + suffix
		if info, err := os.Stat(sidecar); err == nil && !info.IsDir() {
			_ = copyFileContents(sidecar, tmpDB+suffix)
		}
	}

	db, err := sql.Open("sqlite", tmpDB)
	if err != nil {
		return dbxBundle{}, err
	}
	defer db.Close()

	var bundle dbxBundle
	bundle.Secrets = make(map[string]dbxSecrets)

	connRows, err := db.Query(`SELECT id, config_json FROM connections`)
	if err != nil {
		return dbxBundle{}, fmt.Errorf("未检测到有效的 DBX connections 表: %w", err)
	}
	for connRows.Next() {
		var id, cfgJSON string
		if err := connRows.Scan(&id, &cfgJSON); err != nil {
			connRows.Close()
			return dbxBundle{}, err
		}
		var raw dbxRawConnection
		if err := json.Unmarshal([]byte(cfgJSON), &raw); err != nil {
			continue
		}
		if raw.ID == "" {
			raw.ID = id
		}
		bundle.Connections = append(bundle.Connections, raw)
	}
	connRows.Close()

	if sqliteTableExists(db, "tunnel_profiles") {
		if tRows, err := db.Query(`SELECT id, config_json FROM tunnel_profiles`); err == nil {
			for tRows.Next() {
				var id, cfgJSON string
				if err := tRows.Scan(&id, &cfgJSON); err != nil {
					continue
				}
				var layer dbxTransportLayer
				if err := json.Unmarshal([]byte(cfgJSON), &layer); err != nil {
					continue
				}
				if layer.ID == "" {
					layer.ID = id
				}
				bundle.TunnelProfiles = append(bundle.TunnelProfiles, layer)
			}
			tRows.Close()
		}
	}

	if sqliteTableExists(db, "connection_secrets") {
		if sRows, err := db.Query(`SELECT connection_id, key, secret, COALESCE(secret_enc, '') FROM connection_secrets`); err == nil {
			for sRows.Next() {
				var connID, key, secret, secretEnc string
				if err := sRows.Scan(&connID, &key, &secret, &secretEnc); err != nil {
					continue
				}
				entry := bundle.Secrets[connID]
				if entry.Values == nil {
					entry.Values = make(map[string]string)
				}
				if secret != "" {
					entry.Values[key] = secret
				}
				if strings.HasPrefix(secretEnc, "dbxenc1.") {
					entry.HasKeychain = true
				}
				bundle.Secrets[connID] = entry
			}
			sRows.Close()
		}
	}

	return bundle, nil
}

func sqliteTableExists(db *sql.DB, name string) bool {
	var count int
	err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?`, name).Scan(&count)
	return err == nil && count > 0
}

func copyFileContents(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()

	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Close()
}

func loadDBXBundleFromJSON(rawContent, passphrase string) (bundle dbxBundle, encrypted bool, needsPassphrase bool, err error) {
	trimmed := strings.TrimSpace(strings.TrimPrefix(rawContent, "\uFEFF"))
	if trimmed == "" {
		return dbxBundle{}, false, false, errDBXInvalidPayload
	}

	var enc dbxEncryptedPayload
	if json.Unmarshal([]byte(trimmed), &enc) == nil && enc.Format == "dbx-encrypted" && enc.Version == 1 && enc.Salt != "" && enc.IV != "" && enc.Data != "" {
		if passphrase == "" {
			return dbxBundle{}, true, true, nil
		}
		decrypted, decErr := decryptDBXConfigPayload(enc, passphrase)
		if decErr != nil {
			return dbxBundle{}, true, false, decErr
		}
		parsed, parseErr := parseDBXPlainBundleJSON(decrypted)
		return parsed, true, false, parseErr
	}

	parsed, parseErr := parseDBXPlainBundleJSON([]byte(trimmed))
	return parsed, false, false, parseErr
}

func decryptDBXConfigPayload(payload dbxEncryptedPayload, passphrase string) ([]byte, error) {
	salt, err := base64.StdEncoding.DecodeString(strings.TrimSpace(payload.Salt))
	if err != nil {
		return nil, errDBXInvalidPayload
	}
	iv, err := base64.StdEncoding.DecodeString(strings.TrimSpace(payload.IV))
	if err != nil {
		return nil, errDBXInvalidPayload
	}
	ciphertext, err := base64.StdEncoding.DecodeString(strings.TrimSpace(payload.Data))
	if err != nil {
		return nil, errDBXInvalidPayload
	}

	key := pbkdf2.Key([]byte(passphrase), salt, dbxEncryptedPBKDF2Iterations, 32, sha256.New)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plaintext, err := gcm.Open(nil, iv, ciphertext, nil)
	if err != nil {
		return nil, errDBXWrongPassphrase
	}
	return plaintext, nil
}

func parseDBXPlainBundleJSON(data []byte) (dbxBundle, error) {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "[") {
		var conns []dbxRawConnection
		if err := json.Unmarshal(data, &conns); err != nil {
			return dbxBundle{}, errDBXInvalidPayload
		}
		return dbxBundle{Connections: conns}, nil
	}

	var probe map[string]json.RawMessage
	if err := json.Unmarshal(data, &probe); err != nil {
		return dbxBundle{}, errDBXInvalidPayload
	}
	if _, hasConns := probe["connections"]; !hasConns {
		return dbxBundle{}, errDBXInvalidPayload
	}

	var bundle dbxBundle
	if err := json.Unmarshal(data, &bundle); err != nil {
		return dbxBundle{}, errDBXInvalidPayload
	}
	return bundle, nil
}

func buildDBXMappedEntries(
	bundle dbxBundle,
	existingConns []storage.Connection,
	existingTunnels []storage.SSHTunnel,
) []dbxMappedEntry {
	profileMap := make(map[string]dbxTransportLayer, len(bundle.TunnelProfiles))
	for _, p := range bundle.TunnelProfiles {
		if p.ID != "" {
			profileMap[p.ID] = p
		}
	}

	out := make([]dbxMappedEntry, 0, len(bundle.Connections))
	for idx, raw := range bundle.Connections {
		sourceID := strings.TrimSpace(raw.ID)
		if sourceID == "" {
			sourceID = fmt.Sprintf("dbx-row-%d", idx)
		}

		mappedType, defaultPort, typeNote, supported := mapDBXType(raw.DBType)
		host, port, hostTLS := normalizeDBXHostPort(raw, mappedType, defaultPort)

		name := strings.TrimSpace(raw.Name)
		if name == "" {
			if host != "" {
				name = fmt.Sprintf("%s (%s:%d)", mappedTypeOrRaw(mappedType, raw.DBType), host, port)
			} else {
				name = fmt.Sprintf("DBX-%d", idx+1)
			}
		}

		if !supported {
			out = append(out, dbxMappedEntry{
				Preview: DBXPreviewItem{
					SourceID:   sourceID,
					SourceType: raw.DBType,
					Name:       name,
					Host:       host,
					Port:       port,
					Username:   raw.Username,
					Database:   raw.Database,
					Supported:  false,
					SkipReason: fmt.Sprintf("DevDock 暂不支持数据源类型 %s", strings.TrimSpace(raw.DBType)),
				},
			})
			continue
		}

		secretRec := bundle.Secrets[raw.ID]
		password := resolveDBXSecret(raw, secretRec, "password")
		if password == "" {
			password = raw.Password
		}
		if password == "" && raw.RedisSentinelPassword != "" {
			password = raw.RedisSentinelPassword
		}
		secretLocked := secretRec.HasKeychain && password == ""

		warnings := make([]string, 0)
		if typeNote != "" {
			warnings = append(warnings, typeNote)
		}
		if secretLocked {
			warnings = append(warnings, "密码保存在 DBX 系统钥匙串中，导入后请手动补充密码，或从 DBX 导出加密 JSON 导入")
		}

		hops, tunnelWarnings := resolveDBXSSHTunnels(raw.TransportLayers, profileMap, secretRec)
		warnings = append(warnings, tunnelWarnings...)

		var tunnelPreview *DBXTunnelPreview
		if len(hops) > 0 {
			primary := hops[len(hops)-1]
			tunnelPreview = &DBXTunnelPreview{
				SourceID:      primary.SourceID,
				Name:          primary.Name,
				Host:          primary.Host,
				Port:          primary.Port,
				Username:      primary.Username,
				AuthType:      primary.AuthType,
				HasSecret:     primary.Password != "" || primary.Passphrase != "",
				NeedsKeyInput: primary.NeedsKeyInput,
				ExistingID:    findExistingTunnelID(existingTunnels, primary.Host, primary.Port, primary.Username),
			}
		}

		notes := strings.TrimSpace(raw.Note)
		if notes == "" {
			notes = fmt.Sprintf("从 DBX 导入 (%s)", raw.DBType)
		} else {
			notes = notes + fmt.Sprintf("\n[从 DBX 导入: %s]", raw.DBType)
		}

		dbName := strings.TrimSpace(raw.Database)
		if dbName == "" && strings.TrimSpace(raw.DefaultSchema) != "" {
			dbName = strings.TrimSpace(raw.DefaultSchema)
		}

		cfg := storage.ConnectionConfig{
			Host:          host,
			Port:          port,
			Username:      strings.TrimSpace(raw.Username),
			Database:      dbName,
			TLS:           raw.SSL || hostTLS,
			SkipTLSVerify: raw.SSL || hostTLS,
			ReadOnly:      raw.ReadOnly || raw.IsProduction,
			Notes:         notes,
		}
		if mappedType == "redis" && strings.EqualFold(raw.RedisConnectionMode, "sentinel") {
			cfg.Sentinel = true
			cfg.MasterName = strings.TrimSpace(raw.RedisSentinelMaster)
			if raw.RedisSentinelTLS {
				cfg.TLS = true
				cfg.SkipTLSVerify = true
			}
		}
		if mappedType == "rabbitmq" {
			cfg.MgmtPort = 15672
		}
		if mappedType == "ssh" {
			cfg.AuthType = "password"
		}

		dup := findDuplicateConnection(existingConns, mappedType, name, host, port, cfg.Username, dbName)
		preview := DBXPreviewItem{
			SourceID:     sourceID,
			SourceType:   raw.DBType,
			Name:         name,
			MappedType:   mappedType,
			Host:         host,
			Port:         port,
			Username:     cfg.Username,
			Database:     dbName,
			ReadOnly:     cfg.ReadOnly,
			TLS:          cfg.TLS,
			HasPassword:  password != "",
			SecretLocked: secretLocked,
			Supported:    true,
			Warnings:     warnings,
			Tunnel:       tunnelPreview,
		}
		if dup != nil {
			preview.Duplicate = true
			preview.ExistingID = dup.ID
			preview.ExistingName = dup.Name
		}

		out = append(out, dbxMappedEntry{
			Preview: preview,
			Input: storage.ConnectionInput{
				Type:     mappedType,
				Name:     name,
				Config:   cfg,
				Password: password,
			},
			Tunnels: hops,
		})
	}

	return out
}

func mapDBXType(raw string) (mapped string, defaultPort int, note string, supported bool) {
	t := strings.ToLower(strings.TrimSpace(raw))
	switch t {
	case "mysql":
		return "mysql", 3306, "", true
	case "mariadb", "tidb", "doris", "starrocks", "oceanbase", "oceanbase-mysql", "polardb-mysql", "greatdb":
		return "mysql", 3306, fmt.Sprintf("原 DBX 类型 %s 将按 MySQL 兼容协议导入", raw), true
	case "redis":
		return "redis", 6379, "", true
	case "elasticsearch", "es", "opensearch", "easysearch":
		return "es", 9200, "", true
	case "kafka":
		return "kafka", 9092, "", true
	case "rabbitmq":
		return "rabbitmq", 5672, "", true
	case "ssh", "sftp":
		return "ssh", 22, "", true
	default:
		return "", 0, "", false
	}
}

func mappedTypeOrRaw(mapped, raw string) string {
	if mapped != "" {
		return mapped
	}
	return raw
}

func normalizeDBXHostPort(raw dbxRawConnection, mappedType string, defaultPort int) (string, int, bool) {
	host := strings.TrimSpace(raw.Host)
	port := raw.Port
	useTLS := false

	if host == "" && mappedType == "redis" {
		nodeList := strings.TrimSpace(raw.RedisSentinelNodes)
		if nodeList == "" {
			nodeList = strings.TrimSpace(raw.RedisClusterNodes)
		}
		if nodeList != "" {
			firstNode := strings.TrimSpace(strings.Split(nodeList, ",")[0])
			host = firstNode
		}
	}

	if host == "" && strings.TrimSpace(raw.ConnectionString) != "" {
		if u, err := url.Parse(strings.TrimSpace(raw.ConnectionString)); err == nil && u.Hostname() != "" {
			host = u.Hostname()
			if u.Scheme == "https" || u.Scheme == "rediss" {
				useTLS = true
			}
			if port == 0 && u.Port() != "" {
				if p, convErr := strconv.Atoi(u.Port()); convErr == nil && p > 0 {
					port = p
				}
			}
		}
	}

	if strings.HasPrefix(strings.ToLower(host), "https://") || strings.HasPrefix(strings.ToLower(host), "http://") {
		if u, err := url.Parse(host); err == nil && u.Hostname() != "" {
			if strings.EqualFold(u.Scheme, "https") {
				useTLS = true
			}
			if port == 0 && u.Port() != "" {
				if p, convErr := strconv.Atoi(u.Port()); convErr == nil && p > 0 {
					port = p
				}
			}
			host = u.Hostname()
		}
	} else if idx := strings.LastIndex(host, ":"); idx > 0 && !strings.Contains(host, "]") {
		if p, convErr := strconv.Atoi(host[idx+1:]); convErr == nil && p > 0 {
			if port == 0 {
				port = p
			}
			host = host[:idx]
		}
	}

	if port <= 0 {
		port = defaultPort
	}
	return host, port, useTLS
}

func resolveDBXSecret(raw dbxRawConnection, sec dbxSecrets, key string) string {
	if raw.ConnectionSecrets != nil {
		if v := raw.ConnectionSecrets[key]; v != "" {
			return v
		}
	}
	if sec.Values != nil {
		if v := sec.Values[key]; v != "" {
			return v
		}
	}
	return ""
}

func resolveDBXSSHTunnels(
	layers []dbxTransportLayer,
	profileMap map[string]dbxTransportLayer,
	sec dbxSecrets,
) ([]dbxResolvedSSHTunnel, []string) {
	var hops []dbxResolvedSSHTunnel
	var warnings []string
	ignoredProxy := false

	for _, layer := range layers {
		if layer.Enabled != nil && !*layer.Enabled {
			continue
		}
		resolved := layer
		if layer.ProfileID != "" {
			if prof, ok := profileMap[layer.ProfileID]; ok {
				resolved = prof
				if resolved.Name == "" {
					resolved.Name = layer.Name
				}
			}
		}

		layerType := strings.ToLower(strings.TrimSpace(resolved.Type))
		if layerType != "ssh" {
			if layerType == "proxy" || layerType == "http_tunnel" {
				ignoredProxy = true
			}
			continue
		}

		host := strings.TrimSpace(resolved.Host)
		if host == "" {
			continue
		}
		port := resolved.Port
		if port <= 0 {
			port = 22
		}
		username := strings.TrimSpace(resolved.User)
		if username == "" {
			username = strings.TrimSpace(resolved.Username)
		}
		if username == "" {
			username = "root"
		}

		authMethod := strings.ToLower(strings.TrimSpace(resolved.AuthMethod))
		authType := "password"
		needsKeyInput := false
		if authMethod == "key" || authMethod == "private_key" || strings.TrimSpace(resolved.KeyPath) != "" || resolved.UseSSHAgent {
			authType = "key"
			needsKeyInput = true
		}

		password := resolved.Password
		if password == "" && resolved.ID != "" && sec.Values != nil {
			password = sec.Values["transport:"+resolved.ID+":password"]
		}
		passphrase := resolved.KeyPassphrase
		if passphrase == "" && resolved.ID != "" && sec.Values != nil {
			passphrase = sec.Values["transport:"+resolved.ID+":key_passphrase"]
		}

		name := strings.TrimSpace(resolved.Name)
		if name == "" {
			name = fmt.Sprintf("%s@%s:%d", username, host, port)
		}
		if needsKeyInput {
			warnings = append(warnings, fmt.Sprintf("SSH 隧道 %s 原配置为密钥路径/Agent，导入后请在「SSH 隧道」补充私钥内容", name))
		}

		hops = append(hops, dbxResolvedSSHTunnel{
			SourceID:      resolved.ID,
			Name:          name,
			Host:          host,
			Port:          port,
			Username:      username,
			AuthType:      authType,
			Password:      password,
			Passphrase:    passphrase,
			NeedsKeyInput: needsKeyInput,
		})
	}

	if ignoredProxy {
		warnings = append(warnings, "原 DBX 连接包含 SOCKS/HTTP 代理隧道，DevDock 暂仅支持 SSH 跳板机隧道，已忽略代理层")
	}

	return hops, warnings
}

func tunnelDedupKey(host string, port int, username string) string {
	if port <= 0 {
		port = 22
	}
	return fmt.Sprintf("%s|%d|%s", strings.ToLower(strings.TrimSpace(host)), port, strings.TrimSpace(username))
}

func findExistingTunnelID(tunnels []storage.SSHTunnel, host string, port int, username string) string {
	target := tunnelDedupKey(host, port, username)
	for _, t := range tunnels {
		if tunnelDedupKey(t.Host, t.Port, t.Username) == target {
			return t.ID
		}
	}
	return ""
}

func findDuplicateConnection(
	existing []storage.Connection,
	mappedType, name, host string,
	port int,
	username, database string,
) *storage.Connection {
	for i := range existing {
		c := &existing[i]
		if !strings.EqualFold(c.Type, mappedType) {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(c.Name), strings.TrimSpace(name)) {
			return c
		}
		if strings.EqualFold(strings.TrimSpace(c.Config.Host), strings.TrimSpace(host)) &&
			c.Config.Port == port &&
			strings.EqualFold(strings.TrimSpace(c.Config.Username), strings.TrimSpace(username)) &&
			strings.EqualFold(strings.TrimSpace(c.Config.Database), strings.TrimSpace(database)) {
			return c
		}
	}
	return nil
}
