export interface Project {
  id: string;
  name: string;
  description: string;
  created_at: string;
}

export type EnvLevel = 'local' | 'dev' | 'test' | 'staging' | 'prod';

export interface Environment {
  id: string;
  project_id: string;
  name: string;
  level: EnvLevel;
  color: string;
  read_only_default: boolean;
  variables: Record<string, string>;
  created_at: string;
}

export interface SSHTunnel {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: 'password' | 'key';
  jump_tunnel_id?: string;
  has_secret: boolean;
  created_at: string;
  updated_at: string;
}

export interface TunnelStatus {
  tunnel_id: string;
  name: string;
  address: string;
  connected: boolean;
  connected_at: string;
  last_used_at: string;
  ref_count: number;
}

export type ConnectionType =
  | 'mysql'
  | 'redis'
  | 'es'
  | 'ssh'
  | 'kafka'
  | 'rabbitmq';

export interface ConnectionConfig {
  host?: string;
  port?: number;
  username?: string;
  database?: string;
  auth_type?: 'password' | 'key';
  default_path?: string;
  file_path?: string;
  ssl_mode?: string;
  tls?: boolean;
  skip_tls_verify?: boolean;
  sentinel?: boolean;
  master_name?: string;
  sasl_mechanism?: string;
  mgmt_port?: number;
  mgmt_tls?: boolean;
  read_only?: boolean;
  notes?: string;
  jumpserver_asset_id?: string;
  jumpserver_asset_name?: string;
  jumpserver_account?: string;
  jumpserver_protocol?: string;
  jumpserver_token_expires_at?: string;
  jumpserver_token_reusable?: boolean;
}

export interface SFTPEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  mode: string;
  mod_time: string;
}

export interface SFTPListResult {
  path: string;
  entries: SFTPEntry[];
}

export interface Connection {
  id: string;
  env_id: string;
  type: ConnectionType;
  name: string;
  tunnel_id?: string;
  config: ConnectionConfig;
  has_secret: boolean;
  created_at: string;
  updated_at: string;
}

export interface BootstrapPayload {
  version: string;
  data_dir: string;
  projects: Project[];
  environments: Environment[];
  connections: Connection[];
  tunnels: SSHTunnel[];
  active_tunnels: TunnelStatus[];
}

export interface GuardDecision {
  action: 'allow' | 'require_confirm' | 'block';
  risk: 'safe' | 'write' | 'dangerous';
  reason?: string;
  read_only: boolean;
}

export interface SQLTableInfo {
  name: string;
  type: 'TABLE' | 'VIEW';
  engine?: string;
  rows?: number;
  comment?: string;
}

export interface SQLColumnInfo {
  name: string;
  data_type: string;
  nullable: boolean;
  primary_key: boolean;
  default_val?: string;
  comment?: string;
}

export interface SQLTableSchema {
  table: string;
  type?: 'TABLE' | 'VIEW';
  columns: SQLColumnInfo[];
  ddl: string;
}

export interface SQLRoutineInfo {
  name: string;
  type: 'FUNCTION' | 'PROCEDURE';
  data_type?: string;
  definition?: string;
}

export interface SavedQuery {
  id: string;
  connection_id: string;
  title: string;
  kind: string;
  content: string;
  updated_at: string;
}

export interface SQLExecResult {
  is_query: boolean;
  columns: string[];
  column_types: string[];
  rows: Record<string, unknown>[];
  affected_rows: number;
  statement_count?: number;
  duration_ms: number;
  truncated: boolean;
}

export interface SQLExportCSVResult {
  filename: string;
  download_url: string;
  row_count: number;
  truncated: boolean;
  max_rows: number;
  size_bytes: number;
  duration_ms: number;
}

export type SQLExportPhase =
  | 'connecting'
  | 'renewing'
  | 'querying'
  | 'streaming'
  | 'finalizing';

