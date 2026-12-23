import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  Code2,
  Copy,
  Info,
  Palette,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { AIProviderId, AIProviderInfo, ShortcutsStatus } from '@/types';
import { api } from '@/lib/api';
import { IS_WINDOWS } from '@/lib/platform';
import {
  DEFAULT_SETTINGS,
  useWorkspaceStore,
  type AccentPresetId,
  type ThemePresetId,
} from '@/stores/workspace';

interface SettingsModalProps {
  dataDir?: string;
  version?: string;
}

type SettingsTab = 'appearance' | 'sql' | 'ai' | 'about';

const UI_FONT_SIZES = [12, 13, 14, 15, 16];
const SQL_LIMIT_OPTIONS = [100, 500, 1000, 2000, 5000, 10000];
const FONT_PRESETS = [
  {
    label: 'JetBrains Mono',
    value: 'JetBrains Mono, SF Mono, Menlo, Monaco, Consolas, monospace',
  },
  {
    label: 'SF Mono',
    value: 'SF Mono, Menlo, Monaco, Consolas, monospace',
  },
  {
    label: 'Fira Code',
    value: 'Fira Code, JetBrains Mono, Menlo, Consolas, monospace',
  },
  {
    label: 'Menlo',
    value: 'Menlo, Monaco, Consolas, monospace',
  },
  {
    label: '系统等宽',
    value: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
];

const THEME_PRESETS: Array<{
  id: ThemePresetId;
  name: string;
  desc: string;
  canvas: string;
  panel: string;
  border: string;
}> = [
  {
    id: 'obsidian',
    name: '曜石暗夜',
    desc: '精密深色工作台',
    canvas: '#0b0d11',
    panel: '#191e27',
    border: '#2d3544',
  },
  {
    id: 'graphite',
    name: '石墨暖灰',
    desc: '低眩光护眼工程风',
    canvas: '#1d1f24',
    panel: '#2f343c',
    border: '#434a57',
  },
  {
    id: 'daylight',
    name: '云白极简',
    desc: '通透清晰日间模式',
    canvas: '#e6eaf1',
    panel: '#ffffff',
    border: '#cfd6e2',
  },
  {
    id: 'aurora',
    name: '极光深海',
    desc: '深邃蓝调工作台',
    canvas: '#080d16',
    panel: '#142035',
    border: '#263a5a',
  },
];

const ACCENT_PRESETS: Array<{
  id: AccentPresetId;
  label: string;
  swatch: string;
}> = [
  { id: 'blue', label: '经典钴蓝', swatch: '#3b82f6' },
  { id: 'emerald', label: '极客翡翠', swatch: '#10b981' },
  { id: 'violet', label: '暮光极紫', swatch: '#8b5cf6' },
  { id: 'amber', label: '琥珀暖橙', swatch: '#f59e0b' },
];

const AGY_WIN_INSTALL_CMD = 'irm https://antigravity.google/cli/install.ps1 | iex';

export const SettingsModal: React.FC<SettingsModalProps> = ({ dataDir, version }) => {
  const {
    settings,
    settingsModalOpen,
    closeSettingsModal,
    updateSettings,
    resetSettings,
    triggerUpdateCheck,
    pushToast,
    confirmAction,
  } = useWorkspaceStore();

  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');
  const [aiProviders, setAiProviders] = useState<AIProviderInfo[]>([]);
  const [aiDefaultProvider, setAiDefaultProvider] = useState<AIProviderId | ''>('');
  const [loadingAI, setLoadingAI] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutsStatus | null>(null);
  const [busyShortcut, setBusyShortcut] = useState<string | null>(null);

  const loadShortcuts = async () => {
    try {
      const st = await api.getShortcuts();
      setShortcuts(st);
    } catch {
      // ignore on unsupported environments
    }
  };

  const handleShortcutAction = async (
    kind: 'desktop' | 'start_menu',
    action: 'create' | 'delete'
  ) => {
    const key = `${kind}:${action}`;
    setBusyShortcut(key);
    try {
      const payload = kind === 'desktop' ? { desktop: true } : { start_menu: true };
      const st =
        action === 'create'
          ? await api.createShortcuts(payload)
          : await api.deleteShortcuts(payload);
      setShortcuts(st);
      const label = kind === 'desktop' ? '桌面快捷方式' : '开始菜单快捷方式';
      pushToast({
        kind: 'success',
        title: action === 'create' ? `已创建/更新${label}` : `已移除${label}`,
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '快捷方式操作失败', detail: (e as Error).message });
    } finally {
      setBusyShortcut(null);
    }
  };

  const probeAI = async () => {
    setLoadingAI(true);
    try {
      const res = await api.aiProviders(settings.aiCustomPaths);
      setAiProviders(res.providers || []);
      setAiDefaultProvider(res.default_provider || '');
    } catch (e) {
      pushToast({ kind: 'error', title: '检测本机 AI CLI 失败', detail: (e as Error).message });
    } finally {
      setLoadingAI(false);
    }
  };

  useEffect(() => {
    if (settingsModalOpen && activeTab === 'ai') {
      void probeAI();
    }
    if (settingsModalOpen && activeTab === 'about' && IS_WINDOWS) {
      void loadShortcuts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsModalOpen, activeTab]);

  useEffect(() => {
    if (!settingsModalOpen || activeTab !== 'ai') return;
    const onFocus = () => {
      void probeAI();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsModalOpen, activeTab, settings.aiCustomPaths]);

  useEffect(() => {
    if (!settingsModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSettingsModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsModalOpen, closeSettingsModal]);

  if (!settingsModalOpen) return null;

  const displayVersion = `v${(version || '0.1.3').replace(/^v/, '')}`;

  const handleReset = async () => {
    const ok = await confirmAction({
      title: '恢复默认设置',
      description: '确定将主题、字体大小、编辑器排版等设置恢复为默认值吗？',
      confirmText: '恢复默认',
      danger: false,
    });
    if (!ok) return;
    resetSettings();
    pushToast({ kind: 'success', title: '已恢复默认设置' });
  };

  const handleCopyDataDir = () => {
    if (!dataDir) return;
    navigator.clipboard?.writeText(dataDir).then(
      () => pushToast({ kind: 'success', title: '已复制数据目录路径' }),
      () => pushToast({ kind: 'error', title: '复制失败' })
    );
  };

  const navItems: { id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'appearance', label: '外观与字体', icon: Palette },
    { id: 'sql', label: 'SQL 编辑器', icon: Code2 },
    { id: 'ai', label: 'AI 助手 (CLI)', icon: Sparkles },
    { id: 'about', label: '关于与更新', icon: Info },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="devdock-glass devdock-pop flex h-[540px] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3 shrink-0">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">偏好设置</h2>
          <button
            type="button"
            onClick={closeSettingsModal}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left nav */}
          <nav className="w-40 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right content */}
          <div className="flex-1 overflow-y-auto p-5 text-xs">
            {activeTab === 'appearance' && (
              <div className="space-y-6">
                {/* Theme Presets */}
                <div>
                  <div className="mb-1 text-xs font-medium text-[var(--text-primary)]">主题皮肤</div>
                  <div className="mb-2.5 text-[11px] text-[var(--text-muted)]">
                    实时联动界面配色、代码编辑器与原生窗口外观。
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {THEME_PRESETS.map((tp) => {
                      const active = settings.themePreset === tp.id;
                      return (
                        <button
                          key={tp.id}
                          type="button"
                          onClick={() => updateSettings({ themePreset: tp.id })}
                          className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-all cursor-pointer ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <div
                            className="flex h-8 w-10 shrink-0 overflow-hidden rounded-md border"
                            style={{ backgroundColor: tp.canvas, borderColor: tp.border }}
                          >
                            <div className="w-3 h-full opacity-80" style={{ backgroundColor: tp.canvas }} />
                            <div className="flex-1 h-full" style={{ backgroundColor: tp.panel }} />
                          </div>
                          <div className="min-w-0">
                            <div
                              className={`text-xs font-medium ${
                                active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {tp.name}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] truncate">
                              {tp.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Accent Color */}
                <div>
                  <div className="mb-1 text-xs font-medium text-[var(--text-primary)]">强调色</div>
                  <div className="grid grid-cols-4 gap-2">
                    {ACCENT_PRESETS.map((ap) => {
                      const active = settings.accentPreset === ap.id;
                      return (
                        <button
                          key={ap.id}
                          type="button"
                          onClick={() => updateSettings({ accentPreset: ap.id })}
                          className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-[11px] transition-all cursor-pointer ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: ap.swatch }}
                          />
                          <span>{ap.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* UI Font Size */}
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--text-primary)]">界面字体大小</span>
                    <span className="font-mono-code text-[11px] text-[var(--accent)]">
                      {settings.uiFontSize}px
                    </span>
                  </div>
                  <div className="mb-2.5 text-[11px] text-[var(--text-muted)]">
                    调节基础界面字号（默认 {DEFAULT_SETTINGS.uiFontSize}px）。
                  </div>
                  <div className="flex items-center gap-1.5">
                    {UI_FONT_SIZES.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => updateSettings({ uiFontSize: sz })}
                        className={`flex-1 rounded-md border py-1.5 font-mono-code text-xs transition-colors cursor-pointer ${
                          settings.uiFontSize === sz
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Editor Font Size */}
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      代码编辑器字体大小
                    </span>
                    <span className="font-mono-code text-[11px] text-[var(--accent)]">
                      {settings.editorFontSize}px
                    </span>
                  </div>
                  <div className="mb-2 text-[11px] text-[var(--text-muted)]">
                    独立作用于 SQL 编辑器（11px ~ 22px）。
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono-code text-[11px] text-[var(--text-muted)]">11</span>
                    <input
                      type="range"
                      min={11}
                      max={22}
                      step={1}
                      value={settings.editorFontSize}
                      onChange={(e) => updateSettings({ editorFontSize: Number(e.target.value) })}
                      className="flex-1 accent-[var(--accent)] cursor-pointer"
                    />
                    <span className="font-mono-code text-[11px] text-[var(--text-muted)]">22</span>
                  </div>
                </div>

                {/* Editor Font Family */}
                <div>
                  <div className="mb-1 text-xs font-medium text-[var(--text-primary)]">
                    等宽字体（Font Family）
                  </div>
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {FONT_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => updateSettings({ editorFontFamily: preset.value })}
                        className={`rounded-md border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                          settings.editorFontFamily === preset.value
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={settings.editorFontFamily}
                    onChange={(e) => updateSettings({ editorFontFamily: e.target.value })}
                    placeholder="自定义字体列表，以逗号分隔"
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  {/* Live preview */}
                  <div
                    className="mt-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[var(--text-primary)]"
                    style={{
                      fontFamily: settings.editorFontFamily,
                      fontSize: `${settings.editorFontSize}px`,
                    }}
                  >
                    SELECT id, name FROM users WHERE status = 1 LIMIT 100;
                  </div>
                </div>

                {/* Auto collapse outer resource sidebar inside workspaces */}
                <label className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      进入连接工作区时自动收起左侧资源栏
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      打开 SQL / Redis / ES / SSH 页签时释放约 250px 编辑宽度，回到连接中心自动展开（仍可随时点击左上角按钮切换）。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.autoCollapseSidebarInWorkspace}
                    onChange={(e) =>
                      updateSettings({ autoCollapseSidebarInWorkspace: e.target.checked })
                    }
                    className="h-4 w-4 accent-[var(--accent)] cursor-pointer shrink-0"
                  />
                </label>
              </div>
            )}

            {activeTab === 'sql' && (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      默认查询行数上限
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      新建 SQL 工作区标签页时默认使用的 `LIMIT` 上限。
                    </div>
                  </div>
                  <select
                    value={settings.sqlDefaultLimit}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      updateSettings({ sqlDefaultLimit: next });
                      try {
                        localStorage.setItem('devdock.sql.maxRows', String(next));
                      } catch {
                        // ignore
                      }
                    }}
                    className="h-8 shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs leading-8 text-[var(--text-primary)] outline-none cursor-pointer"
                  >
                    {SQL_LIMIT_OPTIONS.map((opt) => (
                      <option key={opt} value={opt} className="bg-[var(--bg-panel)]">
                        {opt} 行
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">显示行号</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      在 SQL 编辑器左侧显示代码行号。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.sqlLineNumbers}
                    onChange={(e) => updateSettings({ sqlLineNumbers: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">自动换行</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      超长 SQL 语句在编辑器窗口边缘自动折行显示。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.sqlWordWrap}
                    onChange={(e) => updateSettings({ sqlWordWrap: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      隐藏系统自带库
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      默认过滤 <span className="font-mono-code">information_schema</span>、<span className="font-mono-code">mysql</span>、<span className="font-mono-code">performance_schema</span>、<span className="font-mono-code">sys</span>、<span className="font-mono-code">__internal_schema</span> 等系统内置库（可在库表树右上角点击 <span className="font-mono-code">sys</span> 临时显示）。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.sqlHideSystemDatabases}
                    onChange={(e) => updateSettings({ sqlHideSystemDatabases: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)] cursor-pointer shrink-0"
                  />
                </label>
              </div>
            )}

            {activeTab === 'ai' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      默认 AI CLI 引擎
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      零配置复用本机已登录 CLI（优先顺序：Antigravity `agy` → `claude` → `codex` → `gemini` → `ollama`）。
                    </div>
                  </div>
                  <select
                    aria-label="默认 AI CLI 引擎"
                    value={settings.aiProvider}
                    onChange={(e) => updateSettings({ aiProvider: e.target.value as AIProviderId })}
                    className="h-8 w-44 shrink-0 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs leading-8 text-[var(--text-primary)] outline-none cursor-pointer"
                  >
                    <option value="auto" className="bg-[var(--bg-panel)]">
                      自动首选 ({aiDefaultProvider || 'agy 优先'})
                    </option>
                    <option value="agy" className="bg-[var(--bg-panel)]">
                      Antigravity CLI (agy)
                    </option>
                    <option value="claude" className="bg-[var(--bg-panel)]">
                      Claude Code (claude)
                    </option>
                    <option value="codex" className="bg-[var(--bg-panel)]">
                      Codex CLI (codex)
                    </option>
                    <option value="gemini" className="bg-[var(--bg-panel)]">
                      Gemini CLI (gemini)
                    </option>
                    <option value="ollama" className="bg-[var(--bg-panel)]">
                      Ollama 本地模型
                    </option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      生成中发送消息时
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      AI 正在查库或思考时再次发送：立刻打断重查，或加入队列等待本轮完成。
                    </div>
                  </div>
                  <select
                    aria-label="生成中发送消息时的默认行为"
                    value={settings.aiSendWhileBusy}
                    onChange={(e) =>
                      updateSettings({
                        aiSendWhileBusy: e.target.value as 'interrupt' | 'queue',
                      })
                    }
                    className="h-8 w-44 shrink-0 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs leading-8 text-[var(--text-primary)] outline-none cursor-pointer"
                  >
                    <option value="interrupt" className="bg-[var(--bg-panel)]">
                      立刻打断并发送（推荐）
                    </option>
                    <option value="queue" className="bg-[var(--bg-panel)]">
                      加入队列等待本轮结束
                    </option>
                  </select>
                </div>

                {/* Detected CLIs */}
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      本机 CLI 检测状态
                    </span>
                    <button
                      type="button"
                      disabled={loadingAI}
                      onClick={() => void probeAI()}
                      className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingAI ? 'animate-spin' : ''}`} />
                      重新检测
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {aiProviders.map((p) => (
                      <div
                        key={p.id}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`h-2 w-2 rounded-full shrink-0 ${
                                p.available ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'
                              }`}
                            />
                            <span className="text-xs font-medium text-[var(--text-primary)]">
                              {p.name}
                            </span>
                            {p.priority === 1 && (
                              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                                首位默认
                              </span>
                            )}
                          </div>
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-mono-code ${
                              p.available ? 'text-[var(--success)]' : 'text-[var(--text-muted)]'
                            }`}
                          >
                            {p.available && <CheckCircle2 className="h-3 w-3" />}
                            {p.available ? p.version || '已就绪' : '未检测到'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            value={settings.aiCustomPaths[p.id] ?? ''}
                            onChange={(e) =>
                              updateSettings({
                                aiCustomPaths: {
                                  ...settings.aiCustomPaths,
                                  [p.id]: e.target.value,
                                },
                              })
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                void probeAI();
                              }
                            }}
                            placeholder={
                              p.binary_path
                                ? `自动定位: ${p.binary_path}`
                                : IS_WINDOWS && p.id === 'agy'
                                  ? '可填入自定义路径，默认 %LOCALAPPDATA%\\agy\\bin\\agy.exe'
                                  : `可填入自定义 ${p.binary} 绝对路径或所在目录`
                            }
                            className="h-6 flex-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-[11px] text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
                          />
                        </div>
                        {IS_WINDOWS && p.id === 'agy' && !p.available && (
                          <div className="flex items-start justify-between gap-2 rounded bg-[var(--bg-panel)]/80 px-2 py-1.5 text-[11px] text-[var(--text-muted)]">
                            <span className="leading-relaxed break-all">
                              Windows 桌面端不含独立 CLI（已自动扫描 %LOCALAPPDATA%\agy\bin 等目录及系统 PATH），可在 PowerShell 安装：
                              <code className="ml-1 font-mono-code text-[var(--text-secondary)] select-all">
                                {AGY_WIN_INSTALL_CMD}
                              </code>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(AGY_WIN_INSTALL_CMD).then(
                                  () => pushToast({ kind: 'success', title: '已复制 agy 安装命令' }),
                                  () => pushToast({ kind: 'error', title: '复制失败' })
                                );
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <Copy className="h-2.5 w-2.5" />
                              复制命令
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Model & Effort */}
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      指定模型（可选，留空用 CLI 默认）
                    </label>
                    <input
                      value={settings.aiModel}
                      onChange={(e) => updateSettings({ aiModel: e.target.value, aiSpeedMode: 'custom' })}
                      placeholder="例如 gemini-4-hydrogen / sonnet"
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      推理深度 (--effort，agy 支持)
                    </label>
                    <select
                      value={settings.aiEffort}
                      onChange={(e) =>
                        updateSettings({
                          aiEffort: e.target.value as '' | 'low' | 'medium' | 'high',
                          aiSpeedMode: 'custom',
                        })
                      }
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs leading-8 text-[var(--text-primary)] outline-none cursor-pointer"
                    >
                      <option value="" className="bg-[var(--bg-panel)]">自动（Low 极速）</option>
                      <option value="low" className="bg-[var(--bg-panel)]">Low（更快响应）</option>
                      <option value="medium" className="bg-[var(--bg-panel)]">Medium（均衡）</option>
                      <option value="high" className="bg-[var(--bg-panel)]">High（深度排查）</option>
                    </select>
                  </div>
                </div>

                {/* Custom prompt preference */}
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                  <label className="mb-1 block text-xs font-medium text-[var(--text-primary)]">
                    附加系统指令（可选）
                  </label>
                  <textarea
                    rows={2}
                    value={settings.aiCustomInstruction}
                    onChange={(e) => updateSettings({ aiCustomInstruction: e.target.value })}
                    placeholder="例如：优先生成 MySQL 8.0 语法，字段名加反引号，解释不超过 3 句"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-xs outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>
            )}

            {activeTab === 'about' && (
              <div className="space-y-4">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">DevDock</div>
                      <div className="mt-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                        当前版本：{displayVersion}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        closeSettingsModal();
                        triggerUpdateCheck();
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                    >
                      <ArrowUpCircle className="h-3.5 w-3.5" />
                      检查更新
                    </button>
                  </div>
                </div>

                <label className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      启动时自动检查更新
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      静默检测 GitHub Releases 新版本并在底部状态栏提示。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.autoCheckUpdate}
                    onChange={(e) => updateSettings({ autoCheckUpdate: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                {IS_WINDOWS && shortcuts?.supported && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 space-y-2.5">
                    <div>
                      <div className="text-xs font-medium text-[var(--text-primary)]">
                        Windows 快捷方式
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        便携版可直接一键生成或修复指向当前程序的桌面与开始菜单快捷方式。
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      {(
                        [
                          { key: 'desktop', label: '桌面快捷方式', entry: shortcuts.desktop },
                          { key: 'start_menu', label: '开始菜单快捷方式', entry: shortcuts.start_menu },
                        ] as const
                      ).map((item) => {
                        const statusText = item.entry.matches_current
                          ? '已创建'
                          : item.entry.exists
                            ? '指向旧路径'
                            : '未创建';
                        const statusClass = item.entry.matches_current
                          ? 'text-[var(--success)]'
                          : item.entry.exists
                            ? 'text-[var(--warning)]'
                            : 'text-[var(--text-muted)]';
                        const creating = busyShortcut === `${item.key}:create`;
                        const deleting = busyShortcut === `${item.key}:delete`;
                        return (
                          <div
                            key={item.key}
                            className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs text-[var(--text-primary)]">
                                {item.label}
                              </span>
                              <span className={`font-mono-code text-[11px] ${statusClass}`}>
                                {statusText}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={Boolean(busyShortcut)}
                                onClick={() => void handleShortcutAction(item.key, 'create')}
                                className="h-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                              >
                                {creating
                                  ? '处理中...'
                                  : item.entry.matches_current
                                    ? '重新生成'
                                    : item.entry.exists
                                      ? '修复路径'
                                      : '一键创建'}
                              </button>
                              {item.entry.exists && (
                                <button
                                  type="button"
                                  disabled={Boolean(busyShortcut)}
                                  onClick={() => void handleShortcutAction(item.key, 'delete')}
                                  className="h-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-muted)] hover:border-[var(--danger)]/40 hover:text-[var(--danger)] disabled:opacity-50 cursor-pointer"
                                >
                                  {deleting ? '移除中...' : '移除'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {dataDir && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                    <div className="mb-1 text-xs font-medium text-[var(--text-primary)]">
                      本地数据目录（Vault）
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 truncate rounded bg-[var(--bg-canvas)] px-2 py-1 font-mono-code text-[11px] text-[var(--text-secondary)]">
                        {dataDir}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopyDataDir}
                        className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        复制
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            恢复默认
          </button>
        </div>
      </div>
    </div>
  );
};
