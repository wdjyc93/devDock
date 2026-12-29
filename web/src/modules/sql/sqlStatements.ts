export interface SQLStatementRange {
  index: number;
  /** Offset right after previous semicolon (or 0), including leading whitespace/comments. */
  hitFrom: number;
  /** Offset of the first executable SQL token (skipping leading whitespace & comments). */
  from: number;
  /** Offset right after the executable SQL body (excluding trailing semicolon/whitespace). */
  to: number;
  /** End offset for visual framing (includes trailing semicolon if present). */
  frameTo: number;
  /** 1-based line number of `from`. */
  startLine: number;
  /** 1-based line number of `frameTo`. */
  endLine: number;
  /** Trimmed executable SQL text (without trailing semicolon). */
  sql: string;
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function lineAtOffset(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo + 1;
}

/** Skip leading whitespace and SQL comments (--, #, /* ... *\/) inside [start, end). */
function skipLeadingCommentsAndSpace(text: string, start: number, end: number): number {
  let i = start;
  while (i < end) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '-' && i + 1 < end && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    if (ch === '#') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl >= end ? end : nl + 1;
      continue;
    }
    if (ch === '/' && i + 1 < end && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 || close + 2 > end ? end : close + 2;
      continue;
    }
    break;
  }
  return i;
}

/** Trim trailing whitespace inside [from, end). */
function trimEndWhitespace(text: string, from: number, end: number): number {
  let i = end;
  while (i > from) {
    const ch = text[i - 1];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i--;
    } else {
      break;
    }
  }
  return i;
}

/**
 * Split a SQL script into statement ranges with source offsets and 1-based line numbers.
 * Mirrors the backend `SplitSQLStatements` lexer while preserving exact character bounds
 * for gutter play buttons, active-statement framing, and cursor-based execution.
 */
export function splitSQLStatementRanges(text: string): SQLStatementRange[] {
  const ranges: SQLStatementRange[] = [];
  if (!text) return ranges;

  const lineStarts = buildLineStarts(text);
  const n = text.length;
  let segStart = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;

  const pushSegment = (segEnd: number, semicolonOffset: number | null) => {
    const from = skipLeadingCommentsAndSpace(text, segStart, segEnd);
    if (from >= segEnd) {
      return;
    }
    const to = trimEndWhitespace(text, from, segEnd);
    if (to <= from) {
      return;
    }
    const frameTo = semicolonOffset !== null ? semicolonOffset + 1 : to;
    const sql = text.slice(from, to);
    const startLine = lineAtOffset(lineStarts, from);
    const endLine = lineAtOffset(lineStarts, Math.max(from, frameTo - 1));
    ranges.push({
      index: ranges.length,
      hitFrom: segStart,
      from,
      to,
      frameTo,
      startLine,
      endLine,
      sql,
    });
  };

  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i++;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && i + 1 < n && text[i + 1] === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (inSingle) {
      if (ch === '\\' && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === "'") {
        if (i + 1 < n && text[i + 1] === "'") {
          i += 2;
          continue;
        }
        inSingle = false;
      }
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === '"') {
        if (i + 1 < n && text[i + 1] === '"') {
          i += 2;
          continue;
        }
        inDouble = false;
      }
      i++;
      continue;
    }
    if (inBacktick) {
      if (ch === '`') {
        if (i + 1 < n && text[i + 1] === '`') {
          i += 2;
          continue;
        }
        inBacktick = false;
      }
      i++;
      continue;
    }

    if (ch === '-' && i + 1 < n && text[i + 1] === '-') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '#') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && text[i + 1] === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      i++;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
      i++;
      continue;
    }
    if (ch === ';') {
      pushSegment(i, i);
      segStart = i + 1;
      i++;
      continue;
    }
    i++;
  }

  pushSegment(n, null);
  return ranges;
}

/**
 * Return the statement strictly active at `offset` (for visual framing).
 * Returns null when the cursor sits on a blank line between statements.
 */
export function findStatementAtOffset(
  ranges: readonly SQLStatementRange[],
  offset: number,
  text: string
): SQLStatementRange | null {
  if (ranges.length === 0) return null;

  for (const r of ranges) {
    if (offset >= r.from && offset <= r.frameTo) {
      return r;
    }
  }

  // Also treat leading indentation on `r.startLine` or trailing spaces after `;` on `r.endLine`
  // as belonging to `r`, unless another statement shares that line.
  const lineStarts = buildLineStarts(text);
  const cursorLine = lineAtOffset(lineStarts, Math.max(0, Math.min(offset, text.length)));
  for (let idx = 0; idx < ranges.length; idx++) {
    const r = ranges[idx];
    const prev = idx > 0 ? ranges[idx - 1] : null;
    const next = idx + 1 < ranges.length ? ranges[idx + 1] : null;
    if (
      cursorLine === r.startLine &&
      offset < r.from &&
      (!prev || prev.endLine < cursorLine || offset > prev.frameTo)
    ) {
      return r;
    }
    if (
      cursorLine === r.endLine &&
      offset > r.frameTo &&
      (!next || next.startLine > cursorLine || offset < next.from)
    ) {
      return r;
    }
  }

  return null;
}

