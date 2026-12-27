import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Database,
  FileEdit,
  Globe,
  History,
  Inbox,
  LayoutGrid,
  MessageSquare,
  Plus,
  SearchCode,
  Shield,
  Terminal,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { api, registerJumpServerRefreshedListener } from '@/lib/api';
import type { Environment, WorkspaceTab } from '@/types';
import { useWorkspaceStore } from '@/stores/workspace';
import { EnvTopBar } from '@/shell/EnvTopBar';
import { EnvManagerModal } from '@/shell/EnvManagerModal';
import { ActivityBar } from '@/shell/ActivityBar';
import { ResourceSidebar } from '@/shell/ResourceSidebar';
import { AIDrawer } from '@/shell/AIDrawer';
import { CommandPalette } from '@/shell/CommandPalette';
import { StatusBar } from '@/shell/StatusBar';
import { ToastHost } from '@/shell/ToastHost';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { JumpServerMFADialog } from '@/components/JumpServerMFADialog';
import { MonacoContextMenuHost } from '@/components/MonacoContextMenuHost';
import { SettingsModal } from '@/components/SettingsModal';
import { ConnectionHub } from '@/modules/connections/ConnectionHub';
import { ConnectionModal } from '@/modules/connections/ConnectionModal';
import { QuickMomentModal } from '@/modules/diary/QuickMomentModal';

const SQLWorkspace = lazy(() =>
  import('@/modules/sql/SQLWorkspace').then((m) => ({ default: m.SQLWorkspace }))
);
const RedisWorkspace = lazy(() =>
  import('@/modules/redis/RedisWorkspace').then((m) => ({ default: m.RedisWorkspace }))
);
const ESWorkspace = lazy(() =>
  import('@/modules/es/ESWorkspace').then((m) => ({ default: m.ESWorkspace }))
);
const KafkaWorkspace = lazy(() =>
  import('@/modules/mq/KafkaWorkspace').then((m) => ({ default: m.KafkaWorkspace }))
);
const RabbitMQWorkspace = lazy(() =>
  import('@/modules/mq/RabbitMQWorkspace').then((m) => ({ default: m.RabbitMQWorkspace }))
);
const SSHWorkspace = lazy(() =>
  import('@/modules/ssh/SSHWorkspace').then((m) => ({ default: m.SSHWorkspace }))
);
const HTTPWorkspace = lazy(() =>
  import('@/modules/http/HTTPWorkspace').then((m) => ({ default: m.HTTPWorkspace }))
);
const TextEditorWorkspace = lazy(() =>
  import('@/modules/editor/TextEditorWorkspace').then((m) => ({ default: m.TextEditorWorkspace }))
);
const DiaryWorkspace = lazy(() =>
  import('@/modules/diary/DiaryWorkspace').then((m) => ({ default: m.DiaryWorkspace }))
);
const DevToolsWorkspace = lazy(() =>
  import('@/modules/devtools/DevToolsWorkspace').then((m) => ({ default: m.DevToolsWorkspace }))
);
const TunnelsWorkspace = lazy(() =>
  import('@/modules/tunnels/TunnelsWorkspace').then((m) => ({ default: m.TunnelsWorkspace }))
);
const AuditWorkspace = lazy(() =>
  import('@/modules/audit/AuditWorkspace').then((m) => ({ default: m.AuditWorkspace }))
);

interface WorkspaceErrorBoundaryState {
  error: Error | null;
}

class WorkspaceErrorBoundary extends React.Component<
  { tabTitle: string; children: React.ReactNode },
  WorkspaceErrorBoundaryState