export interface SQLExportProgressEvent {
  phase: SQLExportPhase;
  row_count: number;
  bytes: number;
  max_rows: number;
  elapsed_ms: number;
  jumpserver_refreshed?: boolean;
}

export interface SQLSubTab {
  id: string;
  title: string;
  kind: 'query' | 'preview';
  sql: string;
  savedQueryId?: string | null;
  savedQueryTitle?: string;
  tableName?: string;
}

export interface SQLHistoryEntry {
  id: string;
  sql: string;
  database: string;
  executedAt: number;
  durationMs: number;
  rowCount?: number;
  affectedRows?: number;
  isQuery: boolean;
  ok: boolean;
  error?: string;
  starred?: boolean;
}

export interface SQLWorkspaceState {
  connection_id: string;
  exists: boolean;
  active_db: string;
  active_tab_id: string;
  sub_tabs: SQLSubTab[];
  history: SQLHistoryEntry[];
  updated_at?: string;
}

export interface SQLWorkspaceStatePatch {
  active_db?: string;
  active_tab_id?: string;
  sub_tabs?: SQLSubTab[];
  history?: SQLHistoryEntry[];
  merge_history?: SQLHistoryEntry[];
}

export interface RedisKeySummary {
  key: string;
  type: string;
  ttl: number;
}

export interface RedisScanResult {
  cursor: number;
  keys: RedisKeySummary[];
  db_size: number;
}

export interface RedisZSetMember {
  member: string;
  score: number;
}

export interface RedisKeyDetail {
  key: string;
  type: string;
  ttl: number;
  length: number;
  string?: string;
  hash?: Record<string, string>;
  list?: string[];
  set?: string[];
  zset?: RedisZSetMember[];
}

export interface RedisInfoSummary {
  version: string;
  mode: string;
  uptime_seconds: number;
  connected_clients: number;
  used_memory_human: string;
  ops_per_sec: number;
  hit_rate: number;
  keyspaces: Record<string, number>;
}

export interface AuditLog {
  id: string;
  env_id: string;
  connection_id: string;
  module: string;
  action: string;
  summary: string;
  status: 'ok' | 'blocked' | 'error';
  duration_ms: number;
  created_at: string;
}

export type PrimarySection =
  | 'hub'
  | 'sql'
  | 'redis'
  | 'es'
  | 'ssh'
  | 'mq'
  | 'http'
  | 'editor'
  | 'diary'
  | 'devtools'
  | 'tunnels'
  | 'audit';

export interface ESIndexInfo {
  index: string;
  health: string;
  status: string;
  uuid?: string;
  pri: number;
  rep: number;
  docs_count: number;
  docs_deleted: number;
  store_size_bytes: number;
  is_system: boolean;
}

export interface ESClusterOverview {
  distribution: 'elasticsearch' | 'opensearch';
  cluster_name: string;
  version: string;
  status: string;
  number_of_nodes: number;
  active_primary_shards: number;
  active_shards: number;
  unassigned_shards: number;
  indices: ESIndexInfo[];
}

export interface ESFieldInfo {
  path: string;
  type: string;
}

export interface ESMappingResult {
  index: string;
  fields: ESFieldInfo[];
  raw_mapping: unknown;
  raw_settings?: unknown;
}

export interface ESHitItem {
  _index: string;
  _id: string;
  _score?: number;
  _source?: Record<string, unknown>;
}

export interface ESExecuteResult {
  status_code: number;
  duration_ms: number;
  method: string;
  path: string;
  is_json: boolean;
  formatted: string;
  took_ms?: number;
  timed_out?: boolean;
  hits_total?: number;
  hits_relation?: string;
  hits?: ESHitItem[];
  truncated?: boolean;
  error_reason?: string;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  can_self_update?: boolean;
  force_update?: boolean;
  release_url: string;
  download_url: string;
  asset_name?: string;
  notes?: string;
  published_at?: string;
}

