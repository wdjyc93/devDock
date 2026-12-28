import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FileJson,
  Folder,
  FolderMinus,
  FolderOpen,
  Globe,
  History,
  KeyRound,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Variable,
  X,
} from 'lucide-react';
import type {
  Environment,
  GuardDecision,
  HTTPAuthConfig,
  HTTPAuthType,
  HTTPBodyType,
  HTTPExecutePayload,
  HTTPExecuteResult,
  HTTPHistoryRecord,
  HTTPKeyValue,
  HTTPMethod,
  HTTPRequestOptions,
  HTTPSavedRequest,
} from '@/types';
import { api, ApiError } from '@/lib/api';
import { DEVDOCK_MONACO_BASE_OPTIONS, getDevDockMonacoTheme } from '@/lib/monaco';
import { formatShortcut } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';
import { GuardConfirmDialog } from '@/components/GuardConfirmDialog';
import { buildCurlCommand, parseCurlCommand, substituteEnvVarsClient } from './curl';

interface HTTPWorkspaceProps {
  env?: Environment;
  onRefreshBootstrap: () => void;
}

interface RequestDraft {
  savedId?: string;
  name: string;
  folder: string;
  method: HTTPMethod;
  url: string;
  params: HTTPKeyValue[];
  headers: HTTPKeyValue[];
  auth: HTTPAuthConfig;
  body_type: HTTPBodyType;
  body: string;
  form_fields: HTTPKeyValue[];
  raw_type: string;
  options: HTTPRequestOptions;
}

const HTTP_METHODS: HTTPMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function emptyDraft(): RequestDraft {
  return {
    name: '未命名请求',
    folder: '',
    method: 'GET',
    url: '{{base_url}}/',
    params: [],
    headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
    auth: { type: 'none' },
    body_type: 'none',
    body: '{\n  \n}',
    form_fields: [],
    raw_type: 'text/plain; charset=utf-8',
    options: { timeout_ms: 15000, follow_redirects: true, skip_tls_verify: false },
  };
}

function methodColorClass(method: HTTPMethod): string {
  switch (method) {
    case 'GET':
      return 'text-[var(--success)]';
    case 'POST':
      return 'text-[var(--warning)]';
    case 'PUT':
    case 'PATCH':
      return 'text-[var(--accent)]';
    case 'DELETE':
      return 'text-[var(--danger)]';
    default:
      return 'text-[var(--text-secondary)]';
  }
}

function methodPillClass(method: HTTPMethod): string {
  switch (method) {
    case 'GET':
      return 'bg-[var(--success-soft)] text-[var(--success)]';
    case 'POST':
      return 'bg-[var(--warning-soft)] text-[var(--warning)]';
    case 'PUT':
    case 'PATCH':
      return 'bg-[var(--accent-soft)] text-[var(--accent)]';
    case 'DELETE':
      return 'bg-[var(--danger-soft)] text-[var(--danger)]';
    default:
      return 'bg-[var(--bg-hover)] text-[var(--text-secondary)]';
  }
}

function shortMethodLabel(method: HTTPMethod): string {
  if (method === 'DELETE') return 'DEL';
  if (method === 'OPTIONS') return 'OPT';
  return method;
}

function formatCompactUrlPath(rawUrl: string): string {
  const s = rawUrl.trim();
  if (!s) return '/';
  // Handle {{var}}/path templates cleanly
  const tplMatch = /^\{\{[^}]+\}\}(\/.*)$/.exec(s);
  if (tplMatch) return tplMatch[1];
  try {
    const u = new URL(s);
    const combined = `${u.pathname || '/'}${u.search || ''}`;
    return combined === '/' ? u.host : combined;
  } catch {
    return s.replace(/^https?:\/\/[^/]+/i, '') || s;
  }
}

function statusBadgeClass(code: number): string {
  if (code >= 200 && code < 300) return 'bg-[var(--success-soft)] text-[var(--success)]';
  if (code >= 300 && code < 400) return 'bg-[var(--accent-soft)] text-[var(--accent)]';
  if (code >= 400 && code < 500) return 'bg-[var(--warning-soft)] text-[var(--warning)]';
  return 'bg-[var(--danger-soft)] text-[var(--danger)]';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function tryPrettyBody(body: string, contentType: string): { formatted: string; lang: string } {
  const trimmed = body.trim();
  const ct = contentType.toLowerCase();
  if (ct.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { formatted: JSON.stringify(JSON.parse(trimmed), null, 2), lang: 'json' };
    } catch {
      return { formatted: body, lang: 'json' };
    }
  }
  if (ct.includes('html') || trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
    return { formatted: body, lang: 'html' };
  }
  if (ct.includes('xml') || trimmed.startsWith('<?xml')) {
    return { formatted: body, lang: 'xml' };
  }
  return { formatted: body, lang: 'plaintext' };
}

function parseSavedRecord(rec: HTTPSavedRequest): RequestDraft {
  let params: HTTPKeyValue[] = [];
  let headers: HTTPKeyValue[] = [];
  let auth: HTTPAuthConfig = { type: 'none' };
  let options: HTTPRequestOptions = { timeout_ms: 15000, follow_redirects: true, skip_tls_verify: false };
  let form_fields: HTTPKeyValue[] = [];
  let raw_type = 'text/plain; charset=utf-8';

  try {
    const p = JSON.parse(rec.params_json || '[]');
    if (Array.isArray(p)) params = p;
  } catch {
    // ignore
  }
  try {
    const h = JSON.parse(rec.headers_json || '[]');
    if (Array.isArray(h)) headers = h;
  } catch {
    // ignore
  }
  try {
    const a = JSON.parse(rec.auth_json || '{}');
    if (a && typeof a === 'object' && a.type) auth = a;
  } catch {
    // ignore
  }
  try {
    const opt = JSON.parse(rec.options_json || '{}');
    if (opt && typeof opt === 'object') {
      options = {
        timeout_ms: typeof opt.timeout_ms === 'number' ? opt.timeout_ms : 15000,
        follow_redirects: opt.follow_redirects !== false,
        skip_tls_verify: Boolean(opt.skip_tls_verify),
      };
      if (Array.isArray(opt.form_fields)) form_fields = opt.form_fields;
      if (typeof opt.raw_type === 'string' && opt.raw_type) raw_type = opt.raw_type;
    }
  } catch {
    // ignore
  }

  return {
    savedId: rec.id,
    name: rec.name,
    folder: rec.folder || '',
    method: (rec.method || 'GET') as HTTPMethod,
    url: rec.url || '',
    params,
    headers,
    auth,
    body_type: (rec.body_type || 'none') as HTTPBodyType,
    body: rec.body || '',
    form_fields,
    raw_type,
    options,
  };
}

function splitRawUrlQuery(rawUrl: string): { base: string; query: string } {
  const idx = rawUrl.indexOf('?');
  if (idx < 0) return { base: rawUrl, query: '' };
  return { base: rawUrl.slice(0, idx), query: rawUrl.slice(idx + 1) };
}

function buildUrlFromParams(currentUrl: string, params: HTTPKeyValue[]): string {
  const { base } = splitRawUrlQuery(currentUrl);
  const active = params.filter((p) => p.enabled && p.key.trim() !== '');
  if (active.length === 0) return base;
  const qs = active
    .map((p) => `${p.key.trim()}=${p.value}`)
    .join('&');
  return `${base}?${qs}`;
}

function parseParamsFromUrl(nextUrl: string, prevParams: HTTPKeyValue[]): HTTPKeyValue[] {
  const { query } = splitRawUrlQuery(nextUrl);
  const disabledRows = prevParams.filter((p) => !p.enabled);
  if (!query) return disabledRows;
  const descMap = new Map<string, string>();
  for (const p of prevParams) {
    if (p.description && p.key) descMap.set(p.key, p.description);
  }
  const parsed: HTTPKeyValue[] = [];
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = eq >= 0 ? part.slice(0, eq) : part;
    const value = eq >= 0 ? part.slice(eq + 1) : '';
    parsed.push({
      key,
      value,
      description: descMap.get(key) || '',
      enabled: true,
    });
  }
  return [...parsed, ...disabledRows];
}

