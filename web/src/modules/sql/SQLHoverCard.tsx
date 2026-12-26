import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import { ChevronDown, ChevronUp, Copy, Pin, Search, X } from 'lucide-react';
import type { SQLColumnInfo } from '@/types';
import {
  applyHoverSearchHighlights,
  findHoverSearchMatches,
  setHoverActiveMatch,
} from './sqlHoverUtils';

export interface SQLTablePreviewData {
  database: string;
  activeDB: string;
  tableName: string;
  tableType: 'TABLE' | 'VIEW';
  engine?: string;
  rows?: number;
  comment?: string;
  ddl: string;
}

export type SQLHoverCardTarget =
  | ({
      kind: 'table';
      anchorRect: { left: number; top: number; bottom: number };
      loading?: boolean;
      error?: string;
    } & SQLTablePreviewData)
  | {
      kind: 'column';
      anchorRect: { left: number; top: number; bottom: number };
      tableName: string;
      column: SQLColumnInfo;
    };

export interface PinnedTablePeek extends SQLTablePreviewData {
  id: string;
  x: number;
  y: number;
  zIndex: number;
}

interface SQLDDLSearchBodyProps {
  resetKey: string;
  ddl: string;
  loading?: boolean;
  error?: string;
  tableName: string;
  maxDdlHeight?: number;
  fillHeight?: boolean;
  editorFontSize: number;
  editorFontFamily: string;
  onColorized?: () => void;
  onSearchFocusChange?: (focused: boolean) => void;
  onRequestClose: () => void;
}

