import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import {
  DEVDOCK_MONACO_BASE_OPTIONS,
  getDevDockMonacoTheme,
  registerMonacoContextMenu,
  type MonacoExtraMenuItem,
} from '@/lib/monaco';
import { formatShortcut, IS_MAC } from '@/lib/platform';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Database,
  Download,
  FileCode2,
  FilePlus2,
  History,
  KeyRound,
  Loader2,
  Maximize2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Table2,
  Trash2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import type {
  Connection,
  Environment,
  GuardDecision,
  SQLColumnInfo,
  SQLExecResult,
  SQLExportPhase,
  SQLRoutineInfo,
  SQLSubTab,
  SQLTableInfo,
  SQLTableSchema,
  SavedQuery,
} from '@/types';
import { ApiError, api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';
import { GuardConfirmDialog } from '@/components/GuardConfirmDialog';
import {
  clearSQLCompletionSchema,
  ensureSQLCompletionProvider,
  getCurrentStatement,
  parseTableReferences,
  setSQLCompletionSchema,
  type TableRef,
} from './sqlCompletion';
import {
  SQLHoverCard,
  SQLPinnedPeekLayer,
  type PinnedTablePeek,
  type SQLHoverCardTarget,
  type SQLTablePreviewData,
} from './SQLHoverCard';
import {
  SQLHistoryDrawer,
  renderHighlightedText,
  type SQLHistoryEntry,
} from './SQLHistoryDrawer';
import { buildEditableViewSQL, buildFallbackDDL, sanitizeHoverDDL } from './sqlHoverUtils';
import {
  buildCountQuerySQL,
  extractSQLIdentifierAtOffset,
  extractTopLevelLimit,
  resolveStatementForRunCurrent,
  splitSQLStatementRanges,
  type SQLStatementRange,
} from './sqlStatements';
import {
  SqlDatabaseIcon,
  SqlFunctionIcon,
  SqlQueryIcon,
  SqlTableIcon,
  SqlViewIcon,
} from './SQLTreeIcons';
import {
  buildInsertSQL,
  buildUpdateSQL,
  extractSingleTableTargetFromSQL,
  extractTableTargetFromSQL,
  formatTableRef,
  getSQLTypeTextClass,
  resolveResultColumnMetas,
} from './sqlResultUtils';

const SYSTEM_DATABASES = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
  '__internal_schema',
  '__tencentdb__',
  '_statistics_',
  'ndbinfo',
]);

function isSystemDatabase(name: string): boolean {
  return SYSTEM_DATABASES.has(name.toLowerCase());
}

