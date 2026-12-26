import type { SQLColumnInfo } from '@/types';

/**
 * Strip noisy MySQL charset / collation / auto_increment counter clauses from
 * SHOW CREATE TABLE output for cleaner quick-look DDL display.
 */
export function sanitizeHoverDDL(ddl: string): string {
  return ddl
    .replace(/\s+DEFAULT\s+CHARSET\s*=\s*\w+(?:\s+COLLATE\s*=\s*\w+)?/gi, '')
    .replace(/\s+DEFAULT\s+CHARACTER\s+SET\s+\w+(?:\s+COLLATE\s+\w+)?/gi, '')
    .replace(/\s+CHARACTER\s+SET\s+\w+(?:\s+COLLATE\s+\w+)?/gi, '')
    .replace(/\s+CHARSET\s*=\s*\w+/gi, '')
    .replace(/\s+COLLATE(?:\s*=\s*|\s+)\w+/gi, '')
    .replace(/\s+AUTO_INCREMENT\s*=\s*\d+/gi, '')
    .trim();
}

function escapeSQLStringLiteral(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

function formatDefaultExpr(value: string): string {
  const trimmed = value.trim();
  if (/^'.*'$/.test(trimmed)) return trimmed;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return trimmed;
  if (/^(NULL|TRUE|FALSE|CURRENT_TIMESTAMP(?:\(\d*\))?)$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return escapeSQLStringLiteral(trimmed);
}

/**
 * Build a fallback CREATE TABLE DDL string from column metadata when SHOW CREATE TABLE
 * is unavailable or returns empty DDL.
 */
export function buildFallbackDDL(
  tableName: string,
  columns: SQLColumnInfo[],
  comment?: string
): string {
  const escapedTbl = tableName.replace(/`/g, '``');
  if (columns.length === 0) {
    return `CREATE TABLE \`${escapedTbl}\` ();`;
  }
  const pks = columns.filter((c) => c.primary_key).map((c) => `\`${c.name.replace(/`/g, '``')}\``);
  const lines = columns.map((c) => {
    const parts = [`  \`${c.name.replace(/`/g, '``')}\` ${c.data_type}`];
    parts.push(c.nullable ? 'NULL' : 'NOT NULL');
    if (c.default_val !== undefined && c.default_val !== '') {
      parts.push(`DEFAULT ${formatDefaultExpr(c.default_val)}`);
    }
    if (c.comment) {
      parts.push(`COMMENT ${escapeSQLStringLiteral(c.comment)}`);
    }
    return parts.join(' ');
  });
  if (pks.length > 0) {
    lines.push(`  PRIMARY KEY (${pks.join(', ')})`);
  }
  const tail = comment ? ` COMMENT=${escapeSQLStringLiteral(comment)}` : '';
  return `CREATE TABLE \`${escapedTbl}\` (\n${lines.join(',\n')}\n)${tail};`;
}

function formatSQLOutsideQuotes(sql: string): string {
  const clauseSet = new Set([
    'SELECT',
    'FROM',
    'WHERE',
    'GROUP BY',
    'HAVING',
    'ORDER BY',
    'LIMIT',
    'OFFSET',
    'LEFT JOIN',
    'RIGHT JOIN',
    'INNER JOIN',
    'CROSS JOIN',
    'JOIN',
    'UNION ALL',
    'UNION',
  ]);
  const tokens: Array<{ text: string; isCode: boolean }> = [];
  let i = 0;
  let buf = '';
  const flushCode = () => {
    if (buf) {
      tokens.push({ text: buf, isCode: true });
      buf = '';
    }
  };
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      flushCode();
      const quote = ch;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === '\\' && quote !== '`') {
          j += 2;
          continue;
        }
        if (sql[j] === quote) {
          if (j + 1 < sql.length && sql[j + 1] === quote) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      tokens.push({ text: sql.slice(i, j), isCode: false });
      i = j;
      continue;
    }
    buf += ch;
    i++;
  }
  flushCode();

  let out = '';
  for (const tok of tokens) {
    if (!tok.isCode) {
      out += tok.text;
      continue;
    }
    let seg = tok.text.replace(/\s+/g, ' ');
    for (const kw of clauseSet) {
      const re = new RegExp(`\\b${kw.replace(/ /g, '\\s+')}\\b`, 'gi');
      seg = seg.replace(re, `\n${kw}`);
    }
    seg = seg.replace(/\b(AND|OR)\b/gi, '\n  $1');
    out += seg;
  }
  return out.replace(/^\n+/, '').replace(/\n{2,}/g, '\n').trim();
}

/**
 * Convert MySQL `SHOW CREATE VIEW` output into a clean, re-runnable
 * `CREATE OR REPLACE VIEW ... AS ...` statement for viewing and editing.
 */