const SQLDDLSearchBody: React.FC<SQLDDLSearchBodyProps> = ({
  resetKey,
  ddl,
  loading,
  error,
  tableName,
  maxDdlHeight = 320,
  fillHeight = false,
  editorFontSize,
  editorFontFamily,
  onColorized,
  onSearchFocusChange,
  onRequestClose,
}) => {
  const ddlContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [colorizedHtml, setColorizedHtml] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [matchCount, setMatchCount] = useState<number>(0);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(-1);
  const matchGroupsRef = useRef<HTMLElement[][]>([]);

  useEffect(() => {
    setSearchQuery('');
    setMatchCount(0);
    setActiveMatchIdx(-1);
    matchGroupsRef.current = [];
  }, [resetKey]);

  const onColorizedRef = useRef(onColorized);
  onColorizedRef.current = onColorized;

  useEffect(() => {
    if (!ddl) {
      setColorizedHtml('');
      return;
    }
    let cancelled = false;
    monaco.editor
      .colorize(ddl, 'mysql', { tabSize: 2 })
      .then((html) => {
        if (!cancelled) {
          setColorizedHtml(html);
          onColorizedRef.current?.();
        }
      })
      .catch(() => {
        if (!cancelled) setColorizedHtml('');
      });
    return () => {
      cancelled = true;
    };
  }, [ddl]);

  useEffect(() => {
    const container = ddlContainerRef.current;
    if (!container) return;

    if (colorizedHtml) {
      container.innerHTML = colorizedHtml;
    } else {
      container.textContent = ddl || '';
    }

    const trimmed = searchQuery.trim();
    if (!trimmed) {
      matchGroupsRef.current = [];
      setMatchCount(0);
      setActiveMatchIdx(-1);
      return;
    }

    const text = container.textContent ?? '';
    const matches = findHoverSearchMatches(text, trimmed);
    if (matches.length === 0) {
      matchGroupsRef.current = [];
      setMatchCount(0);
      setActiveMatchIdx(-1);
      return;
    }

    const groups = applyHoverSearchHighlights(container, matches);
    matchGroupsRef.current = groups;
    setMatchCount(groups.length);
    setActiveMatchIdx(0);
    setHoverActiveMatch(groups, -1, 0);
  }, [ddl, colorizedHtml, searchQuery]);

  const jumpToMatch = (delta: number) => {
    const groups = matchGroupsRef.current;
    if (groups.length === 0) return;
    const prev = activeMatchIdx;
    const next = (prev + delta + groups.length) % groups.length;
    setActiveMatchIdx(next);
    setHoverActiveMatch(groups, prev, next);
  };

  const showNoMatch = Boolean(searchQuery.trim()) && matchCount === 0 && Boolean(ddl);

  return (
    <div className={fillHeight ? 'flex min-h-0 flex-1 flex-col' : 'flex flex-col'}>
      {/* Column / Keyword search input */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="flex h-7 flex-1 min-w-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 focus-within:border-[var(--accent)] transition-colors">
          <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            placeholder="搜索列..."
            spellCheck={false}
            autoComplete="off"
            onFocus={() => onSearchFocusChange?.(true)}
            onBlur={() => onSearchFocusChange?.(false)}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && matchCount > 0) {
                e.preventDefault();
                jumpToMatch(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                if (searchQuery) {
                  setSearchQuery('');
                } else {
                  onRequestClose();
                }
              }
            }}
            className="w-full bg-transparent text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              title="清除搜索"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {searchQuery.trim() && (
          <div className="flex shrink-0 items-center gap-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
            <span className="px-1">
              {matchCount > 0 ? `${activeMatchIdx + 1} / ${matchCount}` : '0 / 0'}
            </span>
            {matchCount > 1 && (
              <>
                <button
                  type="button"
                  title="上一个匹配 (Shift+Enter)"
                  onClick={() => jumpToMatch(-1)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title="下一个匹配 (Enter)"
                  onClick={() => jumpToMatch(1)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* DDL Body */}
      {loading && !ddl ? (
        <div className="py-5 text-center text-[11px] text-[var(--text-muted)]">
          正在加载 {tableName} 表结构 DDL...
        </div>
      ) : error && !ddl ? (
        <div className="mt-2 rounded-md bg-[var(--danger-soft)] px-2.5 py-2 text-[11px] text-[var(--danger)]">
          加载表结构失败：{error}
        </div>
      ) : (
        <div
          ref={ddlContainerRef}
          style={{
            ...(fillHeight ? {} : { maxHeight: `${maxDdlHeight}px` }),
            fontSize: `${Math.max(11, Math.min(13, editorFontSize - 1))}px`,
            fontFamily: editorFontFamily || 'var(--font-mono)',
          }}
          className={`mt-2 overflow-auto whitespace-pre leading-relaxed select-text rounded-md bg-[var(--bg-canvas)]/70 px-2.5 py-2 ${
            fillHeight ? 'min-h-0 flex-1' : ''
          }`}
        />
      )}

      {showNoMatch && (
        <div className="mt-1.5 shrink-0 text-[11px] text-[var(--text-muted)]">
          未找到匹配的列或内容
        </div>
      )}
    </div>
  );
};

function formatTableHeaderMeta(data: SQLTablePreviewData): {
  title: string;
  metaText: string;
} {
  const title =
    data.database && data.database !== data.activeDB
      ? `${data.database}.${data.tableName}`
      : data.tableName;
  const metaParts: string[] = [data.tableType === 'VIEW' ? 'view' : 'table'];
  if (data.engine) metaParts.push(data.engine);
  if (typeof data.rows === 'number' && data.rows > 0) {
    metaParts.push(`~${data.rows.toLocaleString()} 行`);
  }
  return { title, metaText: metaParts.join(' · ') };
}

interface SQLHoverCardProps {
  target: SQLHoverCardTarget;
  editorFontSize: number;
  editorFontFamily: string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onSearchFocusChange: (focused: boolean) => void;
  onClose: () => void;
  onCopyDDL: (ddl: string, tableName: string) => void;
  onPinPeek?: (data: SQLTablePreviewData, anchorRect: { left: number; top: number; bottom: number }) => void;
}

export const SQLHoverCard: React.FC<SQLHoverCardProps> = ({
  target,
  editorFontSize,
  editorFontFamily,
  onMouseEnter,
  onMouseLeave,
  onSearchFocusChange,
  onClose,
  onCopyDDL,
  onPinPeek,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);
  const handleColorized = useCallback(() => {
    setLayoutTick((v) => v + 1);
  }, []);

  const [pos, setPos] = useState<{ left: number; top: number; maxDdlHeight: number }>({
    left: target.anchorRect.left,
    top: target.anchorRect.bottom + 6,
    maxDdlHeight: 340,
  });

  useLayoutEffect(() => {
    const card = cardRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;
    const gap = 6;

    const measuredWidth = card?.offsetWidth || (target.kind === 'table' ? 540 : 280);
    const left = Math.max(margin, Math.min(target.anchorRect.left, vw - measuredWidth - margin));

    const spaceBelow = vh - target.anchorRect.bottom - gap - margin;
    const spaceAbove = target.anchorRect.top - gap - margin;
    const placeAbove = spaceBelow < 220 && spaceAbove > spaceBelow;

    const updatePos = (next: { left: number; top: number; maxDdlHeight: number }) => {
      setPos((prev) =>
        prev.left === next.left &&
        prev.top === next.top &&
        prev.maxDdlHeight === next.maxDdlHeight
          ? prev
          : next
      );
    };

    if (placeAbove) {
      const cardHeight = Math.min(card?.offsetHeight || 360, spaceAbove);
      const top = Math.max(margin, target.anchorRect.top - gap - cardHeight);
      const maxDdlHeight = Math.max(140, Math.min(360, spaceAbove - 135));
      updatePos({ left, top, maxDdlHeight });
    } else {
      const top = Math.max(margin, target.anchorRect.bottom + gap);
      const maxDdlHeight = Math.max(140, Math.min(380, spaceBelow - 135));
      updatePos({ left, top, maxDdlHeight });
    }
  }, [
    target.anchorRect.left,
    target.anchorRect.top,
    target.anchorRect.bottom,
    target.kind,
    target.kind === 'table' ? target.ddl : '',
    target.kind === 'table' ? target.loading : false,
    layoutTick,
  ]);

  if (target.kind === 'column') {
    const { column, tableName } = target;
    return (
      <div
        ref={cardRef}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        style={{ left: pos.left, top: pos.top }}
        className="devdock-glass devdock-pop fixed z-[80] max-w-sm rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-xs shadow-[var(--shadow-elevated)]"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono-code font-semibold text-[var(--text-primary)]">
            {column.name}
          </span>
          <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--accent)]">
            {column.data_type}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <span className="font-mono-code">{tableName}</span>
          {column.primary_key && (
            <span className="rounded bg-[var(--warning-soft)] px-1 py-px text-[var(--warning)]">
              PK
            </span>
          )}
          <span>{column.nullable ? 'NULL' : 'NOT NULL'}</span>
          {column.default_val && (
            <span className="font-mono-code">DEFAULT {column.default_val}</span>
          )}
        </div>
        {column.comment && (
          <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5 text-[11px] text-[var(--text-secondary)]">
            {column.comment}
          </div>
        )}
      </div>
    );
  }

  const { title, metaText } = formatTableHeaderMeta(target);

  return (
    <div
      ref={cardRef}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
      style={{ left: pos.left, top: pos.top }}
      className="devdock-glass devdock-pop fixed z-[80] flex w-[min(600px,calc(100vw-24px))] flex-col rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs shadow-[var(--shadow-elevated)]"
    >
      {/* Header: Table Name + Copy DDL / Pin Structure Preview */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono-code text-[13px] font-semibold text-[var(--text-primary)] truncate">
            {title}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{metaText}</div>
          {target.comment && (
            <div className="mt-0.5 max-h-12 overflow-auto text-[11px] text-[var(--text-secondary)]">
              {target.comment}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {target.ddl && (
            <>
              <button
                type="button"
                title="复制建表 DDL"
                onClick={() => onCopyDDL(target.ddl, target.tableName)}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              >
                <Copy className="h-3 w-3" />
                <span>复制 DDL</span>
              </button>
              {onPinPeek && (
                <button
                  type="button"
                  title="固定为悬浮表结构预览窗口（可拖动，支持同时对照多张表）"
                  onClick={() => onPinPeek(target, target.anchorRect)}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)] cursor-pointer transition-colors"
                >
                  <Pin className="h-3 w-3" />
                  <span>固定表结构预览</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="my-2 border-t border-[var(--border-subtle)]" />

      <SQLDDLSearchBody
        resetKey={`hover:${target.database}:${target.tableName}`}
        ddl={target.ddl}
        loading={target.loading}
        error={target.error}
        tableName={target.tableName}
        maxDdlHeight={pos.maxDdlHeight}
        editorFontSize={editorFontSize}
        editorFontFamily={editorFontFamily}
        onColorized={handleColorized}
        onSearchFocusChange={onSearchFocusChange}
        onRequestClose={onClose}
      />
    </div>
  );
};

interface SQLPinnedPeekWindowProps {
  peek: PinnedTablePeek;
  editorFontSize: number;
  editorFontFamily: string;
  onFocus: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
  onClose: (id: string) => void;
  onCopyDDL: (ddl: string, tableName: string) => void;
}

const SQLPinnedPeekWindow: React.FC<SQLPinnedPeekWindowProps> = ({
  peek,
  editorFontSize,
  editorFontFamily,
  onFocus,
  onMove,
  onClose,
  onCopyDDL,
}) => {
  const { title, metaText } = formatTableHeaderMeta(peek);

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    onFocus(peek.id);

    const startX = e.clientX;
    const startY = e.clientY;
    const originX = peek.x;
    const originY = peek.y;

    const onPointerMove = (ev: PointerEvent) => {
      const nextX = Math.max(8, Math.min(originX + (ev.clientX - startX), window.innerWidth - 180));
      const nextY = Math.max(8, Math.min(originY + (ev.clientY - startY), window.innerHeight - 60));
      onMove(peek.id, nextX, nextY);
    };
    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  };

  return (
    <div
      onPointerDown={() => onFocus(peek.id)}
      style={{
        left: `${peek.x}px`,
        top: `${peek.y}px`,
        zIndex: peek.zIndex,
        resize: 'both',
      }}
      className="devdock-glass devdock-pop fixed flex h-[380px] min-h-[220px] w-[min(560px,calc(100vw-24px))] min-w-[320px] max-w-[calc(100vw-16px)] max-h-[calc(100vh-24px)] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs shadow-[var(--shadow-elevated)]"
    >
      {/* Draggable header */}
      <div
        onPointerDown={handleHeaderPointerDown}
        title="按住标题栏可拖动位置，右下角可缩放大小"
        className="flex shrink-0 cursor-move items-start justify-between gap-3 select-none"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Pin className="h-3 w-3 shrink-0 text-[var(--accent)]" />
            <span className="font-mono-code text-[13px] font-semibold text-[var(--text-primary)] truncate">
              {title}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{metaText}</div>
          {peek.comment && (
            <div className="mt-0.5 max-h-10 overflow-auto text-[11px] text-[var(--text-secondary)]">
              {peek.comment}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            title="复制建表 DDL"
            onClick={() => onCopyDDL(peek.ddl, peek.tableName)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            <Copy className="h-3 w-3" />
            <span>复制 DDL</span>
          </button>
          <button
            type="button"
            title="关闭预览窗口"
            aria-label={`关闭 ${peek.tableName} 预览`}
            onClick={() => onClose(peek.id)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="my-2 shrink-0 border-t border-[var(--border-subtle)]" />

      <SQLDDLSearchBody
        resetKey={`pinned:${peek.id}`}
        ddl={peek.ddl}
        tableName={peek.tableName}
        fillHeight
        editorFontSize={editorFontSize}
        editorFontFamily={editorFontFamily}
        onRequestClose={() => onClose(peek.id)}
      />
    </div>
  );
};

interface SQLPinnedPeekLayerProps {
  peeks: PinnedTablePeek[];
  editorFontSize: number;
  editorFontFamily: string;
  onFocus: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
  onClose: (id: string) => void;
  onCopyDDL: (ddl: string, tableName: string) => void;
}

export const SQLPinnedPeekLayer: React.FC<SQLPinnedPeekLayerProps> = ({
  peeks,
  editorFontSize,
  editorFontFamily,
  onFocus,
  onMove,
  onClose,
  onCopyDDL,
}) => {
  if (peeks.length === 0) return null;
  return (
    <>
      {peeks.map((peek) => (
        <SQLPinnedPeekWindow
          key={peek.id}
          peek={peek}
          editorFontSize={editorFontSize}
          editorFontFamily={editorFontFamily}
          onFocus={onFocus}
          onMove={onMove}
          onClose={onClose}
          onCopyDDL={onCopyDDL}
        />
      ))}
    </>
  );
};
