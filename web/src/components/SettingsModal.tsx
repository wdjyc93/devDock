import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  BookOpen,
  CheckCircle2,
  Code2,
  Copy,
  Database,
  FileEdit,
  Globe,
  HardDrive,
  History,
  Info,
  MessageSquare,
  Palette,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  SearchCode,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { AIProviderId, AIProviderInfo, ShortcutsStatus } from '@/types';
import { api } from '@/lib/api';
import { IS_WINDOWS } from '@/lib/platform';
import {
  CONFIGURABLE_NAV_ITEM_IDS,
  DEFAULT_SETTINGS,
  useWorkspaceStore,
  type AccentPresetId,
  type ConfigurableNavItemId,
  type ThemePresetId,
  type VisualFxLevel,
} from '@/stores/workspace';

interface SettingsModalProps {
  dataDir?: string;
  version?: string;
}

type SettingsTab = 'appearance' | 'navigation' | 'sql' | 'ai' | 'storage' | 'about';

type StorageStatsData = Awaited<ReturnType<typeof api.getStorageStats>>;

interface BrowserCacheStats {
  aiChatKeys: string[];
  aiChatBytes: number;
  execHistoryKeys: string[];
  execHistoryBytes: number;
  layoutKeys: string[];
}

const LAYOUT_EXACT_KEYS = new Set([
  'devdock.hub.viewMode',
  'devdock.sql.editorHeight',
  'devdock.sql.treeWidth',
  'devdock.redis.treeWidth',
  'devdock.redis.cliHeight',
  'devdock.redis.cliOpen',
  'devdock.ai.drawerWidth',
  'devdock.ssh.sftpWidth',
  'devdock.ssh.sftpOpen',
  'devdock.editor.explorerWidth',
  'devdock.editor.explorerOpen',
]);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function scanBrowserCacheStats(): BrowserCacheStats {
  const out: BrowserCacheStats = {
    aiChatKeys: [],
    aiChatBytes: 0,
    execHistoryKeys: [],
    execHistoryBytes: 0,
    layoutKeys: [],
  };
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const val = localStorage.getItem(k) || '';
      const size = (k.length + val.length) * 2;
      if (k.startsWith('devdock.ai.chatHistory.v1.')) {
        out.aiChatKeys.push(k);
        out.aiChatBytes += size;
      } else if (
        k.startsWith('devdock.sql.history.v1.') ||
        k.startsWith('devdock.redis.cliHistory.v1.') ||
        k.startsWith('devdock.es.history.')
      ) {
        out.execHistoryKeys.push(k);
        out.execHistoryBytes += size;
      } else if (k.startsWith('devdock.layout.') || LAYOUT_EXACT_KEYS.has(k)) {
        out.layoutKeys.push(k);
      }
    }
  } catch {
    // ignore
  }
  return out;
}

const SQL_LIMIT_OPTIONS = [100, 500, 1000, 2000, 5000, 10000];

interface FontSizeSliderProps {
  label: string;
  description: string;
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
}

const FontSizeSlider: React.FC<FontSizeSliderProps> = ({
  label,
  description,
  value,
  min,
  max,
  onChange,
}) => (
  <div>
    <div className="mb-1 flex items-center justify-between">
      <span className="text-xs font-medium text-[var(--text-primary)]">{label}</span>
      <span className="font-mono-code text-[11px] font-medium text-[var(--accent)] tabular-nums">
        {value}px
      </span>
    </div>
    <div className="mb-2 text-[11px] text-[var(--text-muted)]">{description}</div>
    <div className="flex items-center gap-3">
      <span className="w-5 text-right font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
        {min}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label}
        className="flex-1 accent-[var(--accent)] cursor-pointer"
      />
      <span className="w-5 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
        {max}
      </span>
    </div>
  </div>
);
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
  badge?: string;
  canvas: string;
  panel: string;
  border: string;
  accent?: string;
}> = [
  {
    id: 'telemetry',
    name: '深空遥测',
    desc: '液态玻璃 × 精密指挥舱',
    badge: '默认',
    canvas: '#060a12',
    panel: '#101726',
    border: '#243a5e',
    accent: '#38bdf8',
  },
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
    id: 'aurora',
    name: '极光深海',
    desc: '深邃蓝调工作台',
    canvas: '#080d16',
    panel: '#142035',
    border: '#263a5a',
  },
  {
    id: 'daylight',
    name: '云白极简',
    desc: '通透清晰日间模式',
    canvas: '#e6eaf1',
    panel: '#ffffff',
    border: '#cfd6e2',
  },
];

