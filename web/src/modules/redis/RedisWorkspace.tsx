import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Filter,
  Folder,
  Key,
  Minimize2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Trash2,
  Wand2,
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
import { formatShortcut } from '@/lib/platform';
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

const REDIS_TREE_WIDTH_KEY = 'devdock.redis.treeWidth';
const REDIS_CLI_OPEN_KEY = 'devdock.redis.cliOpen';
const REDIS_CLI_HEIGHT_KEY = 'devdock.redis.cliHeight';
const REDIS_FUZZY_KEY = 'devdock.redis.fuzzySearch';
const DEFAULT_TREE_WIDTH = 256;
const DEFAULT_CLI_HEIGHT = 176;

function cliHistoryStorageKey(connId: string): string {
  return `devdock.redis.cliHistory.v1.${connId}`;
}

function readSavedTreeWidth(): number {
  try {
    const raw = Number(localStorage.getItem(REDIS_TREE_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 180 && raw <= 480) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_TREE_WIDTH;
}

function readSavedCliOpen(): boolean {
  try {
    const raw = localStorage.getItem(REDIS_CLI_OPEN_KEY);
    if (raw !== null) return raw === 'true';
  } catch {
    // ignore
  }
  return false;
}

function readSavedCliHeight(): number {
  try {
    const raw = Number(localStorage.getItem(REDIS_CLI_HEIGHT_KEY));
    if (Number.isFinite(raw) && raw >= 110 && raw <= 480) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_CLI_HEIGHT;
}

function readSavedFuzzy(): boolean {
  try {
    const raw = localStorage.getItem(REDIS_FUZZY_KEY);
    if (raw !== null) return raw !== 'false';
  } catch {
    // ignore
  }
  return true;
}

function readSavedCliHistory(connId: string): string[] {
  try {
    const raw = localStorage.getItem(cliHistoryStorageKey(connId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string').slice(-50);
  } catch {
    // ignore
  }
  return [];
}

function resolveScanPattern(input: string, fuzzy: boolean): string {
  const trimmed = input.trim();
  if (!trimmed || trimmed === '*') return '*';
  if (!fuzzy) return trimmed;
  // If user already included Redis glob wildcards, respect their exact pattern
  if (/[*?[\]]/.test(trimmed)) return trimmed;
  return `*${trimmed}*`;
}

function detectJSONObjectOrArray(raw: string): boolean {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      return parsed !== null && typeof parsed === 'object';
    } catch {
      return false;
    }
  }
  return false;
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
  const { settings, pushToast, sendToDevTool, confirmAction } = useWorkspaceStore();

  const [db, setDb] = useState<number>(Number(connection.config.database) || 0);
  const [searchInput, setSearchInput] = useState('');
  const [fuzzySearch, setFuzzySearch] = useState<boolean>(readSavedFuzzy);
  const [appliedPattern, setAppliedPattern] = useState('*');
  const [info, setInfo] = useState<RedisInfoSummary | null>(null);
  const [keys, setKeys] = useState<RedisKeySummary[]>([]);
  const [cursor, setCursor] = useState<number>(0);
  const [dbSize, setDbSize] = useState<number>(0);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [connError, setConnError] = useState('');

  // Tree resize & context menu
  const [treeWidth, setTreeWidth] = useState<number>(readSavedTreeWidth);
  const [resizingTree, setResizingTree] = useState(false);
  const [treeCtxMenu, setTreeCtxMenu] = useState<{
    node: KeyTreeNode;
    x: number;
    y: number;
  } | null>(null);
  const treeCtxRef = useRef<HTMLDivElement | null>(null);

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

  // Embedded CLI (persisted open/height + ArrowUp/Down command history)
  const [cliOpen, setCliOpen] = useState<boolean>(readSavedCliOpen);
  const [cliHeight, setCliHeight] = useState<number>(readSavedCliHeight);
  const [resizingCli, setResizingCli] = useState(false);
  const [cliInput, setCliInput] = useState('');
  const [cliHistory, setCliHistory] = useState<string[]>(() => readSavedCliHistory(connection.id));
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const cliDraftRef = useRef<string>('');
  const cliScrollRef = useRef<HTMLDivElement | null>(null);
  const rightPaneRef = useRef<HTMLDivElement | null>(null);
  const [cliLogs, setCliLogs] = useState<
    { cmd: string; out: string; ms: number; err?: boolean }[]
  >([]);

  // Guard confirmation
  const [pendingAction, setPendingAction] = useState<{
    decision: GuardDecision;
    preview: string;
    runConfirmed: () => Promise<void>;
  } | null>(null);

  // Dismiss context menu on outside click / Escape
  useEffect(() => {
    if (!treeCtxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (treeCtxRef.current && treeCtxRef.current.contains(e.target as Node)) return;
      setTreeCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTreeCtxMenu(null);
    };
    const close = () => setTreeCtxMenu(null);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [treeCtxMenu]);

  // Auto-scroll CLI output log when new log arrives
  useEffect(() => {
    if (cliScrollRef.current) {
      cliScrollRef.current.scrollTop = cliScrollRef.current.scrollHeight;
    }
  }, [cliLogs, cliOpen]);

  const loadInfoAndKeys = useCallback(
    async (nextDB = db, rawInput = searchInput, useFuzzy = fuzzySearch, appendCursor = 0) => {
      const scanPattern = resolveScanPattern(rawInput, useFuzzy);
      setAppliedPattern(scanPattern);
      setLoadingKeys(true);
      setConnError('');
      try {
        const [infoRes, scanRes] = await Promise.all([
          api.redisInfo(connection.id, nextDB),
          api.redisScanKeys(connection.id, nextDB, scanPattern, appendCursor, 200),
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
    [connection.id, db, searchInput, fuzzySearch]
  );

  useEffect(() => {
    loadInfoAndKeys(db, searchInput, fuzzySearch, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id, db]);

  const toggleCliOpen = () => {
    setCliOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(REDIS_CLI_OPEN_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const toggleFuzzySearch = () => {
    const next = !fuzzySearch;
    setFuzzySearch(next);
    try {
      localStorage.setItem(REDIS_FUZZY_KEY, String(next));
    } catch {
      // ignore
    }
    if (searchInput.trim()) {
      void loadInfoAndKeys(db, searchInput, next, 0);
    }
  };

  const copyText = (text: string, title: string) => {
    navigator.clipboard
      .writeText(text)
      .then(() => pushToast({ kind: 'info', title }))
      .catch(() => pushToast({ kind: 'error', title: '复制失败' }));
  };

  const handleFormatJSONInPlace = (minify = false) => {
    const trimmed = editValue.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      setEditValue(minify ? JSON.stringify(parsed) : JSON.stringify(parsed, null, 2));
      pushToast({
        kind: 'info',
        title: minify ? '已压缩为单行 JSON' : '已格式化为美化 JSON',
      });
    } catch (e) {
      pushToast({
        kind: 'warning',
        title: '当前内容不是合法 JSON',
        detail: (e as Error).message,
      });
    }
  };

  const openKey = async (keyName: string, showRefreshToast = false) => {
    if (showRefreshToast) setRefreshingKey(true);
    try {
      const detail = await api.redisGetKey(connection.id, db, keyName);
      setSelectedKey(detail);
      setEditTTL(String(detail.ttl));
      if (detail.type === 'string') {
        const raw = detail.string || '';
        setEditValue(raw);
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
        pushToast({
          kind: 'info',
          title: `已刷新 Key：${detail.key}`,
          detail: `当前 TTL：${ttlLabel}`,
        });
      }
    } catch (e) {
      pushToast({ kind: 'error', title: '读取 Key 失败', detail: (e as Error).message });
      if (showRefreshToast) {
        setSelectedKey(null);
        loadInfoAndKeys(db, searchInput, fuzzySearch, 0);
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
      if (selectedKey?.key === keyName) {
        setSelectedKey(null);
      }
      setPendingAction(null);
      loadInfoAndKeys(db, searchInput, fuzzySearch, 0);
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
      await loadInfoAndKeys(db, searchInput, fuzzySearch, 0);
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

  const pushCliHistory = (cmd: string) => {
    setCliHistory((prev) => {
      const dedup = prev[prev.length - 1] === cmd ? prev : [...prev, cmd];
      const next = dedup.slice(-50);
      try {
        localStorage.setItem(cliHistoryStorageKey(connection.id), JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
    setHistoryCursor(-1);
    cliDraftRef.current = '';
  };

  const runCLI = async (rawCmd: string, confirmed = false) => {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    if (!confirmed) {
      pushCliHistory(cmd);
    }
    try {
      const res = await api.redisCommand(connection.id, { db, command: cmd, confirmed });
      setCliLogs((prev) => [...prev.slice(-50), { cmd, out: res.output, ms: res.duration_ms }]);
      setCliInput('');
      setPendingAction(null);
      if (!/^(get|scan|ttl|pttl|info|ping|type|hget|hgetall|llen|scard|zcard|exists)/i.test(cmd)) {
        loadInfoAndKeys(db, searchInput, fuzzySearch, 0);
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
          ...prev.slice(-50),
          { cmd, out: (err as Error).message, ms: 0, err: true },
        ]);
      }
    }
  };

  const handleCliKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (cliHistory.length === 0) return;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (historyCursor === -1) {
        cliDraftRef.current = cliInput;
        const idx = cliHistory.length - 1;
        setHistoryCursor(idx);
        setCliInput(cliHistory[idx]);
      } else if (historyCursor > 0) {
        const idx = historyCursor - 1;
        setHistoryCursor(idx);
        setCliInput(cliHistory[idx]);
      }
    } else if (e.key === 'ArrowDown') {
      if (historyCursor === -1) return;
      e.preventDefault();
      if (historyCursor < cliHistory.length - 1) {
        const idx = historyCursor + 1;
        setHistoryCursor(idx);
        setCliInput(cliHistory[idx]);
      } else {
        setHistoryCursor(-1);
        setCliInput(cliDraftRef.current);
      }
    }
  };

  const handleResizeTreeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = treeWidth;
    setResizingTree(true);
    let latest = startWidth;

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(480, Math.max(180, Math.round(startWidth + (ev.clientX - startX))));
      latest = next;
      setTreeWidth(next);
    };
    const onUp = () => {
      setResizingTree(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem(REDIS_TREE_WIDTH_KEY, String(latest));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResetTreeWidth = () => {
    setTreeWidth(DEFAULT_TREE_WIDTH);
    try {
      localStorage.setItem(REDIS_TREE_WIDTH_KEY, String(DEFAULT_TREE_WIDTH));
    } catch {
      // ignore
    }
  };

  const handleResizeCliStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = cliHeight;
    const paneHeight = rightPaneRef.current?.getBoundingClientRect().height || window.innerHeight;
    const maxHeight = Math.max(200, paneHeight - 160);
    setResizingCli(true);
    let latest = startHeight;

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(
        maxHeight,
        Math.max(110, Math.round(startHeight - (ev.clientY - startY)))
      );
      latest = next;
      setCliHeight(next);
    };
    const onUp = () => {
      setResizingCli(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem(REDIS_CLI_HEIGHT_KEY, String(latest));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResetCliHeight = () => {
    setCliHeight(DEFAULT_CLI_HEIGHT);
    try {
      localStorage.setItem(REDIS_CLI_HEIGHT_KEY, String(DEFAULT_CLI_HEIGHT));
    } catch {
      // ignore
    }
  };

  const tree = useMemo(() => buildKeyTree(keys, ':'), [keys]);
  const isValueJSON = useMemo(() => detectJSONObjectOrArray(editValue), [editValue]);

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
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 196));
                const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 140));
                setTreeCtxMenu({ node, x, y });
              }}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="flex w-full items-center justify-between rounded py-1 pr-2 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-1 min-w-0">
                {open ? (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0" />
                )}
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
          title={item.key}
          onClick={() => openKey(item.key)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
            const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 140));
            setTreeCtxMenu({ node, x, y });
          }}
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
            onClick={toggleCliOpen}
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
        {/* Left Resizable Key tree */}
        <div
          style={{ width: `${treeWidth}px` }}
          className="relative flex shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] select-none"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadInfoAndKeys(db, searchInput, fuzzySearch, 0);
            }}
            className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] p-2"
          >
            <div className="flex flex-1 min-w-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-2 pr-1 h-7 focus-within:border-[var(--accent)]">
              <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={fuzzySearch ? '搜索 Key（自动模糊匹配）' : 'SCAN 通配模式 (如 user:*)'}
                className="w-full bg-transparent font-mono-code text-xs outline-none placeholder:font-sans placeholder:text-[11px]"
              />
              {searchInput && (
                <button
                  type="button"
                  title="清空搜索并显示全部"
                  onClick={() => {
                    setSearchInput('');
                    void loadInfoAndKeys(db, '', fuzzySearch, 0);
                  }}
                  className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                onClick={toggleFuzzySearch}
                title={
                  fuzzySearch
                    ? '当前为模糊包含匹配（输入 user 自动按 *user* 搜索；点击切换为精确通配）'
                    : '当前为精确 SCAN 通配（需手动写 *；点击切换为自动模糊匹配）'
                }
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  fuzzySearch
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {fuzzySearch ? '模糊' : '精确'}
              </button>
            </div>
            <button
              type="submit"
              title="基于 SCAN 搜索/刷新（不阻塞主线程）"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingKeys ? 'animate-spin' : ''}`} />
            </button>
          </form>

          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-2.5 py-1 text-[10px] text-[var(--text-muted)] font-mono-code">
            <span className="truncate">
              已加载 {keys.length} / 总计 {dbSize}
              {appliedPattern !== '*' ? ` (${appliedPattern})` : ''}
            </span>
            <span className="shrink-0">分隔符 :</span>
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
                {appliedPattern !== '*'
                  ? `未找到匹配 ${appliedPattern} 的 Key`
                  : '当前 DB 暂无 Key'}
              </div>
            ) : (
              <>
                {renderTree(tree)}
                {cursor > 0 && (
                  <button
                    type="button"
                    onClick={() => loadInfoAndKeys(db, searchInput, fuzzySearch, cursor)}
                    className="mt-2 w-full rounded border border-[var(--border-subtle)] py-1 text-xs text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                  >
                    继续 SCAN 下一页 (cursor={cursor})
                  </button>
                )}
              </>
            )}
          </div>

          {/* Right-edge horizontal resize handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            title="左右拖拽调整 Key 树宽度（双击恢复默认）"
            onPointerDown={handleResizeTreeStart}
            onDoubleClick={handleResetTreeWidth}
            className={`absolute top-0 right-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors ${
              resizingTree ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
            }`}
          />
        </div>

        {/* Right key detail editor + optional resizable CLI */}
        <div
          ref={rightPaneRef}
          className={`flex flex-1 min-w-0 flex-col ${resizingCli ? 'select-none cursor-row-resize' : ''}`}
        >
          <div className="flex-1 min-h-0 overflow-auto p-4">
            {!selectedKey ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-xs text-[var(--text-muted)]">
                <Key className="mb-2 h-7 w-7 opacity-40" />
                <p>从左侧选择任意 Redis Key 查看或编辑</p>
                <p className="mt-1 text-[11px]">
                  输入关键字回车即可模糊搜索 Key · 支持原地 JSON 格式化与小工具解析
                </p>
              </div>
            ) : (
              <div className="flex h-full flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="shrink-0 rounded bg-[var(--accent-soft)] px-2 py-0.5 font-mono-code text-[11px] font-semibold uppercase text-[var(--accent)]">
                      {selectedKey.type}
                    </span>
                    <span
                      title={selectedKey.key}
                      className="truncate font-mono-code text-sm font-semibold text-[var(--text-primary)] select-text"
                    >
                      {selectedKey.key}
                    </span>
                    <button
                      type="button"
                      title="复制完整 Key 名称"
                      onClick={() => copyText(selectedKey.key, `已复制 Key：${selectedKey.key}`)}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    {isValueJSON && (
                      <span className="shrink-0 rounded bg-[var(--success-soft)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--success)]">
                        JSON
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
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
                      onClick={() => handleFormatJSONInPlace(false)}
                      title="原地格式化 JSON（2 空格缩进）"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Wand2 className="h-3.5 w-3.5" />
                      格式化
                    </button>
                    <button
                      type="button"
                      onClick={() => handleFormatJSONInPlace(true)}
                      title="压缩 JSON 为单行"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Minimize2 className="h-3.5 w-3.5" />
                      压缩
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText(editValue, '已复制 Key 值')}
                      title="复制当前编辑器的值"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      复制值
                    </button>
                    <button
                      type="button"
                      onClick={() => sendToDevTool('json', editValue, false)}
                      title="发送到 JSON 工具（支持生成 TS/Go 类型）"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Braces className="h-3.5 w-3.5" />
                      JSON 工具
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSaveKey(false)}
                      title={`保存修改 (${formatShortcut('S')})`}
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
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault();
                      void handleSaveKey(false);
                    }
                  }}
                  spellCheck={false}
                  style={{
                    fontSize: `${settings.editorFontSize}px`,
                    fontFamily: settings.editorFontFamily,
                  }}
                  className="flex-1 min-h-48 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}
          </div>

          {/* Embedded Resizable Redis CLI with Up/Down History */}
          {cliOpen && (
            <>
              <div
                role="separator"
                aria-orientation="horizontal"
                title="上下拖拽调整 CLI 高度（双击恢复默认）"
                onPointerDown={handleResizeCliStart}
                onDoubleClick={handleResetCliHeight}
                className={`group flex h-1.5 shrink-0 cursor-row-resize touch-none items-center justify-center border-t border-[var(--border-subtle)] transition-colors ${
                  resizingCli
                    ? 'bg-[var(--accent)]/25'
                    : 'bg-[var(--bg-sidebar)] hover:bg-[var(--accent)]/15'
                }`}
              >
                <span className="h-0.5 w-10 rounded-full bg-[var(--border-strong)] group-hover:bg-[var(--accent)]" />
              </div>
              <div
                style={{ height: `${cliHeight}px` }}
                className="flex shrink-0 flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]"
              >
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1 text-[11px] text-[var(--text-muted)]">
                  <span className="font-medium">
                    嵌入式 Redis CLI · db{db} · 按 ↑/↓ 翻阅历史命令
                    {env?.read_only_default ? ' · 只读护栏生效' : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCliLogs([])}
                      className="hover:text-[var(--text-primary)]"
                    >
                      清屏
                    </button>
                    <button
                      type="button"
                      onClick={toggleCliOpen}
                      title="收起 CLI"
                      className="hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div
                  ref={cliScrollRef}
                  className="flex-1 overflow-y-auto px-3 py-2 font-mono-code text-xs space-y-1.5"
                >
                  {cliLogs.length === 0 ? (
                    <div className="text-[var(--text-muted)]">
                      示例：PING · DBSIZE · GET user:1001 · HGETALL session:abc（高危命令如 FLUSHALL 将自动拦截）
                    </div>
                  ) : (
                    cliLogs.map((l, i) => (
                      <div key={i}>
                        <div className="flex items-center justify-between text-[var(--accent)]">
                          <span>&gt; {l.cmd}</span>
                          {!l.err && (
                            <span className="text-[10px] text-[var(--text-muted)]">{l.ms}ms</span>
                          )}
                        </div>
                        <pre
                          className={`whitespace-pre-wrap pl-3 select-text ${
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
                    onChange={(e) => {
                      setCliInput(e.target.value);
                      if (historyCursor !== -1) setHistoryCursor(-1);
                    }}
                    onKeyDown={handleCliKeyDown}
                    placeholder="输入 Redis 命令按回车执行（↑ / ↓ 切换历史命令）..."
                    className="flex-1 bg-transparent font-mono-code text-xs outline-none"
                  />
                </form>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Left Key Tree Right-Click Context Menu */}
      {treeCtxMenu && (
        <div
          ref={treeCtxRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: treeCtxMenu.x, top: treeCtxMenu.y }}
          className="fixed z-[70] w-48 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs shadow-2xl select-none"
        >
          {treeCtxMenu.node.isFolder ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const prefix = `${treeCtxMenu.node.fullPath}:*`;
                  setTreeCtxMenu(null);
                  copyText(prefix, `已复制前缀：${prefix}`);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>复制目录通配符</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const prefix = `${treeCtxMenu.node.fullPath}:*`;
                  setTreeCtxMenu(null);
                  setSearchInput(prefix);
                  void loadInfoAndKeys(db, prefix, fuzzySearch, 0);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Filter className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>仅筛选此目录</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const prefix = `${treeCtxMenu.node.fullPath}:`;
                  setTreeCtxMenu(null);
                  setNewKeyName(prefix);
                  setNewKeyOpen(true);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>在此目录下新建 Key</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  const k = treeCtxMenu.node.fullPath;
                  setTreeCtxMenu(null);
                  copyText(k, `已复制 Key：${k}`);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>复制 Key 名称</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const k = treeCtxMenu.node.fullPath;
                  setTreeCtxMenu(null);
                  void openKey(k, true);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>刷新此 Key</span>
              </button>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  const k = treeCtxMenu.node.fullPath;
                  setTreeCtxMenu(null);
                  void handleDeleteKey(k, false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除此 Key</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* New Key Dialog */}
      {newKeyOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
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
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    TTL 秒 (-1 永不过期)
                  </label>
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
                  placeholder={
                    newKeyType === 'string'
                      ? '{"status":"ok"}'
                      : newKeyType === 'hash'
                        ? '{"name":"alice","role":"vip"}'
                        : '["item1","item2"]'
                  }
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
