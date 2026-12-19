import React, { useMemo, useState } from 'react';
import {
  Braces,
  Clock,
  Database,
  FileDiff,
  KeyRound,
  Pencil,
  Plus,
  Search,
  Shield,
  Zap,
} from 'lucide-react';
import type { Connection, SSHTunnel } from '@/types';
import { useWorkspaceStore } from '@/stores/workspace';

interface ResourceSidebarProps {
  connections: Connection[];
  tunnels: SSHTunnel[];
  activeEnvName: string;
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
}) => {
  const [filter, setFilter] = useState('');
  const { activeSection, activeTabId, openTab, openNewConnectionModal, sendToDevTool } =
    useWorkspaceStore();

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
  const otherConns = filtered.filter(
    (c) => !['mysql', 'redis'].includes(c.type)
  );
  const showSQL = activeSection !== 'redis';
  const showRedis = activeSection !== 'sql';
  const showOther = activeSection !== 'sql' && activeSection !== 'redis';
  const visibleCount =
    (showSQL ? sqlConns.length : 0) +
    (showRedis ? redisConns.length : 0) +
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
    openTab({ id: 'tab-roadmap', title: '扩展模块路线', kind: 'roadmap' }, split);
  };

  const renderGroup = (
    title: string,
    items: Connection[],
    iconType: 'sql' | 'redis' | 'other'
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
            const tabId = iconType === 'redis' ? `redis-${conn.id}` : `sql-${conn.id}`;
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
              >
                <div className="flex items-center gap-2 min-w-0">
                  {iconType === 'redis' ? (
                    <Zap className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" strokeWidth={1.9} />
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
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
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
                  : '数据库或 Redis'}
            </button>
          </div>
        ) : (
          <>
            {showSQL && renderGroup('MySQL 数据库', sqlConns, 'sql')}
            {showRedis && renderGroup('Redis 缓存', redisConns, 'redis')}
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
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Icon className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.75} />
                <span className="truncate">{tool.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
};
