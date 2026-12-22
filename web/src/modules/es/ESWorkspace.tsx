import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  FileCode2,
  FileText,
  History,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Save,
  SearchCode,
  ShieldAlert,
  Sparkles,
  Table2,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { DEVDOCK_MONACO_BASE_OPTIONS, getDevDockMonacoTheme } from '@/lib/monaco';
import { ApiError, api } from '@/lib/api';
import { formatShortcut } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';
import { GuardConfirmDialog } from '@/components/GuardConfirmDialog';
import type {
  Connection,
  ESClusterOverview,
  ESExecuteResult,
  ESFieldInfo,
  ESMappingResult,
  Environment,
  GuardDecision,
  SavedQuery,
} from '@/types';
import { findDSLBlockAtLine, formatDSLSource, parseDSLBlocks } from './dslParser';
import {
  ES_DSL_LANGUAGE_ID,
  clearESCompletionContext,
  ensureESDSLMonacoLanguage,
  setESCompletionContext,
} from './esCompletion';

interface ESWorkspaceProps {
  connection: Connection;
  env?: Environment;
}

interface DSLSubTab {
  id: string;
  title: string;
  kind: 'dsl' | 'preview';
  dsl: string;
  indexName?: string;
  savedQueryId?: string | null;
  savedQueryTitle?: string;
}

interface ESExecHistoryEntry {
  id: string;
  method: string;
  path: string;
  body: string;
  statusCode: number;
  durationMs: number;
  ok: boolean;
  error?: string;
  executedAt: number;
}

const DEFAULT_TREE_WIDTH = 288;
const DEFAULT_EDITOR_HEIGHT = 250;

function formatStoreBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function healthDotClass(health: string): string {
  switch (health.toLowerCase()) {
    case 'green':
      return 'bg-[var(--success)]';
    case 'yellow':
      return 'bg-[var(--warning)]';
    case 'red':
      return 'bg-[var(--danger)]';
    default:
      return 'bg-[var(--text-muted)]';
  }
}

function makeDefaultDSL(indexName?: string): string {
  const target = indexName ? `${indexName}/_search` : '_search';
  return `// 提示：可将光标停在任意请求块内按 ${formatShortcut('Enter')} 运行当前块\nGET _cluster/health\n\nGET _cat/indices?v&s=store.size:desc\n\nPOST ${target}\n{\n  "query": {\n    "match_all": {}\n  },\n  "size": 20\n}`;
}

function makeDSLTemplates(indexName: string) {
  const idx = indexName || 'my-index';
  return [
    {
      label: '全量预览 (_search)',
      snippet: `POST ${idx}/_search\n{\n  "query": {\n    "match_all": {}\n  },\n  "size": 20\n}`,
    },
    {
      label: 'Bool 多条件过滤 + 排序',
      snippet: `POST ${idx}/_search\n{\n  "query": {\n    "bool": {\n      "must": [\n        { "match": { "message": "error" } }\n      ],\n      "filter": [\n        { "range": { "@timestamp": { "gte": "now-24h/h", "lte": "now" } } }\n      ]\n    }\n  },\n  "sort": [\n    { "@timestamp": { "order": "desc" } }\n  ],\n  "size": 50\n}`,
    },
    {
      label: 'Terms 分组统计聚合',
      snippet: `POST ${idx}/_search\n{\n  "size": 0,\n  "aggs": {\n    "top_groups": {\n      "terms": {\n        "field": "status.keyword",\n        "size": 20\n      }\n    }\n  }\n}`,
    },
    {
      label: 'Date Histogram 时序聚合',
      snippet: `POST ${idx}/_search\n{\n  "size": 0,\n  "aggs": {\n    "timeline": {\n      "date_histogram": {\n        "field": "@timestamp",\n        "fixed_interval": "1h"\n      }\n    }\n  }\n}`,
    },
    {
      label: '集群健康 / 节点 / 分片概览',
      snippet: `GET _cluster/health\n\nGET _cat/nodes?v\n\nGET _cat/shards?v`,
    },
    {
      label: '批量写入 (_bulk NDJSON)',
      snippet: `POST _bulk\n{ "index": { "_index": "${idx}", "_id": "1" } }\n{ "title": "示例文档", "status": "ok" }`,
    },
  ];
}