export interface UpdateStatus {
  state: 'idle' | 'downloading' | 'ready' | 'installing' | 'restarting' | 'error';
  version?: string;
  asset_name?: string;
  downloaded: number;
  total: number;
  percent: number;
  message?: string;
  error?: string;
}

export interface ShortcutEntry {
  exists: boolean;
  path?: string;
  target_path?: string;
  matches_current: boolean;
}

export interface ShortcutsStatus {
  supported: boolean;
  executable_path?: string;
  desktop: ShortcutEntry;
  start_menu: ShortcutEntry;
}

export interface WorkspaceTab {
  id: string;
  title: string;
  kind: 'hub' | 'sql' | 'redis' | 'es' | 'ssh' | 'kafka' | 'rabbitmq' | 'http' | 'editor' | 'diary' | 'devtools' | 'tunnels' | 'audit';
  connectionId?: string;
  tunnelId?: string;
  toolId?: string;
  initialPayload?: string;
}

export type HTTPMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
export type HTTPBodyType = 'none' | 'json' | 'raw' | 'urlencoded' | 'multipart';
export type HTTPAuthType = 'none' | 'bearer' | 'basic' | 'apikey';

export interface HTTPKeyValue {
  key: string;
  value: string;
  description?: string;
  enabled: boolean;
}

export interface HTTPAuthConfig {
  type: HTTPAuthType;
  token?: string;
  username?: string;
  password?: string;
  key?: string;
  value?: string;
  in?: 'header' | 'query';
}

export interface HTTPRequestOptions {
  timeout_ms?: number;
  follow_redirects?: boolean;
  skip_tls_verify?: boolean;
}

export interface HTTPExecutePayload {
  env_id?: string;
  method: HTTPMethod;
  url: string;
  params?: HTTPKeyValue[];
  headers?: HTTPKeyValue[];
  auth?: HTTPAuthConfig;
  body_type?: HTTPBodyType;
  body?: string;
  form_fields?: HTTPKeyValue[];
  raw_type?: string;
  options?: HTTPRequestOptions;
  confirmed?: boolean;
}

export interface HTTPResponseCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: string;
  http_only?: boolean;
  secure?: boolean;
}

export interface HTTPExecuteResult {
  status_code: number;
  status_text: string;
  duration_ms: number;
  ttfb_ms: number;
  size_bytes: number;
  resolved_url: string;
  missing_vars?: string[];
  headers: HTTPKeyValue[];
  cookies: HTTPResponseCookie[];
  content_type: string;
  body: string;
  is_binary: boolean;
  truncated: boolean;
  request_headers: HTTPKeyValue[];
}

export interface HTTPSavedRequest {
  id: string;
  folder: string;
  name: string;
  method: HTTPMethod;
  url: string;
  params_json: string;
  headers_json: string;
  auth_json: string;
  body_type: HTTPBodyType;
  body: string;
  options_json: string;
  updated_at: string;
}

export interface HTTPHistoryRecord {
  id: string;
  env_id: string;
  method: HTTPMethod;
  url: string;
  resolved_url: string;
  status_code: number;
  duration_ms: number;
  response_bytes: number;
  request_json: string;
  error?: string;
  created_at: string;
}

export type AIProviderId = 'auto' | 'agy' | 'claude' | 'codex' | 'gemini' | 'ollama';

export interface AIProviderInfo {
  id: Exclude<AIProviderId, 'auto'>;
  name: string;
  binary: string;
  binary_path?: string;
  available: boolean;
  version?: string;
  priority: number;
  models?: string[];
  note?: string;
}

export interface AIChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AIImageAttachment {
  id: string;
  name: string;
  mime_type: string;
  data: string;
  thumb_url?: string;
}

export interface AIContextPayload {
  source: 'sql' | 'es' | 'redis' | 'ssh' | 'editor' | 'diary' | 'general';
  label: string;
  text: string;
  resolveFullText?: () => string;
  applyLabel?: string;
  connectionId?: string;
  activeTarget?: string;
  workspaceRoot?: string;
  bucketKey?: string;
}