/**
 * Resolve which statement to run when the user triggers "Run current statement".
 * Falls back to the nearest preceding statement when the cursor sits on a blank line.
 */
export function resolveStatementForRunCurrent(
  ranges: readonly SQLStatementRange[],
  offset: number,
  text: string
): SQLStatementRange | null {
  const exact = findStatementAtOffset(ranges, offset, text);
  if (exact) return exact;
  if (ranges.length === 0) return null;
  if (ranges.length === 1) return ranges[0];

  let preceding: SQLStatementRange | null = null;
  for (const r of ranges) {
    if (r.frameTo <= offset) {
      preceding = r;
    } else {
      break;
    }
  }
  return preceding || ranges[0];
}

const SQL_NON_OBJECT_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'TRUE',
  'FALSE',
  'AS',
  'ON',
  'USING',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'CROSS',
  'OUTER',
  'GROUP',
  'ORDER',
  'BY',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'ALL',
  'DISTINCT',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'REPLACE',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'TABLE',
  'VIEW',
  'DATABASE',
  'SHOW',
  'DESCRIBE',
  'DESC',
  'EXPLAIN',
  'ASC',
  'WITH',
  'LIKE',
  'BETWEEN',
  'EXISTS',
  'FORCE',
  'USE',
  'INDEX',
  'PRIMARY',
  'KEY',
  'DEFAULT',
  'COMMENT',
]);

export interface ExtractedSQLIdentifier {
  from: number;
  to: number;
  parts: string[];
  raw: string;
}

function isIdentChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  );
}

/** Check whether `offset` lies inside a SQL string literal or comment. */
function isInsideStringOrComment(text: string, targetOffset: number): boolean {
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  const n = Math.min(text.length, targetOffset + 1);
  let i = 0;

  while (i < n) {
    const ch = text[i];
    if (inLineComment) {
      if (i === targetOffset) return true;
      if (ch === '\n') inLineComment = false;
      i++;
      continue;
    }
    if (inBlockComment) {
      if (i === targetOffset) return true;
      if (ch === '*' && i + 1 < text.length && text[i + 1] === '/') {
        if (i + 1 === targetOffset) return true;
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (inSingle) {
      if (i === targetOffset) return true;
      if (ch === '\\' && i + 1 < text.length) {
        if (i + 1 === targetOffset) return true;
        i += 2;
        continue;
      }
      if (ch === "'") {
        if (i + 1 < text.length && text[i + 1] === "'") {
          if (i + 1 === targetOffset) return true;
          i += 2;
          continue;
        }
        inSingle = false;
      }
      i++;
      continue;
    }
    if (inDouble) {
      if (i === targetOffset) return true;
      if (ch === '\\' && i + 1 < text.length) {
        if (i + 1 === targetOffset) return true;
        i += 2;
        continue;
      }
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          if (i + 1 === targetOffset) return true;
          i += 2;
          continue;
        }
        inDouble = false;
      }
      i++;
      continue;
    }

    if (ch === '-' && i + 1 < text.length && text[i + 1] === '-') {
      inLineComment = true;
      if (i === targetOffset) return true;
      i += 2;
      continue;
    }
    if (ch === '#') {
      inLineComment = true;
      if (i === targetOffset) return true;
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '*') {
      inBlockComment = true;
      if (i === targetOffset) return true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      if (i === targetOffset) return true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      if (i === targetOffset) return true;
      i++;
      continue;
    }
    i++;
  }
  return false;
}

/**
 * Extract a potentially qualified SQL identifier (`tbl`, `` `tbl` ``, `db.tbl`, `alias.col`)
 * at `offset`. Returns null when hovering whitespace, punctuation, comments, strings, or keywords.
 */
export function extractSQLIdentifierAtOffset(
  text: string,
  offset: number
): ExtractedSQLIdentifier | null {
  if (!text || offset < 0 || offset >= text.length) return null;
  if (isInsideStringOrComment(text, offset)) return null;

  const ch = text[offset];
  if (!isIdentChar(ch) && ch !== '`' && ch !== '.') return null;

  const isTokenChar = (c: string) => isIdentChar(c) || c === '`' || c === '.';
  let from = offset;
  while (from > 0 && isTokenChar(text[from - 1])) {
    from--;
  }
  let to = offset + 1;
  while (to < text.length && isTokenChar(text[to])) {
    to++;
  }

  const raw = text.slice(from, to);
  if (!raw || raw.startsWith('.') || raw.endsWith('.')) return null;

  const segments = raw.split('.');
  const parts: string[] = [];
  for (const seg of segments) {
    const clean = seg.replace(/^`|`$/g, '').trim();
    if (!clean) return null;
    parts.push(clean);
  }
  if (parts.length === 0) return null;

  if (parts.length === 1 && !raw.includes('`')) {
    if (/^\d+$/.test(parts[0])) return null;
    if (SQL_NON_OBJECT_KEYWORDS.has(parts[0].toUpperCase())) return null;
  }

  return { from, to, parts, raw };
}

interface TopLevelWordToken {
  word: string;
  start: number;
  end: number;
}