const ACCENT_PRESETS: Array<{
  id: AccentPresetId;
  label: string;
  swatch: string;
}> = [
  { id: 'cyan', label: '星际冰青', swatch: '#38bdf8' },
  { id: 'blue', label: '经典钴蓝', swatch: '#3b82f6' },
  { id: 'emerald', label: '极客翡翠', swatch: '#10b981' },
  { id: 'violet', label: '暮光极紫', swatch: '#8b5cf6' },
  { id: 'amber', label: '琥珀暖橙', swatch: '#f59e0b' },
];

const VISUAL_FX_OPTIONS: Array<{
  id: VisualFxLevel;
  label: string;
  desc: string;
}> = [
  { id: 'refined', label: '克制精致', desc: '毛玻璃 + 柔和光晕与探照灯（默认护眼）' },
  { id: 'vivid', label: '炫酷拉满', desc: '强化光学探照边框、点阵肌理与光晕' },
  { id: 'minimal', label: '极简省电', desc: '关闭模糊与微动效，适配低配与远程桌面' },
];

const NAV_MENU_OPTIONS: Array<{
  id: ConfigurableNavItemId;
  name: string;
  desc: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  iconColorClass: string;
}> = [
  { id: 'sql', name: '数据库 (SQL)', desc: 'MySQL / Doris 查询与表结构', icon: Database, iconColorClass: 'text-blue-400' },
  { id: 'redis', name: 'Redis 缓存', desc: 'Key 浏览、TTL 与命令终端', icon: Zap, iconColorClass: 'text-orange-400' },
  { id: 'es', name: 'ES / OpenSearch', desc: '索引查看与 DSL 调试', icon: SearchCode, iconColorClass: 'text-teal-400' },
  { id: 'mq', name: '消息队列 (MQ)', desc: 'Kafka / RabbitMQ 消费与生产', icon: MessageSquare, iconColorClass: 'text-amber-400' },
  { id: 'ssh', name: 'SSH 终端', desc: '远程终端与 SFTP 文件管理', icon: Terminal, iconColorClass: 'text-emerald-400' },
  { id: 'http', name: 'HTTP / API 调试', desc: '接口请求、环境变量与 cURL', icon: Globe, iconColorClass: 'text-violet-400' },
  { id: 'editor', name: '文本编辑器', desc: '临时草稿本与 Markdown 预览', icon: FileEdit, iconColorClass: 'text-sky-300' },
  { id: 'diary', name: '日记本', desc: '每日日记、闪念时间轴、周报与私密加密锁', icon: BookOpen, iconColorClass: 'text-pink-400' },
  { id: 'devtools', name: '开发小工具箱', desc: 'JSON / 时间戳 / 编解码 / Diff', icon: Wrench, iconColorClass: 'text-slate-400' },
  { id: 'audit', name: '安全审计日志', desc: '底部区 · 操作记录与拦截日志', icon: History, iconColorClass: 'text-slate-400' },
];