export type AIKBCategory = 'relation' | 'dict' | 'sql_template' | 'rule' | 'doc';

export interface AIKBEntry {
  id: string;
  connection_id: string;
  category: AIKBCategory;
  title: string;
  content: string;
  tags: string;
  source: 'manual' | 'auto_remember' | 'auto_schema' | 'auto_learned' | 'import';
  updated_at: string;
}

export interface AISchemaMemorySummary {
  exists: boolean;
  connection_id?: string;
  source_type?: string;
  notes?: string;
  db_count?: number;
  table_count?: number;
  field_count?: number;
  kb_count?: number;
  updated_at?: string;
  items?: string[];
}

export interface AIPendingRequest {
  task: string;
  prompt: string;
  context?: AIContextPayload;
  autoSend?: boolean;
}

export interface ParsedConnectionPayload {
  type: ConnectionType;
  name?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  database?: string;
  tls?: boolean;
}

export interface JumpServerConfigSummary {
  configured: boolean;
  base_url: string;
  default_env_id?: string;
  skip_tls_verify?: boolean;
  proxy_url?: string;
  prefer_reusable?: boolean;
  key_id_masked?: string;
  has_secret?: boolean;
}

export interface JumpServerAssetAccount {
  id: string;
  name: string;
  username: string;
  alias?: string;
  has_secret?: boolean;
}

export interface JumpServerAsset {
  id: string;
  name: string;
  address: string;
  category: string;
  type: string;
  devdock_type: ConnectionType;
  protocol: string;
  port: number;
  db_name?: string;
  accounts: JumpServerAssetAccount[];
  comment?: string;
}

export interface LocalFSEntry {
  name: string;
  path: string;
  rel_path: string;
  is_dir: boolean;
  size: number;
  mod_time: string;
}

export interface LocalFSQuickDir {
  name: string;
  path: string;
}

export interface LocalFSReadResult {
  path: string;
  name: string;
  size: number;
  mod_time: string;
  is_image: boolean;
  is_pdf?: boolean;
  is_binary: boolean;
  mime_type?: string;
  content: string;
}

export interface KafkaBrokerInfo {
  node_id: number;
  host: string;
  port: number;
  rack?: string;
}

export interface KafkaTopicSummary {
  name: string;
  partitions: number;
  internal: boolean;
  total_messages: number;
}

export interface KafkaConsumerGroupSummary {
  group: string;
  state: string;
  protocol_type?: string;
  coordinator: number;
}

export interface KafkaOverview {
  cluster_id: string;
  controller_id: number;
  brokers: KafkaBrokerInfo[];
  topics: KafkaTopicSummary[];
  consumer_groups: KafkaConsumerGroupSummary[];
}

export interface KafkaPartitionDetail {
  partition: number;
  leader: number;
  replicas: number[];
  isr: number[];
  start_offset: number;
  end_offset: number;
  message_count: number;
}

export interface KafkaGroupPartitionLag {
  group: string;
  state: string;
  partition: number;
  committed_offset: number;
  end_offset: number;
  lag: number;
}

export interface KafkaTopicConfigItem {
  key: string;
  value: string;
  source?: string;
}

export interface KafkaTopicDetail {
  topic: string;
  internal: boolean;
  partitions: KafkaPartitionDetail[];
  group_lags: KafkaGroupPartitionLag[];
  total_lag: number;
  total_messages: number;
  configs?: KafkaTopicConfigItem[];
}

export interface KafkaGroupTopicLag {
  topic: string;
  partition: number;
  committed_offset: number;
  end_offset: number;
  lag: number;
}

export interface KafkaGroupMemberInfo {
  member_id: string;
  client_id: string;
  client_host: string;
}

