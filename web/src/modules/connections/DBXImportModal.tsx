import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Database,
  Eye,
  EyeOff,
  FileJson,
  FolderSearch,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Shield,
  Upload,
  X,
} from 'lucide-react';
import type { DBXPreviewItem, DBXPreviewResult, Environment } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface DBXImportModalProps {
  open: boolean;
  environments: Environment[];
  activeEnvId: string;
  onClose: () => void;
  onDone: () => void;
}

const TYPE_LABEL_MAP: Record<string, string> = {
  mysql: 'MySQL',
  redis: 'Redis',
  es: 'ES',
  kafka: 'Kafka',
  rabbitmq: 'RabbitMQ',
  ssh: 'SSH',
};

const TYPE_BADGE_CLASS: Record<string, string> = {
  mysql: 'bg-[var(--ds-sql-soft)] text-[var(--ds-sql)]',
  redis: 'bg-[var(--ds-redis-soft)] text-[var(--ds-redis)]',
  es: 'bg-[var(--ds-es-soft)] text-[var(--ds-es)]',
  kafka: 'bg-[var(--ds-mq-soft)] text-[var(--ds-mq)]',
  rabbitmq: 'bg-[var(--ds-mq-soft)] text-[var(--ds-mq)]',
  ssh: 'bg-[var(--ds-ssh-soft)] text-[var(--ds-ssh)]',
};

