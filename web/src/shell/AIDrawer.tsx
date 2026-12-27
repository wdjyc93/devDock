import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  BookOpen,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownLeft,
  FilePenLine,
  ImagePlus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AIChatMessage,
  AIContextPayload,
  AIImageAttachment,
  AIKBCategory,
  AIKBEntry,
  AIProviderId,
  AISchemaMemorySummary,
} from '@/types';
import { api } from '@/lib/api';
import { formatShortcut } from '@/lib/platform';
import {
  splitMarkdownSegments,
  streamAIChat,
  type AIStreamMeta,
  type AIToolEvent,
} from '@/lib/aiStream';
import { useWorkspaceStore, type AIApplyHandler, type AISpeedMode } from '@/stores/workspace';

interface ChatTurnImage {
  name?: string;
  mime_type: string;
  previewUrl: string;
  thumbUrl?: string;
}

interface ChatTurnDocEdit {
  id: string;
  mode: 'replace' | 'append';
  docTitle: string;
  charCount: number;
  undone?: boolean;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  images?: ChatTurnImage[];
  contextLabel?: string;
  meta?: AIStreamMeta;
  toolEvents?: AIToolEvent[];
  docEdits?: ChatTurnDocEdit[];
  startedAt?: number;
  thinkingMs?: number;
  durationMs?: number;
  interrupted?: boolean;
  error?: string;
}

const KB_CATEGORY_LABELS: Record<AIKBCategory, string> = {
  relation: '表关系',
  dict: '字段字典',
  sql_template: '查询模板',
  rule: '连接规则',
  doc: '业务文档',
};

const KB_SOURCE_LABELS: Record<AIKBEntry['source'], string> = {
  auto_schema: '自动扫描',
  auto_learned: '自动学习',
  auto_remember: '沉淀',
  import: '导入',
  manual: '手动',
};

function formatDurationMs(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(ms >= 10000 ? 1 : 2)}s`;
  }
  return `${Math.max(0, Math.round(ms))}ms`;
}

function resolveEffectiveAIParams(
  provider: AIProviderId,
  speedMode: AISpeedMode,
  customModel: string,
  customEffort: '' | 'low' | 'medium' | 'high'
): { model: string; effort: '' | 'low' | 'medium' | 'high' } {
  const isAgy = provider === 'auto' || provider === 'agy';
  if (!isAgy || speedMode === 'custom') {
    return { model: customModel, effort: customEffort };
  }
  switch (speedMode) {
    case 'fast':
      return { model: 'gemini-4-carbon-low', effort: 'low' };
    case 'balanced':
      return { model: 'gemini-4-neon-medium', effort: 'medium' };
    case 'deep':
      return { model: 'gemini-4-hydrogen-high', effort: 'high' };
  }
}

function extractDistilledKBFromTurn(
  turn: ChatTurn,
  prevUserTurn?: ChatTurn
): { category: AIKBCategory; title: string; tags: string; content: string } {
  const question = prevUserTurn?.content.trim() || '';
  const rawTitle = question
    ? question.replace(/\s+/g, ' ').slice(0, 48)
    : turn.content.replace(/[#`*>\n]+/g, ' ').trim().slice(0, 42) || 'AI 排查结论';

  const tagSet = new Set<string>();
  const addTagsFrom = (text: string) => {
    const matches = text.match(/\b[a-zA-Z][a-zA-Z0-9_]{2,}(?:\.[a-zA-Z][a-zA-Z0-9_]{1,})?\b/g);
    if (!matches) return;
    const stop = new Set([
      'select', 'from', 'where', 'join', 'left', 'inner', 'order', 'group', 'limit', 'desc',
      'describe', 'show', 'explain', 'and', 'not', 'null', 'sql', 'information_schema',
    ]);
    for (const m of matches) {
      const low = m.toLowerCase();
      if (stop.has(low)) continue;
      if (m.includes('_') || m.includes('.')) {
        tagSet.add(m);
        if (tagSet.size >= 8) break;
      }
    }
  };
  for (const ev of turn.toolEvents ?? []) {
    if (ev.phase === 'done' && !ev.id.endsWith('-prep')) {
      addTagsFrom(ev.label);
    }
  }
  addTagsFrom(turn.content);

  const sqlMatch = turn.content.match(/```(?:sql|esdsl)[\s\S]*?```/i);
  const prose = turn.content.replace(/```[\s\S]*?```/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const proseSnippet = prose.slice(0, 700);
  let finalContent = proseSnippet;
  if (sqlMatch) {
    finalContent = proseSnippet
      ? `${proseSnippet}\n\n${sqlMatch[0].slice(0, 900)}`
      : sqlMatch[0].slice(0, 900);
  }
  if (!finalContent) {
    finalContent = turn.content.slice(0, 800);
  }

  const lower = (question + ' ' + turn.content).toLowerCase();
  let category: AIKBCategory = 'rule';
  if (lower.includes('join') || lower.includes('关联') || tagSet.size >= 2) {
    category = 'relation';
  } else if (sqlMatch) {
    category = 'sql_template';
  }

  return {
    category,
    title: rawTitle,
    tags: Array.from(tagSet).join(', '),
    content: finalContent,
  };
}

interface QueuedPromptItem {
  id: string;
  bucketKey: string;
  prompt: string;
  images?: AIImageAttachment[];
  task: string;
  contextText?: string;
}

const AI_DRAWER_WIDTH_KEY = 'devdock.layout.aiDrawerWidth';
const AI_SCOPE_KEY = 'devdock.ai.scope.v1';
const AI_HISTORY_PREFIX = 'devdock.ai.chatHistory.v1.';
const DEFAULT_DRAWER_WIDTH = 430;
const MAX_AI_IMAGES = 4;
const MAX_AI_IMAGE_BYTES = 5 * 1024 * 1024;
const DIRECT_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法解析该图片格式'));
    img.src = src;
  });
}

function estimateDataUrlBytes(dataUrl: string): number {
  const idx = dataUrl.indexOf(',');
  if (idx < 0) return dataUrl.length;
  return Math.floor(((dataUrl.length - idx - 1) * 3) / 4);
}

async function prepareImageAttachment(file: File): Promise<AIImageAttachment> {
  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(rawDataUrl);
  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;

  // Compact high-clarity preview for localStorage chat history persistence
  const thumbMax = 960;
  const thumbScale = Math.min(1, thumbMax / Math.max(srcW, srcH));
  const thumbW = Math.max(1, Math.round(srcW * thumbScale));
  const thumbH = Math.max(1, Math.round(srcH * thumbScale));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = thumbW;
  thumbCanvas.height = thumbH;
  const thumbCtx = thumbCanvas.getContext('2d');
  let thumbUrl = rawDataUrl;
  if (thumbCtx) {
    thumbCtx.drawImage(img, 0, 0, thumbW, thumbH);
    thumbUrl = thumbCanvas.toDataURL('image/jpeg', 0.82);
  }

  let finalMime = file.type.toLowerCase();
  let finalData = rawDataUrl;
  const maxDim = 1920;
  const needResize = Math.max(srcW, srcH) > maxDim;
  const needConvert = !DIRECT_IMAGE_MIMES.has(finalMime);
  const tooLarge = estimateDataUrlBytes(rawDataUrl) > 2 * 1024 * 1024;

  if (needResize || needConvert || (tooLarge && finalMime !== 'image/gif')) {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, w, h);
      // Keep PNG for crisp UI screenshots unless size exceeds threshold
      const pngData = canvas.toDataURL('image/png');
      if (estimateDataUrlBytes(pngData) <= 2.5 * 1024 * 1024) {
        finalMime = 'image/png';
        finalData = pngData;
      } else {
        finalMime = 'image/jpeg';
        finalData = canvas.toDataURL('image/jpeg', 0.88);
      }
    }
  }

  if (estimateDataUrlBytes(finalData) > MAX_AI_IMAGE_BYTES) {
    throw new Error(`图片「${file.name || '截图'}」压缩后仍超过 5MB`);
  }

  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name || `screenshot-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`,
    mime_type: finalMime,
    data: finalData,
    thumb_url: thumbUrl,
  };
}

function readSavedScope(): 'connection' | 'current' {
  try {
    const v = localStorage.getItem(AI_SCOPE_KEY);
    if (v === 'current') return 'current';
  } catch {
    // ignore
  }
  return 'connection';
}

function loadSavedTurns(bucketKey: string): ChatTurn[] {
  try {
    const raw = localStorage.getItem(AI_HISTORY_PREFIX + bucketKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.slice(-30);
  } catch {
    // ignore
  }
  return [];
}

function saveTurns(bucketKey: string, turns: ChatTurn[]) {
  const clean = turns
    .filter((t) => t.content.trim() || (t.images && t.images.length > 0) || t.error)
    .slice(-30)
    .map((t) =>
      t.images && t.images.length > 0
        ? {
            ...t,
            images: t.images.map((im) => {
              const persisted = im.thumbUrl || im.previewUrl;
              return {
                name: im.name,
                mime_type: im.mime_type,
                // Keep compact previewUrl if small enough; avoid blowing localStorage quota
                previewUrl: persisted.length > 180 * 1024 ? '' : persisted,
              };
            }),
          }
        : t
    );
  try {
    localStorage.setItem(AI_HISTORY_PREFIX + bucketKey, JSON.stringify(clean));
  } catch {
    try {
      const stripped = clean.map((t) => (t.images ? { ...t, images: undefined } : t));
      localStorage.setItem(AI_HISTORY_PREFIX + bucketKey, JSON.stringify(stripped));
    } catch {
      // ignore
    }
  }
}

function renderInlineMarkdown(line: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > last) {
      parts.push(line.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      const code = token.slice(1, -1);
      parts.push(
        <code
          key={keyIdx++}
          className={`mx-0.5 inline-block rounded bg-[var(--bg-hover)]/85 px-1.5 py-px font-mono-code text-[11px] text-[var(--text-primary)] ${
            code.length <= 28 ? 'whitespace-nowrap' : 'break-all'
          }`}
        >
          {code}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={keyIdx++} className="font-semibold text-[var(--text-primary)]">
          {token.slice(2, -2)}
        </strong>
      );
    }
    last = match.index + token.length;
  }
  if (last < line.length) {
    parts.push(line.slice(last));
  }
  return parts;
}