const KeyValueTable: React.FC<{
  rows: HTTPKeyValue[];
  onChange: (next: HTTPKeyValue[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  bulkSeparator?: ':' | '=';
  presets?: Array<{ label: string; key: string; value: string }>;
}> = ({
  rows,
  onChange,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
  bulkSeparator = ':',
  presets,
}) => {
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkText, setBulkText] = useState('');

  const addRow = (key = '', value = '') => {
    onChange([...rows, { key, value, description: '', enabled: true }]);
  };

  const enterBulkMode = () => {
    const lines = rows
      .filter((r) => r.key.trim() || r.value.trim())
      .map((r) => `${r.enabled ? '' : '// '}${r.key}${bulkSeparator} ${r.value}`);
    setBulkText(lines.join('\n'));
    setBulkMode(true);
  };

  const applyBulkAndExit = () => {
    const next: HTTPKeyValue[] = [];
    for (const rawLine of bulkText.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      let enabled = true;
      let line = trimmed;
      if (line.startsWith('//')) {
        enabled = false;
        line = line.slice(2).trim();
      } else if (line.startsWith('#')) {
        enabled = false;
        line = line.slice(1).trim();
      }
      const sepIdx = line.indexOf(bulkSeparator);
      const fallbackIdx = sepIdx >= 0 ? sepIdx : line.indexOf(bulkSeparator === ':' ? '=' : ':');
      if (fallbackIdx < 0) {
        next.push({ key: line, value: '', description: '', enabled });
      } else {
        next.push({
          key: line.slice(0, fallbackIdx).trim(),
          value: line.slice(fallbackIdx + 1).trim(),
          description: '',
          enabled,
        });
      }
    }
    onChange(next);
    setBulkMode(false);
  };

  // Always show a trailing blank placeholder row in grid mode (Postman UX)
  const displayRows: Array<HTTPKeyValue & { isPlaceholder?: boolean }> = [
    ...rows,
    { key: '', value: '', description: '', enabled: true, isPlaceholder: true },
  ];

  const updateCell = (
    idx: number,
    field: 'enabled' | 'key' | 'value' | 'description',
    val: string | boolean
  ) => {
    if (idx === rows.length) {
      // Typing in trailing placeholder row materializes a real row
      if (typeof val === 'string' && val === '') return;
      const newRow: HTTPKeyValue = {
        key: field === 'key' ? String(val) : '',
        value: field === 'value' ? String(val) : '',
        description: field === 'description' ? String(val) : '',
        enabled: field === 'enabled' ? Boolean(val) : true,
      };
      onChange([...rows, newRow]);
      return;
    }
    onChange(
      rows.map((r, i) => (i === idx ? { ...r, [field]: val } : r))
    );
  };

  return (
    <div className="space-y-2">
      {presets && presets.length > 0 && !bulkMode && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[var(--text-muted)]">快捷预设：</span>
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => addRow(p.key, p.value)}
              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              + {p.label}
            </button>
          ))}
        </div>
      )}

      {bulkMode ? (
        <div className="overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 px-3 py-1.5 text-[11px]">
            <span className="text-[var(--text-muted)]">
              每行一条 <code className="font-mono-code">Key{bulkSeparator}Value</code>，行首加{' '}
              <code className="font-mono-code">//</code> 表示禁用
            </span>
            <button
              type="button"
              onClick={applyBulkAndExit}
              className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              Key-Value Edit
            </button>
          </div>
          <textarea
            rows={6}
            autoFocus
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={`token${bulkSeparator} {{token}}\npage${bulkSeparator} 1`}
            className="w-full resize-y bg-transparent p-2.5 font-mono-code text-[11.5px] leading-relaxed text-[var(--text-primary)] outline-none"
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          {/* Postman-style Grid Header */}
          <div className="grid grid-cols-[30px_minmax(130px,1.1fr)_minmax(150px,1.3fr)_minmax(120px,1fr)_82px] border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/65 text-[11px] font-medium text-[var(--text-secondary)] select-none">
            <div className="border-r border-[var(--border-subtle)]" />
            <div className="border-r border-[var(--border-subtle)] px-2.5 py-1.5">Key</div>
            <div className="border-r border-[var(--border-subtle)] px-2.5 py-1.5">Value</div>
            <div className="border-r border-[var(--border-subtle)] px-2.5 py-1.5">Description</div>
            <div className="flex items-center justify-end px-2 py-1.5">
              <button
                type="button"
                onClick={enterBulkMode}
                className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer whitespace-nowrap"
              >
                Bulk Edit
              </button>
            </div>
          </div>

          {/* Grid Body */}
          <div className="divide-y divide-[var(--border-subtle)]">
            {displayRows.map((row, idx) => {
              const isPlaceholder = Boolean(row.isPlaceholder);
              return (
                <div
                  key={idx}
                  className={`group grid grid-cols-[30px_minmax(130px,1.1fr)_minmax(150px,1.3fr)_minmax(120px,1fr)_82px] items-center transition-colors ${
                    isPlaceholder
                      ? 'bg-[var(--bg-canvas)]'
                      : row.enabled
                        ? 'bg-[var(--bg-canvas)] hover:bg-[var(--bg-panel)]/35'
                        : 'bg-[var(--bg-sidebar)]/40 opacity-60'
                  }`}
                >
                  <div className="flex h-8 items-center justify-center border-r border-[var(--border-subtle)]">
                    {!isPlaceholder && (
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        onChange={(e) => updateCell(idx, 'enabled', e.target.checked)}
                        className="accent-[var(--accent)] cursor-pointer"
                      />
                    )}
                  </div>
                  <div className="border-r border-[var(--border-subtle)]">
                    <input
                      value={row.key}
                      onChange={(e) => updateCell(idx, 'key', e.target.value)}
                      placeholder={keyPlaceholder}
                      className="h-8 w-full bg-transparent px-2.5 font-mono-code text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/70 outline-none focus:bg-[var(--bg-panel)]/60"
                    />
                  </div>
                  <div className="border-r border-[var(--border-subtle)]">
                    <input
                      value={row.value}
                      onChange={(e) => updateCell(idx, 'value', e.target.value)}
                      placeholder={valuePlaceholder}
                      className="h-8 w-full bg-transparent px-2.5 font-mono-code text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/70 outline-none focus:bg-[var(--bg-panel)]/60"
                    />
                  </div>
                  <div className="border-r border-[var(--border-subtle)]">
                    <input
                      value={row.description || ''}
                      onChange={(e) => updateCell(idx, 'description', e.target.value)}
                      placeholder="Description"
                      className="h-8 w-full bg-transparent px-2.5 text-[11.5px] text-[var(--text-secondary)] placeholder:text-[var(--text-muted)]/60 outline-none focus:bg-[var(--bg-panel)]/60"
                    />
                  </div>
                  <div className="flex h-8 items-center justify-end px-2">
                    {!isPlaceholder && (
                      <button
                        type="button"
                        onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                        title="删除此行"
                        className="opacity-0 group-hover:opacity-100 flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] cursor-pointer transition-opacity"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export const HTTPWorkspace: React.FC<HTTPWorkspaceProps> = ({ env, onRefreshBootstrap }) => {
  const { settings, pushToast, confirmAction, openAIDrawer, setAIContext } =
    useWorkspaceStore();
  const theme = settings.theme;

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'saved' | 'history'>('saved');
  const [searchText, setSearchText] = useState('');

  const [savedList, setSavedList] = useState<HTTPSavedRequest[]>([]);
  const [historyList, setHistoryList] = useState<HTTPHistoryRecord[]>([]);
  const [draft, setDraft] = useState<RequestDraft>(emptyDraft);

  const [reqTab, setReqTab] = useState<'params' | 'headers' | 'auth' | 'body' | 'options'>('params');
  const [respTab, setRespTab] = useState<'body' | 'headers' | 'cookies' | 'req_headers'>('body');
  const [respViewMode, setRespViewMode] = useState<'pretty' | 'raw' | 'preview'>('pretty');

  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<HTTPExecuteResult | null>(null);
  const [execError, setExecError] = useState<string | null>(null);
  const [copiedResp, setCopiedResp] = useState(false);

  // Guard confirm dialog
  const [guardDecision, setGuardDecision] = useState<GuardDecision | null>(null);

  // Modals: Save/Edit Meta, cURL Import, cURL Export, Env Variables
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [editingMetaTarget, setEditingMetaTarget] = useState<HTTPSavedRequest | null>(null);
  const [saveName, setSaveName] = useState('');
  const [saveFolder, setSaveFolder] = useState('');
  const [savingReq, setSavingReq] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [folderRenameTarget, setFolderRenameTarget] = useState<string | null>(null);
  const [folderRenameValue, setFolderRenameValue] = useState('');
  const [renamingFolder, setRenamingFolder] = useState(false);
  const [folderCtxMenu, setFolderCtxMenu] = useState<{
    folder: string;
    x: number;
    y: number;
  } | null>(null);
  const folderCtxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!folderCtxMenu) return;
    const closeOnDown = (e: MouseEvent) => {
      if (folderCtxRef.current && folderCtxRef.current.contains(e.target as Node)) return;
      setFolderCtxMenu(null);
    };
    const closeOnKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFolderCtxMenu(null);
    };
    const close = () => setFolderCtxMenu(null);
    window.addEventListener('mousedown', closeOnDown);
    window.addEventListener('keydown', closeOnKey);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', closeOnDown);
      window.removeEventListener('keydown', closeOnKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [folderCtxMenu]);

  const [curlImportOpen, setCurlImportOpen] = useState(false);
  const [curlInput, setCurlInput] = useState('');
  const [curlExportOpen, setCurlExportOpen] = useState(false);
  const [curlResolveEnv, setCurlResolveEnv] = useState(true);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const [envVarsOpen, setEnvVarsOpen] = useState(false);
  const [envVarRows, setEnvVarRows] = useState<Array<{ key: string; value: string }>>([]);
  const [savingVars, setSavingVars] = useState(false);

  const loadSidebarData = useCallback(async () => {
    try {
      const [saved, hist] = await Promise.all([api.listHTTPRequests(), api.listHTTPHistory(50)]);
      setSavedList(saved);
      setHistoryList(hist);
    } catch {
      // ignore initial fetch error
    }
  }, []);

  useEffect(() => {
    void loadSidebarData();
  }, [loadSidebarData]);

  // Sync env variable draft when env changes
  useEffect(() => {
    const vars = env?.variables || {};
    setEnvVarRows(Object.entries(vars).map(([key, value]) => ({ key, value })));
  }, [env]);

  // Register AI Context so Cmd+J understands current HTTP request & response
  useEffect(() => {
    const envVars = env?.variables || {};
    const resolvedPreview = substituteEnvVarsClient(draft.url, envVars);
    const lines = [
      `模块: HTTP / API 调试器`,
      env ? `当前环境: ${env.name} (${env.level})` : '',
      `请求: ${draft.method} ${draft.url}`,
      resolvedPreview !== draft.url ? `解析后 URL: ${resolvedPreview}` : '',
      draft.body_type !== 'none' && draft.body ? `请求体 (${draft.body_type}):\n${draft.body.slice(0, 2000)}` : '',
      result
        ? `最近响应: ${result.status_code} ${result.status_text} (${result.duration_ms}ms, ${formatBytes(result.size_bytes)})\n响应体:\n${result.body.slice(0, 3000)}`
        : execError
          ? `最近错误: ${execError}`
          : '',
    ].filter(Boolean);
    setAIContext(
      {
        source: 'general',
        label: `HTTP · ${draft.method} ${draft.url || '/'}`,
        text: lines.join('\n'),
      },
      null
    );
  }, [draft, env, result, execError, setAIContext]);

  const envVars = env?.variables || {};
  const envVarCount = Object.keys(envVars).length;

  const liveURLPreview = useMemo(() => {
    if (!draft.url.includes('{{')) return null;
    const resolved = substituteEnvVarsClient(draft.url, envVars);
    const missing: string[] = [];
    resolved.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, k) => {
      if (!missing.includes(k)) missing.push(k);
      return '';
    });
    return { resolved, missing };
  }, [draft.url, envVars]);

  const buildPayload = (confirmed = false): HTTPExecutePayload => ({
    env_id: env?.id,
    method: draft.method,
    url: draft.url,
    params: draft.params,
    headers: draft.headers,
    auth: draft.auth,
    body_type: draft.body_type,
    body: draft.body,
    form_fields: draft.form_fields,
    raw_type: draft.raw_type,
    options: draft.options,
    confirmed,
  });

  const handleSend = async (confirmed = false) => {
    if (!draft.url.trim()) {
      pushToast({ kind: 'warning', title: '请输入请求 URL' });
      return;
    }
    setSending(true);
    setExecError(null);
    try {
      const res = await api.executeHTTP(buildPayload(confirmed));
      setResult(res);
      setRespTab('body');
      setRespViewMode(res.is_binary ? 'raw' : 'pretty');
      void loadSidebarData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.guard?.action === 'require_confirm') {
        setGuardDecision(err.guard);
        setSending(false);
        return;
      }
      const msg = (err as Error).message || '请求发送失败';
      setExecError(msg);
      pushToast({ kind: 'error', title: 'HTTP 请求失败', detail: msg });
      void loadSidebarData();
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleSend(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleSaveRequest = async (asNew = false) => {
    if (draft.savedId && !asNew) {
      setSavingReq(true);
      try {
        const updated = await api.updateHTTPRequest(draft.savedId, {
          folder: draft.folder,
          name: draft.name,
          method: draft.method,
          url: draft.url,
          params_json: JSON.stringify(draft.params),
          headers_json: JSON.stringify(draft.headers),
          auth_json: JSON.stringify(draft.auth),
          body_type: draft.body_type,
          body: draft.body,
          options_json: JSON.stringify({
            ...draft.options,
            form_fields: draft.form_fields,
            raw_type: draft.raw_type,
          }),
        });
        setDraft((prev) => ({ ...prev, savedId: updated.id }));
        pushToast({ kind: 'success', title: `已更新接口：${updated.name}` });
        void loadSidebarData();
      } catch (err) {
        pushToast({ kind: 'error', title: '保存失败', detail: (err as Error).message });
      } finally {
        setSavingReq(false);
      }
      return;
    }

    setEditingMetaTarget(null);
    setSaveName(draft.name === '未命名请求' ? draft.url || '新建接口' : draft.name);
    setSaveFolder(draft.folder);
    setSaveModalOpen(true);
  };

  const openEditSavedMeta = (item: HTTPSavedRequest) => {
    setEditingMetaTarget(item);
    setSaveName(item.name);
    setSaveFolder(item.folder || '');
    setSaveModalOpen(true);
  };

  const submitSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = saveName.trim();
    if (!title) return;
    setSavingReq(true);
    try {
      if (editingMetaTarget) {
        const updated = await api.updateHTTPRequest(editingMetaTarget.id, {
          folder: saveFolder.trim(),
          name: title,
          method: editingMetaTarget.method,
          url: editingMetaTarget.url,
          params_json: editingMetaTarget.params_json,
          headers_json: editingMetaTarget.headers_json,
          auth_json: editingMetaTarget.auth_json,
          body_type: editingMetaTarget.body_type,
          body: editingMetaTarget.body,
          options_json: editingMetaTarget.options_json,
        });
        if (draft.savedId === updated.id) {
          setDraft((prev) => ({ ...prev, name: updated.name, folder: updated.folder }));
        }
        setSaveModalOpen(false);
        setEditingMetaTarget(null);
        pushToast({ kind: 'success', title: `已更新：${updated.name}` });
        void loadSidebarData();
      } else {
        const created = await api.createHTTPRequest({
          folder: saveFolder.trim(),
          name: title,
          method: draft.method,
          url: draft.url,
          params_json: JSON.stringify(draft.params),
          headers_json: JSON.stringify(draft.headers),
          auth_json: JSON.stringify(draft.auth),
          body_type: draft.body_type,
          body: draft.body,
          options_json: JSON.stringify({
            ...draft.options,
            form_fields: draft.form_fields,
            raw_type: draft.raw_type,
          }),
        });
        setDraft((prev) => ({ ...prev, savedId: created.id, name: created.name, folder: created.folder }));
        setSaveModalOpen(false);
        pushToast({ kind: 'success', title: `已保存接口：${created.name}` });
        void loadSidebarData();
      }
    } catch (err) {
      pushToast({ kind: 'error', title: '保存失败', detail: (err as Error).message });
    } finally {
      setSavingReq(false);
    }
  };

  const handleDeleteSaved = async (item: HTTPSavedRequest) => {
    const ok = await confirmAction({
      title: '删除已保存接口',
      description: `确定要删除「${item.name}」吗？`,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteHTTPRequest(item.id);
      if (draft.savedId === item.id) {
        setDraft((prev) => ({ ...prev, savedId: undefined }));
      }
      pushToast({ kind: 'info', title: `已删除：${item.name}` });
      void loadSidebarData();
    } catch (err) {
      pushToast({ kind: 'error', title: '删除失败', detail: (err as Error).message });
    }
  };

  const handleNewRequestInFolder = (folder: string) => {
    const next = emptyDraft();
    next.folder = folder;
    setDraft(next);
    setResult(null);
    setExecError(null);
  };

  const openRenameFolder = (folder: string) => {
    setFolderRenameTarget(folder);
    setFolderRenameValue(folder);
  };

  const submitRenameFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderRenameTarget) return;
    const oldName = folderRenameTarget;
    const nextName = folderRenameValue.trim();
    if (!nextName) {
      pushToast({ kind: 'warning', title: '分组名称不能为空' });
      return;
    }
    if (nextName === oldName) {
      setFolderRenameTarget(null);
      return;
    }
    const targets = savedList.filter((item) => (item.folder || '').trim() === oldName);
    if (targets.length === 0) {
      setFolderRenameTarget(null);
      return;
    }
    setRenamingFolder(true);
    try {
      await Promise.all(
        targets.map((item) =>
          api.updateHTTPRequest(item.id, {
            folder: nextName,
            name: item.name,
            method: item.method,
            url: item.url,
            params_json: item.params_json,
            headers_json: item.headers_json,
            auth_json: item.auth_json,
            body_type: item.body_type,
            body: item.body,
            options_json: item.options_json,
          })
        )
      );
      setCollapsedFolders((prev) => {
        const copy = { ...prev };
        if (copy[oldName] !== undefined) {
          copy[nextName] = copy[oldName];
          delete copy[oldName];
        }
        return copy;
      });
      if ((draft.folder || '').trim() === oldName) {
        setDraft((prev) => ({ ...prev, folder: nextName }));
      }
      setFolderRenameTarget(null);
      pushToast({ kind: 'success', title: `已重命名分组：${nextName}` });
      void loadSidebarData();
    } catch (err) {
      pushToast({ kind: 'error', title: '重命名分组失败', detail: (err as Error).message });
    } finally {
      setRenamingFolder(false);
    }
  };

  const handleDissolveFolder = async (folder: string) => {
    const targets = savedList.filter((item) => (item.folder || '').trim() === folder);
    if (targets.length === 0) return;
    const ok = await confirmAction({
      title: '解散分组',
      description: `确定要解散分组「${folder}」吗？组内的接口不会被删除，会移至「未分组」。`,
      confirmText: '确认解散',
      danger: false,
    });
    if (!ok) return;
    try {
      await Promise.all(
        targets.map((item) =>
          api.updateHTTPRequest(item.id, {
            folder: '',
            name: item.name,
            method: item.method,
            url: item.url,
            params_json: item.params_json,
            headers_json: item.headers_json,
            auth_json: item.auth_json,
            body_type: item.body_type,
            body: item.body,
            options_json: item.options_json,
          })
        )
      );
      if ((draft.folder || '').trim() === folder) {
        setDraft((prev) => ({ ...prev, folder: '' }));
      }
      pushToast({ kind: 'info', title: `已解散分组：${folder}` });
      void loadSidebarData();
    } catch (err) {
      pushToast({ kind: 'error', title: '解散分组失败', detail: (err as Error).message });
    }
  };

  const handleImportCurl = () => {
    try {
      const parsed = parseCurlCommand(curlInput);
      setDraft((prev) => ({
        ...prev,
        ...parsed,
        name: prev.savedId ? prev.name : parsed.url.replace(/^https?:\/\//, '').slice(0, 48) || '导入的接口',
      }));
      if (parsed.body_type !== 'none') {
        setReqTab('body');
      } else if (parsed.params.length > 0) {
        setReqTab('params');
      } else if (parsed.headers.length > 0) {
        setReqTab('headers');
      }
      setCurlImportOpen(false);
      setCurlInput('');
      pushToast({ kind: 'success', title: `已解析 cURL：${parsed.method} ${parsed.url}` });
    } catch (err) {
      pushToast({ kind: 'error', title: '解析 cURL 失败', detail: (err as Error).message });
    }
  };

  const exportedCurl = useMemo(
    () => buildCurlCommand(draft, curlResolveEnv ? envVars : undefined),
    [draft, curlResolveEnv, envVars]
  );

  const handleSaveEnvVars = async () => {
    if (!env) return;
    setSavingVars(true);
    try {
      const nextVars: Record<string, string> = {};
      for (const row of envVarRows) {
        const k = row.key.trim();
        if (k) nextVars[k] = row.value;
      }
      await api.updateEnvironmentVariables(env.id, nextVars);
      onRefreshBootstrap();
      setEnvVarsOpen(false);
      pushToast({ kind: 'success', title: `已更新「${env.name}」环境变量` });
    } catch (err) {
      pushToast({ kind: 'error', title: '保存环境变量失败', detail: (err as Error).message });
    } finally {
      setSavingVars(false);
    }
  };

  const prettyRes = useMemo(() => {
    if (!result) return { formatted: '', lang: 'plaintext' };
    return tryPrettyBody(result.body, result.content_type || '');
  }, [result]);

  const filteredSaved = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return savedList;
    return savedList.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        item.method.toLowerCase().includes(q) ||
        item.folder.toLowerCase().includes(q)
    );
  }, [savedList, searchText]);

  const existingFolders = useMemo(() => {
    const set = new Set<string>();
    for (const item of savedList) {
      const f = (item.folder || '').trim();
      if (f) set.add(f);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [savedList]);

  const groupedSaved = useMemo(() => {
    const map = new Map<string, HTTPSavedRequest[]>();
    for (const item of filteredSaved) {
      const key = (item.folder || '').trim();
      const arr = map.get(key) ?? [];
      arr.push(item);
      map.set(key, arr);
    }
    const namedGroups: Array<{ folder: string; items: HTTPSavedRequest[] }> = [];
    for (const [folder, items] of map.entries()) {
      if (folder) namedGroups.push({ folder, items });
    }
    namedGroups.sort((a, b) => a.folder.localeCompare(b.folder, 'zh-CN'));
    const ungrouped = map.get('') ?? [];
    return { namedGroups, ungrouped };
  }, [filteredSaved]);

  const filteredHistory = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return historyList;
    return historyList.filter(
      (item) =>
        item.url.toLowerCase().includes(q) ||
        item.resolved_url.toLowerCase().includes(q) ||
        item.method.toLowerCase().includes(q)
    );
  }, [historyList, searchText]);

  const restoreFromHistory = (h: HTTPHistoryRecord) => {
    try {
      const snap = JSON.parse(h.request_json || '{}') as Partial<HTTPExecutePayload>;
      setDraft({
        name: h.url,
        folder: '',
        method: (snap.method || h.method || 'GET') as HTTPMethod,
        url: snap.url || h.url || '',
        params: Array.isArray(snap.params) ? snap.params : [],
        headers: Array.isArray(snap.headers) ? snap.headers : [],
        auth: snap.auth || { type: 'none' },
        body_type: (snap.body_type || 'none') as HTTPBodyType,
        body: snap.body || '',
        form_fields: Array.isArray(snap.form_fields) ? snap.form_fields : [],
        raw_type: snap.raw_type || 'text/plain; charset=utf-8',
        options: snap.options || { timeout_ms: 15000, follow_redirects: true, skip_tls_verify: false },
      });
    } catch {
      setDraft((prev) => ({
        ...prev,
        savedId: undefined,
        method: h.method as HTTPMethod,
        url: h.url,
      }));
    }
  };

  const formatRequestJSON = () => {
    try {
      const parsed = JSON.parse(draft.body);
      setDraft((prev) => ({ ...prev, body: JSON.stringify(parsed, null, 2) }));
    } catch (err) {
      pushToast({ kind: 'warning', title: 'JSON 格式有误', detail: (err as Error).message });
    }
  };

  const bodyLang =
    draft.body_type === 'json'
      ? 'json'
      : draft.raw_type.includes('xml')
        ? 'xml'
        : draft.raw_type.includes('html')
          ? 'html'
          : 'plaintext';

  return (
    <div className="flex h-full overflow-hidden bg-[var(--bg-canvas)] text-xs">
      {/* Left Sidebar: Saved Collections & History (Option B Compact IDE Tree) */}
      {sidebarOpen && (
        <aside className="flex w-[272px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
          <div className="space-y-1.5 border-b border-[var(--border-subtle)] p-2">
            <div className="flex items-center gap-1.5">
              <div className="flex flex-1 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-shell)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSidebarTab('saved')}
                  className={`inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 cursor-pointer transition-colors ${
                    sidebarTab === 'saved'
                      ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <FolderOpen className="h-3 w-3 shrink-0" />
                  <span>收藏</span>
                  <span className="font-mono-code text-[10.5px] opacity-65 tabular-nums">
                    ({savedList.length})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarTab('history')}
                  className={`inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 cursor-pointer transition-colors ${
                    sidebarTab === 'history'
                      ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <History className="h-3 w-3 shrink-0" />
                  <span>历史</span>
                  <span className="font-mono-code text-[10.5px] opacity-65 tabular-nums">
                    ({historyList.length})
                  </span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDraft(emptyDraft());
                  setResult(null);
                  setExecError(null);
                }}
                title="新建空白请求"
                aria-label="新建空白请求"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              </button>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                strokeWidth={1.75}
              />
              <input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜索接口或路径..."
                className="h-7 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] pl-7 pr-6 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)] transition-colors"
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText('')}
                  aria-label="清除筛选"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {sidebarTab === 'saved' ? (
              filteredSaved.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] mx-0.5 mt-1 px-3 py-6 text-center text-[11px] text-[var(--text-muted)]">
                  暂无保存的接口，可点上方「收藏」或导入 cURL。
                </div>
              ) : (
                (() => {
                  const renderSavedRow = (item: HTTPSavedRequest) => {
                    const active = draft.savedId === item.id;
                    return (
                      <div
                        key={item.id}
                        title={`${item.name}\n${item.method} ${item.url}`}
                        onClick={() => {
                          setDraft(parseSavedRecord(item));
                          setResult(null);
                          setExecError(null);
                        }}
                        className={`group relative flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]'
                        }`}
                      >
                        <span
                          className={`w-10 shrink-0 rounded py-0.5 text-center font-mono-code text-[10px] font-bold leading-none ${methodPillClass(
                            item.method
                          )}`}
                        >
                          {shortMethodLabel(item.method)}
                        </span>
                        <span
                          className={`min-w-0 flex-1 truncate text-xs leading-snug ${
                            active
                              ? 'font-semibold text-[var(--text-primary)]'
                              : 'font-medium text-[var(--text-primary)]'
                          }`}
                        >
                          {item.name}
                        </span>
                        <div
                          className={`absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 rounded-md px-0.5 py-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto ${
                            active ? 'bg-[var(--bg-active)]' : 'bg-[var(--bg-hover)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditSavedMeta(item);
                            }}
                            title="修改名称或分组"
                            aria-label={`编辑接口 ${item.name}`}
                            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteSaved(item);
                            }}
                            title="删除接口"
                            aria-label={`删除接口 ${item.name}`}
                            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  };

                  const hasFolders = groupedSaved.namedGroups.length > 0;
                  return (
                    <div className="space-y-1.5">
                      {groupedSaved.namedGroups.map(({ folder, items }) => {
                        const isCollapsed = Boolean(collapsedFolders[folder]) && !searchText.trim();
                        return (
                          <div key={folder}>
                            <div
                              onClick={() =>
                                setCollapsedFolders((prev) => ({ ...prev, [folder]: !isCollapsed }))
                              }
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
                                const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 160));
                                setFolderCtxMenu({ folder, x, y });
                              }}
                              className="group relative flex h-7 w-full items-center justify-between gap-1.5 rounded-lg bg-[var(--bg-hover)]/75 px-2 text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                            >
                              <span className="flex items-center gap-1.5 min-w-0 pr-8 group-hover:pr-16">
                                {isCollapsed ? (
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                )}
                                <Folder
                                  className="h-3.5 w-3.5 shrink-0 text-[var(--ds-http)]"
                                  strokeWidth={1.85}
                                />
                                <span className="truncate">{folder}</span>
                              </span>
                              <span className="font-mono-code text-[11px] font-medium text-[var(--text-muted)] tabular-nums group-hover:opacity-0 transition-opacity">
                                {items.length}
                              </span>
                              <div className="absolute right-1 flex items-center gap-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto">
                                <button
                                  type="button"
                                  title="在此分组新建接口"
                                  aria-label={`在分组 ${folder} 新建接口`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleNewRequestInFolder(folder);
                                  }}
                                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)] cursor-pointer"
                                >
                                  <Plus className="h-3 w-3" strokeWidth={2} />
                                </button>
                                <button
                                  type="button"
                                  title="重命名分组"
                                  aria-label={`重命名分组 ${folder}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openRenameFolder(folder);
                                  }}
                                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--accent)] cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="解散分组（保留接口）"
                                  aria-label={`解散分组 ${folder}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDissolveFolder(folder);
                                  }}
                                  className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
                                >
                                  <FolderMinus className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                            {!isCollapsed && (
                              <div className="ml-3.5 mt-1 space-y-0.5 border-l border-[var(--border-strong)]/60 pl-2">
                                {items.map((item) => renderSavedRow(item))}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {groupedSaved.ungrouped.length > 0 && (
                        <div>
                          {hasFolders && (
                            <div className="flex items-center justify-between px-2 pt-1.5 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                              <span>未分组</span>
                              <span className="font-mono-code tabular-nums">
                                {groupedSaved.ungrouped.length}
                              </span>
                            </div>
                          )}
                          <div className="space-y-0.5">
                            {groupedSaved.ungrouped.map((item) => renderSavedRow(item))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()
              )
            ) : (
              <>
                {historyList.length > 0 && (
                  <div className="flex items-center justify-between px-1 pb-0.5 text-[11px] text-[var(--text-muted)]">
                    <span className="tabular-nums">共 {filteredHistory.length} 条记录</span>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.clearHTTPHistory();
                        setHistoryList([]);
                      }}
                      className="text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                    >
                      清空历史
                    </button>
                  </div>
                )}
                {filteredHistory.length === 0 ? (
                  <div className="px-3 py-8 text-center text-[11px] text-[var(--text-muted)]">
                    暂无调用历史
                  </div>
                ) : (
                  <div className="space-y-1">
                    {filteredHistory.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        title={`${h.method} ${h.url}`}
                        onClick={() => restoreFromHistory(h)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-left hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/40 cursor-pointer transition-colors"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-10 shrink-0 rounded py-0.5 text-center font-mono-code text-[10px] font-bold leading-none ${methodPillClass(
                                h.method
                              )}`}
                            >
                              {shortMethodLabel(h.method)}
                            </span>
                            <span className="truncate font-mono-code text-[11.5px] text-[var(--text-primary)]">
                              {formatCompactUrlPath(h.url)}
                            </span>
                          </div>
                          {h.status_code > 0 ? (
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono-code text-[10px] font-semibold leading-none ${statusBadgeClass(
                                h.status_code
                              )}`}
                            >
                              {h.status_code}
                            </span>
                          ) : (
                            <span className="shrink-0 rounded bg-[var(--danger-soft)] px-1.5 py-0.5 font-mono-code text-[10px] font-semibold leading-none text-[var(--danger)]">
                              ERR
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center justify-between pl-12 font-mono-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
                          <span>{h.duration_ms}ms</span>
                          <span>
                            {new Date(h.created_at).toLocaleTimeString('zh-CN', { hour12: false })}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      )}

      {/* Main Workbench */}
      <div className="flex flex-1 min-w-0 flex-col overflow-hidden">
        {/* Compact Action Header + Postman-Style URL Bar */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 pt-2 pb-2 space-y-2 shrink-0">
          {/* Top bar: sidebar toggle, title/env pill, save/cURL/vars */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                title={sidebarOpen ? '收起接口列表' : '展开接口列表'}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {sidebarOpen ? (
                  <PanelLeftClose className="h-3.5 w-3.5" />
                ) : (
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                )}
              </button>

              <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                {draft.savedId
                  ? `${draft.folder ? `${draft.folder} / ` : ''}${draft.name}`
                  : '新建请求'}
              </span>

              {env && (
                <span className="inline-flex items-center gap-1.5 rounded bg-[var(--bg-panel)] px-2 py-0.5 border border-[var(--border-subtle)] text-[11px] shrink-0">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: env.color || '#10b981' }}
                  />
                  <span className="text-[var(--text-secondary)]">{env.name}</span>
                  {env.read_only_default && (
                    <span className="inline-flex items-center gap-0.5 text-[var(--danger)]">
                      <Lock className="h-2.5 w-2.5" />
                      只读
                    </span>
                  )}
                </span>
              )}
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-[var(--success)] shrink-0">
                <Globe className="h-3 w-3" />
                免 CORS
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={savingReq}
                onClick={() => void handleSaveRequest(false)}
                title={draft.savedId ? '保存修改到接口列表' : '保存到接口列表'}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{draft.savedId ? '保存' : '收藏'}</span>
              </button>

              <button
                type="button"
                onClick={() => setCurlImportOpen(true)}
                title="从 cURL 命令一键导入请求"
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>导入 cURL</span>
              </button>

              <button
                type="button"
                onClick={() => setCurlExportOpen(true)}
                title="导出当前请求为 cURL"
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>导出 cURL</span>
              </button>

              <button
                type="button"
                onClick={() => setEnvVarsOpen((v) => !v)}
                title="查看或编辑当前顶栏环境的 {{变量}}"
                className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11.5px] cursor-pointer transition-colors ${
                  envVarsOpen
                    ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Variable className="h-3.5 w-3.5" />
                <span>变量 ({envVarCount})</span>
              </button>
            </div>
          </div>

          {/* Postman-style Method + URL Bar + Send Button */}
          <div className="flex items-center gap-2">
            <div className="flex flex-1 min-w-0 items-center overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] focus-within:border-[var(--accent)] transition-colors">
              <select
                value={draft.method}
                onChange={(e) => setDraft((prev) => ({ ...prev, method: e.target.value as HTTPMethod }))}
                className={`h-9 shrink-0 bg-transparent pl-3 pr-2 font-mono-code text-xs font-bold leading-9 outline-none cursor-pointer ${methodColorClass(
                  draft.method
                )}`}
              >
                {HTTP_METHODS.map((m) => (
                  <option key={m} value={m} className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                    {m}
                  </option>
                ))}
              </select>
              <span className="h-5 w-px bg-[var(--border-subtle)]" />
              <input
                value={draft.url}
                onChange={(e) => {
                  const nextUrl = e.target.value;
                  setDraft((prev) => ({
                    ...prev,
                    url: nextUrl,
                    params: nextUrl.includes('?') ? parseParamsFromUrl(nextUrl, prev.params) : prev.params.filter((p) => !p.enabled),
                  }));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSend(false);
                  }
                }}
                placeholder="输入请求 URL，支持 {{base_url}}/api/v1/..."
                className="h-9 flex-1 min-w-0 bg-transparent px-3 font-mono-code text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>

            <button
              type="button"
              disabled={sending}
              onClick={() => void handleSend(false)}
              title={`发送请求 (${formatShortcut('Enter')})`}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-5 text-xs font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer transition-colors"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>{sending ? '发送中...' : '发送'}</span>
            </button>
          </div>

          {liveURLPreview && (
            <div className="flex items-center gap-2 truncate font-mono-code text-[11px] text-[var(--text-muted)] px-0.5">
              <span>解析预览：</span>
              <span className="text-[var(--text-secondary)] truncate">{liveURLPreview.resolved}</span>
              {liveURLPreview.missing.length > 0 && (
                <span className="inline-flex items-center gap-1.5 shrink-0 text-[var(--danger)]">
                  <span>未定义变量：{liveURLPreview.missing.join(', ')}</span>
                  {env && (
                    <button
                      type="button"
                      onClick={() => {
                        setEnvVarsOpen(true);
                        const missingKeys = liveURLPreview.missing.filter(
                          (k) => !envVarRows.some((r) => r.key.trim() === k)
                        );
                        if (missingKeys.length > 0) {
                          setEnvVarRows((prev) => [
                            ...prev,
                            ...missingKeys.map((k) => ({
                              key: k,
                              value: k === 'base_url' ? 'http://127.0.0.1:8080' : '',
                            })),
                          ]);
                        }
                      }}
                      className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 font-sans text-[11px] font-medium text-[var(--danger)] hover:opacity-85 cursor-pointer"
                    >
                      配置变量
                    </button>
                  )}
                </span>
              )}
            </div>
          )}

          {/* Inline Environment Variables Drawer */}
          {envVarsOpen && env && (
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-sidebar)] p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-[var(--text-primary)]">
                    「{env.name}」环境变量
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    在 URL、Header、Auth、Body 中使用 <code className="font-mono-code text-[var(--accent)]">{'{{变量名}}'}</code> 引用
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {!envVarRows.some((r) => r.key.trim() === 'base_url') && (
                    <button
                      type="button"
                      onClick={() =>
                        setEnvVarRows((prev) => [...prev, { key: 'base_url', value: 'http://127.0.0.1:8080' }])
                      }
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      + base_url
                    </button>
                  )}
                  {!envVarRows.some((r) => r.key.trim() === 'token') && (
                    <button
                      type="button"
                      onClick={() => setEnvVarRows((prev) => [...prev, { key: 'token', value: '' }])}
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      + token
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEnvVarRows((prev) => [...prev, { key: '', value: '' }])}
                    className="inline-flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[11px] text-[var(--accent)] cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    添加
                  </button>
                </div>
              </div>

              {envVarRows.length === 0 ? (
                <div className="py-2 text-center text-[11px] text-[var(--text-muted)]">
                  当前环境暂无变量，点击上方「+ base_url」「+ token」快速添加。
                </div>
              ) : (
                <div className="max-h-40 overflow-y-auto space-y-1.5">
                  {envVarRows.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <input
                        value={row.key}
                        onChange={(e) =>
                          setEnvVarRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r))
                          )
                        }
                        placeholder="变量名 (如 base_url)"
                        className="h-7 w-44 shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                      />
                      <input
                        value={row.value}
                        onChange={(e) =>
                          setEnvVarRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r))
                          )
                        }
                        placeholder="变量值"
                        className="h-7 flex-1 min-w-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="button"
                        onClick={() => setEnvVarRows((prev) => prev.filter((_, i) => i !== idx))}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEnvVarsOpen(false)}
                  className="h-7 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-[11px] text-[var(--text-secondary)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingVars}
                  onClick={() => void handleSaveEnvVars()}
                  className="h-7 rounded bg-[var(--accent)] px-3 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                >
                  {savingVars ? '保存中...' : '加密保存变量'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Split Workbench: Top Request Config / Bottom Response Viewer */}
        <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
          {/* Request Config Pane */}
          <div className="flex h-[46%] min-h-[210px] flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            <div className="flex items-center justify-between px-3 pt-1.5 pb-1 shrink-0">
              <div className="flex items-center gap-1">
                {(
                  [
                    {
                      k: 'params',
                      label: 'Params',
                      count: draft.params.filter((p) => p.enabled && p.key).length,
                      dot: draft.params.some((p) => p.enabled && p.key.trim() !== ''),
                    },
                    {
                      k: 'auth',
                      label: 'Authorization',
                      count: 0,
                      dot: draft.auth.type !== 'none',
                    },
                    {
                      k: 'headers',
                      label: 'Headers',
                      count: draft.headers.filter((h) => h.enabled && h.key).length,
                      dot: draft.headers.some((h) => h.enabled && h.key.trim() !== ''),
                    },
                    {
                      k: 'body',
                      label: 'Body',
                      count: 0,
                      dot: draft.body_type !== 'none',
                    },
                    {
                      k: 'options',
                      label: 'Settings',
                      count: 0,
                      dot: false,
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.k}
                    type="button"
                    onClick={() => setReqTab(item.k)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                      reqTab === item.k
                        ? 'bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>{item.label}</span>
                    {item.count > 0 && (
                      <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                        {item.count}
                      </span>
                    )}
                    {item.dot && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
                    )}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                {reqTab === 'body' && draft.body_type === 'json' && (
                  <button
                    type="button"
                    onClick={formatRequestJSON}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    <FileJson className="h-3 w-3" />
                    Beautify
                  </button>
                )}
                {result && (
                  <button
                    type="button"
                    onClick={() => setRespTab('cookies')}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Cookies{result.cookies.length > 0 ? ` (${result.cookies.length})` : ''}
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto px-3 pt-1 pb-3">
              {reqTab === 'params' && (
                <KeyValueTable
                  rows={draft.params}
                  bulkSeparator="="
                  onChange={(params) =>
                    setDraft((prev) => ({
                      ...prev,
                      params,
                      url: buildUrlFromParams(prev.url, params),
                    }))
                  }
                  keyPlaceholder="Key"
                  valuePlaceholder="Value"
                />
              )}

              {reqTab === 'headers' && (
                <KeyValueTable
                  rows={draft.headers}
                  bulkSeparator=":"
                  onChange={(headers) => setDraft((prev) => ({ ...prev, headers }))}
                  keyPlaceholder="Key"
                  valuePlaceholder="Value"
                  presets={[
                    { label: 'JSON', key: 'Content-Type', value: 'application/json' },
                    { label: 'Bearer', key: 'Authorization', value: 'Bearer {{token}}' },
                    { label: 'User-Agent', key: 'User-Agent', value: 'DevDock-HTTP/1.0' },
                  ]}
                />
              )}

              {reqTab === 'auth' && (
                <div className="max-w-xl space-y-3">
                  <div className="flex items-center gap-2">
                    <span className="w-20 text-[11px] text-[var(--text-muted)]">认证类型</span>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          ['none', '无认证'],
                          ['bearer', 'Bearer Token'],
                          ['basic', 'Basic Auth'],
                          ['apikey', 'API Key'],
                        ] as Array<[HTTPAuthType, string]>
                      ).map(([t, label]) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setDraft((prev) => ({ ...prev, auth: { ...prev.auth, type: t } }))}
                          className={`rounded-md border px-2.5 py-1 text-[11px] cursor-pointer transition-colors ${
                            draft.auth.type === t
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {draft.auth.type === 'bearer' && (
                    <div className="flex items-center gap-2">
                      <span className="w-20 text-[11px] text-[var(--text-muted)]">Token</span>
                      <input
                        value={draft.auth.token || ''}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, auth: { ...prev.auth, token: e.target.value } }))
                        }
                        placeholder="输入 Token，支持引用 {{token}}"
                        className="h-8 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                  )}

                  {draft.auth.type === 'basic' && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="w-20 text-[11px] text-[var(--text-muted)]">用户名</span>
                        <input
                          value={draft.auth.username || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              auth: { ...prev.auth, username: e.target.value },
                            }))
                          }
                          className="h-8 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-20 text-[11px] text-[var(--text-muted)]">密码</span>
                        <input
                          type="password"
                          value={draft.auth.password || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              auth: { ...prev.auth, password: e.target.value },
                            }))
                          }
                          className="h-8 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </div>
                  )}

                  {draft.auth.type === 'apikey' && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="w-20 text-[11px] text-[var(--text-muted)]">Key</span>
                        <input
                          value={draft.auth.key || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, auth: { ...prev.auth, key: e.target.value } }))
                          }
                          placeholder="如 X-API-Key"
                          className="h-8 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-20 text-[11px] text-[var(--text-muted)]">Value</span>
                        <input
                          value={draft.auth.value || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, auth: { ...prev.auth, value: e.target.value } }))
                          }
                          placeholder="支持 {{api_key}}"
                          className="h-8 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-20 text-[11px] text-[var(--text-muted)]">位置</span>
                        <select
                          value={draft.auth.in || 'header'}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              auth: { ...prev.auth, in: e.target.value as 'header' | 'query' },
                            }))
                          }
                          className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none"
                        >
                          <option value="header">Header</option>
                          <option value="query">Query Param</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {draft.auth.type === 'none' && (
                    <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>当前请求不额外注入认证头，如需自定义也可直接在 Headers 中添加。</span>
                    </div>
                  )}
                </div>
              )}

              {reqTab === 'body' && (
                <div className="flex h-full flex-col gap-2.5">
                  <div className="flex flex-wrap items-center gap-4 py-0.5 shrink-0">
                    {(
                      [
                        { id: 'none', label: 'none', active: draft.body_type === 'none' },
                        { id: 'multipart', label: 'form-data', active: draft.body_type === 'multipart' },
                        {
                          id: 'urlencoded',
                          label: 'x-www-form-urlencoded',
                          active: draft.body_type === 'urlencoded',
                        },
                        {
                          id: 'raw',
                          label: 'raw',
                          active: draft.body_type === 'json' || draft.body_type === 'raw',
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          if (opt.id === 'raw') {
                            setDraft((prev) => ({
                              ...prev,
                              body_type:
                                prev.body_type === 'json' || prev.body_type === 'raw'
                                  ? prev.body_type
                                  : 'json',
                            }));
                          } else {
                            setDraft((prev) => ({ ...prev, body_type: opt.id }));
                          }
                        }}
                        className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-primary)] cursor-pointer select-none"
                      >
                        <span
                          className={`flex h-3.5 w-3.5 items-center justify-center rounded-full border transition-colors ${
                            opt.active
                              ? 'border-[var(--accent)] bg-[var(--accent)]'
                              : 'border-[var(--border-strong)] bg-transparent'
                          }`}
                        >
                          {opt.active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                        </span>
                        <span className={opt.active ? 'font-medium' : 'text-[var(--text-secondary)]'}>
                          {opt.label}
                        </span>
                      </button>
                    ))}

                    {(draft.body_type === 'json' || draft.body_type === 'raw') && (
                      <select
                        value={draft.body_type === 'json' ? 'json' : draft.raw_type}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === 'json') {
                            setDraft((prev) => ({ ...prev, body_type: 'json' }));
                          } else {
                            setDraft((prev) => ({ ...prev, body_type: 'raw', raw_type: v }));
                          }
                        }}
                        className="h-6 rounded bg-transparent px-1 text-[11.5px] font-medium text-[var(--accent)] outline-none cursor-pointer hover:bg-[var(--bg-hover)]"
                      >
                        <option value="json" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                          JSON
                        </option>
                        <option value="text/plain; charset=utf-8" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                          Text
                        </option>
                        <option value="application/xml; charset=utf-8" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                          XML
                        </option>
                        <option value="text/html; charset=utf-8" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                          HTML
                        </option>
                        <option value="application/javascript; charset=utf-8" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                          JavaScript
                        </option>
                      </select>
                    )}
                  </div>

                  {draft.body_type === 'none' ? (
                    <div className="flex flex-1 items-center justify-center rounded-md border border-dashed border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                      This request does not have a body ({draft.method})
                    </div>
                  ) : draft.body_type === 'urlencoded' || draft.body_type === 'multipart' ? (
                    <div className="flex-1 overflow-auto">
                      <KeyValueTable
                        rows={draft.form_fields}
                        bulkSeparator="="
                        onChange={(form_fields) => setDraft((prev) => ({ ...prev, form_fields }))}
                        keyPlaceholder="Key"
                        valuePlaceholder="Value"
                      />
                    </div>
                  ) : (
                    <div className="flex-1 min-h-[110px] overflow-hidden rounded-md border border-[var(--border-subtle)]">
                      <Editor
                        height="100%"
                        language={bodyLang}
                        theme={getDevDockMonacoTheme(theme)}
                        value={draft.body}
                        onChange={(val) => setDraft((prev) => ({ ...prev, body: val ?? '' }))}
                        options={{
                          ...DEVDOCK_MONACO_BASE_OPTIONS,
                          fontSize: settings.editorFontSize,
                          fontFamily: settings.editorFontFamily,
                          minimap: { enabled: false },
                          lineNumbers: 'on',
                          scrollBeyondLastLine: false,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              {reqTab === 'options' && (
                <div className="max-w-md space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[11.5px] text-[var(--text-secondary)]">请求超时时间（秒）</span>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={Math.round((draft.options.timeout_ms ?? 15000) / 1000)}
                      onChange={(e) => {
                        const sec = Math.min(120, Math.max(1, Number(e.target.value) || 15));
                        setDraft((prev) => ({
                          ...prev,
                          options: { ...prev.options, timeout_ms: sec * 1000 },
                        }));
                      }}
                      className="h-7 w-24 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="text-[11.5px] text-[var(--text-secondary)]">自动跟随 3xx 重定向</span>
                    <input
                      type="checkbox"
                      checked={draft.options.follow_redirects !== false}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          options: { ...prev.options, follow_redirects: e.target.checked },
                        }))
                      }
                      className="accent-[var(--accent)]"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="text-[11.5px] text-[var(--text-secondary)]">
                      跳过 TLS 证书校验（内网自签证书）
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(draft.options.skip_tls_verify)}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          options: { ...prev.options, skip_tls_verify: e.target.checked },
                        }))
                      }
                      className="accent-[var(--accent)]"
                    />
                  </label>
                </div>
              )}
            </div>
          </div>

          {/* Response Pane */}
          <div className="relative flex flex-1 min-h-0 flex-col bg-[var(--bg-canvas)]">
            {sending && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px] overflow-hidden"
              >
                <div className="devdock-laser-beam" />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 px-3 py-1.5 shrink-0">
              <div className="flex items-center gap-2">
                {(
                  [
                    ['body', '响应 Body'],
                    ['headers', `响应头 (${result?.headers.length ?? 0})`],
                    ['cookies', `Cookies (${result?.cookies.length ?? 0})`],
                    ['req_headers', `实际请求头 (${result?.request_headers.length ?? 0})`],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setRespTab(k)}
                    className={`rounded px-2 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                      respTab === k
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {result && (
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span
                    className={`rounded px-2 py-0.5 font-mono-code font-semibold ${statusBadgeClass(
                      result.status_code
                    )}`}
                  >
                    {result.status_text || result.status_code}
                  </span>
                  <span className="font-mono-code text-[var(--text-muted)] tabular-nums" title={`TTFB ${result.ttfb_ms}ms`}>
                    {result.duration_ms}ms
                  </span>
                  <span className="font-mono-code text-[var(--text-muted)] tabular-nums">
                    {formatBytes(result.size_bytes)}
                  </span>
                  {result.missing_vars && result.missing_vars.length > 0 && (
                    <span className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[11px] text-[var(--danger)]">
                      未定义变量：{result.missing_vars.join(', ')}
                    </span>
                  )}
                  {respTab === 'body' && !result.is_binary && (
                    <div className="flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setRespViewMode('pretty')}
                        className={`rounded px-1.5 py-0.5 cursor-pointer ${
                          respViewMode === 'pretty'
                            ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)]'
                        }`}
                      >
                        格式化
                      </button>
                      <button
                        type="button"
                        onClick={() => setRespViewMode('raw')}
                        className={`rounded px-1.5 py-0.5 cursor-pointer ${
                          respViewMode === 'raw'
                            ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)]'
                        }`}
                      >
                        Raw
                      </button>
                      {prettyRes.lang === 'html' && (
                        <button
                          type="button"
                          onClick={() => setRespViewMode('preview')}
                          className={`rounded px-1.5 py-0.5 cursor-pointer ${
                            respViewMode === 'preview'
                              ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          HTML 预览
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(result.body).then(() => {
                        setCopiedResp(true);
                        setTimeout(() => setCopiedResp(false), 1500);
                      });
                    }}
                    title="复制响应内容"
                    className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {copiedResp ? <Check className="h-3 w-3 text-[var(--success)]" /> : <Copy className="h-3 w-3" />}
                    复制
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const blob = new Blob([result.body], { type: result.content_type || 'text/plain' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `response-${Date.now()}.${prettyRes.lang === 'json' ? 'json' : 'txt'}`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    title="下载响应内容"
                    className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Download className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openAIDrawer({
                        task: 'chat',
                        prompt: `帮我分析这个 HTTP 接口的请求与响应结果（状态码 ${result.status_code}），指出可能的问题或改进建议`,
                        autoSend: true,
                      })
                    }
                    title="让 AI 助手分析本次请求与响应"
                    className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer"
                  >
                    <Sparkles className="h-3 w-3" />
                    AI 排障
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-hidden">
              {execError ? (
                <div className="p-4">
                  <div className="rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-3 font-mono-code text-xs text-[var(--danger)] break-words">
                    {execError}
                  </div>
                </div>
              ) : !result ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[var(--text-muted)] p-6">
                  <Globe className="h-8 w-8 opacity-30" />
                  <div className="text-xs font-medium text-[var(--text-secondary)]">
                    HTTP / API 调试器已就绪（Go 后端代理，无 CORS 限制）
                  </div>
                  <div className="max-w-md text-[11px] leading-relaxed">
                    支持在 URL / Header / Auth / Body 中使用{' '}
                    <code className="font-mono-code text-[var(--accent)]">{'{{base_url}}'}</code>、
                    <code className="font-mono-code text-[var(--accent)]">{'{{token}}'}</code>{' '}
                    引用当前顶栏环境配置，或点击上方「导入 cURL」直接解析调试。
                  </div>
                </div>
              ) : respTab === 'body' ? (
                respViewMode === 'preview' && prettyRes.lang === 'html' ? (
                  <iframe
                    title="HTML Preview"
                    sandbox=""
                    srcDoc={result.body}
                    className="h-full w-full bg-white"
                  />
                ) : (
                  <Editor
                    height="100%"
                    language={respViewMode === 'pretty' ? prettyRes.lang : 'plaintext'}
                    theme={getDevDockMonacoTheme(theme)}
                    value={respViewMode === 'pretty' ? prettyRes.formatted : result.body}
                    options={{
                      ...DEVDOCK_MONACO_BASE_OPTIONS,
                      readOnly: true,
                      fontSize: settings.editorFontSize,
                      fontFamily: settings.editorFontFamily,
                      minimap: { enabled: false },
                      wordWrap: 'on',
                      scrollBeyondLastLine: false,
                    }}
                  />
                )
              ) : respTab === 'headers' || respTab === 'req_headers' ? (
                <div className="h-full overflow-auto p-3">
                  <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] divide-y divide-[var(--border-subtle)]">
                    {(respTab === 'headers' ? result.headers : result.request_headers).map((h, i) => (
                      <div key={i} className="grid grid-cols-[200px_1fr] gap-2 px-3 py-1.5 font-mono-code text-[11px]">
                        <span className="font-medium text-[var(--text-secondary)] truncate" title={h.key}>
                          {h.key}
                        </span>
                        <span className="text-[var(--text-primary)] break-all">{h.value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="h-full overflow-auto p-3">
                  {result.cookies.length === 0 ? (
                    <div className="py-8 text-center text-[11px] text-[var(--text-muted)]">
                      响应未设置 Set-Cookie
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] divide-y divide-[var(--border-subtle)]">
                      {result.cookies.map((c, i) => (
                        <div key={i} className="grid grid-cols-5 gap-2 px-3 py-1.5 font-mono-code text-[11px]">
                          <span className="font-medium text-[var(--text-primary)] truncate">{c.name}</span>
                          <span className="col-span-2 text-[var(--text-secondary)] break-all">{c.value}</span>
                          <span className="text-[var(--text-muted)] truncate">{c.domain || '-'}</span>
                          <span className="text-[var(--text-muted)] truncate">{c.path || '/'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Save Request Modal */}
      {saveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={submitSaveModal}
            className="devdock-glass devdock-pop w-full max-w-md space-y-3 rounded-xl border border-[var(--border-strong)] p-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                {editingMetaTarget ? '编辑接口名称与分组' : '保存 HTTP 接口'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setSaveModalOpen(false);
                  setEditingMetaTarget(null);
                }}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">接口名称 *</label>
              <input
                required
                autoFocus
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="例如：获取当前用户信息"
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">分组 / 目录（可选）</label>
              <input
                value={saveFolder}
                onChange={(e) => setSaveFolder(e.target.value)}
                placeholder="例如：用户中心"
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
              />
              {existingFolders.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <span className="text-[11px] text-[var(--text-muted)]">已有分组：</span>
                  {existingFolders.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setSaveFolder(f)}
                      className={`rounded border px-1.5 py-0.5 text-[11px] cursor-pointer transition-colors ${
                        saveFolder.trim() === f
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setSaveModalOpen(false);
                  setEditingMetaTarget(null);
                }}
                className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingReq}
                className="h-8 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
              >
                {savingReq ? '保存中...' : '保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import cURL Modal */}
      {curlImportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="devdock-glass devdock-pop w-full max-w-xl space-y-3 rounded-xl border border-[var(--border-strong)] p-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">导入 cURL 命令</h3>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  支持直接粘贴 Chrome DevTools / Apifox / Postman / 终端中的 cURL 命令
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCurlImportOpen(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              autoFocus
              rows={7}
              value={curlInput}
              onChange={(e) => setCurlInput(e.target.value)}
              placeholder={`curl -X POST 'https://api.example.com/v1/login' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"username":"admin"}'`}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 font-mono-code text-[11.5px] leading-relaxed outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCurlImportOpen(false)}
                className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleImportCurl}
                className="h-8 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                解析并填入
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export cURL Modal */}
      {curlExportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="devdock-glass devdock-pop w-full max-w-xl space-y-3 rounded-xl border border-[var(--border-strong)] p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">导出 cURL 命令</h3>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={curlResolveEnv}
                    onChange={(e) => setCurlResolveEnv(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  替换当前环境变量
                </label>
                <button
                  type="button"
                  onClick={() => setCurlExportOpen(false)}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-[11.5px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-all">
              {exportedCurl}
            </pre>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCurlExportOpen(false)}
                className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] cursor-pointer"
              >
                关闭
              </button>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(exportedCurl).then(() => {
                    setCopiedCurl(true);
                    pushToast({ kind: 'info', title: '已复制 cURL 命令' });
                    setTimeout(() => setCopiedCurl(false), 1500);
                  });
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                {copiedCurl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                复制 cURL
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Folder Right-Click Context Menu */}
      {folderCtxMenu && (
        <div
          ref={folderCtxRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: folderCtxMenu.x, top: folderCtxMenu.y }}
          className="devdock-glass devdock-pop fixed z-[70] w-44 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
        >
          <button
            type="button"
            onClick={() => {
              const target = folderCtxMenu.folder;
              setFolderCtxMenu(null);
              handleNewRequestInFolder(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>在此分组新建接口</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = folderCtxMenu.folder;
              setFolderCtxMenu(null);
              openRenameFolder(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>重命名分组</span>
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            type="button"
            onClick={() => {
              const target = folderCtxMenu.folder;
              setFolderCtxMenu(null);
              void handleDissolveFolder(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
          >
            <FolderMinus className="h-3.5 w-3.5" />
            <span>解散分组</span>
          </button>
        </div>
      )}

      {/* Rename Folder Modal */}
      {folderRenameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={submitRenameFolder}
            className="devdock-glass devdock-pop w-full max-w-sm space-y-3 rounded-xl border border-[var(--border-strong)] p-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">重命名分组</h3>
              <button
                type="button"
                onClick={() => setFolderRenameTarget(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">分组名称 *</label>
              <input
                required
                autoFocus
                value={folderRenameValue}
                onChange={(e) => setFolderRenameValue(e.target.value)}
                placeholder="输入新的分组名称"
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                如果与现有分组同名，组内接口会自动合并过去。
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setFolderRenameTarget(null)}
                className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={renamingFolder}
                className="h-8 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
              >
                {renamingFolder ? '保存中...' : '确认修改'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Read-only / Prod Guard Confirm */}
      <GuardConfirmDialog
        open={Boolean(guardDecision)}
        decision={guardDecision ?? undefined}
        commandPreview={`${draft.method} ${liveURLPreview?.resolved || draft.url}`}
        loading={sending}
        onCancel={() => setGuardDecision(null)}
        onConfirm={() => {
          setGuardDecision(null);
          void handleSend(true);
        }}
      />
    </div>
  );
};
