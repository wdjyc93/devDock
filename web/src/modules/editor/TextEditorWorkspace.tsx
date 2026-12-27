import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { DEVDOCK_MONACO_BASE_OPTIONS, getDevDockMonacoTheme } from '@/lib/monaco';
import {
  ArrowDownAZ,
  Braces,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FilePlus2,
  FolderOpen,
  GitCompare,
  ListFilter,
  PanelLeft,
  Plus,
  Save,
  Search,
  Sparkles,
  WrapText,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatShortcut, IS_MAC } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';
import type { LocalFSEntry } from '@/types';
import { FileExplorer } from './FileExplorer';
import { FileTypeIcon } from './FileTypeIcon';

interface EditorDocument {
  id: string;
  title: string;
  language: string;
  content: string;
  updatedAt: number;
  filePath?: string;
  savedContent?: string;
  isImage?: boolean;
  isPDF?: boolean;
  isBinary?: boolean;
  fileSize?: number;
}

function formatDocSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const STORAGE_KEY = 'devdock.editor.docs.v1';
const MAX_LOCAL_TEXT_BYTES = 30 * 1024 * 1024;
const MAX_LOCALSTORAGE_FILE_CHARS = 200_000;
const EXPLORER_ROOT_KEY = 'devdock.editor.workspaceRoot.v1';
const EXPLORER_OPEN_KEY = 'devdock.editor.explorerOpen.v1';
const EXPLORER_WIDTH_KEY = 'devdock.editor.explorerWidth.v1';
const DEFAULT_EXPLORER_WIDTH = 240;

function readSavedExplorerOpen(): boolean {
  try {
    const raw = localStorage.getItem(EXPLORER_OPEN_KEY);
    if (raw !== null) return raw !== 'false';
  } catch {
    // ignore
  }
  return true;
}

function readSavedExplorerWidth(): number {
  try {
    const raw = Number(localStorage.getItem(EXPLORER_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 180 && raw <= 440) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_EXPLORER_WIDTH;
}

function readSavedExplorerRoot(): string {
  try {
    return localStorage.getItem(EXPLORER_ROOT_KEY) || '';
  } catch {
    return '';
  }
}

const LANGUAGES = [
  { id: 'plaintext', label: '纯文本', ext: 'txt' },
  { id: 'markdown', label: 'Markdown', ext: 'md' },
  { id: 'json', label: 'JSON', ext: 'json' },
  { id: 'yaml', label: 'YAML', ext: 'yaml' },
  { id: 'sql', label: 'SQL', ext: 'sql' },
  { id: 'shell', label: 'Shell / Bash', ext: 'sh' },
  { id: 'javascript', label: 'JavaScript', ext: 'js' },
  { id: 'typescript', label: 'TypeScript', ext: 'ts' },
  { id: 'python', label: 'Python', ext: 'py' },
  { id: 'go', label: 'Go', ext: 'go' },
  { id: 'ini', label: 'INI / Conf / Env', ext: 'conf' },
  { id: 'xml', label: 'XML / HTML', ext: 'xml' },
  { id: 'css', label: 'CSS', ext: 'css' },
];

function detectLangFromFilename(name: string): string {
  const lower = name.toLowerCase();
  const ext = lower.includes('.') ? lower.split('.').pop() || '' : '';
  const map: Record<string, string> = {
    txt: 'plaintext',
    log: 'plaintext',
    md: 'markdown',
    markdown: 'markdown',
    json: 'json',
    yml: 'yaml',
    yaml: 'yaml',
    sql: 'sql',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    js: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    py: 'python',
    go: 'go',
    ini: 'ini',
    conf: 'ini',
    cnf: 'ini',
    env: 'ini',
    toml: 'ini',
    properties: 'ini',
    xml: 'xml',
    html: 'xml',
    htm: 'xml',
    css: 'css',
  };
  return map[ext] || 'plaintext';
}

function defaultDoc(): EditorDocument {
  return {
    id: `doc-${Date.now()}`,
    title: '草稿 1.md',
    language: 'markdown',
    content: '',
    updatedAt: Date.now(),
  };
}

function loadSavedDocs(): { docs: EditorDocument[]; activeId: string } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { docs?: EditorDocument[]; activeId?: string };
      if (Array.isArray(parsed.docs) && parsed.docs.length > 0) {
        const normalized = parsed.docs.map((d) =>
          d.filePath && d.savedContent === undefined
            ? { ...d, savedContent: d.content }
            : d
        );
        const activeId =
          parsed.activeId && normalized.some((d) => d.id === parsed.activeId)
            ? parsed.activeId
            : normalized[0].id;
        return { docs: normalized, activeId };
      }
    }
  } catch {
    // ignore
  }
  const first = defaultDoc();
  return { docs: [first], activeId: first.id };
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const seg = match[0];
    if (seg.startsWith('`') && seg.endsWith('`')) {
      tokens.push(
        <code
          key={keyIdx++}
          className="rounded bg-[var(--bg-panel)] px-1 py-0.5 font-mono-code text-[0.9em] text-[var(--accent)]"
        >
          {seg.slice(1, -1)}
        </code>
      );
    } else if (seg.startsWith('**') && seg.endsWith('**')) {
      tokens.push(
        <strong key={keyIdx++} className="font-semibold text-[var(--text-primary)]">
          {seg.slice(2, -2)}
        </strong>
      );
    } else if (seg.startsWith('*') && seg.endsWith('*')) {
      tokens.push(
        <em key={keyIdx++} className="italic">
          {seg.slice(1, -1)}
        </em>
      );
    } else if (seg.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(seg);
      if (m) {
        tokens.push(
          <a
            key={keyIdx++}
            href={m[2]}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--accent)] underline hover:opacity-80"
          >
            {m[1]}
          </a>
        );
      } else {
        tokens.push(seg);
      }
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function splitTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isMarkdownTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx].trim();
  return header.includes('|') && isMarkdownTableSeparator(lines[idx + 1]);
}

interface MarkdownPreviewProps {
  content: string;
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
}