const RichMarkdownText: React.FC<{ text: string }> = ({ text }) => {
  const normalized = text.replace(/\r?\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const rawLines = normalized.split('\n');
  const lines: string[] = [];
  for (const line of rawLines) {
    if (!line.trim()) {
      if (lines.length === 0 || !lines[lines.length - 1].trim()) continue;
    }
    lines.push(line);
  }
  return (
    <div className="space-y-1 text-[12.5px] leading-[1.6] text-[var(--text-primary)]">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={idx} className="h-1" />;
        const headingMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
        if (headingMatch) {
          return (
            <div key={idx} className="pt-1.5 text-xs font-semibold text-[var(--text-primary)]">
              {renderInlineMarkdown(headingMatch[2])}
            </div>
          );
        }
        const numberedMatch = /^(\d+\.)\s+(.*)$/.exec(trimmed);
        if (numberedMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              <span className="shrink-0 font-mono-code text-[11px] font-medium text-[var(--accent)] mt-0.5">
                {numberedMatch[1]}
              </span>
              <div className="flex-1 min-w-0 break-words">
                {renderInlineMarkdown(numberedMatch[2])}
              </div>
            </div>
          );
        }
        const bulletMatch = /^[-*]\s+(.*)$/.exec(trimmed);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]/75" />
              <div className="flex-1 min-w-0 break-words">
                {renderInlineMarkdown(bulletMatch[1])}
              </div>
            </div>
          );
        }
        return (
          <div key={idx} className="break-words">
            {renderInlineMarkdown(line)}
          </div>
        );
      })}
    </div>
  );
};

