import React from 'react';
import {
  Lock,
  LockOpen,
  PanelLeft,
  Search,
  Settings2,
  Sparkles,
  Layers,
} from 'lucide-react';
import type { Environment, Project } from '@/types';
import { formatShortcut } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';

interface EnvTopBarProps {
  projects: Project[];
  environments: Environment[];
  activeEnv?: Environment;
  onToggleReadOnly: (env: Environment) => void;
  onOpenEnvManager: () => void;
  togglingReadOnly?: boolean;
}

export const EnvTopBar: React.FC<EnvTopBarProps> = ({
  projects,
  environments,
  activeEnv,
  onToggleReadOnly,
  onOpenEnvManager,
  togglingReadOnly,
}) => {
  const {
    activeProjectId,
    activeEnvId,
    setActiveEnv,
    toggleSidebar,
    setCommandPaletteOpen,
    aiDrawerOpen,
    toggleAIDrawer,
  } = useWorkspaceStore();

  const isProd = activeEnv?.level === 'prod';
  const isMacNative =
    typeof document !== 'undefined' &&
    (document.documentElement.dataset.devdockNative === 'macos' ||
      Boolean(
        (window as unknown as { __DEVDOCK_MACOS_NATIVE__?: boolean }).__DEVDOCK_MACOS_NATIVE__
      ));

  const projectEnvs =
    projects.length > 1
      ? environments.filter((e) => e.project_id === activeProjectId)
      : environments;

  const postWindowAction = (action: 'drag' | 'toggleMaximize') => {
    const win = window as unknown as {
      webkit?: {
        messageHandlers?: { devdockWindow?: { postMessage: (payload: unknown) => void } };
      };
    };
    win.webkit?.messageHandlers?.devdockWindow?.postMessage({ action });
  };

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (!isMacNative || e.button !== 0 || e.detail >= 2) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a, [role="button"], [data-no-drag]')) {
      return;
    }
    e.preventDefault();
    postWindowAction('drag');
  };

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if (!isMacNative) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a, [role="button"], [data-no-drag]')) {
      return;
    }
    postWindowAction('toggleMaximize');
  };

  return (
    <header
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
      className={`relative flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none ${
        isMacNative ? 'macos-titlebar-inset pr-2.5' : 'px-2.5'
      }`}
      style={
        isProd
          ? { boxShadow: 'inset 0 -1.5px 0 0 var(--danger)' }
          : undefined
      }
    >
      {/* Left: Sidebar toggle, Brand, Project & Environment Context */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={toggleSidebar}
          title="折叠/展开资源侧边栏"
          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
        >
          <PanelLeft className="h-4 w-4" strokeWidth={1.75} />
        </button>

        <div className="flex items-center gap-1.5 pr-0.5">
          <div className="flex h-5 w-5 items-center justify-center rounded-md bg-[var(--accent)] text-white shadow-xs">
            <Layers className="h-3.5 w-3.5" strokeWidth={2.2} />
          </div>
          <span className="font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            DevDock
          </span>
        </div>

        {/* Unified Environment + Read-only context pill */}
        <div className="flex h-7 items-center overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] divide-x divide-[var(--border-subtle)]">
          <div className="flex items-center gap-1 px-2 h-full">
            <span
              className="h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: activeEnv?.color || '#64748b' }}
            />
            <select
              aria-label="选择环境"
              value={activeEnvId}
              onChange={(e) => setActiveEnv(e.target.value)}
              className="bg-transparent text-xs font-medium text-[var(--text-primary)] outline-none cursor-pointer pr-0.5"
            >
              {projectEnvs.map((env) => (
                <option key={env.id} value={env.id} className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                  {env.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onOpenEnvManager}
              title="自定义管理分组"
              aria-label="管理分组"
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>

          {activeEnv && (
            <button
              type="button"
              disabled={togglingReadOnly}
              onClick={() => onToggleReadOnly(activeEnv)}
              title={
                activeEnv.read_only_default
                  ? '只读保护已开启：拦截写操作与高危命令（点击可解除）'
                  : '当前允许写入（点击可开启只读保护锁）'
              }
              className={`flex h-full items-center gap-1.5 px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                activeEnv.read_only_default
                  ? 'bg-[var(--danger-soft)] text-[var(--danger)] hover:bg-[var(--danger)]/20'
                  : isProd
                    ? 'bg-[var(--warning-soft)] text-[var(--warning)] hover:bg-[var(--warning)]/20'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {activeEnv.read_only_default ? (
                <>
                  <Lock className="h-3.5 w-3.5" strokeWidth={1.9} />
                  <span>只读保护</span>
                </>
              ) : (
                <>
                  <LockOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>{isProd ? '生产可写' : '读写模式'}</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Center: Command Palette trigger */}
      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        className="hidden md:flex h-7 w-72 lg:w-96 items-center justify-between rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 px-2.5 text-xs text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate">搜索连接、小工具、切换环境...</span>
        </span>
        <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--text-muted)]">
          {formatShortcut('K')}
        </kbd>
      </button>

      {/* Right: AI Assistant drawer toggle */}
      <div className="flex items-center justify-end shrink-0">
        <button
          type="button"
          onClick={toggleAIDrawer}
          title={`打开/收起本机 CLI AI 助手 (${formatShortcut('J')})`}
          className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors cursor-pointer ${
            aiDrawerOpen
              ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.8} />
          <span>AI 助手</span>
        </button>
      </div>
    </header>
  );
};
