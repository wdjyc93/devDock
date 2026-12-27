import { create } from 'zustand';
import { api } from '@/lib/api';
import { syncDevDockMonacoTheme, type DevDockThemePreset } from '@/lib/monacoTheme';
import { postNativeWindowMessage } from '@/lib/platform';
import type {
  AIContextPayload,
  AIPendingRequest,
  AIProviderId,
  PrimarySection,
  WorkspaceTab,
} from '@/types';

const SETTINGS_STORAGE_KEY = 'devdock.settings.v1';

export type ThemePresetId = DevDockThemePreset;
export type AccentPresetId = 'cyan' | 'blue' | 'emerald' | 'violet' | 'amber';
export type VisualFxLevel = 'refined' | 'vivid' | 'minimal';
export type AISendWhileBusyMode = 'interrupt' | 'queue';
export type AISpeedMode = 'fast' | 'balanced' | 'deep' | 'custom';
export type ConfigurableNavItemId =
  | 'sql'
  | 'redis'
  | 'es'
  | 'mq'
  | 'ssh'
  | 'http'
  | 'editor'
  | 'diary'
  | 'devtools'
  | 'audit';

export const CONFIGURABLE_NAV_ITEM_IDS: readonly ConfigurableNavItemId[] = [
  'sql',
  'redis',
  'es',
  'mq',
  'ssh',
  'http',
  'editor',
  'diary',
  'devtools',
  'audit',
] as const;

export interface AppSettings {
  theme: 'dark' | 'light';
  themePreset: ThemePresetId;
  accentPreset: AccentPresetId;
  visualFx: VisualFxLevel;
  uiFontSize: number;
  editorFontSize: number;
  editorFontFamily: string;
  sqlDefaultLimit: number;
  sqlLineNumbers: boolean;
  sqlWordWrap: boolean;
  sqlHideSystemDatabases: boolean;
  autoCollapseSidebarInWorkspace: boolean;
  autoCheckUpdate: boolean;
  hiddenNavItems: ConfigurableNavItemId[];
  aiProvider: AIProviderId;
  aiSpeedMode: AISpeedMode;
  aiModel: string;
  aiEffort: '' | 'low' | 'medium' | 'high';
  aiCustomPaths: Record<string, string>;
  aiCustomInstruction: string;
  aiSendWhileBusy: AISendWhileBusyMode;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  themePreset: 'telemetry',
  accentPreset: 'cyan',
  visualFx: 'refined',
  uiFontSize: 13,
  editorFontSize: 13,
  editorFontFamily: 'JetBrains Mono, SF Mono, Menlo, Monaco, Consolas, monospace',
  sqlDefaultLimit: 100,
  sqlLineNumbers: true,
  sqlWordWrap: true,
  sqlHideSystemDatabases: true,
  autoCollapseSidebarInWorkspace: true,
  autoCheckUpdate: true,
  hiddenNavItems: [],
  aiProvider: 'auto',
  aiSpeedMode: 'fast',
  aiModel: '',
  aiEffort: '',
  aiCustomPaths: {},
  aiCustomInstruction: '',
  aiSendWhileBusy: 'interrupt',
};

