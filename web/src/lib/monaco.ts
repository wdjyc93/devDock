import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';

// Ensure 100% local offline Monaco execution without any external CDN dependency.
(self as unknown as { MonacoEnvironment?: { getWorker: () => Worker } }).MonacoEnvironment = {
  getWorker() {
    return new editorWorker();
  },
};

monaco.editor.defineTheme('devdock-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#12161d',
    'editorGutter.background': '#12161d',
    'editor.lineHighlightBackground': '#1c222d80',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#2e374899',
    'scrollbarSlider.hoverBackground': '#6c7788bb',
    'scrollbarSlider.activeBackground': '#6c7788',
  },
});

monaco.editor.defineTheme('devdock-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editorGutter.background': '#ffffff',
    'editor.lineHighlightBackground': '#f0f2f688',
    'editor.lineHighlightBorder': '#00000000',
    'scrollbarSlider.background': '#cdd4e099',
    'scrollbarSlider.hoverBackground': '#9aa4b2bb',
    'scrollbarSlider.activeBackground': '#6b7280',
  },
});

loader.config({ monaco });

export function getDevDockMonacoTheme(theme: 'dark' | 'light'): 'devdock-dark' | 'devdock-light' {
  return theme === 'dark' ? 'devdock-dark' : 'devdock-light';
}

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
