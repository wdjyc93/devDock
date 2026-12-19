import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import '@/lib/monaco';
import {
  AlertTriangle,
  Braces,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  Eye,
  FileCode2,
  FileText,
  FunctionSquare,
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
  Zap,
} from 'lucide-react';
import type {
  Connection,
  Environment,
  GuardDecision,
  SQLColumnInfo,
  SQLExecResult,
  SQLRoutineInfo,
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
  setSQLCompletionSchema,
} from './sqlCompletion';

const SYSTEM_DATABASES = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
]);

const MAX_ROW_OPTIONS = [100, 500, 1000, 2000, 5000, 10000];
const MAX_ROWS_STORAGE_KEY = 'devdock.sql.maxRows';
const EDITOR_HEIGHT_STORAGE_KEY = 'devdock.sql.editorHeight';
const DEFAULT_EDITOR_HEIGHT = 240;

function draftStorageKey(connId: string): string {
  return `devdock.sql.draft.${connId}`;
}

function activeDBStorageKey(connId: string): string {
  return `devdock.sql.activeDB.${connId}`;
}

function readSavedDraft(connId: string): string {
  try {
    const saved = localStorage.getItem(draftStorageKey(connId));
    if (saved !== null) return saved;
  } catch {
    // ignore
  }
  return 'SELECT 1 AS ok;';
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

function readSavedMaxRows(): number {
  try {
    const raw = Number(localStorage.getItem(MAX_ROWS_STORAGE_KEY));
    if (MAX_ROW_OPTIONS.includes(raw)) return raw;
  } catch {
    // ignore
  }
  return 100;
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

interface SQLWorkspaceProps {
  connection: Connection;
  env?: Environment;
}

export const SQLWorkspace: React.FC<SQLWorkspaceProps> = ({ connection, env }) => {
  const { theme, settings, pushToast, sendToDevTool, confirmAction } = useWorkspaceStore();

  const [databases, setDatabases] = useState<string[]>([]);
  const [activeDB, setActiveDB] = useState<string>(() =>
    readSavedActiveDB(connection.id, connection.config.database || '')
  );
  const [tables, setTables] = useState<SQLTableInfo[]>([]);
  const [routines, setRoutines] = useState<SQLRoutineInfo[]>([]);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [activeQueryId, setActiveQueryId] = useState<string | null>(null);
  const [activeQueryTitle, setActiveQueryTitle] = useState<string>('');
  const [columnsByTable, setColumnsByTable] = useState<Record<string, SQLColumnInfo[]>>({});
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [tableSchema, setTableSchema] = useState<SQLTableSchema | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [loadingColumns, setLoadingColumns] = useState(false);

  // Tree UI states
  const [treeFilter, setTreeFilter] = useState('');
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

  // Save query modal
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveTitleInput, setSaveTitleInput] = useState('');
  const [savingQuery, setSavingQuery] = useState(false);

  const [sqlText, setSqlText] = useState<string>(() => readSavedDraft(connection.id));
  const [maxRows, setMaxRows] = useState<number>(readSavedMaxRows);
  const [lastLimit, setLastLimit] = useState<number>(readSavedMaxRows);
  const [editorHeight, setEditorHeight] = useState<number>(readSavedEditorHeight);
  const [resizingEditor, setResizingEditor] = useState(false);
  const [resultTab, setResultTab] = useState<'data' | 'schema'>('data');
  const [execResult, setExecResult] = useState<SQLExecResult | null>(null);
  const [execError, setExecError] = useState<string>('');
  const [running, setRunning] = useState(false);
  const [selectedCell, setSelectedCell] = useState<{
    rowIdx: number;
    col: string;
    value: string;
  } | null>(null);

  // Guard confirm state
  const [pendingGuard, setPendingGuard] = useState<{
    decision: GuardDecision;
    sql: string;
  } | null>(null);

  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const rightPaneRef = useRef<HTMLDivElement | null>(null);
  const modelUriRef = useRef<string>('');
  const editorPath = useMemo(
    () => `inmemory://devdock/sql/${connection.id}/${Math.random().toString(36).slice(2, 8)}.sql`,
    [connection.id]
  );
  const activeDBRef = useRef<string>(activeDB);
  activeDBRef.current = activeDB;
  const schemaReqSeqRef = useRef(0);
  const inflightTableColsRef = useRef<Map<string, Promise<SQLColumnInfo[]>>>(new Map());

  const fetchTableColumns = useCallback(
    async (tableName: string): Promise<SQLColumnInfo[]> => {
      const db = activeDBRef.current;
      if (!db || !tableName) return [];
      const cacheKey = `${db}::${tableName}`;
      const existing = inflightTableColsRef.current.get(cacheKey);
      if (existing) return existing;

      const req = api
        .sqlSchema(connection.id, db, tableName)
        .then((schema) => {
          const cols = schema.columns || [];
          if (activeDBRef.current === db) {
            setColumnsByTable((prev) =>
              prev[tableName]?.length ? prev : { ...prev, [tableName]: cols }
            );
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
  });
  latestSchemaRef.current = {
    activeDB,
    databases,
    tables,
    columnsByTable,
    fetchTableColumns,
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
        setLoadingColumns(false);
        return;
      }

      // 1. Load table/view list and routines immediately
      const [tblRes, rtnRes] = await Promise.all([
        api.sqlTables(connection.id, db),
        api.sqlRoutines(connection.id, db).catch(() => ({ routines: [] as SQLRoutineInfo[] })),
      ]);
      if (schemaReqSeqRef.current !== reqSeq) return;
      setTables(tblRes.tables);
      setRoutines(rtnRes.routines || []);
      setColumnsByTable({});

      // 2. Load full-database columns in background without blocking the UI
      setLoadingColumns(true);
      api
        .sqlColumns(connection.id, db)
        .then((colRes) => {
          if (schemaReqSeqRef.current !== reqSeq) return;
          setColumnsByTable((prev) => ({ ...prev, ...(colRes.columns || {}) }));
        })
        .catch(() => {})
        .finally(() => {
          if (schemaReqSeqRef.current === reqSeq) {
            setLoadingColumns(false);
          }
        });
    },
    [connection.id]
  );

  const loadMetadata = useCallback(async () => {
    setLoadingMeta(true);
    setExecError('');
    try {
      const [dbRes] = await Promise.all([api.sqlDatabases(connection.id), loadSavedQueries()]);
      setDatabases(dbRes.databases);
      const current = activeDBRef.current;
      const preferred =
        (current && dbRes.databases.includes(current) && current) ||
        (connection.config.database &&
          dbRes.databases.includes(connection.config.database) &&
          connection.config.database) ||
        dbRes.databases.find((d) => !SYSTEM_DATABASES.has(d.toLowerCase())) ||
        dbRes.databases[0] ||
        '';
      setActiveDB(preferred);
      await loadDBSchema(preferred);
    } catch (e) {
      setExecError((e as Error).message);
    } finally {
      setLoadingMeta(false);
    }
  }, [connection.id, connection.config.database, loadDBSchema, loadSavedQueries]);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  // Persist SQL draft and selected database per connection so closing tabs or refreshing won't lose work
  useEffect(() => {
    try {
      localStorage.setItem(draftStorageKey(connection.id), sqlText);
    } catch {
      // ignore
    }
  }, [connection.id, sqlText]);

  useEffect(() => {
    if (!activeDB) return;
    try {
      localStorage.setItem(activeDBStorageKey(connection.id), activeDB);
    } catch {
      // ignore
    }
  }, [connection.id, activeDB]);

  // Keep Monaco autocomplete provider synchronized with latest DB / table / column metadata
  useEffect(() => {
    if (!modelUriRef.current) return;
    setSQLCompletionSchema(modelUriRef.current, {
      activeDB,
      databases,
      tables,
      columnsByTable,
      fetchTableColumns,
    });
  }, [activeDB, databases, tables, columnsByTable, fetchTableColumns]);

  useEffect(() => {
    return () => {
      if (modelUriRef.current) {
        clearSQLCompletionSchema(modelUriRef.current);
      }
    };
  }, []);

  const sortedDatabases = useMemo(() => {
    const biz = databases.filter((d) => !SYSTEM_DATABASES.has(d.toLowerCase()));
    const sys = databases.filter((d) => SYSTEM_DATABASES.has(d.toLowerCase()));
    return [...biz, ...sys];
  }, [databases]);

  const totalColumnsCount = useMemo(
    () => Object.values(columnsByTable).reduce((sum, cols) => sum + cols.length, 0),
    [columnsByTable]
  );

  // Split & filter objects for the Navicat-style tree
  const normalizedFilter = treeFilter.trim().toLowerCase();
  const tableItems = useMemo(
    () =>
      tables.filter(
        (t) =>
          t.type !== 'VIEW' && (!normalizedFilter || t.name.toLowerCase().includes(normalizedFilter))
      ),
    [tables, normalizedFilter]
  );
  const viewItems = useMemo(
    () =>
      tables.filter(
        (t) =>
          t.type === 'VIEW' && (!normalizedFilter || t.name.toLowerCase().includes(normalizedFilter))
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

  const handleSelectDB = async (db: string) => {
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

  const runSQL = useCallback(
    async (sqlToRun: string, confirmed = false) => {
      const trimmed = sqlToRun.trim();
      if (!trimmed) return;
      setRunning(true);
      setExecError('');
      try {
        setLastLimit(maxRows);
        const res = await api.sqlExecute(connection.id, {
          database: activeDB,
          sql: trimmed,
          confirmed,
          limit: maxRows,
        });
        setExecResult(res);
        setResultTab('data');
        setSelectedCell(null);
        setPendingGuard(null);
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
          setPendingGuard({ decision: err.guard, sql: trimmed });
        } else if (err instanceof ApiError && err.status === 403 && err.guard) {
          setExecError(err.message);
          pushToast({ kind: 'warning', title: '只读护栏已拦截', detail: err.message });
        } else {
          setExecError((err as Error).message);
        }
      } finally {
        setRunning(false);
      }
    },
    [connection.id, activeDB, maxRows, loadDBSchema, pushToast]
  );

  const handleTableClick = async (tableName: string, viewSchema = false) => {
    setSelectedTable(tableName);
    if (viewSchema) {
      try {
        const schema = await api.sqlSchema(connection.id, activeDB, tableName);
        setTableSchema(schema);
        setColumnsByTable((prev) => ({ ...prev, [tableName]: schema.columns }));
        setResultTab('schema');
      } catch (e) {
        pushToast({ kind: 'error', title: '获取表结构失败', detail: (e as Error).message });
      }
      return;
    }
    const q = `SELECT * FROM \`${tableName}\` LIMIT 100;`;
    setActiveQueryId(null);
    setActiveQueryTitle('');
    setSqlText(q);
    runSQL(q);
    api
      .sqlSchema(connection.id, activeDB, tableName)
      .then((schema) => {
        setTableSchema(schema);
        setColumnsByTable((prev) => ({ ...prev, [tableName]: schema.columns }));
      })
      .catch(() => {});
  };

  const handleRoutineClick = (r: SQLRoutineInfo) => {
    setActiveQueryId(null);
    setActiveQueryTitle('');
    const stmt = `SHOW CREATE ${r.type} \`${r.name}\`;`;
    setSqlText(stmt);
    runSQL(stmt);
  };

  const handleOpenSavedQuery = (q: SavedQuery) => {
    setActiveQueryId(q.id);
    setActiveQueryTitle(q.title);
    setSqlText(q.content);
    editorRef.current?.focus();
  };

  const handleSaveButtonClick = async () => {
    if (activeQueryId && activeQueryTitle) {
      setSavingQuery(true);
      try {
        const updated = await api.updateQuery(activeQueryId, {
          title: activeQueryTitle,
          content: sqlText,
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
    setSaveTitleInput(selectedTable ? `查询 ${selectedTable}` : '');
    setSaveModalOpen(true);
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
        kind: 'sql',
        content: sqlText,
      });
      setSavedQueries((prev) => [created, ...prev]);
      setActiveQueryId(created.id);
      setActiveQueryTitle(created.title);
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
      if (activeQueryId === q.id) {
        setActiveQueryId(null);
        setActiveQueryTitle('');
      }
      pushToast({ kind: 'info', title: `已删除查询：${q.title}` });
    } catch (e) {
      pushToast({ kind: 'error', title: '删除失败', detail: (e as Error).message });
    }
  };

  const getActiveQuery = useCallback(() => {
    const ed = editorRef.current;
    if (ed) {
      const sel = ed.getSelection();
      const model = ed.getModel();
      if (sel && model && !sel.isEmpty()) {
        const text = model.getValueInRange(sel);
        if (text && text.trim()) return text.trim();
      }
      if (model) {
        return model.getValue();
      }
    }
    return sqlText;
  }, [sqlText]);

  const runActiveQueryRef = useRef<() => void>(() => {});
  runActiveQueryRef.current = () => {
    runSQL(getActiveQuery());
  };

  const triggerAutocomplete = () => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.focus();
    ed.trigger('toolbar', 'editor.action.triggerSuggest', {});
  };

  const handleBeautifySQL = () => {
    setSqlText((prev) => formatSQL(prev));
    editorRef.current?.focus();
  };

  const handleExplain = () => {
    const q = getActiveQuery();
    runSQL('EXPLAIN ' + q);
  };

  const copyText = (text: string, title: string) => {
    navigator.clipboard
      .writeText(text)
      .then(() => pushToast({ kind: 'info', title }))
      .catch(() => pushToast({ kind: 'error', title: '复制失败，请检查浏览器剪贴板权限' }));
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

  const handleExport = (fmt: 'csv' | 'json') => {
    if (!execResult || !execResult.is_query) return;
    let content = '';
    let mime = 'text/plain;charset=utf-8';
    if (fmt === 'json') {
      content = JSON.stringify(execResult.rows, null, 2);
      mime = 'application/json;charset=utf-8';
    } else {
      const header = execResult.columns.join(',');
      const body = execResult.rows
        .map((row) =>
          execResult.columns
            .map((c) => {
              const v = row[c];
              if (v === null || v === undefined) return '';
              const s = String(v).replace(/"/g, '""');
              return /[",\n]/.test(s) ? `"${s}"` : s;
            })
            .join(',')
        )
        .join('\n');
      content = header + '\n' + body;
      mime = 'text/csv;charset=utf-8';
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedTable || 'query_result'}.${fmt}`;
    a.click();
    URL.revokeObjectURL(url);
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
      const next = Math.min(maxHeight, Math.max(100, Math.round(startHeight + (ev.clientY - startY))));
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

  const isReadOnly = Boolean(env?.read_only_default || connection.config.read_only);

  return (
    <div className="flex h-full min-h-0 bg-[var(--bg-canvas)]">
      {/* Left: Navicat-style Database Object Tree (表 / 视图 / 函数 / 查询) */}
      <div className="flex w-60 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] select-none">
        {/* Search & refresh bar */}
        <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] p-2">
          <div className="flex h-6 flex-1 min-w-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 focus-within:border-[var(--accent)]">
            <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <input
              type="text"
              value={treeFilter}
              onChange={(e) => setTreeFilter(e.target.value)}
              placeholder="筛选库/表/视图/函数/查询"
              className="w-full bg-transparent text-[11px] outline-none placeholder:text-[var(--text-muted)]"
            />
          </div>
          <button
            type="button"
            onClick={loadMetadata}
            title="刷新库对象元数据"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingMeta ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Hierarchical Object Tree (All databases under this connection) */}
        <div className="flex-1 overflow-y-auto px-1.5 py-1.5 text-xs space-y-0.5">
          {visibleDatabases.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-[var(--text-muted)]">
              {loadingMeta ? '加载数据库中...' : '未找到匹配的数据库或对象'}
            </div>
          ) : (
            visibleDatabases.map((db) => {
              const isActiveDB = db === activeDB;
              const isSysDB = SYSTEM_DATABASES.has(db.toLowerCase());
              const isExpanded = isActiveDB && expandedSections.db;
              return (
                <div key={db}>
                  {/* Database node */}
                  <div
                    onClick={() => {
                      if (isActiveDB) {
                        toggleSection('db');
                      } else {
                        handleSelectDB(db);
                      }
                    }}
                    title={isActiveDB ? `${db}（当前库）` : `点击切换并展开 ${db}`}
                    className={`flex items-center justify-between gap-1.5 rounded-md px-1.5 py-1.5 cursor-pointer transition-colors ${
                      isActiveDB
                        ? 'bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <Database
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isActiveDB ? 'text-[var(--success)]' : 'text-[var(--text-muted)]'
                        }`}
                      />
                      <span className="truncate font-mono-code text-[12px]">{db}</span>
                    </div>
                    {isSysDB && (
                      <span className="shrink-0 rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono-code text-[9px] text-[var(--text-muted)]">
                        sys
                      </span>
                    )}
                  </div>

                  {isExpanded && (
            <div className="ml-3 mt-0.5 space-y-0.5 border-l border-[var(--border-subtle)] pl-1.5">
              {/* 1. 表 (Tables) */}
              <div>
                <div
                  onClick={() => toggleSection('tables')}
                  className="flex items-center justify-between rounded px-1.5 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    {expandedSections.tables ? (
                      <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                    )}
                    <Table2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>表</span>
                  </div>
                  <span className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums">
                    {tableItems.length}
                  </span>
                </div>
                {expandedSections.tables && (
                  <div className="ml-4 mt-0.5 space-y-0.5">
                    {tableItems.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">
                        {loadingMeta ? '加载中...' : '暂无数据表'}
                      </div>
                    ) : (
                      tableItems.map((t) => (
                        <div
                          key={t.name}
                          onClick={() => handleTableClick(t.name, false)}
                          className={`group flex items-center justify-between rounded px-1.5 py-1 cursor-pointer transition-colors ${
                            selectedTable === t.name
                              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Table2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                            <span className="truncate font-mono-code text-[11px]">{t.name}</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {typeof t.rows === 'number' && t.rows > 0 && (
                              <span className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums group-hover:hidden">
                                {t.rows}
                              </span>
                            )}
                            <button
                              type="button"
                              title="查看表结构与 DDL"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleTableClick(t.name, true);
                              }}
                              className="hidden group-hover:inline-flex rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]"
                            >
                              <FileCode2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* 2. 视图 (Views) */}
              <div>
                <div
                  onClick={() => toggleSection('views')}
                  className="flex items-center justify-between rounded px-1.5 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    {expandedSections.views ? (
                      <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                    )}
                    <Eye className="h-3.5 w-3.5 text-sky-400" />
                    <span>视图</span>
                  </div>
                  <span className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums">
                    {viewItems.length}
                  </span>
                </div>
                {expandedSections.views && (
                  <div className="ml-4 mt-0.5 space-y-0.5">
                    {viewItems.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">暂无视图</div>
                    ) : (
                      viewItems.map((v) => (
                        <div
                          key={v.name}
                          onClick={() => handleTableClick(v.name, false)}
                          className={`group flex items-center justify-between rounded px-1.5 py-1 cursor-pointer transition-colors ${
                            selectedTable === v.name
                              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Eye className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                            <span className="truncate font-mono-code text-[11px]">{v.name}</span>
                          </div>
                          <button
                            type="button"
                            title="查看视图结构与 DDL"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleTableClick(v.name, true);
                            }}
                            className="hidden group-hover:inline-flex rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--text-primary)]"
                          >
                            <FileCode2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* 3. 函数 (Functions / Procedures) */}
              <div>
                <div
                  onClick={() => toggleSection('functions')}
                  className="flex items-center justify-between rounded px-1.5 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    {expandedSections.functions ? (
                      <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                    )}
                    <FunctionSquare className="h-3.5 w-3.5 text-emerald-400" />
                    <span>函数</span>
                  </div>
                  <span className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums">
                    {routineItems.length}
                  </span>
                </div>
                {expandedSections.functions && (
                  <div className="ml-4 mt-0.5 space-y-0.5">
                    {routineItems.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">
                        暂无函数或存储过程
                      </div>
                    ) : (
                      routineItems.map((r) => (
                        <div
                          key={`${r.type}-${r.name}`}
                          onClick={() => handleRoutineClick(r)}
                          title={`查看 ${r.type} ${r.name} 定义`}
                          className="flex items-center justify-between rounded px-1.5 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <FunctionSquare className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                            <span className="truncate font-mono-code text-[11px]">{r.name}</span>
                          </div>
                          <span className="text-[9px] text-[var(--text-muted)] shrink-0">
                            {r.type === 'PROCEDURE' ? 'PROC' : 'FN'}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* 4. 查询 (Saved Queries) */}
              <div>
                <div
                  onClick={() => toggleSection('queries')}
                  className="group flex items-center justify-between rounded px-1.5 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    {expandedSections.queries ? (
                      <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
                    )}
                    <FileText className="h-3.5 w-3.5 text-amber-400" />
                    <span>查询</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="font-mono-code text-[10px] text-[var(--text-muted)] tabular-nums">
                      {queryItems.length}
                    </span>
                    <button
                      type="button"
                      title="保存当前 SQL 为新查询"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveQueryId(null);
                        setActiveQueryTitle('');
                        setSaveTitleInput(selectedTable ? `查询 ${selectedTable}` : '');
                        setSaveModalOpen(true);
                      }}
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--accent)]"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                {expandedSections.queries && (
                  <div className="ml-4 mt-0.5 space-y-0.5">
                    {queryItems.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">
                        暂无保存的查询
                      </div>
                    ) : (
                      queryItems.map((q) => (
                        <div
                          key={q.id}
                          onClick={() => handleOpenSavedQuery(q)}
                          className={`group flex items-center justify-between rounded px-1.5 py-1 cursor-pointer transition-colors ${
                            activeQueryId === q.id
                              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <FileText className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                            <span className="truncate text-[11px]">{q.title}</span>
                          </div>
                          <button
                            type="button"
                            title="删除查询"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteSavedQuery(q);
                            }}
                            className="hidden group-hover:inline-flex rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--danger)]"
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
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right: Editor toolbar (Navicat-style 2-row) + Monaco Editor + Results */}
      <div
        ref={rightPaneRef}
        className={`flex flex-1 min-w-0 flex-col ${resizingEditor ? 'select-none cursor-row-resize' : ''}`}
      >
        {/* Row 1: Action toolbar (保存 / 美化 SQL / 自动补全 / 导出) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={savingQuery}
              onClick={handleSaveButtonClick}
              className="inline-flex h-6 items-center gap-1 rounded px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{activeQueryId ? '保存修改' : '保存'}</span>
            </button>
            <button
              type="button"
              onClick={handleBeautifySQL}
              className="inline-flex h-6 items-center gap-1 rounded px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>美化 SQL</span>
            </button>
            <button
              type="button"
              onClick={triggerAutocomplete}
              title="触发 SQL 智能补全（支持表名、别名.字段、函数与常用模板；快捷键 ⌥/ 或 ⌃Space）"
              className="inline-flex h-6 items-center gap-1 rounded px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>自动补全</span>
              <span className="font-mono-code text-[10px] text-[var(--text-muted)]">
                {tables.length > 0
                  ? `${tables.length}表${
                      totalColumnsCount > 0
                        ? `·${totalColumnsCount}列`
                        : loadingColumns
                          ? '·列加载中'
                          : ''
                    }`
                  : '⌥/'}
              </span>
            </button>
            {activeQueryTitle && (
              <span className="ml-1 inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent)]">
                <FileText className="h-3 w-3" />
                {activeQueryTitle}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {isReadOnly && (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--danger)]">
                <ShieldAlert className="h-3 w-3" />
                只读保护中
              </span>
            )}
            {execResult?.is_query && (
              <>
                <button
                  type="button"
                  onClick={() => handleExport('csv')}
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Download className="h-3 w-3" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('json')}
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Download className="h-3 w-3" />
                  JSON
                </button>
              </>
            )}
          </div>
        </div>

        {/* Row 2: Connection + Database Selector + Run / Explain bar (matches user screenshot red box) */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5">
          {/* Connection selector badge */}
          <div className="inline-flex h-7 items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]">
            <Database className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
            <span className="max-w-44 truncate font-medium">{connection.name}</span>
          </div>

          {/* Database selector directly above the query editor */}
          <div className="inline-flex h-7 items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 focus-within:border-[var(--accent)]">
            <Database className="h-3.5 w-3.5 text-[var(--success)] shrink-0" />
            <select
              value={activeDB}
              onChange={(e) => handleSelectDB(e.target.value)}
              title="切换当前查询数据库"
              className="h-full min-w-32 max-w-52 bg-transparent font-mono-code text-xs text-[var(--text-primary)] outline-none cursor-pointer"
            >
              {(sortedDatabases.length > 0
                ? sortedDatabases
                : activeDB
                  ? [activeDB]
                  : ['未选择库']
              ).map((d) => (
                  <option
                    key={d}
                    value={d === '未选择库' ? '' : d}
                    className="bg-[var(--bg-panel)]"
                  >
                    {d}
                  </option>
                )
              )}
            </select>
          </div>

          <button
            type="button"
            disabled={running}
            onClick={() => runSQL(getActiveQuery())}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <Play className="h-3 w-3 fill-current" />
            {running ? '运行中...' : '运行 (⌘Enter)'}
          </button>

          <button
            type="button"
            disabled={running}
            onClick={handleExplain}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Zap className="h-3 w-3" />
            解释
          </button>

          <label
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-muted)]"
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
              className="h-full bg-transparent font-mono-code text-xs text-[var(--text-primary)] outline-none cursor-pointer"
            >
              {MAX_ROW_OPTIONS.map((opt) => (
                <option key={opt} value={opt} className="bg-[var(--bg-panel)]">
                  {opt} 行
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* SQL Monaco Editor */}
        <div
          className="shrink-0"
          style={{ height: `${editorHeight}px` }}
        >
          <Editor
            height="100%"
            path={editorPath}
            defaultLanguage="mysql"
            theme={theme === 'dark' ? 'vs-dark' : 'light'}
            value={sqlText}
            onChange={(v) => setSqlText(v || '')}
            onMount={(editor, monaco) => {
              editorRef.current = editor;
              ensureSQLCompletionProvider(monaco);
              const uri = editor.getModel()?.uri.toString() || '';
              modelUriRef.current = uri;
              if (uri) {
                setSQLCompletionSchema(uri, latestSchemaRef.current);
              }
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
                runActiveQueryRef.current();
              });
              // Bind Option+/ (Alt+/) as a macOS-friendly autocomplete trigger alongside Ctrl+Space
              editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.Slash, () => {
                editor.trigger('keyboard', 'editor.action.triggerSuggest', {});
              });
            }}
            options={{
              minimap: { enabled: false },
              fontSize: settings.editorFontSize,
              fontFamily: settings.editorFontFamily,
              lineNumbers: settings.sqlLineNumbers ? 'on' : 'off',
              wordWrap: settings.sqlWordWrap ? 'on' : 'off',
              lineNumbersMinChars: 3,
              scrollBeyondLastLine: false,
              padding: { top: 8, bottom: 8 },
              automaticLayout: true,
              fixedOverflowWidgets: true,
              quickSuggestions: { other: true, comments: false, strings: false },
              quickSuggestionsDelay: 80,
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
        </div>

        {/* Draggable splitter handle between Editor and Results */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖拽调整编辑器高度"
          title="上下拖拽调整编辑器高度（双击恢复默认）"
          onPointerDown={handleResizeStart}
          onDoubleClick={handleResetEditorHeight}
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

        {/* Result header tabs */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 h-8 shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setResultTab('data')}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                resultTab === 'data'
                  ? 'bg-[var(--bg-panel)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              查询结果
              {execResult?.is_query && (
                <span className="ml-1.5 font-mono-code text-[10px] text-[var(--text-muted)]">
                  ({execResult.rows.length}行)
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setResultTab('schema')}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                resultTab === 'schema'
                  ? 'bg-[var(--bg-panel)] text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              表结构 / DDL {selectedTable ? `(${selectedTable})` : ''}
            </button>
          </div>

          {execResult && (
            <div className="flex items-center gap-3 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
              <span>耗时 {execResult.duration_ms} ms</span>
              {execResult.truncated && (
                <span className="text-[var(--warning)]">已按上限截断为 {lastLimit} 行</span>
              )}
            </div>
          )}
        </div>

        {/* Error banner */}
        {execError && (
          <div className="flex items-start gap-2 border-b border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3.5 py-2 text-xs text-[var(--danger)]">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span className="font-mono-code break-all">{execError}</span>
          </div>
        )}

        {/* Result viewport */}
        <div className="flex-1 min-h-0 overflow-auto bg-[var(--bg-canvas)]">
          {resultTab === 'schema' ? (
            tableSchema ? (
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
                {tableSchema.ddl && (
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                      建表 DDL
                    </div>
                    <pre className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs overflow-auto">
                      {tableSchema.ddl}
                    </pre>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                点击左侧表或视图右侧的图标可查看字段结构与 DDL
              </div>
            )
          ) : !execResult ? (
            <div className="p-10 text-center text-xs text-[var(--text-muted)]">
              按{' '}
              <kbd className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono-code">
                ⌘Enter
              </kbd>{' '}
              运行 SQL 查询，或点击左侧表/视图/函数/查询直接操作。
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
            <table className="w-full border-collapse text-left font-mono-code text-xs">
              <thead className="sticky top-0 z-10 bg-[var(--bg-panel)]">
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                  <th
                    title="点击复制全部字段名（逗号分隔）"
                    onClick={() =>
                      copyText(
                        execResult.columns.join(', '),
                        `已复制全部字段名 (${execResult.columns.length}列)`
                      )
                    }
                    className="w-10 border-r border-[var(--border-subtle)] px-2 py-1.5 text-center font-normal cursor-pointer hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] select-none"
                  >
                    #
                  </th>
                  {execResult.columns.map((col, idx) => (
                    <th
                      key={col + idx}
                      title={`点击复制字段名：${col}`}
                      onClick={() => copyText(col, `已复制字段名：${col}`)}
                      className="group border-r border-[var(--border-subtle)] px-2.5 py-1.5 font-medium text-[var(--text-primary)] whitespace-nowrap cursor-pointer hover:bg-[var(--bg-hover)] select-none"
                    >
                      <span className="inline-flex items-center gap-1">
                        <span>{col}</span>
                        {execResult.column_types[idx] && (
                          <span className="text-[10px] font-normal text-[var(--text-muted)]">
                            {execResult.column_types[idx]}
                          </span>
                        )}
                        <Copy className="h-2.5 w-2.5 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {execResult.rows.map((row, rIdx) => {
                  const isActiveRow = selectedCell?.rowIdx === rIdx;
                  return (
                    <tr
                      key={rIdx}
                      className={
                        isActiveRow ? 'bg-[var(--accent-soft)]/35' : 'hover:bg-[var(--bg-hover)]/50'
                      }
                    >
                      <td
                        title={`点击复制第 ${rIdx + 1} 行整行数据 (JSON)`}
                        onClick={() => {
                          const firstCol = execResult.columns[0] || '';
                          const firstVal = row[firstCol];
                          setSelectedCell({
                            rowIdx: rIdx,
                            col: firstCol,
                            value: firstVal === null || firstVal === undefined ? 'NULL' : String(firstVal),
                          });
                          copyRowAsJSON(row, rIdx);
                        }}
                        className="border-r border-[var(--border-subtle)] px-2 py-1 text-center text-[var(--text-muted)] tabular-nums cursor-pointer hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] select-none"
                      >
                        {rIdx + 1}
                      </td>
                      {execResult.columns.map((col) => {
                        const val = row[col];
                        const isNull = val === null || val === undefined;
                        const display = isNull ? 'NULL' : String(val);
                        const isSel =
                          selectedCell?.rowIdx === rIdx && selectedCell?.col === col;
                        return (
                          <td
                            key={col}
                            onClick={() => setSelectedCell({ rowIdx: rIdx, col, value: display })}
                            className={`max-w-xs truncate border-r border-[var(--border-subtle)] px-2.5 py-1 cursor-pointer ${
                              isNull
                                ? isSel
                                  ? 'italic bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'italic text-[var(--text-muted)]'
                                : isSel
                                  ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-primary)]'
                            }`}
                            title={display}
                          >
                            {display}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Cross-module Cell & Row Inspector Bar */}
        {selectedCell && execResult?.is_query && execResult.rows[selectedCell.rowIdx] && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                title="点击复制字段名"
                onClick={() => copyText(selectedCell.col, `已复制字段名：${selectedCell.col}`)}
                className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--accent)] hover:bg-[var(--accent-soft)] shrink-0 cursor-pointer"
              >
                {selectedCell.col}
              </button>
              <span className="truncate font-mono-code text-[var(--text-primary)]">
                {selectedCell.value}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => copyText(selectedCell.value, '已复制单元格值')}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11px] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                复制值
              </button>
              <button
                type="button"
                onClick={() => copyText(selectedCell.col, `已复制字段名：${selectedCell.col}`)}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11px] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                复制字段名
              </button>
              <button
                type="button"
                onClick={() =>
                  copyRowAsJSON(execResult.rows[selectedCell.rowIdx], selectedCell.rowIdx)
                }
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11px] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                复制整行 JSON
              </button>
              <button
                type="button"
                onClick={() =>
                  copyRowAsTSV(execResult.rows[selectedCell.rowIdx], selectedCell.rowIdx)
                }
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11px] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                复制整行 TSV
              </button>
              <button
                type="button"
                onClick={() => sendToDevTool('json', selectedCell.value, true)}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
              >
                <Braces className="h-3 w-3" />
                分屏 JSON
              </button>
              <button
                type="button"
                onClick={() => sendToDevTool('timestamp', selectedCell.value, true)}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11px] hover:bg-[var(--bg-hover)]"
              >
                <Clock className="h-3 w-3" />
                转时间
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Save Query Modal */}
      {saveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={handleCreateSavedQuery}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-4 shadow-2xl space-y-3"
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
        onConfirm={() => pendingGuard && runSQL(pendingGuard.sql, true)}
      />
    </div>
  );
};
