import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Clock,
  Folder,
  Key,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Connection,
  Environment,
  GuardDecision,
  RedisInfoSummary,
  RedisKeyDetail,
  RedisKeySummary,
} from '@/types';
import { ApiError, api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';
import { GuardConfirmDialog } from '@/components/GuardConfirmDialog';

interface RedisWorkspaceProps {
  connection: Connection;
  env?: Environment;
}

interface KeyTreeNode {
  name: string;
  fullPath: string;
  isFolder: boolean;
  keyItem?: RedisKeySummary;
  children: KeyTreeNode[];
  count: number;
}

function buildKeyTree(keys: RedisKeySummary[], sep = ':'): KeyTreeNode[] {
  const root: KeyTreeNode = { name: '', fullPath: '', isFolder: true, children: [], count: 0 };

  for (const item of keys) {
    const parts = item.key.split(sep);
    let cur = root;
    parts.forEach((part, idx) => {
      const isLeaf = idx === parts.length - 1;
      const path = parts.slice(0, idx + 1).join(sep);
      if (isLeaf) {
        cur.children.push({
          name: part,
          fullPath: item.key,
          isFolder: false,
          keyItem: item,
          children: [],
          count: 1,
        });
      } else {
        let folder = cur.children.find((c) => c.isFolder && c.name === part);
        if (!folder) {
          folder = { name: part, fullPath: path, isFolder: true, children: [], count: 0 };
          cur.children.push(folder);
        }
        cur = folder;
      }
    });
  }

  const tally = (node: KeyTreeNode): number => {
    if (!node.isFolder) return 1;
    let sum = 0;
    for (const ch of node.children) sum += tally(ch);
    node.count = sum;
    node.children.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return sum;
  };
  tally(root);
  return root.children;
}

const REDIS_TYPE_BADGE: Record<string, string> = {
  string: 'STR',
  hash: 'HASH',
  list: 'LIST',
  set: 'SET',
  zset: 'ZSET',
  stream: 'STRM',
};

export const RedisWorkspace: React.FC<RedisWorkspaceProps> = ({ connection, env }) => {
  const { pushToast, sendToDevTool, confirmAction } = useWorkspaceStore();

  const [db, setDb] = useState<number>(Number(connection.config.database) || 0);
  const [pattern, setPattern] = useState('*');
  const [info, setInfo] = useState<RedisInfoSummary | null>(null);
  const [keys, setKeys] = useState<RedisKeySummary[]>([]);
  const [cursor, setCursor] = useState<number>(0);
  const [dbSize, setDbSize] = useState<number>(0);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [connError, setConnError] = useState('');

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [selectedKey, setSelectedKey] = useState<RedisKeyDetail | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [editTTL, setEditTTL] = useState<string>('-1');
  const [saving, setSaving] = useState(false);
  const [refreshingKey, setRefreshingKey] = useState(false);

  // New Key modal
  const [newKeyOpen, setNewKeyOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyType, setNewKeyType] = useState<'string' | 'hash' | 'list' | 'set'>('string');
  const [newKeyVal, setNewKeyVal] = useState('');
  const [newKeyTTL, setNewKeyTTL] = useState('-1');

  // Embedded CLI
  const [cliOpen, setCliOpen] = useState(true);
  const [cliInput, setCliInput] = useState('');
  const [cliLogs, setCliLogs] = useState<{ cmd: string; out: string; ms: number; err?: boolean }[]>([]);

  // Guard confirmation
  const [pendingAction, setPendingAction] = useState<{
    decision: GuardDecision;
    preview: string;
    runConfirmed: () => Promise<void>;
  } | null>(null);

  const loadInfoAndKeys = useCallback(
    async (nextDB = db, nextPattern = pattern, appendCursor = 0) => {
      setLoadingKeys(true);
      setConnError('');
      try {
        const [infoRes, scanRes] = await Promise.all([
          api.redisInfo(connection.id, nextDB),
          api.redisScanKeys(connection.id, nextDB, nextPattern || '*', appendCursor, 200),
        ]);
        setInfo(infoRes);
        setCursor(scanRes.cursor);
        setDbSize(scanRes.db_size);
        setKeys((prev) => (appendCursor === 0 ? scanRes.keys : [...prev, ...scanRes.keys]));
      } catch (e) {
        setConnError((e as Error).message);
      } finally {
        setLoadingKeys(false);
      }
    },
    [connection.id, db, pattern]
  );

  useEffect(() => {
    loadInfoAndKeys(db, pattern, 0);
  }, [connection.id, db]);

  const openKey = async (keyName: string, showRefreshToast = false) => {
    if (showRefreshToast) setRefreshingKey(true);
    try {
      const detail = await api.redisGetKey(connection.id, db, keyName);
      setSelectedKey(detail);
      setEditTTL(String(detail.ttl));
      if (detail.type === 'string') {
        setEditValue(detail.string || '');
      } else if (detail.type === 'hash') {
        setEditValue(JSON.stringify(detail.hash || {}, null, 2));
      } else if (detail.type === 'list') {
        setEditValue(JSON.stringify(detail.list || [], null, 2));
      } else if (detail.type === 'set') {
        setEditValue(JSON.stringify(detail.set || [], null, 2));
      } else if (detail.type === 'zset') {
        setEditValue(JSON.stringify(detail.zset || [], null, 2));
      }
      if (showRefreshToast) {
        const ttlLabel = detail.ttl < 0 ? '永久 (-1)' : `${detail.ttl}s`;
        pushToast({ kind: 'info', title: `已刷新 Key：${detail.key}`, detail: `当前 TTL：${ttlLabel}` });
      }
    } catch (e) {
      pushToast({ kind: 'error', title: '读取 Key 失败', detail: (e as Error).message });
      if (showRefreshToast) {
        setSelectedKey(null);
        loadInfoAndKeys(db, pattern, 0);
      }
    } finally {
      if (showRefreshToast) setRefreshingKey(false);
    }
  };

  const handleSaveKey = async (confirmed = false) => {
    if (!selectedKey) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        db,
        confirmed,
        key: selectedKey.key,
        type: selectedKey.type,
        ttl: Number(editTTL),
      };
      if (selectedKey.type === 'string') {
        payload.string = editValue;
      } else if (selectedKey.type === 'hash') {
        payload.hash = JSON.parse(editValue);
      } else if (selectedKey.type === 'list') {
        payload.list = JSON.parse(editValue);
      } else if (selectedKey.type === 'set') {
        payload.set = JSON.parse(editValue);
      } else if (selectedKey.type === 'zset') {
        payload.zset = JSON.parse(editValue);
      }
      await api.redisSetKey(connection.id, payload);
      pushToast({ kind: 'success', title: `已保存 Key：${selectedKey.key}` });
      setPendingAction(null);
      openKey(selectedKey.key);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.guard) {
        setPendingAction({
          decision: err.guard,
          preview: `SET (${selectedKey.type}) ${selectedKey.key}`,
          runConfirmed: () => handleSaveKey(true),
        });
      } else {
        pushToast({ kind: 'error', title: '保存失败', detail: (err as Error).message });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteKey = async (keyName: string, confirmed = false) => {
    if (!confirmed) {
      const ok = await confirmAction({
        title: '确认删除 Redis Key',
        description: `即将从 db${db} 永久删除以下 Key，此操作不可撤销：`,
        detail: keyName,
        confirmText: '确认删除',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await api.redisDeleteKey(connection.id, db, keyName, confirmed);
      pushToast({ kind: 'info', title: `已删除 Key：${keyName}` });
      setSelectedKey(null);
      setPendingAction(null);
      loadInfoAndKeys(db, pattern, 0);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.guard) {
        setPendingAction({
          decision: err.guard,
          preview: `DEL ${keyName}`,
          runConfirmed: () => handleDeleteKey(keyName, true),
        });
      } else {
        pushToast({ kind: 'error', title: '删除失败', detail: (err as Error).message });
      }
    }
  };

  const handleCreateNewKey = async (e: React.FormEvent, confirmed = false) => {
    e.preventDefault();
    try {
      const payload: Record<string, unknown> = {
        db,
        confirmed,
        key: newKeyName.trim(),
        type: newKeyType,
        ttl: Number(newKeyTTL),
      };
      if (newKeyType === 'string') payload.string = newKeyVal;
      else if (newKeyType === 'hash') payload.hash = JSON.parse(newKeyVal || '{}');
      else if (newKeyType === 'list') payload.list = JSON.parse(newKeyVal || '[]');
      else if (newKeyType === 'set') payload.set = JSON.parse(newKeyVal || '[]');

      await api.redisSetKey(connection.id, payload);
      pushToast({ kind: 'success', title: `已新增 Key：${newKeyName}` });
      setNewKeyOpen(false);
      setNewKeyName('');
      setNewKeyVal('');
      setPendingAction(null);
      await loadInfoAndKeys(db, pattern, 0);
      openKey(newKeyName.trim());
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.guard) {
        setPendingAction({
          decision: err.guard,
          preview: `SET (${newKeyType}) ${newKeyName}`,
          runConfirmed: () => handleCreateNewKey(e, true),
        });
      } else {
        pushToast({ kind: 'error', title: '新增失败', detail: (err as Error).message });
      }
    }
  };

  const runCLI = async (rawCmd: string, confirmed = false) => {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    try {
      const res = await api.redisCommand(connection.id, { db, command: cmd, confirmed });
      setCliLogs((prev) => [...prev.slice(-30), { cmd, out: res.output, ms: res.duration_ms }]);
      setCliInput('');
      setPendingAction(null);
      if (!/^(get|scan|ttl|info|ping|type|hget)/i.test(cmd)) {
        loadInfoAndKeys(db, pattern, 0);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.guard) {
        setPendingAction({
          decision: err.guard,
          preview: cmd,
          runConfirmed: () => runCLI(cmd, true),
        });
      } else {
        setCliLogs((prev) => [
          ...prev.slice(-30),
          { cmd, out: (err as Error).message, ms: 0, err: true },
        ]);
      }
    }
  };

  const tree = useMemo(() => buildKeyTree(keys, ':'), [keys]);

  const renderTree = (nodes: KeyTreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.isFolder) {
        const open = expandedFolders[node.fullPath] ?? depth === 0;
        return (
          <div key={node.fullPath}>
            <button
              type="button"
              onClick={() =>
                setExpandedFolders((prev) => ({ ...prev, [node.fullPath]: !open }))
              }
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="flex w-full items-center justify-between rounded py-1 pr-2 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-1 min-w-0">
                {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                <span className="truncate font-mono-code">{node.name}</span>
              </span>
              <span className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums">
                {node.count}
              </span>
            </button>
            {open && renderTree(node.children, depth + 1)}
          </div>
        );
      }
      const item = node.keyItem!;
      const active = selectedKey?.key === item.key;
      return (
        <button
          key={item.key}
          type="button"
          onClick={() => openKey(item.key)}
          style={{ paddingLeft: `${18 + depth * 12}px` }}
          className={`flex w-full items-center justify-between gap-1.5 rounded py-1 pr-2 text-left text-xs transition-colors ${
            active
              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <Key className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <span className="truncate font-mono-code text-[11.5px]">{node.name}</span>
          </span>
          <span className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 font-mono-code text-[9.5px] uppercase text-[var(--accent)]">
            {REDIS_TYPE_BADGE[item.type] || item.type.toUpperCase()}
          </span>
        </button>
      );
    });

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Top Redis telemetry bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={db}
            onChange={(e) => {
              setDb(Number(e.target.value));
              setSelectedKey(null);
            }}
            className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-xs"
          >
            {Array.from({ length: 16 }, (_, i) => {
              const cnt = info?.keyspaces?.[`db${i}`];
              return (
                <option key={i} value={i}>
                  db{i} {cnt ? `(${cnt})` : ''}
                </option>
              );
            })}
          </select>

          {info && (
            <div className="hidden md:flex items-center gap-3 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
              <span>v{info.version}</span>
              <span>内存 {info.used_memory_human}</span>
              <span>OPS {info.ops_per_sec}/s</span>
              <span>命中率 {info.hit_rate.toFixed(1)}%</span>
              <span>连接 {info.connected_clients}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setNewKeyOpen(true)}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            <Plus className="h-3.5 w-3.5" />
            新建 Key
          </button>
          <button
            type="button"
            onClick={() => setCliOpen((v) => !v)}
            className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs ${
              cliOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            CLI
          </button>
        </div>
      </div>

      {/* Main split: Key tree (left) + Value editor (right) */}
      <div className="flex flex-1 min-h-0">
        {/* Left Key tree */}
        <div className="flex w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-panel)]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadInfoAndKeys(db, pattern, 0);
            }}
            className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] p-2"
          >
            <div className="flex flex-1 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 h-7">
              <Search className="h-3 w-3 text-[var(--text-muted)]" />
              <input
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="SCAN 模式 (如 user:*)"
                className="w-full bg-transparent font-mono-code text-xs outline-none"
              />
            </div>
            <button
              type="submit"
              title="基于 SCAN 刷新（不阻塞主线程）"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingKeys ? 'animate-spin' : ''}`} />
            </button>
          </form>

          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-2.5 py-1 text-[10px] text-[var(--text-muted)] font-mono-code">
            <span>已加载 {keys.length} / 总计 {dbSize}</span>
            <span>分隔符 :</span>
          </div>

          <div className="flex-1 overflow-y-auto p-1">
            {connError ? (
              <div className="m-2 rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-2.5 text-xs text-[var(--danger)] break-words">
                <div className="font-medium">无法连接 Redis</div>
                <div className="mt-1 font-mono-code text-[11px]">{connError}</div>
                <div className="mt-2 text-[11px] text-[var(--text-secondary)]">
                  提示：可在终端运行 <code>redis-server</code> 或修改连接配置。
                </div>
              </div>
            ) : keys.length === 0 ? (
              <div className="p-4 text-center text-xs text-[var(--text-muted)]">
                当前 DB 暂无匹配 Key
              </div>
            ) : (
              <>
                {renderTree(tree)}
                {cursor > 0 && (
                  <button
                    type="button"
                    onClick={() => loadInfoAndKeys(db, pattern, cursor)}
                    className="mt-2 w-full rounded border border-[var(--border-subtle)] py-1 text-xs text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                  >
                    继续 SCAN 下一页 (cursor={cursor})
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right key detail editor + optional CLI */}
        <div className="flex flex-1 min-w-0 flex-col">
          <div className="flex-1 min-h-0 overflow-auto p-4">
            {!selectedKey ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-xs text-[var(--text-muted)]">
                <Key className="mb-2 h-7 w-7 opacity-40" />
                <p>从左侧选择任意 Redis Key 查看或编辑</p>
                <p className="mt-1 text-[11px]">支持 String / Hash / List / Set / ZSet 与 JSON 一键分屏解析</p>
              </div>
            ) : (
              <div className="flex h-full flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="rounded bg-[var(--accent-soft)] px-2 py-0.5 font-mono-code text-[11px] font-semibold uppercase text-[var(--accent)]">
                      {selectedKey.type}
                    </span>
                    <span className="truncate font-mono-code text-sm font-semibold text-[var(--text-primary)]">
                      {selectedKey.key}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 h-7">
                      <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <span className="text-[11px] text-[var(--text-muted)]">TTL(s)</span>
                      <input
                        type="number"
                        value={editTTL}
                        onChange={(e) => setEditTTL(e.target.value)}
                        className="w-16 bg-transparent font-mono-code text-xs outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={refreshingKey}
                      onClick={() => openKey(selectedKey.key, true)}
                      title="刷新当前 Key 的最新值与过期时间 (TTL)"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${refreshingKey ? 'animate-spin' : ''}`} />
                      刷新
                    </button>
                    <button
                      type="button"
                      onClick={() => sendToDevTool('json', editValue, true)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Braces className="h-3.5 w-3.5" />
                      JSON 工具
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSaveKey(false)}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteKey(selectedKey.key, false)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-2 text-xs text-[var(--danger)] hover:bg-[var(--danger)]/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除
                    </button>
                  </div>
                </div>

                <textarea
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  spellCheck={false}
                  className="flex-1 min-h-48 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}
          </div>

          {/* Embedded Redis CLI */}
          {cliOpen && (
            <div className="flex h-44 shrink-0 flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1 text-[11px] text-[var(--text-muted)]">
                <span className="font-medium">
                  嵌入式 Redis CLI · db{db}
                  {env?.read_only_default ? ' · 只读护栏生效' : ''}
                </span>
                <button type="button" onClick={() => setCliLogs([])} className="hover:text-[var(--text-primary)]">
                  清屏
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-3 py-2 font-mono-code text-xs space-y-1.5">
                {cliLogs.length === 0 ? (
                  <div className="text-[var(--text-muted)]">
                    示例：PING · DBSIZE · GET user:1001 · HGETALL session:abc（高危命令如 FLUSHALL 将自动拦截）
                  </div>
                ) : (
                  cliLogs.map((l, i) => (
                    <div key={i}>
                      <div className="text-[var(--accent)]">&gt; {l.cmd}</div>
                      <pre
                        className={`whitespace-pre-wrap pl-3 ${
                          l.err ? 'text-[var(--danger)]' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {l.out}
                      </pre>
                    </div>
                  ))
                )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runCLI(cliInput, false);
                }}
                className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 h-8"
              >
                <span className="font-mono-code text-xs text-[var(--accent)]">db{db}&gt;</span>
                <input
                  value={cliInput}
                  onChange={(e) => setCliInput(e.target.value)}
                  placeholder="输入 Redis 命令按回车执行..."
                  className="flex-1 bg-transparent font-mono-code text-xs outline-none"
                />
              </form>
            </div>
          )}
        </div>
      </div>

      {/* New Key Dialog */}
      {newKeyOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setNewKeyOpen(false)}
        >
          <form
            onSubmit={(e) => handleCreateNewKey(e, false)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
              <span className="text-sm font-semibold">新建 Redis Key (db{db})</span>
              <button type="button" onClick={() => setNewKeyOpen(false)}>
                <X className="h-4 w-4 text-[var(--text-muted)]" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Key 名称 *</label>
                <input
                  required
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="例如 user:profile:1001"
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">数据类型</label>
                  <select
                    value={newKeyType}
                    onChange={(e) => setNewKeyType(e.target.value as typeof newKeyType)}
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs"
                  >
                    <option value="string">String</option>
                    <option value="hash">Hash (JSON 对象)</option>
                    <option value="list">List (JSON 数组)</option>
                    <option value="set">Set (JSON 数组)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">TTL 秒 (-1 永不过期)</label>
                  <input
                    type="number"
                    value={newKeyTTL}
                    onChange={(e) => setNewKeyTTL(e.target.value)}
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">值</label>
                <textarea
                  rows={4}
                  value={newKeyVal}
                  onChange={(e) => setNewKeyVal(e.target.value)}
                  placeholder={newKeyType === 'string' ? '{"status":"ok"}' : newKeyType === 'hash' ? '{"name":"alice","role":"vip"}' : '["item1","item2"]'}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 font-mono-code text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setNewKeyOpen(false)}
                className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white"
              >
                写入 Redis
              </button>
            </div>
          </form>
        </div>
      )}

      <GuardConfirmDialog
        open={Boolean(pendingAction)}
        decision={pendingAction?.decision}
        commandPreview={pendingAction?.preview || ''}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => pendingAction?.runConfirmed()}
      />
    </div>
  );
};