function normalizeSettings(parsed: Partial<AppSettings> | null | undefined): AppSettings {
  if (!parsed || typeof parsed !== 'object') return DEFAULT_SETTINGS;
  const resolvedPreset: ThemePresetId =
    parsed.themePreset &&
    ['telemetry', 'obsidian', 'daylight', 'graphite', 'aurora'].includes(parsed.themePreset)
      ? parsed.themePreset
      : parsed.theme === 'light'
        ? 'daylight'
        : 'telemetry';
  const resolvedTheme: 'dark' | 'light' = resolvedPreset === 'daylight' ? 'light' : 'dark';
  const resolvedAccent: AccentPresetId =
    parsed.accentPreset &&
    ['cyan', 'blue', 'emerald', 'violet', 'amber'].includes(parsed.accentPreset)
      ? parsed.accentPreset
      : resolvedPreset === 'telemetry'
        ? 'cyan'
        : 'blue';
  const resolvedVisualFx: VisualFxLevel =
    parsed.visualFx && ['refined', 'vivid', 'minimal'].includes(parsed.visualFx)
      ? parsed.visualFx
      : 'refined';
  return {
    theme: resolvedTheme,
    themePreset: resolvedPreset,
    accentPreset: resolvedAccent,
    visualFx: resolvedVisualFx,
    uiFontSize:
      typeof parsed.uiFontSize === 'number' && parsed.uiFontSize >= 11 && parsed.uiFontSize <= 20
        ? parsed.uiFontSize
        : DEFAULT_SETTINGS.uiFontSize,
    editorFontSize:
      typeof parsed.editorFontSize === 'number' &&
      parsed.editorFontSize >= 11 &&
      parsed.editorFontSize <= 22
        ? parsed.editorFontSize
        : DEFAULT_SETTINGS.editorFontSize,
    editorFontFamily:
      typeof parsed.editorFontFamily === 'string' && parsed.editorFontFamily.trim()
        ? parsed.editorFontFamily.trim()
        : DEFAULT_SETTINGS.editorFontFamily,
    sqlDefaultLimit:
      typeof parsed.sqlDefaultLimit === 'number' &&
      [100, 500, 1000, 2000, 5000, 10000].includes(parsed.sqlDefaultLimit)
        ? parsed.sqlDefaultLimit
        : DEFAULT_SETTINGS.sqlDefaultLimit,
    sqlLineNumbers:
      typeof parsed.sqlLineNumbers === 'boolean'
        ? parsed.sqlLineNumbers
        : DEFAULT_SETTINGS.sqlLineNumbers,
    sqlWordWrap:
      typeof parsed.sqlWordWrap === 'boolean'
        ? parsed.sqlWordWrap
        : DEFAULT_SETTINGS.sqlWordWrap,
    sqlHideSystemDatabases:
      typeof parsed.sqlHideSystemDatabases === 'boolean'
        ? parsed.sqlHideSystemDatabases
        : DEFAULT_SETTINGS.sqlHideSystemDatabases,
    autoCollapseSidebarInWorkspace:
      typeof parsed.autoCollapseSidebarInWorkspace === 'boolean'
        ? parsed.autoCollapseSidebarInWorkspace
        : DEFAULT_SETTINGS.autoCollapseSidebarInWorkspace,
    autoCheckUpdate:
      typeof parsed.autoCheckUpdate === 'boolean'
        ? parsed.autoCheckUpdate
        : DEFAULT_SETTINGS.autoCheckUpdate,
    hiddenNavItems: Array.isArray(parsed.hiddenNavItems)
      ? Array.from(
          new Set(
            parsed.hiddenNavItems.filter((id): id is ConfigurableNavItemId =>
              (CONFIGURABLE_NAV_ITEM_IDS as readonly string[]).includes(id)
            )
          )
        )
      : DEFAULT_SETTINGS.hiddenNavItems,
    aiProvider:
      parsed.aiProvider &&
      ['auto', 'agy', 'claude', 'codex', 'gemini', 'ollama'].includes(parsed.aiProvider)
        ? parsed.aiProvider
        : DEFAULT_SETTINGS.aiProvider,
    aiSpeedMode:
      parsed.aiSpeedMode &&
      ['fast', 'balanced', 'deep', 'custom'].includes(parsed.aiSpeedMode)
        ? parsed.aiSpeedMode
        : typeof parsed.aiModel === 'string' && parsed.aiModel.trim()
          ? 'custom'
          : 'fast',
    aiModel: typeof parsed.aiModel === 'string' ? parsed.aiModel.trim() : '',
    aiEffort:
      parsed.aiEffort && ['low', 'medium', 'high'].includes(parsed.aiEffort)
        ? parsed.aiEffort
        : '',
    aiCustomPaths:
      parsed.aiCustomPaths && typeof parsed.aiCustomPaths === 'object'
        ? parsed.aiCustomPaths
        : {},
    aiCustomInstruction:
      typeof parsed.aiCustomInstruction === 'string' ? parsed.aiCustomInstruction : '',
    aiSendWhileBusy: parsed.aiSendWhileBusy === 'queue' ? 'queue' : 'interrupt',
  };
}

function loadSavedSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return normalizeSettings(JSON.parse(raw) as Partial<AppSettings>);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let pendingServerSaveTimer: number | null = null;

function persistSettingsToServer(settings: AppSettings) {
  if (typeof window === 'undefined') return;
  if (pendingServerSaveTimer !== null) {
    window.clearTimeout(pendingServerSaveTimer);
  }
  pendingServerSaveTimer = window.setTimeout(() => {
    pendingServerSaveTimer = null;
    void api.saveUISettings(settings as unknown as Record<string, unknown>).catch(() => {
      // ignore transient network errors; localStorage still holds the latest state
    });
  }, 180);
}

function saveSettings(settings: AppSettings, syncServer = true) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
  if (syncServer) {
    persistSettingsToServer(settings);
  }
}

export function applyVisualSettings(settings: AppSettings) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const effectiveTheme: 'dark' | 'light' =
    settings.themePreset === 'daylight' ? 'light' : settings.theme;
  root.classList.toggle('dark', effectiveTheme === 'dark');
  root.dataset.themePreset = settings.themePreset;
  root.dataset.accentPreset = settings.accentPreset;
  root.dataset.visualFx = settings.visualFx || 'refined';
  root.style.setProperty('--ui-font-size', `${settings.uiFontSize}px`);
  root.style.setProperty('--ui-text-scale', String(Number((settings.uiFontSize / 13).toFixed(4))));
  root.style.setProperty('--font-mono', settings.editorFontFamily);
  syncDevDockMonacoTheme(effectiveTheme, settings.themePreset);

  postNativeWindowMessage({
    action: 'setTheme',
    theme: effectiveTheme,
    preset: settings.themePreset,
  });
}

const initialSettings = loadSavedSettings();
applyVisualSettings(initialSettings);

interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  title: string;
  detail?: string;
}

export interface ConfirmOptions {
  title: string;
  description?: string;
  detail?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

interface ConfirmState extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

export interface PendingEditorFile {
  name: string;
  content: string;
  path?: string;
}

export type AIApplyResult = { docTitle?: string; undo?: () => void } | void;
export type AIApplyHandler = (code: string, mode?: 'append' | 'replace') => AIApplyResult;

interface WorkspaceState {
  theme: 'dark' | 'light';
  settings: AppSettings;
  activeProjectId: string;
  activeEnvId: string;
  activeSection: PrimarySection;
  sidebarOpen: boolean;
  commandPaletteOpen: boolean;
  newConnectionModalOpen: boolean;
  editingConnectionId: string | null;
  cloningConnectionId: string | null;
  settingsModalOpen: boolean;
  quickMomentModalOpen: boolean;
  quickMomentDraft: string;
  quickMomentSource: string;
  updateCheckTrigger: number;
  pendingEditorFiles: PendingEditorFile[];

  aiDrawerOpen: boolean;
  aiStreaming: boolean;
  aiContext: AIContextPayload | null;
  aiApplyHandler: AIApplyHandler | null;
  aiPendingRequest: AIPendingRequest | null;

  tabs: WorkspaceTab[];
  activeTabId: string;
  splitTabId: string | null; // optional right-hand split pane tab

  toasts: ToastItem[];
  confirmState: ConfirmState | null;

  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  resetSettings: () => void;
  hydrateSettingsFromServer: () => Promise<void>;
  openSettingsModal: () => void;
  closeSettingsModal: () => void;
  openQuickMomentModal: (draft?: string, source?: string) => void;
  closeQuickMomentModal: () => void;
  triggerUpdateCheck: () => void;
  enqueueEditorFiles: (files: PendingEditorFile[]) => void;
  clearPendingEditorFiles: () => void;

  openAIDrawer: (req?: AIPendingRequest) => void;
  closeAIDrawer: () => void;
  toggleAIDrawer: () => void;
  setAIStreaming: (streaming: boolean) => void;
  setAIContext: (ctx: AIContextPayload | null, applyHandler?: AIApplyHandler | null) => void;
  clearAIPendingRequest: () => void;

