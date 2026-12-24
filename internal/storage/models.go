package storage

import "time"

type Project struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	CreatedAt   time.Time `json:"created_at"`
}

type Environment struct {
	ID              string            `json:"id"`
	ProjectID       string            `json:"project_id"`
	Name            string            `json:"name"`
	Level           string            `json:"level"` // local | dev | test | staging | prod
	Color           string            `json:"color"`
	ReadOnlyDefault bool              `json:"read_only_default"`
	Variables       map[string]string `json:"variables"`
	CreatedAt       time.Time         `json:"created_at"`
}

type SSHTunnel struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Host         string    `json:"host"`
	Port         int       `json:"port"`
	Username     string    `json:"username"`
	AuthType     string    `json:"auth_type"` // password | key
	JumpTunnelID string    `json:"jump_tunnel_id,omitempty"`
	HasSecret    bool      `json:"has_secret"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

type SSHTunnelSecret struct {
	Password   string `json:"password,omitempty"`
	PrivateKey string `json:"private_key,omitempty"`
	Passphrase string `json:"passphrase,omitempty"`
}

type SSHTunnelInput struct {
	Name         string `json:"name"`
	Host         string `json:"host"`
	Port         int    `json:"port"`
	Username     string `json:"username"`
	AuthType     string `json:"auth_type"`
	JumpTunnelID string `json:"jump_tunnel_id"`
	Password     string `json:"password"`
	PrivateKey   string `json:"private_key"`
	Passphrase   string `json:"passphrase"`
}

// ConnectionConfig holds non-secret connection parameters serialized to JSON.
type ConnectionConfig struct {
	Host        string `json:"host,omitempty"`
	Port        int    `json:"port,omitempty"`
	Username    string `json:"username,omitempty"`
	Database    string `json:"database,omitempty"` // MySQL DB name or Redis DB index
	AuthType    string `json:"auth_type,omitempty"`    // password | key (for SSH)
	DefaultPath string `json:"default_path,omitempty"` // Default SFTP directory (for SSH)
	FilePath    string `json:"file_path,omitempty"`
	SSLMode       string `json:"ssl_mode,omitempty"`
	TLS           bool   `json:"tls,omitempty"`
	SkipTLSVerify bool   `json:"skip_tls_verify,omitempty"`
	Sentinel      bool   `json:"sentinel,omitempty"`
	MasterName    string `json:"master_name,omitempty"`
	SASLMechanism string `json:"sasl_mechanism,omitempty"` // Kafka: PLAIN | SCRAM-SHA-256 | SCRAM-SHA-512
	MgmtPort      int    `json:"mgmt_port,omitempty"`      // RabbitMQ Management HTTP port (default 15672)
	MgmtTLS       bool   `json:"mgmt_tls,omitempty"`       // RabbitMQ Management HTTPS
	ReadOnly      bool   `json:"read_only,omitempty"`
	Notes         string `json:"notes,omitempty"`

	JumpServerAssetID        string `json:"jumpserver_asset_id,omitempty"`
	JumpServerAssetName      string `json:"jumpserver_asset_name,omitempty"`
	JumpServerAccount        string `json:"jumpserver_account,omitempty"`
	JumpServerProtocol       string `json:"jumpserver_protocol,omitempty"`
	JumpServerTokenExpiresAt string `json:"jumpserver_token_expires_at,omitempty"`
	JumpServerTokenReusable  bool   `json:"jumpserver_token_reusable,omitempty"`
}

type ConnectionSecret struct {
	Password   string `json:"password,omitempty"`
	Token      string `json:"token,omitempty"`
	PrivateKey string `json:"private_key,omitempty"`
	Passphrase string `json:"passphrase,omitempty"`
}

type Connection struct {
	ID        string           `json:"id"`
	EnvID     string           `json:"env_id"`
	Type      string           `json:"type"` // mysql | redis | ssh | es | kafka | rabbitmq
	Name      string           `json:"name"`
	TunnelID  string           `json:"tunnel_id,omitempty"`
	Config    ConnectionConfig `json:"config"`
	HasSecret bool             `json:"has_secret"`
	CreatedAt time.Time        `json:"created_at"`
	UpdatedAt time.Time        `json:"updated_at"`
}

type ConnectionInput struct {
	EnvID              string           `json:"env_id"`
	Type               string           `json:"type"`
	Name               string           `json:"name"`
	TunnelID           string           `json:"tunnel_id"`
	Config             ConnectionConfig `json:"config"`
	Password           string           `json:"password"`
	Token              string           `json:"token"`
	PrivateKey         string           `json:"private_key"`
	Passphrase         string           `json:"passphrase"`
	SourceConnectionID string           `json:"source_connection_id,omitempty"`
}

type SavedQuery struct {
	ID           string    `json:"id"`
	ConnectionID string    `json:"connection_id"`
	Title        string    `json:"title"`
	Kind         string    `json:"kind"` // sql | redis | es_dsl | snippet
	Content      string    `json:"content"`
	UpdatedAt    time.Time `json:"updated_at"`
}

type AuditLog struct {
	ID           string    `json:"id"`
	EnvID        string    `json:"env_id"`
	ConnectionID string    `json:"connection_id"`
	Module       string    `json:"module"`
	Action       string    `json:"action"`
	Summary      string    `json:"summary"`
	Status       string    `json:"status"` // ok | blocked | error
	DurationMs   int64     `json:"duration_ms"`
	CreatedAt    time.Time `json:"created_at"`
}

type SchemaMemoryRecord struct {
	ConnectionID  string    `json:"connection_id"`
	SourceType    string    `json:"source_type"` // mysql | es
	SnapshotJSON  string    `json:"snapshot_json"`
	Notes         string    `json:"notes"`
	DBCount       int       `json:"db_count"`
	TableCount    int       `json:"table_count"`
	FieldCount    int       `json:"field_count"`
	KBInitialized bool      `json:"kb_initialized"`
	UpdatedAt     time.Time `json:"updated_at"`
}

type KBEntry struct {
	ID           string    `json:"id"`
	ConnectionID string    `json:"connection_id"`
	Category     string    `json:"category"` // relation | dict | sql_template | rule | doc
	Title        string    `json:"title"`
	Content      string    `json:"content"`
	Tags         string    `json:"tags"`
	Source       string    `json:"source"` // manual | auto_remember | import
	UpdatedAt    time.Time `json:"updated_at"`
}

type KBEntryInput struct {
	Category string `json:"category"`
	Title    string `json:"title"`
	Content  string `json:"content"`
	Tags     string `json:"tags"`
	Source   string `json:"source"`
}

type HTTPRequestRecord struct {
	ID          string    `json:"id"`
	Folder      string    `json:"folder"`
	Name        string    `json:"name"`
	Method      string    `json:"method"`
	URL         string    `json:"url"`
	ParamsJSON  string    `json:"params_json"`
	HeadersJSON string    `json:"headers_json"`
	AuthJSON    string    `json:"auth_json"`
	BodyType    string    `json:"body_type"` // none | json | raw | urlencoded | multipart
	Body        string    `json:"body"`
	OptionsJSON string    `json:"options_json"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type HTTPHistoryRecord struct {
	ID            string    `json:"id"`
	EnvID         string    `json:"env_id"`
	Method        string    `json:"method"`
	URL           string    `json:"url"`
	ResolvedURL   string    `json:"resolved_url"`
	StatusCode    int       `json:"status_code"`
	DurationMs    int64     `json:"duration_ms"`
	ResponseBytes int64     `json:"response_bytes"`
	RequestJSON   string    `json:"request_json"`
	Error         string    `json:"error,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
}
