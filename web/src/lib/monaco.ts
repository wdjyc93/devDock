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
    'editor.background': '#131317',
    'editorGutter.background': '#131317',
    'editor.lineHighlightBackground': '#1d1d2488',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#32323e99',
    'scrollbarSlider.hoverBackground': '#71717abb',
    'scrollbarSlider.activeBackground': '#71717a',
  },
});

monaco.editor.defineTheme('devdock-daylight', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editorGutter.background': '#ffffff',
    'editor.lineHighlightBackground': '#eceef288',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#c9d0dc99',
    'scrollbarSlider.hoverBackground': '#94a3b8bb',
    'scrollbarSlider.activeBackground': '#64748b',
  },
});

monaco.editor.defineTheme('devdock-graphite', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#23252a',
    'editorGutter.background': '#23252a',
    'editor.lineHighlightBackground': '#2b2e3599',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#3f434d99',
    'scrollbarSlider.hoverBackground': '#7b8290bb',
    'scrollbarSlider.activeBackground': '#7b8290',
  },
});

monaco.editor.defineTheme('devdock-aurora', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#101929',
    'editorGutter.background': '#101929',
    'editor.lineHighlightBackground': '#17233888',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#2b3d5e99',
    'scrollbarSlider.hoverBackground': '#647999bb',
    'scrollbarSlider.activeBackground': '#647999',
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
  automaticLayout: true,
};