function formatCompactTableRows(rows: number): string {
  if (rows < 1000) return String(rows);
  if (rows < 100_000) {
    return `${(rows / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  if (rows < 1_000_000) {
    return `${Math.round(rows / 1000)}k`;
  }
  if (rows < 10_000_000) {
    return `${(rows / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (rows < 1_000_000_000) {
    return `${(rows / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  return `${(rows / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
}

const MAX_ROW_OPTIONS = [100, 500, 1000, 2000, 5000, 10000];
const MAX_ROWS_STORAGE_KEY = 'devdock.sql.maxRows';
const EDITOR_HEIGHT_STORAGE_KEY = 'devdock.sql.editorHeight';
const TREE_WIDTH_STORAGE_KEY = 'devdock.sql.treeWidth';
const DEFAULT_EDITOR_HEIGHT = 240;
const DEFAULT_TREE_WIDTH = 240;
const RESULT_ROW_HEIGHT = 29;
const RESULT_OVERSCAN = 14;
const RESULT_ROW_NUM_WIDTH = 44;

function estimateCellTextPx(text: string, asciiPx = 7.4, widePx = 13): number {
  let width = 0;
  const len = Math.min(text.length, 96);
  for (let i = 0; i < len; i++) {
    width += text.charCodeAt(i) > 0x2e7f ? widePx : asciiPx;
  }
  return width;
}

const MAX_SQL_HISTORY_ITEMS = 200;

interface SubTabExecState {
  result: SQLExecResult | null;
  error: string;
  lastLimit: number;
  executedSQL?: string;
  executedDB?: string;
  totalRows?: number | null;
}

function legacyDraftStorageKey(connId: string): string {
  return `devdock.sql.draft.${connId}`;
}

function subTabsStorageKey(connId: string): string {
  return `devdock.sql.subtabs.v1.${connId}`;
}

function historyStorageKey(connId: string): string {
  return `devdock.sql.history.v1.${connId}`;
}

function activeDBStorageKey(connId: string): string {
  return `devdock.sql.activeDB.${connId}`;
}

const PREVIEW_VIEW_ID = '__table_preview__';

function loadInitialSubTabs(connId: string): { tabs: SQLSubTab[]; activeId: string } {
  try {
    const raw = localStorage.getItem(subTabsStorageKey(connId));
    if (raw) {
      const parsed = JSON.parse(raw) as { tabs?: SQLSubTab[]; activeId?: string };
      if (Array.isArray(parsed.tabs)) {
        const queryTabs = parsed.tabs.filter((t) => t.kind === 'query');
        if (queryTabs.length > 0) {
          const active =
            parsed.activeId && queryTabs.some((t) => t.id === parsed.activeId)
              ? parsed.activeId
              : queryTabs[0].id;
          return { tabs: queryTabs, activeId: active };
        }
      }
    }
  } catch {
    // ignore
  }
  let initialSQL = 'SELECT 1 AS ok;';
  try {
    const legacy = localStorage.getItem(legacyDraftStorageKey(connId));
    if (legacy !== null) initialSQL = legacy;
  } catch {
    // ignore
  }
  const first: SQLSubTab = {
    id: 'query-1',
    title: '查询 1',
    kind: 'query',
    sql: initialSQL,
  };
  return { tabs: [first], activeId: first.id };
}

function loadSavedHistory(connId: string): SQLHistoryEntry[] {
  try {
    const raw = localStorage.getItem(historyStorageKey(connId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.slice(0, MAX_SQL_HISTORY_ITEMS);
  } catch {
    // ignore
  }
  return [];
}

function mergeClientSQLHistory(
  primary: SQLHistoryEntry[],
  secondary: SQLHistoryEntry[]
): { merged: SQLHistoryEntry[]; extraFromSecondary: SQLHistoryEntry[] } {
  const byKey = new Map<string, SQLHistoryEntry>();
  const keyOf = (item: SQLHistoryEntry) => `${item.database}\u0000${item.sql.trim()}`;
  for (const item of primary) {
    if (!item.sql?.trim()) continue;
    byKey.set(keyOf(item), item);
  }
  const extraFromSecondary: SQLHistoryEntry[] = [];
  for (const item of secondary) {
    if (!item.sql?.trim()) continue;
    const k = keyOf(item);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, item);
      extraFromSecondary.push(item);
    } else {
      const starred = Boolean(prev.starred || item.starred);
      if (item.executedAt > prev.executedAt || starred !== Boolean(prev.starred)) {
        const winner = item.executedAt > prev.executedAt ? { ...item, starred } : { ...prev, starred };
        byKey.set(k, winner);
        extraFromSecondary.push(winner);
      }
    }
  }
  const merged = Array.from(byKey.values())
    .sort((a, b) => b.executedAt - a.executedAt)
    .slice(0, MAX_SQL_HISTORY_ITEMS);
  return { merged, extraFromSecondary };
}

function readSavedActiveDB(connId: string, fallback = ''): string {
  try {
    const saved = localStorage.getItem(activeDBStorageKey(connId));
    if (saved) return saved;
  } catch {
    // ignore
  }
  return fallback;
}

function readSavedMaxRows(fallback = 100): number {
  try {
    const raw = Number(localStorage.getItem(MAX_ROWS_STORAGE_KEY));
    if (MAX_ROW_OPTIONS.includes(raw)) return raw;
  } catch {
    // ignore
  }
  return MAX_ROW_OPTIONS.includes(fallback) ? fallback : 100;
}

function readSavedEditorHeight(): number {
  try {
    const raw = Number(localStorage.getItem(EDITOR_HEIGHT_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= 100 && raw <= 900) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_EDITOR_HEIGHT;
}

function readSavedTreeWidth(): number {
  try {
    const raw = Number(localStorage.getItem(TREE_WIDTH_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= 180 && raw <= 480) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_TREE_WIDTH;
}

function formatSQL(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const clauses = [
    'SELECT',
    'FROM',
    'LEFT JOIN',
    'RIGHT JOIN',
    'INNER JOIN',
    'CROSS JOIN',
    'JOIN',
    'WHERE',
    'GROUP BY',
    'HAVING',
    'ORDER BY',
    'LIMIT',
    'OFFSET',
    'UNION ALL',
    'UNION',
    'SET',
    'VALUES',
  ];
  let out = trimmed.replace(/\s+/g, ' ');
  for (const kw of clauses) {
    const re = new RegExp(`\\b${kw.replace(/ /g, '\\s+')}\\b`, 'gi');
    out = out.replace(re, `\n${kw}`);
  }
  out = out.replace(/\b(AND|OR)\b/gi, '\n  $1');
  return out.replace(/^\n+/, '').replace(/\n{2,}/g, '\n');
}

function tryFormatJSON(raw: string): { isJSON: boolean; formatted: string } {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object') {
        return { isJSON: true, formatted: JSON.stringify(parsed, null, 2) };
      }
    } catch {
      // not valid JSON
    }
  }
  return { isJSON: false, formatted: raw };
}

interface SQLWorkspaceProps {
  connection: Connection;
  env?: Environment;
}

export const SQLWorkspace: React.FC<SQLWorkspaceProps> = ({ connection, env }) => {
  const {
    theme,
    settings,
    activeTabId,
    updateSettings,
    pushToast,
    sendToDevTool,
    confirmAction,
    setAIContext,
    openAIDrawer,
  } = useWorkspaceStore();

  const [databases, setDatabases] = useState<string[]>([]);
  const [activeDB, setActiveDB] = useState<string>(() =>
    readSavedActiveDB(connection.id, connection.config.database || '')
  );
  const [tables, setTables] = useState<SQLTableInfo[]>([]);
  const [routines, setRoutines] = useState<SQLRoutineInfo[]>([]);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [columnsByTable, setColumnsByTable] = useState<Record<string, SQLColumnInfo[]>>({});
  const [crossDbColsRev, setCrossDbColsRev] = useState(0);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [tableSchema, setTableSchema] = useState<SQLTableSchema | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);

  // Tree UI & horizontal resize states
  const [treeWidth, setTreeWidth] = useState<number>(readSavedTreeWidth);
  const [resizingTree, setResizingTree] = useState(false);
  const [treeFilter, setTreeFilter] = useState('');
  const [treeNonEmptyOnly, setTreeNonEmptyOnly] = useState(false);
  const [treeSortByRows, setTreeSortByRows] = useState(false);
  const treeScrollRef = useRef<HTMLDivElement | null>(null);
  const [treeViewportHeight, setTreeViewportHeight] = useState(560);
  const [treeWindow, setTreeWindow] = useState<{ start: number; end: number }>({
    start: 0,
    end: 80,
  });
  const [expandedSections, setExpandedSections] = useState<{
    db: boolean;
    tables: boolean;
    views: boolean;
    functions: boolean;
    queries: boolean;
  }>({
    db: true,
    tables: true,
    views: false,
    functions: false,
    queries: true,
  });

  // Table / view right-click context menu
  const [tableCtxMenu, setTableCtxMenu] = useState<{
    name: string;
    isView: boolean;
    x: number;
    y: number;
  } | null>(null);
  const tableCtxRef = useRef<HTMLDivElement | null>(null);

  // Multi-query sub-tabs inside this connection + separate pure table preview mode
  const initialSubState = useMemo(() => loadInitialSubTabs(connection.id), [connection.id]);
  const [subTabs, setSubTabs] = useState<SQLSubTab[]>(initialSubState.tabs);
  const [activeSubTabId, setActiveSubTabId] = useState<string>(initialSubState.activeId);
  const [activeViewMode, setActiveViewMode] = useState<'query' | 'table'>('query');
  const [previewTarget, setPreviewTarget] = useState<{
    tableName: string;
    sql: string;
  } | null>(null);
  const [subTabExecMap, setSubTabExecMap] = useState<Record<string, SubTabExecState>>({});
  const [subTabCtxMenu, setSubTabCtxMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);
  const subTabCtxRef = useRef<HTMLDivElement | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportMenuPos, setExportMenuPos] = useState<{ top: number; left: number } | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const [exportingCurrent, setExportingCurrent] = useState(false);
  const [fullExportProgress, setFullExportProgress] = useState<{
    status: 'active' | 'done';
    phase: SQLExportPhase | 'done';
    filename: string;
    rowCount: number;
    bytes: number;
    maxRows: number;
    expectedRows: number | null;
    targetKind: 'exact' | 'estimated' | 'limit' | 'unknown';
    startedAt: number;
    elapsedMs: number;
    rowsPerSec: number;
    truncated: boolean;
  } | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const exportStreamStartedAtRef = useRef<number | null>(null);
  const exportDoneTimerRef = useRef<number | null>(null);
  const exportingFull = fullExportProgress?.status === 'active';

  const activeSubTab = useMemo(
    () => subTabs.find((t) => t.id === activeSubTabId) || subTabs[0] || null,
    [subTabs, activeSubTabId]
  );
  const isTableMode = activeViewMode === 'table' && Boolean(previewTarget);
  const activeViewId = isTableMode ? PREVIEW_VIEW_ID : activeSubTab?.id || PREVIEW_VIEW_ID;
  const editorCollapsed = isTableMode;
  const sqlText = isTableMode ? previewTarget?.sql ?? '' : activeSubTab?.sql ?? '';
  const activeQueryId = isTableMode ? null : activeSubTab?.savedQueryId ?? null;
  const activeQueryTitle = isTableMode ? '' : activeSubTab?.savedQueryTitle ?? '';

  const currentExec = subTabExecMap[activeViewId];
  const execResult = currentExec?.result ?? null;
  const execError = currentExec?.error ?? '';
  const lastLimit = currentExec?.lastLimit ?? settings.sqlDefaultLimit;

  const updateActiveSubTab = useCallback(
    (patch: Partial<SQLSubTab>) => {
      if (!activeSubTab) return;
      setSubTabs((prev) =>
        prev.map((t) => (t.id === activeSubTab.id ? { ...t, ...patch } : t))
      );
    },
    [activeSubTab]
  );

  const liveViewIdRef = useRef<string>(activeViewId);
  const liveSQLRef = useRef<string>(sqlText);
  const pendingDraftRef = useRef<{ viewId: string; sql: string } | null>(null);
  const draftSyncTimerRef = useRef<number | null>(null);
  const gutterSyncTimerRef = useRef<number | null>(null);
  const suppressEditorChangeRef = useRef(false);
  const [hasSQLText, setHasSQLText] = useState<boolean>(() => Boolean(sqlText.trim()));
  const hasSQLTextRef = useRef<boolean>(hasSQLText);

  const syncHasSQLText = useCallback((text: string) => {
    const nonEmpty = text.trim().length > 0;
    if (nonEmpty !== hasSQLTextRef.current) {
      hasSQLTextRef.current = nonEmpty;
      setHasSQLText(nonEmpty);
    }
  }, []);

  const commitDraftToState = useCallback((targetViewId: string, nextSQL: string) => {
    if (targetViewId === PREVIEW_VIEW_ID) {
      setPreviewTarget((prev) => (prev && prev.sql !== nextSQL ? { ...prev, sql: nextSQL } : prev));
      return;
    }
    setSubTabs((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (t.id !== targetViewId) return t;
        if (t.sql === nextSQL) return t;
        changed = true;
        return { ...t, sql: nextSQL };
      });
      return changed ? next : prev;
    });
  }, []);

  const flushPendingSQLDraft = useCallback(() => {
    if (draftSyncTimerRef.current !== null) {
      window.clearTimeout(draftSyncTimerRef.current);
      draftSyncTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    if (!pending) return;
    pendingDraftRef.current = null;
    commitDraftToState(pending.viewId, pending.sql);
  }, [commitDraftToState]);

  const scheduleDraftSync = useCallback(
    (viewId: string, nextSQL: string) => {
      pendingDraftRef.current = { viewId, sql: nextSQL };
      if (draftSyncTimerRef.current !== null) {
        window.clearTimeout(draftSyncTimerRef.current);
      }
      draftSyncTimerRef.current = window.setTimeout(() => {
        draftSyncTimerRef.current = null;
        const pending = pendingDraftRef.current;
        if (!pending) return;
        pendingDraftRef.current = null;
        commitDraftToState(pending.viewId, pending.sql);
      }, 320);
    },
    [commitDraftToState]
  );

  const setSqlText = useCallback(
    (next: string | ((prev: string) => string)) => {
      const targetViewId = liveViewIdRef.current;
      const base = liveSQLRef.current;
      const val = typeof next === 'function' ? next(base) : next;
      if (draftSyncTimerRef.current !== null) {
        window.clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
      pendingDraftRef.current = null;
      liveSQLRef.current = val;
      syncHasSQLText(val);
      commitDraftToState(targetViewId, val);
    },
    [commitDraftToState, syncHasSQLText]
  );

  // Save query modal
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveTitleInput, setSaveTitleInput] = useState('');
  const [savingQuery, setSavingQuery] = useState(false);

  // Editor selection & execution states
  const [hasSelection, setHasSelection] = useState(false);
  const [maxRows, setMaxRows] = useState<number>(() => readSavedMaxRows(settings.sqlDefaultLimit));
  const [editorHeight, setEditorHeight] = useState<number>(readSavedEditorHeight);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [resizingEditor, setResizingEditor] = useState(false);
  const [resultTab, setResultTab] = useState<'data' | 'schema'>('data');
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [resultCollapsed, setResultCollapsed] = useState(false);
  const [running, setRunning] = useState(false);
  const [showRunningSpinner, setShowRunningSpinner] = useState(false);
  const runningSpinnerTimerRef = useRef<number | null>(null);
  const [selectedCell, setSelectedCell] = useState<{
    rowIdx: number;
    col: string;
    value: string;
  } | null>(null);
  const [selectedRows, setSelectedRows] = useState<number[]>([]);
  const [rowAnchorDisplayIdx, setRowAnchorDisplayIdx] = useState<number | null>(null);
  const [resultCtxMenu, setResultCtxMenu] = useState<{
    x: number;
    y: number;
    rowIdx: number;
    col?: string;
    value?: string;
    submenuSide: 'right' | 'left';
  } | null>(null);
  const [resultSubmenuOpen, setResultSubmenuOpen] = useState(false);
  const resultCtxRef = useRef<HTMLDivElement | null>(null);
  const resultGridRef = useRef<HTMLDivElement | null>(null);
  const lastSelectTargetRef = useRef<'cell' | 'row'>('cell');
  const lastShortcutCopyAtRef = useRef(0);

  // Bottom cell inspector inline expand state (non-blocking)
  const [cellInspectorExpanded, setCellInspectorExpanded] = useState(false);
  const [cellViewMode, setCellViewMode] = useState<'pretty' | 'raw'>('pretty');

  // Result table filter & sort
  const [resultFilter, setResultFilter] = useState('');
  const [resultSort, setResultSort] = useState<{
    col: string;
    dir: 'asc' | 'desc';
  } | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const resultTableRef = useRef<HTMLDivElement | null>(null);
  const resultHeaderRef = useRef<HTMLDivElement | null>(null);
  const [resultHeaderHeight, setResultHeaderHeight] = useState(44);
  const resultHeaderHeightRef = useRef(44);
  resultHeaderHeightRef.current = resultHeaderHeight;
  const [resultRowWindow, setResultRowWindow] = useState<{ start: number; end: number }>({
    start: 0,
    end: 50,
  });
  const resultRowWindowRef = useRef(resultRowWindow);
  resultRowWindowRef.current = resultRowWindow;
  const resizingColJustEndedAtRef = useRef(0);
  const [countingTotalTabId, setCountingTotalTabId] = useState<string | null>(null);
  const [dbPickerOpen, setDbPickerOpen] = useState(false);
  const [dbPickerFilter, setDbPickerFilter] = useState('');
  const dbPickerRef = useRef<HTMLDivElement | null>(null);

  // SQL execution history drawer
  const [historyList, setHistoryList] = useState<SQLHistoryEntry[]>(() =>
    loadSavedHistory(connection.id)
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const workspaceHydratedRef = useRef(false);
  const userEditedTabsBeforeHydrateRef = useRef(false);
  const userPickedDBBeforeHydrateRef = useRef(false);
  const workspacePromiseRef = useRef<Promise<import('@/types').SQLWorkspaceState | null> | null>(null);

  // Guard confirm state
  const [pendingGuard, setPendingGuard] = useState<{
    decision: GuardDecision;
    sql: string;
    tabId: string;
    stmtStartLine?: number;
  } | null>(null);

  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const rightPaneRef = useRef<HTMLDivElement | null>(null);
  const modelUriRef = useRef<string>('');
  const gutterDecorationsRef = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null);
  const statementRangesRef = useRef<SQLStatementRange[]>([]);
  const stmtExecStatusRef = useRef<{
    tabId: string;
    startLine: number;
    status: 'running' | 'success' | 'error';
  } | null>(null);
  const tableSchemaCacheRef = useRef<Map<string, SQLTableSchema>>(new Map());
  const [hoverCard, setHoverCard] = useState<SQLHoverCardTarget | null>(null);
  const [pinnedPeeks, setPinnedPeeks] = useState<PinnedTablePeek[]>([]);
  const nextPeekZIndexRef = useRef(85);
  const hoverDwellTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const hoverInsideCardRef = useRef(false);
  const hoverSearchFocusedRef = useRef(false);
  const activeHoverTokenRef = useRef<string>('');
  const hoverReqSeqRef = useRef(0);
  const editorPath = useMemo(
    () => `inmemory://devdock/sql/${connection.id}/${Math.random().toString(36).slice(2, 8)}.sql`,
    [connection.id]
  );
  const activeDBRef = useRef<string>(activeDB);
  activeDBRef.current = activeDB;
  const schemaReqSeqRef = useRef(0);
  const inflightTableColsRef = useRef<Map<string, Promise<SQLColumnInfo[]>>>(new Map());
  const crossDbColsCacheRef = useRef<Map<string, SQLColumnInfo[]>>(new Map());
  const crossDbTablesCacheRef = useRef<Map<string, SQLTableInfo[]>>(new Map());
  const inflightDbTablesRef = useRef<Map<string, Promise<SQLTableInfo[]>>>(new Map());

  // Dismiss context menus & export dropdown on outside click / Escape
  useEffect(() => {
    if (!tableCtxMenu && !subTabCtxMenu && !resultCtxMenu && !exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (tableCtxRef.current && tableCtxRef.current.contains(e.target as Node)) return;
      if (subTabCtxRef.current && subTabCtxRef.current.contains(e.target as Node)) return;
      if (resultCtxRef.current && resultCtxRef.current.contains(e.target as Node)) return;
      if (exportMenuRef.current && exportMenuRef.current.contains(e.target as Node)) return;
      setTableCtxMenu(null);
      setSubTabCtxMenu(null);
      setResultCtxMenu(null);
      setResultSubmenuOpen(false);
      setExportMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTableCtxMenu(null);
        setSubTabCtxMenu(null);
        setResultCtxMenu(null);
        setResultSubmenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    const closeAll = () => {
      setTableCtxMenu(null);
      setSubTabCtxMenu(null);
      setResultCtxMenu(null);
      setResultSubmenuOpen(false);
      setExportMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', closeAll);
    window.addEventListener('blur', closeAll);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', closeAll);
      window.removeEventListener('blur', closeAll);
    };
  }, [tableCtxMenu, subTabCtxMenu, resultCtxMenu, exportMenuOpen]);

  // Smooth elapsed timer during backend streaming full CSV export
  useEffect(() => {
    if (!exportingFull) return;
    const timer = window.setInterval(() => {
      setFullExportProgress((prev) => {
        if (!prev || prev.status !== 'active') return prev;
        const elapsedMs = Math.max(prev.elapsedMs, Date.now() - prev.startedAt);
        return { ...prev, elapsedMs };
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [exportingFull]);

  // Abort any in-flight full export and clear timers when switching/unmounting workspace
  useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
      if (exportDoneTimerRef.current !== null) {
        window.clearTimeout(exportDoneTimerRef.current);
        exportDoneTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setSelectedRows([]);
    setRowAnchorDisplayIdx(null);
    setSelectedCell(null);
    setResultCtxMenu(null);
    setResultSubmenuOpen(false);
  }, [activeViewId]);

  const activeTableTarget = useMemo(() => {
    if (!isTableMode) return null;
    const executedTarget = extractSingleTableTargetFromSQL(currentExec?.executedSQL);
    if (executedTarget) return executedTarget;
    if (previewTarget?.tableName) {
      return { table: previewTarget.tableName };
    }
    return null;
  }, [isTableMode, currentExec?.executedSQL, previewTarget?.tableName]);

  const activeTableName = activeTableTarget?.table || '';
  const activeTableDB = activeTableTarget?.db || activeDB;

  const ensureActiveTableSchema = useCallback(
    async (targetTable?: string, targetDB?: string, force = false) => {
      const tbl = targetTable || activeTableName;
      const db = targetDB || activeTableDB;
      if (!tbl || !db) return;
      if (!force && tableSchema && tableSchema.table === tbl) return;
      setLoadingSchema(true);
      try {
        const schema = await api.sqlSchema(connection.id, db, tbl);
        setTableSchema(schema);
        if (db === activeDB) {
          setColumnsByTable((prev) => ({ ...prev, [tbl]: schema.columns }));
        }
      } catch (e) {
        pushToast({ kind: 'error', title: '获取表结构失败', detail: (e as Error).message });
      } finally {
        setLoadingSchema(false);
      }
    },
    [activeTableName, activeTableDB, tableSchema, connection.id, activeDB, pushToast]
  );

  useEffect(() => {
    setSelectedTable(activeTableName);
    if (!activeTableName) {
      setTableSchema(null);
      if (resultTab === 'schema') {
        setResultTab('data');
      }
      return;
    }
    if (tableSchema && tableSchema.table !== activeTableName) {
      setTableSchema(null);
      if (resultTab === 'schema') {
        void ensureActiveTableSchema(activeTableName, activeTableDB);
      }
    }
  }, [activeTableName, activeTableDB, tableSchema, resultTab, ensureActiveTableSchema]);

  // Collapse inline cell inspector on Escape or when selection clears
  useEffect(() => {
    if (!selectedCell && cellInspectorExpanded) {
      setCellInspectorExpanded(false);
    }
  }, [selectedCell, cellInspectorExpanded]);

  useEffect(() => {
    if (!cellInspectorExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCellInspectorExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cellInspectorExpanded]);

  const getCachedTableColumns = useCallback(
    (tableName: string, dbName?: string): SQLColumnInfo[] | undefined => {
      const db = dbName || activeDBRef.current;
      if (!db || !tableName) return undefined;
      return crossDbColsCacheRef.current.get(`${db}::${tableName}`);
    },
    []
  );

  const fetchDatabaseTables = useCallback(
    async (dbName: string): Promise<SQLTableInfo[]> => {
      const db = dbName.trim();
      if (!db) return [];
      const cached = crossDbTablesCacheRef.current.get(db);
      if (cached) return cached;
      const existing = inflightDbTablesRef.current.get(db);
      if (existing) return existing;

      const req = api
        .sqlTables(connection.id, db)
        .then((res) => {
          const list = res.tables || [];
          crossDbTablesCacheRef.current.set(db, list);
          return list;
        })
        .catch(() => [] as SQLTableInfo[])
        .finally(() => {
          inflightDbTablesRef.current.delete(db);
        });

      inflightDbTablesRef.current.set(db, req);
      return req;
    },
    [connection.id]
  );

  const fetchTableColumns = useCallback(
    async (tableName: string, dbName?: string): Promise<SQLColumnInfo[]> => {
      const db = dbName || activeDBRef.current;
      if (!db || !tableName) return [];
      const cacheKey = `${db}::${tableName}`;
      const cached = crossDbColsCacheRef.current.get(cacheKey);
      if (cached && cached.length > 0) return cached;

      const existing = inflightTableColsRef.current.get(cacheKey);
      if (existing) return existing;

      const req = api
        .sqlSchema(connection.id, db, tableName)
        .then((schema) => {
          const cols = schema.columns || [];
          crossDbColsCacheRef.current.set(cacheKey, cols);
          if (activeDBRef.current === db) {
            setColumnsByTable((prev) =>
              prev[tableName]?.length ? prev : { ...prev, [tableName]: cols }
            );
          } else {
            setCrossDbColsRev((v) => v + 1);
          }
          return cols;
        })
        .catch(() => [] as SQLColumnInfo[])
        .finally(() => {
          inflightTableColsRef.current.delete(cacheKey);
        });

      inflightTableColsRef.current.set(cacheKey, req);
      return req;
    },
    [connection.id]
  );

  const latestSchemaRef = useRef({
    activeDB,
    databases,
    tables,
    columnsByTable,
    fetchTableColumns,
    fetchDatabaseTables,
    getCachedTableColumns,
  });
  latestSchemaRef.current = {
    activeDB,
    databases,
    tables,
    columnsByTable,
    fetchTableColumns,
    fetchDatabaseTables,
    getCachedTableColumns,
  };

  const loadSavedQueries = useCallback(async () => {
    try {
      const list = await api.listQueries(connection.id);
      setSavedQueries(list);
    } catch {
      // non-fatal
    }
  }, [connection.id]);

  const loadDBSchema = useCallback(
    async (db: string) => {
      const reqSeq = ++schemaReqSeqRef.current;
      inflightTableColsRef.current.clear();
      if (!db) {
        setTables([]);
        setRoutines([]);
        setColumnsByTable({});
        return;
      }

      const [tblRes, rtnRes] = await Promise.all([
        api.sqlTables(connection.id, db),
        api.sqlRoutines(connection.id, db).catch(() => ({ routines: [] as SQLRoutineInfo[] })),
      ]);
      if (schemaReqSeqRef.current !== reqSeq) return;
      crossDbTablesCacheRef.current.set(db, tblRes.tables);
      setTables(tblRes.tables);
      setRoutines(rtnRes.routines || []);
      setColumnsByTable({});

      api
        .sqlColumns(connection.id, db)
        .then((colRes) => {
          if (schemaReqSeqRef.current !== reqSeq) return;
          const colsMap = colRes.columns || {};
          for (const [tblName, cols] of Object.entries(colsMap)) {
            crossDbColsCacheRef.current.set(`${db}::${tblName}`, cols);
          }
          setColumnsByTable((prev) => ({ ...prev, ...colsMap }));
        })
        .catch(() => {});
    },
    [connection.id]
  );

  // Hydrate durable SQL workspace state (history, query sub-tabs, active DB) from local SQLite
  useEffect(() => {
    let cancelled = false;
    workspaceHydratedRef.current = false;
    userEditedTabsBeforeHydrateRef.current = false;
    userPickedDBBeforeHydrateRef.current = false;

    const connId = connection.id;
    const req = api.sqlGetWorkspace(connId).catch(() => null);
    workspacePromiseRef.current = req;

    req.then((ws) => {
      if (cancelled) return;
      workspaceHydratedRef.current = true;
      if (!ws) return;

      const localHist = loadSavedHistory(connId);
      const localTabsState = loadInitialSubTabs(connId);
      const localActiveDB = readSavedActiveDB(connId, '');

      if (!ws.exists) {
        // First time on this DB (e.g. Windows / browser): seed SQLite from current localStorage
        const hasAnyLocal =
          localHist.length > 0 ||
          localTabsState.tabs.some((t) => t.sql.trim() !== '') ||
          localTabsState.tabs.length > 1 ||
          Boolean(localActiveDB);
        if (hasAnyLocal) {
          void api
            .sqlSaveWorkspace(connId, {
              active_db: localActiveDB || activeDBRef.current || '',
              active_tab_id: localTabsState.activeId,
              sub_tabs: localTabsState.tabs,
              history: localHist,
            })
            .catch(() => {});
        }
        return;
      }

      // 1. Merge backend history with any local-only history items so zero records are lost
      const backendHist = Array.isArray(ws.history) ? ws.history : [];
      const { merged, extraFromSecondary } = mergeClientSQLHistory(backendHist, localHist);
      setHistoryList((cur) => {
        const { merged: finalMerged } = mergeClientSQLHistory(merged, cur);
        try {
          localStorage.setItem(historyStorageKey(connId), JSON.stringify(finalMerged));
        } catch {
          // ignore
        }
        return finalMerged;
      });
      if (extraFromSecondary.length > 0) {
        void api
          .sqlSaveWorkspace(connId, { merge_history: extraFromSecondary })
          .catch(() => {});
      }

      // 2. Hydrate query sub-tabs from SQLite unless the user already typed before hydration completed
      const backendTabs = (ws.sub_tabs || []).filter((t) => t.kind === 'query');
      if (backendTabs.length > 0 && !userEditedTabsBeforeHydrateRef.current) {
        const nextActiveId =
          ws.active_tab_id && backendTabs.some((t) => t.id === ws.active_tab_id)
            ? ws.active_tab_id
            : backendTabs[0].id;
        setSubTabs(backendTabs);
        setActiveSubTabId(nextActiveId);
        try {
          localStorage.setItem(
            subTabsStorageKey(connId),
            JSON.stringify({ tabs: backendTabs, activeId: nextActiveId })
          );
        } catch {
          // ignore
        }
        const activeTabObj = backendTabs.find((t) => t.id === nextActiveId) || backendTabs[0];
        if (activeTabObj && liveViewIdRef.current !== PREVIEW_VIEW_ID) {
          const nextSQL = activeTabObj.sql || '';
          liveSQLRef.current = nextSQL;
          syncHasSQLText(nextSQL);
          const ed = editorRef.current;
          const model = ed?.getModel();
          if (ed && model && model.getValue() !== nextSQL) {
            suppressEditorChangeRef.current = true;
            try {
              model.setValue(nextSQL);
            } finally {
              suppressEditorChangeRef.current = false;
            }
          }
        }
      }

      // 3. Hydrate active DB from SQLite if user has not manually picked one
      if (ws.active_db && !userPickedDBBeforeHydrateRef.current) {
        activeDBRef.current = ws.active_db;
        setActiveDB(ws.active_db);
        try {
          localStorage.setItem(activeDBStorageKey(connId), ws.active_db);
        } catch {
          // ignore
        }
      }
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id]);

  const loadMetadata = useCallback(async () => {
    setLoadingMeta(true);
    crossDbTablesCacheRef.current.clear();
    crossDbColsCacheRef.current.clear();
    inflightDbTablesRef.current.clear();
    tableSchemaCacheRef.current.clear();
    try {
      const [dbRes, , wsState] = await Promise.all([
        api.sqlDatabases(connection.id),
        loadSavedQueries(),
        workspacePromiseRef.current ?? Promise.resolve(null),
      ]);
      setDatabases(dbRes.databases);
      const current = (wsState?.exists && wsState.active_db) || activeDBRef.current;
      const hideSys = useWorkspaceStore.getState().settings.sqlHideSystemDatabases;
      const keepCurrent =
        Boolean(current && dbRes.databases.includes(current)) &&
        (!hideSys || !isSystemDatabase(current) || connection.config.database === current);
      const preferred =
        (keepCurrent && current) ||
        (connection.config.database &&
          dbRes.databases.includes(connection.config.database) &&
          connection.config.database) ||
        dbRes.databases.find((d) => !isSystemDatabase(d)) ||
        dbRes.databases[0] ||
        '';
      setActiveDB(preferred);
      await loadDBSchema(preferred);
    } catch (e) {
      setSubTabExecMap((prev) => ({
        ...prev,
        [activeViewId]: {
          result: prev[activeViewId]?.result ?? null,
          error: (e as Error).message,
          lastLimit: maxRows,
        },
      }));
    } finally {
      setLoadingMeta(false);
    }
  }, [connection.id, connection.config.database, loadDBSchema, loadSavedQueries, activeViewId, maxRows]);

  useEffect(() => {
    loadMetadata();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id]);

  // Auto-switch off a system DB when the user turns on "hide system databases"
  useEffect(() => {
    if (
      settings.sqlHideSystemDatabases &&
      activeDB &&
      isSystemDatabase(activeDB) &&
      connection.config.database !== activeDB
    ) {
      const firstBiz = databases.find((d) => !isSystemDatabase(d));
      if (firstBiz) {
        setActiveDB(firstBiz);
        setSelectedTable('');
        setTableSchema(null);
        void loadDBSchema(firstBiz);
      }
    }
  }, [
    settings.sqlHideSystemDatabases,
    databases,
    activeDB,
    connection.config.database,
    loadDBSchema,
  ]);

  const subTabsPersistTimerRef = useRef<number | null>(null);
  const subTabsPersistStateRef = useRef<{ connId: string; tabs: SQLSubTab[]; activeId: string }>({
    connId: connection.id,
    tabs: subTabs,
    activeId: activeSubTab?.id || '',
  });
  subTabsPersistStateRef.current = {
    connId: connection.id,
    tabs: subTabs,
    activeId: activeSubTab?.id || '',
  };

  const flushSubTabsToStorage = useCallback((keepalive = false) => {
    if (subTabsPersistTimerRef.current !== null) {
      window.clearTimeout(subTabsPersistTimerRef.current);
      subTabsPersistTimerRef.current = null;
    }
    const { connId, tabs, activeId } = subTabsPersistStateRef.current;
    const pending = pendingDraftRef.current;
    const mergedTabs =
      pending && pending.viewId !== PREVIEW_VIEW_ID
        ? tabs.map((t) => (t.id === pending.viewId ? { ...t, sql: pending.sql } : t))
        : tabs;
    try {
      localStorage.setItem(
        subTabsStorageKey(connId),
        JSON.stringify({ tabs: mergedTabs, activeId })
      );
    } catch {
      // ignore
    }
    if (workspaceHydratedRef.current) {
      void api
        .sqlSaveWorkspace(
          connId,
          { sub_tabs: mergedTabs, active_tab_id: activeId },
          keepalive
        )
        .catch(() => {});
    }
  }, []);

  // Persist sub-tabs & active sub-tab per connection (debounced to avoid main-thread jank on typing)
  useEffect(() => {
    if (!workspaceHydratedRef.current) return;
    if (subTabsPersistTimerRef.current !== null) {
      window.clearTimeout(subTabsPersistTimerRef.current);
    }
    const connId = connection.id;
    const tabsSnapshot = subTabs;
    const activeIdSnapshot = activeSubTab?.id || '';
    subTabsPersistTimerRef.current = window.setTimeout(() => {
      subTabsPersistTimerRef.current = null;
      try {
        localStorage.setItem(
          subTabsStorageKey(connId),
          JSON.stringify({ tabs: tabsSnapshot, activeId: activeIdSnapshot })
        );
      } catch {
        // ignore
      }
      void api
        .sqlSaveWorkspace(connId, {
          sub_tabs: tabsSnapshot,
          active_tab_id: activeIdSnapshot,
        })
        .catch(() => {});
    }, 450);
    return () => {
      if (subTabsPersistTimerRef.current !== null) {
        window.clearTimeout(subTabsPersistTimerRef.current);
        subTabsPersistTimerRef.current = null;
      }
    };
  }, [connection.id, subTabs, activeSubTab?.id]);

  useEffect(() => {
    const onBeforeUnload = () => {
      flushSubTabsToStorage(true);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      flushSubTabsToStorage(true);
    };
  }, [flushSubTabsToStorage]);

  useEffect(() => {
    if (!activeDB) return;
    try {
      localStorage.setItem(activeDBStorageKey(connection.id), activeDB);
    } catch {
      // ignore
    }
    if (workspaceHydratedRef.current) {
      void api.sqlSaveWorkspace(connection.id, { active_db: activeDB }).catch(() => {});
    }
  }, [connection.id, activeDB]);

  // Reset result filter/sort & selected cell when switching views/sub-tabs
  useEffect(() => {
    setSelectedCell(null);
    setResultFilter('');
    setResultSort(null);
    setHasSelection(false);
  }, [activeViewId]);

  // Keep Monaco autocomplete provider synchronized with latest DB / table / column metadata
  useEffect(() => {
    if (!modelUriRef.current) return;
    setSQLCompletionSchema(modelUriRef.current, {
      activeDB,
      databases,
      tables,
      columnsByTable,
      fetchTableColumns,
      fetchDatabaseTables,
      getCachedTableColumns,
    });
  }, [activeDB, databases, tables, columnsByTable, fetchTableColumns, fetchDatabaseTables, getCachedTableColumns]);

  useEffect(() => {
    return () => {
      if (modelUriRef.current) {
        clearSQLCompletionSchema(modelUriRef.current);
      }
    };
  }, []);

  const sortedDatabases = useMemo(() => {
    const biz = databases.filter((d) => !isSystemDatabase(d));
    const sys = databases.filter((d) => isSystemDatabase(d));
    if (settings.sqlHideSystemDatabases) {
      if (biz.length > 0) {
        if (activeDB && isSystemDatabase(activeDB) && connection.config.database === activeDB) {
          return [...biz, activeDB];
        }
        return biz;
      }
      return sys;
    }
    return [...biz, ...sys];
  }, [databases, settings.sqlHideSystemDatabases, activeDB, connection.config.database]);

  // Split & filter objects for the Navicat-style tree
  const normalizedFilter = treeFilter.trim().toLowerCase();
  const totalBaseTableCount = useMemo(
    () => tables.filter((t) => t.type !== 'VIEW').length,
    [tables]
  );
  const tableItems = useMemo(() => {
    const filtered = tables.filter((t) => {
      if (t.type === 'VIEW') return false;
      if (treeNonEmptyOnly && !(typeof t.rows === 'number' && t.rows > 0)) return false;
      if (!normalizedFilter) return true;
      return (
        t.name.toLowerCase().includes(normalizedFilter) ||
        Boolean(t.comment && t.comment.toLowerCase().includes(normalizedFilter))
      );
    });
    if (!treeSortByRows) return filtered;
    return [...filtered].sort((a, b) => {
      const diff = (b.rows ?? 0) - (a.rows ?? 0);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });
  }, [tables, normalizedFilter, treeNonEmptyOnly, treeSortByRows]);
  const viewItems = useMemo(
    () =>
      tables.filter(
        (t) =>
          t.type === 'VIEW' &&
          (!normalizedFilter ||
            t.name.toLowerCase().includes(normalizedFilter) ||
            Boolean(t.comment && t.comment.toLowerCase().includes(normalizedFilter)))
      ),
    [tables, normalizedFilter]
  );
  const routineItems = useMemo(
    () =>
      routines.filter(
        (r) => !normalizedFilter || r.name.toLowerCase().includes(normalizedFilter)
      ),
    [routines, normalizedFilter]
  );
  const queryItems = useMemo(
    () =>
      savedQueries.filter(
        (q) => !normalizedFilter || q.title.toLowerCase().includes(normalizedFilter)
      ),
    [savedQueries, normalizedFilter]
  );
  const hasActiveDBMatches =
    tableItems.length > 0 ||
    viewItems.length > 0 ||
    routineItems.length > 0 ||
    queryItems.length > 0;
  const visibleDatabases = useMemo(() => {
    if (!normalizedFilter) return sortedDatabases;
    return sortedDatabases.filter(
      (d) =>
        d.toLowerCase().includes(normalizedFilter) ||
        (d === activeDB && hasActiveDBMatches)
    );
  }, [sortedDatabases, normalizedFilter, activeDB, hasActiveDBMatches]);

  type TreeFlatRow =
    | {
        kind: 'db';
        key: string;
        db: string;
        isActiveDB: boolean;
        isSysDB: boolean;
        isExpanded: boolean;
      }
    | {
        kind: 'section';
        key: string;
        section: 'tables' | 'views' | 'functions' | 'queries';
        label: string;
        count: number;
        expanded: boolean;
        isLastInDb?: boolean;
      }
    | { kind: 'empty'; key: string; text: string; isLastInSection?: boolean; isLastInDb?: boolean }
    | { kind: 'table'; key: string; table: SQLTableInfo; isLastInSection?: boolean; isLastInDb?: boolean }
    | { kind: 'view'; key: string; view: SQLTableInfo; isLastInSection?: boolean; isLastInDb?: boolean }
    | { kind: 'routine'; key: string; routine: SQLRoutineInfo; isLastInSection?: boolean; isLastInDb?: boolean }
    | { kind: 'query'; key: string; query: SavedQuery; isLastInSection?: boolean; isLastInDb?: boolean };

  const treeFlatLayout = useMemo(() => {
    const rows: TreeFlatRow[] = [];
    for (const db of visibleDatabases) {
      const isActiveDB = db === activeDB;
      const isSysDB = isSystemDatabase(db);
      const isExpanded = isActiveDB && expandedSections.db;
      rows.push({
        kind: 'db',
        key: `db:${db}`,
        db,
        isActiveDB,
        isSysDB,
        isExpanded,
      });
      if (!isExpanded) continue;

      const dbStartIdx = rows.length;

      rows.push({
        kind: 'section',
        key: `sec:${db}:tables`,
        section: 'tables',
        label: '表',
        count: tableItems.length,
        expanded: expandedSections.tables,
      });
      if (expandedSections.tables) {
        if (tableItems.length === 0) {
          rows.push({
            kind: 'empty',
            key: `empty:${db}:tables`,
            text: loadingMeta
              ? '加载中...'
              : treeNonEmptyOnly
                ? '暂无非空数据表'
                : '暂无数据表',
            isLastInSection: true,
          });
        } else {
          tableItems.forEach((t, idx) => {
            rows.push({
              kind: 'table',
              key: `tbl:${db}:${t.name}`,
              table: t,
              isLastInSection: idx === tableItems.length - 1,
            });
          });
        }
      }

      rows.push({
        kind: 'section',
        key: `sec:${db}:views`,
        section: 'views',
        label: '视图',
        count: viewItems.length,
        expanded: expandedSections.views,
      });
      if (expandedSections.views) {
        if (viewItems.length === 0) {
          rows.push({
            kind: 'empty',
            key: `empty:${db}:views`,
            text: '暂无视图',
            isLastInSection: true,
          });
        } else {
          viewItems.forEach((v, idx) => {
            rows.push({
              kind: 'view',
              key: `view:${db}:${v.name}`,
              view: v,
              isLastInSection: idx === viewItems.length - 1,
            });
          });
        }
      }

      rows.push({
        kind: 'section',
        key: `sec:${db}:functions`,
        section: 'functions',
        label: '函数',
        count: routineItems.length,
        expanded: expandedSections.functions,
      });
      if (expandedSections.functions) {
        if (routineItems.length === 0) {
          rows.push({
            kind: 'empty',
            key: `empty:${db}:functions`,
            text: '暂无函数或存储过程',
            isLastInSection: true,
          });
        } else {
          routineItems.forEach((r, idx) => {
            rows.push({
              kind: 'routine',
              key: `fn:${db}:${r.type}:${r.name}`,
              routine: r,
              isLastInSection: idx === routineItems.length - 1,
            });
          });
        }
      }

      rows.push({
        kind: 'section',
        key: `sec:${db}:queries`,
        section: 'queries',
        label: '查询',
        count: queryItems.length,
        expanded: expandedSections.queries,
      });
      if (expandedSections.queries) {
        if (queryItems.length === 0) {
          rows.push({
            kind: 'empty',
            key: `empty:${db}:queries`,
            text: '暂无保存的查询',
            isLastInSection: true,
          });
        } else {
          queryItems.forEach((q, idx) => {
            rows.push({
              kind: 'query',
              key: `qry:${db}:${q.id}`,
              query: q,
              isLastInSection: idx === queryItems.length - 1,
            });
          });
        }
      }

      if (rows.length > dbStartIdx) {
        const tail = rows[rows.length - 1];
        if (tail.kind !== 'db') {
          tail.isLastInDb = true;
        }
      }
    }

    const offsets = new Array<number>(rows.length + 1);
    let y = 0;
    for (let i = 0; i < rows.length; i++) {
      offsets[i] = y;
      const r = rows[i];
      if (r.kind === 'db') {
        y += r.isExpanded ? 30 : 28;
      } else {
        y += r.isLastInDb ? 31 : 25;
      }
    }
    offsets[rows.length] = y;
    return { rows, offsets, totalHeight: y };
  }, [
    visibleDatabases,
    activeDB,
    expandedSections,
    tableItems,
    viewItems,
    routineItems,
    queryItems,
    loadingMeta,
    treeNonEmptyOnly,
  ]);

  const findTreeRowAtOffset = useCallback((offsets: number[], y: number): number => {
    const n = offsets.length - 1;
    if (n <= 0) return 0;
    if (y <= 0) return 0;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= y) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return lo;
  }, []);

  const syncTreeWindow = useCallback(
    (scrollTop: number, viewportH: number, force = false) => {
      const { rows, offsets } = treeFlatLayout;
      if (rows.length === 0) {
        setTreeWindow((prev) => (prev.start === 0 && prev.end === 0 ? prev : { start: 0, end: 0 }));
        return;
      }
      const OVERSCAN = 20;
      const MARGIN = 6;
      const visStart = findTreeRowAtOffset(offsets, scrollTop);
      const visEnd = findTreeRowAtOffset(offsets, scrollTop + Math.max(viewportH, 300));
      const nextStart = Math.max(0, visStart - OVERSCAN);
      const nextEnd = Math.min(rows.length, visEnd + 1 + OVERSCAN);

      setTreeWindow((prev) => {
        if (
          !force &&
          prev.end <= rows.length &&
          visStart >= prev.start + MARGIN &&
          visEnd + 1 <= prev.end - MARGIN
        ) {
          return prev;
        }
        if (prev.start === nextStart && prev.end === nextEnd) {
          return prev;
        }
        return { start: nextStart, end: nextEnd };
      });
    },
    [treeFlatLayout, findTreeRowAtOffset]
  );

  useEffect(() => {
    const el = treeScrollRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.clientHeight || 560;
      setTreeViewportHeight(h);
      syncTreeWindow(el.scrollTop, h, true);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncTreeWindow]);

  useEffect(() => {
    const el = treeScrollRef.current;
    syncTreeWindow(el ? el.scrollTop : 0, treeViewportHeight, true);
  }, [treeFlatLayout, treeViewportHeight, syncTreeWindow]);

  useEffect(() => {
    if (treeScrollRef.current) {
      treeScrollRef.current.scrollTop = 0;
    }
  }, [normalizedFilter, connection.id]);

  // Filtered & sorted rows for the result table
  const processedRows = useMemo(() => {
    if (!execResult?.is_query) return [];
    const kw = resultFilter.trim().toLowerCase();
    let list = execResult.rows.map((row, originalIdx) => ({ row, originalIdx }));
    if (kw) {
      list = list.filter(({ row }) =>
        execResult.columns.some((col) => {
          const val = row[col];
          if (val === null || val === undefined) return 'null'.includes(kw);
          return String(val).toLowerCase().includes(kw);
        })
      );
    }
    if (resultSort) {
      const { col, dir } = resultSort;
      const factor = dir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const va = a.row[col];
        const vb = b.row[col];
        const na = va === null || va === undefined;
        const nb = vb === null || vb === undefined;
        if (na && nb) return 0;
        if (na) return 1; // keep NULLs at bottom
        if (nb) return -1;
        const numA = Number(va);
        const numB = Number(vb);
        if (
          va !== '' &&
          vb !== '' &&
          Number.isFinite(numA) &&
          Number.isFinite(numB)
        ) {
          return (numA - numB) * factor;
        }
        return String(va).localeCompare(String(vb), 'zh-CN', { numeric: true }) * factor;
      });
    }
    return list;
  }, [execResult, resultFilter, resultSort]);

  const appendHistory = useCallback(
    (entry: Omit<SQLHistoryEntry, 'id' | 'executedAt'>) => {
      setHistoryList((prev) => {
        const existingMatch = prev.find(
          (x) => x.sql.trim() === entry.sql.trim() && x.database === entry.database
        );
        const item: SQLHistoryEntry = {
          ...entry,
          starred: Boolean(entry.starred || existingMatch?.starred),
          id: `h-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          executedAt: Date.now(),
        };
        const dedup = prev.filter(
          (x) => !(x.sql.trim() === item.sql.trim() && x.database === item.database)
        );
        const next = [item, ...dedup].slice(0, MAX_SQL_HISTORY_ITEMS);
        try {
          localStorage.setItem(historyStorageKey(connection.id), JSON.stringify(next));
        } catch {
          // ignore
        }
        void api.sqlSaveWorkspace(connection.id, { history: next }).catch(() => {});
        return next;
      });
    },
    [connection.id]
  );

  const toggleHistoryStar = useCallback(
    (id: string) => {
      setHistoryList((prev) => {
        const next = prev.map((x) => (x.id === id ? { ...x, starred: !x.starred } : x));
        try {
          localStorage.setItem(historyStorageKey(connection.id), JSON.stringify(next));
        } catch {
          // ignore
        }
        void api.sqlSaveWorkspace(connection.id, { history: next }).catch(() => {});
        return next;
      });
    },
    [connection.id]
  );

  const clearHistory = () => {
    setHistoryList((prev) => {
      const starredOnly = prev.filter((x) => x.starred);
      const next = starredOnly.length > 0 && starredOnly.length < prev.length ? starredOnly : [];
      try {
        if (next.length === 0) {
          localStorage.removeItem(historyStorageKey(connection.id));
        } else {
          localStorage.setItem(historyStorageKey(connection.id), JSON.stringify(next));
        }
      } catch {
        // ignore
      }
      void api.sqlSaveWorkspace(connection.id, { history: next }).catch(() => {});
      return next;
    });
  };

  const handleSelectDB = async (db: string) => {
    userPickedDBBeforeHydrateRef.current = true;
    setActiveDB(db);
    setSelectedTable('');
    setTableSchema(null);
    setExpandedSections((prev) => ({ ...prev, db: true }));
    setLoadingMeta(true);
    try {
      await loadDBSchema(db);
    } catch (e) {
      pushToast({ kind: 'error', title: '加载库对象失败', detail: (e as Error).message });
    } finally {
      setLoadingMeta(false);
    }
  };

  const toggleSection = (key: keyof typeof expandedSections) => {
    setExpandedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Sub-tab operations
  const createNewQuerySubTab = (initialSQL = '', customTitle?: string): string => {
    flushPendingSQLDraft();
    const queryNums = subTabs
      .filter((t) => t.kind === 'query')
      .map((t) => {
        const m = /^查询\s*(\d+)$/.exec(t.title);
        return m ? Number(m[1]) : 0;
      });
    const nextNum = Math.max(0, ...queryNums, subTabs.filter((t) => t.kind === 'query').length) + 1;
    const id = `query-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const newTab: SQLSubTab = {
      id,
      title: customTitle || `查询 ${nextNum}`,
      kind: 'query',
      sql: initialSQL,
    };
    setSubTabs((prev) => [...prev, newTab]);
    setActiveSubTabId(id);
    setActiveViewMode('query');
    setTimeout(() => editorRef.current?.focus(), 20);
    return id;
  };

  const closeSubTab = (id: string) => {
    flushPendingSQLDraft();
    const remaining = subTabs.filter((t) => t.id !== id);
    if (remaining.length === 0) {
      if (!previewTarget) return;
      setSubTabs([]);
      setActiveViewMode('table');
    } else {
      setSubTabs(remaining);
      if (activeSubTab?.id === id) {
        setActiveSubTabId(remaining[remaining.length - 1].id);
      }
    }
    setSubTabExecMap((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  };

  const closeOtherSubTabs = (keepId: string) => {
    flushPendingSQLDraft();
    setSubTabs((prev) => {
      const target = prev.find((t) => t.id === keepId);
      return target ? [target] : prev;
    });
    setActiveSubTabId(keepId);
    setActiveViewMode('query');
  };

  const closeHoverCard = useCallback(() => {
    if (hoverDwellTimerRef.current !== null) {
      window.clearTimeout(hoverDwellTimerRef.current);
      hoverDwellTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
    activeHoverTokenRef.current = '';
    hoverInsideCardRef.current = false;
    hoverSearchFocusedRef.current = false;
    hoverReqSeqRef.current += 1;
    setHoverCard((prev) => (prev === null ? prev : null));
  }, []);

  const scheduleHoverClose = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
    }
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      if (!hoverInsideCardRef.current && !hoverSearchFocusedRef.current) {
        activeHoverTokenRef.current = '';
        setHoverCard(null);
      }
    }, 180);
  }, []);

  const refreshGutterDecorations = useCallback(() => {
    const monaco = monacoRef.current;
    const decorations = gutterDecorationsRef.current;
    if (!monaco || !decorations) return;

    const seenLines = new Set<number>();
    const nextDecs: Monaco.editor.IModelDeltaDecoration[] = [];
    const statusEntry =
      stmtExecStatusRef.current && stmtExecStatusRef.current.tabId === activeViewId
        ? stmtExecStatusRef.current
        : null;

    for (const stmt of statementRangesRef.current) {
      if (seenLines.has(stmt.startLine)) continue;
      seenLines.add(stmt.startLine);
      let cls = 'devdock-sql-run-glyph';
      if (statusEntry && statusEntry.startLine === stmt.startLine) {
        cls += ` devdock-sql-run-glyph--${statusEntry.status}`;
      }
      nextDecs.push({
        range: new monaco.Range(stmt.startLine, 1, stmt.startLine, 1),
        options: {
          glyphMarginClassName: cls,
          glyphMarginHoverMessage: {
            value: `点击运行第 ${stmt.startLine} 行 SQL 语句`,
          },
        },
      });
    }

    decorations.set(nextDecs);
  }, [activeViewId]);

  const syncStatementGutter = useCallback(() => {
    if (gutterSyncTimerRef.current !== null) {
      window.clearTimeout(gutterSyncTimerRef.current);
      gutterSyncTimerRef.current = null;
    }
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) {
      statementRangesRef.current = [];
      return;
    }
    statementRangesRef.current = splitSQLStatementRanges(model.getValue());
    refreshGutterDecorations();
  }, [refreshGutterDecorations]);

  const scheduleSyncStatementGutter = useCallback(() => {
    if (gutterSyncTimerRef.current !== null) {
      window.clearTimeout(gutterSyncTimerRef.current);
    }
    gutterSyncTimerRef.current = window.setTimeout(() => {
      gutterSyncTimerRef.current = null;
      syncStatementGutter();
    }, 140);
  }, [syncStatementGutter]);

  const getLiveSQL = useCallback(() => {
    const model = !editorCollapsed ? editorRef.current?.getModel() : null;
    if (model) return model.getValue();
    return liveSQLRef.current;
  }, [editorCollapsed]);

  const applyExternalSQL = useCallback(
    (nextSQL: string, opts?: { preserveUndo?: boolean }) => {
      if (draftSyncTimerRef.current !== null) {
        window.clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
      pendingDraftRef.current = null;
      const targetViewId = liveViewIdRef.current;
      liveSQLRef.current = nextSQL;
      syncHasSQLText(nextSQL);
      commitDraftToState(targetViewId, nextSQL);

      const ed = editorRef.current;
      const model = ed?.getModel();
      if (ed && model && model.getValue() !== nextSQL) {
        suppressEditorChangeRef.current = true;
        try {
          if (opts?.preserveUndo) {
            ed.pushUndoStop();
            ed.executeEdits('devdock-external', [
              { range: model.getFullModelRange(), text: nextSQL },
            ]);
            ed.pushUndoStop();
          } else {
            model.setValue(nextSQL);
          }
        } finally {
          suppressEditorChangeRef.current = false;
        }
      }
      syncStatementGutter();
    },
    [commitDraftToState, syncHasSQLText, syncStatementGutter]
  );

  // Sync Monaco model only when switching tabs / leaving collapsed table view (never on every keystroke)
  useEffect(() => {
    closeHoverCard();
    if (liveViewIdRef.current !== activeViewId) {
      flushPendingSQLDraft();
      liveViewIdRef.current = activeViewId;
    }
    liveSQLRef.current = sqlText;
    syncHasSQLText(sqlText);
    if (editorCollapsed) {
      return;
    }
    const ed = editorRef.current;
    const model = ed?.getModel();
    if (ed && model && model.getValue() !== sqlText) {
      suppressEditorChangeRef.current = true;
      try {
        model.setValue(sqlText);
      } finally {
        suppressEditorChangeRef.current = false;
      }
    }
    const raf = window.requestAnimationFrame(() => {
      syncStatementGutter();
    });
    return () => window.cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewId, editorCollapsed, syncStatementGutter, closeHoverCard, flushPendingSQLDraft, syncHasSQLText]);

  useEffect(() => {
    setPinnedPeeks([]);
  }, [connection.id]);

  useEffect(() => {
    return () => {
      if (draftSyncTimerRef.current !== null) window.clearTimeout(draftSyncTimerRef.current);
      if (gutterSyncTimerRef.current !== null) window.clearTimeout(gutterSyncTimerRef.current);
      if (hoverDwellTimerRef.current !== null) window.clearTimeout(hoverDwellTimerRef.current);
      if (hoverCloseTimerRef.current !== null) window.clearTimeout(hoverCloseTimerRef.current);
      if (runningSpinnerTimerRef.current !== null) window.clearTimeout(runningSpinnerTimerRef.current);
    };
  }, []);

  const handlePinPeek = useCallback(
    (data: SQLTablePreviewData, anchorRect: { left: number; top: number; bottom: number }) => {
      const id = `${data.database}::${data.tableName}`;
      const zIndex = ++nextPeekZIndexRef.current;
      setPinnedPeeks((prev) => {
        const existing = prev.find((p) => p.id === id);
        if (existing) {
          return prev.map((p) => (p.id === id ? { ...p, ...data, zIndex } : p));
        }
        const offset = (prev.length % 5) * 24;
        const x = Math.max(
          12,
          Math.min(anchorRect.left + offset, window.innerWidth - 580)
        );
        const y = Math.max(
          48,
          Math.min(anchorRect.bottom + 8 + offset, window.innerHeight - 400)
        );
        return [...prev, { ...data, id, x, y, zIndex }];
      });
      closeHoverCard();
    },
    [closeHoverCard]
  );

  const focusPinnedPeek = useCallback((id: string) => {
    const zIndex = ++nextPeekZIndexRef.current;
    setPinnedPeeks((prev) => prev.map((p) => (p.id === id ? { ...p, zIndex } : p)));
  }, []);

  const movePinnedPeek = useCallback((id: string, x: number, y: number) => {
    setPinnedPeeks((prev) => prev.map((p) => (p.id === id ? { ...p, x, y } : p)));
  }, []);

  const closePinnedPeek = useCallback((id: string) => {
    setPinnedPeeks((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const runSQL = useCallback(
    async (sqlToRun: string, confirmed = false, targetTabId?: string, stmtStartLine?: number) => {
      const trimmed = sqlToRun.trim();
      if (!trimmed) return;
      const tabId = targetTabId || activeViewId;
      setRunning(true);
      if (runningSpinnerTimerRef.current !== null) {
        window.clearTimeout(runningSpinnerTimerRef.current);
      }
      // Delay visual busy states (spinner / dim / gutter pulse) by 150ms so fast
      // queries complete without toolbar layout jumps or flicker.
      runningSpinnerTimerRef.current = window.setTimeout(() => {
        runningSpinnerTimerRef.current = null;
        setShowRunningSpinner(true);
        if (stmtStartLine !== undefined) {
          stmtExecStatusRef.current = { tabId, startLine: stmtStartLine, status: 'running' };
          refreshGutterDecorations();
        }
      }, 150);
      setSubTabExecMap((prev) => ({
        ...prev,
        [tabId]: {
          result: prev[tabId]?.result ?? null,
          error: '',
          lastLimit: maxRows,
        },
      }));
      try {
        const res = await api.sqlExecute(connection.id, {
          database: activeDB,
          sql: trimmed,
          confirmed,
          limit: maxRows,
        });
        if (runningSpinnerTimerRef.current !== null) {
          window.clearTimeout(runningSpinnerTimerRef.current);
          runningSpinnerTimerRef.current = null;
        }
        if (stmtStartLine !== undefined) {
          stmtExecStatusRef.current = { tabId, startLine: stmtStartLine, status: 'success' };
          refreshGutterDecorations();
        }
        setSubTabExecMap((prev) => ({
          ...prev,
          [tabId]: {
            result: res,
            error: '',
            lastLimit: maxRows,
            executedSQL: trimmed,
            executedDB: activeDB,
            totalRows: null,
          },
        }));
        setResultTab('data');
        setResultCollapsed(false);
        setSelectedCell(null);
        setSelectedRows([]);
        setRowAnchorDisplayIdx(null);
        setResultCtxMenu(null);
        setResultFilter('');
        setResultSort(null);
        setPendingGuard(null);
        if (res.is_query) {
          const dbMap = new Map(databases.map((d) => [d.toLowerCase(), d]));
          const tblMap = new Map(tables.map((t) => [t.name.toLowerCase(), t.name]));
          const parsedRefs = parseTableReferences(trimmed, tblMap, dbMap);
          const targets = [...parsedRefs.referencedRefs];
          if (targets.length === 0 && isTableMode && previewTarget?.tableName) {
            targets.push({ table: previewTarget.tableName });
          }
          for (const ref of targets) {
            const targetDb = ref.db || activeDB;
            const cached = getCachedTableColumns(ref.table, targetDb);
            if (!cached || cached.length === 0) {
              fetchTableColumns(ref.table, targetDb).catch(() => {});
            }
          }
        }
        appendHistory({
          sql: trimmed,
          database: activeDB,
          durationMs: res.duration_ms,
          rowCount: res.is_query ? res.rows.length : undefined,
          affectedRows: !res.is_query ? res.affected_rows : undefined,
          isQuery: res.is_query,
          ok: true,
        });
        if (!res.is_query) {
          const stmtPrefix =
            res.statement_count && res.statement_count > 1
              ? `共执行 ${res.statement_count} 条语句，`
              : '';
          pushToast({
            kind: 'success',
            title: `执行成功（${stmtPrefix}影响 ${res.affected_rows} 行，耗时 ${res.duration_ms}ms）`,
          });
          loadDBSchema(activeDB).catch(() => {});
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.guard) {
          if (stmtStartLine !== undefined) {
            stmtExecStatusRef.current = null;
            refreshGutterDecorations();
          }
          setPendingGuard({ decision: err.guard, sql: trimmed, tabId, stmtStartLine });
        } else if (err instanceof ApiError && err.status === 403 && err.guard) {
          if (stmtStartLine !== undefined) {
            stmtExecStatusRef.current = { tabId, startLine: stmtStartLine, status: 'error' };
            refreshGutterDecorations();
          }
          setSubTabExecMap((prev) => ({
            ...prev,
            [tabId]: {
              result: prev[tabId]?.result ?? null,
              error: err.message,
              lastLimit: maxRows,
            },
          }));
          appendHistory({
            sql: trimmed,
            database: activeDB,
            durationMs: 0,
            isQuery: false,
            ok: false,
            error: err.message,
          });
          setResultCollapsed(false);
          pushToast({ kind: 'warning', title: '只读护栏已拦截', detail: err.message });
        } else {
          if (stmtStartLine !== undefined) {
            stmtExecStatusRef.current = { tabId, startLine: stmtStartLine, status: 'error' };
            refreshGutterDecorations();
          }
          const msg = (err as Error).message;
          setResultCollapsed(false);
          setSubTabExecMap((prev) => ({
            ...prev,
            [tabId]: {
              result: prev[tabId]?.result ?? null,
              error: msg,
              lastLimit: maxRows,
            },
          }));
          appendHistory({
            sql: trimmed,
            database: activeDB,
            durationMs: 0,
            isQuery: false,
            ok: false,
            error: msg,
          });
        }
      } finally {
        if (runningSpinnerTimerRef.current !== null) {
          window.clearTimeout(runningSpinnerTimerRef.current);
          runningSpinnerTimerRef.current = null;
        }
        setShowRunningSpinner(false);
        setRunning(false);
      }
    },
    [connection.id, activeDB, maxRows, activeViewId, isTableMode, previewTarget?.tableName, databases, tables, fetchTableColumns, getCachedTableColumns, loadDBSchema, pushToast, appendHistory, refreshGutterDecorations]
  );

  // Clicking a table switches to pure Table View mode (never creates a "预览:" tab or overwrites query drafts)
  const handleTableClick = async (
    tableName: string,
    viewSchema = false,
    openInNewQueryTab = false
  ) => {
    setSelectedTable(tableName);
    const q = `SELECT * FROM \`${tableName}\` LIMIT 100;`;

    if (openInNewQueryTab) {
      const targetId = createNewQuerySubTab(q, `查询 ${tableName}`);
      runSQL(q, false, targetId);
      api
        .sqlSchema(connection.id, activeDB, tableName)
        .then((schema) => {
          setTableSchema(schema);
          setColumnsByTable((prev) => ({ ...prev, [tableName]: schema.columns }));
        })
        .catch(() => {});
      return;
    }

    if (previewTarget?.tableName !== tableName) {
      setSubTabExecMap((prev) => {
        const copy = { ...prev };
        delete copy[PREVIEW_VIEW_ID];
        return copy;
      });
    }
    flushPendingSQLDraft();
    setPreviewTarget({
      tableName,
      sql: previewTarget?.tableName === tableName ? previewTarget.sql : q,
    });
    setActiveViewMode('table');

    if (viewSchema) {
      setResultTab('schema');
      setResultCollapsed(false);
      setLoadingSchema(true);
      try {
        const schema = await api.sqlSchema(connection.id, activeDB, tableName);
        setTableSchema(schema);
        setColumnsByTable((prev) => ({ ...prev, [tableName]: schema.columns }));
      } catch (e) {
        pushToast({ kind: 'error', title: '获取表结构失败', detail: (e as Error).message });
      } finally {
        setLoadingSchema(false);
      }
      return;
    }

    runSQL(q, false, PREVIEW_VIEW_ID);
    api
      .sqlSchema(connection.id, activeDB, tableName)
      .then((schema) => {
        setTableSchema(schema);
        setColumnsByTable((prev) => ({ ...prev, [tableName]: schema.columns }));
      })
      .catch(() => {});
  };

  const handleGenerateTableSQL = async (tableName: string, mode: 'select' | 'insert') => {
    let cols = columnsByTable[tableName];
    if (!cols || cols.length === 0) {
      cols = await fetchTableColumns(tableName);
    }
    let stmt = '';
    if (mode === 'select') {
      const colList =
        cols && cols.length > 0 ? cols.map((c) => `\`${c.name}\``).join(', ') : '*';
      stmt = `SELECT ${colList}\nFROM \`${tableName}\`\nLIMIT 100;`;
    } else {
      const nonAutoCols =
        cols && cols.length > 0 ? cols.map((c) => c.name) : ['col1', 'col2'];
      const colNames = nonAutoCols.map((c) => `\`${c}\``).join(', ');
      const placeholders = nonAutoCols.map((c) => `'${c}'`).join(', ');
      stmt = `INSERT INTO \`${tableName}\` (${colNames})\nVALUES (${placeholders});`;
    }
    createNewQuerySubTab(stmt, `${mode === 'select' ? 'SELECT' : 'INSERT'} ${tableName}`);
  };

  const handleRoutineClick = (r: SQLRoutineInfo) => {
    const stmt = `SHOW CREATE ${r.type} \`${r.name}\`;`;
    const targetId = createNewQuerySubTab(stmt, `函数: ${r.name}`);
    runSQL(stmt, false, targetId);
  };

  const handleOpenViewSQL = async (viewName: string) => {
    const cacheKey = `${activeDB}::${viewName}`;
    let schema: SQLTableSchema | undefined =
      tableSchema && tableSchema.table === viewName
        ? tableSchema
        : tableSchemaCacheRef.current.get(cacheKey);
    if (!schema || !schema.ddl) {
      try {
        schema = await api.sqlSchema(connection.id, activeDB, viewName);
        tableSchemaCacheRef.current.set(cacheKey, schema);
        if (schema.columns.length > 0) {
          setColumnsByTable((prev) => ({ ...prev, [viewName]: schema!.columns }));
        }
      } catch (e) {
        pushToast({ kind: 'error', title: '获取视图定义失败', detail: (e as Error).message });
        return;
      }
    }
    const editableSQL = buildEditableViewSQL(schema.ddl || '', viewName, schema.columns);
    createNewQuerySubTab(editableSQL, `视图: ${viewName}`);
  };

  const handleOpenSavedQuery = (q: SavedQuery) => {
    flushPendingSQLDraft();
    const alreadyOpen = subTabs.find((t) => t.savedQueryId === q.id);
    if (alreadyOpen) {
      setActiveSubTabId(alreadyOpen.id);
      setActiveViewMode('query');
      setTimeout(() => editorRef.current?.focus(), 20);
      return;
    }
    // Reuse current query tab only if it's untouched default draft
    const currentLive = !isTableMode ? getLiveSQL().trim() : activeSubTab?.sql.trim() ?? '';
    if (
      activeSubTab &&
      !activeSubTab.savedQueryId &&
      (!currentLive || currentLive === 'SELECT 1 AS ok;')
    ) {
      updateActiveSubTab({
        title: q.title,
        sql: q.content,
        savedQueryId: q.id,
        savedQueryTitle: q.title,
      });
      setActiveViewMode('query');
      if (!isTableMode) {
        applyExternalSQL(q.content);
      }
    } else {
      const id = `query-saved-${q.id}-${Date.now().toString(36)}`;
      setSubTabs((prev) => [
        ...prev,
        {
          id,
          title: q.title,
          kind: 'query',
          sql: q.content,
          savedQueryId: q.id,
          savedQueryTitle: q.title,
        },
      ]);
      setActiveSubTabId(id);
      setActiveViewMode('query');
    }
    setTimeout(() => editorRef.current?.focus(), 20);
  };

  const handleSaveButtonClick = async () => {
    flushPendingSQLDraft();
    const currentSQL = getLiveSQL();
    if (activeQueryId && activeQueryTitle) {
      setSavingQuery(true);
      try {
        const updated = await api.updateQuery(activeQueryId, {
          title: activeQueryTitle,
          content: currentSQL,
        });
        setSavedQueries((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
        pushToast({ kind: 'success', title: `已更新查询：${updated.title}` });
      } catch (e) {
        pushToast({ kind: 'error', title: '保存失败', detail: (e as Error).message });
      } finally {
        setSavingQuery(false);
      }
      return;
    }
    setSaveTitleInput(
      activeTableName
        ? `查询 ${activeTableName}`
        : selectedTable
          ? `查询 ${selectedTable}`
          : ''
    );
    setSaveModalOpen(true);
  };

  const handleCreateSavedQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = saveTitleInput.trim();
    if (!title) return;
    flushPendingSQLDraft();
    const currentSQL = getLiveSQL();
    setSavingQuery(true);
    try {
      const created = await api.saveQuery({
        connection_id: connection.id,
        title,
        kind: 'sql',
        content: currentSQL,
      });
      setSavedQueries((prev) => [created, ...prev]);
      if (isTableMode || !activeSubTab) {
        const id = `query-saved-${created.id}-${Date.now().toString(36)}`;
        setSubTabs((prev) => [
          ...prev,
          {
            id,
            title: created.title,
            kind: 'query',
            sql: currentSQL,
            savedQueryId: created.id,
            savedQueryTitle: created.title,
          },
        ]);
        setActiveSubTabId(id);
        setActiveViewMode('query');
      } else {
        updateActiveSubTab({
          kind: 'query',
          title: created.title,
          savedQueryId: created.id,
          savedQueryTitle: created.title,
        });
      }
      setExpandedSections((prev) => ({ ...prev, queries: true }));
      setSaveModalOpen(false);
      pushToast({ kind: 'success', title: `已保存查询：${created.title}` });
    } catch (err) {
      pushToast({ kind: 'error', title: '保存失败', detail: (err as Error).message });
    } finally {
      setSavingQuery(false);
    }
  };

  const handleDeleteSavedQuery = async (q: SavedQuery) => {
    const ok = await confirmAction({
      title: '确认删除已保存的查询',
      description: '确定要删除以下 SQL 查询吗？',
      detail: q.title,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteQuery(q.id);
      setSavedQueries((prev) => prev.filter((item) => item.id !== q.id));
      setSubTabs((prev) =>
        prev.map((t) =>
          t.savedQueryId === q.id ? { ...t, savedQueryId: null, savedQueryTitle: '' } : t
        )
      );
      pushToast({ kind: 'info', title: `已删除查询：${q.title}` });
    } catch (e) {
      pushToast({ kind: 'error', title: '删除失败', detail: (e as Error).message });
    }
  };

  const getActiveQuery = useCallback(() => {
    const ed = editorRef.current;
    if (!editorCollapsed && ed) {
      const sel = ed.getSelection();
      const model = ed.getModel();
      if (sel && model && !sel.isEmpty()) {
        const text = model.getValueInRange(sel);
        if (text && text.trim()) return text.trim();
      }
      if (model) {
        const fullText = model.getValue();
        const pos = ed.getPosition();
        if (pos) {
          const ranges = splitSQLStatementRanges(fullText);
          const stmt = resolveStatementForRunCurrent(ranges, model.getOffsetAt(pos), fullText);
          if (stmt) return stmt.sql;
        }
        return fullText;
      }
    }
    return getLiveSQL();
  }, [editorCollapsed, getLiveSQL]);

  const runCurrentStatement = useCallback(() => {
    const ed = editorRef.current;
    if (!editorCollapsed && ed) {
      const sel = ed.getSelection();
      const model = ed.getModel();
      if (sel && model && !sel.isEmpty()) {
        const selected = model.getValueInRange(sel).trim();
        if (selected) {
          void runSQL(selected);
          return;
        }
      }
      if (model) {
        const fullText = model.getValue();
        const pos = ed.getPosition();
        const ranges = splitSQLStatementRanges(fullText);
        if (pos && ranges.length > 0) {
          const stmt = resolveStatementForRunCurrent(ranges, model.getOffsetAt(pos), fullText);
          if (stmt) {
            void runSQL(stmt.sql, false, activeViewId, stmt.startLine);
            return;
          }
        }
        if (fullText.trim()) {
          void runSQL(fullText);
        }
        return;
      }
    }
    void runSQL(getLiveSQL());
  }, [editorCollapsed, runSQL, activeViewId, getLiveSQL]);

  const runAllStatements = useCallback(() => {
    const fullText = getLiveSQL();
    if (!fullText.trim()) return;
    void runSQL(fullText);
  }, [getLiveSQL, runSQL]);

  const runActiveQueryRef = useRef<() => void>(() => {});
  runActiveQueryRef.current = () => {
    runCurrentStatement();
  };

  const runAllStatementsRef = useRef<() => void>(() => {});
  runAllStatementsRef.current = () => {
    runAllStatements();
  };

  const runGutterStatementRef = useRef<(sql: string, startLine: number) => void>(() => {});
  runGutterStatementRef.current = (stmtSql: string, startLine: number) => {
    void runSQL(stmtSql, false, activeViewId, startLine);
  };

  const openHoverForIdentifierRef = useRef<
    (ident: { from: number; to: number; parts: string[]; raw: string }, offset: number, tokenKey: string) => void
  >(() => {});
  openHoverForIdentifierRef.current = async (ident, offset, tokenKey) => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model || editorCollapsed) return;
    if (activeHoverTokenRef.current !== tokenKey) return;
    if (tableCtxMenu || subTabCtxMenu || resultCtxMenu) return;

    const startPos = model.getPositionAt(ident.from);
    const vis = editor.getScrolledVisiblePosition(startPos);
    const domRect = editor.getDomNode()?.getBoundingClientRect();
    if (!vis || !domRect) return;

    const anchorRect = {
      left: domRect.left + vis.left,
      top: domRect.top + vis.top,
      bottom: domRect.top + vis.top + vis.height,
    };

    const reqSeq = ++hoverReqSeqRef.current;
    const schema = latestSchemaRef.current;
    const curDB = schema.activeDB;
    const dbLookup = new Map<string, string>();
    for (const db of schema.databases) {
      dbLookup.set(db.toLowerCase(), db);
    }
    const tblLookup = new Map<string, string>();
    for (const t of schema.tables) {
      tblLookup.set(t.name.toLowerCase(), t.name);
    }

    const fullText = model.getValue();
    const { statement } = getCurrentStatement(fullText, offset);
    const refs = parseTableReferences(statement, tblLookup, dbLookup);

    const showTableCard = async (
      targetDB: string,
      tableName: string,
      tableMeta?: SQLTableInfo
    ) => {
      const cacheKey = `${targetDB}::${tableName}`;
      const cachedSchema = tableSchemaCacheRef.current.get(cacheKey);
      const cachedCols =
        cachedSchema?.columns ||
        (targetDB === curDB ? schema.columnsByTable[tableName] : undefined) ||
        schema.getCachedTableColumns?.(tableName, targetDB) ||
        [];

      const formatObjectDDL = (ddlText: string, objType?: 'TABLE' | 'VIEW', cols: SQLColumnInfo[] = []) => {
        const isView = objType === 'VIEW' || /^\s*CREATE\b[\s\S]*?\bVIEW\b/i.test(ddlText);
        if (isView) {
          return buildEditableViewSQL(ddlText, tableName, cols);
        }
        return sanitizeHoverDDL(ddlText);
      };

      const initialDdl = cachedSchema
        ? cachedSchema.ddl
          ? formatObjectDDL(cachedSchema.ddl, cachedSchema.type || tableMeta?.type, cachedCols)
          : buildFallbackDDL(tableName, cachedCols, tableMeta?.comment)
        : cachedCols.length > 0
          ? buildFallbackDDL(tableName, cachedCols, tableMeta?.comment)
          : '';

      setHoverCard({
        kind: 'table',
        anchorRect,
        database: targetDB,
        activeDB: curDB,
        tableName,
        tableType: cachedSchema?.type || tableMeta?.type || 'TABLE',
        engine: tableMeta?.engine,
        rows: tableMeta?.rows,
        comment: tableMeta?.comment,
        ddl: initialDdl,
        loading: !cachedSchema,
      });

      if (cachedSchema) return;

      try {
        const fetched = await api.sqlSchema(connection.id, targetDB, tableName);
        if (hoverReqSeqRef.current !== reqSeq) return;
        tableSchemaCacheRef.current.set(cacheKey, fetched);
        if (targetDB === latestSchemaRef.current.activeDB && fetched.columns.length > 0) {
          setColumnsByTable((prev) =>
            prev[tableName]?.length ? prev : { ...prev, [tableName]: fetched.columns }
          );
        }
        const finalDdl = fetched.ddl
          ? formatObjectDDL(fetched.ddl, fetched.type || tableMeta?.type, fetched.columns)
          : buildFallbackDDL(tableName, fetched.columns, tableMeta?.comment);
        setHoverCard({
          kind: 'table',
          anchorRect,
          database: targetDB,
          activeDB: curDB,
          tableName,
          tableType: fetched.type || tableMeta?.type || 'TABLE',
          engine: tableMeta?.engine,
          rows: tableMeta?.rows,
          comment: tableMeta?.comment,
          ddl: finalDdl,
          loading: false,
        });
      } catch (err) {
        if (hoverReqSeqRef.current !== reqSeq) return;
        setHoverCard((prev) =>
          prev && prev.kind === 'table' && prev.tableName === tableName
            ? { ...prev, loading: false, error: (err as Error).message }
            : prev
        );
      }
    };

    const showColumnForRef = async (
      ref: { db?: string; table: string },
      colName: string
    ): Promise<boolean> => {
      const targetDB = ref.db || curDB;
      let cols =
        targetDB === curDB
          ? schema.columnsByTable[ref.table]
          : schema.getCachedTableColumns?.(ref.table, targetDB);
      if ((!cols || cols.length === 0) && schema.fetchTableColumns) {
        cols = await schema.fetchTableColumns(ref.table, targetDB);
      }
      if (hoverReqSeqRef.current !== reqSeq) return false;
      const found = cols?.find((c) => c.name.toLowerCase() === colName.toLowerCase());
      if (!found) return false;
      setHoverCard({
        kind: 'column',
        anchorRect,
        tableName: ref.db && ref.db !== curDB ? `${ref.db}.${ref.table}` : ref.table,
        column: found,
      });
      return true;
    };

    const { parts } = ident;
    if (parts.length === 1) {
      const nameLower = parts[0].toLowerCase();
      const canonicalTable = tblLookup.get(nameLower);
      if (canonicalTable) {
        const meta = schema.tables.find((t) => t.name === canonicalTable);
        await showTableCard(curDB, canonicalTable, meta);
        return;
      }
      for (const ref of refs.referencedRefs) {
        if (await showColumnForRef(ref, parts[0])) return;
      }
      return;
    }

    if (parts.length === 2) {
      const qLower = parts[0].toLowerCase();
      const itemName = parts[1];
      const aliasRef = refs.aliasToRef.get(qLower);
      if (aliasRef) {
        if (await showColumnForRef(aliasRef, itemName)) return;
      }
      const matchedDb = dbLookup.get(qLower);
      if (matchedDb) {
        const dbTables =
          matchedDb === curDB
            ? schema.tables
            : schema.fetchDatabaseTables
              ? await schema.fetchDatabaseTables(matchedDb)
              : [];
        if (hoverReqSeqRef.current !== reqSeq) return;
        const meta = dbTables.find((t) => t.name.toLowerCase() === itemName.toLowerCase());
        const canonical = meta?.name || itemName;
        if (meta || dbTables.length === 0) {
          await showTableCard(matchedDb, canonical, meta);
          return;
        }
      }
      const canonicalTbl = tblLookup.get(qLower);
      if (canonicalTbl) {
        await showColumnForRef({ db: curDB, table: canonicalTbl }, itemName);
      }
      return;
    }

    if (parts.length >= 3) {
      const rawDb = parts[0];
      const rawTbl = parts[1];
      const colName = parts[2];
      const matchedDb = dbLookup.get(rawDb.toLowerCase()) || rawDb;
      await showColumnForRef({ db: matchedDb, table: rawTbl }, colName);
    }
  };

  const saveQueryShortcutRef = useRef<() => void>(() => {});
  saveQueryShortcutRef.current = () => {
    void handleSaveButtonClick();
  };

  const applySQLFromAI = useCallback(
    (code: string) => {
      const cleaned = code.trim();
      if (!cleaned) return;
      if (isTableMode) {
        createNewQuerySubTab(cleaned);
        pushToast({ kind: 'success', title: '已填入新查询页签' });
        return;
      }
      const live = getLiveSQL();
      const cur = live.trim();
      if (!cur || cur === 'SELECT 1 AS ok;') {
        applyExternalSQL(cleaned, { preserveUndo: true });
      } else {
        applyExternalSQL(`${live.replace(/\s+$/, '')}\n\n${cleaned}`, { preserveUndo: true });
      }
      setTimeout(() => editorRef.current?.focus(), 20);
      pushToast({ kind: 'success', title: '已填入 SQL 编辑器' });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isTableMode, getLiveSQL, applyExternalSQL, pushToast]
  );

  const sqlAIContext = useMemo(() => {
    const schemaLines = tables.slice(0, 45).map((t) => {
      const cols = columnsByTable[t.name];
      if (!cols || cols.length === 0) return `- ${t.name}`;
      const colSummary = cols
        .slice(0, 24)
        .map((c) => `${c.name} ${c.data_type}${c.primary_key ? ' PK' : ''}`)
        .join(', ');
      return `- ${t.name}(${colSummary}${cols.length > 24 ? ', ...' : ''})`;
    });
    const parts = [
      `数据源类型: MySQL (${connection.name})`,
      `当前库: ${activeDB || '未指定'}`,
      `当前表结构(${tables.length}张表):\n${schemaLines.join('\n')}`,
    ];
    if (sqlText.trim()) {
      parts.push(`当前编辑器 SQL:\n${sqlText.trim().slice(0, 1500)}`);
    }
    return {
      source: 'sql' as const,
      label: `${connection.name} · ${activeDB || '未选库'} (${tables.length}表)`,
      text: parts.join('\n'),
      applyLabel: '填入 SQL 编辑器',
      connectionId: connection.id,
      activeTarget: activeDB,
    };
  }, [connection.id, connection.name, activeDB, tables, columnsByTable, sqlText]);

  useEffect(() => {
    if (activeTabId === `sql-${connection.id}`) {
      setAIContext(sqlAIContext, applySQLFromAI);
    }
  }, [activeTabId, connection.id, sqlAIContext, applySQLFromAI, setAIContext]);

  const handleBeautifySQL = () => {
    applyExternalSQL(formatSQL(getLiveSQL()), { preserveUndo: true });
    editorRef.current?.focus();
  };

  const handleExplain = () => {
    const q = getActiveQuery();
    runSQL('EXPLAIN ' + q);
  };

  const sqlMenuActionsRef = useRef<() => MonacoExtraMenuItem[]>(() => []);
  sqlMenuActionsRef.current = () => {
    const activeQ = getActiveQuery().trim();
    const hasAll = Boolean(getLiveSQL().trim());
    return [
      {
        id: 'sql-run',
        label: hasSelection ? '运行选中 SQL' : '运行当前语句',
        shortcut: formatShortcut('Enter'),
        icon: 'play',
        disabled: running || !activeQ,
        run: () => runActiveQueryRef.current(),
      },
      {
        id: 'sql-run-all',
        label: '运行全部 SQL',
        shortcut: formatShortcut('Shift+Enter'),
        icon: 'play',
        disabled: running || !hasAll,
        run: () => runAllStatementsRef.current(),
      },
      {
        id: 'sql-explain',
        label: 'EXPLAIN 执行计划',
        icon: 'explain',
        disabled: running || !activeQ,
        run: () => handleExplain(),
      },
      {
        id: 'sql-format',
        label: '美化 SQL',
        icon: 'format',
        disabled: !hasAll,
        run: () => handleBeautifySQL(),
      },
      {
        id: 'sql-ai-explain',
        label: 'AI 解释 / 优化 SQL',
        icon: 'ai',
        disabled: !activeQ,
        run: () =>
          openAIDrawer({
            task: 'sql_explain',
            context: sqlAIContext,
            prompt: `请解释以下 SQL 的逻辑，并结合表结构检查是否存在性能瓶颈或优化空间：\n\n\`\`\`sql\n${activeQ}\n\`\`\``,
            autoSend: true,
          }),
      },
    ];
  };

  const copyText = (text: string, title: string) => {
    navigator.clipboard
      .writeText(text)
      .then(() => pushToast({ kind: 'info', title }))
      .catch(() => pushToast({ kind: 'error', title: '复制失败，请检查浏览器剪贴板权限' }));
  };

  const selectedRowsSet = useMemo(() => new Set(selectedRows), [selectedRows]);

  const { resultColumnMetas, resultTableComment } = useMemo(() => {
    const colsOut = execResult?.is_query ? execResult.columns : [];
    if (colsOut.length === 0) {
      return { resultColumnMetas: [] as Array<SQLColumnInfo | undefined>, resultTableComment: '' };
    }
    const dbMap = new Map(databases.map((d) => [d.toLowerCase(), d]));
    const tblMap = new Map(tables.map((t) => [t.name.toLowerCase(), t.name]));
    let parsedRefs = currentExec?.executedSQL
      ? parseTableReferences(currentExec.executedSQL, tblMap, dbMap)
      : null;

    if ((!parsedRefs || parsedRefs.referencedRefs.length === 0) && isTableMode && previewTarget?.tableName) {
      const tbl = previewTarget.tableName;
      parsedRefs = {
        aliasToRef: new Map(),
        tableToAlias: new Map(),
        tableToDb: new Map(),
        referencedRefs: [{ table: tbl }],
      };
    }

    const getColsForRef = (ref: TableRef): SQLColumnInfo[] => {
      const targetDb = ref.db || activeDB;
      if (!ref.db || ref.db === activeDB) {
        const direct = columnsByTable[ref.table];
        if (direct && direct.length > 0) return direct;
        if (tableSchema && tableSchema.table.toLowerCase() === ref.table.toLowerCase()) {
          return tableSchema.columns;
        }
      }
      return getCachedTableColumns(ref.table, targetDb) || [];
    };

    const metas = resolveResultColumnMetas(currentExec?.executedSQL, colsOut, parsedRefs, getColsForRef);

    let tblComment = '';
    if (parsedRefs && parsedRefs.referencedRefs.length === 1) {
      const only = parsedRefs.referencedRefs[0];
      if (!only.db || only.db === activeDB) {
        const tblMeta = tables.find(
          (t) => t.name === only.table || t.name.toLowerCase() === only.table.toLowerCase()
        );
        tblComment = tblMeta?.comment?.trim() || '';
      }
    }
    return { resultColumnMetas: metas, resultTableComment: tblComment };
  }, [
    execResult,
    currentExec?.executedSQL,
    databases,
    tables,
    activeDB,
    isTableMode,
    previewTarget?.tableName,
    columnsByTable,
    tableSchema,
    getCachedTableColumns,
    crossDbColsRev,
  ]);

  const getOrderedSelectedRows = useCallback((): { row: Record<string, unknown>; originalIdx: number }[] => {
    if (!execResult?.is_query) return [];
    if (selectedRows.length === 0) return [];
    const set = new Set(selectedRows);
    const inDisplayOrder = processedRows.filter((item) => set.has(item.originalIdx));
    if (inDisplayOrder.length > 0) return inDisplayOrder;
    return selectedRows
      .filter((idx) => execResult.rows[idx])
      .map((idx) => ({ row: execResult.rows[idx], originalIdx: idx }));
  }, [execResult, processedRows, selectedRows]);

  const copyRowsAsSQL = (mode: 'insert' | 'update') => {
    if (!execResult?.is_query) return;
    const targets = getOrderedSelectedRows();
    if (targets.length === 0) return;

    const sqlTarget =
      extractTableTargetFromSQL(currentExec?.executedSQL) ||
      (isTableMode && previewTarget?.tableName ? { table: previewTarget.tableName } : null) ||
      (selectedTable ? { table: selectedTable } : null);
    const tableRef = formatTableRef(sqlTarget);
    const tableName = sqlTarget?.table || '';
    const schemaCols =
      (tableName && columnsByTable[tableName]) ||
      (tableSchema && tableSchema.table === tableName ? tableSchema.columns : undefined) ||
      [];
    const pkCols = schemaCols.filter((c) => c.primary_key).map((c) => c.name);
    const rows = targets.map((t) => t.row);
    const sqlTextOut =
      mode === 'insert'
        ? buildInsertSQL(tableRef, execResult.columns, execResult.column_types, rows)
        : buildUpdateSQL(tableRef, execResult.columns, execResult.column_types, pkCols, rows);

    copyText(
      sqlTextOut,
      `已复制 ${targets.length} 行 ${mode.toUpperCase()} SQL`
    );
  };

  const copySelectedRowsAsJSON = () => {
    if (!execResult?.is_query) return;
    const targets = getOrderedSelectedRows();
    if (targets.length === 0) return;
    if (targets.length === 1) {
      copyRowAsJSON(targets[0].row, targets[0].originalIdx);
      return;
    }
    const list = targets.map(({ row }) => {
      const ordered: Record<string, unknown> = {};
      execResult.columns.forEach((c) => {
        ordered[c] = row[c] ?? null;
      });
      return ordered;
    });
    copyText(JSON.stringify(list, null, 2), `已复制 ${targets.length} 行 (JSON)`);
  };

  const copySelectedRowsAsTSV = () => {
    if (!execResult?.is_query) return;
    const targets = getOrderedSelectedRows();
    if (targets.length === 0) return;
    if (targets.length === 1) {
      copyRowAsTSV(targets[0].row, targets[0].originalIdx);
      return;
    }
    const lines = targets
      .map(({ row }) =>
        execResult.columns
          .map((c) => {
            const v = row[c];
            return v === null || v === undefined ? '' : String(v).replace(/\t|\r|\n/g, ' ');
          })
          .join('\t')
      )
      .join('\n');
    copyText(lines, `已复制 ${targets.length} 行 (TSV，可直接粘贴到表格)`);
  };

  const copySelectionByShortcut = useCallback(
    (clipboardData?: DataTransfer | null): boolean => {
      if (
        resultTab !== 'data' ||
        !execResult?.is_query ||
        saveModalOpen ||
        pendingGuard
      ) {
        return false;
      }

      let payload = '';
      let toastTitle = '';

      if (
        selectedRows.length > 1 ||
        (selectedRows.length === 1 && lastSelectTargetRef.current === 'row')
      ) {
        const targets = getOrderedSelectedRows();
        if (targets.length === 0) return false;
        payload = targets
          .map(({ row }) =>
            execResult.columns
              .map((c) => {
                const v = row[c];
                return v === null || v === undefined ? '' : String(v).replace(/\t|\r|\n/g, ' ');
              })
              .join('\t')
          )
          .join('\n');
        toastTitle =
          targets.length === 1
            ? '已复制整行数据 (TSV)'
            : `已复制 ${targets.length} 行数据 (TSV)`;
      } else if (selectedCell) {
        payload = selectedCell.value;
        const preview = payload.length > 24 ? `${payload.slice(0, 24)}…` : payload;
        toastTitle = `已复制单元格值：${preview}`;
      } else {
        return false;
      }

      lastShortcutCopyAtRef.current = Date.now();
      if (clipboardData) {
        clipboardData.setData('text/plain', payload);
        pushToast({ kind: 'info', title: toastTitle });
      } else {
        copyText(payload, toastTitle);
      }
      return true;
    },
    [
      resultTab,
      execResult,
      saveModalOpen,
      pendingGuard,
      selectedRows.length,
      selectedCell,
      getOrderedSelectedRows,
      pushToast,
    ]
  );

  // Handle macOS WKWebView Edit -> Copy menu routing (fires DOM `copy` event directly)
  useEffect(() => {
    if (activeTabId !== `sql-${connection.id}`) return;
    const onDocumentCopy = (e: ClipboardEvent) => {
      if (Date.now() - lastShortcutCopyAtRef.current < 200) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable ||
          Boolean(activeEl.closest('.monaco-editor')))
      ) {
        return;
      }
      const browserSel = window.getSelection()?.toString();
      if (browserSel) return;
      if (copySelectionByShortcut(e.clipboardData)) {
        e.preventDefault();
      }
    };
    document.addEventListener('copy', onDocumentCopy);
    return () => document.removeEventListener('copy', onDocumentCopy);
  }, [activeTabId, connection.id, copySelectionByShortcut]);

  const handleSelectResultRow = (
    originalIdx: number,
    displayIdx: number,
    e: React.MouseEvent,
    cellInfo?: { col: string; value: string }
  ) => {
    resultGridRef.current?.focus({ preventScroll: true });
    lastSelectTargetRef.current = cellInfo ? 'cell' : 'row';

    if (e.shiftKey && rowAnchorDisplayIdx !== null) {
      const start = Math.min(rowAnchorDisplayIdx, displayIdx);
      const end = Math.max(rowAnchorDisplayIdx, displayIdx);
      const rangeIds = processedRows.slice(start, end + 1).map((item) => item.originalIdx);
      setSelectedRows(rangeIds);
    } else if (e.metaKey || e.ctrlKey) {
      setSelectedRows((prev) =>
        prev.includes(originalIdx) ? prev.filter((id) => id !== originalIdx) : [...prev, originalIdx]
      );
      setRowAnchorDisplayIdx(displayIdx);
    } else {
      setSelectedRows([originalIdx]);
      setRowAnchorDisplayIdx(displayIdx);
    }

    if (cellInfo) {
      setSelectedCell({ rowIdx: originalIdx, col: cellInfo.col, value: cellInfo.value });
    } else if (execResult?.columns[0]) {
      const firstCol = execResult.columns[0];
      const firstVal = execResult.rows[originalIdx]?.[firstCol];
      setSelectedCell({
        rowIdx: originalIdx,
        col: firstCol,
        value: firstVal === null || firstVal === undefined ? 'NULL' : String(firstVal),
      });
    }
  };

  const handleResultRowContextMenu = (
    originalIdx: number,
    displayIdx: number,
    e: React.MouseEvent,
    cellInfo?: { col: string; value: string }
  ) => {
    e.preventDefault();
    e.stopPropagation();
    resultGridRef.current?.focus({ preventScroll: true });
    if (!selectedRowsSet.has(originalIdx)) {
      lastSelectTargetRef.current = cellInfo ? 'cell' : 'row';
      setSelectedRows([originalIdx]);
      setRowAnchorDisplayIdx(displayIdx);
    }
    if (cellInfo) {
      setSelectedCell({ rowIdx: originalIdx, col: cellInfo.col, value: cellInfo.value });
    }
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 200));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 230));
    const submenuSide = x + 360 > window.innerWidth ? 'left' : 'right';
    setResultSubmenuOpen(false);
    setResultCtxMenu({
      x,
      y,
      rowIdx: originalIdx,
      col: cellInfo?.col,
      value: cellInfo?.value,
      submenuSide,
    });
  };

  const copyRowAsJSON = (row: Record<string, unknown>, rowIdx: number) => {
    const ordered: Record<string, unknown> = {};
    if (execResult) {
      execResult.columns.forEach((c) => {
        ordered[c] = row[c] ?? null;
      });
    }
    copyText(JSON.stringify(ordered, null, 2), `已复制第 ${rowIdx + 1} 行 (JSON)`);
  };

  const copyRowAsTSV = (row: Record<string, unknown>, rowIdx: number) => {
    if (!execResult) return;
    const line = execResult.columns
      .map((c) => {
        const v = row[c];
        return v === null || v === undefined ? '' : String(v).replace(/\t|\r|\n/g, ' ');
      })
      .join('\t');
    copyText(line, `已复制第 ${rowIdx + 1} 行 (TSV，可直接粘贴到表格)`);
  };

  const toggleCellInspectorExpand = (rawVal: unknown) => {
    if (cellInspectorExpanded) {
      setCellInspectorExpanded(false);
      return;
    }
    const isNull = rawVal === null || rawVal === undefined;
    const str = isNull ? 'NULL' : String(rawVal);
    const { isJSON } = tryFormatJSON(str);
    setCellViewMode(isJSON ? 'pretty' : 'raw');
    setCellInspectorExpanded(true);
  };

  const buildExportTimestamp = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  };

  const formatExportBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const triggerFileDownload = (downloadUrl: string, filename: string) => {
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const fullExportTarget = useMemo(() => {
    if (!execResult?.is_query) return null;
    if (isTableMode && activeTableName) {
      const qualified = activeTableDB
        ? `\`${activeTableDB.replace(/`/g, '``')}\`.\`${activeTableName.replace(/`/g, '``')}\``
        : `\`${activeTableName.replace(/`/g, '``')}\``;
      return {
        sql: `SELECT * FROM ${qualified}`,
        database: activeTableDB || activeDB,
        isWholeTable: true,
      };
    }
    const executed = currentExec?.executedSQL?.trim();
    if (!executed) return null;
    return {
      sql: executed,
      database: currentExec?.executedDB ?? activeDB,
      isWholeTable: false,
    };
  }, [execResult, isTableMode, activeTableName, activeTableDB, activeDB, currentExec?.executedSQL, currentExec?.executedDB]);

  const handleExportCSV = async () => {
    if (!execResult || !execResult.is_query || exportingCurrent) return;
    setExportMenuOpen(false);
    setExportingCurrent(true);
    const rowsToExport = processedRows.map((item) => item.row);
    const baseName =
      (isTableMode ? previewTarget?.tableName : undefined) || selectedTable || 'query_result';
    const filename = `${baseName}_${buildExportTimestamp()}.csv`;

    try {
      const res = await api.prepareCSVExport({
        filename,
        columns: execResult.columns,
        rows: rowsToExport,
      });
      triggerFileDownload(res.download_url, res.filename);
      pushToast({
        kind: 'info',
        title: `正在导出 CSV：${res.filename}`,
        detail: `当前结果 ${rowsToExport.length.toLocaleString()} 行 · 含 UTF-8 BOM（Excel 无乱码）`,
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '导出 CSV 失败', detail: (e as Error).message });
    } finally {
      setExportingCurrent(false);
    }
  };

  const handleDismissExportBanner = () => {
    if (exportDoneTimerRef.current !== null) {
      window.clearTimeout(exportDoneTimerRef.current);
      exportDoneTimerRef.current = null;
    }
    setFullExportProgress((prev) => (prev?.status === 'done' ? null : prev));
  };

  const handleExportFullCSV = async (maxRowsLimit = 500000) => {
    if (exportingFull || !fullExportTarget) return;
    setExportMenuOpen(false);
    if (exportDoneTimerRef.current !== null) {
      window.clearTimeout(exportDoneTimerRef.current);
      exportDoneTimerRef.current = null;
    }

    const baseName =
      (isTableMode ? previewTarget?.tableName : undefined) || selectedTable || 'query_result';
    const filename = `${baseName}_full_${buildExportTimestamp()}.csv`;

    // Determine best progress denominator: exact count > table estimate > explicit SQL LIMIT > unknown
    const explicitLimit = fullExportTarget.isWholeTable
      ? null
      : extractTopLevelLimit(fullExportTarget.sql);
    const tablePool =
      activeTableDB && activeTableDB !== activeDB
        ? crossDbTablesCacheRef.current.get(activeTableDB) || tables
        : tables;
    const matchedTable =
      fullExportTarget.isWholeTable && activeTableName
        ? tablePool.find((t) => t.name === activeTableName)
        : undefined;

    let expectedRows: number | null = null;
    let targetKind: 'exact' | 'estimated' | 'limit' | 'unknown' = 'unknown';
    if (typeof currentExec?.totalRows === 'number' && currentExec.totalRows > 0) {
      expectedRows = Math.min(
        currentExec.totalRows,
        explicitLimit ?? Number.POSITIVE_INFINITY,
        maxRowsLimit
      );
      targetKind = 'exact';
    } else if (
      fullExportTarget.isWholeTable &&
      typeof matchedTable?.rows === 'number' &&
      matchedTable.rows > 0
    ) {
      expectedRows = Math.min(matchedTable.rows, maxRowsLimit);
      targetKind = 'estimated';
    } else if (explicitLimit && explicitLimit > 0) {
      expectedRows = Math.min(explicitLimit, maxRowsLimit);
      targetKind = 'limit';
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    exportStreamStartedAtRef.current = null;
    setFullExportProgress({
      status: 'active',
      phase: 'connecting',
      filename,
      rowCount: 0,
      bytes: 0,
      maxRows: maxRowsLimit,
      expectedRows,
      targetKind,
      startedAt,
      elapsedMs: 0,
      rowsPerSec: 0,
      truncated: false,
    });

    try {
      const res = await api.sqlExportCSVStream(
        connection.id,
        {
          database: fullExportTarget.database,
          sql: fullExportTarget.sql,
          filename,
          max_rows: maxRowsLimit,
        },
        {
          onProgress: (ev) => {
            if (ev.phase === 'streaming' && exportStreamStartedAtRef.current === null) {
              exportStreamStartedAtRef.current = Date.now();
            }
            setFullExportProgress((prev) => {
              if (!prev || prev.status !== 'active') return prev;
              const now = Date.now();
              const elapsedMs = Math.max(prev.elapsedMs, ev.elapsed_ms || now - prev.startedAt);
              const streamSec =
                exportStreamStartedAtRef.current !== null
                  ? (now - exportStreamStartedAtRef.current) / 1000
                  : elapsedMs / 1000;
              const rowsPerSec =
                ev.row_count > 0 && streamSec >= 0.15
                  ? Math.round(ev.row_count / streamSec)
                  : prev.rowsPerSec;

              let nextExpected = prev.expectedRows;
              let nextKind = prev.targetKind;
              // If InnoDB estimated table_rows was lower than actual streamed rows, degrade cleanly
              if (nextKind === 'estimated' && nextExpected && ev.row_count > nextExpected) {
                nextExpected = null;
                nextKind = 'unknown';
              }

              return {
                ...prev,
                phase: ev.phase,
                rowCount: ev.row_count,
                bytes: ev.bytes,
                maxRows: ev.max_rows || prev.maxRows,
                expectedRows: nextExpected,
                targetKind: nextKind,
                elapsedMs,
                rowsPerSec,
              };
            });
          },
        },
        controller.signal
      );

      triggerFileDownload(res.download_url, res.filename);
      setFullExportProgress({
        status: 'done',
        phase: 'done',
        filename: res.filename,
        rowCount: res.row_count,
        bytes: res.size_bytes,
        maxRows: res.max_rows,
        expectedRows: res.row_count,
        targetKind: 'exact',
        startedAt,
        elapsedMs: res.duration_ms,
        rowsPerSec:
          res.duration_ms > 0 ? Math.round((res.row_count * 1000) / res.duration_ms) : 0,
        truncated: res.truncated,
      });
      exportDoneTimerRef.current = window.setTimeout(() => {
        setFullExportProgress((prev) => (prev?.status === 'done' ? null : prev));
        exportDoneTimerRef.current = null;
      }, 8000);

      const secText = res.duration_ms >= 1000
        ? `${(res.duration_ms / 1000).toFixed(1)}s`
        : `${res.duration_ms}ms`;
      if (res.truncated) {
        pushToast({
          kind: 'warning',
          title: `已导出前 ${res.row_count.toLocaleString()} 行（达单次上限）`,
          detail: `${res.filename} · ${formatExportBytes(res.size_bytes)} · 耗时 ${secText}；如需更多数据请按时间或主键分批导出`,
        });
      } else {
        pushToast({
          kind: 'success',
          title: `全量导出完成：${res.filename}`,
          detail: `共 ${res.row_count.toLocaleString()} 行 · ${formatExportBytes(res.size_bytes)} · 耗时 ${secText}（UTF-8 BOM）`,
        });
      }
    } catch (e) {
      setFullExportProgress(null);
      const err = e as Error;
      if (err.name === 'AbortError') {
        pushToast({
          kind: 'info',
          title: '已取消全量导出',
          detail: '已中断流式查询并释放后端数据库连接',
        });
      } else {
        pushToast({ kind: 'error', title: '全量导出失败', detail: err.message });
      }
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
      }
      exportStreamStartedAtRef.current = null;
    }
  };

  const openExportMenuAnchored = useCallback((anchorEl?: HTMLElement | null) => {
    const el = anchorEl || exportMenuRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const menuW = 312;
      const menuH = 190;
      const left = Math.max(8, Math.min(r.right - menuW, window.innerWidth - menuW - 8));
      const preferBelow = r.bottom + 6 + menuH <= window.innerHeight - 8;
      const top = preferBelow ? r.bottom + 6 : Math.max(8, r.top - menuH - 6);
      setExportMenuPos({ top, left });
    } else {
      setExportMenuPos(null);
    }
    setExportMenuOpen(true);
  }, []);

  const toggleExportMenu = useCallback(() => {
    if (exportMenuOpen) {
      setExportMenuOpen(false);
      return;
    }
    openExportMenuAnchored();
  }, [exportMenuOpen, openExportMenuAnchored]);

  const handleCancelFullExport = () => {
    exportAbortRef.current?.abort();
  };

  const handleResizeTreeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = treeWidth;
    setResizingTree(true);

    let latest = startWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(480, Math.max(180, Math.round(startWidth + (ev.clientX - startX))));
      latest = next;
      setTreeWidth(next);
    };
    const onUp = () => {
      setResizingTree(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem(TREE_WIDTH_STORAGE_KEY, String(latest));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResetTreeWidth = () => {
    setTreeWidth(DEFAULT_TREE_WIDTH);
    try {
      localStorage.setItem(TREE_WIDTH_STORAGE_KEY, String(DEFAULT_TREE_WIDTH));
    } catch {
      // ignore
    }
  };

  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = editorHeight;
    const paneHeight = rightPaneRef.current?.getBoundingClientRect().height || window.innerHeight;
    const maxHeight = Math.max(220, paneHeight - 200);
    setResizingEditor(true);

    let latestHeight = startHeight;
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(
        maxHeight,
        Math.max(100, Math.round(startHeight + (ev.clientY - startY)))
      );
      latestHeight = next;
      setEditorHeight(next);
    };
    const onUp = () => {
      setResizingEditor(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem(EDITOR_HEIGHT_STORAGE_KEY, String(latestHeight));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResetEditorHeight = () => {
    setEditorHeight(DEFAULT_EDITOR_HEIGHT);
    try {
      localStorage.setItem(EDITOR_HEIGHT_STORAGE_KEY, String(DEFAULT_EDITOR_HEIGHT));
    } catch {
      // ignore
    }
  };

  const toggleColumnSort = (col: string) => {
    if (Date.now() - resizingColJustEndedAtRef.current < 200) return;
    setResultSort((prev) => {
      if (!prev || prev.col !== col) return { col, dir: 'asc' };
      if (prev.dir === 'asc') return { col, dir: 'desc' };
      return null;
    });
  };

  const defaultColWidths = useMemo(() => {
    if (!execResult?.is_query) return [] as number[];
    const sampleCount = Math.min(execResult.rows.length, 60);
    return execResult.columns.map((col, idx) => {
      const colMeta = resultColumnMetas[idx];
      const colTypeLabel = (
        colMeta?.data_type ||
        execResult.column_types[idx] ||
        ''
      ).toUpperCase();
      const colComment = colMeta?.comment?.trim() || '';

      let maxW = estimateCellTextPx(col, 7.6, 13.2) + (colMeta?.primary_key ? 46 : 34);
      if (colTypeLabel) {
        maxW = Math.max(maxW, estimateCellTextPx(colTypeLabel, 6.6, 11.5) + 22);
      }
      if (colComment) {
        maxW = Math.max(maxW, estimateCellTextPx(colComment, 6.8, 12) + 22);
      }
      for (let r = 0; r < sampleCount; r++) {
        const val = execResult.rows[r]?.[col];
        if (val === null || val === undefined) continue;
        const text = String(val);
        const w = estimateCellTextPx(text) + 24;
        if (w > maxW) maxW = w;
        if (maxW >= 220) break;
      }
      return Math.min(220, Math.max(84, Math.ceil(maxW)));
    });
  }, [execResult, resultColumnMetas]);

  const effectiveColWidths = useMemo(() => {
    if (!execResult?.is_query) return [] as number[];
    return execResult.columns.map((col, idx) => colWidths[col] ?? defaultColWidths[idx] ?? 120);
  }, [execResult, colWidths, defaultColWidths]);

  const totalTableWidth = useMemo(() => {
    if (!execResult?.is_query) return 0;
    return effectiveColWidths.reduce((sum, w) => sum + w, RESULT_ROW_NUM_WIDTH);
  }, [execResult, effectiveColWidths]);

  const syncResultRowWindow = useCallback(() => {
    const total = processedRows.length;
    if (total === 0) {
      if (resultRowWindowRef.current.start !== 0 || resultRowWindowRef.current.end !== 0) {
        setResultRowWindow({ start: 0, end: 0 });
      }
      return;
    }
    const el = resultGridRef.current;
    const scrollTop = el?.scrollTop ?? 0;
    const viewportH = el?.clientHeight || 420;
    const bodyScrollTop = Math.max(0, scrollTop - resultHeaderHeightRef.current);
    const nextStart = Math.max(0, Math.floor(bodyScrollTop / RESULT_ROW_HEIGHT) - RESULT_OVERSCAN);
    const visibleCount = Math.ceil(viewportH / RESULT_ROW_HEIGHT) + RESULT_OVERSCAN * 2;
    const nextEnd = Math.min(total, nextStart + Math.max(visibleCount, 30));
    const cur = resultRowWindowRef.current;
    if (cur.start !== nextStart || cur.end !== nextEnd) {
      setResultRowWindow({ start: nextStart, end: nextEnd });
    }
  }, [processedRows.length]);

  // Reset vertical scroll & sync virtual row window when query result, filter, or sort changes
  useEffect(() => {
    if (resultGridRef.current) {
      resultGridRef.current.scrollTop = 0;
    }
    syncResultRowWindow();
  }, [execResult, resultFilter, resultSort, activeViewId, syncResultRowWindow]);

  // Observe viewport & sticky header heights so virtual row count stays exact across resizes
  useEffect(() => {
    if (resultCollapsed || resultTab !== 'data' || !execResult?.is_query) return;
    const gridEl = resultGridRef.current;
    const headerEl = resultHeaderRef.current;

    const measureHeader = () => {
      if (!headerEl) return;
      const h = Math.round(headerEl.getBoundingClientRect().height);
      if (h > 0 && h !== resultHeaderHeightRef.current) {
        setResultHeaderHeight(h);
      }
    };
    measureHeader();
    syncResultRowWindow();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      measureHeader();
      syncResultRowWindow();
    });
    if (gridEl) ro.observe(gridEl);
    if (headerEl) ro.observe(headerEl);
    return () => ro.disconnect();
  }, [resultCollapsed, resultTab, execResult, resultColumnMetas, syncResultRowWindow]);

  const startResultColResize = (
    col: string,
    idx: number,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const thEl = e.currentTarget.parentElement as HTMLElement | null;
    const tableWrapEl = resultTableRef.current;
    if (!thEl || !tableWrapEl) return;

    const startX = e.clientX;
    const startW = Math.round(thEl.getBoundingClientRect().width);
    const startTableW =
      parseFloat(getComputedStyle(tableWrapEl).getPropertyValue('--table-w')) || totalTableWidth;
    let latestW = startW;
    let moved = false;

    const handleEl = e.currentTarget;
    handleEl.dataset.resizing = '1';
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) >= 2) moved = true;
      latestW = Math.min(900, Math.max(60, Math.round(startW + dx)));
      const nextTableW = Math.max(
        RESULT_ROW_NUM_WIDTH + 60,
        Math.round(startTableW + (latestW - startW))
      );
      tableWrapEl.style.setProperty(`--col-w-${idx}`, `${latestW}px`);
      tableWrapEl.style.setProperty('--table-w', `${nextTableW}px`);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      delete handleEl.dataset.resizing;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (moved) {
        resizingColJustEndedAtRef.current = Date.now();
        setColWidths((prev) => (prev[col] === latestW ? prev : { ...prev, [col]: latestW }));
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const autoFitResultColWidth = (
    col: string,
    idx: number,
    e: React.MouseEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const tableWrapEl = resultTableRef.current;
    if (!tableWrapEl || !execResult?.is_query) return;

    const colMeta = resultColumnMetas[idx];
    const colTypeLabel = (
      colMeta?.data_type ||
      execResult.column_types[idx] ||
      ''
    ).toUpperCase();
    const colComment = colMeta?.comment?.trim() || '';

    let maxW = estimateCellTextPx(col, 7.6, 13.2) + (colMeta?.primary_key ? 46 : 34);
    if (colTypeLabel) {
      maxW = Math.max(maxW, estimateCellTextPx(colTypeLabel, 6.6, 11.5) + 22);
    }
    if (colComment) {
      maxW = Math.max(maxW, estimateCellTextPx(colComment, 6.8, 12) + 22);
    }
    const sampleLimit = Math.min(processedRows.length, 300);
    for (let i = 0; i < sampleLimit; i++) {
      const val = processedRows[i]?.row[col];
      if (val === null || val === undefined) continue;
      const w = estimateCellTextPx(String(val)) + 26;
      if (w > maxW) maxW = w;
      if (maxW >= 560) break;
    }

    const measured = Math.min(560, Math.max(84, Math.ceil(maxW)));
    const prevW = effectiveColWidths[idx] ?? 120;
    const nextTableW = Math.max(
      RESULT_ROW_NUM_WIDTH + 60,
      Math.round(totalTableWidth + (measured - prevW))
    );
    tableWrapEl.style.setProperty(`--col-w-${idx}`, `${measured}px`);
    tableWrapEl.style.setProperty('--table-w', `${nextTableW}px`);
    resizingColJustEndedAtRef.current = Date.now();
    setColWidths((prev) => ({ ...prev, [col]: measured }));
  };

  const resultTableActionsRef = useRef({
    toggleColumnSort,
    copyText,
    handleSelectResultRow,
    handleResultRowContextMenu,
    startResultColResize,
    autoFitResultColWidth,
  });
  resultTableActionsRef.current = {
    toggleColumnSort,
    copyText,
    handleSelectResultRow,
    handleResultRowContextMenu,
    startResultColResize,
    autoFitResultColWidth,
  };

  const resultTableNode = useMemo(() => {
    if (!execResult?.is_query) return null;
    const hasAnyColComment = resultColumnMetas.some((meta) =>
      Boolean(meta?.comment?.trim())
    );
    const totalRows = processedRows.length;
    const clampedStart = Math.min(resultRowWindow.start, totalRows);
    const clampedEnd = Math.min(Math.max(resultRowWindow.end, clampedStart), totalRows);
    const visibleRows = totalRows > 0 ? processedRows.slice(clampedStart, clampedEnd) : [];

    const tableWidthVars: Record<string, string> = {
      '--table-w': `${totalTableWidth}px`,
    };
    effectiveColWidths.forEach((w, idx) => {
      tableWidthVars[`--col-w-${idx}`] = `${w}px`;
    });

    const renderColGroup = () => (
      <colgroup>
        <col style={{ width: `${RESULT_ROW_NUM_WIDTH}px` }} />
        {execResult.columns.map((col, idx) => (
          <col key={`cg-${col}-${idx}`} style={{ width: `var(--col-w-${idx})` }} />
        ))}
      </colgroup>
    );

    return (
      <div
        ref={resultTableRef}
        style={{
          position: 'relative',
          width: totalRows === 0 ? '100%' : 'var(--table-w)',
          minWidth: totalRows === 0 ? 'var(--table-w)' : '100%',
          height:
            totalRows === 0
              ? 'auto'
              : `${resultHeaderHeight + totalRows * RESULT_ROW_HEIGHT}px`,
          ...tableWidthVars,
        }}
      >
        {/* Single sticky header layer (no nested sticky on thead/th to prevent macOS WKWebView tile glitches) */}
        <div
          ref={resultHeaderRef}
          className="sticky top-0 z-20 bg-[var(--bg-sidebar)]"
          style={{
            width: totalRows === 0 ? '100%' : 'var(--table-w)',
            minWidth: 'var(--table-w)',
            contain: 'layout style paint',
          }}
        >
          <table
            className="table-fixed border-separate border-spacing-0 text-left font-mono-code text-xs"
            style={{
              width: totalRows === 0 ? '100%' : 'var(--table-w)',
              minWidth: 'var(--table-w)',
            }}
          >
            {renderColGroup()}
            <thead className="bg-[var(--bg-sidebar)]">
              <tr className="text-[var(--text-muted)]">
                <th
                  title="点击复制全部字段名（逗号分隔）"
                  onClick={() =>
                    resultTableActionsRef.current.copyText(
                      execResult.columns.join(', '),
                      `已复制全部字段名 (${execResult.columns.length}列)`
                    )
                  }
                  className="border-r border-b border-r-[var(--border-subtle)] border-b-[var(--border-strong)] bg-[var(--bg-sidebar)] px-2 py-1.5 text-center align-middle font-normal cursor-pointer hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] select-none"
                >
                  #
                </th>
                {execResult.columns.map((col, idx) => {
                  const sortDir = resultSort?.col === col ? resultSort.dir : null;
                  const colMeta = resultColumnMetas[idx];
                  const colTypeLabel = (
                    colMeta?.data_type ||
                    execResult.column_types[idx] ||
                    ''
                  ).toUpperCase();
                  const colComment = colMeta?.comment?.trim() || '';
                  return (
                    <th
                      key={`h-${col}-${idx}`}
                      title={
                        colComment
                          ? `${col} (${colTypeLabel || '字段'})：${colComment}\n点击字段名复制 · 点击空白处排序 · 拖拽右边缘调整列宽`
                          : `点击字段名复制 · 点击空白处按 ${col} 排序 · 拖拽右边缘调整列宽`
                      }
                      onClick={() => resultTableActionsRef.current.toggleColumnSort(col)}
                      className="relative h-px group border-r border-b border-r-[var(--border-subtle)] border-b-[var(--border-strong)] bg-[var(--bg-sidebar)] p-0 text-left align-top font-medium text-[var(--text-primary)] whitespace-nowrap cursor-pointer select-none"
                    >
                      <div className="flex h-full flex-col overflow-hidden">
                        <div className="px-2.5 py-1 transition-colors group-hover:bg-[var(--bg-hover)]">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1 min-w-0">
                              {colMeta?.primary_key && (
                                <span title="主键列" className="inline-flex shrink-0">
                                  <KeyRound className="h-3 w-3 text-[var(--warning)]" />
                                </span>
                              )}
                              <button
                                type="button"
                                title={`点击复制字段名：${col}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  resultTableActionsRef.current.copyText(col, `已复制字段名：${col}`);
                                }}
                                className="truncate font-semibold leading-tight text-[var(--text-primary)] hover:text-[var(--accent)] cursor-pointer transition-colors"
                              >
                                {col}
                              </button>
                            </span>
                            {sortDir === 'asc' ? (
                              <ArrowUp className="h-3 w-3 text-[var(--accent)] shrink-0" />
                            ) : sortDir === 'desc' ? (
                              <ArrowDown className="h-3 w-3 text-[var(--accent)] shrink-0" />
                            ) : (
                              <ArrowUpDown className="h-2.5 w-2.5 text-[var(--text-muted)] opacity-0 group-hover:opacity-60 shrink-0" />
                            )}
                          </div>
                          {colTypeLabel && (
                            <div
                              className={`mt-0.5 truncate font-mono-code text-[10.5px] font-normal leading-tight ${getSQLTypeTextClass(
                                colTypeLabel
                              )}`}
                            >
                              {colTypeLabel}
                            </div>
                          )}
                        </div>
                        {hasAnyColComment && (
                          <div
                            title={colComment || undefined}
                            className="mt-auto border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-0.5 font-sans text-[11px] font-normal leading-snug text-[var(--text-muted)] transition-colors group-hover:bg-[var(--bg-hover)]/60"
                          >
                            <div className="truncate">{colComment || '\u00A0'}</div>
                          </div>
                        )}
                      </div>
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        title="左右拖拽调整列宽（双击自适应内容宽度）"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) =>
                          resultTableActionsRef.current.startResultColResize(col, idx, e)
                        }
                        onDoubleClick={(e) =>
                          resultTableActionsRef.current.autoFitResultColWidth(col, idx, e)
                        }
                        className="absolute top-0 right-0 bottom-0 z-20 w-1.5 cursor-col-resize touch-none transition-colors hover:bg-[var(--accent)]/60 data-[resizing=1]:bg-[var(--accent)]"
                      />
                    </th>
                  );
                })}
              </tr>
            </thead>
          </table>
        </div>

        {/* Virtualized data rows — renders only visible viewport slice + overscan */}
        {totalRows === 0 ? (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/50 py-8 text-center font-sans text-xs text-[var(--text-muted)]">
            {resultFilter.trim()
              ? '当前筛选条件下没有匹配的结果行'
              : '查询返回 0 行数据'}
          </div>
        ) : (
          <div
            style={{
              position: 'absolute',
              top: `${resultHeaderHeight + clampedStart * RESULT_ROW_HEIGHT}px`,
              left: 0,
              width: 'var(--table-w)',
              contain: 'layout style paint',
            }}
          >
            <table
              className="table-fixed border-separate border-spacing-0 bg-[var(--bg-panel)] text-left font-mono-code text-xs"
              style={{ width: 'var(--table-w)' }}
            >
              {renderColGroup()}
              <tbody>
                {visibleRows.map(({ row, originalIdx }, localIdx) => {
                  const displayIdx = clampedStart + localIdx;
                  const isRowSelected =
                    selectedRowsSet.has(originalIdx) || selectedCell?.rowIdx === originalIdx;
                  const isLastRow = displayIdx === totalRows - 1;
                  const rowBottomBorder = isLastRow
                    ? 'border-b border-b-[var(--border-strong)]'
                    : 'border-b border-b-[var(--border-subtle)]';
                  return (
                    <tr
                      key={originalIdx}
                      style={{ height: `${RESULT_ROW_HEIGHT}px` }}
                      className={
                        isRowSelected
                          ? 'bg-[var(--accent)]/22 hover:bg-[var(--accent)]/26'
                          : displayIdx % 2 === 1
                            ? 'bg-[var(--bg-hover)]/45 hover:bg-[var(--bg-hover)]/80'
                            : 'bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]/80'
                      }
                    >
                      <td
                        title={`单击选中 · ${IS_MAC ? '⌘' : 'Ctrl'}+点击多选 · Shift+点击连选 · 右击复制 SQL`}
                        onClick={(e) =>
                          resultTableActionsRef.current.handleSelectResultRow(originalIdx, displayIdx, e)
                        }
                        onContextMenu={(e) =>
                          resultTableActionsRef.current.handleResultRowContextMenu(
                            originalIdx,
                            displayIdx,
                            e
                          )
                        }
                        className={`box-border h-[29px] overflow-hidden border-r border-r-[var(--border-subtle)] ${rowBottomBorder} px-2 py-0 text-center align-middle text-[11px] leading-[28px] tabular-nums cursor-pointer select-none ${
                          isRowSelected
                            ? 'bg-[var(--accent)]/30 font-semibold text-[var(--accent)]'
                            : 'bg-[var(--bg-sidebar)]/55 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]'
                        }`}
                      >
                        {displayIdx + 1}
                      </td>
                      {execResult.columns.map((col, idx) => {
                        const val = row[col];
                        const isNull = val === null || val === undefined;
                        const display = isNull ? 'NULL' : String(val);
                        const isSel =
                          selectedCell?.rowIdx === originalIdx && selectedCell?.col === col;
                        return (
                          <td
                            key={`${col}-${idx}`}
                            onClick={(e) =>
                              resultTableActionsRef.current.handleSelectResultRow(
                                originalIdx,
                                displayIdx,
                                e,
                                { col, value: display }
                              )
                            }
                            onContextMenu={(e) =>
                              resultTableActionsRef.current.handleResultRowContextMenu(
                                originalIdx,
                                displayIdx,
                                e,
                                { col, value: display }
                              )
                            }
                            onDoubleClick={() => {
                              const preview =
                                display.length > 24 ? `${display.slice(0, 24)}…` : display;
                              resultTableActionsRef.current.copyText(
                                display,
                                `已复制单元格值：${preview}`
                              );
                            }}
                            className={`box-border h-[29px] truncate border-r border-r-[var(--border-subtle)] ${rowBottomBorder} px-2.5 py-0 text-left align-middle leading-[28px] cursor-pointer tabular-nums select-none ${
                              isNull
                                ? isSel
                                  ? 'italic bg-[var(--accent)]/32 ring-1 ring-inset ring-[var(--accent)] text-[var(--text-primary)]'
                                  : 'italic text-[var(--text-muted)]'
                                : isSel
                                  ? 'bg-[var(--accent)]/32 ring-1 ring-inset ring-[var(--accent)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-primary)]'
                            }`}
                            title={`单击选中 (${formatShortcut('C')} 复制值)，双击直接复制值，右击复制 SQL`}
                          >
                            {renderHighlightedText(display, resultFilter)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }, [
    execResult,
    processedRows,
    resultColumnMetas,
    resultSort,
    effectiveColWidths,
    totalTableWidth,
    resultHeaderHeight,
    resultRowWindow.start,
    resultRowWindow.end,
    selectedRowsSet,
    selectedCell,
    resultFilter,
  ]);

  const countInfo = useMemo(() => {
    if (!execResult?.is_query) return null;
    if (isTableMode && activeTableName) {
      const qualified = activeTableDB
        ? `\`${activeTableDB.replace(/`/g, '``')}\`.\`${activeTableName.replace(/`/g, '``')}\``
        : `\`${activeTableName.replace(/`/g, '``')}\``;
      return {
        countSQL: `SELECT COUNT(*) AS __total_rows FROM ${qualified}`,
        hasExplicitLimit: true,
      };
    }
    if (!currentExec?.executedSQL) return null;
    return buildCountQuerySQL(currentExec.executedSQL);
  }, [execResult, isTableMode, activeTableName, activeTableDB, currentExec?.executedSQL]);

  const handleCountTotalRows = useCallback(async () => {
    if (!countInfo || countingTotalTabId) return;
    const targetTabId = activeViewId;
    const targetDB = isTableMode && activeTableDB ? activeTableDB : activeDB;
    setCountingTotalTabId(targetTabId);
    try {
      const res = await api.sqlExecute(connection.id, {
        database: targetDB,
        sql: countInfo.countSQL,
        confirmed: false,
        limit: 1,
      });
      const rawVal = res.rows?.[0]?.__total_rows ?? Object.values(res.rows?.[0] || {})[0];
      const total = Number(rawVal);
      if (Number.isFinite(total)) {
        setSubTabExecMap((prev) => {
          const cur = prev[targetTabId];
          if (!cur) return prev;
          return { ...prev, [targetTabId]: { ...cur, totalRows: total } };
        });
      }
    } catch (err) {
      pushToast({
        kind: 'error',
        title: '统计总行数失败',
        detail: (err as Error).message,
      });
    } finally {
      setCountingTotalTabId((cur) => (cur === targetTabId ? null : cur));
    }
  }, [countInfo, countingTotalTabId, activeViewId, isTableMode, activeTableDB, activeDB, connection.id, pushToast]);

  const envReadOnly = Boolean(env?.read_only_default);
  const connReadOnly = Boolean(connection.config.read_only);
  const isReadOnly = envReadOnly || connReadOnly;
  const readOnlyBadgeLabel =
    envReadOnly && connReadOnly
      ? '环境+连接只读'
      : connReadOnly
        ? '连接只读'
        : '环境只读';
  const readOnlyBadgeTitle =
    envReadOnly && connReadOnly
      ? '当前环境与该连接均已开启只读保护，写操作会被拦截；如需执行需同时在顶栏解除只读锁，并在「连接中心」编辑该连接取消只读保护'
      : connReadOnly
        ? `当前连接「${connection.name}」已开启连接级只读保护，写操作会被拦截；如需执行请前往「连接中心」编辑该连接取消只读保护`
        : '当前环境已开启只读保护锁，写操作与高危语句会被自动拦截；如需执行请先在顶栏解除只读锁';

  useEffect(() => {
    if (!dbPickerOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (dbPickerRef.current && !dbPickerRef.current.contains(ev.target as Node)) {
        setDbPickerOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setDbPickerOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [dbPickerOpen]);

  const dbPickerOptions = useMemo(() => {
    const base =
      sortedDatabases.length > 0 ? sortedDatabases : activeDB ? [activeDB] : [];
    const q = dbPickerFilter.trim().toLowerCase();
    if (!q) return base;
    return base.filter((d) => d.toLowerCase().includes(q));
  }, [sortedDatabases, activeDB, dbPickerFilter]);

  return (
    <div className="relative flex h-full min-h-0 bg-[var(--bg-canvas)]">
      {/* Left: Precision IDE Database Object Navigator (表 / 视图 / 函数 / 查询) */}
      <div
        style={{ width: `${treeWidth}px` }}
        className="relative flex min-h-0 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
      >
        {/* Search, segmented filter bar & refresh */}
        <div
          className={`flex flex-col justify-center gap-1.5 border-b border-[var(--border-subtle)] px-2 ${
            !isTableMode ? 'min-h-[73px]' : 'py-2'
          }`}
        >
          <div className="flex items-center gap-1">
            <div className="flex h-7 flex-1 min-w-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 focus-within:border-[var(--accent)] transition-colors">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                value={treeFilter}
                onChange={(e) => setTreeFilter(e.target.value)}
                placeholder="筛选库 / 表 / 备注..."
                className="w-full bg-transparent text-[11.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
              />
              {treeFilter && (
                <button
                  type="button"
                  onClick={() => setTreeFilter('')}
                  aria-label="清除筛选条件"
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() =>
                updateSettings({ sqlHideSystemDatabases: !settings.sqlHideSystemDatabases })
              }
              title={
                settings.sqlHideSystemDatabases
                  ? '当前已隐藏系统库（点击显示 information_schema / mysql / __tencentdb__ 等）'
                  : '当前正在显示系统库（点击隐藏）'
              }
              className={`flex h-7 shrink-0 items-center whitespace-nowrap rounded-md border px-1.5 font-mono-code text-[10.5px] cursor-pointer transition-colors ${
                !settings.sqlHideSystemDatabases
                  ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              sys
            </button>
            <button
              type="button"
              onClick={loadMetadata}
              title="刷新库对象元数据"
              aria-label="刷新库对象元数据"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <RefreshCw className={`h-3 w-3 ${loadingMeta ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="flex items-center justify-between gap-1.5 text-[11px] min-w-0">
            <div
              className={`inline-flex items-center rounded-md bg-[var(--bg-hover)]/75 p-0.5 ${
                treeWidth < 224 ? 'w-full' : 'shrink-0'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setTreeNonEmptyOnly(false);
                  setTreeSortByRows(false);
                }}
                className={`inline-flex h-5 items-center justify-center whitespace-nowrap rounded-[5px] font-medium transition-colors cursor-pointer ${
                  treeWidth < 224 ? 'flex-1 px-1' : 'shrink-0 px-2'
                } ${
                  !treeNonEmptyOnly && !treeSortByRows
                    ? 'bg-[var(--bg-panel)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setTreeNonEmptyOnly((v) => !v)}
                title="仅显示统计行数大于 0 的非空表"
                className={`inline-flex h-5 items-center justify-center whitespace-nowrap rounded-[5px] font-medium transition-colors cursor-pointer ${
                  treeWidth < 224 ? 'flex-1 px-1' : 'shrink-0 px-2'
                } ${
                  treeNonEmptyOnly
                    ? 'bg-[var(--bg-panel)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                仅非空
              </button>
              <button
                type="button"
                onClick={() => setTreeSortByRows((v) => !v)}
                title="按表估算行数从高到低排序"
                className={`inline-flex h-5 items-center justify-center whitespace-nowrap rounded-[5px] font-medium transition-colors cursor-pointer ${
                  treeWidth < 224 ? 'flex-1 px-1' : 'shrink-0 px-2'
                } ${
                  treeSortByRows
                    ? 'bg-[var(--bg-panel)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                行数↓
              </button>
            </div>
            {treeWidth >= 224 && visibleDatabases.length > 0 && (
              <span className="shrink-0 whitespace-nowrap pr-0.5 font-mono-code text-[10.5px] text-[var(--text-muted)]/80 tabular-nums">
                {visibleDatabases.length} 库
              </span>
            )}
          </div>
        </div>

        {/* Hierarchical Object Tree (Virtualized for large schemas) */}
        <div
          ref={treeScrollRef}
          onScroll={(e) => syncTreeWindow(e.currentTarget.scrollTop, treeViewportHeight)}
          style={{ contain: 'layout paint' }}
          className="flex-1 min-h-0 overflow-y-auto pl-1.5 pr-1 py-1.5 text-xs"
        >
          {treeFlatLayout.rows.length === 0 ? (
            <div className="px-2 py-4 text-center text-[11px] text-[var(--text-muted)] space-y-1.5">
              <div>{loadingMeta ? '加载数据库中...' : '未找到匹配的数据库或对象'}</div>
              {!loadingMeta && settings.sqlHideSystemDatabases && databases.some((d) => isSystemDatabase(d)) && (
                <button
                  type="button"
                  onClick={() => updateSettings({ sqlHideSystemDatabases: false })}
                  className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                >
                  显示隐藏的系统库
                </button>
              )}
            </div>
          ) : (
            (() => {
              const safeStart = Math.min(treeWindow.start, treeFlatLayout.rows.length);
              const safeEnd = Math.min(treeWindow.end, treeFlatLayout.rows.length);
              const topOffset = treeFlatLayout.offsets[safeStart] ?? 0;
              const visibleRows = treeFlatLayout.rows.slice(safeStart, safeEnd);
              return (
                <div
                  style={{ height: `${treeFlatLayout.totalHeight}px`, position: 'relative' }}
                >
                  <div
                    style={{
                      transform: `translateY(${topOffset}px)`,
                    }}
                  >
                    {visibleRows.map((row) => {
                      if (row.kind === 'db') {
                        return (
                          <div
                            key={row.key}
                            className={row.isExpanded ? 'h-[30px] pb-[3px]' : 'h-[28px] py-[1px]'}
                          >
                            <div
                              onClick={() => {
                                if (row.isActiveDB) {
                                  toggleSection('db');
                                } else {
                                  handleSelectDB(row.db);
                                }
                              }}
                              title={row.isActiveDB ? `${row.db}（当前库）` : `点击切换并展开 ${row.db}`}
                              className={`group relative flex h-[26px] items-center justify-between gap-1.5 rounded-md px-1 cursor-pointer transition-colors ${
                                row.isActiveDB
                                  ? 'border border-[var(--border-subtle)] bg-[var(--bg-panel)] font-semibold text-[var(--text-primary)]'
                                  : 'border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/80 hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                {row.isExpanded ? (
                                  <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                                ) : (
                                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]/70 group-hover:text-[var(--text-secondary)]" />
                                )}
                                <SqlDatabaseIcon
                                  active={row.isActiveDB}
                                  className={`h-3.5 w-3.5 ${
                                    row.isActiveDB
                                      ? 'text-[var(--accent)]'
                                      : 'text-[var(--text-muted)]/80 group-hover:text-[var(--text-secondary)]'
                                  }`}
                                />
                                <span className="truncate text-[12.5px] leading-[18px] tracking-[-0.01em]">
                                  {row.db}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5 pr-0.5">
                                {row.isSysDB && (
                                  <span className="rounded bg-[var(--bg-hover)] px-1 py-px font-mono-code text-[9.5px] font-normal text-[var(--text-muted)]">
                                    sys
                                  </span>
                                )}
                                {row.isActiveDB && !row.isExpanded && (
                                  <span
                                    aria-hidden="true"
                                    className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      }

                      if (row.kind === 'section') {
                        const isEmptySection = row.count === 0;
                        return (
                          <div
                            key={row.key}
                            className={`relative pl-[14px] ${
                              row.isLastInDb ? 'h-[31px] pb-[7px]' : 'h-[25px] pb-[1px]'
                            }`}
                          >
                            {/* Level-1 tree guide rail aligned to active DB chevron center (11px) */}
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[11px] top-0 w-px bg-[var(--border-strong)]/50 ${
                                row.isLastInDb ? 'bottom-[10px]' : 'bottom-0'
                              }`}
                            />
                            <div
                              onClick={() => toggleSection(row.section)}
                              className={`group flex h-[24px] items-center justify-between rounded-md px-1 text-[11.5px] cursor-pointer transition-colors ${
                                isEmptySection
                                  ? 'text-[var(--text-muted)]/75 hover:bg-[var(--bg-hover)]/70 hover:text-[var(--text-secondary)]'
                                  : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/80 hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                {row.expanded ? (
                                  <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]/80" />
                                ) : (
                                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]/60 group-hover:text-[var(--text-secondary)]" />
                                )}
                                {row.section === 'tables' && (
                                  <SqlTableIcon
                                    kind="folder"
                                    className={`h-3.5 w-3.5 ${
                                      isEmptySection
                                        ? 'text-[var(--text-muted)] opacity-55'
                                        : 'text-[var(--ds-mysql)] opacity-85'
                                    }`}
                                  />
                                )}
                                {row.section === 'views' && (
                                  <SqlViewIcon
                                    kind="folder"
                                    className={`h-3.5 w-3.5 ${
                                      isEmptySection
                                        ? 'text-[var(--text-muted)] opacity-55'
                                        : 'text-[var(--ds-es)] opacity-85'
                                    }`}
                                  />
                                )}
                                {row.section === 'functions' && (
                                  <SqlFunctionIcon
                                    kind="folder"
                                    className={`h-3.5 w-3.5 ${
                                      isEmptySection
                                        ? 'text-[var(--text-muted)] opacity-55'
                                        : 'text-[var(--ds-http)] opacity-85'
                                    }`}
                                  />
                                )}
                                {row.section === 'queries' && (
                                  <SqlQueryIcon
                                    kind="folder"
                                    className={`h-3.5 w-3.5 ${
                                      isEmptySection
                                        ? 'text-[var(--text-muted)] opacity-55'
                                        : 'text-[var(--warning)] opacity-85'
                                    }`}
                                  />
                                )}
                                <span className="truncate leading-[18px]">{row.label}</span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1 pr-0.5">
                                <span
                                  className={`font-mono-code text-[10.5px] font-normal tabular-nums ${
                                    isEmptySection
                                      ? 'text-[var(--text-muted)]/55'
                                      : 'text-[var(--text-muted)]/85'
                                  }`}
                                >
                                  {row.section === 'tables' &&
                                  (treeNonEmptyOnly || Boolean(normalizedFilter)) &&
                                  row.count !== totalBaseTableCount
                                    ? `${row.count.toLocaleString()}/${totalBaseTableCount.toLocaleString()}`
                                    : row.count.toLocaleString()}
                                </span>
                                {row.section === 'queries' && (
                                  <button
                                    type="button"
                                    title="新建空白查询页签"
                                    aria-label="新建空白查询页签"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      createNewQuerySubTab('');
                                    }}
                                    className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--accent)] cursor-pointer transition-colors"
                                  >
                                    <Plus className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      }

                      if (row.kind === 'empty') {
                        return (
                          <div
                            key={row.key}
                            className={`relative pl-[32px] flex items-center text-[11px] text-[var(--text-muted)]/75 ${
                              row.isLastInDb ? 'h-[31px] pb-[7px]' : 'h-[25px] pb-[1px]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[11px] top-0 w-px bg-[var(--border-strong)]/50 ${
                                row.isLastInDb ? 'bottom-[10px]' : 'bottom-0'
                              }`}
                            />
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[24px] top-0 w-px bg-[var(--border-subtle)] ${
                                row.isLastInDb ? 'bottom-[10px]' : 'bottom-[4px]'
                              }`}
                            />
                            <span>{row.text}</span>
                          </div>
                        );
                      }

                      if (row.kind === 'table') {
                        const t = row.table;
                        const isSel = selectedTable === t.name;
                        const hasRows = typeof t.rows === 'number' && t.rows > 0;
                        const isLargeTable = hasRows && (t.rows as number) >= 1_000_000;
                        const tooltipParts = [t.name];
                        if (t.comment) tooltipParts.push(t.comment);
                        if (hasRows) tooltipParts.push(`约 ${(t.rows as number).toLocaleString()} 行`);
                        return (
                          <div
                            key={row.key}
                            className={`relative pl-[28px] ${
                              row.isLastInDb ? 'h-[31px] pb-[7px]' : 'h-[25px] pb-[1px]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[11px] top-0 w-px bg-[var(--border-strong)]/50 ${
                                row.isLastInDb ? 'bottom-[10px]' : 'bottom-0'
                              }`}
                            />
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[24px] top-0 w-px bg-[var(--border-subtle)] ${
                                row.isLastInSection
                                  ? row.isLastInDb
                                    ? 'bottom-[10px]'
                                    : 'bottom-[4px]'
                                  : 'bottom-0'
                              }`}
                            />
                            <div
                              title={`${tooltipParts.join(' · ')}（点击预览；右键更多操作）`}
                              onClick={() => handleTableClick(t.name, false)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 200));
                                const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 230));
                                setTableCtxMenu({ name: t.name, isView: false, x, y });
                              }}
                              className={`group relative flex h-[24px] items-center justify-between gap-1.5 rounded-md px-1 cursor-pointer transition-colors ${
                                isSel
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/80 hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <SqlTableIcon
                                  active={isSel}
                                  className={`h-3.5 w-3.5 ${
                                    isSel
                                      ? 'text-[var(--accent)] opacity-100'
                                      : 'text-[var(--ds-mysql)] opacity-70 group-hover:opacity-100'
                                  }`}
                                />
                                <span
                                  className={`truncate text-[12px] leading-[18px] tracking-[-0.01em] ${
                                    isSel ? 'text-[var(--text-primary)]' : ''
                                  }`}
                                >
                                  {t.name}
                                </span>
                              </div>
                              {hasRows && (
                                <span
                                  className={`shrink-0 font-mono-code tabular-nums transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 ${
                                    isLargeTable
                                      ? 'rounded bg-[var(--warning-soft)]/80 px-1 py-[1px] text-[10px] font-medium leading-tight text-[var(--warning)]'
                                      : 'pr-0.5 text-[10.5px] text-[var(--text-muted)]/75'
                                  }`}
                                >
                                  {formatCompactTableRows(t.rows as number)}
                                </span>
                              )}
                              <button
                                type="button"
                                title="查看表结构与 DDL"
                                aria-label={`查看 ${t.name} 表结构与 DDL`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleTableClick(t.name, true);
                                }}
                                className="absolute right-0.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto hover:border-[var(--accent)]/40 hover:text-[var(--accent)] cursor-pointer transition-opacity"
                              >
                                <FileCode2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        );
                      }

                      if (row.kind === 'view') {
                        const v = row.view;
                        const isSel = selectedTable === v.name;
                        return (
                          <div
                            key={row.key}
                            className={`relative pl-[28px] ${
                              row.isLastInDb ? 'h-[31px] pb-[7px]' : 'h-[25px] pb-[1px]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[11px] top-0 w-px bg-[var(--border-strong)]/50 ${
                                row.isLastInDb ? 'bottom-[10px]' : 'bottom-0'
                              }`}
                            />
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[24px] top-0 w-px bg-[var(--border-subtle)] ${
                                row.isLastInSection
                                  ? row.isLastInDb
                                    ? 'bottom-[10px]'
                                    : 'bottom-[4px]'
                                  : 'bottom-0'
                              }`}
                            />
                            <div
                              title={`${v.name}（点击在预览页打开，右键更多操作）`}
                              onClick={() => handleTableClick(v.name, false)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 200));
                                const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 245));
                                setTableCtxMenu({ name: v.name, isView: true, x, y });
                              }}
                              className={`group relative flex h-[24px] items-center justify-between gap-1.5 rounded-md px-1 cursor-pointer transition-colors ${
                                isSel
                                  ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/80 hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0 pr-5">
                                <SqlViewIcon
                                  active={isSel}
                                  className={`h-3.5 w-3.5 ${
                                    isSel
                                      ? 'text-[var(--ds-es)] opacity-100'
                                      : 'text-[var(--ds-es)] opacity-70 group-hover:opacity-100'
                                  }`}
                                />
                                <span className="truncate text-[12px] leading-[18px] tracking-[-0.01em]">
                                  {v.name}
                                </span>
                              </div>
                              <button
                                type="button"
                                title="查看视图结构与 DDL"
                                aria-label={`查看 ${v.name} 视图结构与 DDL`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleTableClick(v.name, true);
                                }}
                                className="absolute right-0.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto hover:border-[var(--accent)]/40 hover:text-[var(--accent)] cursor-pointer transition-opacity"
                              >
                                <FileCode2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        );
                      }

                      if (row.kind === 'routine') {
                        const r = row.routine;
                        return (
                          <div
                            key={row.key}
                            className={`relative pl-[28px] ${
                              row.isLastInDb ? 'h-[31px] pb-[7px]' : 'h-[25px] pb-[1px]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[11px] top-0 w-px bg-[var(--border-strong)]/50 ${
                                row.isLastInDb ? 'bottom-[10px]' : 'bottom-0'
                              }`}
                            />
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute left-[24px] top-0 w-px bg-[var(--border-subtle)] ${
                                row.isLastInSection
                                  ? row.isLastInDb
                                    ? 'bottom-[10px]'
                                    : 'bottom-[4px]'
                                  : 'bottom-0'
                              }`}
                            />
                            <div
                              onClick={() => handleRoutineClick(r)}
                              title={`查看 ${r.type} ${r.name} 定义`}
                              className="group flex h-[24px] items-center justify-between gap-2 rounded-md px-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/80 hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <SqlFunctionIcon className="h-3.5 w-3.5 text-[var(--ds-http)] opacity-70 group-hover:opacity-100" />
                                <span className="truncate text-[12px] leading-[18px] tracking-[-0.01em]">
                                  {r.name}
                                </span>
                              </div>
                              <span className="pr-0.5 font-mono-code text-[10px] text-[var(--text-muted)]/75 shrink-0">
                                {r.type === 'PROCEDURE' ? 'PROC' : 'FN'}
                              </span>
                            </div>
                          </div>
                        );
                      }

                      const q = row.query;
                      const isSelQ = activeQueryId === q.id;
                      return (
                        <div
                          key={row.key}
                          className={`relative pl-[28px] ${
                            row.isLastInDb ? 'h-[31px] pb-[7px]' : 'h-[25px] pb-[1px]'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`pointer-events-none absolute left-[11px] top-0 w-px bg-[var(--border-strong)]/50 ${
                              row.isLastInDb ? 'bottom-[10px]' : 'bottom-0'
                            }`}
                          />
                          <span
                            aria-hidden="true"
                            className={`pointer-events-none absolute left-[24px] top-0 w-px bg-[var(--border-subtle)] ${
                              row.isLastInSection
                                ? row.isLastInDb
                                  ? 'bottom-[10px]'
                                  : 'bottom-[4px]'
                                : 'bottom-0'
                            }`}
                          />
                          <div
                            onClick={() => handleOpenSavedQuery(q)}
                            className={`group relative flex h-[24px] items-center justify-between gap-2 rounded-md px-1 cursor-pointer transition-colors ${
                              isSelQ
                                ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/80 hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 min-w-0 pr-5">
                              <SqlQueryIcon
                                active={isSelQ}
                                className={`h-3.5 w-3.5 ${
                                  isSelQ
                                    ? 'text-[var(--warning)] opacity-100'
                                    : 'text-[var(--warning)] opacity-75 group-hover:opacity-100'
                                }`}
                              />
                              <span className="truncate text-[12px] leading-[18px]">{q.title}</span>
                            </div>
                            <button
                              type="button"
                              title="删除查询"
                              aria-label={`删除查询 ${q.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteSavedQuery(q);
                              }}
                              className="absolute right-0.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer transition-opacity"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()
          )}
        </div>

        {/* Right-edge horizontal resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          title="左右拖拽调整库表树宽度（双击恢复默认）"
          onPointerDown={handleResizeTreeStart}
          onDoubleClick={handleResetTreeWidth}
          className={`absolute top-0 right-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors ${
            resizingTree ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
          }`}
        />
      </div>

      {/* Right: Sub-tab bar + Editor toolbar + Monaco Editor + Results */}
      <div
        ref={rightPaneRef}
        className={`flex flex-1 min-w-0 flex-col ${resizingEditor ? 'select-none cursor-row-resize' : ''}`}
      >
        {/* Row 0: Query Sub-tabs strip (shown only when query tabs exist; table clicks go directly to Table View) */}
        {subTabs.length > 0 && (
        <div
          onContextMenu={(e) => e.preventDefault()}
          className="flex h-8 shrink-0 items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 select-none"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar">
              {subTabs.map((st) => {
                const isAct = !isTableMode && st.id === activeSubTab?.id;
                const canClose = subTabs.length > 1 || Boolean(previewTarget);
                return (
                  <div
                    key={st.id}
                    onClick={() => {
                      flushPendingSQLDraft();
                      setActiveSubTabId(st.id);
                      setActiveViewMode('query');
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1 && canClose) {
                        e.preventDefault();
                        closeSubTab(st.id);
                      }
                    }}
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
                    {st.savedQueryId ? (
                      <SqlQueryIcon active={isAct} className="h-3.5 w-3.5 text-[var(--warning)]" />
                    ) : (
                      <FileCode2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="truncate">{st.title}</span>
                    {canClose && (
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
            </div>
            <button
              type="button"
              onClick={() => createNewQuerySubTab('')}
              title="新建查询页签（独立草稿，互不覆盖）"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent)]/20 cursor-pointer transition-colors"
            >
              <Plus className="h-3 w-3" />
              <span>新建查询</span>
            </button>
          </div>
        </div>
        )}

        {/* Unified single-row SQL toolbar (Query Tabs only; Table View stays clean) */}
        {!isTableMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5">
          {/* Primary execution controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div ref={dbPickerRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => {
                  setDbPickerFilter('');
                  setDbPickerOpen((v) => !v);
                }}
                title={activeDB ? `当前数据库：${activeDB}（点击切换）` : '切换当前查询数据库'}
                className={`inline-flex h-7 w-44 items-center justify-between gap-1.5 rounded-md border bg-[var(--bg-canvas)] px-2 text-xs transition-colors cursor-pointer ${
                  dbPickerOpen
                    ? 'border-[var(--accent)]'
                    : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <SqlDatabaseIcon active className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <span className="truncate font-mono-code text-[var(--text-primary)]">
                    {activeDB || '未选择库'}
                  </span>
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                    dbPickerOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {dbPickerOpen && (
                <div className="devdock-pop absolute top-full left-0 z-50 mt-1 flex w-60 flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-elevated)]">
                  {(sortedDatabases.length > 6 || dbPickerFilter) && (
                    <div className="p-1">
                      <div className="flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 focus-within:border-[var(--accent)]">
                        <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                        <input
                          type="text"
                          autoFocus
                          value={dbPickerFilter}
                          onChange={(e) => setDbPickerFilter(e.target.value)}
                          placeholder="筛选数据库..."
                          className="w-full bg-transparent text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                        />
                      </div>
                    </div>
                  )}
                  <div className="max-h-64 overflow-y-auto py-0.5">
                    {dbPickerOptions.length === 0 ? (
                      <div className="px-2.5 py-3 text-center text-[11px] text-[var(--text-muted)]">
                        无匹配的数据库
                      </div>
                    ) : (
                      dbPickerOptions.map((d) => {
                        const isCur = d === activeDB;
                        const isSys = isSystemDatabase(d);
                        return (
                          <button
                            key={d}
                            type="button"
                            onClick={() => {
                              setDbPickerOpen(false);
                              if (d !== activeDB) {
                                void handleSelectDB(d);
                              }
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs cursor-pointer transition-colors ${
                              isCur
                                ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <SqlDatabaseIcon
                                active={isCur}
                                className={`h-3.5 w-3.5 shrink-0 ${
                                  isCur
                                    ? 'text-[var(--accent)]'
                                    : isSys
                                      ? 'text-[var(--text-muted)]'
                                      : 'text-[var(--ds-ssh)]'
                                }`}
                              />
                              <span className="truncate font-mono-code">{d}</span>
                              {isSys && (
                                <span className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 py-0.2 font-sans text-[10px] text-[var(--text-muted)]">
                                  sys
                                </span>
                              )}
                            </span>
                            {isCur && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="inline-flex h-7 items-center rounded-md border border-[var(--accent)]/40 bg-[var(--accent)] p-0.5 shadow-xs">
              <button
                type="button"
                disabled={running}
                onClick={runCurrentStatement}
                title={
                  hasSelection
                    ? `运行当前选中的 SQL 片段 (${formatShortcut('Enter')})`
                    : `运行光标所在的当前 SQL 语句 (${formatShortcut('Enter')})`
                }
                className={`inline-flex h-6 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium text-white hover:bg-white/15 cursor-pointer transition-colors ${
                  showRunningSpinner ? 'opacity-75 cursor-wait' : ''
                }`}
              >
                {showRunningSpinner ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Play className="h-3 w-3 fill-current" />
                )}
                <span>
                  {hasSelection
                    ? `运行选中 (${formatShortcut('Enter')})`
                    : `运行 (${formatShortcut('Enter')})`}
                </span>
              </button>
              <span className="h-4 w-px bg-white/25" />
              <button
                type="button"
                disabled={running || !hasSQLText}
                onClick={runAllStatements}
                title={`运行编辑器中的全部 SQL 语句 (${formatShortcut('Shift+Enter')})`}
                aria-label="运行全部 SQL"
                className={`inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-xs font-medium text-white/95 hover:bg-white/15 hover:text-white cursor-pointer transition-colors ${
                  !hasSQLText ? 'opacity-45' : showRunningSpinner ? 'opacity-75 cursor-wait' : ''
                }`}
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polygon points="4 5 12 12 4 19 4 5" />
                  <polygon points="13 5 21 12 13 19 13 5" />
                </svg>
                <span>全部</span>
              </button>
            </div>

            <button
              type="button"
              disabled={running}
              onClick={handleExplain}
              className={`inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors ${
                showRunningSpinner ? 'opacity-65 cursor-wait' : ''
              }`}
            >
              <Zap className="h-3 w-3" />
              解释
            </button>

            <label
              className="relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-muted)]"
              title="单次查询最多返回行数上限（自动记忆）"
            >
              <span>上限</span>
              <select
                aria-label="查询行数上限"
                value={maxRows}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setMaxRows(next);
                  try {
                    localStorage.setItem(MAX_ROWS_STORAGE_KEY, String(next));
                  } catch {
                    // ignore
                  }
                }}
                className="w-[74px] appearance-none bg-transparent pr-4 font-mono-code text-xs leading-7 text-[var(--text-primary)] outline-none cursor-pointer"
              >
                {MAX_ROW_OPTIONS.map((opt) => (
                  <option key={opt} value={opt} className="bg-[var(--bg-panel)]">
                    {opt} 行
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            </label>

            {isReadOnly && (
              <span
                title={readOnlyBadgeTitle}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--danger-soft)] px-2 text-[11px] font-medium text-[var(--danger)] select-none"
              >
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                <span>{readOnlyBadgeLabel}</span>
              </span>
            )}
          </div>

          {/* Secondary editor actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={savingQuery}
              onClick={handleSaveButtonClick}
              title={`保存查询 (${formatShortcut('S')})`}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{activeQueryId ? '保存修改' : '保存'}</span>
            </button>
            <button
              type="button"
              onClick={handleBeautifySQL}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>美化</span>
            </button>
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              title="查看当前连接最近执行的 SQL 记录"
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors cursor-pointer ${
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
          </div>
        </div>
        )}

        {/* SQL Monaco Editor */}
        {!editorCollapsed && (
        <div
          className={`relative ${resultCollapsed ? 'flex-1 min-h-0' : 'shrink-0'}`}
          style={
            resultCollapsed
              ? undefined
              : {
                  height: `${
                    isTableMode && !previewExpanded && !resizingEditor
                      ? Math.min(editorHeight, 88)
                      : editorHeight
                  }px`,
                }
          }
        >
          <Editor
            height="100%"
            path={editorPath}
            defaultLanguage="mysql"
            theme={getDevDockMonacoTheme(theme)}
            defaultValue={sqlText}
            onMount={(editor, monaco) => {
              editorRef.current = editor;
              monacoRef.current = monaco;
              gutterDecorationsRef.current = editor.createDecorationsCollection([]);
              ensureSQLCompletionProvider(monaco);
              const uri = editor.getModel()?.uri.toString() || '';
              modelUriRef.current = uri;
              if (uri) {
                setSQLCompletionSchema(uri, latestSchemaRef.current);
              }
              liveViewIdRef.current = activeViewId;
              const desiredSQL = liveSQLRef.current;
              if (desiredSQL && editor.getValue() !== desiredSQL) {
                suppressEditorChangeRef.current = true;
                try {
                  editor.getModel()?.setValue(desiredSQL);
                } finally {
                  suppressEditorChangeRef.current = false;
                }
              }
              liveSQLRef.current = editor.getValue();
              syncHasSQLText(liveSQLRef.current);
              editor.onDidChangeCursorSelection((ev) => {
                const model = editor.getModel();
                const nonEmpty =
                  !ev.selection.isEmpty() &&
                  Boolean(model && model.getValueInRange(ev.selection).trim());
                setHasSelection(nonEmpty);
              });
              editor.onDidChangeModelContent(() => {
                if (suppressEditorChangeRef.current) return;
                userEditedTabsBeforeHydrateRef.current = true;
                const model = editor.getModel();
                const nextVal = model ? model.getValue() : '';
                liveSQLRef.current = nextVal;
                syncHasSQLText(nextVal);
                scheduleDraftSync(liveViewIdRef.current, nextVal);
                closeHoverCard();
                scheduleSyncStatementGutter();
              });
              editor.onDidBlurEditorText(() => {
                flushPendingSQLDraft();
              });
              editor.onDidScrollChange(() => {
                closeHoverCard();
              });
              editor.onMouseDown((ev) => {
                if (
                  ev.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN &&
                  ev.target.position?.lineNumber
                ) {
                  const targetLine = ev.target.position.lineNumber;
                  const stmt = statementRangesRef.current.find(
                    (r) => r.startLine === targetLine
                  );
                  if (stmt) {
                    ev.event.preventDefault();
                    const model = editor.getModel();
                    if (model) {
                      const col = model.getLineFirstNonWhitespaceColumn(stmt.startLine) || 1;
                      editor.setPosition({ lineNumber: stmt.startLine, column: col });
                      editor.focus();
                    }
                    runGutterStatementRef.current(stmt.sql, stmt.startLine);
                  }
                } else {
                  closeHoverCard();
                }
              });
              editor.onMouseMove((ev) => {
                if (
                  ev.target.type !== monaco.editor.MouseTargetType.CONTENT_TEXT ||
                  !ev.target.position ||
                  ev.event.buttons !== 0
                ) {
                  if (hoverDwellTimerRef.current !== null) {
                    window.clearTimeout(hoverDwellTimerRef.current);
                    hoverDwellTimerRef.current = null;
                  }
                  activeHoverTokenRef.current = '';
                  scheduleHoverClose();
                  return;
                }
                const model = editor.getModel();
                if (!model) return;
                const pos = ev.target.position;
                const lineText = model.getLineContent(pos.lineNumber);
                const colIdx = pos.column - 1;
                const chAt = lineText[colIdx] || '';
                const chPrev = colIdx > 0 ? lineText[colIdx - 1] : '';
                if (!/[a-zA-Z0-9_$`]/.test(chAt) && !/[a-zA-Z0-9_$`]/.test(chPrev)) {
                  if (hoverDwellTimerRef.current !== null) {
                    window.clearTimeout(hoverDwellTimerRef.current);
                    hoverDwellTimerRef.current = null;
                  }
                  activeHoverTokenRef.current = '';
                  scheduleHoverClose();
                  return;
                }
                const text = model.getValue();
                const offset = model.getOffsetAt(pos);
                const ident = extractSQLIdentifierAtOffset(text, offset);
                if (!ident) {
                  if (hoverDwellTimerRef.current !== null) {
                    window.clearTimeout(hoverDwellTimerRef.current);
                    hoverDwellTimerRef.current = null;
                  }
                  activeHoverTokenRef.current = '';
                  scheduleHoverClose();
                  return;
                }
                const tokenKey = `${ident.from}:${ident.to}:${ident.raw}`;
                if (hoverCloseTimerRef.current !== null) {
                  window.clearTimeout(hoverCloseTimerRef.current);
                  hoverCloseTimerRef.current = null;
                }
                if (tokenKey === activeHoverTokenRef.current) return;

                activeHoverTokenRef.current = tokenKey;
                if (hoverDwellTimerRef.current !== null) {
                  window.clearTimeout(hoverDwellTimerRef.current);
                }
                hoverDwellTimerRef.current = window.setTimeout(() => {
                  hoverDwellTimerRef.current = null;
                  openHoverForIdentifierRef.current(ident, offset, tokenKey);
                }, 240);
              });
              editor.onMouseLeave(() => {
                if (hoverDwellTimerRef.current !== null) {
                  window.clearTimeout(hoverDwellTimerRef.current);
                  hoverDwellTimerRef.current = null;
                }
                activeHoverTokenRef.current = '';
                scheduleHoverClose();
              });
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
                runActiveQueryRef.current();
              });
              editor.addCommand(
                monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter,
                () => {
                  runAllStatementsRef.current();
                }
              );
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
                saveQueryShortcutRef.current();
              });
              editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.Slash, () => {
                editor.trigger('keyboard', 'editor.action.triggerSuggest', {});
              });
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI, () => {
                useWorkspaceStore.getState().toggleAIDrawer();
              });
              registerMonacoContextMenu(editor, () => sqlMenuActionsRef.current());
              syncStatementGutter();
            }}
            options={{
              ...DEVDOCK_MONACO_BASE_OPTIONS,
              fontSize: settings.editorFontSize,
              fontFamily: settings.editorFontFamily,
              glyphMargin: true,
              lineNumbers: settings.sqlLineNumbers ? 'on' : 'off',
              wordWrap: settings.sqlWordWrap ? 'on' : 'off',
              lineNumbersMinChars: 3,
              padding: { top: 8, bottom: 8 },
              fixedOverflowWidgets: true,
              quickSuggestions: { other: true, comments: false, strings: false },
              quickSuggestionsDelay: 180,
              suggestOnTriggerCharacters: true,
              acceptSuggestionOnEnter: 'smart',
              tabCompletion: 'on',
              wordBasedSuggestions: 'off',
              suggest: {
                showIcons: true,
                preview: true,
                filterGraceful: true,
                snippetsPreventQuickSuggestions: false,
              },
            }}
          />

          {/* Rich table/column DDL hover card with column search */}
          {hoverCard && (
            <SQLHoverCard
              target={hoverCard}
              editorFontSize={settings.editorFontSize}
              editorFontFamily={settings.editorFontFamily}
              onMouseEnter={() => {
                hoverInsideCardRef.current = true;
                if (hoverCloseTimerRef.current !== null) {
                  window.clearTimeout(hoverCloseTimerRef.current);
                  hoverCloseTimerRef.current = null;
                }
              }}
              onMouseLeave={() => {
                hoverInsideCardRef.current = false;
                scheduleHoverClose();
              }}
              onSearchFocusChange={(focused) => {
                hoverSearchFocusedRef.current = focused;
                if (!focused && !hoverInsideCardRef.current) {
                  scheduleHoverClose();
                }
              }}
              onClose={closeHoverCard}
              onCopyDDL={(ddl, tbl) => copyText(ddl, `已复制 ${tbl} 建表 DDL`)}
              onPinPeek={handlePinPeek}
            />
          )}
        </div>
        )}

        {/* Draggable splitter handle between Editor and Results */}
        {!resultCollapsed && !editorCollapsed && (
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖拽调整编辑器高度"
            title="上下拖拽调整编辑器高度（双击恢复默认）"
            onPointerDown={(e) => {
              if (isTableMode) setPreviewExpanded(true);
              handleResizeStart(e);
            }}
            onDoubleClick={handleResetEditorHeight}
            className={`group relative flex h-1.5 shrink-0 cursor-row-resize touch-none items-center justify-center overflow-hidden border-t border-[var(--border-subtle)] transition-colors ${
              resizingEditor
                ? 'bg-[var(--accent)]/20'
                : 'bg-[var(--bg-canvas)] hover:bg-[var(--accent)]/12'
            }`}
          >
            {showRunningSpinner && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden"
              >
                <div className="devdock-laser-beam" />
              </div>
            )}
            <span
              className={`h-0.5 w-10 rounded-full transition-colors ${
                resizingEditor
                  ? 'bg-[var(--accent)]'
                  : 'bg-[var(--border-strong)] group-hover:bg-[var(--accent)]'
              }`}
            />
          </div>
        )}

        {/* Result header tabs + quick row filter */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1 min-h-8 shrink-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
            <button
              type="button"
              onClick={() => {
                setResultTab('data');
                setResultCollapsed(false);
              }}
              className={`relative inline-flex h-6 shrink-0 items-center whitespace-nowrap border-b-2 px-1 text-xs font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:bg-[var(--bg-hover)] ${
                resultTab === 'data'
                  ? 'border-[var(--accent)] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              查询结果
              {execResult?.is_query && (
                <span className="ml-1.5 font-mono-code text-[11px] font-normal text-[var(--text-muted)] tabular-nums">
                  {resultFilter.trim()
                    ? `${processedRows.length}/${execResult.rows.length}`
                    : `${execResult.rows.length}${execResult.truncated ? '+' : ''}`}
                </span>
              )}
            </button>
            {execResult?.is_query && !resultCollapsed && resultTab === 'data' && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="shrink-0 whitespace-nowrap rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
                  {execResult.columns.length} 列
                </span>
                {typeof currentExec?.totalRows === 'number' ? (
                  <button
                    type="button"
                    disabled={countingTotalTabId === activeViewId}
                    onClick={() => void handleCountTotalRows()}
                    title="点击重新统计当前查询总行数"
                    className="inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-2 font-mono-code text-[10.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer transition-colors tabular-nums"
                  >
                    {countingTotalTabId === activeViewId ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : null}
                    <span>共 {currentExec.totalRows.toLocaleString()} 行</span>
                  </button>
                ) : countInfo &&
                  (execResult.truncated ||
                    (!isTableMode && countInfo.hasExplicitLimit) ||
                    (isTableMode && execResult.rows.length >= 100)) ? (
                  <button
                    type="button"
                    disabled={countingTotalTabId === activeViewId}
                    onClick={() => void handleCountTotalRows()}
                    title="去掉 LIMIT 上限，统计本次查询实际匹配的总行数"
                    className="inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-60 cursor-pointer transition-colors"
                  >
                    {countingTotalTabId === activeViewId ? (
                      <>
                        <Loader2 className="h-2.5 w-2.5 animate-spin text-[var(--accent)]" />
                        <span>统计中...</span>
                      </>
                    ) : (
                      <span>统计总行数</span>
                    )}
                  </button>
                ) : (
                  <span className="shrink-0 whitespace-nowrap font-mono-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
                    共 {execResult.rows.length.toLocaleString()} 行
                  </span>
                )}
                {resultTableComment && (
                  <span
                    title={`表注释：${resultTableComment}`}
                    className="hidden md:inline-block max-w-[200px] truncate rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
                  >
                    {resultTableComment}
                  </span>
                )}
              </div>
            )}
            {activeTableName && (
              <button
                type="button"
                title={`查看 ${activeTableName} 表结构与建表 DDL`}
                onClick={() => {
                  setResultTab('schema');
                  setResultCollapsed(false);
                  void ensureActiveTableSchema();
                }}
                className={`relative inline-flex h-6 shrink-0 items-center whitespace-nowrap border-b-2 px-1 text-xs font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:bg-[var(--bg-hover)] ${
                  resultTab === 'schema'
                    ? 'border-[var(--accent)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                表结构 / DDL
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {isTableMode && subTabs.length === 0 && (
              <button
                type="button"
                onClick={() => createNewQuerySubTab('')}
                title="新建查询页签（独立草稿，互不覆盖）"
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent)]/20 cursor-pointer transition-colors"
              >
                <Plus className="h-3 w-3" />
                <span>新建查询</span>
              </button>
            )}

            {isTableMode && (
              <button
                type="button"
                disabled={running || loadingSchema}
                onClick={() => {
                  if (resultTab === 'schema' && activeTableName) {
                    void ensureActiveTableSchema(activeTableName, activeTableDB, true);
                    return;
                  }
                  void runSQL(getActiveQuery());
                }}
                title={resultTab === 'schema' ? '刷新表结构与 DDL' : '刷新当前表数据'}
                aria-label={resultTab === 'schema' ? '刷新表结构与 DDL' : '刷新当前表数据'}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer transition-colors"
              >
                <RefreshCw
                  className={`h-3 w-3 ${running || loadingSchema ? 'animate-spin' : ''}`}
                />
              </button>
            )}

            {!resultCollapsed && resultTab === 'data' && execResult?.is_query && (
              exportingFull && fullExportProgress ? (
                <div className="inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 text-[11px] text-[var(--accent)]">
                  <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                  <span className="tabular-nums font-medium">
                    {fullExportProgress.phase === 'streaming' &&
                    fullExportProgress.expectedRows &&
                    fullExportProgress.expectedRows > 0
                      ? `导出中 ${Math.min(99, Math.max(1, Math.round((fullExportProgress.rowCount / fullExportProgress.expectedRows) * 100)))}%`
                      : fullExportProgress.rowCount > 0
                        ? `已写 ${fullExportProgress.rowCount.toLocaleString()} 行`
                        : `导出中 ${(fullExportProgress.elapsedMs / 1000).toFixed(0)}s`}
                  </span>
                  <button
                    type="button"
                    onClick={handleCancelFullExport}
                    title="取消本次全量导出并断开后台数据库查询"
                    className="ml-0.5 inline-flex h-4 shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 text-[10px] font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer transition-colors"
                  >
                    <X className="h-2.5 w-2.5" />
                    <span>取消</span>
                  </button>
                </div>
              ) : (
                <div ref={exportMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    disabled={exportingCurrent}
                    onClick={toggleExportMenu}
                    title={
                      execResult.truncated
                        ? '结果已被展示上限截断，点击可选择「导出全部结果（后端流式 CSV）」'
                        : '导出 CSV（支持当前结果或后端流式全量导出）'
                    }
                    className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] cursor-pointer disabled:opacity-60 transition-colors ${
                      exportMenuOpen
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : execResult.truncated
                          ? 'border-[var(--warning)]/50 bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {exportingCurrent ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" />
                    ) : (
                      <Download className="h-3 w-3 shrink-0" />
                    )}
                    <span>{exportingCurrent ? '导出中...' : '导出 CSV'}</span>
                    <ChevronDown className={`h-3 w-3 shrink-0 opacity-70 transition-transform ${exportMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {exportMenuOpen && (
                    <div
                      style={
                        exportMenuPos
                          ? { position: 'fixed', top: `${exportMenuPos.top}px`, left: `${exportMenuPos.left}px` }
                          : undefined
                      }
                      className={`devdock-glass devdock-pop z-[65] w-[312px] overflow-hidden rounded-xl border border-[var(--border-strong)] p-1.5 text-left shadow-lg ${
                        exportMenuPos ? '' : 'absolute right-0 top-full mt-1.5'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void handleExportCSV()}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                      >
                        <Download className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-primary)]">
                            <span>导出当前结果</span>
                            <span className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums">
                              {processedRows.length.toLocaleString()} 行
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                            {resultFilter.trim()
                              ? '按当前筛选条件立即下载（含 UTF-8 BOM）'
                              : '基于当前界面结果立即下载（含 UTF-8 BOM）'}
                          </div>
                        </div>
                      </button>

                      {fullExportTarget && (
                        <>
                          <div className="my-1 border-t border-[var(--border-subtle)]" />
                          <button
                            type="button"
                            onClick={() => void handleExportFullCSV(500000)}
                            className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[var(--accent-soft)] cursor-pointer transition-colors"
                          >
                            <Database className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-primary)]">
                                <span>
                                  {fullExportTarget.isWholeTable ? '导出整张表' : '导出全部结果'}
                                </span>
                                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-medium text-[var(--accent)]">
                                  突破 1 万行
                                </span>
                              </div>
                              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                {currentExec?.totalRows != null
                                  ? `后端流式直出 · 约 ${currentExec.totalRows.toLocaleString()} 行（上限 50 万行）`
                                  : '后端独立连接流式写盘 · 上限 50 万行 · 不占界面内存'}
                              </div>
                            </div>
                          </button>

                          {currentExec?.totalRows != null && currentExec.totalRows > 500000 && (
                            <button
                              type="button"
                              onClick={() => void handleExportFullCSV(1000000)}
                              className="mt-0.5 flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[var(--warning-soft)] cursor-pointer transition-colors"
                            >
                              <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-primary)]">
                                  <span>高上限全量导出</span>
                                  <span className="font-mono-code text-[10px] text-[var(--warning)]">
                                    上限 100 万行
                                  </span>
                                </div>
                                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                  总行数超过 50 万，可尝试拉高单次流式导出上限
                                </div>
                              </div>
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            )}

            {!resultCollapsed && resultTab === 'data' && execResult?.is_query && execResult.rows.length > 0 && (
              <div className="flex h-6 w-36 lg:w-44 min-w-[110px] items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 focus-within:border-[var(--accent)] transition-colors">
                <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={resultFilter}
                  onChange={(e) => setResultFilter(e.target.value)}
                  placeholder="在结果中快速筛选..."
                  className="w-full min-w-0 bg-transparent text-[11px] outline-none placeholder:text-[var(--text-muted)]"
                />
                {resultFilter && (
                  <button
                    type="button"
                    onClick={() => setResultFilter('')}
                    className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            {execResult && (
              <div className="flex shrink-0 items-center gap-2 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                <span className="whitespace-nowrap">{execResult.duration_ms} ms</span>
                {execResult.truncated && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!exportingFull) {
                        setResultCollapsed(false);
                        setResultTab('data');
                        openExportMenuAnchored();
                      }
                    }}
                    title={`当前结果仅预览前 ${lastLimit} 行；点击可选择「导出全部结果（后端流式 CSV）」突破 1 万行限制`}
                    className="shrink-0 whitespace-nowrap rounded bg-[var(--warning-soft)] px-1.5 py-px font-sans text-[11px] text-[var(--warning)] hover:ring-1 hover:ring-[var(--warning)]/50 cursor-pointer transition-all"
                  >
                    已截断 {lastLimit} 行 · 导出全部
                  </button>
                )}
              </div>
            )}

            {!isTableMode && (
              <button
                type="button"
                onClick={() => setResultCollapsed((v) => !v)}
                title={resultCollapsed ? '展开结果区' : '收起结果区以全屏编辑 SQL'}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                {resultCollapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </div>

        {/* Live streaming full CSV export progress bar banner */}
        {fullExportProgress && (() => {
          const isDone = fullExportProgress.status === 'done';
          const isTruncatedDone = isDone && fullExportProgress.truncated;
          const phase = fullExportProgress.phase;
          const hasTarget =
            !isDone &&
            phase === 'streaming' &&
            fullExportProgress.expectedRows !== null &&
            fullExportProgress.expectedRows > 0;
          const percent = isDone
            ? 100
            : phase === 'finalizing'
              ? 99
              : hasTarget
                ? Math.min(
                    99,
                    Math.max(
                      2,
                      Math.round(
                        (fullExportProgress.rowCount / (fullExportProgress.expectedRows || 1)) * 100
                      )
                    )
                  )
                : null;

          const stageLabel = isDone
            ? isTruncatedDone
              ? `已导出前 ${fullExportProgress.rowCount.toLocaleString()} 行（达单次上限）`
              : '全量导出完成，已触发下载'
            : phase === 'connecting'
              ? '正在建立独立导出连接...'
              : phase === 'renewing'
                ? '正在自动续期 JumpServer 连接令牌...'
                : phase === 'querying'
                  ? '正在执行查询，等待数据库返回结果流...'
                  : phase === 'finalizing'
                    ? '正在刷新缓冲并准备下载文件...'
                    : '正在流式写入 CSV';

          const elapsedText =
            fullExportProgress.elapsedMs >= 1000
              ? `${(fullExportProgress.elapsedMs / 1000).toFixed(1)}s`
              : `${Math.max(0, Math.round(fullExportProgress.elapsedMs))}ms`;

          const targetPrefix =
            fullExportProgress.targetKind === 'limit'
              ? '≤'
              : fullExportProgress.targetKind === 'estimated'
                ? '约 '
                : '';

          return (
            <div
              role="status"
              aria-live="polite"
              className={`shrink-0 border-b px-3.5 py-2 transition-colors ${
                isDone
                  ? isTruncatedDone
                    ? 'border-[var(--warning)]/30 bg-[var(--warning-soft)]/55'
                    : 'border-[var(--success)]/30 bg-[var(--success-soft)]/55'
                  : 'border-[var(--accent)]/25 bg-[var(--bg-panel)]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px]">
                <div className="flex min-w-0 items-center gap-2">
                  {isDone ? (
                    isTruncatedDone ? (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                    )
                  ) : (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  )}
                  <span
                    className={`font-medium shrink-0 ${
                      isDone
                        ? isTruncatedDone
                          ? 'text-[var(--warning)]'
                          : 'text-[var(--success)]'
                        : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {stageLabel}
                  </span>
                  <span
                    title={fullExportProgress.filename}
                    className="hidden sm:inline-block max-w-[240px] truncate rounded bg-[var(--bg-canvas)] px-1.5 py-px font-mono-code text-[10.5px] text-[var(--text-muted)]"
                  >
                    {fullExportProgress.filename}
                  </span>
                </div>

                <div className="flex items-center gap-2.5 font-mono-code text-[11px] tabular-nums">
                  {isDone ? (
                    <span className="text-[var(--text-secondary)]">
                      共 {fullExportProgress.rowCount.toLocaleString()} 行
                    </span>
                  ) : hasTarget && fullExportProgress.expectedRows ? (
                    <span className="font-medium text-[var(--accent)]">
                      {fullExportProgress.rowCount.toLocaleString()} / {targetPrefix}
                      {fullExportProgress.expectedRows.toLocaleString()} 行
                      {percent !== null ? ` (${percent}%)` : ''}
                    </span>
                  ) : fullExportProgress.rowCount > 0 || phase === 'streaming' || phase === 'finalizing' ? (
                    <span className="font-medium text-[var(--accent)]">
                      已写入 {fullExportProgress.rowCount.toLocaleString()} 行
                      <span className="ml-1 font-normal text-[var(--text-muted)]">
                        (上限 {fullExportProgress.maxRows.toLocaleString()})
                      </span>
                    </span>
                  ) : null}

                  {fullExportProgress.bytes > 0 && (
                    <span className="text-[var(--text-secondary)]">
                      {formatExportBytes(fullExportProgress.bytes)}
                    </span>
                  )}

                  {!isDone && phase === 'streaming' && fullExportProgress.rowsPerSec > 0 && (
                    <span className="hidden md:inline text-[var(--text-muted)]">
                      {fullExportProgress.rowsPerSec.toLocaleString()} 行/秒
                    </span>
                  )}

                  <span className="text-[var(--text-muted)]">{elapsedText}</span>

                  {isDone ? (
                    <button
                      type="button"
                      onClick={handleDismissExportBanner}
                      title="关闭提示"
                      aria-label="关闭导出完成提示"
                      className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCancelFullExport}
                      title="取消本次全量导出并立即释放后台数据库连接"
                      className="inline-flex h-5 items-center gap-0.5 rounded border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-1.5 font-sans text-[10.5px] font-medium text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white cursor-pointer transition-colors"
                    >
                      <X className="h-2.5 w-2.5" />
                      <span>取消导出</span>
                    </button>
                  )}
                </div>
              </div>

              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent ?? undefined}
                aria-label="CSV 全量导出进度"
                className="relative mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-1 ring-inset ring-[var(--border-subtle)]"
              >
                {percent !== null ? (
                  <div
                    className={`relative h-full overflow-hidden rounded-full transition-[width] duration-150 ease-out ${
                      isDone
                        ? isTruncatedDone
                          ? 'bg-[var(--warning)]'
                          : 'bg-[var(--success)]'
                        : 'bg-[var(--accent)]'
                    }`}
                    style={{ width: `${percent}%` }}
                  >
                    {!isDone && <div className="devdock-progress-shimmer" />}
                  </div>
                ) : (
                  <div className="devdock-progress-indeterminate" />
                )}
              </div>
            </div>
          );
        })()}

        {/* Error banner */}
        {!resultCollapsed && execError && (
          <div className="flex items-start justify-between gap-2 border-b border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3.5 py-2 text-xs text-[var(--danger)]">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span className="font-mono-code break-all">{execError}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                openAIDrawer({
                  task: 'sql_fix',
                  context: sqlAIContext,
                  prompt: `执行以下 SQL 时报错：\n${execError}\n\n请结合当前数据库表结构定位错误原因，并给出修复后的完整 SQL。`,
                  autoSend: true,
                })
              }
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-[var(--danger)]/40 bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
            >
              <Sparkles className="h-3 w-3 text-[var(--accent)]" />
              AI 诊断修复
            </button>
          </div>
        )}

        {/* Result viewport */}
        {!resultCollapsed && (
        <div
          ref={resultGridRef}
          tabIndex={-1}
          onScroll={syncResultRowWindow}
          onKeyDown={(e) => {
            if (resultTab !== 'data' || !execResult?.is_query) return;
            const mod = e.metaKey || e.ctrlKey;
            if (!mod || e.altKey || e.shiftKey) return;
            const key = e.key.toLowerCase();
            if (key === 'c') {
              if (window.getSelection()?.toString()) return;
              if (copySelectionByShortcut()) {
                e.preventDefault();
                e.stopPropagation();
              }
            } else if (key === 'a' && processedRows.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              lastSelectTargetRef.current = 'row';
              setSelectedRows(processedRows.map((item) => item.originalIdx));
              setRowAnchorDisplayIdx(0);
            }
          }}
          className="flex-1 min-h-0 overflow-auto bg-[var(--bg-canvas)] outline-none"
        >
          {resultTab === 'schema' ? (
            loadingSchema && (!tableSchema || tableSchema.table !== activeTableName) ? (
              <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                正在加载 {activeTableName} 表结构与 DDL...
              </div>
            ) : tableSchema ? (
              <div className="p-4 space-y-4">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                      <th className="py-1.5 px-2">字段名</th>
                      <th className="py-1.5 px-2">类型</th>
                      <th className="py-1.5 px-2">主键</th>
                      <th className="py-1.5 px-2">可空</th>
                      <th className="py-1.5 px-2">默认值</th>
                      <th className="py-1.5 px-2">备注</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code">
                    {tableSchema.columns.map((c) => (
                      <tr key={c.name} className="hover:bg-[var(--bg-hover)]/50">
                        <td className="py-1.5 px-2 font-medium text-[var(--text-primary)]">
                          {c.name}
                        </td>
                        <td className="py-1.5 px-2 text-[var(--accent)]">{c.data_type}</td>
                        <td className="py-1.5 px-2">{c.primary_key ? 'PK' : '-'}</td>
                        <td className="py-1.5 px-2">{c.nullable ? 'YES' : 'NOT NULL'}</td>
                        <td className="py-1.5 px-2 text-[var(--text-muted)]">
                          {c.default_val || '-'}
                        </td>
                        <td className="py-1.5 px-2 font-sans text-[var(--text-muted)]">
                          {c.comment || '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {tableSchema.ddl && (() => {
                  const isSchemaView =
                    tableSchema.type === 'VIEW' ||
                    tables.find((t) => t.name === tableSchema.table)?.type === 'VIEW' ||
                    /^\s*CREATE\b[\s\S]*?\bVIEW\b/i.test(tableSchema.ddl);
                  const displayDDL = isSchemaView
                    ? buildEditableViewSQL(
                        tableSchema.ddl,
                        tableSchema.table,
                        tableSchema.columns
                      )
                    : tableSchema.ddl;
                  return (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                        <span>{isSchemaView ? '视图定义 SQL (VIEW)' : '建表 DDL'}</span>
                        <div className="flex items-center gap-1.5">
                          {isSchemaView && (
                            <button
                              type="button"
                              onClick={() => void handleOpenViewSQL(tableSchema.table)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]/55 cursor-pointer"
                            >
                              <FileCode2 className="h-2.5 w-2.5" />
                              在编辑器中查看 / 编辑
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              copyText(
                                displayDDL,
                                isSchemaView ? '已复制视图定义 SQL' : '已复制建表 DDL'
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <Copy className="h-2.5 w-2.5" />
                            {isSchemaView ? '复制 SQL' : '复制 DDL'}
                          </button>
                        </div>
                      </div>
                      <pre
                        className={`rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs overflow-auto ${
                          isSchemaView ? 'whitespace-pre-wrap break-words' : ''
                        }`}
                      >
                        {displayDDL}
                      </pre>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                点击左侧表或视图右侧的图标（或右键菜单）可查看字段结构与 DDL
              </div>
            )
          ) : !execResult ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-[var(--text-muted)]">
              <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
                <span className="inline-flex items-center gap-1.5">
                  <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-secondary)]">
                    {formatShortcut('Enter')}
                  </kbd>
                  <span>执行 SQL（框选仅运行选中）</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-secondary)]">
                    {IS_MAC ? '⌥/' : 'Alt+/'}
                  </kbd>
                  <span>字段与表名补全</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-secondary)]">
                    {formatShortcut('S')}
                  </kbd>
                  <span>保存脚本 · 点击左侧表打开独立预览</span>
                </span>
              </div>
            </div>
          ) : !execResult.is_query ? (
            <div className="p-6 text-xs text-[var(--success)]">
              {execResult.statement_count && execResult.statement_count > 1 ? (
                <>
                  批量执行成功，共执行{' '}
                  <span className="font-mono-code font-semibold">{execResult.statement_count}</span>{' '}
                  条语句，累计影响行数：
                </>
              ) : (
                <>语句执行成功，影响行数：</>
              )}
              <span className="font-mono-code font-semibold">{execResult.affected_rows}</span>
              （耗时 {execResult.duration_ms}ms）
            </div>
          ) : (
            resultTableNode
          )}
        </div>
        )}

        {/* Cross-module Cell & Row Inspector Bar (grouped cleanly, optional inline expansion) */}
        {selectedCell && execResult?.is_query && execResult.rows[selectedCell.rowIdx] && (() => {
          const rawVal = execResult.rows[selectedCell.rowIdx][selectedCell.col];
          const fullStr = rawVal === null || rawVal === undefined ? 'NULL' : String(rawVal);
          const { isJSON, formatted } = tryFormatJSON(fullStr);
          const shownText = isJSON && cellViewMode === 'pretty' ? formatted : fullStr;
          const showExpandToggle = fullStr.length > 48 || fullStr.includes('\n') || isJSON;
          return (
            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-xs">
              {cellInspectorExpanded && (
                <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 text-[var(--text-muted)]">
                      <span className="font-mono-code">
                        第 {selectedCell.rowIdx + 1} 行 · {fullStr.length} 字符
                      </span>
                      {isJSON && (
                        <div className="flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
                          <button
                            type="button"
                            onClick={() => setCellViewMode('pretty')}
                            className={`rounded px-1.5 py-0.5 cursor-pointer ${
                              cellViewMode === 'pretty'
                                ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                : 'text-[var(--text-muted)]'
                            }`}
                          >
                            美化 JSON
                          </button>
                          <button
                            type="button"
                            onClick={() => setCellViewMode('raw')}
                            className={`rounded px-1.5 py-0.5 cursor-pointer ${
                              cellViewMode === 'raw'
                                ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                : 'text-[var(--text-muted)]'
                            }`}
                          >
                            原始文本
                          </button>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setCellInspectorExpanded(false)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      收起
                    </button>
                  </div>
                  <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all font-mono-code text-xs leading-relaxed text-[var(--text-primary)] select-text">
                    {renderHighlightedText(shownText, resultFilter)}
                  </pre>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    title="点击复制字段名"
                    onClick={() => copyText(selectedCell.col, `已复制字段名：${selectedCell.col}`)}
                    className="rounded-md bg-[var(--bg-panel)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono-code text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)]/40 shrink-0 cursor-pointer"
                  >
                    {selectedCell.col}
                  </button>
                  {selectedRows.length > 1 && (
                    <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] shrink-0 tabular-nums">
                      已选 {selectedRows.length} 行
                    </span>
                  )}
                  <span className="truncate font-mono-code text-[11px] text-[var(--text-secondary)]">
                    {renderHighlightedText(selectedCell.value, resultFilter)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1 shrink-0">
                  {(showExpandToggle || cellInspectorExpanded) && (
                    <button
                      type="button"
                      onClick={() => toggleCellInspectorExpand(rawVal)}
                      className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer"
                    >
                      <Maximize2 className="h-3 w-3" />
                      {cellInspectorExpanded ? '收起内容' : '完整内容'}
                    </button>
                  )}
                  <button
                    type="button"
                    title={`复制单元格值 (${formatShortcut('C')})`}
                    onClick={() =>
                      copyText(cellInspectorExpanded ? shownText : selectedCell.value, '已复制单元格值')
                    }
                    className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Copy className="h-3 w-3" />
                    复制值
                    <span className="ml-0.5 text-[11px] text-[var(--text-muted)]">
                      {formatShortcut('C')}
                    </span>
                  </button>
                  <span className="mx-0.5 h-3.5 w-px bg-[var(--border-strong)]" />
                  <button
                    type="button"
                    onClick={() =>
                      copyRowAsJSON(execResult.rows[selectedCell.rowIdx], selectedCell.rowIdx)
                    }
                    className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    整行 JSON
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      copyRowAsTSV(execResult.rows[selectedCell.rowIdx], selectedCell.rowIdx)
                    }
                    className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    整行 TSV
                  </button>
                  <span className="mx-0.5 h-3.5 w-px bg-[var(--border-strong)]" />
                  <button
                    type="button"
                    onClick={() => sendToDevTool('json', selectedCell.value, false)}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <Braces className="h-3 w-3" />
                    JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => sendToDevTool('timestamp', selectedCell.value, false)}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Clock className="h-3 w-3" />
                    时间戳
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {/* SQL Execution History Slide-Over Drawer */}
      <SQLHistoryDrawer
        open={historyOpen}
        items={historyList}
        activeDB={activeDB}
        onClose={() => setHistoryOpen(false)}
        onCopy={(sql) => copyText(sql, '已复制历史 SQL')}
        onFillCurrent={(sql) => {
          applyExternalSQL(sql, { preserveUndo: true });
          setHistoryOpen(false);
          editorRef.current?.focus();
        }}
        onOpenNewTab={(sql) => {
          createNewQuerySubTab(sql);
          setHistoryOpen(false);
        }}
        onRunItem={(item) => {
          applyExternalSQL(item.sql, { preserveUndo: true });
          setHistoryOpen(false);
          void runSQL(item.sql);
        }}
        onToggleStar={toggleHistoryStar}
        onClear={clearHistory}
      />

      {/* Left tree Table / View right-click context menu */}
      {tableCtxMenu && (
        <div
          ref={tableCtxRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: tableCtxMenu.x, top: tableCtxMenu.y }}
          className="devdock-glass devdock-pop fixed z-[70] w-48 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
        >
          <button
            type="button"
            onClick={() => {
              const name = tableCtxMenu.name;
              setTableCtxMenu(null);
              handleTableClick(name, false, false);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <SqlTableIcon kind="folder" className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>查看前 100 行</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const name = tableCtxMenu.name;
              setTableCtxMenu(null);
              handleTableClick(name, false, true);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <FilePlus2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>在新查询页签打开</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const name = tableCtxMenu.name;
              setTableCtxMenu(null);
              handleTableClick(name, true);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <FileCode2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{tableCtxMenu.isView ? '查看视图字段 / 定义' : '查看表结构 / DDL'}</span>
          </button>
          {tableCtxMenu.isView && (
            <button
              type="button"
              onClick={() => {
                const name = tableCtxMenu.name;
                setTableCtxMenu(null);
                void handleOpenViewSQL(name);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <FileCode2 className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>在编辑器中查看 / 编辑 SQL</span>
            </button>
          )}
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            type="button"
            onClick={() => {
              const name = tableCtxMenu.name;
              setTableCtxMenu(null);
              copyText(name, `已复制名称：${name}`);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>复制名称</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const name = tableCtxMenu.name;
              setTableCtxMenu(null);
              void handleGenerateTableSQL(name, 'select');
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>生成 SELECT 全字段语句</span>
          </button>
          {!tableCtxMenu.isView && (
            <button
              type="button"
              onClick={() => {
                const name = tableCtxMenu.name;
                setTableCtxMenu(null);
                void handleGenerateTableSQL(name, 'insert');
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <FileCode2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>生成 INSERT 模板</span>
            </button>
          )}
        </div>
      )}

      {/* Sub-tab right-click context menu */}
      {subTabCtxMenu && (
        <div
          ref={subTabCtxRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: subTabCtxMenu.x, top: subTabCtxMenu.y }}
          className="devdock-glass devdock-pop fixed z-[70] w-36 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
        >
          <button
            type="button"
            onClick={() => {
              setSubTabCtxMenu(null);
              createNewQuerySubTab('');
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            新建查询页签
          </button>
          <button
            type="button"
            disabled={subTabs.length <= 1 && !previewTarget}
            onClick={() => {
              const id = subTabCtxMenu.tabId;
              setSubTabCtxMenu(null);
              closeSubTab(id);
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
          >
            关闭当前页签
          </button>
          <button
            type="button"
            disabled={subTabs.length <= 1}
            onClick={() => {
              const id = subTabCtxMenu.tabId;
              setSubTabCtxMenu(null);
              closeOtherSubTabs(id);
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
          >
            关闭其他页签
          </button>
        </div>
      )}

      {/* Result grid right-click context menu */}
      {resultCtxMenu && execResult?.is_query && (
        <div
          ref={resultCtxRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: resultCtxMenu.x, top: resultCtxMenu.y }}
          className="devdock-glass devdock-pop fixed z-[70] w-48 rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
        >
          {selectedRows.length > 1 && (
            <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
              已选中 {selectedRows.length} 行
            </div>
          )}

          <div
            className="relative"
            onMouseEnter={() => setResultSubmenuOpen(true)}
            onMouseLeave={() => setResultSubmenuOpen(false)}
          >
            <button
              type="button"
              onClick={() => setResultSubmenuOpen((v) => !v)}
              className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                resultSubmenuOpen
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <FileCode2
                  className={`h-3.5 w-3.5 ${
                    resultSubmenuOpen ? 'text-white' : 'text-[var(--accent)]'
                  }`}
                />
                <span>复制为 SQL</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5 opacity-80" />
            </button>

            {resultSubmenuOpen && (
              <div
                className={`devdock-glass devdock-pop absolute top-0 w-36 rounded-xl border border-[var(--border-strong)] p-1 text-xs ${
                  resultCtxMenu.submenuSide === 'left'
                    ? 'right-full mr-1'
                    : 'left-full ml-1'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setResultCtxMenu(null);
                    setResultSubmenuOpen(false);
                    copyRowsAsSQL('insert');
                  }}
                  className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left font-mono-code text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  INSERT
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResultCtxMenu(null);
                    setResultSubmenuOpen(false);
                    copyRowsAsSQL('update');
                  }}
                  className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left font-mono-code text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  UPDATE
                </button>
              </div>
            )}
          </div>

          <div className="my-1 border-t border-[var(--border-subtle)]" />

          {resultCtxMenu.col && resultCtxMenu.value !== undefined && (
            <button
              type="button"
              onClick={() => {
                const val = resultCtxMenu.value ?? '';
                setResultCtxMenu(null);
                copyText(val, '已复制单元格值');
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>复制单元格值</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setResultCtxMenu(null);
              copySelectedRowsAsJSON();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Braces className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{selectedRows.length > 1 ? `复制 ${selectedRows.length} 行为 JSON` : '复制为 JSON'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setResultCtxMenu(null);
              copySelectedRowsAsTSV();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Table2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{selectedRows.length > 1 ? `复制 ${selectedRows.length} 行为 TSV` : '复制为 TSV'}</span>
          </button>

          {processedRows.length > 1 && (
            <>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  setSelectedRows(processedRows.map((item) => item.originalIdx));
                  setRowAnchorDisplayIdx(0);
                  setResultCtxMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <span>全选当前结果 ({processedRows.length} 行)</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Save Query Modal */}
      {saveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={handleCreateSavedQuery}
            onClick={(e) => e.stopPropagation()}
            className="devdock-glass devdock-pop w-full max-w-sm rounded-xl border border-[var(--border-strong)] p-4 space-y-3"
          >
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">保存查询</h3>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">查询名称 *</label>
              <input
                autoFocus
                required
                value={saveTitleInput}
                onChange={(e) => setSaveTitleInput(e.target.value)}
                placeholder="例如：过期自动清理 / 处理esID"
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingQuery}
                className="h-7 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {savingQuery ? '保存中...' : '保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      <GuardConfirmDialog
        open={Boolean(pendingGuard)}
        decision={pendingGuard?.decision}
        commandPreview={pendingGuard?.sql || ''}
        loading={running}
        onCancel={() => setPendingGuard(null)}
        onConfirm={() =>
          pendingGuard &&
          runSQL(pendingGuard.sql, true, pendingGuard.tabId, pendingGuard.stmtStartLine)
        }
      />

      <SQLPinnedPeekLayer
        peeks={pinnedPeeks}
        editorFontSize={settings.editorFontSize}
        editorFontFamily={settings.editorFontFamily}
        onFocus={focusPinnedPeek}
        onMove={movePinnedPeek}
        onClose={closePinnedPeek}
        onCopyDDL={(ddl, tbl) => copyText(ddl, `已复制 ${tbl} 建表 DDL`)}
      />
    </div>
  );
};
