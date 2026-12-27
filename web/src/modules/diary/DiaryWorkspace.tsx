import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import {
  BookOpen,
  Calendar,
  CalendarRange,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  Edit3,
  Eye,
  Flame,
  FolderKanban,
  Grid2x2,
  Hash,
  ImagePlus,
  ListTodo,
  Lock,
  PanelLeft,
  Pin,
  Plus,
  Quote,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { DEVDOCK_MONACO_BASE_OPTIONS, getDevDockMonacoTheme } from '@/lib/monaco';
import { MarkdownPreview } from '@/components/MarkdownPreview';
import { useWorkspaceStore } from '@/stores/workspace';
import type {
  AIContextPayload,
  DiaryCalendarDay,
  DiaryEntrySummary,
  DiaryMoment,
  DiaryScopeType,
  DiarySettingsResponse,
  DiaryStats,
  DiaryTagStat,
  DiaryTemplate,
  Project,
} from '@/types';
import { DiarySettingsModal } from './DiarySettingsModal';
import { DIARY_CHANGED_EVENT } from './QuickMomentModal';
import {
  buildMonthGrid,
  countDiaryWords,
  countMarkdownTodos,
  fileToDataUrl,
  formatChineseDatePill,
  formatShortDayBadge,
  formatTimeHHMM,
  getISOWeekKey,
  getMoodOption,
  getTodayDateStr,
  MOOD_OPTIONS,
  toggleTodoLineInMarkdown,
} from './diaryUtils';

interface DiaryWorkspaceProps {
  projects: Project[];
}

type ViewMode = 'edit' | 'split' | 'read';
type FilterMode = 'all' | 'daily' | 'weekly' | 'pinned';

const VIEW_MODE_KEY = 'devdock.diary.viewMode.v1';

function readInitialViewMode(): ViewMode {
  try {
    const v = localStorage.getItem(VIEW_MODE_KEY);
    if (v === 'edit' || v === 'split' || v === 'read') return v;
  } catch {
    // ignore
  }
  return 'split';
}

function heatBgClass(level: number): string {
  switch (level) {
    case 1:
      return 'bg-[var(--accent)]/25';
    case 2:
      return 'bg-[var(--accent)]/48';
    case 3:
      return 'bg-[var(--accent)]/72';
    case 4:
      return 'bg-[var(--accent)]';
    default:
      return 'bg-[var(--bg-hover)]/70';
  }
}

export const DiaryWorkspace: React.FC<DiaryWorkspaceProps> = ({ projects }) => {
  const {
    settings,
    activeTabId,
    setAIContext,
    openAIDrawer,
    pushToast,
    confirmAction,
  } = useWorkspaceStore();

  const todayStr = useMemo(() => getTodayDateStr(), []);
  const currentWeekKey = useMemo(() => getISOWeekKey(), []);

  // Navigation & filter state
  const [scopeType, setScopeType] = useState<DiaryScopeType>('daily');
  const [scopeKey, setScopeKey] = useState<string>(todayStr);
  const [calYear, setCalYear] = useState<number>(() => Number(todayStr.slice(0, 4)));
  const [calMonth, setCalMonth] = useState<number>(() => Number(todayStr.slice(5, 7)));
  const [calMode, setCalMode] = useState<'month' | 'heatmap'>('month');
  const [focusMode, setFocusMode] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>(readInitialViewMode);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [filterTag, setFilterTag] = useState('');

  // Server data
  const [entries, setEntries] = useState<DiaryEntrySummary[]>([]);
  const [calendarDays, setCalendarDays] = useState<DiaryCalendarDay[]>([]);
  const [stats, setStats] = useState<DiaryStats | null>(null);
  const [allTags, setAllTags] = useState<DiaryTagStat[]>([]);
  const [templates, setTemplates] = useState<DiaryTemplate[]>([]);
  const [diarySettings, setDiarySettings] = useState<DiarySettingsResponse | null>(null);

  // Active entry state
  const [entryID, setEntryID] = useState<string>('');
  const [entryExists, setEntryExists] = useState(false);
  const [entryLocked, setEntryLocked] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [mood, setMood] = useState('');
  const [projectId, setProjectId] = useState('');
  const [pinned, setPinned] = useState(false);
  const [isPrivate, setIsPrivate] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [moments, setMoments] = useState<DiaryMoment[]>([]);
  const [onThisDay, setOnThisDay] = useState<DiaryEntrySummary[]>([]);
  const [loadingEntry, setLoadingEntry] = useState(false);

  // Save & UI states
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string>('');
  const [momentsOpen, setMomentsOpen] = useState(true);
  const [quickMomentText, setQuickMomentText] = useState('');
  const [addingMoment, setAddingMoment] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [moodPickerOpen, setMoodPickerOpen] = useState(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: 'mirror' | 'lock' }>({
    open: false,
    tab: 'mirror',
  });
  const [unlockPin, setUnlockPin] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [aiPreparing, setAiPreparing] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);

  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const activeDraftRef = useRef({
    scopeType,
    scopeKey,
    title,
    content,
    mood,
    projectId,
    pinned,
    isPrivate,
    tags,
    dirty,
    entryLocked,
  });

  useEffect(() => {
    activeDraftRef.current = {
      scopeType,
      scopeKey,
      title,
      content,
      mood,
      projectId,
      pinned,
      isPrivate,
      tags,
      dirty,
      entryLocked,
    };
  }, [scopeType, scopeKey, title, content, mood, projectId, pinned, isPrivate, tags, dirty, entryLocked]);

  const setAndPersistViewMode = (next: ViewMode) => {
    setViewMode(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // ignore
    }
  };

  // --- Data loaders ---

  const loadSidebarMeta = useCallback(async () => {
    try {
      const [statsRes, tagsRes, tplRes, setRes] = await Promise.all([
        api.diaryStats(todayStr),
        api.diaryTags(),
        api.diaryListTemplates(),
        api.diaryGetSettings(),
      ]);
      setStats(statsRes);
      setAllTags(tagsRes.tags || []);
      setTemplates(tplRes.templates || []);
      setDiarySettings(setRes);
    } catch {
      // silent background refresh
    }
  }, [todayStr]);

  const loadCalendar = useCallback(async (y: number, m: number) => {
    try {
      const res = await api.diaryCalendar(y, m);
      setCalendarDays(res.days || []);
    } catch {
      // ignore
    }
  }, []);

  const loadEntriesList = useCallback(async () => {
    try {
      const res = await api.diaryListEntries({
        q: searchQuery.trim() || undefined,
        tag: filterTag || undefined,
        scope_type:
          filterMode === 'daily' || filterMode === 'weekly' ? filterMode : undefined,
        pinned: filterMode === 'pinned',
        limit: 120,
      });
      setEntries(res.entries || []);
    } catch {
      // ignore
    }
  }, [searchQuery, filterTag, filterMode]);

  const loadActiveEntry = useCallback(
    async (st: DiaryScopeType, sk: string) => {
      setLoadingEntry(true);
      try {
        const res = await api.diaryGetEntry(st, sk);
        setMoments(res.moments || []);
        setOnThisDay(res.on_this_day || []);
        if (res.exists && res.entry) {
          const e = res.entry;
          setEntryID(e.id);
          setEntryExists(true);
          setEntryLocked(e.locked);
          setTitle(e.title || '');
          setContent(e.content || '');
          setMood(e.mood || '');
          setProjectId(e.project_id || '');
          setPinned(Boolean(e.pinned));
          setIsPrivate(Boolean(e.is_private));
          setTags(e.tags || []);
          setLastSavedAt(formatTimeHHMM(e.updated_at));
        } else {
          setEntryID('');
          setEntryExists(false);
          setEntryLocked(false);
          setTitle('');
          setContent('');
          setMood('');
          setProjectId('');
          setPinned(false);
          setIsPrivate(false);
          setTags([]);
          setLastSavedAt('');
        }
        setDirty(false);
      } catch (err) {
        pushToast({ kind: 'error', title: '加载日记失败', detail: (err as Error).message });
      } finally {
        setLoadingEntry(false);
      }
    },
    [pushToast]
  );

  // Initial load & listeners
  useEffect(() => {
    void loadSidebarMeta();
  }, [loadSidebarMeta]);

  useEffect(() => {
    void loadCalendar(calYear, calMonth);
  }, [calYear, calMonth, loadCalendar]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadEntriesList();
    }, 150);
    return () => window.clearTimeout(t);
  }, [loadEntriesList]);

  useEffect(() => {
    void loadActiveEntry(scopeType, scopeKey);
  }, [scopeType, scopeKey, loadActiveEntry]);

  // Refresh when QuickMomentModal saves a moment from elsewhere
  useEffect(() => {
    const onChanged = () => {
      void loadSidebarMeta();
      void loadCalendar(calYear, calMonth);
      void loadEntriesList();
      if (activeDraftRef.current.scopeType === 'daily') {
        void api
          .diaryListMoments(activeDraftRef.current.scopeKey)
          .then((r) => setMoments(r.moments || []))
          .catch(() => {});
      }
    };
    window.addEventListener(DIARY_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DIARY_CHANGED_EVENT, onChanged);
  }, [calYear, calMonth, loadCalendar, loadEntriesList, loadSidebarMeta]);

  // --- Save handler ---

  const saveEntryNow = useCallback(
    async (
      overrides?: Partial<{
        title: string;
        content: string;
        mood: string;
        projectId: string;
        pinned: boolean;
        isPrivate: boolean;
        tags: string[];
      }>,
      silent = true
    ) => {
      const cur = activeDraftRef.current;
      if (cur.entryLocked) return false;

      const nextTitle = overrides?.title ?? cur.title;
      const nextContent = overrides?.content ?? cur.content;
      const nextMood = overrides?.mood ?? cur.mood;
      const nextProjectId = overrides?.projectId ?? cur.projectId;
      const nextPinned = overrides?.pinned ?? cur.pinned;
      const nextPrivate = overrides?.isPrivate ?? cur.isPrivate;
      const nextTags = overrides?.tags ?? cur.tags;

      // Avoid creating completely empty placeholder records unless already saved
      if (
        !entryExists &&
        !nextTitle.trim() &&
        !nextContent.trim() &&
        !nextMood &&
        nextTags.length === 0 &&
        !nextPinned &&
        !nextPrivate
      ) {
        return false;
      }

      setSaving(true);
      try {
        const saved = await api.diaryUpsertEntry(cur.scopeType, cur.scopeKey, {
          title: nextTitle,
          content: nextContent,
          mood: nextMood,
          project_id: nextProjectId,
          pinned: nextPinned,
          is_private: nextPrivate,
          tags: nextTags,
        });
        setEntryID(saved.id);
        setEntryExists(true);
        setDirty(false);
        setLastSavedAt(formatTimeHHMM(saved.updated_at));
        void loadEntriesList();
        void loadCalendar(calYear, calMonth);
        void loadSidebarMeta();
        if (!silent) {
          pushToast({ kind: 'success', title: '日记已保存' });
        }
        return true;
      } catch (err) {
        pushToast({ kind: 'error', title: '保存日记失败', detail: (err as Error).message });
        return false;
      } finally {
        setSaving(false);
      }
    },
    [entryExists, calYear, calMonth, loadCalendar, loadEntriesList, loadSidebarMeta, pushToast]
  );

  // Debounced autosave when dirty
  useEffect(() => {
    if (!dirty || entryLocked) return;
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void saveEntryNow(undefined, true);
    }, 750);
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
      }
    };
  }, [dirty, entryLocked, title, content, mood, projectId, pinned, isPrivate, tags, saveEntryNow]);

  // Cmd/Ctrl + S immediate save
  useEffect(() => {
    if (activeTabId !== 'tab-diary') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (autosaveTimerRef.current !== null) {
          window.clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        void saveEntryNow(undefined, false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, saveEntryNow]);

  const navigateToEntry = useCallback(
    async (nextType: DiaryScopeType, nextKey: string) => {
      if (nextType === scopeType && nextKey === scopeKey) return;
      if (activeDraftRef.current.dirty && !activeDraftRef.current.entryLocked) {
        if (autosaveTimerRef.current !== null) {
          window.clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        await saveEntryNow(undefined, true);
      }
      setScopeType(nextType);
      setScopeKey(nextKey);
      if (nextType === 'daily' && /^\d{4}-\d{2}-\d{2}$/.test(nextKey)) {
        setCalYear(Number(nextKey.slice(0, 4)));
        setCalMonth(Number(nextKey.slice(5, 7)));
      }
    },
    [scopeType, scopeKey, saveEntryNow]
  );

  // --- AI Drawer integration (strict privacy isolation) ---

  const diaryAIContext = useMemo<AIContextPayload>(() => {
    if (isPrivate || entryLocked) {
      return {
        source: 'diary',
        label: `🔒 私密日记 ${scopeKey}（已隔离）`,
        text: '',
        bucketKey: `diary:${scopeType}:${scopeKey}:private`,
      };
    }
    const momentsSnippet =
      moments.length > 0
        ? '\n\n今日闪念：\n' +
          moments.map((m) => `- ${formatTimeHHMM(m.created_at)} ${m.content}`).join('\n')
        : '';
    return {
      source: 'diary',
      label: `日记 · ${scopeKey}`,
      text: `当前日记：${scopeKey}${title ? ` — ${title}` : ''}\n标签：${tags.join(', ') || '无'}\n\n${content.slice(0, 8000)}${momentsSnippet}`,
      resolveFullText: () =>
        `当前日记：${scopeKey}${title ? ` — ${title}` : ''}\n标签：${tags.join(', ') || '无'}\n\n${content}${momentsSnippet}`,
      applyLabel: '写入日记',
      bucketKey: `diary:${scopeType}:${scopeKey}`,
    };
  }, [isPrivate, entryLocked, scopeType, scopeKey, title, tags, content, moments]);

  const applyTextFromAI = useCallback(
    (code: string, mode: 'append' | 'replace' = 'append') => {
      if (activeDraftRef.current.isPrivate || activeDraftRef.current.entryLocked) {
        pushToast({ kind: 'warning', title: '私密日记已隔离，不支持 AI 自动改写' });
        return;
      }
      const prev = activeDraftRef.current.content;
      const next =
        mode === 'replace'
          ? code
          : prev.trim()
            ? `${prev.trimEnd()}\n\n${code}`
            : code;
      setContent(next);
      setDirty(true);
      return {
        docTitle: title || scopeKey,
        undo: () => {
          setContent(prev);
          setDirty(true);
        },
      };
    },
    [title, scopeKey, pushToast]
  );

  useEffect(() => {
    if (activeTabId === 'tab-diary') {
      setAIContext(diaryAIContext, isPrivate || entryLocked ? null : applyTextFromAI);
    }
  }, [activeTabId, diaryAIContext, isPrivate, entryLocked, applyTextFromAI, setAIContext]);

  const handleAISummarize = async () => {
    if (isPrivate || entryLocked) {
      pushToast({
        kind: 'warning',
        title: '私密日记已启用隐私保护',
        detail: '私密篇正文默认严禁发送给 AI；请切换至公开日记后再使用 AI 整理。',
      });
      return;
    }
    setAiPreparing(true);
    try {
      if (scopeType === 'weekly') {
        const res = await api.diaryWeeklySource(scopeKey);
        if (res.entry_count === 0) {
          pushToast({
            kind: 'info',
            title: `${res.week_key} 暂无公开日记可汇总`,
            detail: '写几篇日常日记后再试（私密日记会自动排除）',
          });
          return;
        }
        openAIDrawer({
          task: 'diary_weekly',
          prompt: `请基于以下 ${res.week_key}（${res.from} ~ ${res.to}）的 ${res.entry_count} 篇公开日记，帮我整理一份结构清晰、精炼务实的本周复盘周报（Markdown 格式，含本周核心产出、问题复盘、下周计划），完成后我可直接一键写入当前周报：\n\n${res.prompt_text}`,
          context: diaryAIContext,
          autoSend: true,
        });
      } else {
        const ctxData = await api.diaryWorkContext(scopeKey);
        const hasMaterials =
          ctxData.moments.length > 0 ||
          ctxData.audit_items.length > 0 ||
          ctxData.http_items.length > 0 ||
          content.trim().length > 0;
        if (!hasMaterials) {
          pushToast({
            kind: 'info',
            title: '今日暂无操作审计、闪念或正文素材',
            detail: '可以先随手记几条闪念，或在工作台执行查询/调试后再一键整理',
          });
          return;
        }
        const existingDraft = content.trim()
          ? `\n\n【当前已有日记草稿】\n${content.trim().slice(0, 3000)}`
          : '';
        openAIDrawer({
          task: 'diary_daily',
          prompt: `请根据以下 ${scopeKey} 的今日闪念和工作台脱敏操作摘要，帮我整理一份简洁真实的今日开发工作日记（标准 Markdown，含待办勾选框），方便我一键追加到当前日记：\n\n${ctxData.prompt_block}${existingDraft}`,
          context: diaryAIContext,
          autoSend: true,
        });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: '汇总工作上下文失败', detail: (err as Error).message });
    } finally {
      setAiPreparing(false);
    }
  };

  // --- Privacy lock actions ---

  const handleTogglePrivate = async () => {
    if (!diarySettings?.lock_configured) {
      pushToast({
        kind: 'info',
        title: '请先设置日记私密锁密码',
        detail: '设置后即可按篇开启 AES-256-GCM 独立加密保护',
      });
      setSettingsModal({ open: true, tab: 'lock' });
      return;
    }
    if (!diarySettings.lock_unlocked) {
      setSettingsModal({ open: true, tab: 'lock' });
      return;
    }
    const nextPrivate = !isPrivate;
    setIsPrivate(nextPrivate);
    setDirty(true);
    await saveEntryNow({ isPrivate: nextPrivate }, true);
    pushToast({
      kind: nextPrivate ? 'info' : 'success',
      title: nextPrivate ? '已将该篇设为私密加密' : '已解除本篇私密标记',
      detail: nextPrivate
        ? '正文已加密存储，且已自动从明文搜索、AI 上下文与镜像目录隔离'
        : '本篇已恢复为常规明文日记',
    });
  };

  const handleUnlockPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockPin.trim() || unlocking) return;
    setUnlocking(true);
    try {
      await api.diaryLockUnlock(unlockPin.trim());
      setUnlockPin('');
      await loadSidebarMeta();
      await loadActiveEntry(scopeType, scopeKey);
      await loadEntriesList();
      pushToast({ kind: 'success', title: '私密锁已解锁' });
    } catch (err) {
      pushToast({ kind: 'error', title: '解锁失败', detail: (err as Error).message });
    } finally {
      setUnlocking(false);
    }
  };

  const handleQuickLockNow = async () => {
    if (dirty && !entryLocked) {
      await saveEntryNow(undefined, true);
    }
    await api.diaryLockLock();
    await loadSidebarMeta();
    await loadActiveEntry(scopeType, scopeKey);
    await loadEntriesList();
    pushToast({ kind: 'info', title: '私密日记已立即上锁' });
  };

  // --- Moments actions ---

  const handleAddMoment = async () => {
    const clean = quickMomentText.trim();
    if (!clean || addingMoment || scopeType !== 'daily') return;
    setAddingMoment(true);
    try {
      const m = await api.diaryCreateMoment({
        entry_date: scopeKey,
        content: clean,
        source_module: 'manual',
      });
      setMoments((prev) => [...prev, m]);
      setQuickMomentText('');
      void loadCalendar(calYear, calMonth);
      void loadSidebarMeta();
    } catch (err) {
      pushToast({ kind: 'error', title: '添加闪念失败', detail: (err as Error).message });
    } finally {
      setAddingMoment(false);
    }
  };

  const handleDeleteMoment = async (id: string) => {
    try {
      await api.diaryDeleteMoment(id);
      setMoments((prev) => prev.filter((m) => m.id !== id));
      void loadCalendar(calYear, calMonth);
      void loadSidebarMeta();
    } catch (err) {
      pushToast({ kind: 'error', title: '删除闪念失败', detail: (err as Error).message });
    }
  };

  const handleMergeMomentsIntoBody = () => {
    if (moments.length === 0) return;
    const block =
      '## 闪念归档\n' +
      moments
        .map(
          (m) =>
            `- **${formatTimeHHMM(m.created_at)}**${m.source_module !== 'manual' ? ` \`${m.source_module}\`` : ''} ${m.content}`
        )
        .join('\n');
    const next = content.trim() ? `${content.trimEnd()}\n\n${block}\n` : `${block}\n`;
    setContent(next);
    setDirty(true);
    pushToast({ kind: 'success', title: `已将 ${moments.length} 条闪念插入正文` });
  };

  // --- Editor helpers (insert snippet, upload pasted image, toggle todo checkbox) ---

  const insertAtCursor = useCallback((snippet: string) => {
    const ed = editorRef.current;
    if (ed) {
      const sel = ed.getSelection();
      if (sel) {
        ed.executeEdits('diary-insert', [{ range: sel, text: snippet, forceMoveMarkers: true }]);
        ed.focus();
        return;
      }
    }
    setContent((prev) => (prev ? `${prev}\n${snippet}` : snippet));
    setDirty(true);
  }, []);

  const uploadAndInsertImage = useCallback(
    async (file: File) => {
      if (file.size > 10 * 1024 * 1024) {
        pushToast({ kind: 'warning', title: '图片体积不能超过 10MB' });
        return;
      }
      setUploadingImg(true);
      try {
        const dataUrl = await fileToDataUrl(file);
        const res = await api.diaryUploadAsset(dataUrl);
        const alt = file.name && !file.name.startsWith('image.') ? file.name : '截图';
        insertAtCursor(`\n![${alt}](${res.url})\n`);
        pushToast({ kind: 'success', title: '图片已保存并插入正文' });
      } catch (err) {
        pushToast({ kind: 'error', title: '上传图片失败', detail: (err as Error).message });
      } finally {
        setUploadingImg(false);
      }
    },
    [insertAtCursor, pushToast]
  );

  const handleEditorPasteCapture = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          void uploadAndInsertImage(file);
          return;
        }
      }
    }
  };

  const handleToggleTodo = useCallback((lineIndex: number, nextChecked: boolean) => {
    setContent((prev) => toggleTodoLineInMarkdown(prev, lineIndex, nextChecked));
    setDirty(true);
  }, []);

  const handleDeleteEntry = async (item: DiaryEntrySummary) => {
    const ok = await confirmAction({
      title: `删除日记「${item.title || item.scope_key}」？`,
      description: '删除后不可恢复，关联的本地镜像文件也会同步移除。',
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.diaryDeleteEntry(item.id);
      if (item.id === entryID) {
        setEntryID('');
        setEntryExists(false);
        setTitle('');
        setContent('');
        setMood('');
        setTags([]);
        setPinned(false);
        setIsPrivate(false);
        setDirty(false);
      }
      void loadEntriesList();
      void loadCalendar(calYear, calMonth);
      void loadSidebarMeta();
      pushToast({ kind: 'success', title: '已删除该篇日记' });
    } catch (err) {
      pushToast({ kind: 'error', title: '删除失败', detail: (err as Error).message });
    }
  };

  const handleAddTag = () => {
    const clean = tagDraft.replace(/^#/, '').trim();
    if (!clean) {
      setAddingTag(false);
      return;
    }
    if (!tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTags((prev) => [...prev, clean]);
      setDirty(true);
    }
    setTagDraft('');
    setAddingTag(false);
  };

  const handleQuickExportZip = async () => {
    try {
      const res = await api.diaryExportZIP();
      const a = document.createElement('a');
      a.href = res.download_url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      pushToast({
        kind: 'success',
        title: `已导出 ${res.entry_count} 篇公开日记`,
        detail: res.filename,
      });
    } catch (err) {
      pushToast({ kind: 'error', title: '导出失败', detail: (err as Error).message });
    }
  };

  // --- Derived calendar & metrics ---

  const calDayMap = useMemo(() => {
    const m = new Map<string, DiaryCalendarDay>();
    calendarDays.forEach((d) => m.set(d.date, d));
    return m;
  }, [calendarDays]);

  const monthCells = useMemo(() => buildMonthGrid(calYear, calMonth), [calYear, calMonth]);

  const heatmapCells = useMemo(() => {
    const map = new Map<string, DiaryCalendarDay>();
    (stats?.heatmap || []).forEach((d) => map.set(d.date, d));
    const out: Array<{ date: string; level: number; countLabel: string }> = [];
    const now = new Date();
    // 14 weeks = 98 days compact heatmap grid
    for (let offset = 97; offset >= 0; offset--) {
      const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const d = String(dt.getDate()).padStart(2, '0');
      const key = `${y}-${m}-${d}`;
      const info = map.get(key);
      out.push({
        date: key,
        level: info?.level || 0,
        countLabel: info
          ? `${key} · ${info.word_count} 字${info.moment_count ? ` · ${info.moment_count} 条闪念` : ''}`
          : `${key} · 暂无记录`,
      });
    }
    return out;
  }, [stats]);

  const liveWordCount = useMemo(() => countDiaryWords(content), [content]);
  const liveTodos = useMemo(() => countMarkdownTodos(content), [content]);
  const readMinutes = Math.max(1, Math.ceil(liveWordCount / 260));
  const activeMoodObj = getMoodOption(mood);

  const shiftMonth = (delta: number) => {
    const d = new Date(calYear, calMonth - 1 + delta, 1);
    setCalYear(d.getFullYear());
    setCalMonth(d.getMonth() + 1);
  };

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* LEFT SIDEBAR: Search + Calendar/Heatmap + On-This-Day + Entries */}
      {!focusMode && (
        <aside className="flex w-[276px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
          {/* Search & quick filter */}
          <div className="space-y-2 border-b border-[var(--border-subtle)] p-2.5">
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 focus-within:border-[var(--accent)]">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索正文、标题、#标签或闪念..."
                className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-1 text-[11px]">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'daily', label: '日记' },
                    { id: 'weekly', label: '周报' },
                    { id: 'pinned', label: '置顶' },
                  ] as const
                ).map((item) => {
                  const act = filterMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setFilterMode(item.id)}
                      className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                        act
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setCalMode((m) => (m === 'month' ? 'heatmap' : 'month'))}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title={calMode === 'month' ? '切换到写作热力图' : '切换到迷你月历'}
              >
                {calMode === 'month' ? (
                  <>
                    <Grid2x2 className="h-3 w-3" />
                    <span>热力图</span>
                  </>
                ) : (
                  <>
                    <Calendar className="h-3 w-3" />
                    <span>月历</span>
                  </>
                )}
              </button>
            </div>

            {filterTag && (
              <div className="flex items-center justify-between rounded-md bg-[var(--ds-diary-soft)] px-2 py-1 text-[11px] text-[var(--ds-diary)]">
                <span className="truncate">标签筛选：#{filterTag}</span>
                <button
                  type="button"
                  onClick={() => setFilterTag('')}
                  className="ml-1 hover:opacity-75 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          {/* Calendar or Heatmap */}
          <div className="border-b border-[var(--border-subtle)] p-2.5">
            {calMode === 'month' ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => shiftMonth(-1)}
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="font-medium text-[var(--text-primary)] tabular-nums">
                      {calYear} 年 {calMonth} 月
                    </span>
                    <button
                      type="button"
                      onClick={() => shiftMonth(1)}
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <span
                    className="inline-flex items-center gap-0.5 rounded-md bg-[var(--warning-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning)] tabular-nums"
                    title={`最长连续记录 ${stats?.longest_streak ?? 0} 天`}
                  >
                    <Flame className="h-3 w-3" />
                    <span>连续 {stats?.current_streak ?? 0} 天</span>
                  </span>
                </div>

                <div className="grid grid-cols-7 gap-0.5 text-center text-[11px] text-[var(--text-muted)]">
                  <span>一</span>
                  <span>二</span>
                  <span>三</span>
                  <span>四</span>
                  <span>五</span>
                  <span>六</span>
                  <span>日</span>
                </div>

                <div className="grid grid-cols-7 gap-1 text-center text-[11px]">
                  {monthCells.map((cell, idx) => {
                    if (!cell.date) {
                      return <span key={`blank-${idx}`} className="h-6" />;
                    }
                    const dayInfo = calDayMap.get(cell.date);
                    const isSelected = scopeType === 'daily' && scopeKey === cell.date;
                    const isToday = cell.date === todayStr;
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        onClick={() => void navigateToEntry('daily', cell.date!)}
                        title={
                          dayInfo
                            ? `${cell.date} · ${dayInfo.has_entry ? `${dayInfo.word_count} 字` : ''}${dayInfo.moment_count ? ` ${dayInfo.moment_count} 条闪念` : ''}`
                            : cell.date
                        }
                        className={`relative flex h-6 flex-col items-center justify-center rounded-md transition-colors cursor-pointer tabular-nums ${
                          isSelected
                            ? 'bg-[var(--accent)] font-semibold text-white'
                            : isToday
                              ? 'border border-[var(--accent)] font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]'
                              : dayInfo?.has_entry || dayInfo?.moment_count
                                ? 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <span>{cell.day}</span>
                        {!isSelected && (dayInfo?.has_entry || dayInfo?.moment_count) && (
                          <span
                            className="absolute bottom-0.5 h-1 w-1 rounded-full"
                            style={{
                              backgroundColor: dayInfo.is_private
                                ? 'var(--warning)'
                                : dayInfo.has_entry
                                  ? 'var(--ds-diary)'
                                  : 'var(--accent)',
                            }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] py-1.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">总篇数</div>
                    <div className="text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                      {stats?.total_entries ?? 0}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] py-1.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">连续</div>
                    <div className="text-xs font-semibold text-[var(--warning)] tabular-nums">
                      {stats?.current_streak ?? 0} 天
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] py-1.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">总字数</div>
                    <div className="text-xs font-semibold text-[var(--accent)] tabular-nums">
                      {(stats?.total_words ?? 0) >= 10000
                        ? `${((stats?.total_words ?? 0) / 10000).toFixed(1)}w`
                        : stats?.total_words ?? 0}
                    </div>
                  </div>
                </div>

                <div
                  className="grid gap-1 py-0.5"
                  style={{ gridTemplateColumns: 'repeat(14, minmax(0, 1fr))' }}
                >
                  {heatmapCells.map((c) => (
                    <button
                      key={c.date}
                      type="button"
                      title={c.countLabel}
                      onClick={() => void navigateToEntry('daily', c.date)}
                      className={`h-3 w-full rounded-[2px] transition-opacity hover:opacity-80 cursor-pointer ${heatBgClass(c.level)}`}
                    />
                  ))}
                </div>

                {allTags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {allTags.slice(0, 8).map((t) => (
                      <button
                        key={t.tag}
                        type="button"
                        onClick={() => setFilterTag((cur) => (cur === t.tag ? '' : t.tag))}
                        className={`rounded-full px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                          filterTag === t.tag
                            ? 'bg-[var(--ds-diary)] text-white'
                            : 'bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        #{t.tag} ({t.count})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* On This Day */}
          {onThisDay.length > 0 && (
            <div className="px-2.5 pt-2">
              <button
                type="button"
                onClick={() => void navigateToEntry(onThisDay[0].scope_type, onThisDay[0].scope_key)}
                className="w-full rounded-xl border border-[var(--ds-diary)]/30 bg-[var(--ds-diary-soft)] px-2.5 py-2 text-left transition-opacity hover:opacity-90 cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-[var(--ds-diary)]">
                  <span>往年今日 · {onThisDay[0].entry_date}</span>
                  <span>查看 ›</span>
                </div>
                <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                  {onThisDay[0].title || onThisDay[0].excerpt || '点击回看往年记录'}
                </div>
              </button>
            </div>
          )}

          {/* Entries Timeline List */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            {entries.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                {searchQuery || filterTag ? '没有匹配的日记记录' : '在右侧写下你的第一篇日记吧'}
              </div>
            ) : (
              entries.map((item) => {
                const isActive = item.scope_type === scopeType && item.scope_key === scopeKey;
                const moodObj = getMoodOption(item.mood);
                return (
                  <div
                    key={item.id}
                    onClick={() => void navigateToEntry(item.scope_type, item.scope_key)}
                    className={`group relative rounded-xl border px-2.5 py-2 transition-all cursor-pointer ${
                      isActive
                        ? 'border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-xs'
                        : 'border-transparent hover:bg-[var(--bg-hover)]/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`font-mono-code font-medium ${
                            isActive ? 'text-[var(--ds-diary)]' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {formatShortDayBadge(item.scope_type, item.scope_key)}
                        </span>
                        <span className="font-mono-code text-[10.5px] text-[var(--text-muted)]">
                          {item.scope_type === 'daily' ? item.entry_date.slice(0, 7) : ''}
                        </span>
                        {item.pinned && <Pin className="h-3 w-3 text-[var(--warning)]" />}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {item.is_private && <Lock className="h-3 w-3 text-[var(--ds-diary)]" />}
                        {moodObj && <span title={moodObj.label}>{moodObj.emoji}</span>}
                        <button
                          type="button"
                          title="删除日记"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteEntry(item);
                          }}
                          className="rounded p-0.5 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer transition-opacity"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-0.5 truncate text-xs font-medium text-[var(--text-primary)]">
                      {item.title || (item.scope_type === 'weekly' ? `${item.scope_key} 周报` : item.scope_key)}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                      {item.excerpt || '暂无正文内容'}
                    </div>

                    {(item.todo_total > 0 || item.moment_count > 0 || item.tags.length > 0) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                        {item.todo_total > 0 && (
                          <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-px tabular-nums">
                            ☑ {item.todo_done}/{item.todo_total}
                          </span>
                        )}
                        {item.moment_count > 0 && (
                          <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-px tabular-nums">
                            ⚡ {item.moment_count}
                          </span>
                        )}
                        {item.tags.slice(0, 2).map((t) => (
                          <span key={t} className="text-[var(--accent)]">
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* MAIN WORKSPACE */}
      <div className="flex flex-1 min-w-0 flex-col overflow-hidden">
        {/* Top Toolbar */}
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 select-none">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFocusMode((f) => !f)}
              title={focusMode ? '展开左侧日历栏' : '专注写作（收起左栏）'}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void navigateToEntry('daily', todayStr)}
              className={`h-7 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                scopeType === 'daily' && scopeKey === todayStr
                  ? 'bg-[var(--accent)] text-white'
                  : 'border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              今天
            </button>

            <button
              type="button"
              onClick={() => void navigateToEntry('weekly', currentWeekKey)}
              className={`inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                scopeType === 'weekly' && scopeKey === currentWeekKey
                  ? 'bg-[var(--ds-diary)] text-white'
                  : 'border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
              title={`切换至本周周报 (${currentWeekKey})`}
            >
              <CalendarRange className="h-3.5 w-3.5" />
              <span>本周周报</span>
            </button>

            {/* Template Picker */}
            <div className="relative">
              <button
                type="button"
                disabled={entryLocked}
                onClick={() => setTemplateMenuOpen((o) => !o)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45 cursor-pointer"
              >
                <span>套用模板</span>
                <ChevronDown className="h-3 w-3" />
              </button>
              {templateMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setTemplateMenuOpen(false)}
                  />
                  <div className="devdock-glass devdock-pop absolute left-0 top-8 z-40 w-60 rounded-xl border border-[var(--border-strong)] p-1.5 text-xs">
                    {templates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          const next = content.trim()
                            ? `${content.trimEnd()}\n\n${tpl.content}`
                            : tpl.content;
                          setContent(next);
                          setDirty(true);
                          setTemplateMenuOpen(false);
                        }}
                        className="w-full rounded-lg px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <div className="font-medium text-[var(--text-primary)]">{tpl.name}</div>
                        {tpl.description && (
                          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                            {tpl.description}
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* View Mode Toggle */}
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-0.5 text-xs">
              {(
                [
                  { id: 'edit', label: '编辑', icon: Edit3 },
                  { id: 'split', label: '分屏预览', icon: BookOpen },
                  { id: 'read', label: '阅读', icon: Eye },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                const act = viewMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setAndPersistViewMode(m.id)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                      act
                        ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>

            {/* AI Summarize Day / Week */}
            <button
              type="button"
              disabled={aiPreparing}
              onClick={() => void handleAISummarize()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2.5 text-xs font-medium text-[var(--accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              title={
                scopeType === 'weekly'
                  ? '汇总本周公开日记生成周报（自动排除私密篇）'
                  : '结合今日脱敏审计日志、HTTP 调试记录与闪念生成开发日记'
              }
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>
                {aiPreparing
                  ? '汇总中...'
                  : scopeType === 'weekly'
                    ? 'AI 生成周报'
                    : 'AI 整理今日'}
              </span>
            </button>

            {/* Mirror / Privacy Settings */}
            <button
              type="button"
              onClick={() => setSettingsModal({ open: true, tab: 'mirror' })}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs transition-colors cursor-pointer ${
                diarySettings?.mirror_enabled
                  ? 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
              title="配置本地 Markdown 镜像目录与私密加密锁"
            >
              {diarySettings?.mirror_enabled ? (
                <>
                  <Check className="h-3 w-3" />
                  <span>已镜像 .md</span>
                </>
              ) : (
                <>
                  <Settings2 className="h-3.5 w-3.5" />
                  <span>镜像与锁</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleQuickExportZip()}
              title="打包导出所有公开日记与图片 (.zip)"
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* BODY: Loading | Locked Private View | Unlocked Editor */}
        {loadingEntry ? (
          <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
            正在加载日记内容...
          </div>
        ) : entryLocked ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--ds-diary)]/35 bg-[var(--ds-diary-soft)] text-[var(--ds-diary)]">
              <Lock className="h-6 w-6" />
            </div>
            <div className="max-w-md space-y-1.5">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                {formatChineseDatePill(scopeType, scopeKey)} · 私密日记已加密锁定
              </div>
              <div className="text-xs leading-relaxed text-[var(--text-muted)]">
                本篇正文以 AES-256-GCM 密文保存在本地数据库，锁定期间不进明文索引、不写入明文 Markdown 镜像，也严禁发送给 AI 助手。
              </div>
            </div>
            <form onSubmit={handleUnlockPin} className="flex items-center gap-2">
              <input
                type="password"
                autoFocus
                value={unlockPin}
                onChange={(e) => setUnlockPin(e.target.value)}
                placeholder="输入私密锁密码解锁"
                className="h-8 w-52 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 font-mono-code text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={unlocking || !unlockPin.trim()}
                className="h-8 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
              >
                {unlocking ? '验证中...' : '解锁阅读'}
              </button>
            </form>
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
            {/* Meta Header */}
            <div className="space-y-2 border-b border-[var(--border-subtle)] px-4 pt-3 pb-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-1 min-w-0 items-center gap-2">
                  <span className="shrink-0 rounded-md bg-[var(--ds-diary-soft)] px-2 py-0.5 font-mono-code text-xs font-medium text-[var(--ds-diary)]">
                    {formatChineseDatePill(scopeType, scopeKey)}
                  </span>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setDirty(true);
                    }}
                    placeholder={
                      scopeType === 'weekly'
                        ? '输入本周周报主题...'
                        : '给今天起个标题（可选）...'
                    }
                    className="w-full bg-transparent text-sm font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/70 outline-none"
                  />
                </div>

                <div className="flex items-center gap-1.5 shrink-0 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setPinned((p) => !p);
                      setDirty(true);
                    }}
                    title={pinned ? '取消置顶' : '置顶日记'}
                    className={`flex h-6 w-6 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                      pinned
                        ? 'border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[var(--warning)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Pin className="h-3 w-3" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleTogglePrivate()}
                    title={isPrivate ? '当前为私密加密篇，点击切换回常规' : '设为私密加密篇'}
                    className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors cursor-pointer ${
                      isPrivate
                        ? 'border-[var(--ds-diary)]/40 bg-[var(--ds-diary-soft)] font-medium text-[var(--ds-diary)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isPrivate ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                    <span>{isPrivate ? '私密加密' : '常规'}</span>
                  </button>

                  {diarySettings?.lock_configured && diarySettings.lock_unlocked && (
                    <button
                      type="button"
                      onClick={() => void handleQuickLockNow()}
                      title="立即清除内存解锁态并重新锁定所有私密日记"
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--ds-diary)]/40 hover:bg-[var(--ds-diary-soft)] hover:text-[var(--ds-diary)] transition-colors cursor-pointer"
                    >
                      <Lock className="h-3 w-3" />
                      <span>立即上锁</span>
                    </button>
                  )}

                  <span className="ml-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                    {saving
                      ? '保存中...'
                      : dirty
                        ? '待自动保存'
                        : lastSavedAt
                          ? `已保存 · ${lastSavedAt}`
                          : '新建空白页'}
                  </span>
                </div>
              </div>

              {/* Mood + Tags + Project Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {/* Mood Picker */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setMoodPickerOpen((o) => !o)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        activeMoodObj
                          ? 'border-[var(--success)]/35 bg-[var(--success-soft)] font-medium text-[var(--success)]'
                          : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <span>{activeMoodObj ? `${activeMoodObj.emoji} ${activeMoodObj.label}` : '+ 心情'}</span>
                    </button>
                    {moodPickerOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-30"
                          onClick={() => setMoodPickerOpen(false)}
                        />
                        <div className="devdock-glass devdock-pop absolute left-0 top-7 z-40 flex items-center gap-1 rounded-xl border border-[var(--border-strong)] p-1.5">
                          {MOOD_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setMood(opt.id === mood ? '' : opt.id);
                                setDirty(true);
                                setMoodPickerOpen(false);
                              }}
                              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs cursor-pointer ${
                                mood === opt.id
                                  ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                              }`}
                            >
                              <span>{opt.emoji}</span>
                              <span>{opt.label}</span>
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Tags */}
                  {tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent)]"
                    >
                      <span>#{t}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setTags((prev) => prev.filter((x) => x !== t));
                          setDirty(true);
                        }}
                        className="hover:opacity-70 cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}

                  {addingTag ? (
                    <input
                      type="text"
                      autoFocus
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      onBlur={handleAddTag}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddTag();
                        } else if (e.key === 'Escape') {
                          setTagDraft('');
                          setAddingTag(false);
                        }
                      }}
                      placeholder="输入标签回车"
                      className="h-5 w-24 rounded-full border border-[var(--accent)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setAddingTag(true)}
                      className="inline-flex items-center gap-0.5 rounded-full border border-dashed border-[var(--border-strong)] px-2 py-0.5 text-[11px] text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      <Hash className="h-2.5 w-2.5" />
                      <span>标签</span>
                    </button>
                  )}

                  {/* Optional Project Selector */}
                  <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    <FolderKanban className="h-3 w-3 text-[var(--text-muted)]" />
                    <select
                      value={projectId}
                      onChange={(e) => {
                        setProjectId(e.target.value);
                        setDirty(true);
                      }}
                      className="bg-transparent text-[11px] text-[var(--text-secondary)] outline-none cursor-pointer"
                    >
                      <option value="">个人 / 不限项目</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="text-[11px] text-[var(--text-muted)]">
                  {uploadingImg ? '正在上传图片...' : '支持直接粘贴截图 (⌘/Ctrl+V)'}
                </div>
              </div>
            </div>

            {/* Collapsible Daily Moments Timeline */}
            {scopeType === 'daily' && (
              <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setMomentsOpen((o) => !o)}
                    className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {momentsOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    <span>今日闪念时间轴</span>
                    <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-px text-[10.5px] font-semibold text-[var(--accent)] tabular-nums">
                      {moments.length}
                    </span>
                  </button>

                  {moments.length > 0 && (
                    <button
                      type="button"
                      onClick={handleMergeMomentsIntoBody}
                      className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      一键插入正文
                    </button>
                  )}
                </div>

                {momentsOpen && (
                  <div className="mt-2 space-y-1.5">
                    {moments.length > 0 && (
                      <div className="max-h-28 space-y-1 overflow-y-auto pr-0.5">
                        {moments.map((m) => (
                          <div
                            key={m.id}
                            className="group flex items-start gap-2 rounded-lg bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs"
                          >
                            <span className="shrink-0 font-mono-code text-[11px] text-[var(--accent)] tabular-nums">
                              {formatTimeHHMM(m.created_at)}
                            </span>
                            <span className="flex-1 break-words text-[var(--text-primary)]">
                              {m.content}
                            </span>
                            {m.tags.length > 0 && (
                              <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
                                {m.tags.map((t) => `#${t}`).join(' ')}
                              </span>
                            )}
                            {m.source_module !== 'manual' && (
                              <span className="shrink-0 rounded bg-[var(--bg-canvas)] px-1.5 py-px text-[10.5px] text-[var(--text-muted)]">
                                {m.source_module}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteMoment(m.id)}
                              className="shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:text-[var(--danger)] cursor-pointer transition-opacity"
                              title="删除闪念"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={quickMomentText}
                        onChange={(e) => setQuickMomentText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleAddMoment();
                          }
                        }}
                        placeholder="随手记一条带时间戳的闪念，按 Enter 立即保存..."
                        className="h-7 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="button"
                        disabled={!quickMomentText.trim() || addingMoment}
                        onClick={() => void handleAddMoment()}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        <span>记录</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Split Editor & Interactive Preview */}
            <div className="flex flex-1 min-h-0 overflow-hidden">
              {viewMode !== 'read' && (
                <div
                  onPasteCapture={handleEditorPasteCapture}
                  className={`flex min-w-0 flex-col overflow-hidden ${
                    viewMode === 'split'
                      ? 'w-1/2 border-r border-[var(--border-subtle)]'
                      : 'flex-1'
                  }`}
                >
                  {/* Markdown quick formatting bar */}
                  <div className="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-[11px] text-[var(--text-muted)] select-none">
                    <span className="font-mono-code font-medium text-[var(--text-secondary)]">
                      Markdown
                    </span>
                    <span className="mx-1 opacity-40">·</span>
                    <button
                      type="button"
                      onClick={() => insertAtCursor('\n- [ ] ')}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <ListTodo className="h-3 w-3" />
                      <span>待办</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => insertAtCursor('\n```sql\n\n```\n')}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Code2 className="h-3 w-3" />
                      <span>代码块</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => insertAtCursor('\n> 💡 思考：\n')}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Quote className="h-3 w-3" />
                      <span>引用</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <ImagePlus className="h-3 w-3" />
                      <span>插入图片</span>
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void uploadAndInsertImage(file);
                        e.target.value = '';
                      }}
                    />
                  </div>

                  <div className="flex-1 min-h-0">
                    <Editor
                      language="markdown"
                      value={content}
                      theme={getDevDockMonacoTheme(settings.theme, settings.themePreset)}
                      onMount={(ed) => {
                        editorRef.current = ed;
                      }}
                      onChange={(val) => {
                        setContent(val ?? '');
                        setDirty(true);
                      }}
                      options={{
                        ...DEVDOCK_MONACO_BASE_OPTIONS,
                        fontSize: settings.editorFontSize,
                        fontFamily: settings.editorFontFamily,
                        wordWrap: 'on',
                        lineNumbers: 'off',
                        folding: false,
                        glyphMargin: false,
                        lineDecorationsWidth: 12,
                        padding: { top: 14, bottom: 16 },
                        renderLineHighlight: 'line',
                      }}
                    />
                  </div>
                </div>
              )}

              {viewMode !== 'edit' && (
                <div className={viewMode === 'split' ? 'w-1/2 min-w-0 h-full overflow-hidden' : 'flex-1 min-w-0 h-full overflow-hidden'}>
                  <MarkdownPreview
                    content={content}
                    onToggleTodoLine={handleToggleTodo}
                    emptyPlaceholder="开始记录今天的开发进度、排查备忘或生活随想，支持 Markdown 与待办勾选"
                    className={
                      viewMode === 'read'
                        ? 'mx-auto h-full max-w-3xl overflow-y-auto px-8 py-6'
                        : 'h-full overflow-y-auto p-5'
                    }
                  />
                </div>
              )}
            </div>

            {/* Footer Metrics Strip */}
            <div className="flex h-7 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 text-[11px] text-[var(--text-muted)] select-none">
              <div className="flex items-center gap-3 tabular-nums">
                <span>字数 {liveWordCount}</span>
                {liveTodos.total > 0 && (
                  <span className="text-[var(--success)]">
                    待办 {liveTodos.done}/{liveTodos.total}
                  </span>
                )}
                <span>预计阅读 {readMinutes} 分钟</span>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-mono-code truncate max-w-xs">
                  {isPrivate
                    ? 'AES-256-GCM 密文存储（已隔离 AI 与明文镜像）'
                    : diarySettings?.mirror_enabled
                      ? `镜像：${diarySettings.mirror_dir}`
                      : '本地 SQLite 持久化'}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      <DiarySettingsModal
        open={settingsModal.open}
        initialTab={settingsModal.tab}
        onClose={() => setSettingsModal((s) => ({ ...s, open: false }))}
        onChanged={() => {
          void loadSidebarMeta();
          void loadActiveEntry(scopeType, scopeKey);
          void loadEntriesList();
        }}
      />
    </div>
  );
};
