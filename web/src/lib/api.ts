import type {
  AIKBEntry,
  AIKBCategory,
  AIProviderId,
  AIProviderInfo,
  AISchemaMemorySummary,
  AuditLog,
  BootstrapPayload,
  Connection,
  ConnectionConfig,
  ConnectionType,
  DBXImportResult,
  DBXPreviewResult,
  DiaryCalendarDay,
  DiaryEntry,
  DiaryEntrySummary,
  DiaryGetEntryResponse,
  DiaryLockStatus,
  DiaryMoment,
  DiaryScopeType,
  DiarySettingsResponse,
  DiaryStats,
  DiaryTagStat,
  DiaryTemplate,
  DiaryWeeklySourceResponse,
  DiaryWorkContext,
  ESClusterOverview,
  ESExecuteResult,
  ESMappingResult,
  Environment,
  GuardDecision,
  HTTPExecutePayload,
  HTTPExecuteResult,
  HTTPHistoryRecord,
  HTTPSavedRequest,
  JumpServerAsset,
  JumpServerConfigSummary,
  KafkaConsumerGroupDetail,
  KafkaOverview,
  KafkaPeekResult,
  KafkaProduceResult,
  KafkaRecordHeader,
  KafkaTopicDetail,
  LocalFSEntry,
  LocalFSQuickDir,
  LocalFSReadResult,
  ParsedConnectionPayload,
  Project,
  RabbitMQOverview,
  RabbitMQPeekResult,
  RedisInfoSummary,
  RedisKeyDetail,
  RedisScanResult,
  SQLColumnInfo,
  SQLExecResult,
  SQLExportCSVResult,
  SQLExportProgressEvent,
  SQLRoutineInfo,
  SQLTableInfo,
  SQLTableSchema,
  SQLWorkspaceState,
  SQLWorkspaceStatePatch,
  SSHTunnel,
  SFTPListResult,
  SavedQuery,
  ShortcutsStatus,
  TunnelStatus,
  UpdateCheckResult,
  UpdateStatus,
} from '@/types';

export class ApiError extends Error {
  status: number;
  guard?: GuardDecision;
  mfaRequired?: boolean;

  constructor(message: string, status: number, guard?: GuardDecision, mfaRequired?: boolean) {
    super(message);
    this.status = status;
    this.guard = guard;
    this.mfaRequired = mfaRequired;
  }
}

export type JumpServerMFAHandler = (
  connId: string,
  connName: string
) => Promise<{ ok: boolean; connection: Connection }>;

let globalMFAHandler: JumpServerMFAHandler | null = null;
let globalJumpServerRefreshedListener: (() => void) | null = null;
const inflightMFARefreshes = new Map<string, Promise<{ ok: boolean; connection: Connection }>>();

export function registerJumpServerMFAHandler(handler: JumpServerMFAHandler | null) {
  globalMFAHandler = handler;
}

export function registerJumpServerRefreshedListener(listener: (() => void) | null) {
  globalJumpServerRefreshedListener = listener;
}

interface RequestOptions extends RequestInit {
  skipMfaIntercept?: boolean;
}

async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const { skipMfaIntercept, ...fetchInit } = init || {};
  const res = await fetch(path, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(fetchInit.headers || {}),
    },
    ...fetchInit,
  });

  if (res.headers.get('X-DevDock-JumpServer-Refreshed') === '1') {
    globalJumpServerRefreshedListener?.();
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (
      !skipMfaIntercept &&
      res.status === 428 &&
      data.mfa_required &&
      data.jumpserver_connection_id &&
      globalMFAHandler
    ) {
      const connId = String(data.jumpserver_connection_id);
      const connName = String(data.jumpserver_connection_name || 'JumpServer 连接');
      let inflight = inflightMFARefreshes.get(connId);
      if (!inflight) {
        inflight = globalMFAHandler(connId, connName).finally(() => {
          inflightMFARefreshes.delete(connId);
        });
        inflightMFARefreshes.set(connId, inflight);
      }
      const refreshed = await inflight;
      if (path.includes('/integrations/jumpserver/connections/') && path.endsWith('/refresh')) {
        return refreshed as unknown as T;
      }
      return request<T>(path, { ...init, skipMfaIntercept: true });
    }
    throw new ApiError(
      data.error || `请求失败 (${res.status})`,
      res.status,
      data.guard,
      Boolean(data.mfa_required)
    );
  }
  return data as T;
}

