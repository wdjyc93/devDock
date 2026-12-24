import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  FilePlus2,
  History,
  PenLine,
  Play,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';

export interface SQLHistoryEntry {
  id: string;
  sql: string;
  database: string;
  executedAt: number;
  durationMs: number;
  rowCount?: number;
  affectedRows?: number;
  isQuery: boolean;
  ok: boolean;
  error?: string;
  starred?: boolean;
}

type HistoryScope = 'all' | 'db' | 'ok' | 'fail' | 'starred';

interface SQLHistoryDrawerProps {
  open: boolean;
  items: SQLHistoryEntry[];
  activeDB: string;
  onClose: () => void;
  onCopy: (sql: string) => void;
  onFillCurrent: (sql: string) => void;
  onOpenNewTab: (sql: string) => void;
  onRunItem: (item: SQLHistoryEntry) => void;
  onToggleStar: (id: string) => void;
  onClear: () => void;
}

/** Highlights case-insensitive occurrences of `rawQuery` inside plain text. */
export function renderHighlightedText(text: string, rawQuery: string): React.ReactNode {
  const q = rawQuery.trim();
  if (!q || !text) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const firstIdx = lowerText.indexOf(lowerQ);
  if (firstIdx === -1) return text;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let idx = firstIdx;
  let count = 0;
  while (idx !== -1 && count < 50) {
    if (idx > cursor) {
      nodes.push(text.slice(cursor, idx));
    }
    const end = idx + q.length;
    nodes.push(
      <mark
        key={`${idx}-${count}`}
        className="rounded-[2px] bg-[var(--warning-soft)] px-0.5 font-semibold text-[var(--warning)] ring-1 ring-inset ring-[var(--warning)]/30"
      >
        {text.slice(idx, end)}
      </mark>
    );
    cursor = end;
    count++;
    idx = lowerText.indexOf(lowerQ, cursor);
  }
  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

const SQL_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'AS',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'OUTER',
  'FULL',
  'CROSS',
  'ON',
  'GROUP',
  'BY',
  'HAVING',
  'ORDER',
  'ASC',
  'DESC',
  'LIMIT',
  'OFFSET',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'SHOW',
  'DESCRIBE',
  'EXPLAIN',
  'USE',
  'DISTINCT',
  'UNION',
  'ALL',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'LIKE',
  'BETWEEN',
  'EXISTS',
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'COALESCE',
  'IFNULL',
  'WITH',
  'PRIMARY',
  'KEY',
  'TABLE',
  'INDEX',
  'VIEW',
]);

type SQLTokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment';

interface SQLSegment {
  text: string;
  kind: SQLTokenKind;
  matched: boolean;
}

function tokenizeSQLRanges(sql: string): Array<{ start: number; end: number; kind: SQLTokenKind }> {
  const ranges: Array<{ start: number; end: number; kind: SQLTokenKind }> = [];
  const tokenRegex =
    /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(sql)) !== null) {
    if (m.index > last) {
      ranges.push({ start: last, end: m.index, kind: 'plain' });
    }
    const val = m[0];
    let kind: SQLTokenKind = 'plain';
    if (val.startsWith('--') || val.startsWith('/*')) {
      kind = 'comment';
    } else if (val.startsWith("'") || val.startsWith('"')) {
      kind = 'string';
    } else if (val.startsWith('`')) {
      kind = 'plain';
    } else if (/^\d/.test(val)) {
      kind = 'number';
    } else if (SQL_KEYWORDS.has(val.toUpperCase())) {
      kind = 'keyword';
    }
    ranges.push({ start: m.index, end: m.index + val.length, kind });
    last = m.index + val.length;
  }
  if (last < sql.length) {
    ranges.push({ start: last, end: sql.length, kind: 'plain' });
  }
  return ranges;
}

function findMatchRanges(text: string, rawQuery: string): Array<{ start: number; end: number }> {
  const q = rawQuery.trim();
  if (!q || !text) return [];
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const out: Array<{ start: number; end: number }> = [];
  let idx = lowerText.indexOf(lowerQ);
  while (idx !== -1 && out.length < 40) {
    out.push({ start: idx, end: idx + q.length });
    idx = lowerText.indexOf(lowerQ, idx + q.length);
  }
  return out;
}