  setActiveProject: (projectId: string) => void;
  setActiveEnv: (envId: string) => void;
  setActiveSection: (section: PrimarySection) => void;
  toggleSidebar: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  openNewConnectionModal: (editId?: string | null) => void;
  openCloneConnectionModal: (sourceId: string) => void;
  closeNewConnectionModal: () => void;

  openTab: (tab: WorkspaceTab, openInSplit?: boolean) => void;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeRightTabs: (id: string) => void;
  closeAllTabs: () => void;
  setActiveTab: (id: string) => void;
  setSplitTab: (id: string | null) => void;
  sendToDevTool: (toolId: string, payload: string, split?: boolean) => void;

  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
  confirmAction: (options: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
}

const DEDICATED_WORKSPACE_SECTIONS = new Set<PrimarySection>(['sql', 'redis', 'es', 'ssh', 'mq']);

function tabKindToSection(kind: WorkspaceTab['kind']): PrimarySection {
  if (kind === 'kafka' || kind === 'rabbitmq') return 'mq';
  return kind;
}

function resolveSidebarOpen(
  currentOpen: boolean,
  autoCollapse: boolean,
  targetSection: PrimarySection
): boolean {
  if (!autoCollapse) return currentOpen;
  if (DEDICATED_WORKSPACE_SECTIONS.has(targetSection)) return false;
  if (targetSection === 'hub') return true;
  return currentOpen;
}

const DEFAULT_HUB_TAB: WorkspaceTab = {
  id: 'tab-hub',
  title: '连接中心',
  kind: 'hub',
};

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  theme: initialSettings.theme,
  settings: initialSettings,
  activeProjectId: '',
  activeEnvId: '',
  activeSection: 'hub',
  sidebarOpen: true,
  commandPaletteOpen: false,
  newConnectionModalOpen: false,
  editingConnectionId: null,
  cloningConnectionId: null,
  settingsModalOpen: false,
  quickMomentModalOpen: false,
  quickMomentDraft: '',
  quickMomentSource: '',
  updateCheckTrigger: 0,
  pendingEditorFiles: [],

  aiDrawerOpen: false,
  aiStreaming: false,
  aiContext: null,
  aiApplyHandler: null,
  aiPendingRequest: null,

  tabs: [DEFAULT_HUB_TAB],
  activeTabId: DEFAULT_HUB_TAB.id,
  splitTabId: null,
  toasts: [],
  confirmState: null,

  setTheme: (theme) => {
    const preset: ThemePresetId = theme === 'light' ? 'daylight' : 'telemetry';
    const nextSettings = { ...get().settings, theme, themePreset: preset };
    applyVisualSettings(nextSettings);
    saveSettings(nextSettings);
    set({ theme, settings: nextSettings });
  },

  toggleTheme: () => {
    const next: 'dark' | 'light' = get().theme === 'dark' ? 'light' : 'dark';
    const nextPreset: ThemePresetId = next === 'light' ? 'daylight' : 'telemetry';
    const nextSettings: AppSettings = { ...get().settings, theme: next, themePreset: nextPreset };
    applyVisualSettings(nextSettings);
    saveSettings(nextSettings);
    set({ theme: next, settings: nextSettings });
  },

  updateSettings: (patch) => {
    const state = get();
    const merged = { ...state.settings, ...patch };
    if (patch.themePreset) {
      merged.theme = patch.themePreset === 'daylight' ? 'light' : 'dark';
    } else if (patch.theme) {
      merged.themePreset = patch.theme === 'light' ? 'daylight' : 'telemetry';
    }
    const nextSettings = merged;
    applyVisualSettings(nextSettings);
    saveSettings(nextSettings);
    let nextSidebarOpen = state.sidebarOpen;
    if (typeof patch.autoCollapseSidebarInWorkspace === 'boolean') {
      nextSidebarOpen = patch.autoCollapseSidebarInWorkspace
        ? resolveSidebarOpen(state.sidebarOpen, true, state.activeSection)
        : true;
    }
    set({ theme: nextSettings.theme, settings: nextSettings, sidebarOpen: nextSidebarOpen });
  },

