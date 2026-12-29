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

const DARK_SYNTAX_RULES: monaco.editor.ITokenThemeRule[] = [
  { token: 'comment', foreground: '5e728f', fontStyle: 'italic' },
  { token: 'keyword', foreground: '7aa2f7', fontStyle: 'bold' },
  { token: 'keyword.sql', foreground: '7aa2f7', fontStyle: 'bold' },
  { token: 'operator', foreground: '7dcfff' },
  { token: 'operator.sql', foreground: '7dcfff' },
  { token: 'predefined', foreground: '38bdf8' },
  { token: 'predefined.sql', foreground: '38bdf8' },
  { token: 'string', foreground: '7ee787' },
  { token: 'string.sql', foreground: '7ee787' },
  { token: 'string.key.json', foreground: '7dcfff' },
  { token: 'string.value.json', foreground: '9ece6a' },
  { token: 'number', foreground: 'f5b461' },
  { token: 'number.json', foreground: 'f5b461' },
  { token: 'type', foreground: 'bb9af7' },
  { token: 'identifier', foreground: 'd5e1f5' },
  { token: 'delimiter', foreground: '8ba0be' },
];

const LIGHT_SYNTAX_RULES: monaco.editor.ITokenThemeRule[] = [
  { token: 'comment', foreground: '7c8aa0', fontStyle: 'italic' },
  { token: 'keyword', foreground: '1d4ed8', fontStyle: 'bold' },
  { token: 'keyword.sql', foreground: '1d4ed8', fontStyle: 'bold' },
  { token: 'operator', foreground: '0369a1' },
  { token: 'predefined', foreground: '0284c7' },
  { token: 'string', foreground: '0f766e' },
  { token: 'string.key.json', foreground: '1d4ed8' },
  { token: 'string.value.json', foreground: '0f766e' },
  { token: 'number', foreground: 'b45309' },
  { token: 'type', foreground: '6d28d9' },
  { token: 'identifier', foreground: '1e293b' },
];

monaco.editor.defineTheme('devdock-telemetry', {
  base: 'vs-dark',
  inherit: true,
  rules: DARK_SYNTAX_RULES,
  colors: {
    'editor.background': '#101726',
    'editorGutter.background': '#101726',
    'editor.foreground': '#e6eefb',
    // Must stay 100% opaque: Monaco reuses editor.lineHighlightBackground as the
    // masking background of .inputarea.ime-input during CJK IME composition.
    'editor.lineHighlightBackground': '#151f33',
    'editor.lineHighlightBorder': '#38bdf818',
    'editor.selectionBackground': '#38bdf833',
    'editor.inactiveSelectionBackground': '#38bdf81f',
    'editorCursor.foreground': '#38bdf8',
    'editorLineNumber.foreground': '#4f6482',
    'editorLineNumber.activeForeground': '#9cc2f5',
    'editorBracketMatch.background': '#38bdf822',
    'editorBracketMatch.border': '#38bdf866',
    'scrollbarSlider.background': '#8fb6eb26',
    'scrollbarSlider.hoverBackground': '#8fb6eb40',
    'scrollbarSlider.activeBackground': '#38bdf899',
    'editorWidget.background': '#131d31',
    'editorWidget.border': '#8fb6eb30',
    'menu.background': '#131d31',
    'menu.foreground': '#eef4fc',
    'menu.border': '#8fb6eb30',
    'menu.selectionBackground': '#1e2e4d',
    'menu.selectionForeground': '#ffffff',
    'menu.separatorBackground': '#8fb6eb1c',
    'widget.shadow': '#02061288',
  },
});

monaco.editor.defineTheme('devdock-obsidian', {
  base: 'vs-dark',
  inherit: true,
  rules: DARK_SYNTAX_RULES,
  colors: {
    'editor.background': '#191e27',
    'editorGutter.background': '#191e27',
    'editor.lineHighlightBackground': '#1e242f',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#4c8dff33',
    'editorCursor.foreground': '#6aa0ff',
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
  rules: LIGHT_SYNTAX_RULES,
  colors: {
    'editor.background': '#ffffff',
    'editorGutter.background': '#ffffff',
    'editor.lineHighlightBackground': '#f4f6fa',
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
  rules: DARK_SYNTAX_RULES,
  colors: {
    'editor.background': '#2f343c',
    'editorGutter.background': '#2f343c',
    'editor.lineHighlightBackground': '#353b44',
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
  rules: DARK_SYNTAX_RULES,
  colors: {
    'editor.background': '#142035',
    'editorGutter.background': '#142035',
    'editor.lineHighlightBackground': '#19273f',
    'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#38bdf8',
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
const attachedContextMenuEditors = new WeakSet<monaco.editor.ICodeEditor>();

function attachMonacoContextMenu(editor: monaco.editor.ICodeEditor): void {
  if (attachedContextMenuEditors.has(editor)) return;
  const dom = editor.getDomNode();
  if (!dom) return;

  attachedContextMenuEditors.add(editor);

  const openCustomContextMenu = (x: number, y: number) => {
    const sel = editor.getSelection();
    const hasSelection = Boolean(sel && !sel.isEmpty());
    if (!hasSelection) {
      const target = editor.getTargetAtClientPoint(x, y);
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
          x,
          y,
          editor,
          readOnly,
          hasSelection,
          extraItems,
        },
      })
    );
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openCustomContextMenu(e.clientX, e.clientY);
  };

  // Use capture phase so Monaco internal DOM nodes cannot stop propagation
  // before we suppress the WKWebView native menu and open DevDock's menu.
  dom.addEventListener('contextmenu', onContextMenu, true);

  const contextDisposable = editor.onContextMenu((ev) => {
    ev.event.preventDefault();
    ev.event.stopPropagation();
  });

  editor.onDidDispose(() => {
    dom.removeEventListener('contextmenu', onContextMenu, true);
    contextDisposable.dispose();
    attachedContextMenuEditors.delete(editor);
    extraMenuProviders.delete(editor);
  });
}

export function registerMonacoContextMenu(
  editor: monaco.editor.ICodeEditor,
  provider: () => MonacoExtraMenuItem[]
): void {
  extraMenuProviders.set(editor, provider);
  attachMonacoContextMenu(editor);
}

monaco.editor.onDidCreateEditor((editor) => {
  attachMonacoContextMenu(editor);
  if (!editor.getDomNode()) {
    queueMicrotask(() => attachMonacoContextMenu(editor));
  }
});

/** Shared clean Monaco options tuned for silky 60/120fps scrolling and zero visual clutter. */
export const DEVDOCK_MONACO_BASE_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  contextmenu: false,
  minimap: { enabled: false },
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  smoothScrolling: true,
  cursorSmoothCaretAnimation: 'on',
  scrollPredominantAxis: true,
  fastScrollSensitivity: 5,
  renderLineHighlight: 'line',
  scrollbar: {
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8,
    useShadows: false,
    alwaysConsumeMouseWheel: false,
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
