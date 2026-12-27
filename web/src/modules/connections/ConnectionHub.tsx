import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ClipboardPaste,
  Clock,
  Copy,
  Database,
  Download,
  Inbox,
  KeyRound,
  LayoutGrid,
  List,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SearchCode,
  Server,
  Shield,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { Connection, ConnectionType, Environment, SSHTunnel } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore, type ConfigurableNavItemId } from '@/stores/workspace';
import { JumpServerModal } from './JumpServerModal';
import { DBXImportModal } from './DBXImportModal';

type TypeFilterKey = 'all' | 'sql' | 'redis' | 'es' | 'mq' | 'ssh';

interface ConnectionTypeVisual {
  defaultPort: number;
  iconClass: string;
  spotlightVar: string;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const CONNECTION_TYPE_VISUAL: Record<ConnectionType, ConnectionTypeVisual> = {
  mysql: {
    defaultPort: 3306,
    iconClass: 'bg-[var(--ds-mysql-soft)] text-[var(--ds-mysql)] border border-[var(--ds-mysql)]/25',
    spotlightVar: 'var(--ds-mysql-soft)',
    Icon: Database,
  },
  redis: {
    defaultPort: 6379,
    iconClass: 'bg-[var(--ds-redis-soft)] text-[var(--ds-redis)] border border-[var(--ds-redis)]/25',
    spotlightVar: 'var(--ds-redis-soft)',
    Icon: Zap,
  },
  es: {
    defaultPort: 9200,
    iconClass: 'bg-[var(--ds-es-soft)] text-[var(--ds-es)] border border-[var(--ds-es)]/25',
    spotlightVar: 'var(--ds-es-soft)',
    Icon: SearchCode,
  },
  kafka: {
    defaultPort: 9092,
    iconClass: 'bg-[var(--ds-kafka-soft)] text-[var(--ds-kafka)] border border-[var(--ds-kafka)]/25',
    spotlightVar: 'var(--ds-kafka-soft)',
    Icon: MessageSquare,
  },
  rabbitmq: {
    defaultPort: 5672,
    iconClass: 'bg-[var(--ds-rabbitmq-soft)] text-[var(--ds-rabbitmq)] border border-[var(--ds-rabbitmq)]/25',
    spotlightVar: 'var(--ds-rabbitmq-soft)',
    Icon: Inbox,
  },
  ssh: {
    defaultPort: 22,
    iconClass: 'bg-[var(--ds-ssh-soft)] text-[var(--ds-ssh)] border border-[var(--ds-ssh)]/25',
    spotlightVar: 'var(--ds-ssh-soft)',
    Icon: Terminal,
  },
};

function formatConnectionEndpoint(c: Connection): string {
  const defaultPort = CONNECTION_TYPE_VISUAL[c.type].defaultPort;
  const host = c.config.host || '127.0.0.1';
  const port = c.config.port || defaultPort;
  if (c.type === 'ssh') {
    return `${c.config.username || 'root'}@${host}:${port}`;
  }
  return `${host}:${port}`;
}

function getConnectionNote(c: Connection): string | null {
  const raw = (c.config.notes || '').trim();
  if (!raw) return null;
  if (c.config.jumpserver_asset_id && raw.startsWith('JumpServer:')) return null;
  return raw;
}

function getStatusDotTone(
  badge: { ok: boolean; label: string } | undefined,
  ttl: { label: string; tone: 'ok' | 'warn' | 'expired' } | null
): 'ok' | 'warn' | 'idle' {
  if (badge) return badge.ok ? 'ok' : 'warn';
  if (ttl) return ttl.tone === 'ok' ? 'ok' : 'warn';
  return 'idle';
}

function formatTokenTTL(
  expiresAt: string | undefined,
  reusable: boolean | undefined,
  nowMs: number
): { label: string; tone: 'ok' | 'warn' | 'expired' } | null {
  if (!expiresAt) {
    return reusable ? { label: '可复用令牌', tone: 'ok' } : null;
  }
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.floor((ts - nowMs) / 1000);
  if (diffSec <= 0) {
    return { label: '令牌已过期', tone: 'expired' };
  }
  if (diffSec >= 86400) {
    const days = Math.floor(diffSec / 86400);
    return { label: `${reusable ? '可复用 · ' : ''}剩 ${days} 天`, tone: 'ok' };
  }
  if (diffSec >= 3600) {
    const hours = Math.floor(diffSec / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    const suffix = mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
    return { label: `${reusable ? '可复用 · ' : ''}剩 ${suffix}`, tone: 'ok' };
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  const clock = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return {
    label: `${reusable ? '可复用 · ' : ''}剩 ${clock}`,
    tone: diffSec < 60 ? 'warn' : 'ok',
  };
}

interface ConnectionHubProps {
  connections: Connection[];
  environments: Environment[];
  tunnels: SSHTunnel[];
  activeEnv?: Environment;
  onRefresh: () => void;
}

export const ConnectionHub: React.FC<ConnectionHubProps> = ({
  connections,
  environments,
  tunnels,
  activeEnv,
  onRefresh,
}) => {
  const [typeFilter, setTypeFilter] = useState<TypeFilterKey>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try {
      const saved = localStorage.getItem('devdock.hub.viewMode');
      if (saved === 'grid' || saved === 'list') return saved;
      return 'grid';
    } catch {
      return 'grid';
    }
  });
  const [query, setQuery] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [refreshingJmsId, setRefreshingJmsId] = useState<string | null>(null);
  const [testBadges, setTestBadges] = useState<
    Record<string, { ok: boolean; latencyMs?: number; label: string; shortLabel: string }>
  >({});
  const [ctxMenu, setCtxMenu] = useState<{ conn: Connection; x: number; y: number } | null>(null);
  const [jmsModalOpen, setJmsModalOpen] = useState(false);
  const [dbxModalOpen, setDbxModalOpen] = useState(false);
  const [jmsModalTab, setJmsModalTab] = useState<'assets' | 'paste'>('assets');
  const [jmsPasteTargetId, setJmsPasteTargetId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const ctxRef = useRef<HTMLDivElement | null>(null);

  const hasExpiringJumpServerToken = useMemo(
    () => connections.some((c) => Boolean(c.config.jumpserver_token_expires_at)),
    [connections]
  );

  useEffect(() => {
    if (!hasExpiringJumpServerToken) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasExpiringJumpServerToken]);

  const {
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
    if (typeFilter !== 'all' && hiddenNavSet.has(typeFilter)) {
      setTypeFilter('all');
    }
  }, [typeFilter, hiddenNavSet]);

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

  const envMap = useMemo(() => {
    const m = new Map<string, Environment>();
    environments.forEach((e) => m.set(e.id, e));
    return m;
  }, [environments]);

  const tunnelMap = useMemo(() => {
    const m = new Map<string, SSHTunnel>();
    tunnels.forEach((t) => m.set(t.id, t));
    return m;
  }, [tunnels]);

  const envScopedConnections = useMemo(() => {
    const byEnv = activeEnv ? connections.filter((c) => c.env_id === activeEnv.id) : connections;
    if (hiddenNavSet.size === 0) return byEnv;
    return byEnv.filter((c) => {
      if (c.type === 'mysql' && hiddenNavSet.has('sql')) return false;
      if (c.type === 'redis' && hiddenNavSet.has('redis')) return false;
      if (c.type === 'es' && hiddenNavSet.has('es')) return false;
      if ((c.type === 'kafka' || c.type === 'rabbitmq') && hiddenNavSet.has('mq')) return false;
      if (c.type === 'ssh' && hiddenNavSet.has('ssh')) return false;
      return true;
    });
  }, [connections, activeEnv, hiddenNavSet]);

  const typeCounts = useMemo(() => {
    const counts: Record<TypeFilterKey, number> = {
      all: envScopedConnections.length,
      sql: 0,
      redis: 0,
      es: 0,
      mq: 0,
      ssh: 0,
    };
    for (const c of envScopedConnections) {
      if (c.type === 'mysql') counts.sql += 1;
      else if (c.type === 'redis') counts.redis += 1;
      else if (c.type === 'es') counts.es += 1;
      else if (c.type === 'kafka' || c.type === 'rabbitmq') counts.mq += 1;
      else if (c.type === 'ssh') counts.ssh += 1;
    }
    return counts;
  }, [envScopedConnections]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return envScopedConnections.filter((c) => {
      if (typeFilter === 'sql' && c.type !== 'mysql') return false;
      if (typeFilter === 'redis' && c.type !== 'redis') return false;
      if (typeFilter === 'es' && c.type !== 'es') return false;
      if (typeFilter === 'mq' && c.type !== 'kafka' && c.type !== 'rabbitmq') return false;
      if (typeFilter === 'ssh' && c.type !== 'ssh') return false;
      if (q) {
        return (
          c.name.toLowerCase().includes(q) ||
          c.type.toLowerCase().includes(q) ||
          (c.config.host || '').toLowerCase().includes(q) ||
          (c.config.notes || '').toLowerCase().includes(q) ||
          (c.config.jumpserver_asset_name || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [envScopedConnections, typeFilter, query]);

  const handleOpen = (c: Connection, split = false) => {
    if (c.type === 'redis') {
      openTab({ id: `redis-${c.id}`, title: c.name, kind: 'redis', connectionId: c.id }, split);
      return;
    }
    if (c.type === 'mysql') {
      openTab({ id: `sql-${c.id}`, title: c.name, kind: 'sql', connectionId: c.id }, split);
      return;
    }
    if (c.type === 'es') {
      openTab({ id: `es-${c.id}`, title: c.name, kind: 'es', connectionId: c.id }, split);
      return;
    }
    if (c.type === 'kafka') {
      openTab({ id: `kafka-${c.id}`, title: c.name, kind: 'kafka', connectionId: c.id }, split);
      return;
    }
    if (c.type === 'rabbitmq') {
      openTab({ id: `rabbitmq-${c.id}`, title: c.name, kind: 'rabbitmq', connectionId: c.id }, split);
      return;
    }
    if (c.type === 'ssh') {
      openTab({ id: `ssh-${c.id}`, title: c.name, kind: 'ssh', connectionId: c.id }, split);
      return;
    }
    openTab({ id: 'tab-hub', title: '连接中心', kind: 'hub' }, split);
  };

  const handleTest = async (c: Connection) => {
    setTestingId(c.id);
    try {
      const res = await api.testSavedConnection(c.id);
      if (res.ok) {
        setTestBadges((prev) => ({
          ...prev,
          [c.id]: {
            ok: true,
            latencyMs: res.latency_ms,
            label: `${res.latency_ms}ms · ${res.version || 'OK'}`,
            shortLabel: `${res.latency_ms} ms`,
          },
        }));
        pushToast({ kind: 'success', title: `连接成功：${c.name}`, detail: res.version });
      } else {
        const errMsg = res.message || '连接失败';
        setTestBadges((prev) => ({
          ...prev,
          [c.id]: { ok: false, label: errMsg, shortLabel: errMsg },
        }));
        pushToast({ kind: 'error', title: `连接失败：${c.name}`, detail: errMsg });
      }
    } catch (e) {
      const errMsg = (e as Error).message || '测速请求异常';
      setTestBadges((prev) => ({
        ...prev,
        [c.id]: { ok: false, label: errMsg, shortLabel: errMsg },
      }));
      pushToast({ kind: 'error', title: '测速异常', detail: errMsg });
    } finally {
      setTestingId(null);
    }
  };

  const handleCardPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    el.style.setProperty('--my', `${e.clientY - rect.top}px`);
  };

  const handleDelete = async (c: Connection) => {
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
      onRefresh();
    } catch (e) {
      pushToast({ kind: 'error', title: '删除失败', detail: (e as Error).message });
    }
  };

  const handleRefreshJumpServer = async (c: Connection) => {
    setRefreshingJmsId(c.id);
    try {
      await api.jumpServerRefreshConnection(c.id, '');
      pushToast({
        kind: 'success',
        title: `已刷新「${c.name}」的 JumpServer 连接令牌`,
      });
      onRefresh();
    } catch (e) {
      pushToast({
        kind: 'error',
        title: '刷新 JumpServer 令牌失败',
        detail: (e as Error).message,
      });
    } finally {
      setRefreshingJmsId(null);
    }
  };

  const openContextMenu = (e: React.MouseEvent, conn: Connection) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 210));
    setCtxMenu({ conn, x, y });
  };

  const changeViewMode = (mode: 'grid' | 'list') => {
    setViewMode(mode);
    try {
      localStorage.setItem('devdock.hub.viewMode', mode);
    } catch {
      // ignore
    }
  };

  const renderStatusPill = (
    c: Connection,
    badge: { ok: boolean; latencyMs?: number; label: string; shortLabel: string } | undefined,
    ttl: { label: string; tone: 'ok' | 'warn' | 'expired' } | null,
    tun: SSHTunnel | undefined
  ) => {
    if (badge) {
      const isSlow = badge.ok && typeof badge.latencyMs === 'number' && badge.latencyMs >= 150;
      return (
        <span
          title={badge.label}
          className={`inline-flex max-w-[148px] items-center gap-1.5 truncate rounded-full px-2 py-0.5 font-mono-code text-[11px] font-medium tabular-nums ${
            !badge.ok
              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
              : isSlow
                ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                : 'bg-[var(--success-soft)] text-[var(--success)]'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              !badge.ok
                ? 'bg-[var(--danger)]'
                : isSlow
                  ? 'bg-[var(--warning)]'
                  : 'bg-[var(--success)]'
            }`}
          />
          <span className="truncate">{badge.shortLabel}</span>
        </span>
      );
    }
    if (c.config.jumpserver_asset_id && ttl) {
      return (
        <span
          title={
            c.config.jumpserver_token_expires_at
              ? `过期时间：${new Date(c.config.jumpserver_token_expires_at).toLocaleString()}`
              : undefined
          }
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-code text-[11px] font-medium tabular-nums ${
            ttl.tone === 'expired'
              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
              : ttl.tone === 'warn'
                ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                : 'bg-[var(--success-soft)] text-[var(--success)]'
          }`}
        >
          <Clock className="h-2.5 w-2.5 shrink-0" />
          <span>{ttl.label}</span>
        </span>
      );
    }
    if (tun) {
      return (
        <span
          title={`SSH 隧道：${tun.name}`}
          className="inline-flex items-center gap-1 text-[11px] text-[var(--success)]"
        >
          <Shield className="h-3 w-3 shrink-0" />
          <span className="max-w-[120px] truncate">{tun.name}</span>
        </span>
      );
    }
    return <span className="text-[11px] text-[var(--text-muted)]">直连 · 就绪</span>;
  };

  const renderCardActions = (c: Connection, compact: boolean) => {
    const isJms = Boolean(c.config.jumpserver_asset_id);
    const isTesting = testingId === c.id;
    const isRefreshing = refreshingJmsId === c.id;
    const btnHeight = compact ? 'h-6' : 'h-7';

    return (
      <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
        {isJms && (
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void handleRefreshJumpServer(c)}
            title="通过 JumpServer API 一键签发新连接令牌（支持 MFA）"
            className={`inline-flex ${btnHeight} shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 disabled:opacity-60 cursor-pointer transition-colors`}
          >
            <RefreshCw className={`h-3 w-3 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? '续期中' : '刷新令牌'}</span>
          </button>
        )}
        <button
          type="button"
          disabled={isTesting}
          onClick={() => void handleTest(c)}
          title="测试连接与延迟"
          className={
            isJms && compact
              ? `inline-flex ${btnHeight} w-6 shrink-0 items-center justify-center rounded-md bg-[var(--bg-shell)]/75 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60 cursor-pointer transition-colors`
              : `inline-flex ${btnHeight} shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--bg-shell)]/75 px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60 cursor-pointer transition-colors`
          }
        >
          {isTesting ? (
            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
          ) : (
            <Activity className="h-3 w-3" />
          )}
          {!(isJms && compact) && <span>{isTesting ? '测速中' : '测速'}</span>}
        </button>
      </div>
    );
  };

  return (
    <div className="devdock-canvas-tech flex h-full flex-col overflow-auto bg-[var(--bg-canvas)] px-6 py-5">
      <div className="relative z-10 mx-auto w-full max-w-[1140px]">
        {/* Header bar */}
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                连接中心
              </h1>
              {activeEnv && (
                <span
                  style={{
                    backgroundColor: `${activeEnv.color}16`,
                    color: activeEnv.color,
                  }}
                  className="inline-flex h-[22px] items-center gap-1.5 rounded-full px-2.5 text-[11px] font-semibold"
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: activeEnv.color }}
                  />
                  {activeEnv.name}
                </span>
              )}
              <span className="inline-flex h-[22px] items-center rounded-full bg-[var(--bg-shell)]/85 px-2.5 text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
                {envScopedConnections.length} 个连接
              </span>
            </div>
            <p
              title="集中管理当前环境下的数据库、缓存、搜索、消息队列与主机连接，点击卡片直接进入工作区"
              className="mt-1 truncate text-xs text-[var(--text-muted)]"
            >
              集中管理当前环境下的数据库、缓存、搜索、消息队列与主机连接，点击卡片直接进入工作区
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setDbxModalOpen(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] shadow-2xs hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
              导入 DBX
            </button>
            <button
              type="button"
              onClick={() => {
                setJmsModalTab('assets');
                setJmsPasteTargetId(null);
                setJmsModalOpen(true);
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] shadow-2xs hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
              JumpServer
            </button>
            <button
              type="button"
              onClick={() => openNewConnectionModal(null)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_var(--accent-glow)] hover:bg-[var(--accent-hover)] cursor-pointer transition-all"
            >
              <Plus className="h-3.5 w-3.5" />
              新建连接
            </button>
          </div>
        </div>

        {/* Filter bar */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['all', '全部', '全部数据源'],
                ['sql', 'MySQL', 'MySQL'],
                ['redis', 'Redis', 'Redis'],
                ['es', 'ES / OpenSearch', 'Elasticsearch / OpenSearch'],
                ['mq', 'MQ', 'Kafka / RabbitMQ'],
                ['ssh', 'SSH', 'SSH / SFTP'],
              ] as const
            )
              .filter(([k]) => k === 'all' || !hiddenNavSet.has(k))
              .map(([k, label, title]) => {
              const count = typeCounts[k];
              const isSelected = typeFilter === k;
              return (
                <button
                  key={k}
                  type="button"
                  title={title}
                  onClick={() => setTypeFilter(k)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : count === 0
                        ? 'text-[var(--text-muted)] opacity-65 hover:opacity-100 hover:bg-[var(--bg-hover)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono-code text-[10.5px] opacity-80 tabular-nums">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <div className="flex h-[30px] w-60 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 sm:w-64 focus-within:border-[var(--accent)] transition-colors">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索连接、主机或备注..."
                className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
            </div>

            <div className="inline-flex h-[30px] items-center gap-0.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                title="卡片网格视图"
                onClick={() => changeViewMode('grid')}
                className={`flex h-6 w-[26px] items-center justify-center rounded-md transition-colors cursor-pointer ${
                  viewMode === 'grid'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="紧凑列表视图"
                onClick={() => changeViewMode('list')}
                className={`flex h-6 w-[26px] items-center justify-center rounded-md transition-colors cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Connections: Uniform 3-col Bento Grid or Dense List */}
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] p-10 text-center">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              当前环境下还没有匹配的数据源连接
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              点击下方按钮快速新建 MySQL / Redis / ES / SSH 连接，或从 DBX 导入。
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setDbxModalOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                导入 DBX
              </button>
              <button
                type="button"
                onClick={() => openNewConnectionModal(null)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                新建连接
              </button>
            </div>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((c) => {
              const env = envMap.get(c.env_id);
              const tun = c.tunnel_id ? tunnelMap.get(c.tunnel_id) : undefined;
              const badge = testBadges[c.id];
              const ttl = c.config.jumpserver_asset_id
                ? formatTokenTTL(
                    c.config.jumpserver_token_expires_at,
                    c.config.jumpserver_token_reusable,
                    nowMs
                  )
                : null;
              const dotTone = getStatusDotTone(badge, ttl);
              const { iconClass, spotlightVar, Icon } = CONNECTION_TYPE_VISUAL[c.type];
              const endpoint = formatConnectionEndpoint(c);
              const note = getConnectionNote(c);

              return (
                <div
                  key={c.id}
                  onClick={() => handleOpen(c, false)}
                  onContextMenu={(e) => openContextMenu(e, c)}
                  onPointerMove={handleCardPointerMove}
                  style={{ '--spotlight-color': spotlightVar } as React.CSSProperties}
                  title={note ? `备注：${note}` : undefined}
                  className="devdock-spotlight-card group relative flex min-h-[136px] flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]/92 px-4 pt-3.5 pb-3 backdrop-blur-sm hover:border-[var(--accent)]/55 cursor-pointer"
                >
                  <div className="relative z-10">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <div
                          className={`relative flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] ${iconClass}`}
                        >
                          <Icon className="h-[17px] w-[17px]" strokeWidth={1.9} />
                          <span
                            className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-panel)] ${
                              dotTone === 'ok'
                                ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]'
                                : dotTone === 'warn'
                                  ? 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.75)]'
                                  : 'bg-slate-300 dark:bg-slate-600'
                            }`}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div
                            title={c.name}
                            className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]"
                          >
                            {c.name}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            <span className="rounded bg-[var(--bg-shell)]/85 px-1.5 py-px font-mono-code text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                              {c.type}
                            </span>
                            {c.config.read_only && (
                              <span className="rounded bg-[var(--warning-soft)] px-1.5 py-px text-[10px] font-semibold text-[var(--warning)]">
                                只读
                              </span>
                            )}
                            {c.config.jumpserver_asset_id && (
                              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-semibold text-[var(--accent)]">
                                JumpServer
                              </span>
                            )}
                            {env && !activeEnv && (
                              <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: env.color }}
                                />
                                {env.name}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div
                        className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => openCloneConnectionModal(c.id)}
                          title="复制连接"
                          className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--bg-shell)]/70 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openNewConnectionModal(c.id)}
                          title="编辑连接"
                          className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--bg-shell)]/70 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(c)}
                          title="删除连接"
                          className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--bg-shell)]/70 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer transition-colors"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <div
                      title={endpoint}
                      className="mt-3 flex min-w-0 items-center gap-1.5 font-mono-code text-[11.5px] text-[var(--text-secondary)]"
                    >
                      <Server className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      <span className="min-w-0 flex-1 truncate">{endpoint}</span>
                    </div>
                  </div>

                  <div className="relative z-10 mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/75 pt-2.5">
                    <div className="flex min-w-0 items-center">
                      {renderStatusPill(c, badge, ttl, tun)}
                    </div>
                    {renderCardActions(c, true)}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
            {filtered.map((c) => {
              const env = envMap.get(c.env_id);
              const tun = c.tunnel_id ? tunnelMap.get(c.tunnel_id) : undefined;
              const badge = testBadges[c.id];
              const ttl = c.config.jumpserver_asset_id
                ? formatTokenTTL(
                    c.config.jumpserver_token_expires_at,
                    c.config.jumpserver_token_reusable,
                    nowMs
                  )
                : null;
              const dotTone = getStatusDotTone(badge, ttl);
              const { iconClass, Icon } = CONNECTION_TYPE_VISUAL[c.type];
              const endpoint = formatConnectionEndpoint(c);
              const note = getConnectionNote(c);

              return (
                <div
                  key={c.id}
                  onClick={() => handleOpen(c, false)}
                  onContextMenu={(e) => openContextMenu(e, c)}
                  className="group flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--bg-hover)]/50 transition-colors cursor-pointer sm:flex-nowrap"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div
                      className={`relative flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] ${iconClass}`}
                    >
                      <Icon className="h-[17px] w-[17px]" strokeWidth={1.9} />
                      <span
                        className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-panel)] ${
                          dotTone === 'ok'
                            ? 'bg-emerald-500'
                            : dotTone === 'warn'
                              ? 'bg-red-500'
                              : 'bg-slate-300 dark:bg-slate-600'
                        }`}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span
                          title={c.name}
                          className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]"
                        >
                          {c.name}
                        </span>
                        <span className="shrink-0 rounded bg-[var(--bg-shell)]/85 px-1.5 py-px font-mono-code text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                          {c.type}
                        </span>
                        {c.config.read_only && (
                          <span className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-px text-[10px] font-semibold text-[var(--warning)]">
                            只读
                          </span>
                        )}
                        {c.config.jumpserver_asset_id && (
                          <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-semibold text-[var(--accent)]">
                            JumpServer
                          </span>
                        )}
                        {env && !activeEnv && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] px-1.5 py-px text-[10.5px] text-[var(--text-secondary)]">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: env.color }}
                            />
                            {env.name}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 min-w-0 text-xs text-[var(--text-muted)]">
                        <span
                          title={endpoint}
                          className="max-w-[300px] truncate font-mono-code text-[11.5px] text-[var(--text-secondary)]"
                        >
                          {endpoint}
                        </span>
                        {note && (
                          <span
                            title={note}
                            className="hidden md:inline min-w-0 flex-1 truncate text-[11.5px] text-[var(--text-muted)]"
                          >
                            · {note}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div
                    className="flex shrink-0 items-center gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="hidden sm:flex items-center">
                      {(badge || (c.config.jumpserver_asset_id && ttl) || tun) &&
                        renderStatusPill(c, badge, ttl, tun)}
                    </div>
                    {renderCardActions(c, false)}
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => openCloneConnectionModal(c.id)}
                        title="复制连接（克隆）"
                        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] opacity-60 group-hover:opacity-100 hover:bg-[var(--bg-shell)] hover:text-[var(--text-primary)] cursor-pointer transition-all"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openNewConnectionModal(c.id)}
                        title="编辑连接"
                        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] opacity-60 group-hover:opacity-100 hover:bg-[var(--bg-shell)] hover:text-[var(--text-primary)] cursor-pointer transition-all"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(c)}
                        title="删除连接"
                        className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] opacity-60 group-hover:opacity-100 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer transition-all"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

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
              handleOpen(ctxMenu.conn, false);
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
              handleTest(target);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Activity className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>测速连接</span>
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          {ctxMenu.conn.config.jumpserver_asset_id && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.conn;
                setCtxMenu(null);
                void handleRefreshJumpServer(target);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>刷新 JumpServer 令牌</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.conn;
              setCtxMenu(null);
              setJmsPasteTargetId(target.id);
              setJmsModalTab('paste');
              setJmsModalOpen(true);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <ClipboardPaste className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>粘贴更新凭证</span>
          </button>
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
              handleDelete(target);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除连接</span>
          </button>
        </div>
      )}

      <JumpServerModal
        open={jmsModalOpen}
        initialTab={jmsModalTab}
        targetConnectionId={jmsPasteTargetId}
        environments={environments}
        connections={connections}
        activeEnvId={activeEnv?.id || environments[0]?.id || ''}
        onClose={() => setJmsModalOpen(false)}
        onDone={onRefresh}
      />

      <DBXImportModal
        open={dbxModalOpen}
        environments={environments}
        activeEnvId={activeEnv?.id || environments[0]?.id || ''}
        onClose={() => setDbxModalOpen(false)}
        onDone={onRefresh}
      />
    </div>
  );
};