function scanTopLevelWordTokens(sql: string): TopLevelWordToken[] {
  const tokens: TopLevelWordToken[] = [];
  const n = sql.length;
  let i = 0;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < n) {
    const ch = sql[i];
    const next = i + 1 < n ? sql[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i++;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (inSingle) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === "'") {
        if (next === "'") {
          i += 2;
          continue;
        }
        inSingle = false;
      }
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        if (next === '"') {
          i += 2;
          continue;
        }
        inDouble = false;
      }
      i++;
      continue;
    }
    if (inBacktick) {
      if (ch === '`' && next === '`') {
        i += 2;
        continue;
      }
      if (ch === '`') inBacktick = false;
      i++;
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '#') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      i++;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
      i++;
      continue;
    }

    if (ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (depth > 0) depth--;
      i++;
      continue;
    }

    if (depth === 0 && /[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[A-Za-z0-9_]/.test(sql[i])) i++;
      tokens.push({ word: sql.slice(start, i).toUpperCase(), start, end: i });
      continue;
    }
    i++;
  }
  return tokens;
}

/**
 * Build a `SELECT COUNT(*)` query for a single SELECT / WITH statement by removing
 * any trailing outer LIMIT (and outer ORDER BY when safe) to obtain total matching rows.
 */
export function buildCountQuerySQL(
  rawSQL: string
): { countSQL: string; hasExplicitLimit: boolean } | null {
  const ranges = splitSQLStatementRanges(rawSQL);
  if (ranges.length !== 1) return null;

  let body = ranges[0].sql.trim();
  const tokens = scanTopLevelWordTokens(body);
  if (tokens.length === 0) return null;

  const first = tokens[0].word;
  if (first !== 'SELECT' && first !== 'WITH') return null;
  if (tokens.some((t) => t.word === 'INTO' || t.word === 'PROCEDURE')) return null;

  let hasExplicitLimit = false;
  let cutEnd = body.length;

  for (let idx = tokens.length - 1; idx >= 0; idx--) {
    if (tokens[idx].word === 'LIMIT') {
      hasExplicitLimit = true;
      cutEnd = tokens[idx].start;
      break;
    }
  }

  body = body.slice(0, cutEnd).trim();
  const bodyTokens = scanTopLevelWordTokens(body);

  // Drop trailing top-level ORDER BY to avoid sorting rows solely for COUNT(*).
  for (let idx = bodyTokens.length - 2; idx >= 0; idx--) {
    if (bodyTokens[idx].word === 'ORDER' && bodyTokens[idx + 1].word === 'BY') {
      body = body.slice(0, bodyTokens[idx].start).trim();
      break;
    }
  }

  // Replace simple SELECT projection with `1` to prevent duplicate column names on JOINs
  // and avoid materializing wide LOB columns when counting.
  const finalTokens = scanTopLevelWordTokens(body);
  const hasUnion = finalTokens.some(
    (t) => t.word === 'UNION' || t.word === 'INTERSECT' || t.word === 'EXCEPT'
  );
  const hasDistinct = finalTokens.some((t) => t.word === 'DISTINCT');
  const hasHaving = finalTokens.some((t) => t.word === 'HAVING');
  if (first === 'SELECT' && !hasUnion && !hasDistinct && !hasHaving) {
    const selectTok = finalTokens[0];
    const fromTok = finalTokens.find((t) => t.word === 'FROM');
    if (selectTok && fromTok && fromTok.start > selectTok.end) {
      const projection = body.slice(selectTok.end, fromTok.start);
      if (!projection.includes(':=')) {
        body = `${body.slice(0, selectTok.end)} 1 ${body.slice(fromTok.start)}`;
      }
    }
  }

  return {
    countSQL: `SELECT COUNT(*) AS __total_rows FROM (${body}) AS __devdock_cnt`,
    hasExplicitLimit,
  };
}

/**
 * Extract the numeric row limit from a trailing top-level LIMIT clause of a single
 * SELECT / WITH query (supporting `LIMIT n`, `LIMIT n OFFSET m`, and MySQL `LIMIT m, n`).
 * Returns null when there is no top-level numeric LIMIT.
 */
export function extractTopLevelLimit(rawSQL: string): number | null {
  const ranges = splitSQLStatementRanges(rawSQL);
  if (ranges.length !== 1) return null;

  const body = ranges[0].sql.trim();
  const tokens = scanTopLevelWordTokens(body);
  if (tokens.length === 0) return null;

  const first = tokens[0].word;
  if (first !== 'SELECT' && first !== 'WITH') return null;

  for (let idx = tokens.length - 1; idx >= 0; idx--) {
    if (tokens[idx].word === 'LIMIT') {
      const rest = body
        .slice(tokens[idx].end)
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/--[^\n]*/g, ' ')
        .replace(/#[^\n]*/g, ' ');
      const match = rest.match(/^\s*(\d+)(?:\s*,\s*(\d+))?/);
      if (!match) return null;
      const num = Number(match[2] ?? match[1]);
      return Number.isFinite(num) && num > 0 ? num : null;
    }
  }
  return null;
}