function renderHighlightedSQL(sql: string, rawQuery: string): React.ReactNode {
  const tokenRanges = tokenizeSQLRanges(sql);
  const matchRanges = findMatchRanges(sql, rawQuery);

  const segments: SQLSegment[] = [];
  for (const tok of tokenRanges) {
    if (matchRanges.length === 0) {
      segments.push({ text: sql.slice(tok.start, tok.end), kind: tok.kind, matched: false });
      continue;
    }
    let pos = tok.start;
    for (const m of matchRanges) {
      if (m.end <= pos) continue;
      if (m.start >= tok.end) break;
      if (m.start > pos) {
        segments.push({ text: sql.slice(pos, m.start), kind: tok.kind, matched: false });
      }
      const hitEnd = Math.min(tok.end, m.end);
      segments.push({ text: sql.slice(Math.max(pos, m.start), hitEnd), kind: tok.kind, matched: true });
      pos = hitEnd;
    }
    if (pos < tok.end) {
      segments.push({ text: sql.slice(pos, tok.end), kind: tok.kind, matched: false });
    }
  }

  const tokenClass = (kind: SQLTokenKind): string => {
    switch (kind) {
      case 'keyword':
        return 'font-medium text-[var(--accent)]';
      case 'string':
        return 'text-[var(--ds-ssh)]';
      case 'number':
        return 'text-[var(--ds-es)]';
      case 'comment':
        return 'italic text-[var(--text-muted)]';
      default:
        return 'text-[var(--text-primary)]';
    }
  };

  return segments.map((seg, i) =>
    seg.matched ? (
      <mark
        key={i}
        className="rounded-[2px] bg-[var(--warning-soft)] px-0.5 font-semibold text-[var(--warning)] ring-1 ring-inset ring-[var(--warning)]/35"
      >
        {seg.text}
      </mark>
    ) : seg.kind === 'plain' ? (
      <React.Fragment key={i}>{seg.text}</React.Fragment>
    ) : (
      <span key={i} className={tokenClass(seg.kind)}>
        {seg.text}
      </span>
    )
  );
}

