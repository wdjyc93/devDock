import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { DEVDOCK_MONACO_BASE_OPTIONS, getDevDockMonacoTheme } from '@/lib/monaco';
import {
  ArrowDownAZ,
  Braces,
  Copy,
  Download,
  Edit3,
  Eye,
  FileCode2,
  FilePlus2,
  FileText,
  FolderOpen,
  GitCompare,
  ListFilter,
  Plus,
  Search,
  Sparkles,
  WrapText,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface EditorDocument {
  id: string;
  title: string;
  language: string;
  content: string;
  updatedAt: number;
}

const STORAGE_KEY = 'devdock.editor.docs.v1';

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
        const activeId =
          parsed.activeId && parsed.docs.some((d) => d.id === parsed.activeId)
            ? parsed.activeId
            : parsed.docs[0].id;
        return { docs: parsed.docs, activeId };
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

const MarkdownPreview: React.FC<{ content: string }> = ({ content }) => {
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
        const lang = trimmed.slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        i++;
        out.push(
          <div key={key++} className="my-2 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
            {lang && (
              <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1 font-mono-code text-[10px] text-[var(--text-muted)]">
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
        out.push(<hr key={key++} className="my-3 border-[var(--border-subtle)]" />);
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
            className={`mt-3 mb-1.5 font-semibold text-[var(--text-primary)] ${sizes[level - 1]}`}
          >
            {renderInlineMarkdown(hMatch[2])}
          </div>
        );
        i++;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('> ')) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('> ')) {
          quoteLines.push(lines[i].trim().slice(2));
          i++;
        }
        out.push(
          <blockquote
            key={key++}
            className="my-2 border-l-2 border-[var(--accent)] bg-[var(--bg-panel)]/60 py-1.5 pl-3 pr-2 text-xs text-[var(--text-secondary)]"
          >
            {quoteLines.map((ql, idx) => (
              <div key={idx}>{renderInlineMarkdown(ql)}</div>
            ))}
          </blockquote>
        );
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
          i++;
        }
        out.push(
          <ul key={key++} className="my-1.5 list-disc space-y-1 pl-5 text-xs text-[var(--text-secondary)]">
            {items.map((it, idx) => (
              <li key={idx}>{renderInlineMarkdown(it)}</li>
            ))}
          </ul>
        );
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
          i++;
        }
        out.push(
          <ol key={key++} className="my-1.5 list-decimal space-y-1 pl-5 text-xs text-[var(--text-secondary)]">
            {items.map((it, idx) => (
              <li key={idx}>{renderInlineMarkdown(it)}</li>
            ))}
          </ol>
        );
        continue;
      }

      // Paragraph
      const paraLines: string[] = [line];
      i++;
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !lines[i].trim().startsWith('#') &&
        !lines[i].trim().startsWith('```') &&
        !lines[i].trim().startsWith('> ') &&
        !/^[-*+]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      out.push(
        <p key={key++} className="my-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
          {renderInlineMarkdown(paraLines.join(' '))}
        </p>
      );
    }
    return out;
  }, [content]);

  if (!content.trim()) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
        左侧输入 Markdown 内容，此处实时预览渲染效果
      </div>
    );
  }
  return <div className="h-full overflow-y-auto p-5">{blocks}</div>;
};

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
  const [activeDocId, setActiveDocId] = useState<string>(initial.activeId);
  const [wordWrap, setWordWrap] = useState<boolean>(settings.sqlWordWrap);
  const [mdMode, setMdMode] = useState<'edit' | 'split' | 'preview'>('edit');
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [dragOver, setDragOver] = useState(false);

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

  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeDocId) || docs[0],
    [docs, activeDocId]
  );

  // Auto-persist to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ docs, activeId: activeDoc.id }));
    } catch {
      // ignore
    }
  }, [docs, activeDoc.id]);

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
      title: `已从访达打开 ${incoming.map((f) => f.name).join('、')}`,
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

  const editorAIContext = useMemo(
    () => ({
      source: 'editor' as const,
      label: `编辑器 · ${activeDoc.title} (${activeDoc.language})`,
      text: `文档标题: ${activeDoc.title}\n语言格式: ${activeDoc.language}\n内容:\n${activeDoc.content.slice(0, 12000)}`,
      applyLabel: '插入文档',
    }),
    [activeDoc.title, activeDoc.language, activeDoc.content]
  );

  const applyTextFromAI = useCallback(
    (code: string) => {
      const cleaned = code.trim();
      if (!cleaned) return;
      updateActiveDoc({
        content: activeDoc.content.trim()
          ? `${activeDoc.content.replace(/\s+$/, '')}\n\n${cleaned}`
          : cleaned,
      });
      pushToast({ kind: 'success', title: '已插入当前文档' });
    },
    [activeDoc.content, updateActiveDoc, pushToast]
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
        label: `编辑器 · ${activeDoc.title}${selectedText ? ' (选中片段)' : ''}`,
        text: `文档标题: ${activeDoc.title}\n语言: ${activeDoc.language}\n待分析文本:\n${targetText.slice(0, 12000)}`,
        applyLabel: '插入文档',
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
    if (target.content.trim().length > 0) {
      const ok = await confirmAction({
        title: '关闭文本页签',
        description: '该草稿中包含内容，关闭后内容将被清除，确认关闭吗？',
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
    const othersWithContent = docs.filter((d) => d.id !== keepId && d.content.trim().length > 0);
    if (othersWithContent.length > 0) {
      const ok = await confirmAction({
        title: '关闭其他文本页签',
        description: `还有 ${othersWithContent.length} 个非空草稿将被关闭清除，确认继续吗？`,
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

  const commitRename = () => {
    if (!renamingDocId) return;
    const nextName = renameValue.trim();
    if (nextName) {
      const autoLang = detectLangFromFilename(nextName);
      setDocs((prev) =>
        prev.map((d) =>
          d.id === renamingDocId
            ? {
                ...d,
                title: nextName,
                language: nextName.includes('.') ? autoLang : d.language,
                updatedAt: Date.now(),
              }
            : d
        )
      );
    }
    setRenamingDocId(null);
  };

  const handleOpenLocalFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    for (const file of files) {
      if (file.size > 5 * 1024 * 1024) {
        pushToast({
          kind: 'warning',
          title: `文件过大：${file.name}`,
          detail: '本地文本编辑器建议打开 5 MB 以内的文本文件',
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
    void handleExportFile();
  };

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

  const copyAll = () => {
    navigator.clipboard
      ?.writeText(activeDoc.content)
      .then(() => pushToast({ kind: 'info', title: '已复制全部文本' }))
      .catch(() => pushToast({ kind: 'error', title: '复制失败' }));
  };

  const lineCount = useMemo(
    () => (activeDoc.content === '' ? 1 : activeDoc.content.split(/\r?\n/).length),
    [activeDoc.content]
  );

  const isMarkdown = activeDoc.language === 'markdown';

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
      className={`relative flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] ${
        dragOver ? 'ring-2 ring-inset ring-[var(--accent)]' : ''
      }`}
    >
      {/* Row 0: Document Tabs strip */}
      <div
        onContextMenu={(e) => e.preventDefault()}
        className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 select-none"
      >
        <div className="flex flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
          {docs.map((doc) => {
            const isAct = doc.id === activeDoc.id;
            const isRenaming = renamingDocId === doc.id;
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
                title={`${doc.title}（双击重命名，右键更多选项）`}
                className={`group flex h-6 max-w-48 shrink-0 items-center gap-1.5 rounded px-2 text-[11px] cursor-pointer transition-colors ${
                  isAct
                    ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {doc.language === 'markdown' ? (
                  <FileText className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                ) : (
                  <FileCode2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                )}
                {isRenaming ? (
                  <input
                    autoFocus
                    value={renameValue}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') setRenamingDocId(null);
                    }}
                    className="w-28 rounded border border-[var(--accent)] bg-[var(--bg-canvas)] px-1 text-[11px] text-[var(--text-primary)] outline-none"
                  />
                ) : (
                  <span className="truncate">{doc.title}</span>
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
          <button
            type="button"
            onClick={() => void handleExportFile()}
            title="导出 / 另存为本地文件 (⌘S)"
            className="inline-flex h-7 items-center gap-1 rounded bg-[var(--accent)] px-2.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出保存</span>
          </button>

          <select
            aria-label="语法高亮语言"
            value={activeDoc.language}
            onChange={(e) => updateActiveDoc({ language: e.target.value })}
            className="h-7 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)] outline-none cursor-pointer"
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
            title="查找与替换 (⌘F)"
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
            onClick={() => sendToDevTool('diff', activeDoc.content, true)}
            title="发送到右侧分屏 Diff 对比工具"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            <GitCompare className="h-3 w-3" />
            <span>Diff</span>
          </button>
          <button
            type="button"
            onClick={copyAll}
            title="复制全部内容"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Copy className="h-3 w-3" />
            <span>复制</span>
          </button>
        </div>
      </div>

      {/* Main Editor + Optional Markdown Preview */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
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
                  setCursorPos({ line: ev.position.lineNumber, col: ev.position.column });
                });
                editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
                  exportShortcutRef.current();
                });
              }}
              options={{
                ...DEVDOCK_MONACO_BASE_OPTIONS,
                fontSize: settings.editorFontSize,
                fontFamily: settings.editorFontFamily,
                lineNumbers: settings.sqlLineNumbers ? 'on' : 'off',
                wordWrap: wordWrap ? 'on' : 'off',
                padding: { top: 10, bottom: 10 },
                renderWhitespace: 'selection',
              }}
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
            <MarkdownPreview content={activeDoc.content} />
          </div>
        )}
      </div>

      {/* Editor Status Footer */}
      <div className="flex h-6 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 font-mono-code text-[10.5px] text-[var(--text-muted)] select-none">
        <div className="flex items-center gap-3">
          <span>
            行 {cursorPos.line}, 列 {cursorPos.col}
          </span>
          <span>共 {lineCount} 行</span>
          <span>{activeDoc.content.length} 字符</span>
        </div>
        <div className="flex items-center gap-3">
          <span>{LANGUAGES.find((l) => l.id === activeDoc.language)?.label || activeDoc.language}</span>
          <span className="text-[var(--success)]">草稿已自动保存至本地</span>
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
              className="fixed z-[70] w-40 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-xs shadow-2xl select-none"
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
