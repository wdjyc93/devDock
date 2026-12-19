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
  sentinel?: boolean;
  master_name?: string;
  read_only?: boolean;
  notes?: string;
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
  | 'ssh'
  | 'editor'
  | 'devtools'
  | 'tunnels'
  | 'audit'
  | 'roadmap';

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  can_self_update?: boolean;
  release_url: string;
  download_url: string;
  asset_name?: string;
  notes?: string;
  published_at?: string;
}

export interface UpdateStatus {
  state: 'idle' | 'downloading' | 'installing' | 'restarting' | 'error';
  version?: string;
  asset_name?: string;
  downloaded: number;
  total: number;
  percent: number;
  message?: string;
  error?: string;
}

export interface WorkspaceTab {
  id: string;
  title: string;
  kind: 'hub' | 'sql' | 'redis' | 'ssh' | 'editor' | 'devtools' | 'tunnels' | 'audit' | 'roadmap';
  connectionId?: string;
  tunnelId?: string;
  toolId?: string;
  initialPayload?: string;
}