const MarkdownPreview: React.FC<MarkdownPreviewProps> = React.memo(({ content, scrollRef, onScroll }) => {
  const blocks = useMemo(() => {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;
    let key = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith('```')) {
        const startLine = i + 1;
        const lang = trimmed.slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        const endLine = i < lines.length ? i + 1 : lines.length;
        if (i < lines.length) i++;
        out.push(
          <div
            key={key++}
            data-line-start={startLine}
            data-line-end={endLine}
            className="my-2 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
          >
            {lang && (
              <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1 font-mono-code text-[11px] text-[var(--text-muted)]">
                {lang}
              </div>
            )}
            <pre className="overflow-x-auto p-3 font-mono-code text-xs leading-relaxed text-[var(--text-primary)]">
              {codeLines.join('\n')}
            </pre>
          </div>
        );
        continue;
      }

      // Horizontal rule
      if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
        out.push(
          <hr
            key={key++}
            data-line-start={i + 1}
            data-line-end={i + 1}
            className="my-3 border-[var(--border-subtle)]"
          />
        );
        i++;
        continue;
      }

      // Headings
      const hMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        const level = hMatch[1].length;
        const sizes = ['text-lg', 'text-base', 'text-sm', 'text-xs', 'text-xs', 'text-xs'];
        out.push(
          <div
            key={key++}
            data-line-start={i + 1}
            data-line-end={i + 1}
            className={`mt-3 mb-1.5 font-semibold text-[var(--text-primary)] ${sizes[level - 1]}`}
          >
            {renderInlineMarkdown(hMatch[2])}
          </div>
        );
        i++;
        continue;
      }

      // GFM Table
      if (isMarkdownTableStart(lines, i)) {
        const headerLine = i + 1;
        const headers = splitTableRow(lines[i]);
        i += 2; // skip header & separator
        const rows: { lineNum: number; cells: string[] }[] = [];
        while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
          rows.push({ lineNum: i + 1, cells: splitTableRow(lines[i]) });
          i++;
        }
        out.push(
          <div
            key={key++}
            className="my-2 overflow-x-auto rounded-lg border border-[var(--border-subtle)]"
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                <tr data-line-start={headerLine} data-line-end={headerLine + 1}>
                  {headers.map((h, idx) => (
                    <th
                      key={idx}
                      className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-semibold"
                    >
                      {renderInlineMarkdown(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
                {rows.map((row) => (
                  <tr
                    key={row.lineNum}
                    data-line-start={row.lineNum}
                    data-line-end={row.lineNum}
                    className="hover:bg-[var(--bg-panel)]/40"
                  >
                    {headers.map((_, idx) => (
                      <td key={idx} className="px-3 py-1.5 align-top">
                        {renderInlineMarkdown(row.cells[idx] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const quoteLines: { lineNum: number; text: string }[] = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push({
            lineNum: i + 1,
            text: lines[i].trim().replace(/^>\s?/, ''),
          });
          i++;
        }
        out.push(
          <blockquote
            key={key++}
            className="my-2 border-l-2 border-[var(--accent)] bg-[var(--bg-panel)]/60 py-1.5 pl-3 pr-2 text-xs text-[var(--text-secondary)]"
          >
            {quoteLines.map((ql) => (
              <div
                key={ql.lineNum}
                data-line-start={ql.lineNum}
                data-line-end={ql.lineNum}
              >
                {ql.text ? renderInlineMarkdown(ql.text) : <br />}
              </div>
            ))}
          </blockquote>
        );
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        const items: { lineNum: number; text: string }[] = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          items.push({
            lineNum: i + 1,
            text: lines[i].trim().replace(/^[-*+]\s+/, ''),
          });
          i++;
        }
        out.push(
          <ul key={key++} className="my-1.5 list-disc space-y-1 pl-5 text-xs text-[var(--text-secondary)]">
            {items.map((it) => (
              <li key={it.lineNum} data-line-start={it.lineNum} data-line-end={it.lineNum}>
                {renderInlineMarkdown(it.text)}
              </li>
            ))}
          </ul>
        );
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: { lineNum: number; text: string }[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push({
            lineNum: i + 1,
            text: lines[i].trim().replace(/^\d+\.\s+/, ''),
          });
          i++;
        }
        out.push(
          <ol key={key++} className="my-1.5 list-decimal space-y-1 pl-5 text-xs text-[var(--text-secondary)]">
            {items.map((it) => (
              <li key={it.lineNum} data-line-start={it.lineNum} data-line-end={it.lineNum}>
                {renderInlineMarkdown(it.text)}
              </li>
            ))}
          </ol>
        );
        continue;
      }

      // Paragraph
      const startLine = i + 1;
      const paraLines: string[] = [line];
      i++;
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !lines[i].trim().startsWith('#') &&
        !lines[i].trim().startsWith('```') &&
        !lines[i].trim().startsWith('>') &&
        !/^(-{3,}|\*{3,})$/.test(lines[i].trim()) &&
        !/^[-*+]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim()) &&
        !isMarkdownTableStart(lines, i)
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      const endLine = i;
      out.push(
        <p
          key={key++}
          data-line-start={startLine}
          data-line-end={endLine}
          className="my-1.5 text-xs leading-relaxed text-[var(--text-secondary)]"
        >
          {renderInlineMarkdown(paraLines.join(' '))}
        </p>
      );
    }
    return out;
  }, [content]);

  if (!content.trim()) {
    return (
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="flex h-full items-center justify-center overflow-y-auto text-xs text-[var(--text-muted)]"
      >
        左侧输入 Markdown 内容，此处实时预览渲染效果
      </div>
    );
  }
  return (
    <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto p-5">
      {blocks}
    </div>
  );
});
MarkdownPreview.displayName = 'MarkdownPreview';

interface PreviewScrollAnchor {
  lineStart: number;
  lineEnd: number;
  top: number;
  height: number;
}

const previewAnchorsCache = new WeakMap<
  HTMLDivElement,
  { scrollHeight: number; clientWidth: number; anchors: PreviewScrollAnchor[] }
>();

function collectPreviewAnchors(container: HTMLDivElement): PreviewScrollAnchor[] {
  const scrollHeight = container.scrollHeight;
  const clientWidth = container.clientWidth;
  const cached = previewAnchorsCache.get(container);
  if (cached && cached.scrollHeight === scrollHeight && cached.clientWidth === clientWidth) {
    return cached.anchors;
  }
  const containerRect = container.getBoundingClientRect();
  const scrollTop = container.scrollTop;
  const anchors: PreviewScrollAnchor[] = [];
  container.querySelectorAll<HTMLElement>('[data-line-start]').forEach((el) => {
    const lineStart = Number(el.dataset.lineStart);
    const lineEnd = Number(el.dataset.lineEnd || lineStart);
    if (!Number.isFinite(lineStart)) return;
    const rect = el.getBoundingClientRect();
    anchors.push({
      lineStart,
      lineEnd: Number.isFinite(lineEnd) ? lineEnd : lineStart,
      top: rect.top - containerRect.top + scrollTop,
      height: rect.height,
    });
  });
  previewAnchorsCache.set(container, { scrollHeight, clientWidth, anchors });
  return anchors;
}

const PREVIEW_SYNC_TOP_OFFSET = 16;

function computePreviewScrollTopForLine(
  container: HTMLDivElement,
  lineFloat: number,
  totalLines: number
): number {
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  if (maxScroll <= 0 || lineFloat <= 1) return 0;
  if (lineFloat >= totalLines + 0.99) return maxScroll;

  const anchors = collectPreviewAnchors(container);
  if (anchors.length === 0) {
    const ratio = (lineFloat - 1) / Math.max(1, totalLines);
    return Math.max(0, Math.min(maxScroll, ratio * maxScroll));
  }

  const first = anchors[0];
  let rawTop = 0;
  if (lineFloat < first.lineStart) {
    const t = Math.max(0, Math.min(1, (lineFloat - 1) / Math.max(1, first.lineStart - 1)));
    rawTop = t * first.top;
  } else {
    let matched = false;
    for (let idx = 0; idx < anchors.length; idx++) {
      const curr = anchors[idx];
      if (lineFloat <= curr.lineEnd + 1) {
        const span = Math.max(1, curr.lineEnd - curr.lineStart + 1);
        const t = Math.max(0, Math.min(1, (lineFloat - curr.lineStart) / span));
        rawTop = curr.top + t * curr.height;
        matched = true;
        break;
      }
      const next = anchors[idx + 1];
      if (next && lineFloat < next.lineStart) {
        const currBottom = curr.top + curr.height;
        const lineGap = Math.max(1, next.lineStart - (curr.lineEnd + 1));
        const t = Math.max(0, Math.min(1, (lineFloat - (curr.lineEnd + 1)) / lineGap));
        rawTop = currBottom + t * Math.max(0, next.top - currBottom);
        matched = true;
        break;
      }
    }
    if (!matched) {
      const last = anchors[anchors.length - 1];
      const lastBottom = last.top + last.height;
      const tailLines = Math.max(1, totalLines + 1 - (last.lineEnd + 1));
      const t = Math.max(0, Math.min(1, (lineFloat - (last.lineEnd + 1)) / tailLines));
      rawTop = lastBottom + t * Math.max(0, maxScroll + PREVIEW_SYNC_TOP_OFFSET - lastBottom);
    }
  }

  return Math.max(0, Math.min(maxScroll, rawTop - PREVIEW_SYNC_TOP_OFFSET));
}

function computeLineForPreviewScrollTop(
  container: HTMLDivElement,
  totalLines: number
): number {
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const scrollTop = container.scrollTop;
  if (scrollTop <= 2) return 1;
  if (maxScroll > 0 && scrollTop >= maxScroll - 2) return totalLines + 1;

  const anchors = collectPreviewAnchors(container);
  if (anchors.length === 0) {
    const ratio = maxScroll > 0 ? scrollTop / maxScroll : 0;
    return 1 + ratio * Math.max(1, totalLines);
  }

  const probeY = scrollTop + PREVIEW_SYNC_TOP_OFFSET;
  const first = anchors[0];
  if (probeY <= first.top) {
    const t = Math.max(0, Math.min(1, probeY / Math.max(1, first.top)));
    return 1 + t * Math.max(0, first.lineStart - 1);
  }

  for (let idx = 0; idx < anchors.length; idx++) {
    const curr = anchors[idx];
    const currBottom = curr.top + curr.height;
    if (probeY <= currBottom) {
      const t = Math.max(0, Math.min(1, (probeY - curr.top) / Math.max(1, curr.height)));
      return curr.lineStart + t * (curr.lineEnd - curr.lineStart + 1);
    }
    const next = anchors[idx + 1];
    if (next && probeY < next.top) {
      const gap = Math.max(1, next.top - currBottom);
      const t = Math.max(0, Math.min(1, (probeY - currBottom) / gap));
      return curr.lineEnd + 1 + t * Math.max(0, next.lineStart - (curr.lineEnd + 1));
    }
  }

  const last = anchors[anchors.length - 1];
  const lastBottom = last.top + last.height;
  const tailHeight = Math.max(1, maxScroll + PREVIEW_SYNC_TOP_OFFSET - lastBottom);
  const t = Math.max(0, Math.min(1, (probeY - lastBottom) / tailHeight));
  return last.lineEnd + 1 + t * Math.max(0, totalLines + 1 - (last.lineEnd + 1));
}

function getEditorTopLineFloat(
  editor: Monaco.editor.IStandaloneCodeEditor,
  totalLines: number
): number {
  const scrollTop = editor.getScrollTop();
  const layout = editor.getLayoutInfo();
  const scrollHeight = editor.getScrollHeight();
  if (scrollTop <= 2) return 1;
  if (scrollTop + layout.height >= scrollHeight - 2) return totalLines + 1;

  const visibleRanges = editor.getVisibleRanges();
  let line = visibleRanges[0]?.startLineNumber ?? 1;
  line = Math.max(1, Math.min(totalLines, line));
  while (line > 1 && editor.getTopForLineNumber(line) > scrollTop) {
    line--;
  }
  while (line < totalLines && editor.getTopForLineNumber(line + 1) <= scrollTop) {
    line++;
  }

  const lineTop = editor.getTopForLineNumber(line);
  const nextTop =
    line < totalLines ? editor.getTopForLineNumber(line + 1) : Math.max(lineTop + 1, scrollHeight);
  const span = Math.max(1, nextTop - lineTop);
  const frac = Math.max(0, Math.min(1, (scrollTop - lineTop) / span));
  return line + frac;
}

function computeEditorScrollTopForLine(
  editor: Monaco.editor.IStandaloneCodeEditor,
  lineFloat: number,
  totalLines: number
): number {
  const layout = editor.getLayoutInfo();
  const maxScroll = Math.max(0, editor.getScrollHeight() - layout.height);
  if (maxScroll <= 0 || lineFloat <= 1) return 0;
  if (lineFloat >= totalLines + 0.99) return maxScroll;

  const baseLine = Math.max(1, Math.min(totalLines, Math.floor(lineFloat)));
  const frac = Math.max(0, Math.min(1, lineFloat - baseLine));
  const lineTop = editor.getTopForLineNumber(baseLine);
  const nextTop =
    baseLine < totalLines
      ? editor.getTopForLineNumber(baseLine + 1)
      : Math.max(lineTop + 1, editor.getScrollHeight());
  const rawTop = lineTop + frac * Math.max(0, nextTop - lineTop);
  return Math.max(0, Math.min(maxScroll, rawTop - 10));
}

export const TextEditorWorkspace: React.FC = () => {
  const {
    theme,
    settings,
    activeTabId,
    pushToast,
    sendToDevTool,
    confirmAction,
    pendingEditorFiles,
    clearPendingEditorFiles,
    setAIContext,
    openAIDrawer,
  } = useWorkspaceStore();

  const initial = useMemo(() => loadSavedDocs(), []);
  const [docs, setDocs] = useState<EditorDocument[]>(initial.docs);
  const docsRef = useRef<EditorDocument[]>(docs);
  docsRef.current = docs;
  const [activeDocId, setActiveDocId] = useState<string>(initial.activeId);
  const [wordWrap, setWordWrap] = useState<boolean>(settings.sqlWordWrap);
  const [mdMode, setMdMode] = useState<'edit' | 'split' | 'preview'>('edit');
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [dragOver, setDragOver] = useState(false);

  // Left File Explorer sidebar state
  const [explorerOpen, setExplorerOpen] = useState<boolean>(() => readSavedExplorerOpen());
  const [explorerWidth, setExplorerWidth] = useState<number>(() => readSavedExplorerWidth());
  const [workspaceRoot, setWorkspaceRoot] = useState<string>(() => readSavedExplorerRoot());
  const [explorerRefreshSignal, setExplorerRefreshSignal] = useState(0);
  const [resizingExplorer, setResizingExplorer] = useState(false);
  const [savingFile, setSavingFile] = useState(false);

  // Rename state
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // Context menu for document tabs
  const [tabCtxMenu, setTabCtxMenu] = useState<{
    docId: string;
    x: number;
    y: number;
  } | null>(null);
  const tabCtxRef = useRef<HTMLDivElement | null>(null);

  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const isApplyingEditorScrollRef = useRef(false);
  const ignoreEditorScrollUntilRef = useRef(0);
  const expectedEditorTopRef = useRef<number | null>(null);
  const ignorePreviewScrollUntilRef = useRef(0);
  const expectedPreviewTopRef = useRef<number | null>(null);
  const syncEditorToPreviewRef = useRef<() => void>(() => {});

  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeDocId) || docs[0],
    [docs, activeDocId]
  );

  const isDocDirty = useCallback((doc: EditorDocument) => {
    if (!doc.filePath || doc.isImage || doc.isPDF || doc.isBinary) return false;
    return doc.content !== (doc.savedContent ?? '');
  }, []);

  const dirtyFilePaths = useMemo(() => {
    const set = new Set<string>();
    for (const d of docs) {
      if (d.filePath && isDocDirty(d)) {
        set.add(d.filePath);
      }
    }
    return set;
  }, [docs, isDocDirty]);

  useEffect(() => {
    try {
      localStorage.setItem(EXPLORER_OPEN_KEY, String(explorerOpen));
    } catch {
      // ignore
    }
  }, [explorerOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(EXPLORER_WIDTH_KEY, String(explorerWidth));
    } catch {
      // ignore
    }
  }, [explorerWidth]);

  useEffect(() => {
    try {
      localStorage.setItem(EXPLORER_ROOT_KEY, workspaceRoot);
    } catch {
      // ignore
    }
  }, [workspaceRoot]);

  const handleExplorerResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = explorerWidth;
    setResizingExplorer(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(180, Math.min(440, startW + (ev.clientX - startX)));
      setExplorerWidth(next);
    };
    const onUp = () => {
      setResizingExplorer(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const latestDocsRef = useRef({ docs, activeId: activeDoc.id });
  latestDocsRef.current = { docs, activeId: activeDoc.id };

  const persistDocs = useCallback(() => {
    try {
      const { docs: curDocs, activeId } = latestDocsRef.current;
      // Avoid exceeding browser localStorage quota with large disk-backed files
      const compactDocs = curDocs
        .filter((d) => !d.filePath || d.content.length <= MAX_LOCALSTORAGE_FILE_CHARS)
        .map((d) => {
          if (!d.filePath) return d;
          const { savedContent: _omit, ...rest } = d;
          return { ...rest, savedContent: d.content === d.savedContent ? undefined : d.savedContent };
        });
      if (compactDocs.length === 0) return;
      const nextActiveId = compactDocs.some((d) => d.id === activeId)
        ? activeId
        : compactDocs[0].id;
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ docs: compactDocs, activeId: nextActiveId }));
    } catch {
      // ignore
    }
  }, []);

  // Debounced auto-persist to localStorage to avoid synchronous JSON serialization on every keystroke
  useEffect(() => {
    const timer = window.setTimeout(persistDocs, 400);
    return () => window.clearTimeout(timer);
  }, [docs, activeDoc.id, persistDocs]);

  // Flush pending draft edits on unmount or window unload
  useEffect(() => {
    window.addEventListener('beforeunload', persistDocs);
    return () => {
      window.removeEventListener('beforeunload', persistDocs);
      persistDocs();
    };
  }, [persistDocs]);

  // Consume files opened from macOS Finder ("Open With DevDock")
  useEffect(() => {
    if (!pendingEditorFiles || pendingEditorFiles.length === 0) return;
    const incoming = [...pendingEditorFiles];
    clearPendingEditorFiles();

    setDocs((prev) => {
      const next = [...prev];
      let targetActiveId = activeDocId;
      for (const file of incoming) {
        const lang = detectLangFromFilename(file.name);
        const existingIdx = next.findIndex((d) => d.title === file.name && d.content === file.content);
        if (existingIdx >= 0) {
          targetActiveId = next[existingIdx].id;
          continue;
        }
        // Reuse single blank draft if untouched
        if (next.length === 1 && !next[0].content.trim() && next[0].title.startsWith('草稿')) {
          next[0] = {
            ...next[0],
            title: file.name,
            language: lang,
            content: file.content,
            updatedAt: Date.now(),
          };
          targetActiveId = next[0].id;
        } else {
          const newDoc: EditorDocument = {
            id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            title: file.name,
            language: lang,
            content: file.content,
            updatedAt: Date.now(),
          };
          next.push(newDoc);
          targetActiveId = newDoc.id;
        }
      }
      setActiveDocId(targetActiveId);
      return next;
    });
    if (incoming.some((f) => detectLangFromFilename(f.name) === 'markdown')) {
      setMdMode('split');
    }
    pushToast({
      kind: 'success',
      title: `${IS_MAC ? '已从访达打开' : '已打开本地文件'} ${incoming.map((f) => f.name).join('、')}`,
    });
  }, [pendingEditorFiles, clearPendingEditorFiles, activeDocId, pushToast]);

  // Dismiss tab context menu
  useEffect(() => {
    if (!tabCtxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (tabCtxRef.current && tabCtxRef.current.contains(e.target as Node)) return;
      setTabCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabCtxMenu(null);
    };
    const close = () => setTabCtxMenu(null);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [tabCtxMenu]);

  const updateActiveDoc = useCallback(
    (patch: Partial<EditorDocument>) => {
      setDocs((prev) =>
        prev.map((d) =>
          d.id === activeDoc.id ? { ...d, ...patch, updatedAt: Date.now() } : d
        )
      );
    },
    [activeDoc.id]
  );

  const buildEditorContextText = useCallback(
    (doc: EditorDocument, content: string, heading: string, maxChars: number) => {
      const lineCount = content ? content.split('\n').length : 0;
      const body = content.length > maxChars ? content.slice(0, maxChars) : content;
      let relLine = '';
      if (doc.filePath && workspaceRoot) {
        const normRoot = workspaceRoot.replace(/[\\/]+$/, '');
        const normPath = doc.filePath;
        if (normPath.startsWith(normRoot + '/') || normPath.startsWith(normRoot + '\\')) {
          relLine = `工作区相对路径: ${normPath.slice(normRoot.length + 1).replace(/\\/g, '/')}\n`;
        }
      }
      return `${doc.filePath ? `本地文件路径: ${doc.filePath}\n` : ''}${relLine}文档标题: ${doc.title}\n语言格式: ${doc.language}\n文档规模: ${lineCount} 行 · ${content.length} 字符\n${heading}:\n${body}`;
    },
    [workspaceRoot]
  );

  const editorAIContext = useMemo(
    () => ({
      source: 'editor' as const,
      bucketKey: `editor:${activeDoc.id}`,
      label: `编辑器 · ${activeDoc.title} (${activeDoc.language})`,
      text: buildEditorContextText(activeDoc, activeDoc.content, '内容', 12000),
      resolveFullText: () => {
        const live = docsRef.current.find((d) => d.id === activeDoc.id) ?? activeDoc;
        return buildEditorContextText(live, live.content, '内容', 4 * 1024 * 1024);
      },
      applyLabel: '插入文档',
      workspaceRoot: workspaceRoot || undefined,
    }),
    [activeDoc, workspaceRoot, buildEditorContextText]
  );

  const applyTextFromAI = useCallback(
    (code: string, mode: 'append' | 'replace' = 'append') => {
      const cleaned = mode === 'replace' ? code.replace(/\s+$/, '') : code.trim();
      if (!cleaned) return;
      const targetId = activeDoc.id;
      const existing = docsRef.current.find((d) => d.id === targetId);
      const targetTitle = existing?.title || activeDoc.title;
      const prevContent = existing?.content ?? '';
      const nextContent =
        mode === 'replace'
          ? cleaned
          : prevContent.trim()
            ? `${prevContent.replace(/\s+$/, '')}\n\n${cleaned}`
            : cleaned;
      setDocs((prev) =>
        prev.map((d) =>
          d.id === targetId
            ? {
                ...d,
                content: nextContent,
                updatedAt: Date.now(),
              }
            : d
        )
      );
      pushToast({
        kind: 'success',
        title: `${mode === 'replace' ? '已更新文档' : '已写入文档'}：${targetTitle}`,
      });
      return {
        docTitle: targetTitle,
        undo: () => {
          setDocs((prev) =>
            prev.map((d) =>
              d.id === targetId ? { ...d, content: prevContent, updatedAt: Date.now() } : d
            )
          );
          pushToast({ kind: 'info', title: `已撤销修改：${targetTitle}` });
        },
      };
    },
    [activeDoc.id, activeDoc.title, pushToast]
  );

  useEffect(() => {
    if (activeTabId === 'tab-editor') {
      setAIContext(editorAIContext, applyTextFromAI);
    }
  }, [activeTabId, editorAIContext, applyTextFromAI, setAIContext]);

  const handleAnalyzeWithAI = () => {
    const ed = editorRef.current;
    const model = ed?.getModel();
    const sel = ed?.getSelection();
    const selectedText =
      sel && model && !sel.isEmpty() ? model.getValueInRange(sel).trim() : '';
    const targetText = selectedText || activeDoc.content.trim();
    if (!targetText) {
      pushToast({ kind: 'info', title: '当前文档为空，请先输入或打开需要分析的文本' });
      return;
    }
    openAIDrawer({
      task: 'editor_analyze',
      context: {
        source: 'editor',
        bucketKey: `editor:${activeDoc.id}`,
        label: `编辑器 · ${activeDoc.title}${selectedText ? ' (选中片段)' : ''}`,
        text: buildEditorContextText(
          activeDoc,
          targetText,
          '待分析文本',
          4 * 1024 * 1024
        ),
        applyLabel: '插入文档',
        workspaceRoot: workspaceRoot || undefined,
      },
      prompt: '请分析以上文本/日志/配置的核心问题、关键异常点，并给出排查或改写建议。',
      autoSend: true,
    });
  };

  const createNewDoc = (title?: string, content = '', language?: string) => {
    const num =
      Math.max(
        0,
        ...docs.map((d) => {
          const m = /^草稿\s*(\d+)/.exec(d.title);
          return m ? Number(m[1]) : 0;
        }),
        docs.length
      ) + 1;
    const nextTitle = title || `草稿 ${num}.txt`;
    const nextLang = language || detectLangFromFilename(nextTitle);
    const doc: EditorDocument = {
      id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      title: nextTitle,
      language: nextLang,
      content,
      updatedAt: Date.now(),
    };
    setDocs((prev) => [...prev, doc]);
    setActiveDocId(doc.id);
    setTimeout(() => editorRef.current?.focus(), 20);
  };

  const closeDoc = async (id: string) => {
    const target = docs.find((d) => d.id === id);
    if (!target) return;
    const dirty = isDocDirty(target);
    const hasUnsavedDraft = !target.filePath && target.content.trim().length > 0;
    if (dirty || hasUnsavedDraft) {
      const ok = await confirmAction({
        title: target.filePath ? '关闭未保存的文件' : '关闭文本页签',
        description: target.filePath
          ? '该文件有未保存的本地修改，关闭后将丢弃未保存内容，确认关闭吗？'
          : '该草稿中包含内容，关闭后内容将被清除，确认关闭吗？',
        detail: target.title,
        confirmText: '确认关闭',
        danger: true,
      });
      if (!ok) return;
    }
    setDocs((prev) => {
      const remaining = prev.filter((d) => d.id !== id);
      if (remaining.length === 0) {
        const fresh = defaultDoc();
        setActiveDocId(fresh.id);
        return [fresh];
      }
      if (activeDoc.id === id) {
        setActiveDocId(remaining[remaining.length - 1].id);
      }
      return remaining;
    });
  };

  const closeOtherDocs = async (keepId: string) => {
    const othersUnsaved = docs.filter(
      (d) => d.id !== keepId && (isDocDirty(d) || (!d.filePath && d.content.trim().length > 0))
    );
    if (othersUnsaved.length > 0) {
      const ok = await confirmAction({
        title: '关闭其他文本页签',
        description: `还有 ${othersUnsaved.length} 个未保存的页签/草稿将被关闭，确认继续吗？`,
        confirmText: '关闭其他',
        danger: true,
      });
      if (!ok) return;
    }
    setDocs((prev) => prev.filter((d) => d.id === keepId));
    setActiveDocId(keepId);
  };

  const startRename = (doc: EditorDocument) => {
    setRenamingDocId(doc.id);
    setRenameValue(doc.title);
  };

  const commitRename = async () => {
    if (!renamingDocId) return;
    const targetDoc = docs.find((d) => d.id === renamingDocId);
    const nextName = renameValue.trim();
    setRenamingDocId(null);
    if (!targetDoc || !nextName || nextName === targetDoc.title) return;

    if (targetDoc.filePath && workspaceRoot) {
      try {
        const res = await api.fsRename(workspaceRoot, targetDoc.filePath, nextName);
        const autoLang = detectLangFromFilename(res.entry.name);
        setDocs((prev) =>
          prev.map((d) =>
            d.id === targetDoc.id
              ? {
                  ...d,
                  title: res.entry.name,
                  filePath: res.entry.path,
                  language: res.entry.name.includes('.') ? autoLang : d.language,
                  updatedAt: Date.now(),
                }
              : d
          )
        );
        setExplorerRefreshSignal((n) => n + 1);
      } catch (e) {
        pushToast({ kind: 'error', title: '重命名失败', detail: (e as Error).message });
      }
      return;
    }

    const autoLang = detectLangFromFilename(nextName);
    setDocs((prev) =>
      prev.map((d) =>
        d.id === targetDoc.id
          ? {
              ...d,
              title: nextName,
              language: nextName.includes('.') ? autoLang : d.language,
              updatedAt: Date.now(),
            }
          : d
      )
    );
  };

  const handleOpenExplorerFile = useCallback(
    async (entry: LocalFSEntry) => {
      if (entry.is_dir || !workspaceRoot) return;
      const existing = docsRef.current.find((d) => d.filePath === entry.path);
      if (existing) {
        setActiveDocId(existing.id);
        return;
      }
      try {
        const res = await api.fsReadFile(workspaceRoot, entry.path);
        const lang = detectLangFromFilename(res.name);
        const newDoc: EditorDocument = {
          id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          title: res.name,
          language: lang,
          content: res.content,
          savedContent: res.content,
          filePath: res.path,
          isImage: res.is_image,
          isPDF: Boolean(res.is_pdf),
          isBinary: res.is_binary,
          fileSize: res.size,
          updatedAt: Date.now(),
        };
        setDocs((prev) => {
          if (
            prev.length === 1 &&
            !prev[0].filePath &&
            !prev[0].content.trim() &&
            prev[0].title.startsWith('草稿')
          ) {
            setActiveDocId(newDoc.id);
            return [newDoc];
          }
          setActiveDocId(newDoc.id);
          return [...prev, newDoc];
        });
        if (!res.is_image && !res.is_pdf && !res.is_binary) {
          setTimeout(() => editorRef.current?.focus(), 20);
        }
      } catch (e) {
        pushToast({
          kind: 'error',
          title: `打开文件失败：${entry.name}`,
          detail: (e as Error).message,
        });
      }
    },
    [workspaceRoot, pushToast]
  );

  const handleSaveActiveFile = useCallback(async () => {
    const doc = docsRef.current.find((d) => d.id === activeDoc.id);
    if (!doc?.filePath || !workspaceRoot || doc.isImage || doc.isBinary) return;
    if (savingFile) return;
    setSavingFile(true);
    try {
      const res = await api.fsWriteFile(workspaceRoot, doc.filePath, doc.content);
      setDocs((prev) =>
        prev.map((d) =>
          d.id === doc.id
            ? { ...d, savedContent: doc.content, fileSize: res.size, updatedAt: Date.now() }
            : d
        )
      );
      pushToast({ kind: 'success', title: `已保存：${doc.title}` });
    } catch (e) {
      pushToast({ kind: 'error', title: `保存失败：${doc.title}`, detail: (e as Error).message });
    } finally {
      setSavingFile(false);
    }
  }, [activeDoc.id, workspaceRoot, savingFile, pushToast]);

  const handleExplorerRenamed = useCallback((oldPath: string, entry: LocalFSEntry) => {
    setDocs((prev) =>
      prev.map((d) => {
        if (!d.filePath) return d;
        if (d.filePath === oldPath) {
          return {
            ...d,
            title: entry.name,
            filePath: entry.path,
            language: entry.name.includes('.') ? detectLangFromFilename(entry.name) : d.language,
            updatedAt: Date.now(),
          };
        }
        const prefixSlash = oldPath.endsWith('/') || oldPath.endsWith('\\') ? oldPath : `${oldPath}/`;
        const prefixBack = oldPath.endsWith('/') || oldPath.endsWith('\\') ? oldPath : `${oldPath}\\`;
        if (d.filePath.startsWith(prefixSlash) || d.filePath.startsWith(prefixBack)) {
          const rest = d.filePath.slice(oldPath.length);
          return { ...d, filePath: `${entry.path}${rest}`, updatedAt: Date.now() };
        }
        return d;
      })
    );
  }, []);

  const handleExplorerDeleted = useCallback((deletedPath: string, isDir: boolean) => {
    setDocs((prev) => {
      const remaining = prev.filter((d) => {
        if (!d.filePath) return true;
        if (d.filePath === deletedPath) return false;
        if (isDir) {
          const normDel = deletedPath.replace(/[\\/]+$/, '');
          if (d.filePath.startsWith(normDel + '/') || d.filePath.startsWith(normDel + '\\')) {
            return false;
          }
        }
        return true;
      });
      if (remaining.length === 0) {
        const fresh = defaultDoc();
        setActiveDocId(fresh.id);
        return [fresh];
      }
      if (!remaining.some((d) => d.id === activeDoc.id)) {
        setActiveDocId(remaining[remaining.length - 1].id);
      }
      return remaining;
    });
  }, [activeDoc.id]);

  const handleCloseWorkspaceFolder = useCallback(async () => {
    const dirtyFiles = docsRef.current.filter((d) => isDocDirty(d));
    if (dirtyFiles.length > 0) {
      const ok = await confirmAction({
        title: '关闭当前文件夹',
        description: `有 ${dirtyFiles.length} 个文件存在未保存修改，关闭文件夹后将清除这些未保存编辑，确认继续吗？`,
        detail: dirtyFiles.map((d) => d.title).join('、'),
        confirmText: '确认关闭',
        danger: true,
      });
      if (!ok) return;
    }
    setDocs((prev) => {
      const draftsOnly = prev.filter((d) => !d.filePath);
      if (draftsOnly.length === 0) {
        const fresh = defaultDoc();
        setActiveDocId(fresh.id);
        return [fresh];
      }
      if (!draftsOnly.some((d) => d.id === activeDoc.id)) {
        setActiveDocId(draftsOnly[draftsOnly.length - 1].id);
      }
      return draftsOnly;
    });
    setWorkspaceRoot('');
  }, [activeDoc.id, confirmAction, isDocDirty]);

  const handleOpenLocalFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    for (const file of files) {
      if (file.size > MAX_LOCAL_TEXT_BYTES) {
        pushToast({
          kind: 'warning',
          title: `文件过大：${file.name}`,
          detail: '本地文本编辑器支持打开 30 MB 以内的文本文件',
        });
        continue;
      }
      try {
        const text = await file.text();
        const lang = detectLangFromFilename(file.name);
        // Reuse current tab if it is still empty
        if (docs.length === 1 && !activeDoc.content.trim() && activeDoc.title.startsWith('草稿')) {
          updateActiveDoc({ title: file.name, language: lang, content: text });
        } else {
          createNewDoc(file.name, text, lang);
        }
        pushToast({ kind: 'success', title: `已打开文件：${file.name}` });
      } catch (e) {
        pushToast({ kind: 'error', title: `读取失败：${file.name}`, detail: (e as Error).message });
      }
    }
  };

  const handleExportFile = async () => {
    const langMeta = LANGUAGES.find((l) => l.id === activeDoc.language);
    let filename = activeDoc.title.trim() || 'note';
    if (!filename.includes('.')) {
      filename = `${filename}.${langMeta?.ext || 'txt'}`;
    }

    // Use native File System Access picker when available (Chromium / Windows)
    const win = window as unknown as {
      showSaveFilePicker?: (opts?: { suggestedName?: string }) => Promise<{
        createWritable: () => Promise<{
          write: (data: string) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    };
    if (typeof win.showSaveFilePicker === 'function') {
      try {
        const handle = await win.showSaveFilePicker({ suggestedName: filename });
        const writable = await handle.createWritable();
        await writable.write(activeDoc.content);
        await writable.close();
        pushToast({ kind: 'success', title: `已保存文件：${filename}` });
        return;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
      }
    }

    // On macOS WKWebView this triggers NSSavePanel via WKDownload; on other browsers triggers Save As / download
    try {
      const res = await api.prepareTextExport({
        filename,
        content: activeDoc.content,
      });
      const a = document.createElement('a');
      a.href = res.download_url;
      a.download = res.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {
      pushToast({ kind: 'error', title: '导出失败', detail: (e as Error).message });
    }
  };

  const exportShortcutRef = useRef<() => void>(() => {});
  exportShortcutRef.current = () => {
    const cur = docsRef.current.find((d) => d.id === activeDoc.id);
    if (cur?.filePath && !cur.isImage && !cur.isBinary) {
      void handleSaveActiveFile();
    } else {
      void handleExportFile();
    }
  };

  useEffect(() => {
    if (activeTabId !== 'tab-editor') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        exportShortcutRef.current();
      } else if (key === 'b') {
        e.preventDefault();
        setExplorerOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId]);

  const triggerFindReplace = () => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.focus();
    ed.trigger('toolbar', 'editor.action.startFindReplaceAction', {});
  };

  const handleFormatJSON = () => {
    try {
      const parsed = JSON.parse(activeDoc.content);
      updateActiveDoc({
        content: JSON.stringify(parsed, null, 2),
        language: 'json',
      });
      pushToast({ kind: 'info', title: '已格式化 JSON' });
    } catch (e) {
      pushToast({ kind: 'warning', title: '当前内容不是合法 JSON', detail: (e as Error).message });
    }
  };

  const handleDedupeLines = () => {
    const lines = activeDoc.content.split(/\r?\n/);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const line of lines) {
      if (!seen.has(line)) {
        seen.add(line);
        out.push(line);
      }
    }
    updateActiveDoc({ content: out.join('\n') });
    pushToast({ kind: 'info', title: `已按行去重（保留 ${out.length} 行）` });
  };

  const handleSortLines = () => {
    const lines = activeDoc.content.split(/\r?\n/);
    lines.sort((a, b) => a.localeCompare(b, 'zh-CN'));
    updateActiveDoc({ content: lines.join('\n') });
    pushToast({ kind: 'info', title: '已按行升序排列' });
  };

  const handleRemoveBlankLines = () => {
    const out = activeDoc.content
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .join('\n');
    updateActiveDoc({ content: out });
    pushToast({ kind: 'info', title: '已移除空行' });
  };

  const lineCount = useMemo(
    () => (activeDoc.content === '' ? 1 : activeDoc.content.split(/\r?\n/).length),
    [activeDoc.content]
  );

  const isMarkdown = activeDoc.language === 'markdown';
  const isProseDoc = activeDoc.language === 'markdown' || activeDoc.language === 'plaintext';
  const editorScrollRafRef = useRef<number | null>(null);
  const previewScrollRafRef = useRef<number | null>(null);
  const cursorRafRef = useRef<number | null>(null);

  const editorOptions = useMemo<Monaco.editor.IStandaloneEditorConstructionOptions>(
    () => ({
      ...DEVDOCK_MONACO_BASE_OPTIONS,
      fontSize: settings.editorFontSize,
      fontFamily: settings.editorFontFamily,
      lineNumbers: settings.sqlLineNumbers ? 'on' : 'off',
      wordWrap: wordWrap ? 'on' : 'off',
      padding: { top: 10, bottom: 10 },
      renderWhitespace: 'selection',
      occurrencesHighlight: 'off',
      foldingHighlight: false,
      renderControlCharacters: false,
      matchBrackets: isProseDoc ? 'never' : 'near',
      guides: {
        indentation: !isProseDoc,
        bracketPairs: false,
      },
    }),
    [
      settings.editorFontSize,
      settings.editorFontFamily,
      settings.sqlLineNumbers,
      wordWrap,
      isProseDoc,
    ]
  );

  useEffect(() => {
    return () => {
      if (editorScrollRafRef.current !== null) cancelAnimationFrame(editorScrollRafRef.current);
      if (previewScrollRafRef.current !== null) cancelAnimationFrame(previewScrollRafRef.current);
      if (cursorRafRef.current !== null) cancelAnimationFrame(cursorRafRef.current);
    };
  }, []);

  const syncEditorToPreview = useCallback((force = false) => {
    if (!isMarkdown || mdMode !== 'split') return;
    if (!force && isApplyingEditorScrollRef.current) return;
    const editor = editorRef.current;
    const preview = previewScrollRef.current;
    if (!editor || !preview) return;
    if (
      !force &&
      performance.now() < ignoreEditorScrollUntilRef.current &&
      expectedEditorTopRef.current !== null &&
      Math.abs(editor.getScrollTop() - expectedEditorTopRef.current) <= 2
    ) {
      return;
    }

    const totalLines = editor.getModel()?.getLineCount() || lineCount;
    const topLine = getEditorTopLineFloat(editor, totalLines);
    const targetTop = computePreviewScrollTopForLine(preview, topLine, totalLines);
    if (Math.abs(preview.scrollTop - targetTop) < 0.5) return;

    expectedPreviewTopRef.current = targetTop;
    ignorePreviewScrollUntilRef.current = performance.now() + 140;
    preview.scrollTop = targetTop;
  }, [isMarkdown, mdMode, lineCount]);

  syncEditorToPreviewRef.current = syncEditorToPreview;

  const scheduleEditorToPreviewSync = useCallback(() => {
    if (!isMarkdown || mdMode !== 'split') return;
    if (editorScrollRafRef.current !== null) return;
    editorScrollRafRef.current = requestAnimationFrame(() => {
      editorScrollRafRef.current = null;
      syncEditorToPreviewRef.current();
    });
  }, [isMarkdown, mdMode]);
  const scheduleEditorToPreviewSyncRef = useRef(scheduleEditorToPreviewSync);
  scheduleEditorToPreviewSyncRef.current = scheduleEditorToPreviewSync;

  const handlePreviewScroll = useCallback(() => {
    if (!isMarkdown || mdMode !== 'split') return;
    if (previewScrollRafRef.current !== null) return;
    previewScrollRafRef.current = requestAnimationFrame(() => {
      previewScrollRafRef.current = null;
      const editor = editorRef.current;
      const preview = previewScrollRef.current;
      if (!editor || !preview) return;

      if (
        performance.now() < ignorePreviewScrollUntilRef.current &&
        expectedPreviewTopRef.current !== null &&
        Math.abs(preview.scrollTop - expectedPreviewTopRef.current) <= 2
      ) {
        return;
      }

      const totalLines = editor.getModel()?.getLineCount() || lineCount;
      const targetLine = computeLineForPreviewScrollTop(preview, totalLines);
      const targetEditorTop = computeEditorScrollTopForLine(editor, targetLine, totalLines);
      if (Math.abs(editor.getScrollTop() - targetEditorTop) < 0.5) return;

      isApplyingEditorScrollRef.current = true;
      expectedEditorTopRef.current = targetEditorTop;
      ignoreEditorScrollUntilRef.current = performance.now() + 140;
      editor.setScrollTop(targetEditorTop);
      requestAnimationFrame(() => {
        isApplyingEditorScrollRef.current = false;
      });
    });
  }, [isMarkdown, mdMode, lineCount]);

  // Keep split preview aligned when switching documents, entering split mode, wrapping, or editing
  useEffect(() => {
    if (!isMarkdown || mdMode !== 'split') return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        syncEditorToPreview(true);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [activeDoc.id, activeDoc.content, isMarkdown, mdMode, wordWrap, settings.editorFontSize, syncEditorToPreview]);

  const activeIsDirty = isDocDirty(activeDoc);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) {
          void handleOpenLocalFiles(e.dataTransfer.files);
        }
      }}
      className={`relative flex h-full min-h-0 flex-row overflow-hidden bg-[var(--bg-canvas)] ${
        dragOver ? 'ring-2 ring-inset ring-[var(--accent)]' : ''
      }`}
    >
      {/* Left Folder Explorer Sidebar */}
      {explorerOpen && (
        <aside
          style={{ width: explorerWidth }}
          className="relative flex h-full min-h-0 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]"
        >
          <FileExplorer
            rootPath={workspaceRoot}
            activeFilePath={activeDoc.filePath}
            dirtyPaths={dirtyFilePaths}
            refreshSignal={explorerRefreshSignal}
            onChangeRoot={setWorkspaceRoot}
            onCloseFolder={() => void handleCloseWorkspaceFolder()}
            onOpenFile={(entry) => void handleOpenExplorerFile(entry)}
            onFileRenamed={handleExplorerRenamed}
            onEntryDeleted={handleExplorerDeleted}
            onCollapseSidebar={() => setExplorerOpen(false)}
          />
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整文件夹侧栏宽度（双击恢复默认）"
            onPointerDown={handleExplorerResizeStart}
            onDoubleClick={() => setExplorerWidth(DEFAULT_EXPLORER_WIDTH)}
            className={`absolute top-0 right-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors ${
              resizingExplorer ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
            }`}
          />
        </aside>
      )}

      {/* Right Main Editor Column */}
      <div className="flex flex-1 min-w-0 min-h-0 flex-col">
        {/* Row 0: Document Tabs strip */}
        <div
          onContextMenu={(e) => e.preventDefault()}
          className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 select-none"
        >
          <div className="flex flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
            {!explorerOpen && (
              <button
                type="button"
                onClick={() => setExplorerOpen(true)}
                title="展开左侧文件夹资源管理器"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer mr-0.5"
              >
                <PanelLeft className="h-3.5 w-3.5" />
              </button>
            )}
            {docs.map((doc) => {
              const isAct = doc.id === activeDoc.id;
              const isRenaming = renamingDocId === doc.id;
              const isDirty = isDocDirty(doc);
              return (
                <div
                  key={doc.id}
                  onClick={() => setActiveDocId(doc.id)}
                  onDoubleClick={() => startRename(doc)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      void closeDoc(doc.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 168));
                    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 160));
                    setTabCtxMenu({ docId: doc.id, x, y });
                  }}
                  title={`${doc.filePath || doc.title}（双击重命名，右键更多选项）`}
                  className={`group flex h-6 max-w-48 shrink-0 items-center gap-1.5 rounded px-2 text-[11px] cursor-pointer transition-colors ${
                    isAct
                      ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <FileTypeIcon name={doc.title} />
                  {isRenaming ? (
                    <input
                      autoFocus
                      value={renameValue}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={() => void commitRename()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void commitRename();
                        if (e.key === 'Escape') setRenamingDocId(null);
                      }}
                      className="w-28 rounded border border-[var(--accent)] bg-[var(--bg-canvas)] px-1 text-[11px] text-[var(--text-primary)] outline-none"
                    />
                  ) : (
                    <span className="truncate">{doc.title}</span>
                  )}
                  {isDirty && !isRenaming && (
                    <span
                      title="有未保存修改"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warning)]"
                    />
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void closeDoc(doc.id);
                    }}
                    className="rounded p-0.5 opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => createNewDoc()}
              title="新建空白草稿"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]/60 hover:bg-[var(--accent)]/20 cursor-pointer transition-colors"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.2]" />
              <span>新建</span>
            </button>
          </div>
        </div>

        {/* Row 1: Action Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleOpenLocalFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="打开本地文本/代码文件（也支持直接拖入窗口）"
              className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>打开文件</span>
            </button>
            {activeDoc.filePath && !activeDoc.isImage && !activeDoc.isBinary ? (
              <button
                type="button"
                disabled={savingFile || !activeIsDirty}
                onClick={() => void handleSaveActiveFile()}
                title={`保存本地文件 (${formatShortcut('S')})`}
                className="inline-flex h-7 items-center gap-1 rounded bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-55 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{savingFile ? '保存中...' : activeIsDirty ? '保存 *' : '已保存'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleExportFile()}
                title={`导出 / 另存为本地文件 (${formatShortcut('S')})`}
                className="inline-flex h-7 items-center gap-1 rounded bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出保存</span>
              </button>
            )}

          <select
            aria-label="语法高亮语言"
            value={activeDoc.language}
            onChange={(e) => updateActiveDoc({ language: e.target.value })}
            className="h-7 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs leading-7 text-[var(--text-primary)] outline-none cursor-pointer"
          >
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id} className="bg-[var(--bg-panel)]">
                {l.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={triggerFindReplace}
            title={`查找与替换 (${formatShortcut('F')})`}
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Search className="h-3.5 w-3.5" />
            <span>查找替换</span>
          </button>

          <button
            type="button"
            onClick={() => setWordWrap((w) => !w)}
            title="切换自动换行"
            className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-xs cursor-pointer ${
              wordWrap
                ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
            }`}
          >
            <WrapText className="h-3.5 w-3.5" />
            <span>换行</span>
          </button>

          {isMarkdown && (
            <div className="flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              {(
                [
                  ['edit', '编辑'],
                  ['split', '分屏预览'],
                  ['preview', '预览'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setMdMode(mode)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 cursor-pointer ${
                    mdMode === mode
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {mode !== 'edit' && <Eye className="h-3 w-3" />}
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Quick text utilities */}
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={handleFormatJSON}
            title="将内容格式化为美化 JSON"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Braces className="h-3 w-3" />
            <span>格式化 JSON</span>
          </button>
          <button
            type="button"
            onClick={handleDedupeLines}
            title="按行去重"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <ListFilter className="h-3 w-3" />
            <span>去重</span>
          </button>
          <button
            type="button"
            onClick={handleSortLines}
            title="按行排序"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <ArrowDownAZ className="h-3 w-3" />
            <span>排序</span>
          </button>
          <button
            type="button"
            onClick={handleRemoveBlankLines}
            title="清除所有空行"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Sparkles className="h-3 w-3" />
            <span>去空行</span>
          </button>
          <button
            type="button"
            onClick={handleAnalyzeWithAI}
            title="使用本机 AI CLI 分析选中文本或当前文档异常/结构"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer"
          >
            <Sparkles className="h-3 w-3" />
            <span>AI 分析</span>
          </button>
          <button
            type="button"
            onClick={() => sendToDevTool('diff', activeDoc.content, false)}
            title="发送到 Diff 对比工具"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            <GitCompare className="h-3 w-3" />
            <span>Diff</span>
          </button>
        </div>
      </div>

      {/* Main Editor + Optional Markdown / Image / PDF / Binary Preview */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {activeDoc.isImage && activeDoc.filePath && workspaceRoot ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 overflow-auto p-6 bg-[var(--bg-canvas)]">
            <img
              src={api.fsRawUrl(workspaceRoot, activeDoc.filePath)}
              alt={activeDoc.title}
              className="max-h-[75vh] max-w-full rounded-lg border border-[var(--border-subtle)] object-contain shadow-sm"
            />
            <div className="flex flex-wrap items-center justify-center gap-3 font-mono-code text-xs text-[var(--text-muted)]">
              <span>
                {activeDoc.title}
                {typeof activeDoc.fileSize === 'number'
                  ? ` · ${formatDocSize(activeDoc.fileSize)}`
                  : ''}
              </span>
              <button
                type="button"
                onClick={() =>
                  void api.fsOpen(workspaceRoot, activeDoc.filePath!).catch((e) =>
                    pushToast({ kind: 'error', title: '打开失败', detail: (e as Error).message })
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 py-0.5 font-sans text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <ExternalLink className="h-3 w-3" />
                <span>系统预览</span>
              </button>
            </div>
          </div>
        ) : activeDoc.isPDF && activeDoc.filePath && workspaceRoot ? (
          <div className="flex flex-1 min-h-0 flex-col bg-[var(--bg-canvas)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/80 px-3 py-1.5 text-xs shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="rounded bg-[var(--danger-soft)] px-1.5 py-px font-mono-code text-[10px] font-semibold text-[var(--danger)]">
                  PDF
                </span>
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {activeDoc.title}
                </span>
                {typeof activeDoc.fileSize === 'number' && (
                  <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                    {formatDocSize(activeDoc.fileSize)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void api.fsOpen(workspaceRoot, activeDoc.filePath!).catch((e) =>
                      pushToast({ kind: 'error', title: '打开失败', detail: (e as Error).message })
                    )
                  }
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer transition-colors"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>用系统默认应用打开</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void api.fsReveal(workspaceRoot, activeDoc.filePath!).catch((e) =>
                      pushToast({ kind: 'error', title: '定位失败', detail: (e as Error).message })
                    )
                  }
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  <FolderOpen className="h-3 w-3" />
                  <span>{IS_MAC ? '在访达中显示' : '在资源管理器中显示'}</span>
                </button>
              </div>
            </div>
            <iframe
              src={api.fsRawUrl(workspaceRoot, activeDoc.filePath)}
              title={activeDoc.title}
              className="w-full flex-1 border-0 bg-[var(--bg-canvas)]"
            />
          </div>
        ) : activeDoc.isBinary ? (
          <div className="flex flex-1 flex-col items-center justify-center bg-[var(--bg-canvas)] p-6">
            <div className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-6 text-center shadow-[inset_0_1px_0_var(--specular-edge)] space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                <FileTypeIcon name={activeDoc.title} className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-center gap-2">
                  <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {activeDoc.title}
                  </span>
                  {activeDoc.title.includes('.') && (
                    <span className="shrink-0 rounded bg-[var(--bg-shell)] px-1.5 py-0.5 font-mono-code text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                      {activeDoc.title.slice(activeDoc.title.lastIndexOf('.') + 1)}
                    </span>
                  )}
                </div>
                <div className="text-xs text-[var(--text-muted)]">
                  该文件为二进制文档，不支持在纯文本编辑器中直接修改
                  {typeof activeDoc.fileSize === 'number'
                    ? ` · ${formatDocSize(activeDoc.fileSize)}`
                    : ''}
                </div>
                {activeDoc.filePath && (
                  <div
                    title={activeDoc.filePath}
                    className="pt-1 truncate font-mono-code text-[11px] text-[var(--text-muted)]/85"
                  >
                    {activeDoc.filePath}
                  </div>
                )}
              </div>
              {activeDoc.filePath && workspaceRoot && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void api.fsOpen(workspaceRoot, activeDoc.filePath!).catch((e) =>
                        pushToast({
                          kind: 'error',
                          title: '调用系统应用打开失败',
                          detail: (e as Error).message,
                        })
                      )
                    }
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer transition-colors"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>用系统默认应用打开</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void api.fsReveal(workspaceRoot, activeDoc.filePath!).catch((e) =>
                        pushToast({
                          kind: 'error',
                          title: '定位失败',
                          detail: (e as Error).message,
                        })
                      )
                    }
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>{IS_MAC ? '在访达中显示' : '在资源管理器中显示'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {(!isMarkdown || mdMode !== 'preview') && (
              <div className="flex-1 min-w-0 h-full">
                <Editor
                  height="100%"
                  path={`inmemory://devdock/editor/${activeDoc.id}.${activeDoc.language}`}
                  language={activeDoc.language}
                  theme={getDevDockMonacoTheme(theme)}
                  value={activeDoc.content}
                  onChange={(val) => updateActiveDoc({ content: val ?? '' })}
                  onMount={(editor, monaco) => {
                    editorRef.current = editor;
                    editor.onDidChangeCursorPosition((ev) => {
                      const nextLine = ev.position.lineNumber;
                      const nextCol = ev.position.column;
                      if (cursorRafRef.current !== null) cancelAnimationFrame(cursorRafRef.current);
                      cursorRafRef.current = requestAnimationFrame(() => {
                        cursorRafRef.current = null;
                        setCursorPos((prev) =>
                          prev.line === nextLine && prev.col === nextCol
                            ? prev
                            : { line: nextLine, col: nextCol }
                        );
                      });
                    });
                    editor.onDidScrollChange((ev) => {
                      if (ev.scrollTopChanged) {
                        scheduleEditorToPreviewSyncRef.current();
                      }
                    });
                    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
                      exportShortcutRef.current();
                    });
                    requestAnimationFrame(() => {
                      syncEditorToPreviewRef.current();
                    });
                  }}
                  options={editorOptions}
                />
              </div>
            )}

            {isMarkdown && mdMode !== 'edit' && (
              <div
                className={`h-full overflow-hidden bg-[var(--bg-canvas)] ${
                  mdMode === 'split'
                    ? 'w-1/2 border-l border-[var(--border-subtle)]'
                    : 'flex-1'
                }`}
              >
                <MarkdownPreview
                  key={activeDoc.id}
                  content={activeDoc.content}
                  scrollRef={previewScrollRef}
                  onScroll={handlePreviewScroll}
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* Editor Status Footer */}
      <div className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 font-mono-code text-[11px] text-[var(--text-muted)] select-none">
        <div className="flex items-center gap-3 min-w-0">
          {!activeDoc.isImage && !activeDoc.isPDF && !activeDoc.isBinary && (
            <>
              <span className="shrink-0">
                行 {cursorPos.line}, 列 {cursorPos.col}
              </span>
              <span className="shrink-0">共 {lineCount} 行</span>
              <span className="shrink-0">{activeDoc.content.length} 字符</span>
            </>
          )}
          {activeDoc.filePath && (
            <span className="truncate text-[var(--text-secondary)]" title={activeDoc.filePath}>
              {activeDoc.filePath}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span>
            {activeDoc.isPDF
              ? 'PDF 文档'
              : activeDoc.isBinary
                ? '二进制文件'
                : LANGUAGES.find((l) => l.id === activeDoc.language)?.label || activeDoc.language}
          </span>
          {activeDoc.filePath ? (
            activeDoc.isImage || activeDoc.isPDF || activeDoc.isBinary ? (
              <span>只读预览</span>
            ) : activeIsDirty ? (
              <span className="text-[var(--warning)]">有未保存修改 ({formatShortcut('S')})</span>
            ) : (
              <span className="text-[var(--success)]">已与本地文件同步</span>
            )
          ) : (
            <span className="text-[var(--success)]">草稿已自动保存至本地</span>
          )}
        </div>
      </div>
      </div>

      {/* Drag file overlay */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[var(--accent)]/12 text-sm font-semibold text-[var(--accent)]">
          松开鼠标直接打开文本 / 代码文件
        </div>
      )}

      {/* Tab context menu */}
      {tabCtxMenu &&
        (() => {
          const doc = docs.find((d) => d.id === tabCtxMenu.docId);
          if (!doc) return null;
          return (
            <div
              ref={tabCtxRef}
              onContextMenu={(e) => e.preventDefault()}
              style={{ left: tabCtxMenu.x, top: tabCtxMenu.y }}
              className="devdock-glass devdock-pop fixed z-[70] w-40 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
            >
              <button
                type="button"
                onClick={() => {
                  setTabCtxMenu(null);
                  startRename(doc);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Edit3 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>重命名</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTabCtxMenu(null);
                  createNewDoc();
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>新建空白草稿</span>
              </button>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  setTabCtxMenu(null);
                  void closeDoc(doc.id);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>关闭当前</span>
              </button>
              <button
                type="button"
                disabled={docs.length <= 1}
                onClick={() => {
                  setTabCtxMenu(null);
                  void closeOtherDocs(doc.id);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              >
                <span>关闭其他</span>
              </button>
            </div>
          );
        })()}
    </div>
  );
};
