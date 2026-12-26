import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Copy,
  Database,
  Inbox,
  MessageSquare,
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
import { useWorkspaceStore, type ConfigurableNavItemId } from '@/stores/workspace';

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
    settings,
    openTab,
    openNewConnectionModal,
    openCloneConnectionModal,
    pushToast,
    confirmAction,
  } = useWorkspaceStore();

  const hiddenNavSet = useMemo(
    () => new Set<ConfigurableNavItemId>(settings.hiddenNavItems || []),
    [settings.hiddenNavItems]
  );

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
  const mqConns = filtered.filter((c) => c.type === 'kafka' || c.type === 'rabbitmq');
  const sshConns = filtered.filter((c) => c.type === 'ssh');
  const otherConns = filtered.filter(
    (c) => !['mysql', 'redis', 'es', 'kafka', 'rabbitmq', 'ssh'].includes(c.type)
  );
  const scoped =
    activeSection === 'sql' ||
    activeSection === 'redis' ||
    activeSection === 'es' ||
    activeSection === 'mq' ||
    activeSection === 'ssh';
  const showSQL = (!scoped || activeSection === 'sql') && !hiddenNavSet.has('sql');
  const showRedis = (!scoped || activeSection === 'redis') && !hiddenNavSet.has('redis');
  const showES = (!scoped || activeSection === 'es') && !hiddenNavSet.has('es');
  const showMQ = (!scoped || activeSection === 'mq') && !hiddenNavSet.has('mq');
  const showSSH = (!scoped || activeSection === 'ssh') && !hiddenNavSet.has('ssh');
  const showOther = !scoped;
  const visibleCount =
    (showSQL ? sqlConns.length : 0) +
    (showRedis ? redisConns.length : 0) +
    (showES ? esConns.length : 0) +
    (showMQ ? mqConns.length : 0) +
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
    if (conn.type === 'kafka') {
      openTab(
        {
          id: `kafka-${conn.id}`,
          title: conn.name,
          kind: 'kafka',
          connectionId: conn.id,
        },
        split
      );
      return;
    }
    if (conn.type === 'rabbitmq') {
      openTab(
        {
          id: `rabbitmq-${conn.id}`,
          title: conn.name,
          kind: 'rabbitmq',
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
    openTab({ id: 'tab-hub', title: '连接中心', kind: 'hub' }, split);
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
    iconType: 'sql' | 'redis' | 'es' | 'mq' | 'ssh' | 'other'
  ) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 shadow-2xs">
        <div className="px-2 pt-1 pb-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
          {title}
        </div>
        <div className="space-y-1">
          {items.map((conn) => {
            const tabId =
              iconType === 'redis'
                ? `redis-${conn.id}`
                : iconType === 'es'
                  ? `es-${conn.id}`
                  : iconType === 'mq'
                    ? `${conn.type}-${conn.id}`
                    : iconType === 'ssh'
                      ? `ssh-${conn.id}`
                      : `sql-${conn.id}`;
            const isActive = activeTabId === tabId;
            const tun = conn.tunnel_id ? tunnelMap.get(conn.tunnel_id) : undefined;
            const isJumpServer = Boolean(conn.config.jumpserver_asset_id);
            const rawHost = conn.config.host || conn.type.toUpperCase();
            const endpoint =
              conn.config.port && !rawHost.includes(':') && !rawHost.includes(',')
                ? `${rawHost}:${conn.config.port}`
                : rawHost;

            const iconBadgeClass = isActive
              ? 'bg-white/20 text-white'
              : iconType === 'redis'
                ? 'bg-gradient-to-br from-orange-500 to-red-500 text-white shadow-2xs'
                : iconType === 'es'
                  ? 'bg-gradient-to-br from-teal-500 to-emerald-600 text-white shadow-2xs'
                  : iconType === 'mq'
                    ? conn.type === 'rabbitmq'
                      ? 'bg-gradient-to-br from-orange-500 to-rose-500 text-white shadow-2xs'
                      : 'bg-gradient-to-br from-amber-500 to-orange-600 text-white shadow-2xs'
                    : iconType === 'ssh'
                      ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-2xs'
                      : 'bg-gradient-to-br from-blue-500 to-indigo-600 text-white shadow-2xs';

            return (
              <div
                key={conn.id}
                className={`group flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition-all cursor-pointer ${
                  isActive
                    ? 'bg-[var(--accent)] text-white shadow-xs font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/75 hover:text-[var(--text-primary)]'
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
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${iconBadgeClass}`}
                  >
                    {iconType === 'redis' ? (
                      <Zap className="h-3.5 w-3.5" strokeWidth={2} />
                    ) : iconType === 'es' ? (
                      <SearchCode className="h-3.5 w-3.5" strokeWidth={2} />
                    ) : iconType === 'mq' ? (
                      conn.type === 'rabbitmq' ? (
                        <Inbox className="h-3.5 w-3.5" strokeWidth={2} />
                      ) : (
                        <MessageSquare className="h-3.5 w-3.5" strokeWidth={2} />
                      )
                    ) : iconType === 'ssh' ? (
                      <Terminal className="h-3.5 w-3.5" strokeWidth={2} />
                    ) : (
                      <Database className="h-3.5 w-3.5" strokeWidth={2} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={`truncate text-[12.5px] leading-tight ${
                          isActive ? 'text-white font-semibold' : 'text-[var(--text-primary)] font-medium'
                        }`}
                      >
                        {conn.name}
                      </span>
                      {iconType === 'mq' && (
                        <span
                          className={`shrink-0 rounded px-1.5 py-px text-[10px] font-medium ${
                            isActive
                              ? 'bg-white/20 text-white'
                              : conn.type === 'rabbitmq'
                                ? 'bg-[var(--ds-rabbitmq-soft)] text-[var(--ds-rabbitmq)]'
                                : 'bg-[var(--ds-kafka-soft)] text-[var(--ds-kafka)]'
                          }`}
                        >
                          {conn.type === 'rabbitmq' ? 'RMQ' : 'Kafka'}
                        </span>
                      )}
                      {isJumpServer && iconType !== 'mq' && (
                        <span
                          className={`shrink-0 rounded px-1.5 py-px text-[10px] font-medium ${
                            isActive
                              ? 'bg-white/20 text-white'
                              : 'bg-[var(--success-soft)] text-[var(--success)]'
                          }`}
                        >
                          堡垒机
                        </span>
                      )}
                    </div>
                    <div
                      className={`mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight font-mono-code truncate ${
                        isActive ? 'text-white/80' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <span className="truncate">{endpoint}</span>
                      {tun && (
                        <span
                          className={`inline-flex items-center gap-0.5 shrink-0 ${
                            isActive ? 'text-white/90' : 'text-[var(--success)]'
                          }`}
                          title={`经由隧道 ${tun.name}`}
                        >
                          <Shield className="h-3 w-3 shrink-0" />
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title="复制连接"
                    aria-label={`复制连接 ${conn.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openCloneConnectionModal(conn.id);
                    }}
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md cursor-pointer ${
                      isActive
                        ? 'text-white/85 hover:bg-white/20 hover:text-white'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Copy className="h-3 w-3" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    title="编辑连接"
                    aria-label={`编辑连接 ${conn.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openNewConnectionModal(conn.id);
                    }}
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md cursor-pointer ${
                      isActive
                        ? 'text-white/85 hover:bg-white/20 hover:text-white'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Pencil className="h-3 w-3" strokeWidth={1.75} />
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
      {/* Header (deduplicated: active env already shown in EnvTopBar) */}
      <div className="flex h-11 shrink-0 items-center justify-between px-3">
        <div className="min-w-0">
          <div className="text-xs font-bold text-[var(--text-primary)] truncate" title={`当前环境：${activeEnvName}`}>
            连接资源
          </div>
        </div>
        <button
          type="button"
          onClick={() => openNewConnectionModal(null)}
          title="在此环境新建连接"
          aria-label="在此环境新建连接"
          className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent)]/20 transition-colors cursor-pointer"
        >
          <Plus className="h-3 w-3" strokeWidth={2.2} />
          <span>新建</span>
        </button>
      </div>

      {/* Filter input */}
      <div className="px-2.5 pb-2.5">
        <div className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 focus-within:border-[var(--accent)] transition-colors">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.75} />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤连接、IP..."
            className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
        </div>
      </div>

      {/* Connection tree */}
      <div className="flex-1 overflow-y-auto px-2.5 pb-3">
        {visibleCount === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-3.5 text-center">
            <p className="text-xs text-[var(--text-secondary)]">
              当前环境暂无匹配的
                {activeSection === 'sql'
                  ? ' MySQL '
                  : activeSection === 'redis'
                    ? ' Redis '
                    : activeSection === 'es'
                      ? ' ES / OpenSearch '
                      : activeSection === 'mq'
                        ? ' Kafka / RabbitMQ '
                        : activeSection === 'ssh'
                          ? ' SSH 服务器 '
                          : ''}
                连接
              </p>
              <button
                type="button"
                onClick={() => openNewConnectionModal(null)}
                className="mt-2 text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
              >
                + 添加
                {activeSection === 'sql'
                  ? ' MySQL 数据库'
                  : activeSection === 'redis'
                    ? ' Redis 缓存'
                    : activeSection === 'es'
                      ? ' ES / OpenSearch'
                      : activeSection === 'mq'
                        ? ' Kafka / RabbitMQ'
                        : activeSection === 'ssh'
                          ? ' SSH 服务器'
                          : '数据源连接'}
              </button>
            </div>
          ) : (
            <>
              {showSQL && renderGroup('MySQL 数据库', sqlConns, 'sql')}
              {showRedis && renderGroup('Redis 缓存', redisConns, 'redis')}
              {showES && renderGroup('ES / OpenSearch', esConns, 'es')}
              {showMQ && renderGroup('Kafka / RabbitMQ', mqConns, 'mq')}
              {showSSH && renderGroup('SSH 服务器 / SFTP', sshConns, 'ssh')}
              {showOther && renderGroup('其他连接', otherConns, 'other')}
            </>
          )}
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
          className="devdock-glass devdock-pop fixed z-[70] w-44 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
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