  resetSettings: () => {
    applyVisualSettings(DEFAULT_SETTINGS);
    saveSettings(DEFAULT_SETTINGS);
    set({ theme: DEFAULT_SETTINGS.theme, settings: DEFAULT_SETTINGS });
  },

  hydrateSettingsFromServer: async () => {
    try {
      const res = await api.getUISettings();
      if (res.exists && res.settings && Object.keys(res.settings).length > 0) {
        const nextSettings = normalizeSettings(res.settings as Partial<AppSettings>);
        applyVisualSettings(nextSettings);
        saveSettings(nextSettings, false);
        set({ theme: nextSettings.theme, settings: nextSettings });
        return;
      }
      // First upgrade to backend-persisted settings: migrate any existing localStorage settings to DB.
      const hasLocal = typeof localStorage !== 'undefined' && Boolean(localStorage.getItem(SETTINGS_STORAGE_KEY));
      if (hasLocal) {
        void api.saveUISettings(get().settings as unknown as Record<string, unknown>).catch(() => {});
      }
    } catch {
      // ignore if server is unreachable during boot
    }
  },

  openSettingsModal: () => set({ settingsModalOpen: true }),
  closeSettingsModal: () => set({ settingsModalOpen: false }),
  openQuickMomentModal: (draft = '', source = '') =>
    set({ quickMomentModalOpen: true, quickMomentDraft: draft, quickMomentSource: source }),
  closeQuickMomentModal: () =>
    set({ quickMomentModalOpen: false, quickMomentDraft: '', quickMomentSource: '' }),
  triggerUpdateCheck: () => set((s) => ({ updateCheckTrigger: s.updateCheckTrigger + 1 })),
  enqueueEditorFiles: (files) =>
    set((s) => ({ pendingEditorFiles: [...s.pendingEditorFiles, ...files] })),
  clearPendingEditorFiles: () => set({ pendingEditorFiles: [] }),

  openAIDrawer: (req) =>
    set((s) => ({
      aiDrawerOpen: true,
      aiContext: req?.context ?? s.aiContext,
      aiPendingRequest: req ?? s.aiPendingRequest,
    })),
  closeAIDrawer: () => set({ aiDrawerOpen: false }),
  toggleAIDrawer: () => set((s) => ({ aiDrawerOpen: !s.aiDrawerOpen })),
  setAIStreaming: (aiStreaming) => set({ aiStreaming }),
  setAIContext: (ctx, applyHandler) =>
    set((s) => {
      const nextHandler = applyHandler ?? null;
      if (s.aiContext === ctx && s.aiApplyHandler === nextHandler) {
        return s;
      }
      return {
        aiContext: ctx,
        aiApplyHandler: nextHandler,
      };
    }),
  clearAIPendingRequest: () => set({ aiPendingRequest: null }),

