import { create } from 'zustand';
import type {
  AIContextPayload,
  AIPendingRequest,
  AIProviderId,
  PrimarySection,
  WorkspaceTab,
} from '@/types';

const SETTINGS_STORAGE_KEY = 'devdock.settings.v1';

export interface AppSettings {
  theme: 'dark' | 'light';
  uiFontSize: number;
  editorFontSize: number;
  editorFontFamily: string;
  sqlDefaultLimit: number;
  sqlLineNumbers: boolean;
  sqlWordWrap: boolean;
  autoCheckUpdate: boolean;
  aiProvider: AIProviderId;
  aiModel: string;
  aiEffort: '' | 'low' | 'medium' | 'high';
  aiCustomPaths: Record<string, string>;
  aiCustomInstruction: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  uiFontSize: 13,
  editorFontSize: 13,
  editorFontFamily: 'JetBrains Mono, SF Mono, Menlo, Monaco, Consolas, monospace',
  sqlDefaultLimit: 100,
  sqlLineNumbers: true,
  sqlWordWrap: true,
  autoCheckUpdate: true,
  aiProvider: 'auto',
  aiModel: '',
  aiEffort: '',
  aiCustomPaths: {},
  aiCustomInstruction: '',
};

function loadSavedSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      uiFontSize:
        typeof parsed.uiFontSize === 'number' && parsed.uiFontSize >= 12 && parsed.uiFontSize <= 16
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
      autoCheckUpdate:
        typeof parsed.autoCheckUpdate === 'boolean'
          ? parsed.autoCheckUpdate
          : DEFAULT_SETTINGS.autoCheckUpdate,
      aiProvider:
        parsed.aiProvider &&
        ['auto', 'agy', 'claude', 'codex', 'gemini', 'ollama'].includes(parsed.aiProvider)
          ? parsed.aiProvider
          : DEFAULT_SETTINGS.aiProvider,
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
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(settings: AppSettings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

export function applyVisualSettings(settings: AppSettings) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', settings.theme === 'dark');
  root.style.setProperty('--ui-font-size', `${settings.uiFontSize}px`);
  root.style.setProperty('--font-mono', settings.editorFontFamily);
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
  updateCheckTrigger: number;
  pendingEditorFiles: PendingEditorFile[];

  aiDrawerOpen: boolean;
  aiContext: AIContextPayload | null;
  aiApplyHandler: ((code: string) => void) | null;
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
  openSettingsModal: () => void;
  closeSettingsModal: () => void;
  triggerUpdateCheck: () => void;
  enqueueEditorFiles: (files: PendingEditorFile[]) => void;
  clearPendingEditorFiles: () => void;

  openAIDrawer: (req?: AIPendingRequest) => void;
  closeAIDrawer: () => void;
  toggleAIDrawer: () => void;
  setAIContext: (ctx: AIContextPayload | null, applyHandler?: ((code: string) => void) | null) => void;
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
  updateCheckTrigger: 0,
  pendingEditorFiles: [],

  aiDrawerOpen: false,
  aiContext: null,
  aiApplyHandler: null,
  aiPendingRequest: null,

  tabs: [DEFAULT_HUB_TAB],
  activeTabId: DEFAULT_HUB_TAB.id,
  splitTabId: null,
  toasts: [],
  confirmState: null,

  setTheme: (theme) => {
    const nextSettings = { ...get().settings, theme };
    applyVisualSettings(nextSettings);
    saveSettings(nextSettings);
    set({ theme, settings: nextSettings });
  },

  toggleTheme: () => {
    const next: 'dark' | 'light' = get().theme === 'dark' ? 'light' : 'dark';
    const nextSettings: AppSettings = { ...get().settings, theme: next };
    applyVisualSettings(nextSettings);
    saveSettings(nextSettings);
    set({ theme: next, settings: nextSettings });
  },

  updateSettings: (patch) => {
    const nextSettings = { ...get().settings, ...patch };
    applyVisualSettings(nextSettings);
    saveSettings(nextSettings);
    set({ theme: nextSettings.theme, settings: nextSettings });
  },

  resetSettings: () => {
    applyVisualSettings(DEFAULT_SETTINGS);
    saveSettings(DEFAULT_SETTINGS);
    set({ theme: DEFAULT_SETTINGS.theme, settings: DEFAULT_SETTINGS });
  },

  openSettingsModal: () => set({ settingsModalOpen: true }),
  closeSettingsModal: () => set({ settingsModalOpen: false }),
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
  setAIContext: (ctx, applyHandler) =>
    set({
      aiContext: ctx,
      aiApplyHandler: applyHandler ?? null,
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

  openTab: (tab, openInSplit = false) =>
    set((state) => {
      const exists = state.tabs.find((t) => t.id === tab.id);
      const nextTabs = exists
        ? state.tabs.map((t) => (t.id === tab.id ? { ...t, ...tab } : t))
        : [...state.tabs, tab];

      if (openInSplit && state.activeTabId !== tab.id) {
        return {
          tabs: nextTabs,
          splitTabId: tab.id,
          activeSection: tab.kind,
        };
      }
      return {
        tabs: nextTabs,
        activeTabId: tab.id,
        activeSection: tab.kind,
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
      return {
        tabs: nextTabs,
        activeTabId: nextActive,
        splitTabId: nextSplit === nextActive ? null : nextSplit,
        activeSection: activeObj ? activeObj.kind : 'hub',
      };
    }),

  closeOtherTabs: (id) =>
    set((state) => {
      const target = state.tabs.find((t) => t.id === id);
      if (!target) return state;
      return {
        tabs: [target],
        activeTabId: target.id,
        splitTabId: null,
        activeSection: target.kind,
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
      return {
        tabs: nextTabs,
        activeTabId: nextActive,
        splitTabId: nextSplit,
        activeSection: activeObj ? activeObj.kind : 'hub',
      };
    }),

  closeAllTabs: () =>
    set(() => ({
      tabs: [DEFAULT_HUB_TAB],
      activeTabId: DEFAULT_HUB_TAB.id,
      splitTabId: null,
      activeSection: 'hub',
    })),

  setActiveTab: (id) =>
    set((state) => {
      const tab = state.tabs.find((t) => t.id === id);
      return {
        activeTabId: id,
        activeSection: tab ? tab.kind : state.activeSection,
      };
    }),

  setSplitTab: (id) =>
    set((state) => ({
      splitTabId: id && id !== state.activeTabId ? id : null,
    })),

  sendToDevTool: (toolId, payload, split = true) => {
    const tab: WorkspaceTab = {
      id: 'tab-devtools',
      title: '开发小工具箱',
      kind: 'devtools',
      toolId,
      initialPayload: payload,
    };
    get().openTab(tab, split);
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
