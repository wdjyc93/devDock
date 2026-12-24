import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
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
  Shield,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { Connection, Environment, SSHTunnel } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';
import { JumpServerModal } from './JumpServerModal';
import { DBXImportModal } from './DBXImportModal';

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
    return { label: `${reusable ? '可复用 · ' : ''}剩 ${hours}h${mins}m`, tone: 'ok' };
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
  const [typeFilter, setTypeFilter] = useState<'all' | 'sql' | 'redis' | 'es' | 'mq' | 'ssh'>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try {
      const saved = localStorage.getItem('devdock.hub.viewMode');
      if (saved === 'grid' || saved === 'list') return saved;
      return 'list';
    } catch {
      return 'list';
    }
  });
  const [query, setQuery] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [refreshingJmsId, setRefreshingJmsId] = useState<string | null>(null);
  const [testBadges, setTestBadges] = useState<Record<string, { ok: boolean; label: string }>>({});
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
    openTab,
    openNewConnectionModal,
    openCloneConnectionModal,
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

  const filtered = useMemo(() => {
    return connections.filter((c) => {
      if (activeEnv && c.env_id !== activeEnv.id) return false;
      if (typeFilter === 'sql' && c.type !== 'mysql') return false;
      if (typeFilter === 'redis' && c.type !== 'redis') return false;
      if (typeFilter === 'es' && c.type !== 'es') return false;
      if (typeFilter === 'mq' && c.type !== 'kafka' && c.type !== 'rabbitmq') return false;
      if (typeFilter === 'ssh' && c.type !== 'ssh') return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.type.toLowerCase().includes(q) ||
          (c.config.host || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [connections, activeEnv, typeFilter, query]);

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
          [c.id]: { ok: true, label: `${res.latency_ms}ms · ${res.version || 'OK'}` },
        }));
        pushToast({ kind: 'success', title: `连接成功：${c.name}`, detail: res.version });
      } else {
        const errMsg = res.message || '连接失败';
        setTestBadges((prev) => ({ ...prev, [c.id]: { ok: false, label: errMsg } }));
        pushToast({ kind: 'error', title: `连接失败：${c.name}`, detail: errMsg });
      }
    } catch (e) {
      const errMsg = (e as Error).message || '测速请求异常';
      setTestBadges((prev) => ({ ...prev, [c.id]: { ok: false, label: errMsg } }));
      pushToast({ kind: 'error', title: '测速异常', detail: errMsg });
    } finally {
      setTestingId(null);
    }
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

  return (
    <div className="flex h-full flex-col overflow-auto bg-[var(--bg-canvas)] p-6">
      <div className="mx-auto w-full max-w-5xl space-y-5">
        {/* Header bar (deduplicated: active environment is shown in top bar) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              连接中心
            </h1>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              按环境管理 MySQL、Redis、Elasticsearch/OpenSearch 与 SSH/SFTP 连接，点击即可进入工作区。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDbxModalOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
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
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
              JumpServer 接入
            </button>
            <button
              type="button"
              onClick={() => openNewConnectionModal(null)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              新建连接
            </button>
          </div>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['all', '全部数据源'],
                ['sql', 'MySQL'],
                ['redis', 'Redis'],
                ['es', 'ES / OpenSearch'],
                ['mq', 'Kafka / RabbitMQ'],
                ['ssh', 'SSH / SFTP'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTypeFilter(k)}
                className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                  typeFilter === k
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 h-7 w-56 focus-within:border-[var(--accent)] transition-colors">
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索连接名或主机..."
                className="w-full bg-transparent text-xs outline-none"
              />
            </div>

            <div className="inline-flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                title="卡片网格视图"
                onClick={() => {
                  setViewMode('grid');
                  try {
                    localStorage.setItem('devdock.hub.viewMode', 'grid');
                  } catch {
                    // ignore
                  }
                }}
                className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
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
                onClick={() => {
                  setViewMode('list');
                  try {
                    localStorage.setItem('devdock.hub.viewMode', 'list');
                  } catch {
                    // ignore
                  }
                }}
                className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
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

        {/* Connections: Bento Grid or Dense List */}
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] p-10 text-center">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              当前环境下还没有匹配的数据源连接
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              点击下方按钮快速新建 MySQL / Redis / ES / SSH 连接。
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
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
              const isRedis = c.type === 'redis';
              const isES = c.type === 'es';
              const isKafka = c.type === 'kafka';
              const isRabbitMQ = c.type === 'rabbitmq';
              const isSSH = c.type === 'ssh';
              const defaultPort = isRedis
                ? 6379
                : isES
                  ? 9200
                  : isKafka
                    ? 9092
                    : isRabbitMQ
                      ? 5672
                      : isSSH
                        ? 22
                        : 3306;
              const endpoint = isSSH
                ? `${c.config.username || 'root'}@${c.config.host || '127.0.0.1'}:${c.config.port || defaultPort}`
                : `${c.config.host || '127.0.0.1'}:${c.config.port || defaultPort}`;

              return (
                <div
                  key={c.id}
                  onClick={() => handleOpen(c, false)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
                    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 210));
                    setCtxMenu({ conn: c, x, y });
                  }}
                  className="group relative flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/40 transition-colors cursor-pointer"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                            isRedis
                              ? 'bg-[var(--ds-redis-soft)] text-[var(--ds-redis)]'
                              : isES
                                ? 'bg-[var(--ds-es-soft)] text-[var(--ds-es)]'
                                : isKafka
                                  ? 'bg-[var(--ds-kafka-soft)] text-[var(--ds-kafka)]'
                                  : isRabbitMQ
                                    ? 'bg-[var(--ds-rabbitmq-soft)] text-[var(--ds-rabbitmq)]'
                                    : isSSH
                                      ? 'bg-[var(--ds-ssh-soft)] text-[var(--ds-ssh)]'
                                      : 'bg-[var(--ds-mysql-soft)] text-[var(--ds-mysql)]'
                          }`}
                        >
                          {isRedis ? (
                            <Zap className="h-4 w-4" strokeWidth={1.85} />
                          ) : isES ? (
                            <SearchCode className="h-4 w-4" strokeWidth={1.85} />
                          ) : isKafka ? (
                            <MessageSquare className="h-4 w-4" strokeWidth={1.85} />
                          ) : isRabbitMQ ? (
                            <Inbox className="h-4 w-4" strokeWidth={1.85} />
                          ) : isSSH ? (
                            <Terminal className="h-4 w-4" strokeWidth={1.85} />
                          ) : (
                            <Database className="h-4 w-4" strokeWidth={1.85} />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              title={c.name}
                              className="text-[13px] font-semibold text-[var(--text-primary)] truncate"
                            >
                              {c.name}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-[var(--bg-shell)] px-1.5 py-px font-mono-code text-[10.5px] font-medium uppercase text-[var(--text-muted)]">
                              {c.type}
                            </span>
                            {env && !activeEnv && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: env.color }}
                                />
                                {env.name}
                              </span>
                            )}
                            {tun && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-[var(--success-soft)] px-1.5 py-px text-[10.5px] text-[var(--success)]">
                                <Shield className="h-2.5 w-2.5" />
                                {tun.name}
                              </span>
                            )}
                            {c.config.jumpserver_asset_id && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 py-px text-[10.5px] font-medium text-[var(--accent)]">
                                <KeyRound className="h-2.5 w-2.5" />
                                JMS
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div
                        className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => openCloneConnectionModal(c.id)}
                          title="复制连接"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openNewConnectionModal(c.id)}
                          title="编辑连接"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(c)}
                          title="删除连接"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-2.5 space-y-1.5">
                      <div
                        title={endpoint}
                        className="truncate rounded-md bg-[var(--bg-shell)] px-2 py-1 font-mono-code text-[11px] text-[var(--text-secondary)]"
                      >
                        {endpoint}
                      </div>

                      <div className="flex h-5 items-center gap-1.5 min-w-0">
                        {c.config.jumpserver_asset_id &&
                          (() => {
                            const ttl = formatTokenTTL(
                              c.config.jumpserver_token_expires_at,
                              c.config.jumpserver_token_reusable,
                              nowMs
                            );
                            if (!ttl) return null;
                            return (
                              <span
                                title={
                                  c.config.jumpserver_token_expires_at
                                    ? `过期时间：${new Date(c.config.jumpserver_token_expires_at).toLocaleString()}`
                                    : undefined
                                }
                                className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono-code text-[10.5px] tabular-nums ${
                                  ttl.tone === 'expired'
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : ttl.tone === 'warn'
                                      ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                                      : 'bg-[var(--success-soft)] text-[var(--success)]'
                                }`}
                              >
                                <Clock className="h-2.5 w-2.5" />
                                {ttl.label}
                              </span>
                            );
                          })()}
                        {badge && (
                          <span
                            className={`max-w-36 shrink-0 truncate rounded px-1.5 py-0.5 font-mono-code text-[10.5px] tabular-nums ${
                              badge.ok
                                ? 'bg-[var(--success-soft)] text-[var(--success)]'
                                : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                            }`}
                            title={badge.label}
                          >
                            {badge.label}
                          </span>
                        )}
                        {(() => {
                          const rawNotes = (c.config.notes || '').trim();
                          const isRedundantJmsNote =
                            Boolean(c.config.jumpserver_asset_id) &&
                            rawNotes.startsWith('JumpServer:');
                          if (!rawNotes || isRedundantJmsNote) return null;
                          return (
                            <span
                              title={rawNotes}
                              className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-muted)]"
                            >
                              {rawNotes}
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                  </div>

                  <div
                    className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/75 pt-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => handleOpen(c, false)}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <span>进入工作区</span>
                      <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
                    </button>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {c.config.jumpserver_asset_id && (
                        <button
                          type="button"
                          disabled={refreshingJmsId === c.id}
                          onClick={() => void handleRefreshJumpServer(c)}
                          title="通过 JumpServer API 一键签发新连接令牌（支持 MFA）"
                          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer transition-colors"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${refreshingJmsId === c.id ? 'animate-spin' : ''}`}
                          />
                          {refreshingJmsId === c.id ? '续期中' : '刷新令牌'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={testingId === c.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleTest(c);
                        }}
                        title="测试连接与延迟"
                        className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-60 cursor-pointer transition-colors"
                      >
                        {testingId === c.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Activity className="h-3 w-3" />
                        )}
                        {testingId === c.id ? '测速中' : '测速'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] divide-y divide-[var(--border-subtle)]">
            {filtered.map((c) => {
              const env = envMap.get(c.env_id);
              const tun = c.tunnel_id ? tunnelMap.get(c.tunnel_id) : undefined;
              const badge = testBadges[c.id];
              const isRedis = c.type === 'redis';
              const isES = c.type === 'es';
              const isKafka = c.type === 'kafka';
              const isRabbitMQ = c.type === 'rabbitmq';
              const isSSH = c.type === 'ssh';
              const defaultPort = isRedis
                ? 6379
                : isES
                  ? 9200
                  : isKafka
                    ? 9092
                    : isRabbitMQ
                      ? 5672
                      : isSSH
                        ? 22
                        : 3306;
              const endpoint = isSSH
                ? `${c.config.username || 'root'}@${c.config.host || '127.0.0.1'}:${c.config.port || defaultPort}`
                : `${c.config.host || '127.0.0.1'}:${c.config.port || defaultPort}`;

              return (
                <div
                  key={c.id}
                  onClick={() => handleOpen(c, false)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
                    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 210));
                    setCtxMenu({ conn: c, x, y });
                  }}
                  className="group flex items-center justify-between gap-4 px-4 py-2.5 hover:bg-[var(--bg-hover)]/55 transition-colors cursor-pointer"
                >
                  <div className="flex flex-1 items-center gap-3 min-w-0">
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                        isRedis
                          ? 'bg-[var(--ds-redis-soft)] text-[var(--ds-redis)]'
                          : isES
                            ? 'bg-[var(--ds-es-soft)] text-[var(--ds-es)]'
                            : isKafka
                              ? 'bg-[var(--ds-kafka-soft)] text-[var(--ds-kafka)]'
                              : isRabbitMQ
                                ? 'bg-[var(--ds-rabbitmq-soft)] text-[var(--ds-rabbitmq)]'
                                : isSSH
                                  ? 'bg-[var(--ds-ssh-soft)] text-[var(--ds-ssh)]'
                                  : 'bg-[var(--ds-mysql-soft)] text-[var(--ds-mysql)]'
                      }`}
                    >
                      {isRedis ? (
                        <Zap className="h-4 w-4" strokeWidth={1.85} />
                      ) : isES ? (
                        <SearchCode className="h-4 w-4" strokeWidth={1.85} />
                      ) : isKafka ? (
                        <MessageSquare className="h-4 w-4" strokeWidth={1.85} />
                      ) : isRabbitMQ ? (
                        <Inbox className="h-4 w-4" strokeWidth={1.85} />
                      ) : isSSH ? (
                        <Terminal className="h-4 w-4" strokeWidth={1.85} />
                      ) : (
                        <Database className="h-4 w-4" strokeWidth={1.85} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                          {c.name}
                        </span>
                        <span className="shrink-0 rounded bg-[var(--bg-shell)] px-1.5 py-px font-mono-code text-[10.5px] font-medium uppercase text-[var(--text-muted)]">
                          {c.type}
                        </span>
                        {env && !activeEnv && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] px-1.5 py-px text-[11px] text-[var(--text-secondary)]">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: env.color }}
                            />
                            {env.name}
                          </span>
                        )}
                        {tun && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-[var(--success-soft)] px-1.5 py-px text-[11px] text-[var(--success)]">
                            <Shield className="h-3 w-3" />
                            {tun.name}
                          </span>
                        )}
                        {c.config.jumpserver_asset_id && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 py-px text-[10.5px] font-medium text-[var(--accent)]">
                            <KeyRound className="h-2.5 w-2.5" />
                            JumpServer
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 min-w-0 text-xs text-[var(--text-muted)]">
                        <span
                          title={endpoint}
                          className="shrink-0 max-w-[280px] font-mono-code text-[11.5px] text-[var(--text-secondary)] truncate"
                        >
                          {endpoint}
                        </span>
                        {c.config.notes && (
                          <span
                            title={c.config.notes}
                            className="hidden sm:inline min-w-0 flex-1 truncate text-[11.5px] text-[var(--text-muted)]"
                          >
                            · {c.config.notes}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {badge && (
                      <span
                        className={`mr-1 max-w-44 truncate rounded-md px-2 py-0.5 font-mono-code text-[11px] ${
                          badge.ok
                            ? 'bg-[var(--success-soft)] text-[var(--success)]'
                            : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                        }`}
                        title={badge.label}
                      >
                        {badge.label}
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={testingId === c.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleTest(c);
                      }}
                      title="测试连接与延迟"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-60 cursor-pointer transition-colors"
                    >
                      {testingId === c.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                      ) : (
                        <Activity className="h-3.5 w-3.5" />
                      )}
                      <span>{testingId === c.id ? '测速中' : '测速'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openCloneConnectionModal(c.id)}
                      title="复制连接（克隆）"
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] opacity-65 group-hover:opacity-100 hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)] cursor-pointer transition-all"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openNewConnectionModal(c.id)}
                      title="编辑连接"
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] opacity-65 group-hover:opacity-100 hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)] cursor-pointer transition-all"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(c)}
                      title="删除连接"
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] opacity-65 group-hover:opacity-100 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer transition-all"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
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