export function buildEditableViewSQL(
  rawDDL: string,
  viewName: string,
  columns: SQLColumnInfo[] = []
): string {
  const escapedView = `\`${viewName.replace(/`/g, '``')}\``;
  const trimmed = rawDDL.trim();
  if (!trimmed) {
    const colList =
      columns.length > 0
        ? columns.map((c) => `\`${c.name.replace(/`/g, '``')}\``).join(', ')
        : '*';
    return `-- 未能读取到视图原始定义（可能缺少 SHOW VIEW 权限）\nCREATE OR REPLACE VIEW ${escapedView} AS\nSELECT ${colList};`;
  }

  const match = trimmed.match(
    /^CREATE\b[\s\S]*?\bVIEW\s+((?:`[^`]+`\.)?`[^`]+`|[a-zA-Z0-9_$.]+)(?:\s*\(([^)]+)\))?\s+AS\s+([\s\S]+)$/i
  );
  if (!match) {
    return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
  }

  const targetName = match[1];
  const colAliases = match[2] ? ` (${match[2].trim()})` : '';
  const body = match[3].trim().replace(/;+$/, '');
  const formattedBody = body.includes('\n') ? body : formatSQLOutsideQuotes(body);
  return `CREATE OR REPLACE VIEW ${targetName}${colAliases} AS\n${formattedBody};`;
}

export interface HoverSearchMatch {
  start: number;
  end: number;
}

/** Case-insensitive literal substring search across rendered DDL text. */
export function findHoverSearchMatches(text: string, query: string): HoverSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const haystack = text.toLowerCase();
  const matches: HoverSearchMatch[] = [];
  let from = 0;
  for (;;) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    matches.push({ start: idx, end: idx + needle.length });
    from = idx + needle.length;
  }
  return matches;
}

const MATCH_ATTR = 'data-sql-hover-match';
const MATCH_INDEX_ATTR = 'data-sql-hover-match-idx';
const ACTIVE_ATTR = 'data-sql-hover-active';

/**
 * Walk text nodes inside a syntax-highlighted DDL container and wrap literal matches
 * in `<mark>` elements without disturbing Monaco's `<span class="mtk...">` token nodes.
 */
export function applyHoverSearchHighlights(
  container: HTMLElement,
  matches: HoverSearchMatch[]
): HTMLElement[][] {
  if (matches.length === 0) return [];

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Array<{ node: Text; start: number; end: number }> = [];
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const len = text.data.length;
    textNodes.push({ node: text, start: offset, end: offset + len });
    offset += len;
  }

  const groups: HTMLElement[][] = Array.from({ length: matches.length }, () => []);
  let firstMatchIdx = 0;

  for (const { node, start, end } of textNodes) {
    while (firstMatchIdx < matches.length && matches[firstMatchIdx].end <= start) {
      firstMatchIdx++;
    }
    if (firstMatchIdx >= matches.length) break;
    if (start === end || matches[firstMatchIdx].start >= end) continue;

    const data = node.data;
    const fragment = document.createDocumentFragment();
    let cursor = 0;

    for (
      let matchIdx = firstMatchIdx;
      matchIdx < matches.length && matches[matchIdx].start < end;
      matchIdx++
    ) {
      const m = matches[matchIdx];
      const from = Math.max(m.start, start) - start;
      const to = Math.min(m.end, end) - start;
      if (from > cursor) {
        fragment.appendChild(document.createTextNode(data.slice(cursor, from)));
      }
      const mark = document.createElement('mark');
      mark.setAttribute(MATCH_ATTR, 'true');
      mark.setAttribute(MATCH_INDEX_ATTR, String(matchIdx));
      mark.className = 'devdock-sql-hover-mark';
      mark.textContent = data.slice(from, to);
      fragment.appendChild(mark);
      groups[matchIdx].push(mark);
      cursor = to;
    }

    if (cursor < data.length) {
      fragment.appendChild(document.createTextNode(data.slice(cursor)));
    }
    node.replaceWith(fragment);
  }

  return groups;
}

export function setHoverActiveMatch(
  groups: HTMLElement[][],
  prevIndex: number,
  nextIndex: number
): void {
  if (prevIndex >= 0 && groups[prevIndex]) {
    for (const el of groups[prevIndex]) {
      el.removeAttribute(ACTIVE_ATTR);
    }
  }
  if (nextIndex >= 0 && groups[nextIndex]) {
    for (const el of groups[nextIndex]) {
      el.setAttribute(ACTIVE_ATTR, 'true');
    }
    groups[nextIndex][0]?.scrollIntoView({ block: 'nearest' });
  }
}
