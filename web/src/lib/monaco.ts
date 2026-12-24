import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import {
  getDevDockMonacoTheme,
  registerMonacoThemeSync,
  type DevDockThemePreset,
} from './monacoTheme';

export { getDevDockMonacoTheme, syncDevDockMonacoTheme, type DevDockThemePreset } from './monacoTheme';

// Ensure 100% local offline Monaco execution without any external CDN dependency.
(self as unknown as { MonacoEnvironment?: { getWorker: () => Worker } }).MonacoEnvironment = {
  getWorker() {
    return new editorWorker();
  },
};

monaco.editor.defineTheme('devdock-obsidian', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#191e27',
    'editorGutter.background': '#191e27',
    'editor.lineHighlightBackground': '#212733aa',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#ffffff24',
    'scrollbarSlider.hoverBackground': '#ffffff38',
    'scrollbarSlider.activeBackground': '#8490a3',
    'editorWidget.background': '#1d222c',
    'editorWidget.border': '#ffffff24',
    'menu.background': '#1d222c',
    'menu.foreground': '#eef2f7',
    'menu.border': '#ffffff24',
    'menu.selectionBackground': '#28303f',
    'menu.selectionForeground': '#ffffff',
    'menu.separatorBackground': '#ffffff18',
    'widget.shadow': '#00000066',
  },
});

monaco.editor.defineTheme('devdock-daylight', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editorGutter.background': '#ffffff',
    'editor.lineHighlightBackground': '#eff2f7aa',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#0f172a26',
    'scrollbarSlider.hoverBackground': '#0f172a3d',
    'scrollbarSlider.activeBackground': '#5c6a80',
    'editorWidget.background': '#ffffff',
    'editorWidget.border': '#0f172a24',
    'menu.background': '#ffffff',
    'menu.foreground': '#111827',
    'menu.border': '#0f172a26',
    'menu.selectionBackground': '#e5e9f1',
    'menu.selectionForeground': '#111827',
    'menu.separatorBackground': '#0f172a14',
    'widget.shadow': '#0f172a29',
  },
});

monaco.editor.defineTheme('devdock-graphite', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#2f343c',
    'editorGutter.background': '#2f343c',
    'editor.lineHighlightBackground': '#383e48aa',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#ffffff24',
    'scrollbarSlider.hoverBackground': '#ffffff3a',
    'scrollbarSlider.activeBackground': '#8c95a4',
    'editorWidget.background': '#323841',
    'editorWidget.border': '#ffffff26',
    'menu.background': '#323841',
    'menu.foreground': '#eceff4',
    'menu.border': '#ffffff26',
    'menu.selectionBackground': '#414854',
    'menu.selectionForeground': '#ffffff',
    'menu.separatorBackground': '#ffffff1a',
    'widget.shadow': '#00000059',
  },
});

monaco.editor.defineTheme('devdock-aurora', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#142035',
    'editorGutter.background': '#142035',
    'editor.lineHighlightBackground': '#1b2a44aa',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#94b8eb2b',
    'scrollbarSlider.hoverBackground': '#94b8eb44',
    'scrollbarSlider.activeBackground': '#768ead',
    'editorWidget.background': '#162338',
    'editorWidget.border': '#94b8eb33',
    'menu.background': '#162338',
    'menu.foreground': '#eaf1fb',
    'menu.border': '#94b8eb33',
    'menu.selectionBackground': '#223554',
    'menu.selectionForeground': '#ffffff',
    'menu.separatorBackground': '#94b8eb1f',
    'widget.shadow': '#02081475',
  },
});

loader.config({ monaco });

registerMonacoThemeSync((theme: 'dark' | 'light', preset?: DevDockThemePreset) => {
  try {
    monaco.editor.setTheme(getDevDockMonacoTheme(theme, preset));
  } catch {
    // ignore before monaco is ready
  }
});

export interface MonacoExtraMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  icon?: 'play' | 'explain' | 'format' | 'ai';
  disabled?: boolean;
  run: () => void;
}

export interface MonacoContextMenuDetail {
  x: number;
  y: number;
  editor: monaco.editor.ICodeEditor;
  readOnly: boolean;
  hasSelection: boolean;
  extraItems: MonacoExtraMenuItem[];
}

export const DEVDOCK_MONACO_CONTEXT_EVENT = 'devdock:monaco-contextmenu';

const extraMenuProviders = new WeakMap<monaco.editor.ICodeEditor, () => MonacoExtraMenuItem[]>();

export function registerMonacoContextMenu(
  editor: monaco.editor.ICodeEditor,
  provider: () => MonacoExtraMenuItem[]
): void {
  extraMenuProviders.set(editor, provider);
}

monaco.editor.onDidCreateEditor((editor) => {
  const dom = editor.getDomNode();
  if (!dom) return;

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const sel = editor.getSelection();
    const hasSelection = Boolean(sel && !sel.isEmpty());
    if (!hasSelection) {
      const target = editor.getTargetAtClientPoint(e.clientX, e.clientY);
      if (target?.position) {
        editor.setPosition(target.position);
      }
    }

    const readOnly = editor.getOption(monaco.editor.EditorOption.readOnly);
    const extraProvider = extraMenuProviders.get(editor);
    const extraItems = extraProvider ? extraProvider() : [];

    window.dispatchEvent(
      new CustomEvent<MonacoContextMenuDetail>(DEVDOCK_MONACO_CONTEXT_EVENT, {
        detail: {
          x: e.clientX,
          y: e.clientY,
          editor,
          readOnly,
          hasSelection,
          extraItems,
        },
      })
    );
  };

  dom.addEventListener('contextmenu', onContextMenu);
  editor.onDidDispose(() => {
    dom.removeEventListener('contextmenu', onContextMenu);
    extraMenuProviders.delete(editor);
  });
});

/** Shared clean Monaco options removing the right-edge overview ruler gutter and border. */
export const DEVDOCK_MONACO_BASE_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  contextmenu: false,
  minimap: { enabled: false },
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  scrollbar: {
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8,
    useShadows: false,
  },
  scrollBeyondLastLine: false,
  stickyScroll: {
    enabled: false,
  },
  unicodeHighlight: {
    ambiguousCharacters: false,
    invisibleCharacters: false,
  },
  automaticLayout: true,
};
