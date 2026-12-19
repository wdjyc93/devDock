import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Columns2,
  Database,
  History,
  LayoutGrid,
  Shield,
  Terminal,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { api } from '@/lib/api';
import type { Environment, WorkspaceTab } from '@/types';
import { useWorkspaceStore } from '@/stores/workspace';
import { EnvTopBar } from '@/shell/EnvTopBar';
import { EnvManagerModal } from '@/shell/EnvManagerModal';
import { ActivityBar } from '@/shell/ActivityBar';
import { ResourceSidebar } from '@/shell/ResourceSidebar';
import { CommandPalette } from '@/shell/CommandPalette';
import { StatusBar } from '@/shell/StatusBar';
import { ToastHost } from '@/shell/ToastHost';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { SettingsModal } from '@/components/SettingsModal';
import { ConnectionHub } from '@/modules/connections/ConnectionHub';
import { ConnectionModal } from '@/modules/connections/ConnectionModal';
import { SQLWorkspace } from '@/modules/sql/SQLWorkspace';
import { RedisWorkspace } from '@/modules/redis/RedisWorkspace';
import { DevToolsWorkspace } from '@/modules/devtools/DevToolsWorkspace';
import { TunnelsWorkspace } from '@/modules/tunnels/TunnelsWorkspace';
import { AuditWorkspace } from '@/modules/audit/AuditWorkspace';
import { RoadmapWorkspace } from '@/modules/roadmap/RoadmapWorkspace';

