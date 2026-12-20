import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Columns2,
  Copy,
  Database,
  Pencil,
  Plus,
  Search,
  SearchCode,
  Shield,
  Terminal,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react';
import type { Connection, Environment, SSHTunnel } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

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
  const [typeFilter, setTypeFilter] = useState<'all' | 'sql' | 'redis' | 'es' | 'ssh'>('all');
  const [scopeAllEnvs, setScopeAllEnvs] = useState(false);
  const [query, setQuery] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testBadges, setTestBadges] = useState<Record<string, { ok: boolean; label: string }>>({});
  const [ctxMenu, setCtxMenu] = useState<{ conn: Connection; x: number; y: number } | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);

  const {
    openTab,
    openNewConnectionModal,
    openCloneConnectionModal,
    pushToast,
    sendToDevTool,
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
      if (!scopeAllEnvs && activeEnv && c.env_id !== activeEnv.id) return false;
      if (typeFilter === 'sql' && c.type !== 'mysql') return false;
      if (typeFilter === 'redis' && c.type !== 'redis') return false;
      if (typeFilter === 'es' && c.type !== 'es') return false;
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
  }, [connections, scopeAllEnvs, activeEnv, typeFilter, query]);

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
    if (c.type === 'ssh') {
      openTab({ id: `ssh-${c.id}`, title: c.name, kind: 'ssh', connectionId: c.id }, split);
      return;
    }
    openTab({ id: 'tab-roadmap', title: '扩展模块路线', kind: 'roadmap' }, split);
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
        setTestBadges((prev) => ({ ...prev, [c.id]: { ok: false, label: res.message || '连接失败' } }));
        pushToast({ kind: 'error', title: `连接失败：${c.name}`, detail: res.message });
      }
    } catch (e) {
      pushToast({ kind: 'error', title: '测速异常', detail: (e as Error).message });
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

  return (
    <div className="flex h-full flex-col overflow-auto bg-[var(--bg-canvas)] p-6">
      <div className="mx-auto w-full max-w-5xl space-y-5">
        {/* Header bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              统一连接中心
            </h1>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              按环境集中管理 MySQL、Redis、Elasticsearch/OpenSearch 与跳板机隧道，点击即可打开工作区。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openTab({ id: 'tab-tunnels', title: '跳板机与钥匙串', kind: 'tunnels' })}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Shield className="h-3.5 w-3.5" />
              跳板机 ({tunnels.length})
            </button>
            <button
              type="button"
              onClick={() => openNewConnectionModal(null)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新建连接
            </button>
          </div>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex items-center gap-1.5">
            {(
              [
                ['all', '全部数据源'],
                ['sql', 'MySQL'],
                ['redis', 'Redis'],
                ['es', 'ES / OpenSearch'],
                ['ssh', 'SSH / SFTP'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTypeFilter(k)}
                className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors ${
                  typeFilter === k
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {label}
              </button>
            ))}

            <label className="ml-2 flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={scopeAllEnvs}
                onChange={(e) => setScopeAllEnvs(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              显示全部环境
            </label>
          </div>

          <div className="flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 h-7 w-60 focus-within:border-[var(--accent)]">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索连接名或主机..."
              className="w-full bg-transparent text-xs outline-none"
            />
          </div>
        </div>

        {/* Connection list table-style rows (dense, scannable, non-generic) */}
        {filtered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] p-10 text-center">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              当前环境下还没有数据源连接
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              点击右上角「新建连接」添加 MySQL / Redis，或勾选「显示全部环境」查看其他环境的连接。
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => openNewConnectionModal(null)}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                新建连接
              </button>
              <button
                type="button"
                onClick={() => setScopeAllEnvs(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 text-xs"
              >
                查看全部环境连接
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] divide-y divide-[var(--border-subtle)]">
            {filtered.map((c) => {
              const env = envMap.get(c.env_id);
              const tun = c.tunnel_id ? tunnelMap.get(c.tunnel_id) : undefined;
              const badge = testBadges[c.id];
              const isRedis = c.type === 'redis';
              const isES = c.type === 'es';
              const isSSH = c.type === 'ssh';
              const defaultPort = isRedis ? 6379 : isES ? 9200 : isSSH ? 22 : 3306;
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
                  className="group flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--bg-hover)]/65 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${
                        isRedis
                          ? 'border-[var(--danger)]/25 bg-[var(--danger-soft)] text-[var(--danger)]'
                          : isES
                            ? 'border-[var(--warning)]/25 bg-[var(--warning-soft)] text-[var(--warning)]'
                            : isSSH
                              ? 'border-[var(--success)]/25 bg-[var(--success-soft)] text-[var(--success)]'
                              : 'border-[var(--accent)]/25 bg-[var(--accent-soft)] text-[var(--accent)]'
                      }`}
                    >
                      {isRedis ? (
                        <Zap className="h-4 w-4" />
                      ) : isES ? (
                        <SearchCode className="h-4 w-4" />
                      ) : isSSH ? (
                        <Terminal className="h-4 w-4" />
                      ) : (
                        <Database className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {c.name}
                        </span>
                        <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] uppercase text-[var(--text-muted)]">
                          {c.type}
                        </span>
                        {env && (
                          <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: env.color }}
                            />
                            {env.name}
                          </span>
                        )}
                        {tun && (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--success)]">
                            <Shield className="h-2.5 w-2.5" />
                            隧道: {tun.name}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                        <span className="font-mono-code truncate max-w-md">{endpoint}</span>
                        {c.config.notes && (
                          <span className="hidden md:inline truncate max-w-xs">· {c.config.notes}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div
                    className="flex items-center gap-1.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {badge && (
                      <span
                        className={`max-w-44 truncate rounded px-2 py-0.5 font-mono-code text-[10px] ${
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
                      onClick={() => handleTest(c)}
                      title="测试连接与延迟"
                      className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Activity className="h-3.5 w-3.5" />
                      {testingId === c.id ? '测试中...' : '测速'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openCloneConnectionModal(c.id)}
                      title="复制连接（克隆）"
                      className="flex h-7 w-7 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openNewConnectionModal(c.id)}
                      title="编辑连接"
                      className="flex h-7 w-7 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(c)}
                      title="删除连接"
                      className="flex h-7 w-7 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--danger)]/40 hover:text-[var(--danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Quick DevTools strip at bottom */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-3">
          <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <Wrench className="h-4 w-4 text-[var(--accent)]" />
            <span className="font-medium text-[var(--text-primary)]">离线高频小工具</span>
            <span className="text-[var(--text-muted)]">免开网页、零延迟本地运行</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              ['json', 'JSON / 转类型'],
              ['jwt', 'JWT 解码'],
              ['timestamp', '时间戳'],
              ['diff', 'Diff 对比'],
              ['base64', 'Base64 / URL'],
              ['cron', 'Cron 解析'],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => sendToDevTool(id, '', false)}
                className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] transition-colors"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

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
              handleOpen(ctxMenu.conn, true);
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
              handleTest(target);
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
              handleDelete(target);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除连接</span>
          </button>
        </div>
      )}
    </div>
  );
};
