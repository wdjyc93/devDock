import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Braces,
  Clock,
  Columns2,
  Copy,
  Database,
  FileDiff,
  KeyRound,
  Pencil,
  Plus,
  Search,
  SearchCode,
  Shield,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { Connection, SSHTunnel } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface ResourceSidebarProps {
  connections: Connection[];
  tunnels: SSHTunnel[];
  activeEnvName: string;
  onRefresh?: () => void;
}

const SIDEBAR_WIDTH_KEY = 'devdock.layout.resourceSidebarWidth';
const DEFAULT_SIDEBAR_WIDTH = 256;

function readSavedSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 180 && raw <= 440) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

const QUICK_TOOLS = [
  { id: 'json', label: 'JSON 格式化 / 转类型', icon: Braces },
  { id: 'jwt', label: 'JWT 令牌解码', icon: KeyRound },
  { id: 'timestamp', label: '时间戳转换', icon: Clock },
  { id: 'diff', label: '文本 Diff 对比', icon: FileDiff },
];

export const ResourceSidebar: React.FC<ResourceSidebarProps> = ({
  connections,
  tunnels,
  activeEnvName,
  onRefresh,
}) => {
  const [filter, setFilter] = useState('');
  const [width, setWidth] = useState<number>(readSavedSidebarWidth);
  const [resizing, setResizing] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ conn: Connection; x: number; y: number } | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);

  const {
    activeSection,
    activeTabId,
    openTab,
    openNewConnectionModal,
    openCloneConnectionModal,
    sendToDevTool,
    pushToast,
    confirmAction,
  } = useWorkspaceStore();

  useEffect(() => {
    if (!ctxMenu) return;
    const closeOnDown = (e: MouseEvent) => {
      if (ctxRef.current && ctxRef.current.contains(e.target as Node)) return;
      setCtxMenu(null);
    };
    const closeOnKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    const close = () => setCtxMenu(null);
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
  }, [ctxMenu]);

  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    setResizing(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(440, Math.max(180, Math.round(startWidth + (ev.clientX - startX))));
      setWidth(next);
      try {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResetWidth = () => {
    setWidth(DEFAULT_SIDEBAR_WIDTH);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(DEFAULT_SIDEBAR_WIDTH));
    } catch {
      // ignore
    }
  };

  const tunnelMap = useMemo(() => {
    const m = new Map<string, SSHTunnel>();
    tunnels.forEach((t) => m.set(t.id, t));
    return m;
  }, [tunnels]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return connections;
    return connections.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.type.toLowerCase().includes(q) ||
        (c.config.host || '').toLowerCase().includes(q)
    );
  }, [connections, filter]);

  const sqlConns = filtered.filter((c) => c.type === 'mysql');
  const redisConns = filtered.filter((c) => c.type === 'redis');
  const esConns = filtered.filter((c) => c.type === 'es');
  const sshConns = filtered.filter((c) => c.type === 'ssh');
  const otherConns = filtered.filter((c) => !['mysql', 'redis', 'es', 'ssh'].includes(c.type));
  const showSQL = activeSection !== 'redis' && activeSection !== 'ssh' && activeSection !== 'es';
  const showRedis = activeSection !== 'sql' && activeSection !== 'ssh' && activeSection !== 'es';
  const showES = activeSection !== 'sql' && activeSection !== 'redis' && activeSection !== 'ssh';
  const showSSH = activeSection !== 'sql' && activeSection !== 'redis' && activeSection !== 'es';
  const showOther =
    activeSection !== 'sql' &&
    activeSection !== 'redis' &&
    activeSection !== 'es' &&
    activeSection !== 'ssh';
  const visibleCount =
    (showSQL ? sqlConns.length : 0) +
    (showRedis ? redisConns.length : 0) +
    (showES ? esConns.length : 0) +
    (showSSH ? sshConns.length : 0) +
    (showOther ? otherConns.length : 0);

  const openConnection = (conn: Connection, split = false) => {
    if (conn.type === 'mysql') {
      openTab(
        {
          id: `sql-${conn.id}`,
          title: conn.name,
          kind: 'sql',
          connectionId: conn.id,
        },
        split
      );
      return;
    }
    if (conn.type === 'redis') {
      openTab(
        {
          id: `redis-${conn.id}`,
          title: conn.name,
          kind: 'redis',
          connectionId: conn.id,
        },
        split
      );
      return;
    }
    if (conn.type === 'es') {
      openTab(
        {
          id: `es-${conn.id}`,
          title: conn.name,
          kind: 'es',
          connectionId: conn.id,
        },
        split
      );
      return;
    }
    if (conn.type === 'ssh') {
      openTab(
        {
          id: `ssh-${conn.id}`,
          title: conn.name,
          kind: 'ssh',
          connectionId: conn.id,
        },
        split
      );
      return;
    }
    openTab({ id: 'tab-roadmap', title: '扩展模块路线', kind: 'roadmap' }, split);
  };

  const handleTestConn = async (c: Connection) => {
    try {
      const res = await api.testSavedConnection(c.id);
      if (res.ok) {
        pushToast({
          kind: 'success',
          title: `连接成功：${c.name}`,
          detail: `${res.latency_ms}ms · ${res.version || 'OK'}`,
        });
      } else {
        pushToast({ kind: 'error', title: `连接失败：${c.name}`, detail: res.message });
      }
    } catch (e) {
      pushToast({ kind: 'error', title: '测速异常', detail: (e as Error).message });
    }
  };

  const handleDeleteConn = async (c: Connection) => {
    const ok = await confirmAction({
      title: '确认删除连接',
      description: '确定要移除以下数据源连接吗？',
      detail: `${c.name} (${c.type.toUpperCase()})`,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteConnection(c.id);
      pushToast({ kind: 'info', title: `已删除连接：${c.name}` });
      onRefresh?.();
    } catch (e) {
      pushToast({ kind: 'error', title: '删除失败', detail: (e as Error).message });
    }
  };

  const renderGroup = (
    title: string,
    items: Connection[],
    iconType: 'sql' | 'redis' | 'es' | 'ssh' | 'other'
  ) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-3">
        <div className="mb-1 flex items-center justify-between px-2 text-[11px] font-medium text-[var(--text-muted)]">
          <span>{title}</span>
          <span className="tabular-nums">{items.length}</span>
        </div>
        <div className="space-y-0.5">
          {items.map((conn) => {
            const tabId =
              iconType === 'redis'
                ? `redis-${conn.id}`
                : iconType === 'es'
                  ? `es-${conn.id}`
                  : iconType === 'ssh'
                    ? `ssh-${conn.id}`
                    : `sql-${conn.id}`;
            const isActive = activeTabId === tabId;
            const tun = conn.tunnel_id ? tunnelMap.get(conn.tunnel_id) : undefined;
            return (
              <div
                key={conn.id}
                className={`group flex items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
                onClick={() => openConnection(conn, false)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
                  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 210));
                  setCtxMenu({ conn, x, y });
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {iconType === 'redis' ? (
                    <Zap className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" strokeWidth={1.9} />
                  ) : iconType === 'es' ? (
                    <SearchCode className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" strokeWidth={1.9} />
                  ) : iconType === 'ssh' ? (
                    <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" strokeWidth={1.85} />
                  ) : (
                    <Database className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" strokeWidth={1.85} />
                  )}
                  <div className="min-w-0">
                    <div className="truncate">{conn.name}</div>
                    <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)] font-mono-code truncate">
                      <span>{conn.type.toUpperCase()}</span>
                      {conn.config.host && <span>· {conn.config.host}</span>}
                      {tun && (
                        <span className="inline-flex items-center gap-0.5 text-[var(--success)]">
                          · <Shield className="h-2.5 w-2.5" />
                          {tun.name}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title="复制连接"
                    onClick={(e) => {
                      e.stopPropagation();
                      openCloneConnectionModal(conn.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)] transition-opacity"
                  >
                    <Copy className="h-3 w-3" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    title="编辑连接"
                    onClick={(e) => {
                      e.stopPropagation();
                      openNewConnectionModal(conn.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)] transition-opacity"
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <aside
      style={{ width: `${width}px` }}
      className="relative flex shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
            环境资源 · {activeEnvName}
          </div>
        </div>
        <button
          type="button"
          onClick={() => openNewConnectionModal(null)}
          title="在此环境新建连接"
          className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </div>

      {/* Filter input */}
      <div className="p-2">
        <div className="flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 h-7 focus-within:border-[var(--accent)]">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.75} />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤当前环境连接..."
            className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
        </div>
      </div>

      {/* Connection tree */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {visibleCount === 0 ? (
          <div className="rounded-md border border-dashed border-[var(--border-subtle)] p-3 text-center">
            <p className="text-xs text-[var(--text-secondary)]">
              当前环境暂无匹配的
                {activeSection === 'sql'
                  ? ' MySQL '
                  : activeSection === 'redis'
                    ? ' Redis '
                    : activeSection === 'es'
                      ? ' ES / OpenSearch '
                      : activeSection === 'ssh'
                        ? ' SSH 服务器 '
                        : ''}
                连接
              </p>
              <button
                type="button"
                onClick={() => openNewConnectionModal(null)}
                className="mt-2 text-xs font-medium text-[var(--accent)] hover:underline"
              >
                + 添加
                {activeSection === 'sql'
                  ? ' MySQL 数据库'
                  : activeSection === 'redis'
                    ? ' Redis 缓存'
                    : activeSection === 'es'
                      ? ' ES / OpenSearch'
                      : activeSection === 'ssh'
                        ? ' SSH 服务器'
                        : '数据库 / Redis / ES / SSH'}
              </button>
            </div>
          ) : (
            <>
              {showSQL && renderGroup('MySQL 数据库', sqlConns, 'sql')}
              {showRedis && renderGroup('Redis 缓存', redisConns, 'redis')}
              {showES && renderGroup('ES / OpenSearch', esConns, 'es')}
              {showSSH && renderGroup('SSH 服务器 / SFTP', sshConns, 'ssh')}
              {showOther && renderGroup('其他连接', otherConns, 'other')}
            </>
          )}
      </div>

      {/* Pinned quick devtools */}
      <div className="border-t border-[var(--border-subtle)] p-2">
        <div className="mb-1 flex items-center justify-between px-2 text-[11px] font-medium text-[var(--text-muted)]">
          <span>快捷小工具（点击右侧分屏）</span>
        </div>
        <div className="space-y-0.5">
          {QUICK_TOOLS.map((tool) => {
            const Icon = tool.icon;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => sendToDevTool(tool.id, '', true)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Icon className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.75} />
                <span className="truncate">{tool.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right-edge horizontal resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        title="左右拖拽调整侧边栏宽度（双击恢复默认）"
        onPointerDown={handleResizeStart}
        onDoubleClick={handleResetWidth}
        className={`absolute top-0 right-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors ${
          resizing ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
        }`}
      />

      {ctxMenu && (
        <div
          ref={ctxRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="fixed z-[70] w-44 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs shadow-2xl select-none"
        >
          <button
            type="button"
            onClick={() => {
              openConnection(ctxMenu.conn, false);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>打开工作区</span>
          </button>
          <button
            type="button"
            onClick={() => {
              openConnection(ctxMenu.conn, true);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Columns2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>右侧分屏打开</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.conn;
              setCtxMenu(null);
              handleTestConn(target);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Activity className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>测速连接</span>
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            type="button"
            onClick={() => {
              openCloneConnectionModal(ctxMenu.conn.id);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>复制连接</span>
          </button>
          <button
            type="button"
            onClick={() => {
              openNewConnectionModal(ctxMenu.conn.id);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>编辑连接</span>
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.conn;
              setCtxMenu(null);
              handleDeleteConn(target);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除连接</span>
          </button>
        </div>
      )}
    </aside>
  );
};
