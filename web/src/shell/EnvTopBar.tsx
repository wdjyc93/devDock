import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Layers,
  Lock,
  LockOpen,
  PanelLeft,
  Search,
  Settings2,
  Sparkles,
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
    aiStreaming,
    toggleAIDrawer,
  } = useWorkspaceStore();

  const [envMenuOpen, setEnvMenuOpen] = useState(false);
  const envMenuRef = useRef<HTMLDivElement | null>(null);

  const isProd = activeEnv?.level === 'prod';
  const isStaging = activeEnv?.level === 'staging' || activeEnv?.level === 'test';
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

  useEffect(() => {
    if (!envMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (envMenuRef.current && envMenuRef.current.contains(e.target as Node)) return;
      setEnvMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEnvMenuOpen(false);
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [envMenuOpen]);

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

  const isProdWritable = Boolean(isProd && activeEnv && !activeEnv.read_only_default);
  const horizonGradient = isProdWritable
    ? 'linear-gradient(90deg, #ef4444 0%, #f59e0b 50%, #ef4444 100%)'
    : isProd
      ? 'linear-gradient(90deg, #f43f5e 0%, var(--accent) 55%, #2dd49c 100%)'
      : isStaging
        ? 'linear-gradient(90deg, #f59e0b 0%, var(--accent) 100%)'
        : `linear-gradient(90deg, ${activeEnv?.color || '#2dd49c'} 0%, var(--accent) 60%, ${activeEnv?.color || '#2dd49c'} 100%)`;

  const ambientWashGradient = isProdWritable
    ? 'radial-gradient(ellipse 72% 100% at 28% 0%, rgba(239, 68, 68, 0.85), transparent 72%)'
    : isProd
      ? 'radial-gradient(ellipse 68% 100% at 26% 0%, rgba(56, 189, 248, 0.65), transparent 72%)'
      : isStaging
        ? 'radial-gradient(ellipse 68% 100% at 26% 0%, rgba(245, 158, 11, 0.6), transparent 72%)'
        : 'radial-gradient(ellipse 68% 100% at 26% 0%, rgba(45, 212, 156, 0.55), transparent 72%)';

  return (
    <div className="relative shrink-0 select-none">
      {/* Signature Move: luminous 2px environment safety horizon line */}
      <div
        className="h-[2px] w-full transition-all duration-300"
        style={{
          background: horizonGradient,
          opacity: isProd ? 1 : isStaging ? 0.9 : 0.72,
        }}
      />

      <header
        onMouseDown={handleHeaderMouseDown}
        onDoubleClick={handleHeaderDoubleClick}
        className={`relative z-30 flex h-11 items-center justify-between gap-3 border-b border-[var(--chrome-border)] bg-[var(--chrome-bg)] text-[var(--chrome-text)] ${
          isMacNative ? 'macos-titlebar-inset pr-3' : 'px-3'
        }`}
      >
        {/* Whisper-soft optical downward ambient glow tied to environment safety (clipped in its own backdrop layer so dropdowns never clip) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden"
        >
          <div
            className="absolute inset-x-0 top-0 h-11 transition-all duration-300"
            style={{
              background: ambientWashGradient,
              opacity: 'calc(var(--fx-wash-opacity, 0.2) * var(--fx-mult, 1))',
            }}
          />
        </div>

        {/* Left: Sidebar toggle, Brand, Custom Environment Switcher & Read-Only Guard */}
        <div className="relative z-10 flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={toggleSidebar}
            title="折叠/展开资源侧边栏"
            aria-label="折叠或展开资源侧边栏"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--chrome-text-muted)] hover:bg-[var(--chrome-hover)] hover:text-[var(--chrome-text)] transition-colors cursor-pointer"
          >
            <PanelLeft className="h-4 w-4" strokeWidth={1.75} />
          </button>

          <div className="flex items-center gap-2 pr-0.5 shrink-0">
            <div
              className="flex h-6 w-6 items-center justify-center rounded-lg text-white"
              style={{
                background: 'linear-gradient(135deg, var(--accent) 0%, #2563eb 100%)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 2px 10px var(--accent-glow)',
              }}
            >
              <Layers className="h-3.5 w-3.5" strokeWidth={2.1} />
            </div>
            <span className="text-[13px] font-bold tracking-[-0.025em] text-[var(--chrome-text)]">
              DevDock
            </span>
          </div>

          <div className="hidden sm:block h-4 w-px bg-[var(--chrome-border)] mx-0.5 shrink-0" />

          {/* Custom Environment Dropdown (replaces native OS <select>) */}
          <div className="relative" ref={envMenuRef} data-no-drag>
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={envMenuOpen}
              aria-label="切换工作环境"
              onClick={() => setEnvMenuOpen((v) => !v)}
              className="flex h-7 items-center gap-2 rounded-lg border border-[var(--chrome-pill-border)] bg-[var(--chrome-pill-bg)] px-2.5 text-xs font-medium text-[var(--chrome-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] hover:bg-[var(--chrome-hover)] transition-colors cursor-pointer"
            >
              <span
                className="devdock-heartbeat h-2 w-2 rounded-full shrink-0"
                style={{
                  backgroundColor: activeEnv?.color || 'var(--chrome-text-muted)',
                  boxShadow: `0 0 8px ${activeEnv?.color ? `${activeEnv.color}aa` : 'rgba(148,163,184,0.4)'}`,
                }}
              />
              <span className="max-w-[140px] truncate">{activeEnv?.name || '选择环境'}</span>
              <ChevronDown className="h-3.5 w-3.5 text-[var(--chrome-text-muted)] shrink-0" strokeWidth={1.75} />
            </button>

            {envMenuOpen && (
              <div
                role="listbox"
                aria-label="环境列表"
                className="devdock-glass devdock-pop fixed sm:absolute left-3 sm:left-0 top-12 sm:top-9 z-[70] w-60 rounded-xl border border-[var(--border-strong)] p-1.5 text-xs"
              >
                <div className="px-2 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                  切换工作环境
                </div>
                <div className="max-h-64 overflow-y-auto space-y-0.5">
                  {projectEnvs.map((env) => {
                    const selected = env.id === activeEnvId;
                    const envIsProd = env.level === 'prod';
                    return (
                      <button
                        key={env.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          setActiveEnv(env.id);
                          setEnvMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: env.color }}
                          />
                          <span className="truncate">{env.name}</span>
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          {env.read_only_default ? (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                envIsProd
                                  ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                  : 'bg-[var(--bg-shell)] text-[var(--text-muted)]'
                              }`}
                            >
                              只读
                            </span>
                          ) : envIsProd ? (
                            <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning)]">
                              可写
                            </span>
                          ) : null}
                          {selected && <Check className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={2} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="my-1.5 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={() => {
                    setEnvMenuOpen(false);
                    onOpenEnvManager();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <Settings2 className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.75} />
                  <span>管理环境与分组</span>
                </button>
              </div>
            )}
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
              className={`flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                activeEnv.read_only_default
                  ? 'border-red-400/35 bg-red-500/20 text-red-200 hover:bg-red-500/30'
                  : isProd
                    ? 'border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                    : 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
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
          className="relative z-10 hidden md:flex h-7 w-72 lg:w-96 items-center justify-between rounded-lg border border-[var(--chrome-pill-border)] bg-[var(--chrome-pill-bg)] px-2.5 text-xs text-[var(--chrome-text-muted)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] hover:border-[var(--accent)]/45 hover:bg-[var(--chrome-hover)] hover:text-[var(--chrome-text)] transition-all cursor-pointer"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]/80" strokeWidth={1.8} />
            <span className="truncate">搜索连接、工具或切换环境</span>
          </span>
          <kbd className="rounded border border-[var(--chrome-pill-border)] bg-black/25 px-1.5 py-px font-mono-code text-[11px] text-[var(--chrome-text-muted)]">
            {formatShortcut('K')}
          </kbd>
        </button>

        {/* Right: AI Assistant drawer toggle */}
        <div className="relative z-10 flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={toggleAIDrawer}
            title={`打开/收起本机 CLI AI 助手 (${formatShortcut('J')})`}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all cursor-pointer ${
              aiStreaming ? 'devdock-ai-streaming' : ''
            } ${
              aiDrawerOpen
                ? 'border-[var(--accent)]/70 bg-[var(--accent-soft)] text-[var(--chrome-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                : 'border-[var(--chrome-pill-border)] bg-[var(--chrome-pill-bg)] text-[var(--chrome-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] hover:border-[var(--accent)]/45 hover:bg-[var(--chrome-hover)]'
            }`}
          >
            <Sparkles
              className={`h-3.5 w-3.5 ${
                aiDrawerOpen || aiStreaming ? 'text-[var(--accent)]' : 'text-sky-400'
              }`}
              strokeWidth={1.85}
            />
            <span>{aiStreaming ? 'AI 推理中' : 'AI 助手'}</span>
            {aiStreaming && (
              <span
                className="devdock-heartbeat h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                style={{ boxShadow: '0 0 8px var(--accent-glow)' }}
              />
            )}
          </button>
        </div>
      </header>
    </div>
  );
};
