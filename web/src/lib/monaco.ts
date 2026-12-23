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

/** Shared clean Monaco options removing the right-edge overview ruler gutter and border. */
export const DEVDOCK_MONACO_BASE_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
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
