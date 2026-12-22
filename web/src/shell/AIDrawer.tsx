import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  BookmarkCheck,
  BookmarkPlus,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownLeft,
  FilePenLine,
  ImagePlus,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { AIChatMessage, AIContextPayload, AIImageAttachment, AIProviderId, AISchemaMemorySummary } from '@/types';
import { api } from '@/lib/api';
import { formatShortcut } from '@/lib/platform';
import {
  splitMarkdownSegments,
  streamAIChat,
  type AIStreamMeta,
  type AIToolEvent,
} from '@/lib/aiStream';
import { useWorkspaceStore, type AIApplyHandler } from '@/stores/workspace';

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
  interrupted?: boolean;
  error?: string;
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
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lastMeta, setLastMeta] = useState<AIStreamMeta | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [savedTurnIds, setSavedTurnIds] = useState<Record<string, boolean>>({});
  const [expandedToolTurns, setExpandedToolTurns] = useState<Record<string, boolean>>({});
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPromptItem[]>([]);

  // Persistent Schema Memory state
  const [memory, setMemory] = useState<AISchemaMemorySummary | null>(null);
  const [syncingMemory, setSyncingMemory] = useState(false);
  const [memoryPanelOpen, setMemoryPanelOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);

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
    return () => {
      cancelled = true;
    };
  }, [aiDrawerOpen, activeContext?.connectionId]);

  const handleSyncMemory = async () => {
    const connId = activeContext?.connectionId;
    if (!connId || syncingMemory) return;
    setSyncingMemory(true);
    try {
      const res = await api.aiMemorySync(connId);
      setMemory(res);
      setNotesDraft(res.notes || '');
      pushToast({
        kind: 'success',
        title: '已扫描并记住全连接结构',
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

  const handleRememberTurn = async (turn: ChatTurn) => {
    const connId = activeContext?.connectionId;
    if (!connId) {
      pushToast({ kind: 'info', title: '请先在 MySQL 或 ES 连接工作区中使用「记住」' });
      return;
    }
    const snippet = turn.content.replace(/```[\s\S]*?```/g, '').trim().slice(0, 280);
    const noteLine = `[${new Date().toLocaleDateString('zh-CN')}] ${snippet || turn.content.slice(0, 240)}`;
    try {
      const res = await api.aiMemoryUpdateNotes(connId, noteLine, true);
      setMemory(res);
      setNotesDraft(res.notes || '');
      setSavedTurnIds((prev) => ({ ...prev, [turn.id]: true }));
      pushToast({ kind: 'success', title: '已记入本连接持久记忆', detail: '下次跨库查询会自动参考这条结论' });
    } catch (e) {
      pushToast({ kind: 'error', title: '写入记忆失败', detail: (e as Error).message });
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
        };
      })
    );
  };

  const stopCurrentRun = () => {
    manualStopRef.current = true;
    markActiveRunInterrupted('已手动停止');
    abortRef.current?.abort();
    abortRef.current = null;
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
          ? requestContext.text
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
    setStreaming(true);
    scrollToBottom();

    try {
      await streamAIChat(
        {
          provider: settings.aiProvider,
          custom_paths: settings.aiCustomPaths,
          model: settings.aiModel,
          effort: settings.aiEffort,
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
          can_edit_doc: requestContext?.source === 'editor' && Boolean(requestApplyHandler),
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
        },
        ctrl.signal
      );
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = (err as Error).message || '请求失败';
        const tMs = recordedThinkingMs ?? Math.max(0, Date.now() - startedAt);
        updateBucketTurns(targetBucket, (prev) =>
          prev.map((t) =>
            t.id === assistantTurnId
              ? { ...t, error: msg, thinkingMs: t.thinkingMs ?? tMs }
              : t
          )
        );
      }
    } finally {
      if (abortRef.current === ctrl) {
        if (recordedThinkingMs === undefined) {
          const tMs = Math.max(0, Date.now() - startedAt);
          updateBucketTurns(targetBucket, (prev) =>
            prev.map((t) =>
              t.id === assistantTurnId && t.thinkingMs === undefined
                ? { ...t, thinkingMs: tMs }
                : t
            )
          );
        }
        if (activeRunRef.current?.turnId === assistantTurnId) {
          activeRunRef.current = null;
        }
        abortRef.current = null;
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
      className={`relative flex h-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-panel)] ${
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
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <span className="text-xs font-semibold text-[var(--text-primary)] whitespace-nowrap">
            AI 助手
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasConnMemoryCap && (
            <button
              type="button"
              title="查看与编辑本连接的持久库表记忆"
              onClick={() => setMemoryPanelOpen((v) => !v)}
              className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium cursor-pointer transition-colors ${
                memoryPanelOpen
                  ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Brain className="h-3 w-3" />
              <span>记忆</span>
            </button>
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

      {/* Compact Context + Scope + Memory Strip */}
      {activeContext && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/55 px-3 py-1.5 space-y-1 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 min-w-0 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeContext}
                onChange={(e) => setIncludeContext(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              <span className="truncate font-mono-code text-[11px] text-[var(--text-secondary)]">
                {activeContext.label}
              </span>
            </label>
            <div className="flex shrink-0 items-center gap-1.5">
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
                    ? '已锁定当前上下文与对话，切换文档或标签页不跟随变化；点击解锁'
                    : '锁定当前上下文与对话，切换其他文档/标签页时不跟随变化'
                }
                aria-pressed={isContextLocked}
                className={`inline-flex h-5 items-center gap-1 rounded border px-1.5 text-[11px] cursor-pointer transition-colors ${
                  isContextLocked
                    ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                    : 'border-transparent text-[var(--text-muted)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isContextLocked ? (
                  <PinOff className="h-3 w-3" />
                ) : (
                  <Pin className="h-3 w-3" />
                )}
                <span>{isContextLocked ? '已锁定' : '锁定'}</span>
              </button>
              {hasConnMemoryCap && includeContext && (
                <>
                  <span
                    title="已开启只读直查：AI 可通过后端安全代理执行 SELECT/SHOW/ES 查询（写操作全部拦截，单条 SQL 超过 60 秒自动断开连接）"
                    className="inline-flex items-center gap-1 rounded border border-[var(--success)]/30 bg-[var(--success-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--success)]"
                  >
                    只读直查
                  </span>
                  <div className="inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setScope('connection');
                        try {
                          localStorage.setItem(AI_SCOPE_KEY, 'connection');
                        } catch {
                          // ignore
                        }
                      }}
                      className={`rounded px-1.5 py-0.5 cursor-pointer transition-colors ${
                        scope === 'connection'
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      全连接
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setScope('current');
                        try {
                          localStorage.setItem(AI_SCOPE_KEY, 'current');
                        } catch {
                          // ignore
                        }
                      }}
                      className={`rounded px-1.5 py-0.5 cursor-pointer transition-colors ${
                        scope === 'current'
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      仅当前
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {hasConnMemoryCap && includeContext && (
            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <button
                type="button"
                onClick={() => setMemoryPanelOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 truncate hover:text-[var(--accent)] cursor-pointer transition-colors"
                title="点击查看或编辑本连接的持久库表记忆备注"
              >
                <Brain className="h-3 w-3 text-[var(--accent)] shrink-0" />
                {memory?.exists && (memory.table_count ?? 0) > 0 ? (
                  <span className="truncate tabular-nums">
                    已记住 {memory.db_count ?? 0} 库 · {memory.table_count ?? 0} 表/索引 · {memory.field_count ?? 0} 字段
                    {memory.notes?.trim() ? ' · 含备注' : ''}
                  </span>
                ) : memory?.notes?.trim() ? (
                  <span className="truncate">已记住关联备注 · 点右侧「同步」扫描全部库表</span>
                ) : (
                  <span>首次提问自动扫描全连接并记住表结构</span>
                )}
              </button>
              <button
                type="button"
                disabled={syncingMemory}
                onClick={() => void handleSyncMemory()}
                title="重新扫描整条连接所有库表结构"
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] disabled:opacity-50 cursor-pointer transition-colors"
              >
                <RefreshCw className={`h-2.5 w-2.5 ${syncingMemory ? 'animate-spin' : ''}`} />
                <span>{syncingMemory ? '扫描中' : memory?.exists ? '同步' : '扫描'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Expandable Connection Memory Editor */}
      {memoryPanelOpen && hasConnMemoryCap && (
        <div className="border-b border-[var(--border-strong)] bg-[var(--bg-sidebar)] p-3 space-y-2.5 text-xs shrink-0">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <Brain className="h-3.5 w-3.5 text-[var(--accent)]" />
              连接持久记忆（本地 SQLite）
            </span>
            <button
              type="button"
              onClick={() => setMemoryPanelOpen(false)}
              className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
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
              表属性与关联笔记（每次提问自动携带）
            </label>
            <textarea
              rows={3}
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              placeholder="例如：用户主表在 ry-cloud.sys_user；订单表在 pms_db.orders，通过 user_id 关联"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-xs outline-none focus:border-[var(--border-strong)]"
            />
          </div>
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={async () => {
                if (!activeContext?.connectionId) return;
                await api.aiMemoryDelete(activeContext.connectionId);
                setMemory({ exists: false });
                setNotesDraft('');
                pushToast({ kind: 'info', title: '已清空该连接记忆' });
              }}
              className="text-[11px] text-[var(--danger)] hover:underline cursor-pointer"
            >
              清空记忆
            </button>
            <button
              type="button"
              disabled={savingNotes}
              onClick={() => void handleSaveNotes()}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              {savingNotes ? '保存中...' : '保存笔记'}
            </button>
          </div>
        </div>
      )}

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
          turns.map((turn) =>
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
                    {turn.thinkingMs !== undefined && (
                      <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                        · 已思考 {(turn.thinkingMs / 1000).toFixed(1)}s
                      </span>
                    )}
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
                        onClick={() => void handleRememberTurn(turn)}
                        title="把这条定位结论存入本连接的持久记忆笔记"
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
                        <span>{savedTurnIds[turn.id] ? '已记住' : '记住'}</span>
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
                      if (!ev.summary) return acc;
                      const m = ev.summary.match(/(\d+)\s*ms/);
                      return m ? acc + Number(m[1]) : acc;
                    }, 0);
                    const isExpanded = Boolean(expandedToolTurns[turn.id]);

                    return (
                      <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedToolTurns((prev) => ({
                              ...prev,
                              [turn.id]: !isExpanded,
                            }))
                          }
                          className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]/60 cursor-pointer transition-colors"
                          title={isExpanded ? '点击收起只读查询过程明细' : '点击展开只读查询过程明细'}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                runningEv
                                  ? 'bg-[var(--accent)] animate-pulse'
                                  : errorCount > 0
                                    ? 'bg-[var(--danger)]'
                                    : 'bg-[var(--success)]'
                              }`}
                            />
                            {runningEv ? (
                              <span className="truncate text-[var(--text-secondary)]">
                                {runningEv.engine === 'editor' ? (
                                  <span className="text-[var(--text-primary)]">{runningEv.label}</span>
                                ) : (
                                  <>
                                    正在执行只读查询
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
                                  ? `已执行 ${doneCount} 次只读查询`
                                  : '只读查询记录'}
                                {totalMs > 0 && (
                                  <span className="text-[var(--text-muted)] tabular-nums">
                                    {' '}· 耗时 {totalMs}ms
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
                            <span>{isExpanded ? '收起' : `明细 (${displayEvents.length})`}</span>
                            {isExpanded ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                          </span>
                        </button>

                        {isExpanded && (
                          <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)]/60 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/40">
                            {displayEvents.map((ev) => (
                              <div key={ev.id} className="flex flex-col gap-0.5 px-2.5 py-1.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                      ev.phase === 'running'
                                        ? 'bg-[var(--accent)] animate-pulse'
                                        : ev.phase === 'error'
                                          ? 'bg-[var(--danger)]'
                                          : 'bg-[var(--success)]'
                                    }`}
                                  />
                                  <span
                                    className="truncate font-mono-code text-[11px] text-[var(--text-primary)]"
                                    title={ev.label}
                                  >
                                    {ev.label}
                                  </span>
                                </div>
                                {ev.summary && (
                                  <div
                                    className={`pl-3 text-[11px] truncate ${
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
                      <span>正在思考</span>
                      <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                        {(Math.max(0, nowMs - (turn.startedAt || nowMs)) / 1000).toFixed(1)}s
                      </span>
                    </div>
                  ) : null}

                  {turn.interrupted && turn.content && (
                    <div className="text-[11px] text-[var(--text-muted)]">· 已按新指示中断继续</div>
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
          className={`rounded-xl border bg-[var(--bg-canvas)] px-3 pt-2.5 pb-2 transition-colors focus-within:border-[var(--text-muted)] ${
            dragOverComposer
              ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/20'
              : 'border-[var(--border-strong)]'
          }`}
        >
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
            className="w-full resize-none bg-transparent text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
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
              {lastMeta?.version && (
                <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                  {lastMeta.version}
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