export const AIDrawer: React.FC = () => {
  const {
    aiDrawerOpen,
    aiContext,
    aiApplyHandler,
    aiPendingRequest,
    settings,
    closeAIDrawer,
    setAIStreaming,
    clearAIPendingRequest,
    updateSettings,
    pushToast,
  } = useWorkspaceStore();

  const [width, setWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(AI_DRAWER_WIDTH_KEY));
      if (Number.isFinite(n) && n >= 320 && n <= 680) return n;
    } catch {
      // ignore
    }
    return DEFAULT_DRAWER_WIDTH;
  });
  const [resizing, setResizing] = useState(false);

  const [includeContext, setIncludeContext] = useState(true);
  const [scope, setScope] = useState<'connection' | 'current'>(readSavedScope);
  const [pinnedSnapshot, setPinnedSnapshot] = useState<{
    context: AIContextPayload;
    applyHandler: AIApplyHandler | null;
  } | null>(null);

  const getContextBucketKey = (ctx?: AIContextPayload | null) =>
    ctx?.bucketKey || ctx?.connectionId || ctx?.source || 'global';

  const isContextLocked = Boolean(pinnedSnapshot);
  const sameLockedTarget =
    Boolean(pinnedSnapshot && aiContext) &&
    getContextBucketKey(aiContext) === getContextBucketKey(pinnedSnapshot?.context);

  // Keep fresh content/handler if the user is actively viewing the locked target,
  // otherwise stay frozen on the locked snapshot across tab/doc switches.
  const activeContext = pinnedSnapshot
    ? sameLockedTarget
      ? (aiContext ?? pinnedSnapshot.context)
      : pinnedSnapshot.context
    : aiContext;
  const activeApplyHandler = pinnedSnapshot
    ? sameLockedTarget
      ? (aiApplyHandler ?? pinnedSnapshot.applyHandler)
      : pinnedSnapshot.applyHandler
    : aiApplyHandler;

  const historyBucketKey = getContextBucketKey(activeContext);
  const [turnsByBucket, setTurnsByBucket] = useState<Record<string, ChatTurn[]>>(() => ({
    [historyBucketKey]: loadSavedTurns(historyBucketKey),
  }));
  const turns = turnsByBucket[historyBucketKey] ?? [];

  const updateBucketTurns = (bucketKey: string, updater: (prev: ChatTurn[]) => ChatTurn[]) => {
    setTurnsByBucket((prev) => {
      const current = prev[bucketKey] ?? loadSavedTurns(bucketKey);
      const next = updater(current);
      saveTurns(bucketKey, next);
      return { ...prev, [bucketKey]: next };
    });
  };

  const [input, setInput] = useState('');
  const [pendingImages, setPendingImages] = useState<AIImageAttachment[]>([]);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);

  useEffect(() => {
    setAIStreaming(streaming);
    return () => setAIStreaming(false);
  }, [streaming, setAIStreaming]);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lastMeta, setLastMeta] = useState<AIStreamMeta | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [savedTurnIds, setSavedTurnIds] = useState<Record<string, boolean>>({});
  const [expandedToolTurns, setExpandedToolTurns] = useState<Record<string, boolean>>({});
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPromptItem[]>([]);

  // Persistent Schema Memory & Knowledge Base state
  const [memory, setMemory] = useState<AISchemaMemorySummary | null>(null);
  const [syncingMemory, setSyncingMemory] = useState(false);
  const [memoryPanelOpen, setMemoryPanelOpen] = useState(false);
  const [memoryTab, setMemoryTab] = useState<'kb' | 'import' | 'schema'>('kb');
  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);

  const [kbEntries, setKbEntries] = useState<AIKBEntry[]>([]);
  const [kbLoading, setKbLoading] = useState(false);
  const [kbSearch, setKbSearch] = useState('');
  const [kbEditorOpen, setKbEditorOpen] = useState(false);
  const [kbEditingId, setKbEditingId] = useState<string | null>(null);
  const [kbFormCategory, setKbFormCategory] = useState<AIKBCategory>('relation');
  const [kbFormTitle, setKbFormTitle] = useState('');
  const [kbFormTags, setKbFormTags] = useState('');
  const [kbFormContent, setKbFormContent] = useState('');
  const [kbSaving, setKbSaving] = useState(false);
  const [kbImportText, setKbImportText] = useState('');
  const [kbImportCategory, setKbImportCategory] = useState<AIKBCategory>('doc');
  const [kbImporting, setKbImporting] = useState(false);
  const kbFileInputRef = useRef<HTMLInputElement | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeRunRef = useRef<{ bucketKey: string; turnId: string; startedAt: number } | null>(null);
  const manualStopRef = useRef(false);
  const queuedPromptsRef = useRef<QueuedPromptItem[]>([]);
  queuedPromptsRef.current = queuedPrompts;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docEditUndoRef = useRef<Map<string, () => void>>(new Map());

  const scrollToBottom = () => {
    requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    });
  };

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 176)}px`;
  }, [input]);

  useEffect(() => {
    if (!streaming) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 100);
    return () => window.clearInterval(timer);
  }, [streaming]);

  useEffect(() => {
    setTurnsByBucket((prev) => {
      if (prev[historyBucketKey] !== undefined) return prev;
      return { ...prev, [historyBucketKey]: loadSavedTurns(historyBucketKey) };
    });
  }, [historyBucketKey]);

  useEffect(() => {
    const connId = activeContext?.connectionId;
    if (!aiDrawerOpen || !connId) {
      setMemory(null);
      setKbEntries([]);
      return;
    }
    let cancelled = false;
    api
      .aiMemoryGet(connId)
      .then((res) => {
        if (!cancelled) {
          setMemory(res);
          setNotesDraft(res.notes || '');
        }
      })
      .catch(() => {
        if (!cancelled) setMemory(null);
      });
    setKbLoading(true);
    api
      .aiKBList(connId)
      .then((res) => {
        if (!cancelled) {
          setKbEntries(res.entries || []);
        }
      })
      .catch(() => {
        if (!cancelled) setKbEntries([]);
      })
      .finally(() => {
        if (!cancelled) setKbLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [aiDrawerOpen, activeContext?.connectionId]);

  useEffect(() => {
    if (!aiDrawerOpen) return;
    if (settings.aiProvider !== 'auto' && settings.aiProvider !== 'agy') return;
    const resolved = resolveEffectiveAIParams(
      settings.aiProvider,
      settings.aiSpeedMode,
      settings.aiModel,
      settings.aiEffort
    );
    void api
      .aiPrewarm({
        provider: settings.aiProvider,
        model: resolved.model,
        effort: resolved.effort,
        custom_paths: settings.aiCustomPaths,
      })
      .catch(() => {});
  }, [
    aiDrawerOpen,
    settings.aiProvider,
    settings.aiSpeedMode,
    settings.aiModel,
    settings.aiEffort,
    settings.aiCustomPaths,
  ]);

  const handleSyncMemory = async () => {
    const connId = activeContext?.connectionId;
    if (!connId || syncingMemory) return;
    setSyncingMemory(true);
    try {
      const res = await api.aiMemorySync(connId);
      setMemory(res);
      setNotesDraft(res.notes || '');
      api
        .aiKBList(connId)
        .then((kbRes) => setKbEntries(kbRes.entries || []))
        .catch(() => {});
      pushToast({
        kind: 'success',
        title: '已扫描并更新库表与自动知识库',
        detail: `${res.db_count ?? 0} 库/集群 · ${res.table_count ?? 0} 表/索引 · ${res.field_count ?? 0} 字段`,
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '扫描记忆失败', detail: (e as Error).message });
    } finally {
      setSyncingMemory(false);
    }
  };

  const handleSaveNotes = async () => {
    const connId = activeContext?.connectionId;
    if (!connId || savingNotes) return;
    setSavingNotes(true);
    try {
      const res = await api.aiMemoryUpdateNotes(connId, notesDraft, false);
      setMemory(res);
      pushToast({ kind: 'success', title: '已保存连接结构记忆笔记' });
    } catch (e) {
      pushToast({ kind: 'error', title: '保存失败', detail: (e as Error).message });
    } finally {
      setSavingNotes(false);
    }
  };

  const openNewKBForm = () => {
    setKbEditingId(null);
    setKbFormCategory('relation');
    setKbFormTitle('');
    setKbFormTags('');
    setKbFormContent('');
    setKbEditorOpen(true);
  };

  const openEditKBForm = (entry: AIKBEntry) => {
    setKbEditingId(entry.id);
    setKbFormCategory(entry.category);
    setKbFormTitle(entry.title);
    setKbFormTags(entry.tags);
    setKbFormContent(entry.content);
    setKbEditorOpen(true);
  };

  const handleSaveKBEntry = async () => {
    const connId = activeContext?.connectionId;
    if (!connId || kbSaving) return;
    if (!kbFormTitle.trim()) {
      pushToast({ kind: 'info', title: '请填写知识条目标题' });
      return;
    }
    setKbSaving(true);
    try {
      if (kbEditingId) {
        const res = await api.aiKBUpdate(connId, kbEditingId, {
          category: kbFormCategory,
          title: kbFormTitle.trim(),
          tags: kbFormTags.trim(),
          content: kbFormContent.trim(),
        });
        setKbEntries((prev) => prev.map((it) => (it.id === kbEditingId ? res.entry : it)));
        pushToast({ kind: 'success', title: '已更新知识条目' });
      } else {
        const res = await api.aiKBCreate(connId, {
          category: kbFormCategory,
          title: kbFormTitle.trim(),
          tags: kbFormTags.trim(),
          content: kbFormContent.trim(),
          source: 'manual',
        });
        setKbEntries((prev) => [res.entry, ...prev]);
        setMemory((prev) => (prev ? { ...prev, kb_count: res.count } : { exists: false, kb_count: res.count }));
        pushToast({ kind: 'success', title: '已添加到本连接知识库' });
      }
      setKbEditorOpen(false);
    } catch (e) {
      pushToast({ kind: 'error', title: '保存知识失败', detail: (e as Error).message });
    } finally {
      setKbSaving(false);
    }
  };

  const handleDeleteKBEntry = async (entryId: string) => {
    const connId = activeContext?.connectionId;
    if (!connId) return;
    try {
      const res = await api.aiKBDelete(connId, entryId);
      setKbEntries((prev) => prev.filter((it) => it.id !== entryId));
      setMemory((prev) => (prev ? { ...prev, kb_count: res.count } : prev));
      pushToast({ kind: 'info', title: '已删除该知识条目' });
    } catch (e) {
      pushToast({ kind: 'error', title: '删除失败', detail: (e as Error).message });
    }
  };

  const handleImportKB = async (rawTextOverride?: string, sourceName?: string) => {
    const connId = activeContext?.connectionId;
    const text = (rawTextOverride ?? kbImportText).trim();
    if (!connId || kbImporting || !text) return;
    setKbImporting(true);
    try {
      const res = await api.aiKBImport(connId, {
        raw_text: text,
        default_category: kbImportCategory,
        source_name: sourceName,
      });
      setKbEntries((prev) => [...res.entries, ...prev]);
      setMemory((prev) => (prev ? { ...prev, kb_count: res.count } : { exists: false, kb_count: res.count }));
      if (!rawTextOverride) setKbImportText('');
      setMemoryTab('kb');
      pushToast({
        kind: 'success',
        title: `已导入 ${res.imported} 条知识到本连接知识库`,
        detail: '后续提问将自动按语义与标签检索命中',
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '导入失败', detail: (e as Error).message });
    } finally {
      setKbImporting(false);
    }
  };

  const handleRememberTurn = async (turn: ChatTurn, turnIndex: number) => {
    const connId = activeContext?.connectionId;
    if (!connId) {
      pushToast({ kind: 'info', title: '请先在 MySQL 或 ES 连接工作区中使用「沉淀」' });
      return;
    }
    const prevUser = [...turns.slice(0, turnIndex)].reverse().find((t) => t.role === 'user');
    const distilled = extractDistilledKBFromTurn(turn, prevUser);
    try {
      const res = await api.aiKBCreate(connId, {
        ...distilled,
        source: 'auto_remember',
      });
      setKbEntries((prev) => [res.entry, ...prev]);
      setMemory((prev) => (prev ? { ...prev, kb_count: res.count } : { exists: false, kb_count: res.count }));
      setSavedTurnIds((prev) => ({ ...prev, [turn.id]: true }));
      pushToast({
        kind: 'success',
        title: '已沉淀到本连接知识库',
        detail: `${KB_CATEGORY_LABELS[distilled.category]} · ${distilled.title}`,
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '沉淀知识失败', detail: (e as Error).message });
    }
  };

  const markActiveRunInterrupted = (reasonLabel = '已中断') => {
    const active = activeRunRef.current;
    if (!active) return;
    activeRunRef.current = null;
    const elapsed = Math.max(0, Date.now() - active.startedAt);
    updateBucketTurns(active.bucketKey, (prev) =>
      prev.map((t) => {
        if (t.id !== active.turnId) return t;
        const nextTools = t.toolEvents?.map((ev) =>
          ev.phase === 'running' ? { ...ev, phase: 'error' as const, summary: reasonLabel } : ev
        );
        return {
          ...t,
          toolEvents: nextTools,
          interrupted: true,
          thinkingMs: t.thinkingMs ?? elapsed,
          durationMs: t.durationMs ?? elapsed,
        };
      })
    );
  };

  const stopCurrentRun = () => {
    manualStopRef.current = true;
    markActiveRunInterrupted('已手动停止');
    abortRef.current?.abort();
    abortRef.current = null;
    setActiveTurnId(null);
    setStreaming(false);
  };

  const addImageFiles = async (files: File[]) => {
    const imageFiles = files.filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(f.name)
    );
    if (imageFiles.length === 0) return;

    const remaining = MAX_AI_IMAGES - pendingImages.length;
    if (remaining <= 0) {
      pushToast({ kind: 'info', title: `单次最多附加 ${MAX_AI_IMAGES} 张图片` });
      return;
    }

    const targets = imageFiles.slice(0, remaining);
    if (imageFiles.length > remaining) {
      pushToast({ kind: 'info', title: `最多附加 ${MAX_AI_IMAGES} 张图片，已截取前 ${remaining} 张` });
    }

    const prepared: AIImageAttachment[] = [];
    for (const file of targets) {
      try {
        prepared.push(await prepareImageAttachment(file));
      } catch (err) {
        pushToast({ kind: 'error', title: '添加图片失败', detail: (err as Error).message });
      }
    }
    if (prepared.length > 0) {
      setPendingImages((prev) => [...prev, ...prepared].slice(0, MAX_AI_IMAGES));
    }
  };

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files: File[] = [];
    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }
    if (files.length === 0 && e.clipboardData?.files) {
      for (let i = 0; i < e.clipboardData.files.length; i++) {
        const file = e.clipboardData.files[i];
        if (file.type.startsWith('image/')) {
          files.push(file);
        }
      }
    }
    if (files.length === 0) return;

    const plainText = e.clipboardData?.getData('text/plain') || '';
    if (!plainText) {
      e.preventDefault();
    }
    void addImageFiles(files);
  };

  const runPrompt = async (
    promptText: string,
    task = 'chat',
    overrideContextText?: string,
    attachments: AIImageAttachment[] = [],
    overrideContext?: AIContextPayload
  ) => {
    const trimmed = promptText.trim();
    if (!trimmed && attachments.length === 0) return;
    manualStopRef.current = false;
    if (abortRef.current) {
      markActiveRunInterrupted('已按新指令中断');
      abortRef.current.abort();
    }

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const requestContext = overrideContext ?? activeContext;
    const requestApplyHandler = overrideContext ? aiApplyHandler : activeApplyHandler;
    const targetBucket = getContextBucketKey(requestContext);
    const currentTurns = turnsByBucket[targetBucket] ?? loadSavedTurns(targetBucket);

    const userTurnId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const assistantTurnId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const startedAt = Date.now();
    activeRunRef.current = { bucketKey: targetBucket, turnId: assistantTurnId, startedAt };
    let recordedThinkingMs: number | undefined;
    let recordedDurationMs: number | undefined;

    const history: AIChatMessage[] = currentTurns
      .filter(
        (t) =>
          (t.content.trim() ||
            (t.images && t.images.length > 0) ||
            t.toolEvents?.some((ev) => ev.phase === 'done')) &&
          !t.error
      )
      .slice(-8)
      .map((t) => {
        let msgContent = t.content;
        if (t.images && t.images.length > 0) {
          const tag = `[附带 ${t.images.length} 张图片]`;
          msgContent = msgContent.trim() ? `${tag} ${msgContent}` : tag;
        }
        if (t.role === 'assistant' && t.toolEvents && t.toolEvents.length > 0) {
          const doneLabels = t.toolEvents
            .filter((ev) => ev.phase === 'done' && !ev.id.endsWith('-prep'))
            .slice(-6)
            .map((ev) => `- ${ev.label}${ev.summary ? ` (${ev.summary})` : ''}`);
          if (doneLabels.length > 0) {
            const prefix = `[已执行的只读查询记录:\n${doneLabels.join('\n')}]\n`;
            msgContent = prefix + msgContent;
          }
        }
        return { role: t.role, content: msgContent.trim() };
      });

    const ctxText =
      overrideContextText !== undefined
        ? overrideContextText
        : includeContext && requestContext
          ? requestContext.resolveFullText
            ? requestContext.resolveFullText()
            : requestContext.text
          : '';

    const activeScope: 'current' | 'connection' | 'none' = !includeContext
      ? 'none'
      : scope;

    const scopeTag =
      includeContext && requestContext
        ? `${requestContext.label}${requestContext.connectionId ? (scope === 'connection' ? ' · 全连接' : ' · 当前库') : ''}`
        : undefined;

    const turnImages: ChatTurnImage[] | undefined =
      attachments.length > 0
        ? attachments.map((im) => ({
            name: im.name,
            mime_type: im.mime_type,
            previewUrl: im.data,
            thumbUrl: im.thumb_url,
          }))
        : undefined;

    updateBucketTurns(targetBucket, (prev) => [
      ...prev,
      {
        id: userTurnId,
        role: 'user',
        content: trimmed,
        images: turnImages,
        contextLabel: scopeTag,
      },
      { id: assistantTurnId, role: 'assistant', content: '', startedAt },
    ]);
    setInput('');
    setPendingImages([]);
    setNowMs(startedAt);
    setActiveTurnId(assistantTurnId);
    setStreaming(true);
    scrollToBottom();

    const resolvedAI = resolveEffectiveAIParams(
      settings.aiProvider,
      settings.aiSpeedMode,
      settings.aiModel,
      settings.aiEffort
    );

    try {
      await streamAIChat(
        {
          provider: settings.aiProvider,
          custom_paths: settings.aiCustomPaths,
          model: resolvedAI.model,
          effort: resolvedAI.effort,
          custom_instruction: settings.aiCustomInstruction,
          task,
          prompt: trimmed,
          images:
            attachments.length > 0
              ? attachments.map((im) => ({
                  name: im.name,
                  mime_type: im.mime_type,
                  data: im.data,
                }))
              : undefined,
          context: ctxText,
          connection_id: includeContext ? requestContext?.connectionId : undefined,
          scope: activeScope,
          active_target: requestContext?.activeTarget,
          workspace_root: includeContext ? requestContext?.workspaceRoot : undefined,
          can_edit_doc:
            (requestContext?.source === 'editor' || requestContext?.source === 'diary') &&
            Boolean(requestApplyHandler),
          history,
        },
        {
          onMeta: (meta) => {
            setLastMeta(meta);
            if (meta.memory) {
              setMemory(meta.memory);
              setNotesDraft(meta.memory.notes || '');
            }
            updateBucketTurns(targetBucket, (prev) =>
              prev.map((t) => (t.id === assistantTurnId ? { ...t, meta } : t))
            );
          },
          onDocEdit: (edit) => {
            if (!requestApplyHandler) return;
            const res = requestApplyHandler(edit.content, edit.mode);
            const editId = `${assistantTurnId}-doc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
            if (res && typeof res === 'object' && typeof res.undo === 'function') {
              docEditUndoRef.current.set(editId, res.undo);
            }
            const docTitle =
              (res && typeof res === 'object' && res.docTitle) ||
              requestContext?.label.replace(/^编辑器\s*·\s*/, '') ||
              '当前文档';
            updateBucketTurns(targetBucket, (prev) =>
              prev.map((t) =>
                t.id === assistantTurnId
                  ? {
                      ...t,
                      docEdits: [
                        ...(t.docEdits ?? []),
                        {
                          id: editId,
                          mode: edit.mode,
                          docTitle,
                          charCount: edit.content.length,
                        },
                      ],
                    }
                  : t
              )
            );
            scrollToBottom();
          },
          onTool: (tool) => {
            updateBucketTurns(targetBucket, (prev) =>
              prev.map((t) => {
                if (t.id !== assistantTurnId) return t;
                const list = [...(t.toolEvents ?? [])];
                if (tool.id.endsWith('-prep') && tool.phase === 'done') {
                  return { ...t, toolEvents: list.filter((item) => item.id !== tool.id) };
                }
                const existingIdx = list.findIndex((item) => item.id === tool.id);
                if (existingIdx >= 0) {
                  list[existingIdx] = tool;
                } else {
                  list.push(tool);
                }
                return { ...t, toolEvents: list };
              })
            );
            scrollToBottom();
          },
          onDelta: (chunk) => {
            if (recordedThinkingMs === undefined) {
              recordedThinkingMs = Math.max(0, Date.now() - startedAt);
            }
            const tMs = recordedThinkingMs;
            updateBucketTurns(targetBucket, (prev) =>
              prev.map((t) =>
                t.id === assistantTurnId
                  ? {
                      ...t,
                      content: t.content + chunk,
                      thinkingMs: t.thinkingMs ?? tMs,
                    }
                  : t
              )
            );
            scrollToBottom();
          },
          onKBUpdate: (info) => {
            const connId = requestContext?.connectionId;
            setMemory((prev) => (prev ? { ...prev, kb_count: info.count } : { exists: false, kb_count: info.count }));
            if (connId && connId === activeContext?.connectionId) {
              api
                .aiKBList(connId)
                .then((kbRes) => setKbEntries(kbRes.entries || []))
                .catch(() => {});
            }
          },
          onDone: (durationMs) => {
            const dMs = durationMs > 0 ? durationMs : Math.max(0, Date.now() - startedAt);
            recordedDurationMs = dMs;
            updateBucketTurns(targetBucket, (prev) =>
              prev.map((t) =>
                t.id === assistantTurnId
                  ? {
                      ...t,
                      thinkingMs: t.thinkingMs ?? dMs,
                      durationMs: dMs,
                    }
                  : t
              )
            );
          },
        },
        ctrl.signal
      );
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = (err as Error).message || '请求失败';
        const elapsed = Math.max(0, Date.now() - startedAt);
        const tMs = recordedThinkingMs ?? elapsed;
        const dMs = recordedDurationMs ?? elapsed;
        updateBucketTurns(targetBucket, (prev) =>
          prev.map((t) =>
            t.id === assistantTurnId
              ? { ...t, error: msg, thinkingMs: t.thinkingMs ?? tMs, durationMs: t.durationMs ?? dMs }
              : t
          )
        );
      }
    } finally {
      if (abortRef.current === ctrl) {
        const elapsed = Math.max(0, Date.now() - startedAt);
        const finalDur = recordedDurationMs ?? elapsed;
        if (recordedThinkingMs === undefined || recordedDurationMs === undefined) {
          updateBucketTurns(targetBucket, (prev) =>
            prev.map((t) =>
              t.id === assistantTurnId
                ? {
                    ...t,
                    thinkingMs: t.thinkingMs ?? elapsed,
                    durationMs: t.durationMs ?? finalDur,
                  }
                : t
            )
          );
        }
        if (activeRunRef.current?.turnId === assistantTurnId) {
          activeRunRef.current = null;
        }
        abortRef.current = null;
        setActiveTurnId(null);
        setStreaming(false);

        if (!manualStopRef.current && !ctrl.signal.aborted && queuedPromptsRef.current.length > 0) {
          const [nextItem, ...rest] = queuedPromptsRef.current;
          setQueuedPrompts(rest);
          setTimeout(() => {
            void runPrompt(nextItem.prompt, nextItem.task, nextItem.contextText, nextItem.images ?? []);
          }, 30);
        }
      }
    }
  };

  const handleComposerSend = (forceInterrupt = false) => {
    const trimmed = input.trim();
    const imagesToSend = pendingImages;
    if (!trimmed && imagesToSend.length === 0) return;
    if (!streaming || forceInterrupt || settings.aiSendWhileBusy === 'interrupt') {
      void runPrompt(trimmed, 'chat', undefined, imagesToSend);
      return;
    }
    const ctxText = includeContext && activeContext ? activeContext.text : undefined;
    setQueuedPrompts((prev) => [
      ...prev,
      {
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        bucketKey: historyBucketKey,
        prompt: trimmed,
        images: imagesToSend.length > 0 ? imagesToSend : undefined,
        task: 'chat',
        contextText: ctxText,
      },
    ]);
    setInput('');
    setPendingImages([]);
  };

  useEffect(() => {
    if (!aiDrawerOpen || !aiPendingRequest) return;
    const req = aiPendingRequest;
    clearAIPendingRequest();
    if (
      req.context &&
      pinnedSnapshot &&
      getContextBucketKey(req.context) !== getContextBucketKey(pinnedSnapshot.context)
    ) {
      setPinnedSnapshot(null);
    }
    if (req.autoSend) {
      void runPrompt(req.prompt, req.task, req.context?.text, [], req.context);
    } else {
      setInput(req.prompt);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiDrawerOpen, aiPendingRequest]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        useWorkspaceStore.getState().toggleAIDrawer();
      } else if (e.key === 'Escape' && previewImage) {
        e.preventDefault();
        setPreviewImage(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewImage]);

  const activeProviderLabel = useMemo(() => {
    if (settings.aiProvider === 'auto') {
      return lastMeta ? `自动 (${lastMeta.provider})` : '自动首选 (agy)';
    }
    return settings.aiProvider;
  }, [settings.aiProvider, lastMeta]);

  const starterPrompts = useMemo(() => {
    if (activeContext?.source === 'es') {
      return [
        '列出当前索引有哪些关键字段及类型',
        '帮我写一个近 24 小时按小时统计的聚合 DSL',
        '排查为什么查询没有命中数据',
      ];
    }
    if (activeContext?.source === 'ssh') {
      return [
        '查看占用 8080 端口的进程和启动路径',
        '按占用空间从大到小排查当前目录',
        '查看最近 100 行系统错误日志',
      ];
    }
    if (activeContext?.source === 'editor') {
      return [
        '提炼当前文本/报错日志的核心问题',
        '检查这份配置有没有明显遗漏或风险',
      ];
    }
    if (activeContext?.source === 'diary') {
      return [
        '提炼这篇日记的核心要点与未完成待办',
        '把当前内容润色成更清晰的工作复盘，并直接写入日记',
        '基于今天的记录给我 3 个有价值的复盘提问',
      ];
    }
    return [
      '帮我查找用户或手机号字段在哪个库哪张表',
      '帮我梳理当前库各核心表的用途与关联关系',
      '根据当前表结构写一条分页条件查询 SQL',
    ];
  }, [activeContext?.source]);

  if (!aiDrawerOpen) return null;

  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    setResizing(true);
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(680, Math.max(320, Math.round(startW - (ev.clientX - startX))));
      setWidth(next);
      try {
        localStorage.setItem(AI_DRAWER_WIDTH_KEY, String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const hasConnMemoryCap = Boolean(
    activeContext?.connectionId &&
      (activeContext.source === 'sql' || activeContext.source === 'es')
  );

  return (
    <aside
      style={{ width: `${width}px` }}
      className={`relative flex h-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-panel)]/95 backdrop-blur-md shadow-[inset_1px_0_0_var(--specular-edge)] ${
        resizing ? 'select-none' : ''
      }`}
    >
      {/* Left resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        title="左右拖拽调整 AI 助手面板宽度"
        onPointerDown={handleResizeStart}
        onDoubleClick={() => setWidth(DEFAULT_DRAWER_WIDTH)}
        className={`absolute top-0 left-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors ${
          resizing ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
        }`}
      />

      {/* Top Header (clean title without inline dropdown crowding) */}
      <div className="relative flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/90 px-3">
        {streaming && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden"
          >
            <div className="devdock-laser-beam" />
          </div>
        )}
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)] ${
              streaming ? 'devdock-ai-streaming' : ''
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <span className="text-xs font-semibold text-[var(--text-primary)] whitespace-nowrap">
            AI 助手
          </span>
          {streaming && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-1.5 py-px font-mono-code text-[10px] font-medium text-[var(--accent)]">
              <span className="devdock-heartbeat h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              推理中
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasConnMemoryCap && (
            <>
              <button
                type="button"
                title={
                  memory?.exists && (memory.table_count ?? 0) > 0
                    ? `连接知识库（已记住 ${memory.db_count ?? 0} 库 · ${memory.table_count ?? 0} 表 · ${memory.field_count ?? 0} 字段）`
                    : '打开本连接知识库与结构记忆'
                }
                onClick={() => setMemoryPanelOpen((v) => !v)}
                className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium cursor-pointer transition-colors ${
                  memoryPanelOpen
                    ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <BookOpen className="h-3 w-3" />
                <span>知识库</span>
                {(kbEntries.length > 0 || (memory?.kb_count ?? 0) > 0) && (
                  <span className="rounded bg-[var(--accent-soft)] px-1 font-mono-code text-[10px] text-[var(--accent)] tabular-nums">
                    {kbEntries.length || memory?.kb_count}
                  </span>
                )}
              </button>
              <button
                type="button"
                disabled={syncingMemory}
                onClick={() => void handleSyncMemory()}
                title={
                  memory?.exists && (memory.table_count ?? 0) > 0
                    ? `同步全连接库表结构并更新自动知识（当前 ${memory.db_count ?? 0} 库 · ${memory.table_count ?? 0} 表 · ${memory.field_count ?? 0} 字段）`
                    : '扫描整条连接所有库表结构并初始化知识库'
                }
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] disabled:opacity-50 cursor-pointer transition-colors"
              >
                <RefreshCw className={`h-3 w-3 ${syncingMemory ? 'animate-spin text-[var(--accent)]' : ''}`} />
              </button>
            </>
          )}
          <button
            type="button"
            title="清空当前对话记录"
            onClick={() => {
              abortRef.current?.abort();
              updateBucketTurns(historyBucketKey, () => []);
              setStreaming(false);
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            <Trash2 className="h-3 w-3" />
            <span>清空</span>
          </button>
          <button
            type="button"
            title={`关闭 AI 助手 (${formatShortcut('J')})`}
            onClick={closeAIDrawer}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Expandable Connection Knowledge Base & Schema Memory Drawer */}
      {memoryPanelOpen && hasConnMemoryCap && (() => {
        const q = kbSearch.trim().toLowerCase();
        const filteredKB = q
          ? kbEntries.filter(
              (e) =>
                e.title.toLowerCase().includes(q) ||
                e.tags.toLowerCase().includes(q) ||
                e.content.toLowerCase().includes(q)
            )
          : kbEntries;

        return (
          <div className="border-b border-[var(--border-strong)] bg-[var(--bg-sidebar)] p-3 space-y-2.5 text-xs shrink-0 max-h-[54vh] flex flex-col">
            <div className="flex items-center justify-between gap-2 shrink-0">
              <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)] truncate">
                <BookOpen className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">连接知识库（仅对当前连接生效）</span>
              </span>
              <button
                type="button"
                onClick={() => setMemoryPanelOpen(false)}
                className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] pb-1.5 shrink-0 text-[11px]">
              <button
                type="button"
                onClick={() => setMemoryTab('kb')}
                className={`rounded-md px-2 py-1 font-medium cursor-pointer transition-colors ${
                  memoryTab === 'kb'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                知识条目 ({kbEntries.length})
              </button>
              <button
                type="button"
                onClick={() => setMemoryTab('import')}
                className={`rounded-md px-2 py-1 font-medium cursor-pointer transition-colors ${
                  memoryTab === 'import'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                批量导入
              </button>
              <button
                type="button"
                onClick={() => setMemoryTab('schema')}
                className={`rounded-md px-2 py-1 font-medium cursor-pointer transition-colors ${
                  memoryTab === 'schema'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                结构与备注
              </button>
            </div>

            {memoryTab === 'kb' && (
              <div className="flex-1 min-h-0 flex flex-col gap-2">
                {kbEditorOpen ? (
                  <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 overflow-y-auto">
                    <div className="flex items-center justify-between gap-2">
                      <select
                        value={kbFormCategory}
                        onChange={(e) => setKbFormCategory(e.target.value as AIKBCategory)}
                        className="h-7 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] outline-none"
                      >
                        {Object.entries(KB_CATEGORY_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => setKbEditorOpen(false)}
                        className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                    <input
                      type="text"
                      value={kbFormTitle}
                      onChange={(e) => setKbFormTitle(e.target.value)}
                      placeholder="标题，例如：工号关联企业微信账号链路"
                      className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="text"
                      value={kbFormTags}
                      onChange={(e) => setKbFormTags(e.target.value)}
                      placeholder="关联表名/关键词（逗号分隔，留空自动提取）：sys_user, wework_user, 工号"
                      className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                    />
                    <textarea
                      rows={4}
                      value={kbFormContent}
                      onChange={(e) => setKbFormContent(e.target.value)}
                      placeholder="填写表关联方式、字段含义、数仓方言规则或常用 SQL 模板..."
                      className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-xs outline-none focus:border-[var(--accent)]"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={kbSaving}
                        onClick={() => void handleSaveKBEntry()}
                        className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        {kbSaving ? '保存中...' : kbEditingId ? '保存修改' : '添加到知识库'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="relative flex-1">
                        <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                          type="text"
                          value={kbSearch}
                          onChange={(e) => setKbSearch(e.target.value)}
                          placeholder="搜索表名、字段、业务关键词..."
                          className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] pl-6 pr-2 text-[11px] outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <button
                        type="button"
                        title="根据当前连接库表结构重新生成自动知识（保留手动与自动学习条目）"
                        onClick={async () => {
                          const connId = activeContext?.connectionId;
                          if (!connId) return;
                          setKbLoading(true);
                          try {
                            const res = await api.aiKBRebuild(connId);
                            setKbEntries(res.entries || []);
                            setMemory((prev) =>
                              prev ? { ...prev, kb_count: res.count } : { exists: false, kb_count: res.count }
                            );
                            pushToast({ kind: 'success', title: `已自动生成 ${res.count} 条连接知识` });
                          } catch (e) {
                            pushToast({ kind: 'error', title: '生成失败', detail: (e as Error).message });
                          } finally {
                            setKbLoading(false);
                          }
                        }}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>重建</span>
                      </button>
                      <button
                        type="button"
                        onClick={openNewKBForm}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-[var(--accent)] px-2 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        <span>新增</span>
                      </button>
                    </div>

                    <div className="flex-1 min-h-0 max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
                      {kbLoading ? (
                        <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                          加载知识库...
                        </div>
                      ) : filteredKB.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)]/60 p-3 text-center text-[11px] text-[var(--text-muted)] space-y-1">
                          <div>{kbEntries.length === 0 ? '本连接暂无知识条目' : '没有匹配的知识条目'}</div>
                          <div>可点「重建」从库表结构自动生成，对话查询后也会自动学习沉淀</div>
                        </div>
                      ) : (
                        filteredKB.map((entry) => (
                          <div
                            key={entry.id}
                            className="group/kb rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 space-y-1"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                                  {KB_CATEGORY_LABELS[entry.category] || '规则'}
                                </span>
                                <span className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 py-0.5 text-[10px] text-[var(--text-muted)]">
                                  {KB_SOURCE_LABELS[entry.source] || '手动'}
                                </span>
                                <span className="truncate font-medium text-[var(--text-primary)]" title={entry.title}>
                                  {entry.title}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0 opacity-70 group-hover/kb:opacity-100">
                                <button
                                  type="button"
                                  title="编辑"
                                  onClick={() => openEditKBForm(entry)}
                                  className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="删除"
                                  onClick={() => void handleDeleteKBEntry(entry.id)}
                                  className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                            {entry.tags && (
                              <div className="truncate font-mono-code text-[10px] text-[var(--text-muted)]">
                                {entry.tags}
                              </div>
                            )}
                            <div className="line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                              {entry.content}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {memoryTab === 'import' && (
              <div className="space-y-2 overflow-y-auto">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                  <span>支持粘贴或上传 Markdown / SQL 文档（自动按 `#` 标题拆分条目录入）</span>
                  <input
                    ref={kbFileInputRef}
                    type="file"
                    accept=".md,.markdown,.sql,.txt"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      void file.text().then((txt) => handleImportKB(txt, file.name));
                    }}
                  />
                  <button
                    type="button"
                    disabled={kbImporting}
                    onClick={() => kbFileInputRef.current?.click()}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Upload className="h-3 w-3" />
                    <span>选文件</span>
                  </button>
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="text-[var(--text-muted)]">默认分类：</span>
                  <select
                    value={kbImportCategory}
                    onChange={(e) => setKbImportCategory(e.target.value as AIKBCategory)}
                    className="h-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[11px] outline-none"
                  >
                    {Object.entries(KB_CATEGORY_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  rows={5}
                  value={kbImportText}
                  onChange={(e) => setKbImportText(e.target.value)}
                  placeholder={`示例：\n## 企微与工号关联\n- 员工主表 sys_user.sys_user_code 对应工号\n- 企微表 wework_user 通过 sys_user_id 关联\n\n## 数仓查询规范\n- Doris 连接禁用 DESCRIBE，改查 information_schema.columns`}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={kbImporting || !kbImportText.trim()}
                    onClick={() => void handleImportKB()}
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    {kbImporting ? '导入中...' : '解析并导入知识库'}
                  </button>
                </div>
              </div>
            )}

            {memoryTab === 'schema' && (
              <div className="space-y-2 overflow-y-auto">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                  <span className="tabular-nums">
                    {memory?.exists && (memory.table_count ?? 0) > 0
                      ? `已记住 ${memory.db_count ?? 0} 库 · ${memory.table_count ?? 0} 表/索引 · ${memory.field_count ?? 0} 字段`
                      : '尚未扫描全连接结构（首次提问自动扫描）'}
                  </span>
                  <button
                    type="button"
                    disabled={syncingMemory}
                    onClick={() => void handleSyncMemory()}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <RefreshCw className={`h-2.5 w-2.5 ${syncingMemory ? 'animate-spin' : ''}`} />
                    <span>{syncingMemory ? '扫描中' : '同步结构'}</span>
                  </button>
                </div>
                {memory?.items && memory.items.length > 0 && (
                  <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto">
                    {memory.items.map((item) => (
                      <span
                        key={item}
                        className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-secondary)]"
                      >
                        {item}
                      </span>
                    ))}
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    补充速记（每次提问自动携带）
                  </label>
                  <textarea
                    rows={3}
                    value={notesDraft}
                    onChange={(e) => setNotesDraft(e.target.value)}
                    placeholder="例如：用户主表在 ry-cloud.sys_user；订单表在 pms_db.orders，通过 user_id 关联"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-xs outline-none focus:border-[var(--border-strong)]"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={async () => {
                        if (!activeContext?.connectionId) return;
                        await api.aiMemoryDelete(activeContext.connectionId);
                        setMemory((prev) => ({ exists: false, kb_count: prev?.kb_count ?? kbEntries.length }));
                        setNotesDraft('');
                        pushToast({ kind: 'info', title: '已清空该连接库表快照' });
                      }}
                      className="text-[11px] text-[var(--danger)] hover:underline cursor-pointer"
                    >
                      清空结构缓存
                    </button>
                    {kbEntries.length > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!activeContext?.connectionId) return;
                          await api.aiKBClear(activeContext.connectionId);
                          setKbEntries([]);
                          setMemory((prev) => (prev ? { ...prev, kb_count: 0 } : prev));
                          pushToast({ kind: 'info', title: '已清空该连接知识库' });
                        }}
                        className="text-[11px] text-[var(--danger)] hover:underline cursor-pointer"
                      >
                        清空知识库
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={savingNotes}
                    onClick={() => void handleSaveNotes()}
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                  >
                    {savingNotes ? '保存中...' : '保存速记'}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Conversation Stream */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 py-4 space-y-4 text-xs">
        {turns.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-3 space-y-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                有什么可以帮你？
              </div>
              <p className="text-[11px] leading-relaxed text-[var(--text-muted)] max-w-64">
                直连本机 <code className="font-mono-code text-[var(--accent)]">agy</code> CLI，支持跨库只读直查与持久记住表属性（单条 SQL 超过 60s 断连，绝不写入）。
              </p>
            </div>
            <div className="w-full max-w-xs space-y-1.5 pt-1">
              {starterPrompts.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void runPrompt(q)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-left text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn, turnIdx) =>
            turn.role === 'user' ? (
              <div key={turn.id} className="flex flex-col items-end gap-1.5">
                {turn.images && turn.images.length > 0 && (
                  <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
                    {turn.images.map((im, idx) =>
                      im.previewUrl ? (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setPreviewImage(im.previewUrl)}
                          title={im.name || '点击查看大图'}
                          className="h-16 w-16 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] shadow-xs transition-transform hover:scale-[1.02] cursor-pointer"
                        >
                          <img
                            src={im.previewUrl}
                            alt={im.name || '附件图片'}
                            className="h-full w-full object-cover"
                          />
                        </button>
                      ) : (
                        <span
                          key={idx}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-muted)]"
                        >
                          [图片 {im.name || idx + 1}]
                        </span>
                      )
                    )}
                  </div>
                )}
                {turn.content && (
                  <div
                    title={turn.contextLabel ? `上下文：${turn.contextLabel}` : undefined}
                    className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[var(--accent-soft)] border border-[var(--accent)]/20 px-3.5 py-2 text-[12.5px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words"
                  >
                    {turn.content}
                  </div>
                )}
              </div>
            ) : (
              <div key={turn.id} className="group flex flex-col gap-2">
                {/* Assistant header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Sparkles className="h-3 w-3" />
                    </span>
                    <span className="text-[11px] font-medium text-[var(--text-secondary)] truncate">
                      {turn.meta?.name || activeProviderLabel}
                    </span>
                    {streaming && activeTurnId === turn.id ? (
                      <span
                        title={
                          turn.thinkingMs !== undefined
                            ? `首字响应 ${(turn.thinkingMs / 1000).toFixed(1)}s`
                            : undefined
                        }
                        className="shrink-0 font-mono-code text-[11px] text-[var(--accent)] tabular-nums"
                      >
                        · 进行中 {(Math.max(0, nowMs - (turn.startedAt || nowMs)) / 1000).toFixed(1)}s
                      </span>
                    ) : turn.durationMs !== undefined ? (
                      <span
                        title={
                          turn.thinkingMs !== undefined
                            ? `总耗时 ${(turn.durationMs / 1000).toFixed(1)}s · 首字 ${(turn.thinkingMs / 1000).toFixed(1)}s`
                            : `总耗时 ${(turn.durationMs / 1000).toFixed(1)}s`
                        }
                        className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums"
                      >
                        · 耗时 {(turn.durationMs / 1000).toFixed(1)}s
                      </span>
                    ) : turn.thinkingMs !== undefined ? (
                      <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                        · 已思考 {(turn.thinkingMs / 1000).toFixed(1)}s
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {turn.content.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard
                            ?.writeText(turn.content)
                            .then(() => pushToast({ kind: 'info', title: '已复制整条回复' }))
                            .catch(() => {});
                        }}
                        title="复制整条回答"
                        className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity"
                      >
                        <Copy className="h-2.5 w-2.5" />
                      </button>
                    )}
                    {turn.content.trim() && hasConnMemoryCap && (
                      <button
                        type="button"
                        onClick={() => void handleRememberTurn(turn, turnIdx)}
                        title="将本条发现的表关系与查询逻辑沉淀到本连接知识库"
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] cursor-pointer transition-all ${
                          savedTurnIds[turn.id]
                            ? 'bg-[var(--success-soft)] text-[var(--success)] opacity-100'
                            : 'opacity-0 group-hover:opacity-100 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--accent)]/40 hover:text-[var(--accent)]'
                        }`}
                      >
                        {savedTurnIds[turn.id] ? (
                          <BookmarkCheck className="h-2.5 w-2.5" />
                        ) : (
                          <BookmarkPlus className="h-2.5 w-2.5" />
                        )}
                        <span>{savedTurnIds[turn.id] ? '已沉淀' : '沉淀'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Assistant content stream */}
                <div className="pl-6.5 space-y-2.5">
                  {turn.toolEvents && turn.toolEvents.length > 0 && (() => {
                    const events = turn.toolEvents;
                    const realEvents = events.filter((e) => !e.id.endsWith('-prep'));
                    const displayEvents = realEvents.length > 0 ? realEvents : events;
                    const runningEv = [...displayEvents].reverse().find((e) => e.phase === 'running');
                    const doneCount = displayEvents.filter((e) => e.phase === 'done').length;
                    const errorCount = displayEvents.filter((e) => e.phase === 'error').length;
                    const totalMs = displayEvents.reduce((acc, ev) => {
                      if (typeof ev.duration_ms === 'number' && ev.duration_ms >= 0) {
                        return acc + ev.duration_ms;
                      }
                      if (!ev.summary) return acc;
                      const m = ev.summary.match(/(\d+)\s*ms/);
                      return m ? acc + Number(m[1]) : acc;
                    }, 0);
                    const isExpanded = Boolean(expandedToolTurns[turn.id]);

                    return (
                      <div className="relative overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 text-[11px] shadow-[inset_0_1px_0_var(--specular-edge)]">
                        {runningEv && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] overflow-hidden"
                          >
                            <div className="devdock-laser-beam" />
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedToolTurns((prev) => ({
                              ...prev,
                              [turn.id]: !isExpanded,
                            }))
                          }
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--bg-hover)]/60 cursor-pointer transition-colors"
                          title={isExpanded ? '点击收起只读查询过程明细' : '点击展开只读查询过程明细'}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                runningEv
                                  ? 'devdock-heartbeat bg-[var(--accent)]'
                                  : errorCount > 0
                                    ? 'bg-[var(--danger)]'
                                    : 'bg-[var(--success)]'
                              }`}
                              style={
                                runningEv
                                  ? { boxShadow: '0 0 8px var(--accent-glow)' }
                                  : errorCount === 0
                                    ? { boxShadow: '0 0 6px var(--success)' }
                                    : undefined
                              }
                            />
                            {runningEv ? (
                              <span className="truncate text-[var(--text-secondary)]">
                                {runningEv.engine === 'editor' ? (
                                  <span className="text-[var(--text-primary)]">{runningEv.label}</span>
                                ) : (
                                  <>
                                    {runningEv.engine === 'fs' ? '正在读取工作区' : '正在执行只读查询'}
                                    {doneCount > 0 ? `（已完成 ${doneCount} 条）` : ''}：
                                    <span className="font-mono-code text-[var(--text-primary)]">
                                      {runningEv.label}
                                    </span>
                                  </>
                                )}
                              </span>
                            ) : (
                              <span className="truncate text-[var(--text-secondary)]">
                                {doneCount > 0
                                  ? displayEvents.some((e) => e.engine === 'fs')
                                    ? `已读取 ${doneCount} 次工作区文件`
                                    : `已执行 ${doneCount} 次只读查询`
                                  : '只读查询记录'}
                                {totalMs > 0 && (
                                  <span className="font-mono-code text-[var(--text-muted)] tabular-nums">
                                    {' '}· 累计 {formatDurationMs(totalMs)}
                                  </span>
                                )}
                                {errorCount > 0 && (
                                  <span className="text-[var(--danger)]">
                                    {' '}· {errorCount} 条异常/拦截
                                  </span>
                                )}
                              </span>
                            )}
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-[var(--text-muted)]">
                            <span>{isExpanded ? '收起' : `管线 (${displayEvents.length})`}</span>
                            {isExpanded ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                          </span>
                        </button>

                        {isExpanded && (
                          <div className="max-h-60 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/55 px-3 py-2.5">
                            <div className="relative pl-4 space-y-2.5">
                              {/* Vertical neural pipeline spine */}
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute left-[4px] top-1.5 bottom-1.5 w-px"
                                style={{
                                  background:
                                    'linear-gradient(180deg, var(--success) 0%, var(--accent) 65%, var(--border-subtle) 100%)',
                                }}
                              />
                              {displayEvents.map((ev) => (
                                <div key={ev.id} className="relative flex flex-col gap-0.5">
                                  <span
                                    className={`absolute -left-[15px] top-[5px] h-2 w-2 rounded-full border border-[var(--bg-panel)] ${
                                      ev.phase === 'running'
                                        ? 'devdock-heartbeat bg-[var(--accent)]'
                                        : ev.phase === 'error'
                                          ? 'bg-[var(--danger)]'
                                          : 'bg-[var(--success)]'
                                    }`}
                                    style={
                                      ev.phase === 'running'
                                        ? { boxShadow: '0 0 8px var(--accent-glow)' }
                                        : ev.phase === 'done'
                                          ? { boxShadow: '0 0 6px rgba(45,212,156,0.55)' }
                                          : undefined
                                    }
                                  />
                                  <div className="flex items-center justify-between gap-2 min-w-0">
                                    <span
                                      className="truncate font-mono-code text-[11px] text-[var(--text-primary)]"
                                      title={ev.label}
                                    >
                                      {ev.label}
                                    </span>
                                    {typeof ev.duration_ms === 'number' && ev.duration_ms >= 0 && (
                                      <span className="shrink-0 rounded bg-[var(--bg-panel)] px-1.5 py-px font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums">
                                        {formatDurationMs(ev.duration_ms)}
                                      </span>
                                    )}
                                  </div>
                                  {ev.summary && (
                                    <div
                                      className={`text-[11px] truncate ${
                                        ev.phase === 'error' ? 'text-[var(--danger)]' : 'text-[var(--text-muted)]'
                                      }`}
                                      title={ev.summary}
                                    >
                                      {ev.summary}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {turn.docEdits && turn.docEdits.length > 0 && (
                    <div className="space-y-1">
                      {turn.docEdits.map((ed) => {
                        const undoFn = docEditUndoRef.current.get(ed.id);
                        return (
                          <div
                            key={ed.id}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                              ed.undone
                                ? 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
                                : 'border-[var(--success)]/30 bg-[var(--success-soft)] text-[var(--text-primary)]'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <FilePenLine
                                className={`h-3.5 w-3.5 shrink-0 ${
                                  ed.undone ? 'text-[var(--text-muted)]' : 'text-[var(--success)]'
                                }`}
                              />
                              <span className="truncate">
                                {ed.undone ? '已撤销写入' : ed.mode === 'replace' ? '已更新文档' : '已追加到文档'}{' '}
                                <span className="font-medium">{ed.docTitle}</span>
                                <span className="ml-1 text-[var(--text-muted)] tabular-nums">
                                  ({ed.charCount} 字)
                                </span>
                              </span>
                            </div>
                            {!ed.undone && undoFn && (
                              <button
                                type="button"
                                onClick={() => {
                                  undoFn();
                                  docEditUndoRef.current.delete(ed.id);
                                  updateBucketTurns(historyBucketKey, (prev) =>
                                    prev.map((t) =>
                                      t.id === turn.id
                                        ? {
                                            ...t,
                                            docEdits: t.docEdits?.map((item) =>
                                              item.id === ed.id ? { ...item, undone: true } : item
                                            ),
                                          }
                                        : t
                                    )
                                  );
                                }}
                                className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                              >
                                <RotateCcw className="h-2.5 w-2.5" />
                                <span>撤销</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {turn.content ? (
                    splitMarkdownSegments(turn.content).map((seg, i) =>
                      seg.kind === 'text' ? (
                        <RichMarkdownText key={i} text={seg.content} />
                      ) : (
                        <div
                          key={i}
                          className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                        >
                          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/80 px-2.5 py-1 text-[11px]">
                            <span className="font-mono-code uppercase text-[var(--text-muted)]">
                              {seg.lang || 'code'}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {activeApplyHandler && (
                                <button
                                  type="button"
                                  onClick={() => activeApplyHandler(seg.content)}
                                  className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)] hover:bg-[var(--accent)]/25 cursor-pointer"
                                >
                                  <CornerDownLeft className="h-2.5 w-2.5" />
                                  {activeContext?.applyLabel || '填入编辑器'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const key = `${turn.id}-${i}`;
                                  navigator.clipboard
                                    ?.writeText(seg.content)
                                    .then(() => {
                                      setCopiedKey(key);
                                      pushToast({ kind: 'info', title: '已复制代码块' });
                                      setTimeout(() => setCopiedKey(null), 1500);
                                    })
                                    .catch(() => {});
                                }}
                                className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                {copiedKey === `${turn.id}-${i}` ? (
                                  <Check className="h-2.5 w-2.5 text-[var(--success)]" />
                                ) : (
                                  <Copy className="h-2.5 w-2.5" />
                                )}
                                复制
                              </button>
                            </div>
                          </div>
                          <pre className="max-h-72 overflow-auto p-2.5 font-mono-code text-[11px] leading-relaxed text-[var(--text-primary)]">
                            {seg.content}
                          </pre>
                        </div>
                      )
                    )
                  ) : turn.interrupted ? (
                    <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--text-muted)]">
                      已中断
                    </div>
                  ) : !turn.error ? (
                    <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
                      <span className="h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse" />
                      <span>正在思考与检索上下文...</span>
                    </div>
                  ) : null}

                  {turn.interrupted && turn.content && (
                    <div className="text-[11px] text-[var(--text-muted)]">· 已按新指示中断继续</div>
                  )}

                  {streaming && activeTurnId === turn.id && turn.content && !turn.error && (
                    <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                      <span>正在继续分析与综合结果...</span>
                    </div>
                  )}

                  {turn.error && (
                    <div className="rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2.5 font-mono-code text-[11px] text-[var(--danger)] break-words">
                      {turn.error}
                    </div>
                  )}
                </div>
              </div>
            )
          )
        )}
      </div>

      {/* Unified Rounded Composer Card */}
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 shrink-0 space-y-2">
        {queuedPrompts.length > 0 && (
          <div className="space-y-1">
            {queuedPrompts.map((q, idx) => (
              <div
                key={q.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[11px] font-medium text-[var(--accent)]">
                    待发送 {idx + 1}
                  </span>
                  <span className="truncate text-[var(--text-secondary)]" title={q.prompt || '[图片]'}>
                    {q.images && q.images.length > 0 ? `[图片×${q.images.length}] ` : ''}
                    {q.prompt || '仅图片提问'}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setQueuedPrompts((prev) => prev.filter((item) => item.id !== q.id));
                      void runPrompt(q.prompt, q.task, q.contextText, q.images ?? []);
                    }}
                    title="立刻打断当前回答并发送这条指令"
                    className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer"
                  >
                    插队发送
                  </button>
                  <button
                    type="button"
                    onClick={() => setQueuedPrompts((prev) => prev.filter((item) => item.id !== q.id))}
                    title="移除这条待发消息"
                    className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div
          onDragOver={(e) => {
            if (e.dataTransfer?.types?.includes('Files')) {
              e.preventDefault();
              setDragOverComposer(true);
            }
          }}
          onDragLeave={() => setDragOverComposer(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverComposer(false);
            const dropped = Array.from(e.dataTransfer?.files ?? []);
            if (dropped.length > 0) {
              void addImageFiles(dropped);
            }
          }}
          className={`rounded-xl border bg-[var(--bg-canvas)] px-3 pt-2 pb-2 transition-colors focus-within:border-[var(--text-muted)] ${
            dragOverComposer
              ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/20'
              : 'border-[var(--border-strong)]'
          }`}
        >
          {activeContext && (
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <div
                  title={
                    includeContext
                      ? hasConnMemoryCap
                        ? `${activeContext.label}（已开启只读直查：写操作全部拦截，单条 SQL 超 60s 断连）`
                        : `当前上下文：${activeContext.label}`
                      : '已暂停携带当前上下文，点击右侧切换重新启用'
                  }
                  className={`inline-flex items-center gap-1.5 min-w-0 rounded-md border px-1.5 py-0.5 transition-colors ${
                    includeContext
                      ? 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]'
                      : 'border-dashed border-[var(--border-subtle)] bg-transparent text-[var(--text-muted)] opacity-70'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      includeContext
                        ? hasConnMemoryCap
                          ? 'bg-[var(--success)]'
                          : 'bg-[var(--accent)]'
                        : 'bg-[var(--text-muted)]'
                    }`}
                  />
                  <span className="truncate font-mono-code text-[10.5px]">
                    @{activeContext.label}
                  </span>
                  {hasConnMemoryCap ? (
                    <select
                      aria-label="切换上下文范围"
                      value={!includeContext ? 'none' : scope}
                      onChange={(e) => {
                        const v = e.target.value as 'connection' | 'current' | 'none';
                        if (v === 'none') {
                          setIncludeContext(false);
                        } else {
                          setIncludeContext(true);
                          setScope(v);
                          try {
                            localStorage.setItem(AI_SCOPE_KEY, v);
                          } catch {
                            // ignore
                          }
                        }
                      }}
                      className="shrink-0 bg-transparent text-[10.5px] font-medium text-[var(--accent)] outline-none cursor-pointer"
                    >
                      <option value="connection" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                        全连接
                      </option>
                      <option value="current" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                        仅当前
                      </option>
                      <option value="none" className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                        不携带
                      </option>
                    </select>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setIncludeContext((v) => !v)}
                      className="shrink-0 text-[10.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      {includeContext ? '携带' : '已忽略'}
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isContextLocked) {
                    setPinnedSnapshot(null);
                  } else if (activeContext) {
                    setPinnedSnapshot({
                      context: activeContext,
                      applyHandler: activeApplyHandler,
                    });
                  }
                }}
                title={
                  isContextLocked
                    ? '已锁定当前上下文与对话，切换标签页不跟随变化；点击解锁'
                    : '锁定当前上下文与对话，切换标签页时不跟随变化'
                }
                aria-pressed={isContextLocked}
                className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[10.5px] cursor-pointer transition-colors ${
                  isContextLocked
                    ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                    : 'border-transparent text-[var(--text-muted)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isContextLocked ? (
                  <>
                    <PinOff className="h-3 w-3" />
                    <span>已锁定</span>
                  </>
                ) : (
                  <Pin className="h-3 w-3" />
                )}
              </button>
            </div>
          )}
          {pendingImages.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {pendingImages.map((img) => (
                <div
                  key={img.id}
                  className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                >
                  <button
                    type="button"
                    onClick={() => setPreviewImage(img.data)}
                    title={`${img.name}（点击查看大图）`}
                    className="h-full w-full cursor-pointer"
                  >
                    <img
                      src={img.data}
                      alt={img.name}
                      className="h-full w-full object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingImages((prev) => prev.filter((item) => item.id !== img.id))
                    }
                    title="移除图片"
                    className="absolute top-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/60 text-white opacity-85 transition-opacity hover:opacity-100 cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={inputRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={handleComposerPaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleComposerSend();
              }
            }}
            placeholder={
              streaming
                ? settings.aiSendWhileBusy === 'queue'
                  ? '生成中：输入补充问题后按 Enter 加入待发队列...'
                  : '生成中：输入新条件后按 Enter 可直接打断并继续...'
                : '提问表结构定位、SQL / DSL 编写或报错排查，支持粘贴截图...'
            }
            className="w-full max-h-44 resize-none overflow-y-auto bg-transparent text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => {
              const selected = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (selected.length > 0) {
                void addImageFiles(selected);
              }
            }}
          />
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="添加图片（也可直接 Cmd/Ctrl+V 粘贴或拖入截图）"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <ImagePlus className="h-3.5 w-3.5" />
              </button>
              <select
                aria-label="切换本机 AI CLI"
                value={settings.aiProvider}
                onChange={(e) => updateSettings({ aiProvider: e.target.value as AIProviderId })}
                title={`当前引擎：${activeProviderLabel}`}
                className="h-6 max-w-44 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-[11px] text-[var(--text-secondary)] outline-none hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <option value="auto">
                  {lastMeta ? `自动 · ${lastMeta.provider}` : '自动 (agy 优先)'}
                </option>
                <option value="agy">agy (Antigravity)</option>
                <option value="claude">claude</option>
                <option value="codex">codex</option>
                <option value="gemini">gemini</option>
                <option value="ollama">ollama</option>
              </select>
              {(settings.aiProvider === 'auto' || settings.aiProvider === 'agy') && (
                <select
                  aria-label="切换响应速度模式"
                  value={settings.aiSpeedMode}
                  onChange={(e) =>
                    updateSettings({ aiSpeedMode: e.target.value as AISpeedMode })
                  }
                  title="极速：Carbon Low（最快查数）；均衡：Neon Medium；深度：Hydrogen High（复杂排障）"
                  className="h-6 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-secondary)] outline-none hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  <option value="fast">极速</option>
                  <option value="balanced">均衡</option>
                  <option value="deep">深度</option>
                  <option value="custom">自定义</option>
                </select>
              )}
              {lastMeta?.version && (
                <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                  {lastMeta.version}
                </span>
              )}
              {input.length >= 4000 && (
                <span
                  title="长文本会通过标准输入及沙箱附件完整传递给 AI，不会被命令行截断"
                  className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums shrink-0"
                >
                  · {(new Blob([input]).size / 1024).toFixed(1)} KB
                </span>
              )}
            </div>
            {streaming ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={stopCurrentRun}
                  title="停止生成"
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--danger-soft)] px-2.5 text-[11px] font-medium text-[var(--danger)] hover:bg-[var(--danger)]/20 cursor-pointer"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>停止</span>
                </button>
                {(input.trim() || pendingImages.length > 0) && (
                  <button
                    type="button"
                    onClick={() => handleComposerSend()}
                    title={
                      settings.aiSendWhileBusy === 'queue'
                        ? '加入待发队列，本轮结束后发送 (Enter)'
                        : '打断当前查询并立刻按新指令继续 (Enter)'
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer transition-colors"
                  >
                    <ArrowUp className="h-3 w-3 stroke-[2.2]" />
                    <span>{settings.aiSendWhileBusy === 'queue' ? '排队' : '插话'}</span>
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={!input.trim() && pendingImages.length === 0}
                onClick={() => handleComposerSend()}
                title="发送 (Enter)"
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <ArrowUp className="h-3.5 w-3.5 stroke-[2.2]" />
              </button>
            )}
          </div>
        </div>
      </div>
      {previewImage &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 p-6"
            onClick={() => setPreviewImage(null)}
          >
            <div className="relative flex max-h-[90vh] max-w-[90vw] items-center justify-center" onClick={(e) => e.stopPropagation()}>
              <img
                src={previewImage}
                alt="图片预览"
                className="max-h-[88vh] max-w-[88vw] w-auto h-auto rounded-xl border border-white/15 object-contain"
              />
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                title="关闭预览 (Esc)"
                className="absolute -top-3 -right-3 flex h-7 w-7 items-center justify-center rounded-full bg-black/80 text-white border border-white/20 hover:bg-black cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>,
          document.body
        )}
    </aside>
  );
};