export const api = {
  bootstrap: () => request<BootstrapPayload>('/api/v1/bootstrap'),

  createProject: (name: string, description = '') =>
    request<Project>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }),

  createEnvironment: (payload: {
    project_id: string;
    name: string;
    level: string;
    color: string;
    read_only_default: boolean;
  }) =>
    request<Environment>('/api/v1/environments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateEnvironment: (
    envId: string,
    payload: {
      name: string;
      level: string;
      color: string;
      read_only_default: boolean;
    }
  ) =>
    request<Environment>(`/api/v1/environments/${envId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteEnvironment: (envId: string) =>
    request<{ ok: boolean }>(`/api/v1/environments/${envId}`, {
      method: 'DELETE',
    }),

  toggleEnvReadOnly: (envId: string, readOnly: boolean) =>
    request<{ ok: boolean; read_only: boolean }>(`/api/v1/environments/${envId}/readonly`, {
      method: 'PATCH',
      body: JSON.stringify({ read_only: readOnly }),
    }),

  updateEnvironmentVariables: (envId: string, variables: Record<string, string>) =>
    request<Environment>(`/api/v1/environments/${envId}/variables`, {
      method: 'PUT',
      body: JSON.stringify({ variables }),
    }),

  // Tunnels
  listTunnels: () => request<SSHTunnel[]>('/api/v1/tunnels'),
  tunnelStatus: () => request<TunnelStatus[]>('/api/v1/tunnels/status'),
  createTunnel: (payload: Record<string, unknown>) =>
    request<SSHTunnel>('/api/v1/tunnels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteTunnel: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/tunnels/${id}`, { method: 'DELETE' }),
  testTunnel: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; latency_ms?: number; version?: string; message?: string }>(
      '/api/v1/tunnels/test',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  // Connections
  createConnection: (payload: {
    env_id: string;
    type: ConnectionType;
    name: string;
    tunnel_id?: string;
    config: ConnectionConfig;
    password?: string;
    token?: string;
  }) =>
    request<Connection>('/api/v1/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateConnection: (
    id: string,
    payload: {
      env_id: string;
      type: ConnectionType;
      name: string;
      tunnel_id?: string;
      config: ConnectionConfig;
      password?: string;
      token?: string;
    }
  ) =>
    request<Connection>(`/api/v1/connections/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteConnection: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/connections/${id}`, { method: 'DELETE' }),

  testSavedConnection: (id: string) =>
    request<{ ok: boolean; latency_ms?: number; version?: string; message?: string }>(
      `/api/v1/connections/${id}/test`,
      { method: 'POST' }
    ),

  testRawConnection: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; latency_ms?: number; version?: string; message?: string }>(
      '/api/v1/connections/test',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  // SQL
  sqlDatabases: (connId: string) =>
    request<{ databases: string[] }>(`/api/v1/sql/${connId}/databases`),

  sqlTables: (connId: string, database = '') =>
    request<{ tables: SQLTableInfo[] }>(
      `/api/v1/sql/${connId}/tables?database=${encodeURIComponent(database)}`
    ),

  sqlColumns: (connId: string, database = '') =>
    request<{ columns: Record<string, SQLColumnInfo[]> }>(
      `/api/v1/sql/${connId}/columns?database=${encodeURIComponent(database)}`
    ),

  sqlRoutines: (connId: string, database = '') =>
    request<{ routines: SQLRoutineInfo[] }>(
      `/api/v1/sql/${connId}/routines?database=${encodeURIComponent(database)}`
    ),

  // Saved Queries
  listQueries: (connId: string) =>
    request<SavedQuery[]>(`/api/v1/queries?connection_id=${encodeURIComponent(connId)}`),

  saveQuery: (payload: { connection_id: string; title: string; kind: string; content: string }) =>
    request<SavedQuery>('/api/v1/queries', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateQuery: (id: string, payload: { title: string; content: string }) =>
    request<SavedQuery>(`/api/v1/queries/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteQuery: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/queries/${id}`, { method: 'DELETE' }),

  sqlSchema: (connId: string, database: string, table: string) =>
    request<SQLTableSchema>(
      `/api/v1/sql/${connId}/schema?database=${encodeURIComponent(database)}&table=${encodeURIComponent(table)}`
    ),

  sqlExecute: (
    connId: string,
    payload: { database?: string; sql: string; confirmed?: boolean; limit?: number }
  ) =>
    request<SQLExecResult>(`/api/v1/sql/${connId}/execute`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  sqlExportCSV: (
    connId: string,
    payload: { database?: string; sql: string; filename?: string; max_rows?: number },
    signal?: AbortSignal
  ) =>
    request<SQLExportCSVResult>(`/api/v1/sql/${encodeURIComponent(connId)}/export`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  sqlExportCSVStream: async (
    connId: string,
    payload: { database?: string; sql: string; filename?: string; max_rows?: number },
    handlers: {
      onProgress?: (ev: SQLExportProgressEvent) => void;
    },
    signal?: AbortSignal,
    skipMfaIntercept = false
  ): Promise<SQLExportCSVResult> => {
    const res = await fetch(`/api/v1/sql/${encodeURIComponent(connId)}/export/stream`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(
        data.error || `全量导出失败 (${res.status})`,
        res.status,
        data.guard,
        Boolean(data.mfa_required)
      );
    }
    if (!res.body) {
      throw new Error('导出响应流不可用');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = '';
    let dataLines: string[] = [];
    let doneResult: SQLExportCSVResult | null = null;
    let streamError = '';
    let mfaPayload: {
      error?: string;
      jumpserver_connection_id?: string;
      jumpserver_connection_name?: string;
    } | null = null;

    const dispatch = () => {
      if (!currentEvent && dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      const evt = currentEvent || 'message';
      currentEvent = '';
      dataLines = [];
      if (!rawData) return;
      try {
        const parsed = JSON.parse(rawData);
        if (evt === 'progress') {
          if (parsed.jumpserver_refreshed) {
            globalJumpServerRefreshedListener?.();
          }
          handlers.onProgress?.(parsed as SQLExportProgressEvent);
        } else if (evt === 'done') {
          doneResult = parsed as SQLExportCSVResult;
        } else if (evt === 'error') {
          streamError = parsed.message || parsed.error || '全量导出失败';
        } else if (evt === 'mfa_required') {
          mfaPayload = parsed;
        }
      } catch {
        // ignore malformed SSE frame
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line === '') {
            dispatch();
          } else if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
      dispatch();
    } finally {
      reader.releaseLock();
    }

    if (mfaPayload) {
      const mfa = mfaPayload as {
        error?: string;
        jumpserver_connection_id?: string;
        jumpserver_connection_name?: string;
      };
      if (!skipMfaIntercept && mfa.jumpserver_connection_id && globalMFAHandler) {
        const targetId = String(mfa.jumpserver_connection_id);
        const targetName = String(mfa.jumpserver_connection_name || 'JumpServer 连接');
        let inflight = inflightMFARefreshes.get(targetId);
        if (!inflight) {
          inflight = globalMFAHandler(targetId, targetName).finally(() => {
            inflightMFARefreshes.delete(targetId);
          });
          inflightMFARefreshes.set(targetId, inflight);
        }
        await inflight;
        return api.sqlExportCSVStream(connId, payload, handlers, signal, true);
      }
      throw new ApiError(mfa.error || '需要 JumpServer MFA 验证', 428, undefined, true);
    }

    if (streamError) {
      throw new Error(streamError);
    }
    if (doneResult) {
      return doneResult;
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    throw new Error('全量导出连接提前中断，请重试');
  },

  sqlGetWorkspace: (connId: string) =>
    request<SQLWorkspaceState>(`/api/v1/sql/${encodeURIComponent(connId)}/workspace`),

  sqlSaveWorkspace: (connId: string, patch: SQLWorkspaceStatePatch, keepalive = false) =>
    request<SQLWorkspaceState>(`/api/v1/sql/${encodeURIComponent(connId)}/workspace`, {
      method: 'PUT',
      body: JSON.stringify(patch),
      keepalive,
    }),

  // Redis
  redisInfo: (connId: string, db = 0) =>
    request<RedisInfoSummary>(`/api/v1/redis/${connId}/info?db=${db}`),

  redisScanKeys: (connId: string, db = 0, pattern = '*', cursor = 0, count = 200) =>
    request<RedisScanResult>(
      `/api/v1/redis/${connId}/keys?db=${db}&pattern=${encodeURIComponent(pattern)}&cursor=${cursor}&count=${count}`
    ),

  redisGetKey: (connId: string, db: number, key: string) =>
    request<RedisKeyDetail>(
      `/api/v1/redis/${connId}/key?db=${db}&key=${encodeURIComponent(key)}`
    ),

  redisSetKey: (connId: string, payload: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/v1/redis/${connId}/key`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  redisDeleteKey: (connId: string, db: number, key: string, confirmed = false) =>
    request<{ ok: boolean }>(
      `/api/v1/redis/${connId}/key?db=${db}&key=${encodeURIComponent(key)}&confirmed=${confirmed}`,
      { method: 'DELETE' }
    ),

  redisUpdateTTL: (connId: string, payload: { db: number; key: string; ttl: number; confirmed?: boolean }) =>
    request<{ ok: boolean }>(`/api/v1/redis/${connId}/ttl`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  redisCommand: (connId: string, payload: { db: number; command: string; confirmed?: boolean }) =>
    request<{ output: string; duration_ms: number }>(`/api/v1/redis/${connId}/command`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Elasticsearch & OpenSearch
  esCluster: (connId: string) =>
    request<ESClusterOverview>(`/api/v1/es/${encodeURIComponent(connId)}/cluster`),

  esMapping: (connId: string, index: string) =>
    request<ESMappingResult>(
      `/api/v1/es/${encodeURIComponent(connId)}/mapping?index=${encodeURIComponent(index)}`
    ),

  esExecute: (
    connId: string,
    payload: { method: string; path: string; body: string; confirmed?: boolean }
  ) =>
    request<ESExecuteResult>(`/api/v1/es/${encodeURIComponent(connId)}/execute`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Audit
  listAudit: (
    params:
      | number
      | {
          limit?: number;
          module?: string;
          status?: string;
          keyword?: string;
          days?: number;
        } = 150
  ) => {
    const opts = typeof params === 'number' ? { limit: params } : params;
    const qs = new URLSearchParams();
    if (opts.limit) qs.set('limit', String(opts.limit));
    if (opts.module && opts.module !== 'all') qs.set('module', opts.module);
    if (opts.status && opts.status !== 'all') qs.set('status', opts.status);
    if (opts.keyword && opts.keyword.trim()) qs.set('keyword', opts.keyword.trim());
    if (opts.days && opts.days > 0) qs.set('days', String(opts.days));
    const query = qs.toString();
    return request<AuditLog[]>(`/api/v1/audit${query ? `?${query}` : ''}`);
  },

  // Update & System Shortcuts
  checkUpdate: () => request<UpdateCheckResult>('/api/v1/update/check'),
  applyUpdate: (stageOnly = false) =>
    request<UpdateStatus>('/api/v1/update/apply', {
      method: 'POST',
      body: JSON.stringify({ stage_only: stageOnly }),
    }),
  updateStatus: () => request<UpdateStatus>('/api/v1/update/status'),
  getShortcuts: () => request<ShortcutsStatus>('/api/v1/system/shortcuts'),
  createShortcuts: (payload: { desktop?: boolean; start_menu?: boolean }) =>
    request<ShortcutsStatus>('/api/v1/system/shortcuts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteShortcuts: (payload: { desktop?: boolean; start_menu?: boolean }) =>
    request<ShortcutsStatus>('/api/v1/system/shortcuts', {
      method: 'DELETE',
      body: JSON.stringify(payload),
    }),

  getUISettings: () =>
    request<{ exists: boolean; settings: Record<string, unknown> }>('/api/v1/settings/ui'),

  saveUISettings: (settings: Record<string, unknown>) =>
    request<{ ok: boolean }>('/api/v1/settings/ui', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  getStorageStats: () =>
    request<{
      data_dir: string;
      total_bytes: number;
      db_bytes: number;
      ai_schema_cache: { count: number; bytes: number };
      logs: { count: number; bytes: number };
      http_history: { count: number; bytes: number };
      audit_logs: { count: number; bytes: number };
      protected: {
        connections: number;
        saved_queries: number;
        http_requests: number;
        ai_kb_entries: number;
        diary_entries?: number;
      };
    }>('/api/v1/system/storage'),

  cleanupStorage: (payload: {
    ai_schema_cache?: boolean;
    logs?: boolean;
    http_history?: boolean;
    audit_logs_mode?: 'none' | 'keep_7d' | 'keep_30d' | 'all';
    vacuum?: boolean;
  }) =>
    request<{
      before_total_bytes: number;
      after_total_bytes: number;
      before_db_bytes: number;
      after_db_bytes: number;
      freed_bytes: number;
      removed_schemas: number;
      removed_logs: number;
      removed_http: number;
      removed_audits: number;
      vacuumed: boolean;
      stats: {
        data_dir: string;
        total_bytes: number;
        db_bytes: number;
        ai_schema_cache: { count: number; bytes: number };
        logs: { count: number; bytes: number };
        http_history: { count: number; bytes: number };
        audit_logs: { count: number; bytes: number };
        protected: {
          connections: number;
          saved_queries: number;
          http_requests: number;
          ai_kb_entries: number;
        };
      };
    }>('/api/v1/system/storage/cleanup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // AI CLI Assistant
  aiProviders: (customPaths?: Record<string, string>) => {
    const qs = customPaths && Object.keys(customPaths).length > 0
      ? `?custom_paths=${encodeURIComponent(JSON.stringify(customPaths))}`
      : '';
    return request<{ providers: AIProviderInfo[]; default_provider: AIProviderId | '' }>(
      `/api/v1/ai/providers${qs}`
    );
  },

  aiPrewarm: (payload: {
    provider?: string;
    model?: string;
    effort?: string;
    custom_paths?: Record<string, string>;
  }) =>
    request<{ ok: boolean }>('/api/v1/ai/prewarm', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  aiMemoryGet: (connId: string) =>
    request<AISchemaMemorySummary>(`/api/v1/ai/memory/${encodeURIComponent(connId)}`),

  aiMemorySync: (connId: string) =>
    request<AISchemaMemorySummary>(`/api/v1/ai/memory/${encodeURIComponent(connId)}/sync`, {
      method: 'POST',
    }),

  aiMemoryUpdateNotes: (connId: string, notes: string, append = false) =>
    request<AISchemaMemorySummary>(`/api/v1/ai/memory/${encodeURIComponent(connId)}/notes`, {
      method: 'PUT',
      body: JSON.stringify({ notes, append }),
    }),

  aiMemoryDelete: (connId: string) =>
    request<{ ok: boolean }>(`/api/v1/ai/memory/${encodeURIComponent(connId)}`, {
      method: 'DELETE',
    }),

  // Per-connection AI Knowledge Base
  aiKBList: (connId: string) =>
    request<{ entries: AIKBEntry[]; count: number }>(`/api/v1/ai/kb/${encodeURIComponent(connId)}`),

  aiKBRebuild: (connId: string) =>
    request<{ entries: AIKBEntry[]; count: number }>(
      `/api/v1/ai/kb/${encodeURIComponent(connId)}/rebuild`,
      { method: 'POST' }
    ),

  aiKBCreate: (
    connId: string,
    payload: {
      category: AIKBCategory;
      title: string;
      content: string;
      tags?: string;
      source?: 'manual' | 'auto_remember' | 'import';
    }
  ) =>
    request<{ entry: AIKBEntry; count: number }>(`/api/v1/ai/kb/${encodeURIComponent(connId)}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  aiKBImport: (
    connId: string,
    payload: {
      raw_text: string;
      default_category?: AIKBCategory;
      source_name?: string;
    }
  ) =>
    request<{ imported: number; entries: AIKBEntry[]; count: number }>(
      `/api/v1/ai/kb/${encodeURIComponent(connId)}/import`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  aiKBUpdate: (
    connId: string,
    entryId: string,
    payload: {
      category: AIKBCategory;
      title: string;
      content: string;
      tags?: string;
    }
  ) =>
    request<{ entry: AIKBEntry }>(
      `/api/v1/ai/kb/${encodeURIComponent(connId)}/${encodeURIComponent(entryId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  aiKBDelete: (connId: string, entryId: string) =>
    request<{ ok: boolean; count: number }>(
      `/api/v1/ai/kb/${encodeURIComponent(connId)}/${encodeURIComponent(entryId)}`,
      { method: 'DELETE' }
    ),

  aiKBClear: (connId: string) =>
    request<{ ok: boolean; count: number }>(`/api/v1/ai/kb/${encodeURIComponent(connId)}`, {
      method: 'DELETE',
    }),

  // Export
  prepareCSVExport: (payload: {
    filename: string;
    columns: string[];
    rows: Record<string, unknown>[];
  }) =>
    request<{ filename: string; download_url: string }>('/api/v1/export/csv', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  prepareTextExport: (payload: { filename: string; content: string }) =>
    request<{ filename: string; download_url: string }>('/api/v1/export/text', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // SSH & SFTP
  sftpList: (targetId: string, dirPath = '') =>
    request<SFTPListResult>(
      `/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/list?path=${encodeURIComponent(dirPath)}`
    ),

  sftpReadFile: (targetId: string, filePath: string) =>
    request<{ path: string; size: number; content: string }>(
      `/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/file?path=${encodeURIComponent(filePath)}`
    ),

  sftpWriteFile: (targetId: string, filePath: string, content: string) =>
    request<{ ok: boolean }>(`/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/file`, {
      method: 'PUT',
      body: JSON.stringify({ path: filePath, content }),
    }),

  sftpMkdir: (targetId: string, dirPath: string) =>
    request<{ ok: boolean }>(`/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/mkdir`, {
      method: 'POST',
      body: JSON.stringify({ path: dirPath }),
    }),

  sftpRename: (targetId: string, oldPath: string, newPath: string) =>
    request<{ ok: boolean }>(`/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/rename`, {
      method: 'POST',
      body: JSON.stringify({ old_path: oldPath, new_path: newPath }),
    }),

  sftpDelete: (targetId: string, targetPath: string, isDir: boolean, confirmed = false) =>
    request<{ ok: boolean }>(
      `/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/entry?path=${encodeURIComponent(targetPath)}&is_dir=${isDir}&confirmed=${confirmed}`,
      { method: 'DELETE' }
    ),

  sftpUpload: async (
    targetId: string,
    dir: string,
    file: File
  ): Promise<{ ok: boolean; path: string; size: number }> => {
    const form = new FormData();
    form.append('dir', dir);
    form.append('file', file);
    const resp = await fetch(`/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/upload`, {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
    });
    const text = await resp.text();
    const data = text ? JSON.parse(text) : null;
    if (!resp.ok) {
      throw new ApiError(data?.error || `上传失败 (${resp.status})`, resp.status, data?.guard);
    }
    return data;
  },

  sftpDownloadUrl: (targetId: string, remotePath: string) =>
    `/api/v1/ssh/${encodeURIComponent(targetId)}/sftp/download?path=${encodeURIComponent(remotePath)}`,

  // Connection smart paste & JumpServer integration
  parseConnectionText: (text: string) =>
    request<ParsedConnectionPayload>('/api/v1/connections/parse', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  jumpServerGetConfig: () =>
    request<JumpServerConfigSummary>('/api/v1/integrations/jumpserver'),

  jumpServerSaveConfig: (payload: {
    base_url: string;
    default_env_id?: string;
    skip_tls_verify?: boolean;
    proxy_url?: string;
    prefer_reusable?: boolean;
    key_id?: string;
    secret_key?: string;
  }) =>
    request<{ ok: boolean }>('/api/v1/integrations/jumpserver', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  jumpServerTest: (payload?: {
    base_url?: string;
    skip_tls_verify?: boolean;
    proxy_url?: string;
    key_id?: string;
    secret_key?: string;
  }) =>
    request<{ ok: boolean; profile?: { id: string; name: string; username: string } }>(
      '/api/v1/integrations/jumpserver/test',
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    ),

  jumpServerListAssets: (search = '') =>
    request<{ assets: JumpServerAsset[] }>(
      `/api/v1/integrations/jumpserver/assets${search.trim() ? `?search=${encodeURIComponent(search.trim())}` : ''}`
    ),

  jumpServerImport: (payload: {
    env_id: string;
    mfa_code?: string;
    items: Array<{
      asset_id: string;
      asset_name: string;
      type: ConnectionType;
      protocol: string;
      account: string;
      db_name?: string;
      address?: string;
      port?: number;
    }>;
  }) =>
    request<{ ok: boolean; created: Connection[]; updated: Connection[] }>(
      '/api/v1/integrations/jumpserver/import',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  jumpServerRefreshConnection: (connectionId: string, mfaCode = '', skipMfaIntercept = false) =>
    request<{ ok: boolean; connection: Connection }>(
      `/api/v1/integrations/jumpserver/connections/${encodeURIComponent(connectionId)}/refresh`,
      {
        method: 'POST',
        body: JSON.stringify({ mfa_code: mfaCode }),
        skipMfaIntercept,
      }
    ),

  // HTTP / API Debugger
  executeHTTP: (payload: HTTPExecutePayload) =>
    request<HTTPExecuteResult>('/api/v1/http/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listHTTPRequests: () => request<HTTPSavedRequest[]>('/api/v1/http/requests'),

  createHTTPRequest: (payload: Omit<HTTPSavedRequest, 'id' | 'updated_at'>) =>
    request<HTTPSavedRequest>('/api/v1/http/requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateHTTPRequest: (id: string, payload: Omit<HTTPSavedRequest, 'id' | 'updated_at'>) =>
    request<HTTPSavedRequest>(`/api/v1/http/requests/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteHTTPRequest: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/http/requests/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listHTTPHistory: (limit = 50) =>
    request<HTTPHistoryRecord[]>(`/api/v1/http/history?limit=${limit}`),

  clearHTTPHistory: () =>
    request<{ ok: boolean }>('/api/v1/http/history', {
      method: 'DELETE',
    }),

  // Local File Explorer (Text Editor workspace)
  fsHome: () =>
    request<{ home_dir: string; quick_dirs: LocalFSQuickDir[] }>('/api/v1/fs/home'),

  fsPickFolder: (initialDir = '') =>
    request<{ path: string; root_name?: string; canceled?: boolean; unsupported?: boolean }>(
      '/api/v1/fs/pick-folder',
      {
        method: 'POST',
        body: JSON.stringify({ initial_dir: initialDir }),
      }
    ),

  fsList: (root: string, path = '') =>
    request<{ root: string; root_name: string; path: string; entries: LocalFSEntry[] }>(
      `/api/v1/fs/list?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`
    ),

  fsReadFile: (root: string, path: string) =>
    request<LocalFSReadResult>(
      `/api/v1/fs/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`
    ),

  fsRawUrl: (root: string, path: string) =>
    `/api/v1/fs/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`,

  fsWriteFile: (root: string, path: string, content: string) =>
    request<{ ok: boolean; path: string; size: number; mod_time: string }>('/api/v1/fs/file', {
      method: 'PUT',
      body: JSON.stringify({ root, path, content }),
    }),

  fsCreate: (root: string, parentPath: string, name: string, isDir: boolean) =>
    request<{ entry: LocalFSEntry }>('/api/v1/fs/create', {
      method: 'POST',
      body: JSON.stringify({ root, parent_path: parentPath, name, is_dir: isDir }),
    }),

  fsRename: (root: string, path: string, newName: string) =>
    request<{ old_path: string; entry: LocalFSEntry }>('/api/v1/fs/rename', {
      method: 'POST',
      body: JSON.stringify({ root, path, new_name: newName }),
    }),

  fsDelete: (root: string, path: string) =>
    request<{ ok: boolean }>(
      `/api/v1/fs/entry?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`,
      { method: 'DELETE' }
    ),

  fsReveal: (root: string, path: string) =>
    request<{ ok: boolean }>('/api/v1/fs/reveal', {
      method: 'POST',
      body: JSON.stringify({ root, path }),
    }),

  fsOpen: (root: string, path: string) =>
    request<{ ok: boolean }>('/api/v1/fs/open', {
      method: 'POST',
      body: JSON.stringify({ root, path }),
    }),

  // Kafka Driver
  kafkaOverview: (connId: string) =>
    request<KafkaOverview>(`/api/v1/kafka/${encodeURIComponent(connId)}/overview`),

  kafkaTopicDetail: (connId: string, topic: string) =>
    request<KafkaTopicDetail>(
      `/api/v1/kafka/${encodeURIComponent(connId)}/topic?topic=${encodeURIComponent(topic)}`
    ),

  kafkaGroupDetail: (connId: string, group: string) =>
    request<KafkaConsumerGroupDetail>(
      `/api/v1/kafka/${encodeURIComponent(connId)}/group?group=${encodeURIComponent(group)}`
    ),

  kafkaPeek: (
    connId: string,
    payload: {
      topic: string;
      partition: number;
      mode: 'latest' | 'earliest' | 'offset';
      offset?: number;
      limit?: number;
      filter?: string;
    }
  ) =>
    request<KafkaPeekResult>(`/api/v1/kafka/${encodeURIComponent(connId)}/peek`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  kafkaProduce: (
    connId: string,
    payload: {
      topic: string;
      partition: number;
      key: string;
      value: string;
      headers?: KafkaRecordHeader[];
      confirmed?: boolean;
    }
  ) =>
    request<KafkaProduceResult>(`/api/v1/kafka/${encodeURIComponent(connId)}/produce`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  kafkaCreateTopic: (
    connId: string,
    payload: { topic: string; partitions: number; replication_factor: number; confirmed?: boolean }
  ) =>
    request<{ ok: boolean }>(`/api/v1/kafka/${encodeURIComponent(connId)}/topics`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  kafkaDeleteTopic: (connId: string, topic: string, confirmed = false) =>
    request<{ ok: boolean }>(
      `/api/v1/kafka/${encodeURIComponent(connId)}/topics?topic=${encodeURIComponent(topic)}&confirmed=${confirmed}`,
      { method: 'DELETE' }
    ),

  // RabbitMQ Driver
  rabbitmqOverview: (connId: string, vhost = '') =>
    request<RabbitMQOverview>(
      `/api/v1/rabbitmq/${encodeURIComponent(connId)}/overview?vhost=${encodeURIComponent(vhost)}`
    ),

  rabbitmqPeek: (
    connId: string,
    payload: { vhost?: string; queue: string; count?: number }
  ) =>
    request<RabbitMQPeekResult>(`/api/v1/rabbitmq/${encodeURIComponent(connId)}/peek`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rabbitmqPublish: (
    connId: string,
    payload: {
      vhost?: string;
      exchange: string;
      routing_key: string;
      content_type?: string;
      persistent?: boolean;
      correlation_id?: string;
      message_id?: string;
      headers?: Record<string, string>;
      body: string;
      confirmed?: boolean;
    }
  ) =>
    request<{ ok: boolean }>(`/api/v1/rabbitmq/${encodeURIComponent(connId)}/publish`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rabbitmqPurge: (
    connId: string,
    payload: { vhost?: string; queue: string; confirmed?: boolean }
  ) =>
    request<{ ok: boolean; purged: number }>(
      `/api/v1/rabbitmq/${encodeURIComponent(connId)}/purge`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // DBX Importer
  dbxPreview: (payload: {
    source: 'local' | 'json';
    db_path?: string;
    content?: string;
    passphrase?: string;
    env_id?: string;
  }) =>
    request<DBXPreviewResult>('/api/v1/integrations/dbx/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  dbxImport: (payload: {
    source: 'local' | 'json';
    db_path?: string;
    content?: string;
    passphrase?: string;
    env_id: string;
    selected_ids: string[];
    duplicate_strategy: 'skip' | 'overwrite';
  }) =>
    request<DBXImportResult>('/api/v1/integrations/dbx/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Diary & Daily Journal
  diaryListEntries: (params?: {
    q?: string;
    tag?: string;
    mood?: string;
    project_id?: string;
    scope_type?: string;
    pinned?: boolean;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.tag) sp.set('tag', params.tag);
    if (params?.mood) sp.set('mood', params.mood);
    if (params?.project_id) sp.set('project_id', params.project_id);
    if (params?.scope_type) sp.set('scope_type', params.scope_type);
    if (params?.pinned) sp.set('pinned', '1');
    if (params?.from) sp.set('from', params.from);
    if (params?.to) sp.set('to', params.to);
    if (params?.limit) sp.set('limit', String(params.limit));
    if (params?.offset) sp.set('offset', String(params.offset));
    const qs = sp.toString();
    return request<{ entries: DiaryEntrySummary[] }>(`/api/v1/diary/entries${qs ? `?${qs}` : ''}`);
  },

  diaryGetEntry: (scopeType: DiaryScopeType, scopeKey: string) =>
    request<DiaryGetEntryResponse>(
      `/api/v1/diary/entries/${encodeURIComponent(scopeType)}/${encodeURIComponent(scopeKey)}`
    ),

  diaryUpsertEntry: (
    scopeType: DiaryScopeType,
    scopeKey: string,
    payload: {
      entry_date?: string;
      title: string;
      content: string;
      is_private: boolean;
      mood: string;
      weather?: string;
      project_id?: string;
      pinned?: boolean;
      tags: string[];
    }
  ) =>
    request<DiaryEntry>(
      `/api/v1/diary/entries/${encodeURIComponent(scopeType)}/${encodeURIComponent(scopeKey)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  diaryDeleteEntry: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/diary/entries/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  diaryCalendar: (year: number, month: number) =>
    request<{ from: string; to: string; days: DiaryCalendarDay[] }>(
      `/api/v1/diary/calendar?year=${year}&month=${month}`
    ),

  diaryStats: (today?: string) =>
    request<DiaryStats>(
      `/api/v1/diary/stats${today ? `?today=${encodeURIComponent(today)}` : ''}`
    ),

  diaryTags: () => request<{ tags: DiaryTagStat[] }>('/api/v1/diary/tags'),

  diaryListMoments: (date: string) =>
    request<{ moments: DiaryMoment[] }>(`/api/v1/diary/moments?date=${encodeURIComponent(date)}`),

  diaryCreateMoment: (payload: {
    entry_date?: string;
    content: string;
    tags?: string[];
    source_module?: string;
    meta?: Record<string, unknown>;
  }) =>
    request<DiaryMoment>('/api/v1/diary/moments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  diaryUpdateMoment: (
    id: string,
    payload: { content: string; tags?: string[]; meta?: Record<string, unknown> }
  ) =>
    request<DiaryMoment>(`/api/v1/diary/moments/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  diaryDeleteMoment: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/diary/moments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  diaryListTemplates: () =>
    request<{ templates: DiaryTemplate[] }>('/api/v1/diary/templates'),

  diarySaveTemplate: (payload: {
    id?: string;
    name: string;
    scope_type: DiaryScopeType;
    description?: string;
    content: string;
  }) =>
    request<DiaryTemplate>('/api/v1/diary/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  diaryDeleteTemplate: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/diary/templates/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  diaryWorkContext: (date: string) =>
    request<DiaryWorkContext>(`/api/v1/diary/work-context?date=${encodeURIComponent(date)}`),

  diaryWeeklySource: (weekKey: string) =>
    request<DiaryWeeklySourceResponse>(
      `/api/v1/diary/weekly-source?week=${encodeURIComponent(weekKey)}`
    ),

  diaryLockStatus: () => request<DiaryLockStatus>('/api/v1/diary/lock/status'),

  diaryLockSetup: (payload: {
    current_pin?: string;
    new_pin: string;
    timeout_minutes?: number;
  }) =>
    request<DiaryLockStatus & { ok: boolean; reencrypted?: number }>('/api/v1/diary/lock/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  diaryLockUnlock: (pin: string) =>
    request<{ ok: boolean; unlocked: boolean; expires_at?: string; timeout_minutes: number }>(
      '/api/v1/diary/lock/unlock',
      {
        method: 'POST',
        body: JSON.stringify({ pin }),
      }
    ),

  diaryLockLock: () =>
    request<{ ok: boolean; unlocked: boolean }>('/api/v1/diary/lock/lock', {
      method: 'POST',
    }),

  diaryGetSettings: () => request<DiarySettingsResponse>('/api/v1/diary/settings'),

  diarySaveSettings: (payload: {
    mirror_enabled?: boolean;
    mirror_dir?: string;
    auto_summary_enabled?: boolean;
    auto_summary_time?: string;
    git_repos?: string[];
    git_author?: string;
  }) =>
    request<{
      ok: boolean;
      mirror_enabled: boolean;
      mirror_dir: string;
      auto_summary_enabled: boolean;
      auto_summary_time: string;
      git_repos: string[];
      git_author: string;
      synced_count: number;
    }>('/api/v1/diary/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  diaryAISummarizeStream: async (
    payload: {
      scope_type: DiaryScopeType;
      scope_key: string;
      mode: 'generate' | 'incremental' | 'regenerate';
      existing_content?: string;
      provider?: AIProviderId;
      model?: string;
      effort?: '' | 'low' | 'medium' | 'high';
      custom_paths?: Record<string, string>;
      custom_instruction?: string;
    },
    handlers: {
      onMeta?: (meta: {
        provider?: string;
        provider_name?: string;
        moments_count?: number;
        audit_total?: number;
        http_total?: number;
        git_total?: number;
        entry_count?: number;
        material_count?: number;
        source_fingerprint?: string;
      }) => void;
      onDelta?: (text: string) => void;
      onDone?: (done: {
        duration_ms: number;
        content: string;
        material_count?: number;
        source_fingerprint?: string;
      }) => void;
      onError?: (message: string) => void;
    },
    signal?: AbortSignal
  ) => {
    const res = await fetch('/api/v1/diary/ai-summarize', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.error || `AI 总结失败 (${res.status})`, res.status);
    }
    if (!res.body) {
      throw new Error('响应流不可用');
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = '';
    let dataLines: string[] = [];

    const dispatch = () => {
      if (!currentEvent && dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      const evt = currentEvent || 'message';
      currentEvent = '';
      dataLines = [];
      if (!rawData) return;
      try {
        const parsed = JSON.parse(rawData);
        if (evt === 'meta') handlers.onMeta?.(parsed);
        else if (evt === 'delta') handlers.onDelta?.(parsed.text || '');
        else if (evt === 'done') handlers.onDone?.(parsed);
        else if (evt === 'error') handlers.onError?.(parsed.message || 'AI 总结失败');
      } catch {
        // ignore malformed SSE chunk
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line === '') {
          dispatch();
        } else if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    dispatch();
  },

  diarySyncMirror: () =>
    request<{ ok: boolean; mirror_dir: string; synced_count: number }>('/api/v1/diary/mirror/sync', {
      method: 'POST',
    }),

  diaryExportZIP: () =>
    request<{ filename: string; download_url: string; entry_count: number; size_bytes: number }>(
      '/api/v1/diary/export',
      {
        method: 'POST',
      }
    ),

  diaryUploadAsset: (dataUrl: string) =>
    request<{ url: string; rel_path: string; size: number }>('/api/v1/diary/assets', {
      method: 'POST',
      body: JSON.stringify({ data_url: dataUrl }),
    }),
};