export const ESWorkspace: React.FC<ESWorkspaceProps> = ({ connection, env }) => {
  const {
    pushToast,
    theme,
    settings,
    activeTabId,
    confirmAction,
    setAIContext,
    openAIDrawer,
  } = useWorkspaceStore();

  const treeWidthStorageKey = `devdock.es.treeWidth.${connection.id}`;
  const editorHeightStorageKey = `devdock.es.editorHeight.${connection.id}`;
  const historyStorageKey = `devdock.es.history.${connection.id}`;

  const [treeWidth, setTreeWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(treeWidthStorageKey));
      if (Number.isFinite(v) && v >= 210 && v <= 520) return v;
    } catch {
      // ignore
    }
    return DEFAULT_TREE_WIDTH;
  });
  const [resizingTree, setResizingTree] = useState(false);

  const [editorHeight, setEditorHeight] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(editorHeightStorageKey));
      if (Number.isFinite(v) && v >= 120 && v <= 640) return v;
    } catch {
      // ignore
    }
    return DEFAULT_EDITOR_HEIGHT;
  });
  const [resizingEditor, setResizingEditor] = useState(false);

  const rightPaneRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelUriRef = useRef('');

  const [cluster, setCluster] = useState<ESClusterOverview | null>(null);
  const [loadingCluster, setLoadingCluster] = useState(false);
  const [clusterError, setClusterError] = useState<string | null>(null);
  const [indexFilter, setIndexFilter] = useState('');
  const [showSystemIndices, setShowSystemIndices] = useState(false);
  const [activeIndex, setActiveIndex] = useState<string>(connection.config.database || '');
  const [expandedIndices, setExpandedIndices] = useState<Record<string, boolean>>({});
  const [mappingsByIndex, setMappingsByIndex] = useState<Record<string, ESMappingResult>>({});
  const [loadingMappingIndex, setLoadingMappingIndex] = useState<string | null>(null);

  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [savedExpanded, setSavedExpanded] = useState(true);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveTitleInput, setSaveTitleInput] = useState('');
  const [savingQuery, setSavingQuery] = useState(false);

  const [subTabs, setSubTabs] = useState<DSLSubTab[]>([
    {
      id: 'dsl-main',
      title: 'DSL 1',
      kind: 'dsl',
      dsl: makeDefaultDSL(connection.config.database || ''),
    },
  ]);
  const [activeSubTabId, setActiveSubTabId] = useState('dsl-main');
  const [subTabCtxMenu, setSubTabCtxMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);
  const subTabCtxRef = useRef<HTMLDivElement | null>(null);

  const [cursorLine, setCursorLine] = useState(1);
  const [running, setRunning] = useState(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const templateMenuRef = useRef<HTMLDivElement | null>(null);

  const [execMap, setExecMap] = useState<
    Record<string, { result: ESExecuteResult | null; error: string | null }>
  >({});
  const [resultView, setResultView] = useState<'json' | 'table' | 'mapping'>('json');
  const [cellDetailModal, setCellDetailModal] = useState<{
    rowIdx: number;
    col: string;
    value: string;
  } | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyList, setHistoryList] = useState<ESExecHistoryEntry[]>(() => {
    try {
      const raw = localStorage.getItem(historyStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });

  const [guardPrompt, setGuardPrompt] = useState<{
    decision: GuardDecision;
    method: string;
    path: string;
    body: string;
    tabId: string;
  } | null>(null);

  const activeSubTab = subTabs.find((t) => t.id === activeSubTabId) || subTabs[0];
  const activeExecState = execMap[activeSubTab.id] || { result: null, error: null };
  const execResult = activeExecState.result;
  const execError = activeExecState.error;
  const isReadOnly = Boolean(env?.read_only_default || connection.config.read_only);

  const dslBlocks = useMemo(() => parseDSLBlocks(activeSubTab.dsl), [activeSubTab.dsl]);
  const activeBlock = useMemo(
    () => findDSLBlockAtLine(dslBlocks, cursorLine),
    [dslBlocks, cursorLine]
  );

  // Sync autocomplete context whenever indices, activeIndex, or loaded mappings change
  const fieldsByIndex = useMemo(() => {
    const map: Record<string, ESFieldInfo[]> = {};
    for (const [k, v] of Object.entries(mappingsByIndex)) {
      map[k] = v.fields;
    }
    return map;
  }, [mappingsByIndex]);

  useEffect(() => {
    if (!modelUriRef.current) return;
    setESCompletionContext(modelUriRef.current, {
      activeIndex,
      indices: (cluster?.indices || []).map((i) => i.index),
      fieldsByIndex,
    });
  }, [activeIndex, cluster, fieldsByIndex]);

  useEffect(() => {
    return () => {
      if (modelUriRef.current) {
        clearESCompletionContext(modelUriRef.current);
      }
    };
  }, []);

  // Dismiss menus on outside click / escape
  useEffect(() => {
    if (!subTabCtxMenu && !templateMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (subTabCtxRef.current && !subTabCtxRef.current.contains(e.target as Node)) {
        setSubTabCtxMenu(null);
      }
      if (templateMenuRef.current && !templateMenuRef.current.contains(e.target as Node)) {
        setTemplateMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSubTabCtxMenu(null);
        setTemplateMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [subTabCtxMenu, templateMenuOpen]);

  const loadCluster = useCallback(async () => {
    setLoadingCluster(true);
    setClusterError(null);
    try {
      const ov = await api.esCluster(connection.id);
      setCluster(ov);
      if (!activeIndex) {
        const firstUserIndex = ov.indices.find((i) => !i.is_system) || ov.indices[0];
        if (firstUserIndex) {
          setActiveIndex(firstUserIndex.index);
        }
      }
    } catch (e) {
      setClusterError((e as Error).message);
    } finally {
      setLoadingCluster(false);
    }
  }, [connection.id, activeIndex]);

  const loadSavedQueries = useCallback(async () => {
    try {
      const list = await api.listQueries(connection.id);
      setSavedQueries(list.filter((q) => q.kind === 'es_dsl'));
    } catch {
      // ignore
    }
  }, [connection.id]);

  useEffect(() => {
    void loadCluster();
    void loadSavedQueries();
  }, [loadCluster, loadSavedQueries]);

  const ensureMapping = useCallback(
    async (indexName: string, force = false) => {
      if (!indexName) return null;
      if (!force && mappingsByIndex[indexName]) return mappingsByIndex[indexName];
      setLoadingMappingIndex(indexName);
      try {
        const res = await api.esMapping(connection.id, indexName);
        setMappingsByIndex((prev) => ({ ...prev, [indexName]: res }));
        return res;
      } catch (e) {
        pushToast({
          kind: 'error',
          title: `获取 Mapping 失败：${indexName}`,
          detail: (e as Error).message,
        });
        return null;
      } finally {
        setLoadingMappingIndex(null);
      }
    },
    [connection.id, mappingsByIndex, pushToast]
  );

  // Auto-load mapping for activeIndex so autocomplete works immediately
  useEffect(() => {
    if (activeIndex && !mappingsByIndex[activeIndex]) {
      void ensureMapping(activeIndex);
    }
  }, [activeIndex, mappingsByIndex, ensureMapping]);

  const updateActiveSubTab = useCallback(
    (patch: Partial<DSLSubTab>) => {
      setSubTabs((prev) => prev.map((t) => (t.id === activeSubTab.id ? { ...t, ...patch } : t)));
    },
    [activeSubTab.id]
  );

  const createNewDSLSubTab = (initialDSL?: string, title?: string) => {
    const num = subTabs.filter((t) => t.kind === 'dsl').length + 1;
    const id = `dsl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const nextTab: DSLSubTab = {
      id,
      title: title || `DSL ${num}`,
      kind: 'dsl',
      dsl:
        initialDSL ??
        `POST ${activeIndex || '_all'}/_search\n{\n  "query": {\n    "match_all": {}\n  },\n  "size": 20\n}`,
    };
    setSubTabs((prev) => [...prev, nextTab]);
    setActiveSubTabId(id);
    setTimeout(() => editorRef.current?.focus(), 20);
    return id;
  };

  const closeSubTab = (id: string) => {
    if (subTabs.length <= 1) return;
    setSubTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      const next = prev.filter((t) => t.id !== id);
      if (activeSubTabId === id && next.length > 0) {
        setActiveSubTabId(next[Math.max(0, idx - 1)].id);
      }
      return next;
    });
  };

  const appendHistory = useCallback(
    (entry: Omit<ESExecHistoryEntry, 'id' | 'executedAt'>) => {
      setHistoryList((prev) => {
        const next: ESExecHistoryEntry[] = [
          {
            ...entry,
            id: `eh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            executedAt: Date.now(),
          },
          ...prev,
        ].slice(0, 30);
        try {
          localStorage.setItem(historyStorageKey, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [historyStorageKey]
  );

  const executeDSL = useCallback(
    async (method: string, path: string, body: string, confirmed = false, targetTabId?: string) => {
      const tabId = targetTabId || activeSubTab.id;
      setRunning(true);
      setExecMap((prev) => ({
        ...prev,
        [tabId]: { result: prev[tabId]?.result ?? null, error: null },
      }));
      try {
        const res = await api.esExecute(connection.id, {
          method,
          path,
          body,
          confirmed,
        });
        setExecMap((prev) => ({
          ...prev,
          [tabId]: { result: res, error: res.error_reason || null },
        }));
        if (res.hits && res.hits.length > 0) {
          setResultView((curr) => (curr === 'mapping' ? 'table' : curr));
        }
        appendHistory({
          method: res.method,
          path: res.path,
          body,
          statusCode: res.status_code,
          durationMs: res.duration_ms,
          ok: res.status_code < 400,
          error: res.error_reason,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.guard) {
          setGuardPrompt({
            decision: err.guard,
            method,
            path,
            body,
            tabId,
          });
          return;
        }
        const msg = (err as Error).message;
        setExecMap((prev) => ({
          ...prev,
          [tabId]: { result: prev[tabId]?.result ?? null, error: msg },
        }));
        appendHistory({
          method,
          path,
          body,
          statusCode: err instanceof ApiError ? err.status : 0,
          durationMs: 0,
          ok: false,
          error: msg,
        });
        if (err instanceof ApiError && err.status === 403) {
          pushToast({ kind: 'warning', title: '只读保护已拦截操作', detail: msg });
        }
      } finally {
        setRunning(false);
      }
    },
    [activeSubTab.id, connection.id, appendHistory, pushToast]
  );

  const runActiveBlock = useCallback(() => {
    const ed = editorRef.current;
    const model = ed?.getModel();
    const sel = ed?.getSelection();
    if (sel && model && !sel.isEmpty()) {
      const selText = model.getValueInRange(sel);
      const selBlocks = parseDSLBlocks(selText);
      if (selBlocks.length > 0) {
        const b = selBlocks[0];
        void executeDSL(b.method, b.path, b.body);
        return;
      }
    }

    const line = ed?.getPosition()?.lineNumber ?? cursorLine;
    const text = model?.getValue() ?? activeSubTab.dsl;
    const blocks = parseDSLBlocks(text);
    const block = findDSLBlockAtLine(blocks, line);
    if (!block) {
      pushToast({
        kind: 'warning',
        title: '未识别到可执行请求块',
        detail: '请以 GET / POST / PUT / DELETE / HEAD 开头编写请求，例如：GET _cluster/health',
      });
      return;
    }
    void executeDSL(block.method, block.path, block.body);
  }, [activeSubTab.dsl, cursorLine, executeDSL, pushToast]);

  const runActiveBlockRef = useRef<() => void>(() => {});
  runActiveBlockRef.current = runActiveBlock;

  const handleSaveDSL = async () => {
    if (activeSubTab.savedQueryId && activeSubTab.savedQueryTitle) {
      setSavingQuery(true);
      try {
        const updated = await api.updateQuery(activeSubTab.savedQueryId, {
          title: activeSubTab.savedQueryTitle,
          content: activeSubTab.dsl,
        });
        setSavedQueries((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
        pushToast({ kind: 'success', title: `已更新脚本：${updated.title}` });
      } catch (e) {
        pushToast({ kind: 'error', title: '保存失败', detail: (e as Error).message });
      } finally {
        setSavingQuery(false);
      }
      return;
    }
    setSaveTitleInput(activeIndex ? `${activeIndex} 查询` : '');
    setSaveModalOpen(true);
  };

  const saveShortcutRef = useRef<() => void>(() => {});
  saveShortcutRef.current = () => {
    void handleSaveDSL();
  };

  const handleCreateSavedQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = saveTitleInput.trim();
    if (!title) return;
    setSavingQuery(true);
    try {
      const created = await api.saveQuery({
        connection_id: connection.id,
        title,
        kind: 'es_dsl',
        content: activeSubTab.dsl,
      });
      setSavedQueries((prev) => [created, ...prev]);
      updateActiveSubTab({
        kind: 'dsl',
        title: created.title,
        savedQueryId: created.id,
        savedQueryTitle: created.title,
      });
      setSavedExpanded(true);
      setSaveModalOpen(false);
      pushToast({ kind: 'success', title: `已保存 DSL：${created.title}` });
    } catch (err) {
      pushToast({ kind: 'error', title: '保存失败', detail: (err as Error).message });
    } finally {
      setSavingQuery(false);
    }
  };

  const handleDeleteSavedQuery = async (q: SavedQuery) => {
    const ok = await confirmAction({
      title: '确认删除已保存的 DSL',
      description: '确定要删除以下脚本吗？',
      detail: q.title,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteQuery(q.id);
      setSavedQueries((prev) => prev.filter((i) => i.id !== q.id));
      setSubTabs((prev) =>
        prev.map((t) =>
          t.savedQueryId === q.id ? { ...t, savedQueryId: null, savedQueryTitle: '' } : t
        )
      );
      pushToast({ kind: 'info', title: `已删除脚本：${q.title}` });
    } catch (e) {
      pushToast({ kind: 'error', title: '删除失败', detail: (e as Error).message });
    }
  };

  const handlePreviewIndex = (indexName: string) => {
    setActiveIndex(indexName);
    const dsl = `POST ${indexName}/_search\n{\n  "query": {\n    "match_all": {}\n  },\n  "size": 20\n}`;
    const existingPreview = subTabs.find((t) => t.kind === 'preview');
    let targetId = 'preview-es';
    if (existingPreview) {
      targetId = existingPreview.id;
      setSubTabs((prev) =>
        prev.map((t) =>
          t.id === existingPreview.id
            ? { ...t, title: `预览: ${indexName}`, dsl, indexName }
            : t
        )
      );
      setActiveSubTabId(targetId);
    } else {
      setSubTabs((prev) => [
        ...prev,
        { id: targetId, title: `预览: ${indexName}`, kind: 'preview', dsl, indexName },
      ]);
      setActiveSubTabId(targetId);
    }
    setResultView('table');
    void executeDSL(
      'POST',
      `/${indexName}/_search`,
      JSON.stringify({ query: { match_all: {} }, size: 20 }, null, 2),
      false,
      targetId
    );
  };

  const handleInspectIndexMapping = async (indexName: string) => {
    setActiveIndex(indexName);
    setExpandedIndices((prev) => ({ ...prev, [indexName]: true }));
    await ensureMapping(indexName, true);
    setResultView('mapping');
  };

  const handleFormatDSL = () => {
    const { formatted, changedCount } = formatDSLSource(activeSubTab.dsl);
    if (changedCount === 0) {
      pushToast({ kind: 'info', title: '当前未检测到可格式化的 JSON 请求体' });
      return;
    }
    updateActiveSubTab({ dsl: formatted });
    pushToast({ kind: 'info', title: `已格式化 ${changedCount} 个请求体` });
  };

  const insertTextAtCursor = (snippet: string) => {
    const ed = editorRef.current;
    if (!ed) {
      updateActiveSubTab({ dsl: activeSubTab.dsl + '\n\n' + snippet });
      return;
    }
    const sel = ed.getSelection();
    if (sel) {
      ed.executeEdits('devdock-es', [{ range: sel, text: snippet, forceMoveMarkers: true }]);
      ed.focus();
    }
  };

  const visibleIndices = useMemo(() => {
    const list = cluster?.indices || [];
    const q = indexFilter.trim().toLowerCase();
    return list.filter((i) => {
      if (!showSystemIndices && i.is_system) return false;
      if (q && !i.index.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [cluster, indexFilter, showSystemIndices]);

  // Flatten _source hits into tabular columns & rows
  const hitTable = useMemo(() => {
    const hits = execResult?.hits || [];
    if (hits.length === 0) return { columns: [] as string[], rows: [] as Record<string, unknown>[] };
    const colSet = new Set<string>(['_id', '_index']);
    const hasScore = hits.some((h) => h._score !== undefined && h._score !== null);
    if (hasScore) colSet.add('_score');

    const rows: Record<string, unknown>[] = hits.map((h) => {
      const row: Record<string, unknown> = {
        _id: h._id,
        _index: h._index,
      };
      if (hasScore) row._score = h._score ?? null;
      if (h._source && typeof h._source === 'object') {
        for (const [k, v] of Object.entries(h._source)) {
          colSet.add(k);
          row[k] = v;
        }
      }
      return row;
    });

    return { columns: Array.from(colSet), rows };
  }, [execResult]);

  const handleExportHitsCSV = async () => {
    if (hitTable.rows.length === 0) return;
    const flatRows = hitTable.rows.map((r) => {
      const obj: Record<string, unknown> = {};
      for (const c of hitTable.columns) {
        const val = r[c];
        obj[c] = val !== null && typeof val === 'object' ? JSON.stringify(val) : val;
      }
      return obj;
    });
    const stamp = new Date().toISOString().replace(/[:T-]/g, '').slice(0, 14);
    const filename = `${activeIndex || 'es_hits'}_${stamp}.csv`;
    try {
      const res = await api.prepareCSVExport({
        filename,
        columns: hitTable.columns,
        rows: flatRows,
      });
      const a = document.createElement('a');
      a.href = res.download_url;
      a.download = res.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {
      pushToast({ kind: 'error', title: '导出 CSV 失败', detail: (e as Error).message });
    }
  };

  const handleExportJSON = async () => {
    if (!execResult?.formatted) return;
    const stamp = new Date().toISOString().replace(/[:T-]/g, '').slice(0, 14);
    const filename = `${activeIndex || 'es_result'}_${stamp}.json`;
    try {
      const res = await api.prepareTextExport({ filename, content: execResult.formatted });
      const a = document.createElement('a');
      a.href = res.download_url;
      a.download = res.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {
      pushToast({ kind: 'error', title: '导出 JSON 失败', detail: (e as Error).message });
    }
  };

  const handleResizeTreeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeWidth;
    setResizingTree(true);
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(520, Math.max(210, Math.round(startW + (ev.clientX - startX))));
      setTreeWidth(next);
      try {
        localStorage.setItem(treeWidthStorageKey, String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setResizingTree(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResizeEditorStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = editorHeight;
    const paneH = rightPaneRef.current?.getBoundingClientRect().height || window.innerHeight;
    const maxH = Math.max(220, paneH - 180);
    setResizingEditor(true);
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(maxH, Math.max(120, Math.round(startH + (ev.clientY - startY))));
      setEditorHeight(next);
      try {
        localStorage.setItem(editorHeightStorageKey, String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setResizingEditor(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const activeMapping = activeIndex ? mappingsByIndex[activeIndex] : undefined;
  const activeFieldCount = activeMapping?.fields.length ?? 0;

  const applyDSLFromAI = useCallback(
    (code: string) => {
      const cleaned = code.trim();
      if (!cleaned) return;
      setSubTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeSubTab.id) return t;
          const cur = t.dsl.trim();
          return { ...t, dsl: cur ? `${t.dsl.replace(/\s+$/, '')}\n\n${cleaned}` : cleaned };
        })
      );
      setTimeout(() => editorRef.current?.focus(), 20);
      pushToast({ kind: 'success', title: '已填入 DSL 编辑器' });
    },
    [activeSubTab.id, pushToast]
  );

  const esAIContext = useMemo(() => {
    const fieldLines = (activeMapping?.fields || [])
      .slice(0, 60)
      .map((f) => `- ${f.path} (${f.type})`);
    const parts = [
      `引擎: ${cluster?.distribution === 'opensearch' ? 'OpenSearch' : 'Elasticsearch'} ${cluster?.version || ''} (${connection.name})`,
      `当前索引: ${activeIndex || '_all'}`,
      `索引总数: ${cluster?.indices?.length ?? 0}`,
    ];
    if (fieldLines.length > 0) {
      parts.push(`当前索引 Mapping 字段:\n${fieldLines.join('\n')}`);
    }
    if (activeBlock) {
      parts.push(
        `当前光标请求块:\n${activeBlock.method} ${activeBlock.path}\n${activeBlock.body.slice(0, 1200)}`
      );
    }
    return {
      source: 'es' as const,
      label: `${connection.name} · ${activeIndex || '_all'} (${activeFieldCount}字段)`,
      text: parts.join('\n'),
      applyLabel: '填入 DSL 编辑器',
      connectionId: connection.id,
      activeTarget: activeIndex,
    };
  }, [cluster, connection.id, connection.name, activeIndex, activeMapping, activeFieldCount, activeBlock]);

  useEffect(() => {
    if (activeTabId === `es-${connection.id}`) {
      setAIContext(esAIContext, applyDSLFromAI);
    }
  }, [activeTabId, connection.id, esAIContext, applyDSLFromAI, setAIContext]);

  return (
    <div className="flex h-full min-h-0 bg-[var(--bg-canvas)]">
      {/* Left: Cluster Health + Indices + Mapping Fields + Saved DSL */}
      <div
        style={{ width: `${treeWidth}px` }}
        className={`relative flex shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] ${
          resizingTree ? 'select-none' : ''
        }`}
      >
        {/* Cluster health banner */}
        <div className="border-b border-[var(--border-subtle)] px-2.5 py-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${healthDotClass(cluster?.status || 'unknown')}`}
                title={`集群状态：${cluster?.status || 'unknown'}`}
              />
              <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                {cluster?.cluster_name || connection.name}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadCluster()}
              title="刷新集群与索引列表"
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingCluster ? 'animate-spin' : ''}`} />
            </button>
          </div>
          {cluster && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code font-medium text-[var(--accent)]">
                {cluster.distribution === 'opensearch' ? 'OpenSearch' : 'ES'} {cluster.version}
              </span>
              <span className="font-mono-code tabular-nums">
                {cluster.number_of_nodes} 节点 · {(cluster.indices || []).length} 索引
              </span>
              {cluster.unassigned_shards > 0 && (
                <span className="rounded bg-[var(--warning-soft)] px-1 py-0.5 font-mono-code text-[var(--warning)]">
                  未分配分片 {cluster.unassigned_shards}
                </span>
              )}
            </div>
          )}
          <div className="flex items-center gap-1.5">
            <input
              value={indexFilter}
              onChange={(e) => setIndexFilter(e.target.value)}
              placeholder="筛选索引名称..."
              className="h-7 flex-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={() => setShowSystemIndices((v) => !v)}
              title="切换显示以 . 开头的系统索引"
              className={`h-7 rounded border px-1.5 text-[11px] font-mono-code cursor-pointer transition-colors ${
                showSystemIndices
                  ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              .sys
            </button>
          </div>
        </div>

        {/* Tree body: Indices + Saved DSL */}
        <div className="flex-1 overflow-auto p-1.5 space-y-2 text-xs">
          {clusterError ? (
            <div className="rounded border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2.5 text-[11px] text-[var(--danger)]">
              <div className="font-medium">连接集群失败</div>
              <div className="mt-1 break-all font-mono-code text-[11px]">{clusterError}</div>
            </div>
          ) : (
            <div className="space-y-0.5">
              <div className="flex items-center justify-between px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                <span>索引列表</span>
                <span className="font-mono-code tabular-nums">{visibleIndices.length}</span>
              </div>
              {visibleIndices.length === 0 ? (
                <div className="px-2 py-4 text-center text-[11px] text-[var(--text-muted)]">
                  {loadingCluster ? '正在加载索引...' : '暂无匹配索引'}
                </div>
              ) : (
                visibleIndices.map((idx) => {
                  const isExp = Boolean(expandedIndices[idx.index]);
                  const isSelected = activeIndex === idx.index;
                  const idxMapping = mappingsByIndex[idx.index];
                  return (
                    <div key={idx.index} className="space-y-0.5">
                      <div
                        onClick={() => {
                          setActiveIndex(idx.index);
                          setExpandedIndices((prev) => ({ ...prev, [idx.index]: !prev[idx.index] }));
                          if (!idxMapping) void ensureMapping(idx.index);
                        }}
                        onDoubleClick={() => handlePreviewIndex(idx.index)}
                        title={`${idx.index} · 文档 ${idx.docs_count} · ${formatStoreBytes(idx.store_size_bytes)}（双击预览数据）`}
                        className={`group flex items-center justify-between gap-1.5 rounded-md px-1.5 py-1.5 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isExp ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          )}
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${healthDotClass(idx.health)}`}
                          />
                          <span className="truncate font-mono-code text-[11.5px]">{idx.index}</span>
                        </div>
                        <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                          {idx.docs_count > 0 ? idx.docs_count.toLocaleString() : formatStoreBytes(idx.store_size_bytes)}
                        </span>
                      </div>

                      {isExp && (
                        <div className="ml-3 space-y-1 border-l border-[var(--border-subtle)] pl-2 py-0.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handlePreviewIndex(idx.index)}
                              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
                            >
                              预览数据
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleInspectIndexMapping(idx.index)}
                              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              Mapping
                            </button>
                            <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                              {idx.pri}P/{idx.rep}R · {formatStoreBytes(idx.store_size_bytes)}
                            </span>
                          </div>
                          {loadingMappingIndex === idx.index && !idxMapping ? (
                            <div className="text-[11px] text-[var(--text-muted)]">加载字段中...</div>
                          ) : idxMapping && idxMapping.fields.length > 0 ? (
                            <div className="max-h-56 overflow-y-auto space-y-0.5 pr-0.5">
                              {idxMapping.fields.map((f) => (
                                <div
                                  key={f.path}
                                  onClick={() => insertTextAtCursor(`"${f.path}"`)}
                                  title={`点击插入 "${f.path}" (${f.type})`}
                                  className="flex items-center justify-between gap-1 rounded px-1 py-0.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                                >
                                  <span className="truncate font-mono-code text-[11px] text-[var(--text-secondary)]">
                                    {f.path}
                                  </span>
                                  <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)]">
                                    {f.type}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="text-[11px] text-[var(--text-muted)]">暂无 Mapping 字段</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Saved DSL Scripts */}
          <div className="border-t border-[var(--border-subtle)] pt-1.5">
            <div
              onClick={() => setSavedExpanded((v) => !v)}
              className="flex items-center justify-between rounded px-1.5 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <div className="flex items-center gap-1.5">
                {savedExpanded ? (
                  <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                ) : (
                  <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                )}
                <FileText className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-[11px] font-medium">已保存 DSL</span>
              </div>
              <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                {savedQueries.length}
              </span>
            </div>
            {savedExpanded && (
              <div className="ml-3 mt-0.5 space-y-0.5">
                {savedQueries.length === 0 ? (
                  <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">暂无保存的 DSL</div>
                ) : (
                  savedQueries.map((q) => (
                    <div
                      key={q.id}
                      onClick={() => {
                        const existing = subTabs.find((t) => t.savedQueryId === q.id);
                        if (existing) {
                          setActiveSubTabId(existing.id);
                          return;
                        }
                        const id = `es-saved-${q.id}`;
                        setSubTabs((prev) => [
                          ...prev,
                          {
                            id,
                            title: q.title,
                            kind: 'dsl',
                            dsl: q.content,
                            savedQueryId: q.id,
                            savedQueryTitle: q.title,
                          },
                        ]);
                        setActiveSubTabId(id);
                      }}
                      className={`group relative flex h-[26px] items-center justify-between gap-2 rounded px-1.5 cursor-pointer ${
                        activeSubTab.savedQueryId === q.id
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <span className="truncate pr-5 text-[11px]">{q.title}</span>
                      <button
                        type="button"
                        title="删除查询"
                        aria-label={`删除查询 ${q.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteSavedQuery(q);
                        }}
                        className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto hover:text-[var(--danger)] cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* Left pane width resizer */}
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={handleResizeTreeStart}
          onDoubleClick={() => setTreeWidth(DEFAULT_TREE_WIDTH)}
          className={`absolute top-0 right-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors ${
            resizingTree ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
          }`}
        />
      </div>

      {/* Right: DSL Sub-tabs + Toolbar + Monaco Editor + Results */}
      <div
        ref={rightPaneRef}
        className={`flex flex-1 min-w-0 flex-col ${resizingEditor ? 'select-none cursor-row-resize' : ''}`}
      >
        {/* Row 0: Sub-tabs */}
        <div
          onContextMenu={(e) => e.preventDefault()}
          className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 select-none"
        >
          <div className="flex flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
            {subTabs.map((st) => {
              const isAct = st.id === activeSubTab.id;
              return (
                <div
                  key={st.id}
                  onClick={() => setActiveSubTabId(st.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 160));
                    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 130));
                    setSubTabCtxMenu({ tabId: st.id, x, y });
                  }}
                  className={`group flex h-6 max-w-44 shrink-0 items-center gap-1.5 rounded px-2 text-[11px] cursor-pointer transition-colors ${
                    isAct
                      ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] font-medium ring-1 ring-[var(--border-subtle)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {st.kind === 'preview' ? (
                    <Table2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                  ) : (
                    <FileCode2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  )}
                  <span className="truncate">{st.title}</span>
                  {subTabs.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeSubTab(st.id);
                      }}
                      className="rounded p-0.5 opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => createNewDSLSubTab()}
              title="新建 DSL 脚本页签"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]/60 hover:bg-[var(--accent)]/20 cursor-pointer transition-colors"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.2]" />
              <span>新建 DSL</span>
            </button>
          </div>
        </div>

        {/* Unified single-row ES DSL toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5">
          {/* Primary execution controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 focus-within:border-[var(--accent)]">
              <Database className="h-3.5 w-3.5 text-[var(--success)] shrink-0" />
              <select
                aria-label="当前上下文索引"
                value={activeIndex}
                onChange={(e) => setActiveIndex(e.target.value)}
                title="选择用于自动补全与模板的默认索引"
                className="h-full min-w-32 max-w-56 bg-transparent font-mono-code text-xs text-[var(--text-primary)] outline-none cursor-pointer"
              >
                <option value="" className="bg-[var(--bg-panel)]">
                  _all（全部索引）
                </option>
                {(cluster?.indices || []).map((idx) => (
                  <option key={idx.index} value={idx.index} className="bg-[var(--bg-panel)]">
                    {idx.index}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={running}
              onClick={runActiveBlock}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer transition-colors"
            >
              <Play className="h-3 w-3 fill-current" />
              {running ? '请求中...' : `运行当前块 (${formatShortcut('Enter')})`}
            </button>

            {activeBlock && (
              <span className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[11px] text-[var(--text-secondary)] max-w-72 truncate">
                <span className="font-semibold text-[var(--accent)]">{activeBlock.method}</span>
                <span className="truncate">{activeBlock.path}</span>
              </span>
            )}

            {isReadOnly && (
              <span className="inline-flex h-6 items-center gap-1 rounded bg-[var(--danger-soft)] px-2 text-[11px] font-medium text-[var(--danger)]">
                <ShieldAlert className="h-3 w-3" />
                只读保护
              </span>
            )}
          </div>

          {/* Secondary editor actions */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={savingQuery}
              onClick={() => void handleSaveDSL()}
              title={`保存 DSL (${formatShortcut('S')})`}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{activeSubTab.savedQueryId ? '保存修改' : '保存'}</span>
            </button>
            <button
              type="button"
              onClick={handleFormatDSL}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>格式化</span>
            </button>
            <button
              type="button"
              onClick={() => {
                editorRef.current?.focus();
                editorRef.current?.trigger('toolbar', 'editor.action.triggerSuggest', {});
              }}
              title="触发 Mapping 字段与 DSL 语法补全 (⌥/)"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>补全</span>
              {activeFieldCount > 0 && (
                <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                  {activeFieldCount}字段
                </span>
              )}
            </button>

            <div ref={templateMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setTemplateMenuOpen((v) => !v)}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>模板</span>
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              </button>
              {templateMenuOpen && (
                <div className="devdock-glass devdock-pop absolute right-0 top-8 z-40 w-60 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs">
                  {makeDSLTemplates(activeIndex).map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      onClick={() => {
                        insertTextAtCursor((activeSubTab.dsl.trim() ? '\n\n' : '') + tpl.snippet);
                        setTemplateMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span>{tpl.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs cursor-pointer transition-colors ${
                historyOpen
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>历史</span>
              {historyList.length > 0 && (
                <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                  {historyList.length}
                </span>
              )}
            </button>

            {hitTable.rows.length > 0 && (
              <button
                type="button"
                onClick={() => void handleExportHitsCSV()}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <Download className="h-3 w-3" />
                CSV
              </button>
            )}
            {execResult?.formatted && (
              <button
                type="button"
                onClick={() => void handleExportJSON()}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <Download className="h-3 w-3" />
                JSON
              </button>
            )}
          </div>
        </div>

        {/* Monaco DSL Editor */}
        <div className="shrink-0" style={{ height: `${editorHeight}px` }}>
          <Editor
            height="100%"
            path={`inmemory://devdock/es/${connection.id}/${activeSubTab.id}.esdsl`}
            language={ES_DSL_LANGUAGE_ID}
            theme={getDevDockMonacoTheme(theme)}
            value={activeSubTab.dsl}
            onChange={(val) => updateActiveSubTab({ dsl: val ?? '' })}
            beforeMount={(monaco) => ensureESDSLMonacoLanguage(monaco)}
            onMount={(editor, monaco) => {
              editorRef.current = editor;
              ensureESDSLMonacoLanguage(monaco);
              const uri = editor.getModel()?.uri.toString() || '';
              modelUriRef.current = uri;
              if (uri) {
                setESCompletionContext(uri, {
                  activeIndex,
                  indices: (cluster?.indices || []).map((i) => i.index),
                  fieldsByIndex,
                });
              }
              editor.onDidChangeCursorPosition((ev) => {
                setCursorLine(ev.position.lineNumber);
              });
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
                runActiveBlockRef.current();
              });
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
                saveShortcutRef.current();
              });
              editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.Slash, () => {
                editor.trigger('keyboard', 'editor.action.triggerSuggest', {});
              });
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI, () => {
                useWorkspaceStore.getState().toggleAIDrawer();
              });
            }}
            options={{
              ...DEVDOCK_MONACO_BASE_OPTIONS,
              fontSize: settings.editorFontSize,
              fontFamily: settings.editorFontFamily,
              lineNumbers: settings.sqlLineNumbers ? 'on' : 'off',
              wordWrap: settings.sqlWordWrap ? 'on' : 'off',
              lineNumbersMinChars: 3,
              padding: { top: 8, bottom: 8 },
              fixedOverflowWidgets: true,
              quickSuggestions: { other: true, comments: false, strings: true },
              quickSuggestionsDelay: 80,
              suggestOnTriggerCharacters: true,
              acceptSuggestionOnEnter: 'smart',
            }}
          />
        </div>

        {/* Draggable splitter */}
        <div
          role="separator"
          aria-orientation="horizontal"
          title="上下拖拽调整编辑器高度（双击恢复默认）"
          onPointerDown={handleResizeEditorStart}
          onDoubleClick={() => setEditorHeight(DEFAULT_EDITOR_HEIGHT)}
          className={`group relative flex h-1.5 shrink-0 cursor-row-resize touch-none items-center justify-center border-y border-[var(--border-subtle)] transition-colors ${
            resizingEditor
              ? 'bg-[var(--accent)]/25 border-[var(--accent)]/60'
              : 'bg-[var(--bg-sidebar)] hover:bg-[var(--accent)]/15 hover:border-[var(--accent)]/50'
          }`}
        >
          <span
            className={`h-0.5 w-10 rounded-full transition-colors ${
              resizingEditor
                ? 'bg-[var(--accent)]'
                : 'bg-[var(--border-strong)] group-hover:bg-[var(--accent)]'
            }`}
          />
        </div>

        {/* Bottom Results / Table / Mapping */}
        <div className="flex flex-1 min-h-0 flex-col bg-[var(--bg-canvas)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setResultView('json')}
                className={`rounded px-2 py-0.5 font-medium cursor-pointer ${
                  resultView === 'json'
                    ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                JSON 响应
              </button>
              <button
                type="button"
                onClick={() => setResultView('table')}
                className={`rounded px-2 py-0.5 font-medium cursor-pointer ${
                  resultView === 'table'
                    ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                表格视图 {hitTable.rows.length > 0 ? `(${hitTable.rows.length})` : ''}
              </button>
              <button
                type="button"
                onClick={() => {
                  setResultView('mapping');
                  if (activeIndex && !mappingsByIndex[activeIndex]) {
                    void ensureMapping(activeIndex);
                  }
                }}
                className={`rounded px-2 py-0.5 font-medium cursor-pointer ${
                  resultView === 'mapping'
                    ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                Mapping / Settings
              </button>
            </div>

            <div className="flex items-center gap-2 text-[11px] font-mono-code">
              {execResult && (
                <>
                  <span
                    className={`rounded px-1.5 py-0.5 font-medium ${
                      execResult.status_code < 400
                        ? 'bg-[var(--success-soft)] text-[var(--success)]'
                        : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                    }`}
                  >
                    HTTP {execResult.status_code}
                  </span>
                  {execResult.took_ms !== undefined && (
                    <span className="text-[var(--text-muted)]">took {execResult.took_ms}ms</span>
                  )}
                  <span className="text-[var(--text-muted)]">耗时 {execResult.duration_ms}ms</span>
                  {execResult.hits_total !== undefined && (
                    <span className="text-[var(--text-secondary)]">
                      命中 {execResult.hits_total.toLocaleString()}
                      {execResult.hits_relation === 'gte' ? '+' : ''}
                    </span>
                  )}
                  {execResult.formatted && (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard
                          ?.writeText(execResult.formatted)
                          .then(() => pushToast({ kind: 'info', title: '已复制响应 JSON' }))
                          .catch(() => {});
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {execError && (
            <div className="flex items-start justify-between gap-2 border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-1.5 font-mono-code text-xs text-[var(--danger)] shrink-0">
              <span className="break-all">{execError}</span>
              <button
                type="button"
                onClick={() =>
                  openAIDrawer({
                    task: 'es_fix',
                    context: esAIContext,
                    prompt: `执行以下 ES/OpenSearch 请求时报错：\n${execError}\n\n请结合当前索引 Mapping 定位错误原因，并给出修复后的完整 DSL 请求块。`,
                    autoSend: true,
                  })
                }
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-[var(--danger)]/40 bg-[var(--bg-panel)] px-2 font-sans text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
              >
                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                AI 诊断修复
              </button>
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-hidden">
            {resultView === 'mapping' ? (
              activeMapping ? (
                <Editor
                  height="100%"
                  language="json"
                  theme={getDevDockMonacoTheme(theme)}
                  value={JSON.stringify(
                    {
                      mapping: activeMapping.raw_mapping,
                      settings: activeMapping.raw_settings ?? undefined,
                    },
                    null,
                    2
                  )}
                  options={{
                    ...DEVDOCK_MONACO_BASE_OPTIONS,
                    readOnly: true,
                    fontSize: settings.editorFontSize,
                    fontFamily: settings.editorFontFamily,
                    lineNumbers: 'on',
                    wordWrap: 'on',
                  }}
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
                  请在左侧或下拉框选择一个具体索引查看 Mapping 与 Settings
                </div>
              )
            ) : resultView === 'table' ? (
              hitTable.rows.length > 0 ? (
                <div className="h-full overflow-auto">
                  <table className="min-w-full border-collapse text-left font-mono-code text-[11.5px]">
                    <thead className="sticky top-0 z-10 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                      <tr>
                        <th className="border-b border-r border-[var(--border-subtle)] px-2.5 py-1.5 text-center w-10">
                          #
                        </th>
                        {hitTable.columns.map((col) => (
                          <th
                            key={col}
                            onClick={() => {
                              navigator.clipboard
                                ?.writeText(col)
                                .then(() => pushToast({ kind: 'info', title: `已复制字段名：${col}` }))
                                .catch(() => {});
                            }}
                            title="点击复制字段名"
                            className="border-b border-r border-[var(--border-subtle)] px-2.5 py-1.5 font-medium whitespace-nowrap cursor-pointer hover:text-[var(--accent)]"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {hitTable.rows.map((row, idx) => (
                        <tr
                          key={`${String(row._id)}-${idx}`}
                          className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]/60"
                        >
                          <td className="border-r border-[var(--border-subtle)] px-2 py-1 text-center text-[var(--text-muted)] tabular-nums">
                            {idx + 1}
                          </td>
                          {hitTable.columns.map((col) => {
                            const rawVal = row[col];
                            const isObj = rawVal !== null && typeof rawVal === 'object';
                            const display =
                              rawVal === null || rawVal === undefined
                                ? 'NULL'
                                : isObj
                                  ? JSON.stringify(rawVal)
                                  : String(rawVal);
                            return (
                              <td
                                key={col}
                                onClick={() =>
                                  setCellDetailModal({
                                    rowIdx: idx,
                                    col,
                                    value: isObj ? JSON.stringify(rawVal, null, 2) : display,
                                  })
                                }
                                title={display}
                                className={`max-w-72 truncate border-r border-[var(--border-subtle)] px-2.5 py-1 cursor-pointer ${
                                  rawVal === null || rawVal === undefined
                                    ? 'italic text-[var(--text-muted)]'
                                    : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {display}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
                  {execResult
                    ? '当前响应未包含 hits.hits 文档列表，请切换到「JSON 响应」标签查看完整结果'
                    : '执行 _search 查询后可在此以表格形式查看命中文档'}
                </div>
              )
            ) : execResult ? (
              <Editor
                height="100%"
                language={execResult.is_json ? 'json' : 'plaintext'}
                theme={getDevDockMonacoTheme(theme)}
                value={execResult.formatted || '// 空响应体'}
                options={{
                  ...DEVDOCK_MONACO_BASE_OPTIONS,
                  readOnly: true,
                  fontSize: settings.editorFontSize,
                  fontFamily: settings.editorFontFamily,
                  lineNumbers: 'on',
                  wordWrap: 'on',
                }}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 text-xs text-[var(--text-muted)]">
                <div className="flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5" />
                  <span>将光标置于任意 DSL 请求块内，按 {formatShortcut('Enter')} 即可执行</span>
                </div>
                <span className="text-[11px]">支持 Elasticsearch 7/8 与 OpenSearch，自动复用 SSH 隧道与只读保护</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* History Slide-over */}
      {historyOpen && (
        <div className="flex w-72 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-panel)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold">
              <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
              最近 DSL 执行记录
            </span>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-auto p-2 space-y-1.5 text-xs">
            {historyList.length === 0 ? (
              <div className="py-6 text-center text-[11px] text-[var(--text-muted)]">暂无执行记录</div>
            ) : (
              historyList.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    const snippet = `${item.method} ${item.path}${item.body ? '\n' + item.body : ''}`;
                    createNewDSLSubTab(snippet, `${item.method} ${item.path.slice(0, 18)}`);
                  }}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 hover:border-[var(--accent)] cursor-pointer space-y-1"
                >
                  <div className="flex items-center justify-between font-mono-code text-[11px]">
                    <span className={item.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}>
                      {item.method} · HTTP {item.statusCode || 'ERR'}
                    </span>
                    <span className="text-[var(--text-muted)]">{item.durationMs}ms</span>
                  </div>
                  <div className="truncate font-mono-code text-[11px] text-[var(--text-primary)]">
                    {item.path}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* SubTab context menu */}
      {subTabCtxMenu && (
        <div
          ref={subTabCtxRef}
          style={{ left: subTabCtxMenu.x, top: subTabCtxMenu.y }}
          className="devdock-glass devdock-pop fixed z-[70] w-40 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs"
        >
          <button
            type="button"
            disabled={subTabs.length <= 1}
            onClick={() => {
              closeSubTab(subTabCtxMenu.tabId);
              setSubTabCtxMenu(null);
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
          >
            关闭当前页签
          </button>
          <button
            type="button"
            disabled={subTabs.length <= 1}
            onClick={() => {
              const keep = subTabs.find((t) => t.id === subTabCtxMenu.tabId);
              if (keep) {
                setSubTabs([keep]);
                setActiveSubTabId(keep.id);
              }
              setSubTabCtxMenu(null);
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
          >
            关闭其他页签
          </button>
        </div>
      )}

      {/* Save DSL Modal */}
      {saveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={(e) => void handleCreateSavedQuery(e)}
            className="devdock-glass devdock-pop w-full max-w-sm rounded-xl border border-[var(--border-strong)] p-4 space-y-3"
          >
            <h3 className="text-sm font-semibold">保存 DSL 脚本</h3>
            <input
              autoFocus
              required
              value={saveTitleInput}
              onChange={(e) => setSaveTitleInput(e.target.value)}
              placeholder="输入脚本名称，例如：排查近 1 小时异常日志"
              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                className="h-7 rounded border border-[var(--border-subtle)] px-3 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingQuery}
                className="h-7 rounded bg-[var(--accent)] px-3 text-xs font-medium text-white"
              >
                {savingQuery ? '保存中...' : '保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cell Detail Modal */}
      {cellDetailModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="devdock-glass devdock-pop w-full max-w-xl rounded-xl border border-[var(--border-strong)] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-mono-code text-xs font-semibold">
                第 {cellDetailModal.rowIdx + 1} 行 · {cellDetailModal.col}
              </span>
              <button
                type="button"
                onClick={() => setCellDetailModal(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="max-h-96 overflow-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs text-[var(--text-primary)] whitespace-pre-wrap break-all">
              {cellDetailModal.value}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard
                    ?.writeText(cellDetailModal.value)
                    .then(() => pushToast({ kind: 'info', title: '已复制字段内容' }))
                    .catch(() => {});
                }}
                className="inline-flex h-7 items-center gap-1 rounded bg-[var(--accent)] px-3 text-xs font-medium text-white"
              >
                <Copy className="h-3 w-3" />
                复制内容
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Guard Confirm Dialog */}
      <GuardConfirmDialog
        open={Boolean(guardPrompt)}
        decision={guardPrompt?.decision}
        commandPreview={guardPrompt ? `${guardPrompt.method} ${guardPrompt.path}` : ''}
        loading={running}
        onCancel={() => setGuardPrompt(null)}
        onConfirm={() => {
          if (!guardPrompt) return;
          const pending = guardPrompt;
          setGuardPrompt(null);
          void executeDSL(pending.method, pending.path, pending.body, true, pending.tabId);
        }}
      />
    </div>
  );
};