const NAV_MENU_PRESETS: Array<{
  id: string;
  label: string;
  enabled: ConfigurableNavItemId[];
}> = [
  { id: 'all', label: '全部显示', enabled: [...CONFIGURABLE_NAV_ITEM_IDS] },
  { id: 'data', label: '数据开发', enabled: ['sql', 'es', 'editor', 'devtools', 'audit'] },
  { id: 'backend', label: '后端常用', enabled: ['sql', 'redis', 'es', 'mq', 'http', 'audit'] },
  { id: 'minimal', label: '极简 SQL', enabled: ['sql', 'editor'] },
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
  const [storageStats, setStorageStats] = useState<StorageStatsData | null>(null);
  const [browserCache, setBrowserCache] = useState<BrowserCacheStats>(() => scanBrowserCacheStats());
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [cleaningStorage, setCleaningStorage] = useState(false);
  const [selSchemaCache, setSelSchemaCache] = useState(true);
  const [selLogs, setSelLogs] = useState(true);
  const [selHTTPHistory, setSelHTTPHistory] = useState(true);
  const [selAuditLogs, setSelAuditLogs] = useState(false);
  const [auditRetention, setAuditRetention] = useState<'keep_7d' | 'keep_30d' | 'all'>('keep_30d');
  const [selAIChatHistory, setSelAIChatHistory] = useState(false);
  const [selExecHistory, setSelExecHistory] = useState(false);

  const loadStorageStats = async () => {
    setLoadingStorage(true);
    setBrowserCache(scanBrowserCacheStats());
    try {
      const st = await api.getStorageStats();
      setStorageStats(st);
    } catch (e) {
      pushToast({ kind: 'error', title: '读取存储统计失败', detail: (e as Error).message });
    } finally {
      setLoadingStorage(false);
    }
  };

  const handleRunStorageCleanup = async (vacuumOnly = false) => {
    const hasBackendWork =
      vacuumOnly || selSchemaCache || selLogs || selHTTPHistory || selAuditLogs;
    const hasBrowserWork = !vacuumOnly && (selAIChatHistory || selExecHistory);
    if (!hasBackendWork && !hasBrowserWork) {
      pushToast({ kind: 'info', title: '请先勾选至少一项需要清理的缓存' });
      return;
    }
    const ok = await confirmAction({
      title: vacuumOnly ? '压缩本地数据库' : '确认清理所选本地缓存',
      description: vacuumOnly
        ? '将对 devdock.db 执行 WAL 合并与 VACUUM 压缩，回收已删除数据占用的磁盘空间，不会删除任何记录。'
        : '仅清理所选的缓存与历史记录，不会影响连接配置、已保存查询、AI 知识库与偏好设置。',
      confirmText: vacuumOnly ? '开始压缩' : '确认清理',
      danger: false,
    });
    if (!ok) return;

    setCleaningStorage(true);
    try {
      let freedBytes = 0;
      if (hasBrowserWork) {
        const snap = scanBrowserCacheStats();
        const keysToRemove: string[] = [];
        if (selAIChatHistory) {
          keysToRemove.push(...snap.aiChatKeys);
          freedBytes += snap.aiChatBytes;
        }
        if (selExecHistory) {
          keysToRemove.push(...snap.execHistoryKeys);
          freedBytes += snap.execHistoryBytes;
        }
        for (const k of keysToRemove) {
          try {
            localStorage.removeItem(k);
          } catch {
            // ignore
          }
        }
        setBrowserCache(scanBrowserCacheStats());
      }
      if (hasBackendWork) {
        const res = await api.cleanupStorage({
          ai_schema_cache: !vacuumOnly && selSchemaCache,
          logs: !vacuumOnly && selLogs,
          http_history: !vacuumOnly && selHTTPHistory,
          audit_logs_mode: !vacuumOnly && selAuditLogs ? auditRetention : 'none',
          vacuum: true,
        });
        setStorageStats(res.stats);
        freedBytes += res.freed_bytes;
      }
      pushToast({
        kind: 'success',
        title: vacuumOnly ? '数据库压缩完成' : '本地缓存清理完成',
        detail:
          freedBytes > 0
            ? `已释放约 ${formatBytes(freedBytes)} 本地磁盘空间`
            : '所选项目已处理完成',
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '清理失败', detail: (e as Error).message });
    } finally {
      setCleaningStorage(false);
    }
  };

  const handleResetLayoutCache = async () => {
    const snap = scanBrowserCacheStats();
    if (snap.layoutKeys.length === 0) {
      pushToast({ kind: 'info', title: '当前已是默认界面布局' });
      return;
    }
    const ok = await confirmAction({
      title: '重置界面布局记忆',
      description: '将清除侧边栏宽度、编辑器分栏高度、视图模式等布局缓存，下次打开或刷新页面后恢复默认排版。',
      confirmText: '重置布局',
      danger: false,
    });
    if (!ok) return;
    for (const k of snap.layoutKeys) {
      try {
        localStorage.removeItem(k);
      } catch {
        // ignore
      }
    }
    setBrowserCache(scanBrowserCacheStats());
    pushToast({ kind: 'success', title: '已重置界面布局缓存' });
  };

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
    if (settingsModalOpen && activeTab === 'storage') {
      void loadStorageStats();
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
    { id: 'navigation', label: '导航菜单', icon: PanelLeft },
    { id: 'sql', label: 'SQL 编辑器', icon: Code2 },
    { id: 'ai', label: 'AI 助手', icon: Sparkles },
    { id: 'storage', label: '存储与缓存', icon: HardDrive },
    { id: 'about', label: '关于与更新', icon: Info },
  ];

  const hiddenNavSet = new Set<ConfigurableNavItemId>(settings.hiddenNavItems || []);
  const visibleNavCount = CONFIGURABLE_NAV_ITEM_IDS.length - hiddenNavSet.size;

  const toggleNavItem = (id: ConfigurableNavItemId) => {
    const next = new Set<ConfigurableNavItemId>(settings.hiddenNavItems || []);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    updateSettings({ hiddenNavItems: Array.from(next) });
  };

  const applyNavPreset = (enabledIds: ConfigurableNavItemId[]) => {
    const enabledSet = new Set<ConfigurableNavItemId>(enabledIds);
    const hidden = CONFIGURABLE_NAV_ITEM_IDS.filter((id) => !enabledSet.has(id));
    updateSettings({ hiddenNavItems: hidden });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[3px] p-4">
      <div className="devdock-glass devdock-pop flex h-[610px] max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)]">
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
                      const isFeatured = tp.id === 'telemetry';
                      return (
                        <button
                          key={tp.id}
                          type="button"
                          onClick={() => updateSettings({ themePreset: tp.id })}
                          className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-all cursor-pointer ${
                            isFeatured ? 'col-span-2' : ''
                          } ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] shadow-[inset_0_1px_0_var(--specular-edge)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <div
                            className={`relative flex shrink-0 overflow-hidden rounded-md border ${
                              isFeatured ? 'h-9 w-14' : 'h-8 w-10'
                            }`}
                            style={{ backgroundColor: tp.canvas, borderColor: tp.border }}
                          >
                            {tp.accent && (
                              <div
                                className="absolute top-0 left-0 right-0 h-[2px]"
                                style={{ backgroundColor: tp.accent }}
                              />
                            )}
                            <div className="w-3 h-full opacity-80" style={{ backgroundColor: tp.canvas }} />
                            <div className="flex-1 h-full" style={{ backgroundColor: tp.panel }} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`text-xs font-medium ${
                                  active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {tp.name}
                              </span>
                              {tp.badge && (
                                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-medium text-[var(--accent)]">
                                  {tp.badge}
                                </span>
                              )}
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

                {/* Visual FX Intensity */}
                <div>
                  <div className="mb-1 text-xs font-medium text-[var(--text-primary)]">视觉特效档位</div>
                  <div className="mb-2 text-[11px] text-[var(--text-muted)]">
                    控制光学毛玻璃、悬停探照灯边框、环境顶光晕与执行光束的强度。
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {VISUAL_FX_OPTIONS.map((fx) => {
                      const active = (settings.visualFx || 'refined') === fx.id;
                      return (
                        <button
                          key={fx.id}
                          type="button"
                          onClick={() => updateSettings({ visualFx: fx.id })}
                          className={`rounded-lg border px-2.5 py-2 text-left transition-all cursor-pointer ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <div
                            className={`text-xs font-medium ${
                              active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {fx.label}
                          </div>
                          <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--text-muted)]">
                            {fx.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Accent Color */}
                <div>
                  <div className="mb-1 text-xs font-medium text-[var(--text-primary)]">强调色</div>
                  <div className="grid grid-cols-5 gap-2">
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
                <FontSizeSlider
                  label="界面字体大小"
                  description={`调节基础界面字号（11px ~ 20px，默认 ${DEFAULT_SETTINGS.uiFontSize}px）。`}
                  value={settings.uiFontSize}
                  min={11}
                  max={20}
                  onChange={(uiFontSize) => updateSettings({ uiFontSize })}
                />

                {/* Editor Font Size */}
                <FontSizeSlider
                  label="代码编辑器字体大小"
                  description={`独立作用于 SQL 编辑器（11px ~ 22px，默认 ${DEFAULT_SETTINGS.editorFontSize}px）。`}
                  value={settings.editorFontSize}
                  min={11}
                  max={22}
                  onChange={(editorFontSize) => updateSettings({ editorFontSize })}
                />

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

            {activeTab === 'navigation' && (
              <div className="space-y-4">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    左侧导航菜单显示
                  </div>
                  <div className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    勾选需要启用的功能入口；关闭后左侧导航栏与连接资源列表中的对应分组会同步隐藏（不会删除已有连接，重新勾选或通过 ⌘K 搜索即可恢复）。
                  </div>
                </div>

                {/* Presets & Counter */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--text-muted)]">快捷预设：</span>
                    {NAV_MENU_PRESETS.map((preset) => {
                      const presetHidden = CONFIGURABLE_NAV_ITEM_IDS.filter(
                        (id) => !preset.enabled.includes(id)
                      );
                      const isActive =
                        presetHidden.length === hiddenNavSet.size &&
                        presetHidden.every((id) => hiddenNavSet.has(id));
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyNavPreset(preset.enabled)}
                          className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                            isActive
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                    已显示 {visibleNavCount} / {CONFIGURABLE_NAV_ITEM_IDS.length}
                  </span>
                </div>

                {/* Toggle Cards Grid */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {NAV_MENU_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const enabled = !hiddenNavSet.has(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        onClick={() => toggleNavItem(opt.id)}
                        className={`flex items-center justify-between gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-all cursor-pointer ${
                          enabled
                            ? 'border-[var(--accent)]/60 bg-[var(--bg-panel)] shadow-xs'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 opacity-65 hover:opacity-100'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                            <Icon className={`h-3.5 w-3.5 ${opt.iconColorClass}`} strokeWidth={1.9} />
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-[var(--text-primary)]">
                              {opt.name}
                            </div>
                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                              {opt.desc}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                            enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                              enabled ? 'translate-x-4' : 'translate-x-1'
                            }`}
                          />
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-lg border border-dashed border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
                  固定保留项：顶部 <span className="font-medium text-[var(--text-secondary)]">中心（连接中心）</span> 与底部 <span className="font-medium text-[var(--text-secondary)]">设置</span>，确保随时可找回全部资源与重新配置。
                </div>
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

            {activeTab === 'storage' && (
              <div className="space-y-4">
                {/* Summary Header */}
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        本地存储概览
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
                        <span>
                          数据目录总计：
                          <strong className="font-mono-code text-[var(--text-primary)]">
                            {storageStats ? formatBytes(storageStats.total_bytes) : '统计中...'}
                          </strong>
                        </span>
                        <span>
                          SQLite 数据库：
                          <strong className="font-mono-code text-[var(--text-primary)]">
                            {storageStats ? formatBytes(storageStats.db_bytes) : '--'}
                          </strong>
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={loadingStorage || cleaningStorage}
                        onClick={() => void loadStorageStats()}
                        title="重新扫描磁盘占用"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`h-3 w-3 ${loadingStorage ? 'animate-spin' : ''}`} />
                        <span>刷新</span>
                      </button>
                      <button
                        type="button"
                        disabled={cleaningStorage || loadingStorage}
                        onClick={() => void handleRunStorageCleanup(true)}
                        title="执行 WAL 合并与 VACUUM 压缩数据库文件"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                      >
                        <span>压缩数据库</span>
                      </button>
                      <button
                        type="button"
                        disabled={cleaningStorage || loadingStorage}
                        onClick={() => void handleRunStorageCleanup(false)}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{cleaningStorage ? '清理中...' : '清理所选'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Group 1: Safe Caches */}
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--text-muted)]">
                    推荐清理（安全无损，清理后按需自动重建）
                  </div>

                  <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5 cursor-pointer hover:border-[var(--border-strong)] transition-colors">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selSchemaCache}
                        onChange={(e) => setSelSchemaCache(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)]">
                          AI 表结构缓存（Schema 快照）
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          仅清空自动扫描的表结构快照，保留手动备注与知识库；下次问 AI 时会自动拉取最新表结构。
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono-code text-[11px] tabular-nums">
                      <div className="font-medium text-[var(--text-primary)]">
                        {storageStats ? formatBytes(storageStats.ai_schema_cache.bytes) : '--'}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {storageStats ? `${storageStats.ai_schema_cache.count} 个连接` : ''}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5 cursor-pointer hover:border-[var(--border-strong)] transition-colors">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selLogs}
                        onChange={(e) => setSelLogs(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)]">
                          运行与更新日志 / 临时沙箱文件
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          清空 app.log、update.log 以及 ai_sandbox 临时文件。
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono-code text-[11px] tabular-nums">
                      <div className="font-medium text-[var(--text-primary)]">
                        {storageStats ? formatBytes(storageStats.logs.bytes) : '--'}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {storageStats ? `${storageStats.logs.count} 个文件` : ''}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5 cursor-pointer hover:border-[var(--border-strong)] transition-colors">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selHTTPHistory}
                        onChange={(e) => setSelHTTPHistory(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)]">
                          HTTP 调试历史记录
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          仅清理发送历史，不会删除已保存的 API 接口集合。
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono-code text-[11px] tabular-nums">
                      <div className="font-medium text-[var(--text-primary)]">
                        {storageStats ? formatBytes(storageStats.http_history.bytes) : '--'}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {storageStats ? `${storageStats.http_history.count} 条` : ''}
                      </div>
                    </div>
                  </label>
                </div>

                {/* Group 2: Optional History */}
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--text-muted)]">
                    操作历史（按需勾选清理）
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5">
                    <label className="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selAuditLogs}
                        onChange={(e) => setSelAuditLogs(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)]">
                          本地安全审计日志
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          SQL / Redis / ES / AI / HTTP / SSH 的本地操作审计明细。
                        </div>
                      </div>
                    </label>
                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={auditRetention}
                        onChange={(e) =>
                          setAuditRetention(e.target.value as 'keep_7d' | 'keep_30d' | 'all')
                        }
                        className="h-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-secondary)] outline-none cursor-pointer"
                      >
                        <option value="keep_30d">保留近 30 天</option>
                        <option value="keep_7d">保留近 7 天</option>
                        <option value="all">全部清空</option>
                      </select>
                      <div className="w-16 text-right font-mono-code text-[11px] tabular-nums">
                        <div className="font-medium text-[var(--text-primary)]">
                          {storageStats ? formatBytes(storageStats.audit_logs.bytes) : '--'}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {storageStats ? `${storageStats.audit_logs.count} 条` : ''}
                        </div>
                      </div>
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5 cursor-pointer hover:border-[var(--border-strong)] transition-colors">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selAIChatHistory}
                        onChange={(e) => setSelAIChatHistory(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)]">
                          AI 对话历史缓存
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          清理各连接下缓存的 AI 聊天记录（不影响 AI 知识库）。
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono-code text-[11px] tabular-nums">
                      <div className="font-medium text-[var(--text-primary)]">
                        {formatBytes(browserCache.aiChatBytes)}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {browserCache.aiChatKeys.length} 个会话
                      </div>
                    </div>
                  </label>

                  <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5 cursor-pointer hover:border-[var(--border-strong)] transition-colors">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selExecHistory}
                        onChange={(e) => setSelExecHistory(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)]">
                          SQL / Redis / ES 执行历史
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          仅清理历史记录列表，不删除已保存查询与当前编辑器草稿。
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono-code text-[11px] tabular-nums">
                      <div className="font-medium text-[var(--text-primary)]">
                        {formatBytes(browserCache.execHistoryBytes)}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {browserCache.execHistoryKeys.length} 组记录
                      </div>
                    </div>
                  </label>
                </div>

                {/* Protected Assets & Layout Reset */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--border-subtle)] px-3 py-2.5 text-[11px] text-[var(--text-muted)]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                    <span>
                      受保护不清理：
                      {storageStats
                        ? `${storageStats.protected.connections} 个连接、${storageStats.protected.saved_queries} 条保存查询、${storageStats.protected.http_requests} 个接口、${storageStats.protected.ai_kb_entries} 条知识库${typeof storageStats.protected.diary_entries === 'number' ? `、${storageStats.protected.diary_entries} 篇日记` : ''}`
                        : '连接配置、密钥、保存查询、知识库、日记与偏好设置'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleResetLayoutCache()}
                    className="shrink-0 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    重置界面布局 ({browserCache.layoutKeys.length})
                  </button>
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