function detectStatementTag(sql: string): string {
  const cleaned = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  const first = cleaned.split(/\s+/)[0]?.toUpperCase() || 'SQL';
  if (['SELECT', 'WITH', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC'].includes(first)) {
    return first === 'WITH' ? 'SELECT' : first;
  }
  if (['INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(first)) return first;
  if (['CREATE', 'ALTER', 'DROP', 'TRUNCATE'].includes(first)) return 'DDL';
  return 'SQL';
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDateGroupLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86400000);
  if (diffDays === 0) return `今天 · ${d.getMonth() + 1}月${d.getDate()}日`;
  if (diffDays === 1) return `昨天 · ${d.getMonth() + 1}月${d.getDate()}日`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export const SQLHistoryDrawer: React.FC<SQLHistoryDrawerProps> = ({
  open,
  items,
  activeDB,
  onClose,
  onCopy,
  onFillCurrent,
  onOpenNewTab,
  onRunItem,
  onToggleStar,
  onClear,
}) => {
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<HistoryScope>('all');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const counts = useMemo(() => {
    let ok = 0;
    let fail = 0;
    let starred = 0;
    let db = 0;
    for (const item of items) {
      if (item.ok) ok++;
      else fail++;
      if (item.starred) starred++;
      if (activeDB && item.database === activeDB) db++;
    }
    return { all: items.length, ok, fail, starred, db };
  }, [items, activeDB]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (scope === 'db' && activeDB && item.database !== activeDB) return false;
      if (scope === 'ok' && !item.ok) return false;
      if (scope === 'fail' && item.ok) return false;
      if (scope === 'starred' && !item.starred) return false;
      if (!q) return true;
      return (
        item.sql.toLowerCase().includes(q) ||
        (item.database || '').toLowerCase().includes(q) ||
        (item.error || '').toLowerCase().includes(q)
      );
    });
  }, [items, scope, activeDB, search]);

  const groupedItems = useMemo(() => {
    const groups: Array<{ label: string; items: SQLHistoryEntry[] }> = [];
    for (const item of filteredItems) {
      const label = formatDateGroupLabel(item.executedAt);
      const last = groups[groups.length - 1];
      if (!last || last.label !== label) {
        groups.push({ label, items: [item] });
      } else {
        last.items.push(item);
      }
    }
    return groups;
  }, [filteredItems]);

  if (!open) return null;

  const hasStarred = counts.starred > 0;

  return (
    <div className="absolute top-8 right-0 bottom-0 z-30 flex w-[420px] max-w-full flex-col border-l border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-[var(--shadow-elevated)]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
            <History className="h-3.5 w-3.5" />
          </div>
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">执行历史</span>
          <span className="rounded-full bg-[var(--bg-sidebar)] px-2 py-0.5 font-mono-code text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
            {items.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {items.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              title={hasStarred ? '清空未收藏记录（已收藏记录会保留）' : '清空全部执行历史'}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer transition-colors"
            >
              <Trash2 className="h-3 w-3" />
              <span>{hasStarred ? '清理' : '清空'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭执行历史"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Search & Filter Pills */}
      <div className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5">
        <div className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 focus-within:border-[var(--accent)] transition-colors">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 SQL、表名或库名..."
            className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          {search && (
            <>
              <span className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 font-mono-code text-[10px] font-medium text-[var(--warning)] tabular-nums">
                {filteredItems.length} 条
              </span>
              <button
                type="button"
                onClick={() => setSearch('')}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setScope('all')}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium cursor-pointer transition-colors ${
              scope === 'all'
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span>全部</span>
            <span className="font-mono-code text-[10px] opacity-80 tabular-nums">{counts.all}</span>
          </button>

          {activeDB && (
            <button
              type="button"
              onClick={() => setScope(scope === 'db' ? 'all' : 'db')}
              className={`inline-flex h-6 max-w-[130px] items-center gap-1 rounded-full px-2.5 text-[11px] font-medium cursor-pointer transition-colors ${
                scope === 'db'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="truncate">仅 {activeDB}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setScope(scope === 'ok' ? 'all' : 'ok')}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium cursor-pointer transition-colors ${
              scope === 'ok'
                ? 'bg-[var(--success-soft)] text-[var(--success)]'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span>成功</span>
            <span className="font-mono-code text-[10px] opacity-80 tabular-nums">{counts.ok}</span>
          </button>

          {counts.fail > 0 && (
            <button
              type="button"
              onClick={() => setScope(scope === 'fail' ? 'all' : 'fail')}
              className={`inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium cursor-pointer transition-colors ${
                scope === 'fail'
                  ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                  : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span>失败</span>
              <span className="font-mono-code text-[10px] font-semibold text-[var(--danger)] tabular-nums">
                {counts.fail}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setScope(scope === 'starred' ? 'all' : 'starred')}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium cursor-pointer transition-colors ${
              scope === 'starred'
                ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <Star
              className={`h-3 w-3 ${
                scope === 'starred' || counts.starred > 0 ? 'fill-current text-[var(--warning)]' : ''
              }`}
            />
            <span>收藏</span>
            {counts.starred > 0 && (
              <span className="font-mono-code text-[10px] opacity-85 tabular-nums">
                {counts.starred}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Grouped History List */}
      <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-3.5">
        {groupedItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
              <History className="h-4.5 w-4.5" />
            </div>
            <div className="mt-2.5 text-xs font-medium text-[var(--text-secondary)]">
              {items.length === 0 ? '暂无 SQL 执行记录' : '没有符合条件的执行记录'}
            </div>
            <div className="mt-1 text-[11px] text-[var(--text-muted)]">
              {items.length === 0
                ? '在编辑器执行查询后会自动记录在此处'
                : '尝试调整关键词或切换上方筛选条件'}
            </div>
          </div>
        ) : (
          groupedItems.map((group) => (
            <div key={group.label} className="space-y-2">
              <div className="px-1 text-[11px] font-medium text-[var(--text-muted)]">
                {group.label}
              </div>

              {group.items.map((item) => {
                const isActive = activeId === item.id;
                const stmtTag = detectStatementTag(item.sql);
                const isCopied = copiedId === item.id;

                return (
                  <div
                    key={item.id}
                    onClick={() => setActiveId(isActive ? null : item.id)}
                    className={`group rounded-xl border p-2.5 transition-all cursor-pointer ${
                      !item.ok
                        ? isActive
                          ? 'border-[var(--danger)] border-l-[3px] bg-[var(--danger-soft)]/45 shadow-sm'
                          : 'border-[var(--border-subtle)] border-l-[3px] border-l-[var(--danger)] bg-[var(--danger-soft)]/25 hover:border-[var(--danger)]/50'
                        : isActive
                          ? 'border-[var(--accent)] bg-[var(--bg-panel)] shadow-sm'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:border-[var(--accent)]/60 hover:shadow-xs'
                    }`}
                  >
                    {/* Meta row */}
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            item.ok ? 'bg-[var(--success)]' : 'bg-[var(--danger)]'
                          }`}
                        />
                        <span className="max-w-[130px] truncate rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[10.5px] font-medium text-[var(--text-secondary)]">
                          {renderHighlightedText(item.database || '默认库', search)}
                        </span>
                        <span className="font-mono-code text-[var(--text-muted)] tabular-nums">
                          {formatTimeShort(item.executedAt)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`font-mono-code tabular-nums ${
                            item.ok ? 'text-[var(--text-muted)]' : 'font-medium text-[var(--danger)]'
                          }`}
                        >
                          {item.ok
                            ? `${item.durationMs}ms · ${
                                item.isQuery
                                  ? `${item.rowCount ?? 0} 行`
                                  : `影响 ${item.affectedRows ?? 0} 行`
                              }`
                            : `失败${item.durationMs ? ` · ${item.durationMs}ms` : ''}`}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleStar(item.id);
                          }}
                          title={item.starred ? '取消收藏' : '收藏常用 SQL'}
                          className={`flex h-5 w-5 items-center justify-center rounded transition-colors cursor-pointer ${
                            item.starred
                              ? 'text-[var(--warning)]'
                              : 'text-[var(--text-muted)] opacity-55 hover:opacity-100 hover:text-[var(--warning)]'
                          }`}
                        >
                          <Star className={`h-3.5 w-3.5 ${item.starred ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                    </div>

                    {/* SQL Code Preview (Syntax + Search Highlight) */}
                    <pre className="mt-2 max-h-20 overflow-hidden whitespace-pre-wrap break-all rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono-code text-[11.5px] leading-relaxed">
                      {renderHighlightedSQL(item.sql, search)}
                    </pre>

                    {/* Error caption on failed SQL */}
                    {!item.ok && item.error && (
                      <div className="mt-1.5 line-clamp-2 font-mono-code text-[11px] leading-snug text-[var(--danger)]">
                        {renderHighlightedText(item.error, search)}
                      </div>
                    )}

                    {/* Action Bar (revealed on hover or active selection) */}
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`mt-2 items-center justify-between gap-2 pt-0.5 ${
                        isActive ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'
                      }`}
                    >
                      <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] font-medium text-[var(--text-muted)]">
                        {stmtTag}
                      </span>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onCopy(item.sql);
                            setCopiedId(item.id);
                            window.setTimeout(() => {
                              setCopiedId((prev) => (prev === item.id ? null : prev));
                            }, 1200);
                          }}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                        >
                          {isCopied ? (
                            <Check className="h-3 w-3 text-[var(--success)]" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{isCopied ? '已复制' : '复制'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onFillCurrent(item.sql)}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                        >
                          <PenLine className="h-3 w-3" />
                          <span>填入</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onOpenNewTab(item.sql)}
                          className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/20 cursor-pointer transition-colors"
                        >
                          <FilePlus2 className="h-3 w-3" />
                          <span>新页签打开</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onRunItem(item)}
                          title="立即执行此 SQL"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer transition-colors"
                        >
                          <Play className="h-3 w-3 fill-current" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