export interface KafkaConsumerGroupDetail {
  group: string;
  state: string;
  protocol_type?: string;
  protocol?: string;
  coordinator: number;
  members: KafkaGroupMemberInfo[];
  offsets: KafkaGroupTopicLag[];
  total_lag: number;
}

export interface KafkaRecordHeader {
  key: string;
  value: string;
}

export interface KafkaMessageRecord {
  topic: string;
  partition: number;
  offset: number;
  timestamp: string;
  key: string;
  value: string;
  is_binary?: boolean;
  headers?: KafkaRecordHeader[];
  size_bytes: number;
}

export interface KafkaPeekResult {
  topic: string;
  messages: KafkaMessageRecord[];
  scanned: number;
  duration_ms: number;
}

export interface KafkaProduceResult {
  topic: string;
  partition: number;
  offset: number;
  timestamp: string;
}

export interface RabbitMQExchangeInfo {
  name: string;
  vhost: string;
  type: string;
  durable: boolean;
  auto_delete: boolean;
  internal: boolean;
  arguments?: Record<string, unknown>;
}

export interface RabbitMQQueueInfo {
  name: string;
  vhost: string;
  state: string;
  durable: boolean;
  auto_delete: boolean;
  exclusive: boolean;
  messages: number;
  messages_ready: number;
  messages_unacknowledged: number;
  consumers: number;
  memory: number;
  publish_rate: number;
  deliver_rate: number;
}

export interface RabbitMQBindingInfo {
  source: string;
  vhost: string;
  destination: string;
  destination_type: string;
  routing_key: string;
  arguments?: Record<string, unknown>;
}

export interface RabbitMQOverview {
  cluster_name: string;
  version: string;
  erlang_version?: string;
  mgmt_available: boolean;
  mgmt_note?: string;
  vhosts: string[];
  active_vhost: string;
  totals: {
    messages: number;
    messages_ready: number;
    messages_unacknowledged: number;
    queues: number;
    exchanges: number;
    consumers: number;
    connections: number;
  };
  exchanges: RabbitMQExchangeInfo[];
  queues: RabbitMQQueueInfo[];
  bindings: RabbitMQBindingInfo[];
}

export interface RabbitMQPeekMessage {
  index: number;
  exchange: string;
  routing_key: string;
  redelivered: boolean;
  delivery_mode: number;
  content_type?: string;
  correlation_id?: string;
  message_id?: string;
  reply_to?: string;
  timestamp?: string;
  headers?: Record<string, unknown>;
  payload: string;
  is_binary?: boolean;
  size_bytes: number;
}

export interface RabbitMQPeekResult {
  queue: string;
  vhost: string;
  messages: RabbitMQPeekMessage[];
  remaining_count: number;
  duration_ms: number;
}

export interface DBXTunnelPreview {
  source_id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: string;
  has_secret: boolean;
  needs_key_input?: boolean;
  existing_id?: string;
}

export interface DBXPreviewItem {
  source_id: string;
  source_type: string;
  name: string;
  mapped_type?: ConnectionType;
  host: string;
  port: number;
  username?: string;
  database?: string;
  read_only?: boolean;
  tls?: boolean;
  has_password: boolean;
  secret_locked?: boolean;
  supported: boolean;
  skip_reason?: string;
  duplicate?: boolean;
  existing_id?: string;
  existing_name?: string;
  warnings?: string[];
  tunnel?: DBXTunnelPreview;
}

export interface DBXPreviewResult {
  ok: boolean;
  source: 'local' | 'json';
  detected_path?: string;
  found?: boolean;
  encrypted?: boolean;
  needs_passphrase?: boolean;
  items: DBXPreviewItem[];
  supported_count: number;
  unsupported_count: number;
  locked_secret_count?: number;
}

export interface DBXImportResult {
  ok: boolean;
  created: Connection[];
  updated: Connection[];
  skipped: string[];
  tunnels_created: number;
  without_password_count: number;
}