> {
  state: WorkspaceErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): WorkspaceErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] p-6 text-center">
          <div className="text-sm font-semibold text-[var(--danger)]">
            工作区「{this.props.tabTitle}」加载异常
          </div>
          <div className="max-w-lg break-all rounded-md border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-2 font-mono-code text-xs text-[var(--danger)]">
            {this.state.error.message}
          </div>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="h-8 rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            重试加载
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const queryClient = useQueryClient();
  const [togglingRO, setTogglingRO] = useState(false);
  const [envManagerOpen, setEnvManagerOpen] = useState(false);
  const [tabContextMenu, setTabContextMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);
  const tabMenuRef = useRef<HTMLDivElement | null>(null);

  const {
    activeProjectId,
    activeEnvId,
    activeSection,
    sidebarOpen,
    tabs,
    activeTabId,
    setActiveProject,
    setActiveEnv,
    setActiveTab,
    closeTab,
    closeOtherTabs,
    closeRightTabs,
    closeAllTabs,
    pushToast,
    openTab,
    openNewConnectionModal,
    enqueueEditorFiles,
    hydrateSettingsFromServer,
  } = useWorkspaceStore();

  useEffect(() => {
    void hydrateSettingsFromServer();
  }, [hydrateSettingsFromServer]);

  useEffect(() => {
    registerJumpServerRefreshedListener(() => {
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    });
    return () => registerJumpServerRefreshedListener(null);
  }, [queryClient]);

  // Receive files opened directly from macOS Finder ("Open With DevDock")
  useEffect(() => {
    const win = window as unknown as {
      __devdockPendingFiles?: Array<{ name: string; content: string; path?: string }>;
    };
    const handleIncoming = (files?: Array<{ name: string; content: string; path?: string }>) => {
      if (!Array.isArray(files) || files.length === 0) return;
      enqueueEditorFiles(files);
      openTab({ id: 'tab-editor', title: '文本编辑器', kind: 'editor' });
    };
    if (Array.isArray(win.__devdockPendingFiles) && win.__devdockPendingFiles.length > 0) {
      const queued = win.__devdockPendingFiles;
      win.__devdockPendingFiles = [];
      handleIncoming(queued);
    }
    const onOpenFiles = (ev: Event) => {
      const ce = ev as CustomEvent<Array<{ name: string; content: string; path?: string }>>;
      win.__devdockPendingFiles = [];
      handleIncoming(ce.detail);
    };
    window.addEventListener('devdock:open-files', onOpenFiles);
    return () => window.removeEventListener('devdock:open-files', onOpenFiles);
  }, [enqueueEditorFiles, openTab]);

  useEffect(() => {
    if (!tabContextMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (tabMenuRef.current && tabMenuRef.current.contains(e.target as Node)) {
        return;
      }
      setTabContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabContextMenu(null);
    };
    const handleDismiss = () => setTabContextMenu(null);

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('blur', handleDismiss);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('blur', handleDismiss);
    };
  }, [tabContextMenu]);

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
        return <Database className="h-3.5 w-3.5 text-[var(--ds-mysql)] shrink-0" strokeWidth={1.85} />;
      case 'redis':
        return <Zap className="h-3.5 w-3.5 text-[var(--ds-redis)] shrink-0" strokeWidth={1.85} />;
      case 'es':
        return <SearchCode className="h-3.5 w-3.5 text-[var(--ds-es)] shrink-0" strokeWidth={1.85} />;
      case 'kafka':
        return <MessageSquare className="h-3.5 w-3.5 text-[var(--ds-kafka)] shrink-0" strokeWidth={1.85} />;
      case 'rabbitmq':
        return <Inbox className="h-3.5 w-3.5 text-[var(--ds-rabbitmq)] shrink-0" strokeWidth={1.85} />;
      case 'ssh':
        return <Terminal className="h-3.5 w-3.5 text-[var(--ds-ssh)] shrink-0" strokeWidth={1.85} />;
      case 'http':
        return <Globe className="h-3.5 w-3.5 text-[var(--ds-http)] shrink-0" strokeWidth={1.85} />;
      case 'editor':
        return <FileEdit className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.85} />;
      case 'diary':
        return <BookOpen className="h-3.5 w-3.5 text-[var(--ds-diary)] shrink-0" strokeWidth={1.85} />;
      case 'devtools':
        return <Wrench className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" strokeWidth={1.85} />;
      case 'tunnels':
        return <Shield className="h-3.5 w-3.5 text-[var(--success)] shrink-0" strokeWidth={1.85} />;
      case 'audit':
        return <History className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" strokeWidth={1.85} />;
      default:
        return <LayoutGrid className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" strokeWidth={1.85} />;
    }
  };

  const getTabBladeColor = (kind: WorkspaceTab['kind'], isProdTab: boolean): string => {
    if (isProdTab) return 'var(--danger)';
    switch (kind) {
      case 'sql':
        return 'var(--ds-mysql)';
      case 'redis':
        return 'var(--ds-redis)';
      case 'es':
        return 'var(--ds-es)';
      case 'kafka':
        return 'var(--ds-kafka)';
      case 'rabbitmq':
        return 'var(--ds-rabbitmq)';
      case 'ssh':
        return 'var(--ds-ssh)';
      case 'http':
        return 'var(--ds-http)';
      case 'diary':
        return 'var(--ds-diary)';
      case 'tunnels':
        return 'var(--success)';
      default:
        return 'var(--accent)';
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
    if (tab.kind === 'es') {
      const conn = data.connections.find((c) => c.id === tab.connectionId);
      if (!conn) {
        return (
          <div className="p-6 text-xs text-[var(--text-muted)]">
            该 Elasticsearch / OpenSearch 连接已不存在
          </div>
        );
      }
      const connEnv = data.environments.find((e) => e.id === conn.env_id);
      return <ESWorkspace key={conn.id} connection={conn} env={connEnv} />;
    }
    if (tab.kind === 'kafka') {
      const conn = data.connections.find((c) => c.id === tab.connectionId);
      if (!conn) {
        return <div className="p-6 text-xs text-[var(--text-muted)]">该 Kafka 连接已不存在</div>;
      }
      return <KafkaWorkspace key={conn.id} connection={conn} />;
    }
    if (tab.kind === 'rabbitmq') {
      const conn = data.connections.find((c) => c.id === tab.connectionId);
      if (!conn) {
        return <div className="p-6 text-xs text-[var(--text-muted)]">该 RabbitMQ 连接已不存在</div>;
      }
      return <RabbitMQWorkspace key={conn.id} connection={conn} />;
    }
    if (tab.kind === 'ssh') {
      if (tab.tunnelId) {
        const tun = data.tunnels.find((t) => t.id === tab.tunnelId);
        if (!tun) {
          return <div className="p-6 text-xs text-[var(--text-muted)]">该跳板机配置已不存在</div>;
        }
        return <SSHWorkspace key={tun.id} targetId={tun.id} title={tab.title} tunnel={tun} />;
      }
      const conn = data.connections.find((c) => c.id === tab.connectionId);
      if (!conn) {
        return <div className="p-6 text-xs text-[var(--text-muted)]">该 SSH 连接已不存在</div>;
      }
      const connEnv = data.environments.find((e) => e.id === conn.env_id);
      return (
        <SSHWorkspace
          key={conn.id}
          targetId={conn.id}
          title={conn.name}
          connection={conn}
          env={connEnv}
        />
      );
    }
    if (tab.kind === 'http') {
      return <HTTPWorkspace env={activeEnv} onRefreshBootstrap={() => refetch()} />;
    }
    if (tab.kind === 'editor') {
      return <TextEditorWorkspace />;
    }
    if (tab.kind === 'diary') {
      return <DiaryWorkspace projects={data.projects} />;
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
    return (
      <ConnectionHub
        connections={data.connections}
        environments={data.environments}
        tunnels={data.tunnels}
        activeEnv={activeEnv}
        onRefresh={() => refetch()}
      />
    );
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
  const isEmptySectionView =
    (activeSection === 'sql' && activeTab.kind !== 'sql') ||
    (activeSection === 'redis' && activeTab.kind !== 'redis') ||
    (activeSection === 'es' && activeTab.kind !== 'es') ||
    (activeSection === 'mq' && activeTab.kind !== 'kafka' && activeTab.kind !== 'rabbitmq') ||
    (activeSection === 'ssh' && activeTab.kind !== 'ssh');
  const showResourceSidebar =
    sidebarOpen &&
    (isEmptySectionView ||
      activeTab.kind === 'hub' ||
      activeTab.kind === 'sql' ||
      activeTab.kind === 'redis' ||
      activeTab.kind === 'es' ||
      activeTab.kind === 'kafka' ||
      activeTab.kind === 'rabbitmq' ||
      activeTab.kind === 'ssh');

  return (
    <div
      onContextMenu={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('.monaco-editor')) {
          e.preventDefault();
          return;
        }
        if (target?.closest('input, textarea, [contenteditable="true"]')) return;
        const sel = window.getSelection()?.toString();
        if (sel && sel.trim().length > 0) return;
        e.preventDefault();
      }}
      className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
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
            onRefresh={() => refetch()}
          />
        )}

        {/* Main multi-tab + split-pane workspace */}
        <main className="flex flex-1 min-w-0 flex-col overflow-hidden">
          {/* Integrated clean Tab strip */}
          <div
            onContextMenu={(e) => e.preventDefault()}
            className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 select-none"
          >
            <div className="flex flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
              {tabs.map((tab) => {
                const isMain = !isEmptySectionView && tab.id === activeTab.id;
                const canCloseThisTab = tabs.length > 1 || tab.id !== 'tab-hub';
                const tabConn = tab.connectionId
                  ? data.connections.find((c) => c.id === tab.connectionId)
                  : undefined;
                const tabEnv = tabConn
                  ? data.environments.find((e) => e.id === tabConn.env_id)
                  : undefined;
                const isProdTab = tabEnv?.level === 'prod';
                const isCrossEnvTab = Boolean(tabEnv && activeEnvId && tabEnv.id !== activeEnvId);
                const bladeColor = getTabBladeColor(tab.kind, isProdTab);
                return (
                  <div
                    key={tab.id}
                    title={tabEnv ? `${tab.title} (${tabEnv.name})` : tab.title}
                    onClick={() => setActiveTab(tab.id)}
                    onAuxClick={(e) => {
                      if (e.button === 1 && canCloseThisTab) {
                        e.preventDefault();
                        closeTab(tab.id);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const menuWidth = 168;
                      const menuHeight = 148;
                      const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
                      const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
                      setTabContextMenu({ tabId: tab.id, x, y });
                    }}
                    className={`group relative flex h-7 max-w-56 shrink-0 items-center gap-1.5 overflow-hidden rounded-lg border px-2.5 text-xs cursor-pointer transition-all ${
                      isMain
                        ? isProdTab
                          ? 'border-[var(--danger)]/40 bg-[var(--bg-panel)] text-[var(--text-primary)] font-medium shadow-[inset_0_1px_0_var(--specular-edge)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--text-primary)] font-medium shadow-[inset_0_1px_0_var(--specular-edge)]'
                        : 'border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isMain && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute top-0 left-2.5 right-2.5 h-[2px] rounded-full"
                        style={{
                          backgroundColor: bladeColor,
                          boxShadow: `0 0 8px ${bladeColor}`,
                        }}
                      />
                    )}
                    {renderTabIcon(tab.kind)}
                    {isCrossEnvTab && tabEnv && (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: tabEnv.color }}
                        title={`跨环境连接：${tabEnv.name}`}
                      />
                    )}
                    <span className="truncate">{tab.title}</span>
                    {isProdTab && (
                      <span className="shrink-0 rounded bg-[var(--danger-soft)] px-1.5 py-px text-[11px] font-medium text-[var(--danger)] leading-tight">
                        生产
                      </span>
                    )}
                    {canCloseThisTab && (
                      <button
                        type="button"
                        aria-label={`关闭标签页 ${tab.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(tab.id);
                        }}
                        className={`ml-0.5 rounded p-0.5 hover:bg-[var(--bg-hover)] transition-opacity cursor-pointer ${
                          isMain
                            ? 'opacity-65 hover:opacity-100'
                            : 'opacity-0 group-hover:opacity-75 group-focus-within:opacity-75 hover:!opacity-100'
                        }`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Panes — keep opened tabs mounted so switching preserves SQL drafts, results, and scroll state */}
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {tabs.map((tab) => {
              const isMain = !isEmptySectionView && tab.id === activeTab.id;
              return (
                <div key={tab.id} className={isMain ? 'flex-1 min-w-0 h-full overflow-hidden' : 'hidden'}>
                  <WorkspaceErrorBoundary tabTitle={tab.title}>
                    <Suspense
                      fallback={
                        <div className="flex h-full items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
                          正在加载工作区...
                        </div>
                      }
                    >
                      {renderTabContent(tab, false)}
                    </Suspense>
                  </WorkspaceErrorBoundary>
                </div>
              );
            })}

            {isEmptySectionView && (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] p-6 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] shadow-xs">
                  {activeSection === 'sql' ? (
                    <Database className="h-5 w-5 text-[var(--ds-mysql)]" />
                  ) : activeSection === 'redis' ? (
                    <Zap className="h-5 w-5 text-[var(--ds-redis)]" />
                  ) : activeSection === 'es' ? (
                    <SearchCode className="h-5 w-5 text-[var(--ds-es)]" />
                  ) : activeSection === 'mq' ? (
                    <MessageSquare className="h-5 w-5 text-[var(--ds-kafka)]" />
                  ) : (
                    <Terminal className="h-5 w-5 text-[var(--ds-ssh)]" />
                  )}
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    当前环境暂无{' '}
                    {activeSection === 'sql'
                      ? 'MySQL 数据库'
                      : activeSection === 'redis'
                        ? 'Redis 缓存'
                        : activeSection === 'es'
                          ? 'ES / OpenSearch'
                          : activeSection === 'mq'
                            ? 'Kafka / RabbitMQ'
                            : 'SSH 服务器'}{' '}
                    连接
                  </div>
                  <div className="text-xs text-[var(--text-muted)]">
                    可在当前「{activeEnv?.name || '当前环境'}」新建连接，或从顶部切换其他环境
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openNewConnectionModal(null)}
                  className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建连接
                </button>
              </div>
            )}
          </div>
        </main>

        <AIDrawer />
      </div>

      <StatusBar
        activeEnv={activeEnv}
        connectionCount={envConnections.length}
        activeTunnelCount={data.active_tunnels?.length || 0}
        totalTunnelCount={data.tunnels?.length || 0}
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
      <MonacoContextMenuHost />
      <JumpServerMFADialog onRefreshed={() => void refetch()} />
      <QuickMomentModal />
      <SettingsModal dataDir={data.data_dir} version={data.version} />

      {/* Tab right-click context menu */}
      {tabContextMenu &&
        (() => {
          const ctxIdx = tabs.findIndex((t) => t.id === tabContextMenu.tabId);
          if (ctxIdx === -1) return null;
          const ctxTab = tabs[ctxIdx];
          const canCloseCurrent = tabs.length > 1 || ctxTab.id !== 'tab-hub';
          const canCloseOthers = tabs.length > 1;
          const canCloseRight = ctxIdx < tabs.length - 1;
          const canCloseAll = !(tabs.length === 1 && tabs[0].id === 'tab-hub');

          return (
            <div
              ref={tabMenuRef}
              onContextMenu={(e) => e.preventDefault()}
              style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
              className="devdock-glass devdock-pop fixed z-[70] w-40 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
            >
              <button
                type="button"
                disabled={!canCloseCurrent}
                onClick={() => {
                  closeTab(ctxTab.id);
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <span>关闭当前窗口</span>
              </button>
              <button
                type="button"
                disabled={!canCloseOthers}
                onClick={() => {
                  closeOtherTabs(ctxTab.id);
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <span>关闭其他窗口</span>
              </button>
              <button
                type="button"
                disabled={!canCloseRight}
                onClick={() => {
                  closeRightTabs(ctxTab.id);
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <span>关闭右侧窗口</span>
              </button>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                disabled={!canCloseAll}
                onClick={() => {
                  closeAllTabs();
                  setTabContextMenu(null);
                }}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <span>关闭所有窗口</span>
              </button>
            </div>
          );
        })()}
    </div>
  );
};

export default App;