  setActiveProject: (projectId) => set({ activeProjectId: projectId }),
  setActiveEnv: (envId) => set({ activeEnvId: envId }),
  setActiveSection: (section) => set({ activeSection: section }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  openNewConnectionModal: (editId = null) =>
    set({ newConnectionModalOpen: true, editingConnectionId: editId, cloningConnectionId: null }),
  openCloneConnectionModal: (sourceId) =>
    set({ newConnectionModalOpen: true, editingConnectionId: null, cloningConnectionId: sourceId }),
  closeNewConnectionModal: () =>
    set({ newConnectionModalOpen: false, editingConnectionId: null, cloningConnectionId: null }),

  openTab: (tab, _openInSplit = false) =>
    set((state) => {
      const exists = state.tabs.find((t) => t.id === tab.id);
      const nextTabs = exists
        ? state.tabs.map((t) => (t.id === tab.id ? { ...t, ...tab } : t))
        : [...state.tabs, tab];
      const nextSection = tabKindToSection(tab.kind);

      return {
        tabs: nextTabs,
        activeTabId: tab.id,
        splitTabId: null,
        activeSection: nextSection,
        sidebarOpen: resolveSidebarOpen(
          state.sidebarOpen,
          state.settings.autoCollapseSidebarInWorkspace,
          nextSection
        ),
      };
    }),

  closeTab: (id) =>
    set((state) => {
      const remaining = state.tabs.filter((t) => t.id !== id);
      const nextTabs = remaining.length > 0 ? remaining : [DEFAULT_HUB_TAB];
      const nextActive =
        state.activeTabId === id ? nextTabs[nextTabs.length - 1].id : state.activeTabId;
      const nextSplit = state.splitTabId === id ? null : state.splitTabId;
      const activeObj = nextTabs.find((t) => t.id === nextActive);
      const nextSection = activeObj ? tabKindToSection(activeObj.kind) : 'hub';
      return {
        tabs: nextTabs,
        activeTabId: nextActive,
        splitTabId: nextSplit === nextActive ? null : nextSplit,
        activeSection: nextSection,
        sidebarOpen: resolveSidebarOpen(
          state.sidebarOpen,
          state.settings.autoCollapseSidebarInWorkspace,
          nextSection
        ),
      };
    }),

  closeOtherTabs: (id) =>
    set((state) => {
      const target = state.tabs.find((t) => t.id === id);
      if (!target) return state;
      const nextSection = tabKindToSection(target.kind);
      return {
        tabs: [target],
        activeTabId: target.id,
        splitTabId: null,
        activeSection: nextSection,
        sidebarOpen: resolveSidebarOpen(
          state.sidebarOpen,
          state.settings.autoCollapseSidebarInWorkspace,
          nextSection
        ),
      };
    }),

  closeRightTabs: (id) =>
    set((state) => {
      const idx = state.tabs.findIndex((t) => t.id === id);
      if (idx === -1 || idx >= state.tabs.length - 1) return state;
      const nextTabs = state.tabs.slice(0, idx + 1);
      const keepIds = new Set(nextTabs.map((t) => t.id));
      const nextActive = keepIds.has(state.activeTabId) ? state.activeTabId : id;
      const nextSplit =
        state.splitTabId && keepIds.has(state.splitTabId) && state.splitTabId !== nextActive
          ? state.splitTabId
          : null;
      const activeObj = nextTabs.find((t) => t.id === nextActive);
      const nextSection = activeObj ? tabKindToSection(activeObj.kind) : 'hub';
      return {
        tabs: nextTabs,
        activeTabId: nextActive,
        splitTabId: nextSplit,
        activeSection: nextSection,
        sidebarOpen: resolveSidebarOpen(
          state.sidebarOpen,
          state.settings.autoCollapseSidebarInWorkspace,
          nextSection
        ),
      };
    }),

  closeAllTabs: () =>
    set((state) => ({
      tabs: [DEFAULT_HUB_TAB],
      activeTabId: DEFAULT_HUB_TAB.id,
      splitTabId: null,
      activeSection: 'hub',
      sidebarOpen: resolveSidebarOpen(
        state.sidebarOpen,
        state.settings.autoCollapseSidebarInWorkspace,
        'hub'
      ),
    })),

  setActiveTab: (id) =>
    set((state) => {
      const tab = state.tabs.find((t) => t.id === id);
      const nextSection = tab ? tabKindToSection(tab.kind) : state.activeSection;
      return {
        activeTabId: id,
        activeSection: nextSection,
        sidebarOpen: resolveSidebarOpen(
          state.sidebarOpen,
          state.settings.autoCollapseSidebarInWorkspace,
          nextSection
        ),
      };
    }),

  setSplitTab: (id) =>
    set((state) => ({
      splitTabId: id && id !== state.activeTabId ? id : null,
    })),

  sendToDevTool: (toolId, payload, _split = false) => {
    const tab: WorkspaceTab = {
      id: 'tab-devtools',
      title: '开发小工具箱',
      kind: 'devtools',
      toolId,
      initialPayload: payload,
    };
    get().openTab(tab, false);
  },

  pushToast: (toast) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 3600);
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  confirmAction: (options) =>
    new Promise<boolean>((resolve) => {
      const existing = get().confirmState;
      if (existing) existing.resolve(false);
      set({ confirmState: { ...options, resolve } });
    }),

  resolveConfirm: (ok) => {
    const cur = get().confirmState;
    if (cur) {
      set({ confirmState: null });
      cur.resolve(ok);
    }
  },
}));
