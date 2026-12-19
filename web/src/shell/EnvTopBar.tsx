import React from 'react';
import {
  Lock,
  LockOpen,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings2,
  Sun,
  Layers,
} from 'lucide-react';
import type { Environment, Project } from '@/types';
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
    theme,
    toggleTheme,
    activeProjectId,
    activeEnvId,
    setActiveEnv,
    toggleSidebar,
    setCommandPaletteOpen,
    openNewConnectionModal,
  } = useWorkspaceStore();

  const isProd = activeEnv?.level === 'prod';
  const projectEnvs =
    projects.length > 1
      ? environments.filter((e) => e.project_id === activeProjectId)
      : environments;

  return (
    <header
      className="relative flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 select-none"
      style={
        isProd
          ? { boxShadow: 'inset 0 2px 0 0 var(--danger)' }
          : activeEnv
            ? { boxShadow: `inset 0 2px 0 0 ${activeEnv.color}` }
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

        <div className="flex items-center gap-1.5 pr-1">
          <div className="flex h-5 w-5 items-center justify-center rounded bg-[var(--accent)] text-white">
            <Layers className="h-3.5 w-3.5" strokeWidth={2.2} />
          </div>
          <span className="font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            DevDock
          </span>
        </div>

        <span className="text-[var(--border-strong)]">/</span>

        {/* Environment selector */}
        <div className="flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 h-7">
          <span
            className="h-2 w-2 rounded-full shrink-0"
            style={{ backgroundColor: activeEnv?.color || '#64748b' }}
          />
          <select
            aria-label="选择环境"
            value={activeEnvId}
            onChange={(e) => setActiveEnv(e.target.value)}
            className="bg-transparent text-xs font-medium text-[var(--text-primary)] outline-none cursor-pointer pr-1"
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
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>

        {/* Read-only guard lock toggle */}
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
            className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
              activeEnv.read_only_default
                ? 'border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--danger)] hover:bg-[var(--danger)]/20'
                : isProd
                  ? 'border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[var(--warning)] hover:bg-[var(--warning)]/20'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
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

      {/* Center: Command Palette trigger */}
      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        className="hidden md:flex h-7 w-72 lg:w-96 items-center justify-between rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)] transition-colors"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate">搜索连接、小工具、切换环境...</span>
        </span>
        <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--text-muted)]">
          ⌘K
        </kbd>
      </button>

      {/* Right: Quick actions */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => openNewConnectionModal(null)}
          className="flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] transition-colors"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2} />
          <span>新建连接</span>
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换浅色主题' : '切换暗色主题'}
          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4" strokeWidth={1.75} />
          ) : (
            <Moon className="h-4 w-4" strokeWidth={1.75} />
          )}
        </button>
      </div>
    </header>
  );
};