export const App: React.FC = () => {
  const queryClient = useQueryClient();
  const [togglingRO, setTogglingRO] = useState(false);
  const [envManagerOpen, setEnvManagerOpen] = useState(false);

  const {
    activeProjectId,
    activeEnvId,
    sidebarOpen,
    tabs,
    activeTabId,
    splitTabId,
    setActiveProject,
    setActiveEnv,
    setActiveTab,
    closeTab,
    setSplitTab,
    pushToast,
  } = useWorkspaceStore();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['bootstrap'],
    queryFn: api.bootstrap,
  });

  // Initialize default project & environment once bootstrap arrives.
  useEffect(() => {
    if (!data) return;
    if (!activeProjectId && data.projects.length > 0) {
      setActiveProject(data.projects[0].id);
    }
    if (!activeEnvId && data.environments.length > 0) {
      const localEnv =
        data.environments.find((e) => e.level === 'local') || data.environments[0];
      setActiveEnv(localEnv.id);
    }
  }, [data, activeProjectId, activeEnvId, setActiveProject, setActiveEnv]);

  const activeEnv = useMemo(
    () => data?.environments.find((e) => e.id === activeEnvId),
    [data?.environments, activeEnvId]
  );

  const envConnections = useMemo(
    () => (data?.connections || []).filter((c) => !activeEnvId || c.env_id === activeEnvId),
    [data?.connections, activeEnvId]
  );

  const handleToggleReadOnly = async (env: Environment) => {
    setTogglingRO(true);
    try {
      const next = !env.read_only_default;
      await api.toggleEnvReadOnly(env.id, next);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      pushToast({
        kind: next ? 'info' : 'warning',
        title: next ? `已锁定「${env.name}」为只读保护` : `已解除「${env.name}」只读锁`,
        detail: next ? '写操作与高危语句将被自动拦截' : '生产环境变更仍会触发二次确认',
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '切换失败', detail: (e as Error).message });
    } finally {
      setTogglingRO(false);
    }
  };

  const renderTabIcon = (kind: WorkspaceTab['kind']) => {
    switch (kind) {
      case 'sql':
        return <Database className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />;
      case 'redis':
        return <Zap className="h-3.5 w-3.5 text-[var(--danger)] shrink-0" />;
      case 'devtools':
        return <Wrench className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />;
      case 'tunnels':
        return <Shield className="h-3.5 w-3.5 text-[var(--success)] shrink-0" />;
      case 'audit':
        return <History className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />;
      case 'roadmap':
        return <Terminal className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />;
      default:
        return <LayoutGrid className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />;
    }
  };

  const renderTabContent = (tab: WorkspaceTab, isSplitPane = false) => {
    if (!data) return null;
    if (tab.kind === 'hub') {
      return (
        <ConnectionHub
          connections={data.connections}
          environments={data.environments}
          tunnels={data.tunnels}
          activeEnv={activeEnv}
          onRefresh={() => refetch()}
        />
      );
    }
    if (tab.kind === 'sql') {
      const conn = data.connections.find((c) => c.id === tab.connectionId);
      if (!conn) {
        return <div className="p-6 text-xs text-[var(--text-muted)]">该数据库连接已不存在</div>;
      }
      const connEnv = data.environments.find((e) => e.id === conn.env_id);
      return <SQLWorkspace key={conn.id} connection={conn} env={connEnv} />;
    }
    if (tab.kind === 'redis') {
      const conn = data.connections.find((c) => c.id === tab.connectionId);
      if (!conn) {
        return <div className="p-6 text-xs text-[var(--text-muted)]">该 Redis 连接已不存在</div>;
      }
      const connEnv = data.environments.find((e) => e.id === conn.env_id);
      return <RedisWorkspace key={conn.id} connection={conn} env={connEnv} />;
    }
    if (tab.kind === 'devtools') {
      return (
        <DevToolsWorkspace
          initialToolId={tab.toolId}
          initialPayload={tab.initialPayload}
          compact={isSplitPane}
        />
      );
    }
    if (tab.kind === 'tunnels') {
      return (
        <TunnelsWorkspace
          tunnels={data.tunnels}
          activeTunnels={data.active_tunnels}
          onRefresh={() => refetch()}
        />
      );
    }
    if (tab.kind === 'audit') {
      return <AuditWorkspace />;
    }
    return <RoadmapWorkspace />;
  };

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
        正在初始化 DevDock 工作台...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] p-6 text-center">
        <div className="text-sm font-semibold text-[var(--danger)]">无法连接到 DevDock 本地后端</div>
        <div className="font-mono-code text-xs text-[var(--text-muted)]">
          {(error as Error)?.message || '请确认 Go 后端服务已启动'}
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="h-8 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white"
        >
          重试连接
        </button>
      </div>
    );
  }

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const splitTab = splitTabId ? tabs.find((t) => t.id === splitTabId) : null;
  const showResourceSidebar =
    sidebarOpen &&
    (activeTab.kind === 'hub' || activeTab.kind === 'sql' || activeTab.kind === 'redis');

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <EnvTopBar
        projects={data.projects}
        environments={data.environments}
        activeEnv={activeEnv}
        onToggleReadOnly={handleToggleReadOnly}
        onOpenEnvManager={() => setEnvManagerOpen(true)}
        togglingReadOnly={togglingRO}
      />

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <ActivityBar connections={envConnections} />

        {showResourceSidebar && (
          <ResourceSidebar
            connections={envConnections}
            tunnels={data.tunnels}
            activeEnvName={activeEnv?.name || '全部'}
          />
        )}

        {/* Main multi-tab + split-pane workspace */}
        <main className="flex flex-1 min-w-0 flex-col overflow-hidden">
          {/* Tab strip */}
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-1 select-none">
            <div className="flex flex-1 items-center gap-0.5 overflow-x-auto no-scrollbar">
              {tabs.map((tab) => {
                const isMain = tab.id === activeTab.id;
                const isSplit = tab.id === splitTab?.id;
                return (
                  <div
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`group flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs cursor-pointer transition-colors ${
                      isMain
                        ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] font-medium shadow-xs'
                        : isSplit
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {renderTabIcon(tab.kind)}
                    <span className="truncate">{tab.title}</span>
                    {isSplit && (
                      <span className="rounded bg-[var(--accent)]/20 px-1 text-[9px]">右屏</span>
                    )}
                    {tabs.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(tab.id);
                        }}
                        className="ml-0.5 rounded p-0.5 opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {splitTab && (
              <div className="flex items-center gap-1 pl-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSplitTab(null)}
                  title="关闭分屏"
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 text-[11px] text-[var(--accent)]"
                >
                  <Columns2 className="h-3 w-3" />
                  退出分屏
                </button>
              </div>
            )}
          </div>

          {/* Pane(s) — keep opened tabs mounted so switching preserves SQL drafts, results, and scroll state */}
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {tabs.map((tab) => {
              const isMain = tab.id === activeTab.id;
              const isSplit = Boolean(splitTab && tab.id === splitTab.id);
              const paneClass = isMain
                ? `order-1 flex-1 min-w-0 h-full overflow-hidden ${splitTab ? 'border-r border-[var(--border-strong)]' : ''}`
                : isSplit
                  ? 'order-2 flex-1 min-w-0 h-full overflow-hidden'
                  : 'hidden';
              return (
                <div key={tab.id} className={paneClass}>
                  {renderTabContent(tab, isSplit)}
                </div>
              );
            })}
          </div>
        </main>
      </div>

      <StatusBar
        activeEnv={activeEnv}
        activeTunnels={data.active_tunnels}
        dataDir={data.data_dir}
        version={data.version}
      />

      <CommandPalette
        connections={data.connections}
        environments={data.environments}
        activeEnv={activeEnv}
        onToggleReadOnly={handleToggleReadOnly}
      />

      <ConnectionModal
        environments={data.environments}
        tunnels={data.tunnels}
        connections={data.connections}
        onSaved={() => refetch()}
      />

      <EnvManagerModal
        open={envManagerOpen}
        onClose={() => setEnvManagerOpen(false)}
        projectId={activeProjectId || data.projects[0]?.id || ''}
        environments={data.environments}
        connections={data.connections}
        activeEnvId={activeEnvId}
        onChanged={async (nextEnvId) => {
          await refetch();
          if (nextEnvId) setActiveEnv(nextEnvId);
        }}
      />

      <ToastHost />
      <ConfirmDialog />
      <SettingsModal dataDir={data.data_dir} version={data.version} />
    </div>
  );
};

export default App;
