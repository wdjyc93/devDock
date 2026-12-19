import { create } from 'zustand';
import type { PrimarySection, WorkspaceTab } from '@/types';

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

interface WorkspaceState {
  theme: 'dark' | 'light';
  activeProjectId: string;
  activeEnvId: string;
  activeSection: PrimarySection;
  sidebarOpen: boolean;
  commandPaletteOpen: boolean;
  newConnectionModalOpen: boolean;
  editingConnectionId: string | null;

  tabs: WorkspaceTab[];
  activeTabId: string;
  splitTabId: string | null; // optional right-hand split pane tab

  toasts: ToastItem[];
  confirmState: ConfirmState | null;

  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  setActiveProject: (projectId: string) => void;
  setActiveEnv: (envId: string) => void;
  setActiveSection: (section: PrimarySection) => void;
  toggleSidebar: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  openNewConnectionModal: (editId?: string | null) => void;
  closeNewConnectionModal: () => void;

  openTab: (tab: WorkspaceTab, openInSplit?: boolean) => void;
  closeTab: (id: string) => void;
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
  theme: 'dark',
  activeProjectId: '',
  activeEnvId: '',
  activeSection: 'hub',
  sidebarOpen: true,
  commandPaletteOpen: false,
  newConnectionModalOpen: false,
  editingConnectionId: null,

  tabs: [DEFAULT_HUB_TAB],
  activeTabId: DEFAULT_HUB_TAB.id,
  splitTabId: null,
  toasts: [],
  confirmState: null,

  setTheme: (theme) => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    set({ theme });
  },

  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', next === 'dark');
    set({ theme: next });
  },

  setActiveProject: (projectId) => set({ activeProjectId: projectId }),
  setActiveEnv: (envId) => set({ activeEnvId: envId }),
  setActiveSection: (section) => set({ activeSection: section }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  openNewConnectionModal: (editId = null) =>
    set({ newConnectionModalOpen: true, editingConnectionId: editId }),
  closeNewConnectionModal: () =>
    set({ newConnectionModalOpen: false, editingConnectionId: null }),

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
      const nextTabs = state.tabs.filter((t) => t.id !== id);
      if (nextTabs.length === 0) {
        return {
          tabs: [DEFAULT_HUB_TAB],
          activeTabId: DEFAULT_HUB_TAB.id,
          splitTabId: null,
          activeSection: 'hub',
        };
      }
      const nextActive =
        state.activeTabId === id ? nextTabs[nextTabs.length - 1].id : state.activeTabId;
      const nextSplit =
        state.splitTabId === id || state.splitTabId === nextActive ? null : state.splitTabId;
      return {
        tabs: nextTabs,
        activeTabId: nextActive,
        splitTabId: nextSplit,
      };
    }),

  setActiveTab: (id) =>
    set((state) => {
      const found = state.tabs.find((t) => t.id === id);
      const nextSplit = state.splitTabId === id ? null : state.splitTabId;
      return {
        activeTabId: id,
        splitTabId: nextSplit,
        activeSection: found ? found.kind : state.activeSection,
      };
    }),

  setSplitTab: (id) =>
    set((state) => ({
      splitTabId: id === state.activeTabId ? null : id,
    })),

  sendToDevTool: (toolId, payload, split = true) => {
    const tabId = `tab-devtools-${toolId}`;
    const titleMap: Record<string, string> = {
      json: 'JSON 格式化',
      jwt: 'JWT 解析',
      timestamp: '时间戳转换',
      diff: '文本 Diff',
      base64: 'Base64 / URL',
    };
    get().openTab(
      {
        id: tabId,
        title: titleMap[toolId] || '开发小工具箱',
        kind: 'devtools',
        toolId,
        initialPayload: payload,
      },
      split
    );
  },

  pushToast: (toast) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4200);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  confirmAction: (options) =>
    new Promise<boolean>((resolve) => {
      const prev = get().confirmState;
      if (prev) prev.resolve(false);
      set({ confirmState: { ...options, resolve } });
    }),

  resolveConfirm: (ok) => {
    const current = get().confirmState;
    if (current) {
      set({ confirmState: null });
      current.resolve(ok);
    }
  },
}));