// --- Diary Module Types ---

export type DiaryScopeType = 'daily' | 'weekly' | 'monthly';

export interface DiaryEntry {
  id: string;
  scope_type: DiaryScopeType;
  scope_key: string;
  entry_date: string;
  title: string;
  content: string;
  is_private: boolean;
  locked: boolean;
  mood: string;
  weather: string;
  project_id: string;
  pinned: boolean;
  tags: string[];
  word_count: number;
  todo_total: number;
  todo_done: number;
  created_at: string;
  updated_at: string;
}

export interface DiaryEntrySummary {
  id: string;
  scope_type: DiaryScopeType;
  scope_key: string;
  entry_date: string;
  title: string;
  excerpt: string;
  is_private: boolean;
  locked: boolean;
  mood: string;
  weather: string;
  project_id: string;
  pinned: boolean;
  tags: string[];
  word_count: number;
  todo_total: number;
  todo_done: number;
  moment_count: number;
  created_at: string;
  updated_at: string;
}

export interface DiaryMoment {
  id: string;
  entry_date: string;
  content: string;
  tags: string[];
  source_module: string;
  meta?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface DiaryTemplate {
  id: string;
  name: string;
  scope_type: DiaryScopeType;
  description: string;
  content: string;
  is_builtin: boolean;
  sort_order: number;
  updated_at: string;
}

export interface DiaryTagStat {
  tag: string;
  count: number;
}

export interface DiaryCalendarDay {
  date: string;
  has_entry: boolean;
  is_private: boolean;
  mood?: string;
  word_count: number;
  todo_total: number;
  todo_done: number;
  moment_count: number;
  level: number;
}

export interface DiaryStats {
  total_entries: number;
  total_daily: number;
  total_weekly: number;
  total_moments: number;
  total_words: number;
  month_entries: number;
  current_streak: number;
  longest_streak: number;
  heatmap: DiaryCalendarDay[];
}

export interface DiaryGetEntryResponse {
  exists: boolean;
  entry?: DiaryEntry;
  scope_type?: DiaryScopeType;
  scope_key?: string;
  entry_date?: string;
  moments: DiaryMoment[];
  on_this_day: DiaryEntrySummary[];
}

export interface DiaryWorkGitItem {
  repo: string;
  hash: string;
  time: string;
  subject: string;
  stats?: string;
}

export interface DiaryWorkGroupSummary {
  module: string;
  connection_name?: string;
  env_name?: string;
  total: number;
  actions?: Record<string, number>;
  tables?: string[];
}

export interface DiaryWorkContext {
  date: string;
  moments: DiaryMoment[];
  audit_items: Array<{
    time: string;
    module: string;
    action: string;
    connection_name?: string;
    env_name?: string;
    summary: string;
    status: string;
    duration_ms: number;
  }>;
  http_items: Array<{
    time: string;
    method: string;
    endpoint: string;
    status_code: number;
    duration_ms: number;
    count?: number;
  }>;
  git_items: DiaryWorkGitItem[];
  work_groups?: DiaryWorkGroupSummary[];
  audit_total: number;
  http_total: number;
  git_total: number;
  material_count: number;
  source_fingerprint: string;
  prompt_block: string;
}

export interface DiaryWeeklySourceResponse {
  week_key: string;
  from: string;
  to: string;
  entry_count: number;
  prompt_text: string;
}

export interface DiaryLockStatus {
  configured: boolean;
  unlocked: boolean;
  expires_at?: string;
  timeout_minutes: number;
}

export interface DiarySettingsResponse {
  mirror_enabled: boolean;
  mirror_dir: string;
  auto_summary_enabled: boolean;
  auto_summary_time: string;
  git_repos: string[];
  git_author: string;
  lock_configured: boolean;
  lock_unlocked: boolean;
  lock_expires_at?: string;
  timeout_minutes: number;
}