export const DBXImportModal: React.FC<DBXImportModalProps> = ({
  open,
  environments,
  activeEnvId,
  onClose,
  onDone,
}) => {
  const { pushToast } = useWorkspaceStore();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceTab, setSourceTab] = useState<'local' | 'json'>('local');
  const [targetEnvId, setTargetEnvId] = useState('');
  const [dupStrategy, setDupStrategy] = useState<'skip' | 'overwrite'>('skip');

  // Local SQLite scan state
  const [dbPath, setDbPath] = useState('');
  const [detectedPath, setDetectedPath] = useState('');

  // JSON upload / encrypted state
  const [jsonFileName, setJsonFileName] = useState('');
  const [jsonContent, setJsonContent] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  // Preview & selection state
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [preview, setPreview] = useState<DBXPreviewResult | null>(null);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [searchText, setSearchText] = useState('');
  const [importing, setImporting] = useState(false);

  const defaultEnvId = useMemo(
    () => activeEnvId || environments[0]?.id || '',
    [activeEnvId, environments]
  );

  useEffect(() => {
    if (!open) return;
    setSourceTab('local');
    setTargetEnvId(defaultEnvId);
    setDupStrategy('skip');
    setDbPath('');
    setDetectedPath('');
    setJsonFileName('');
    setJsonContent('');
    setPassphrase('');
    setShowPassphrase(false);
    setErrorMsg('');
    setPreview(null);
    setSelectedIds({});
    setSearchText('');
    void runLocalPreview('', defaultEnvId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Re-evaluate duplicate badges if user switches targetEnvId
  useEffect(() => {
    if (!open || !targetEnvId || !preview) return;
    if (sourceTab === 'local' && detectedPath) {
      void runLocalPreview(dbPath, targetEnvId, true);
    } else if (sourceTab === 'json' && jsonContent && !preview.needs_passphrase) {
      void runJSONPreview(jsonContent, passphrase, targetEnvId, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetEnvId]);

  const applyPreviewSelection = (res: DBXPreviewResult, preserveSelection = false) => {
    setPreview(res);
    if (res.detected_path) {
      setDetectedPath(res.detected_path);
    }
    if (preserveSelection) return;
    const next: Record<string, boolean> = {};
    for (const item of res.items || []) {
      if (item.supported) {
        next[item.source_id] = !item.duplicate;
      }
    }
    setSelectedIds(next);
  };

  const runLocalPreview = async (
    customPath = dbPath,
    envId = targetEnvId || defaultEnvId,
    preserveSelection = false
  ) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await api.dbxPreview({
        source: 'local',
        db_path: customPath.trim(),
        env_id: envId,
      });
      applyPreviewSelection(res, preserveSelection);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '扫描本机 DBX 失败');
      setPreview(null);
    } finally {
      setLoading(false);
    }
  };

  const runJSONPreview = async (
    content = jsonContent,
    pass = passphrase,
    envId = targetEnvId || defaultEnvId,
    preserveSelection = false
  ) => {
    if (!content.trim()) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await api.dbxPreview({
        source: 'json',
        content,
        passphrase: pass,
        env_id: envId,
      });
      applyPreviewSelection(res, preserveSelection);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '解析 DBX 导出文件失败');
    } finally {
      setLoading(false);
    }
  };

  const handleFilePicked = async (file: File | undefined) => {
    if (!file) return;
    setJsonFileName(file.name);
    setErrorMsg('');
    setPassphrase('');
    try {
      const text = await file.text();
      setJsonContent(text);
      await runJSONPreview(text, '');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '读取文件失败');
    }
  };

  const supportedItems = useMemo(
    () => (preview?.items || []).filter((item) => item.supported),
    [preview]
  );

  const unsupportedItems = useMemo(
    () => (preview?.items || []).filter((item) => !item.supported),
    [preview]
  );

  const filteredSupportedItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return supportedItems;
    return supportedItems.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.host.toLowerCase().includes(q) ||
        (item.mapped_type || '').toLowerCase().includes(q) ||
        (item.username || '').toLowerCase().includes(q)
    );
  }, [supportedItems, searchText]);

  const selectedCount = useMemo(
    () => supportedItems.filter((item) => selectedIds[item.source_id]).length,
    [supportedItems, selectedIds]
  );

  const selectedNewTunnelCount = useMemo(() => {
    const keys = new Set<string>();
    for (const item of supportedItems) {
      if (!selectedIds[item.source_id] || !item.tunnel || item.tunnel.existing_id) continue;
      keys.add(`${item.tunnel.host}:${item.tunnel.port}:${item.tunnel.username}`);
    }
    return keys.size;
  }, [supportedItems, selectedIds]);

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectAllSupported = () => {
    const next: Record<string, boolean> = {};
    for (const item of supportedItems) {
      next[item.source_id] = true;
    }
    setSelectedIds(next);
  };

  const clearSelection = () => {
    setSelectedIds({});
  };

  const handleImport = async () => {
    const ids = supportedItems
      .filter((item) => selectedIds[item.source_id])
      .map((item) => item.source_id);
    if (ids.length === 0) {
      pushToast({ kind: 'warning', title: '请至少选择一个要导入的连接' });
      return;
    }
    if (!targetEnvId) {
      pushToast({ kind: 'warning', title: '请选择目标环境' });
      return;
    }
    setImporting(true);
    try {
      const res = await api.dbxImport({
        source: sourceTab,
        db_path: sourceTab === 'local' ? dbPath.trim() : undefined,
        content: sourceTab === 'json' ? jsonContent : undefined,
        passphrase: sourceTab === 'json' ? passphrase : undefined,
        env_id: targetEnvId,
        selected_ids: ids,
        duplicate_strategy: dupStrategy,
      });

      const createdCount = res.created?.length ?? 0;
      const updatedCount = res.updated?.length ?? 0;
      const skippedCount = res.skipped?.length ?? 0;
      const tunnelsCreated = res.tunnels_created ?? 0;
      const withoutPasswordCount = res.without_password_count ?? 0;

      const parts: string[] = [];
      if (createdCount > 0) parts.push(`新增 ${createdCount} 个连接`);
      if (updatedCount > 0) parts.push(`覆盖更新 ${updatedCount} 个连接`);
      if (tunnelsCreated > 0) parts.push(`新建 ${tunnelsCreated} 个 SSH 隧道`);
      if (skippedCount > 0) parts.push(`跳过 ${skippedCount} 个重名项`);
      if (withoutPasswordCount > 0) {
        parts.push(`${withoutPasswordCount} 个需后续补充密码`);
      }

      pushToast({
        kind: withoutPasswordCount > 0 ? 'info' : 'success',
        title: 'DBX 连接导入完成',
        detail: parts.length > 0 ? parts.join('，') : '已完成导入处理',
      });
      onDone();
      onClose();
    } catch (e) {
      pushToast({
        kind: 'error',
        title: '导入 DBX 连接失败',
        detail: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setImporting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !importing) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <Database className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                一键导入 DBX 连接
              </h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                支持自动扫描本机 DBX 数据库或导入 DBX 导出的 <code className="font-mono">dbx-connections.json</code>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Source tabs */}
        <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-5 py-2">
          <button
            type="button"
            onClick={() => {
              setSourceTab('local');
              setErrorMsg('');
              void runLocalPreview(dbPath, targetEnvId || defaultEnvId);
            }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium cursor-pointer transition-colors ${
              sourceTab === 'local'
                ? 'bg-[var(--bg-panel)] text-[var(--accent)] shadow-xs border border-[var(--border-subtle)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" />
            自动扫描本机 DBX
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceTab('json');
              setErrorMsg('');
              if (jsonContent) {
                void runJSONPreview(jsonContent, passphrase, targetEnvId || defaultEnvId);
              } else {
                setPreview(null);
                setSelectedIds({});
              }
            }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium cursor-pointer transition-colors ${
              sourceTab === 'json'
                ? 'bg-[var(--bg-panel)] text-[var(--accent)] shadow-xs border border-[var(--border-subtle)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FileJson className="h-3.5 w-3.5" />
            导入 dbx-connections.json
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          {/* Source configuration box */}
          {sourceTab === 'local' ? (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                  <FolderSearch className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>本机 DBX 数据文件 (dbx.db)</span>
                </div>
                <button
                  type="button"
                  onClick={() => void runLocalPreview(dbPath, targetEnvId)}
                  disabled={loading}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  {loading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  重新扫描
                </button>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="text"
                  value={dbPath}
                  onChange={(e) => setDbPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void runLocalPreview(dbPath, targetEnvId);
                  }}
                  placeholder={detectedPath || '默认自动检测 ~/Library/Application Support/com.dbx.app/dbx.db'}
                  className="h-8 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void runLocalPreview(dbPath, targetEnvId)}
                  disabled={loading}
                  className="h-8 rounded-lg bg-[var(--accent-soft)] px-3 text-xs font-medium text-[var(--accent)] hover:opacity-90 cursor-pointer transition-opacity"
                >
                  读取
                </button>
              </div>
              {detectedPath && (
                <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <span>检测路径：</span>
                  <code className="truncate font-mono text-[var(--text-secondary)]">{detectedPath}</code>
                  {preview?.found === false && (
                    <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                      未找到文件
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  void handleFilePicked(e.dataTransfer.files?.[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-5 text-center transition-colors ${
                  isDragging
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/40'
                    : 'border-[var(--border-strong)] bg-[var(--bg-inset)] hover:border-[var(--accent)]'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    void handleFilePicked(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-panel)] text-[var(--accent)] shadow-xs">
                  <Upload className="h-4 w-4" />
                </div>
                <div className="mt-2 text-xs font-medium text-[var(--text-primary)]">
                  {jsonFileName ? (
                    <span>
                      已选择：<span className="font-mono text-[var(--accent)]">{jsonFileName}</span>（点击可更换）
                    </span>
                  ) : (
                    '点击选择或拖拽 dbx-connections.json 文件到此处'
                  )}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  同时支持 DBX 明文导出和带密码的 AES-256-GCM 加密导出（推荐加密导出以完整保留密码）
                </div>
              </div>

              {(preview?.encrypted || preview?.needs_passphrase) && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                    <Lock className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>检测到加密导出文件，请输入导出时设置的密码</span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="relative flex-1">
                      <input
                        type={showPassphrase ? 'text' : 'password'}
                        value={passphrase}
                        onChange={(e) => setPassphrase(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void runJSONPreview(jsonContent, passphrase);
                        }}
                        placeholder="输入 DBX 导出密码..."
                        className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] pl-2.5 pr-8 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassphrase((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showPassphrase ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void runJSONPreview(jsonContent, passphrase)}
                      disabled={loading || !passphrase}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                      解密并预览
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Error banner */}
          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Keychain note for local SQLite scan */}
          {sourceTab === 'local' && (preview?.locked_secret_count ?? 0) > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-[var(--warning)]/30 bg-[var(--warning-soft)] px-3 py-2 text-[11px] leading-relaxed text-[var(--warning)]">
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                检测到 {preview?.locked_secret_count} 个连接的密码加密存储在系统钥匙串中，DevDock 遵循安全边界不会越权读取。
                可直接导入连接配置（导入后补填密码），或在 DBX 中导出<strong>加密 JSON</strong>后切换右侧标签页一键连同密码迁移。
              </span>
            </div>
          )}

          {/* Target environment & duplicate options */}
          {preview && !preview.needs_passphrase && preview.items.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <span>目标环境</span>
                  <select
                    value={targetEnvId}
                    onChange={(e) => setTargetEnvId(e.target.value)}
                    className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    {environments.map((env) => (
                      <option key={env.id} value={env.id}>
                        {env.name} ({env.level.toUpperCase()})
                      </option>
                    ))}
                  </select>
                </label>

                <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <span>重名连接</span>
                  <div className="inline-flex rounded-md border border-[var(--border-strong)] bg-[var(--bg-panel)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setDupStrategy('skip')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-colors ${
                        dupStrategy === 'skip'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      跳过
                    </button>
                    <button
                      type="button"
                      onClick={() => setDupStrategy('overwrite')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-colors ${
                        dupStrategy === 'overwrite'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      覆盖更新
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="过滤连接..."
                    className="h-7 w-36 rounded-md border border-[var(--border-strong)] bg-[var(--bg-panel)] pl-6 pr-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={selectAllSupported}
                  className="text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>
          )}

          {/* Loading state */}
          {loading && !preview && (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
              <span>正在读取 DBX 连接配置...</span>
            </div>
          )}

          {/* Empty state */}
          {!loading && preview && !preview.needs_passphrase && preview.items.length === 0 && (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-inset)] px-4 py-8 text-center">
              <div className="text-xs font-medium text-[var(--text-primary)]">
                {sourceTab === 'local' && preview.found === false
                  ? '本机未检测到 DBX 数据库文件'
                  : '未发现可导入的连接记录'}
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                {sourceTab === 'local' && preview.found === false
                  ? '你可以手动指定 dbx.db 路径，或从 DBX 客户端导出 dbx-connections.json 后切换到右侧标签页导入。'
                  : '请确认 DBX 中已保存数据源连接或导出文件格式正确。'}
              </div>
            </div>
          )}

          {/* Supported items list */}
          {filteredSupportedItems.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>可导入连接 ({supportedItems.length})</span>
                <span>已选 {selectedCount} 项</span>
              </div>
              <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                {filteredSupportedItems.map((item: DBXPreviewItem) => {
                  const checked = Boolean(selectedIds[item.source_id]);
                  const mapped = item.mapped_type || 'mysql';
                  return (
                    <label
                      key={item.source_id}
                      className={`flex cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)] ${
                        checked ? '' : 'opacity-70'
                      }`}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={(e) => {
                          e.preventDefault();
                          toggleItem(item.source_id);
                        }}
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer ${
                          checked
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                            : 'border-[var(--border-strong)] bg-[var(--bg-panel)]'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3 stroke-[2.5]" />}
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                              TYPE_BADGE_CLASS[mapped] || 'bg-[var(--bg-inset)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {TYPE_LABEL_MAP[mapped] || mapped}
                          </span>
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            {item.name}
                          </span>
                          {item.duplicate && (
                            <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                              已存在 ({item.existing_name || '同名/同地址'})
                            </span>
                          )}
                          {item.has_password ? (
                            <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--success)]">
                              含密码
                            </span>
                          ) : item.secret_locked ? (
                            <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                              钥匙串密码（需补填）
                            </span>
                          ) : (
                            <span className="rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              无密码
                            </span>
                          )}
                          {item.tunnel && (
                            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                              SSH 隧道: {item.tunnel.username}@{item.tunnel.host}:{item.tunnel.port}
                              {item.tunnel.existing_id ? ' (复用)' : ' (新建)'}
                            </span>
                          )}
                        </div>

                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                          <span>
                            {item.host || '127.0.0.1'}:{item.port}
                          </span>
                          {item.username && <span>user: {item.username}</span>}
                          {item.database && <span>db: {item.database}</span>}
                          {item.tls && <span>TLS</span>}
                          {item.read_only && <span>只读</span>}
                        </div>

                        {item.warnings && item.warnings.length > 0 && (
                          <div className="mt-1 space-y-0.5 text-[11px] text-[var(--text-secondary)]">
                            {item.warnings.map((w, idx) => (
                              <div key={idx} className="flex items-start gap-1">
                                <span className="text-[var(--warning)]">•</span>
                                <span>{w}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Unsupported items summary */}
          {unsupportedItems.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                暂不支持的类型 ({unsupportedItems.length} 项将跳过)
              </div>
              <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)]">
                {unsupportedItems.map((item) => (
                  <div
                    key={item.source_id}
                    className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-[var(--text-muted)]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="rounded bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] uppercase">
                        {item.source_type}
                      </span>
                      <span className="truncate font-medium text-[var(--text-secondary)]">
                        {item.name}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px]">{item.skip_reason}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-inset)] px-5 py-3">
          <div className="text-xs text-[var(--text-muted)]">
            {supportedItems.length > 0 ? (
              <span>
                已选择 <strong className="text-[var(--text-primary)]">{selectedCount}</strong> 个连接
                {selectedNewTunnelCount > 0 ? `，将自动新建 ${selectedNewTunnelCount} 个 SSH 隧道` : ''}
              </span>
            ) : (
              <span>仅读取配置元数据，不会修改 DBX 原有文件</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={importing}
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleImport()}
              disabled={importing || selectedCount === 0 || !targetEnvId}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45 cursor-pointer transition-colors"
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              确认导入{selectedCount > 0 ? ` (${selectedCount})` : ''}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
