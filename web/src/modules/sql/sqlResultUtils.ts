import type { SQLColumnInfo } from '@/types';
import type { ParsedTableRefs, TableRef } from './sqlCompletion';

export function isNumericSQLType(colType?: string): boolean {
  if (!colType) return false;
  const upper = colType.toUpperCase();
  return /\b(BIGINT|INT|INTEGER|SMALLINT|TINYINT|MEDIUMINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|YEAR)\b/.test(
    upper
  );
}

export function getSQLTypeTextClass(colType?: string): string {
  if (!colType) return 'text-[var(--text-muted)]';
  const upper = colType.toUpperCase();
  if (isNumericSQLType(upper)) return 'text-[var(--accent)]';
  if (/\b(VARCHAR|CHAR|TEXT|LONGTEXT|MEDIUMTEXT|TINYTEXT|ENUM|SET)\b/.test(upper)) {
    return 'text-[var(--ds-es)]';
  }
  if (/\b(DATE|DATETIME|TIMESTAMP|TIME)\b/.test(upper)) {
    return 'text-[var(--warning)]';
  }
  return 'text-[var(--text-muted)]';
}

export function extractTableTargetFromSQL(
  sql?: string
): { db?: string; table: string } | null {
  if (!sql) return null;
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ');
  const m = /\bFROM\s+(?:`([^`]+)`|"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))(?:\s*\.\s*(?:`([^`]+)`|"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*)))?/i.exec(
    stripped
  );
  if (!m) return null;
  const first = m[1] || m[2] || m[3];
  const second = m[4] || m[5] || m[6];
  if (!first) return null;
  if (second) {
    return { db: first, table: second };
  }
  return { table: first };
}

export function extractSingleTableTargetFromSQL(
  sql?: string
): { db?: string; table: string } | null {
  if (!sql) return null;
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ')
    .trim();
  if (!stripped) return null;
  if (/^(SHOW|EXPLAIN|SET|USE)\b/i.test(stripped)) return null;
  if (/\b(JOIN|UNION)\b/i.test(stripped)) return null;
  return extractTableTargetFromSQL(stripped);
}

export function quoteIdent(name: string): string {
  return '`' + name.replace(/`/g, '``') + '`';
}

export function formatTableRef(target: { db?: string; table: string } | null): string {
  if (!target?.table) return '`table_name`';
  if (target.db) {
    return `${quoteIdent(target.db)}.${quoteIdent(target.table)}`;
  }
  return quoteIdent(target.table);
}

export function formatSQLValue(val: unknown, colType?: string): string {
  if (val === null || val === undefined) {
    return 'NULL';
  }
  if (typeof val === 'boolean') {
    return val ? '1' : '0';
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }
  const str = String(val);
  if (isNumericSQLType(colType) && /^-?\d+(?:\.\d+)?$/.test(str)) {
    return str;
  }
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/\0/g, '\\0')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/'/g, "''");
  return `'${escaped}'`;
}

export function buildInsertSQL(
  tableRef: string,
  columns: string[],
  columnTypes: string[],
  rows: Record<string, unknown>[]
): string {
  if (columns.length === 0 || rows.length === 0) return '';
  const colList = columns.map(quoteIdent).join(', ');
  return rows
    .map((row) => {
      const vals = columns
        .map((col, idx) => formatSQLValue(row[col], columnTypes[idx]))
        .join(', ');
      return `INSERT INTO ${tableRef} (${colList}) VALUES (${vals});`;
    })
    .join('\n');
}

export function buildUpdateSQL(
  tableRef: string,
  columns: string[],
  columnTypes: string[],
  primaryKeyColumns: string[],
  rows: Record<string, unknown>[]
): string {
  if (columns.length === 0 || rows.length === 0) return '';
  const colTypeMap = new Map<string, string>();
  columns.forEach((c, idx) => colTypeMap.set(c, columnTypes[idx] || ''));

  const validPKs = primaryKeyColumns.filter((pk) => columns.includes(pk));
  let whereCols = validPKs;
  if (whereCols.length === 0) {
    const idCol = columns.find((c) => c.toLowerCase() === 'id');
    whereCols = idCol ? [idCol] : columns;
  }
  const whereSet = new Set(whereCols);
  const setCols = columns.filter((c) => !whereSet.has(c));
  const effectiveSetCols = setCols.length > 0 ? setCols : columns;

  return rows
    .map((row) => {
      const setClause = effectiveSetCols
        .map((col) => `${quoteIdent(col)} = ${formatSQLValue(row[col], colTypeMap.get(col))}`)
        .join(', ');
      const whereClause = whereCols
        .map((col) => {
          const v = row[col];
          if (v === null || v === undefined) {
            return `${quoteIdent(col)} IS NULL`;
          }
          return `${quoteIdent(col)} = ${formatSQLValue(v, colTypeMap.get(col))}`;
        })
        .join(' AND ');
      return `UPDATE ${tableRef} SET ${setClause} WHERE ${whereClause};`;
    })
    .join('\n');
}

function splitTopLevelCommas(exprList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let start = 0;
  for (let i = 0; i < exprList.length; i++) {
    const ch = exprList[i];
    const next = i + 1 < exprList.length ? exprList[i + 1] : '';
    if (inSingle) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === "'") {
        if (next === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') {
        if (next === '"') i++;
        else inDouble = false;
      }
      continue;
    }
    if (inBacktick) {
      if (ch === '`') {
        if (next === '`') i++;
        else inBacktick = false;
      }
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inBacktick = true;
    else if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(exprList.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = exprList.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractTopLevelSelectClause(sql: string): string | null {
  const cleaned = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ');
  const mStart = /^\s*SELECT\b(?:\s+(?:DISTINCT|ALL|HIGH_PRIORITY|STRAIGHT_JOIN|SQL_SMALL_RESULT|SQL_BIG_RESULT|SQL_BUFFER_RESULT|SQL_NO_CACHE|SQL_CALC_FOUND_ROWS)\b)*/i.exec(
    cleaned
  );
  if (!mStart) return null;
  const bodyStart = mStart[0].length;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = bodyStart; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = i + 1 < cleaned.length ? cleaned[i + 1] : '';
    if (inSingle) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === "'") {
        if (next === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') {
        if (next === '"') i++;
        else inDouble = false;
      }
      continue;
    }
    if (inBacktick) {
      if (ch === '`') {
        if (next === '`') i++;
        else inBacktick = false;
      }
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inBacktick = true;
    else if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    else if (depth === 0 && /[A-Za-z]/.test(ch)) {
      const prev = i > 0 ? cleaned[i - 1] : ' ';
      if (!/[A-Za-z0-9_$]/.test(prev) && /^FROM\b/i.test(cleaned.slice(i))) {
        return cleaned.slice(bodyStart, i).trim();
      }
    }
  }
  return null;
}

function unquoteSQLIdent(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('`') && s.endsWith('`')) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

function findColumnMeta(cols: SQLColumnInfo[], colName: string): SQLColumnInfo | undefined {
  const exact = cols.find((c) => c.name === colName);
  if (exact) return exact;
  const lower = colName.toLowerCase();
  return cols.find((c) => c.name.toLowerCase() === lower);
}

function resolveRefByQualifier(
  qualifier: string,
  refs: ParsedTableRefs
): TableRef | undefined {
  const qLower = unquoteSQLIdent(qualifier).toLowerCase();
  const byAlias = refs.aliasToRef.get(qLower);
  if (byAlias) return byAlias;
  return refs.referencedRefs.find((r) => r.table.toLowerCase() === qLower);
}

/**
 * Resolve SQLColumnInfo for each column position in `resultColumns`, supporting both
 * single-table queries and multi-table JOINs (including `SELECT *`, `alias.*`,
 * qualified `a.col`, and column aliases `a.col AS alias`).
 */
export function resolveResultColumnMetas(
  executedSQL: string | undefined,
  resultColumns: string[],
  refs: ParsedTableRefs | null,
  getColsForRef: (ref: TableRef) => SQLColumnInfo[]
): Array<SQLColumnInfo | undefined> {
  if (!refs || refs.referencedRefs.length === 0 || resultColumns.length === 0) {
    return resultColumns.map(() => undefined);
  }

  // Fast path: positional projection resolution for SELECT statements
  if (executedSQL) {
    const selectClause = extractTopLevelSelectClause(executedSQL);
    if (selectClause) {
      const items = splitTopLevelCommas(selectClause);
      const expanded: Array<SQLColumnInfo | undefined> = [];
      let canExpandCleanly = true;

      for (const item of items) {
        if (item === '*') {
          let allExpanded = true;
          for (const r of refs.referencedRefs) {
            const cols = getColsForRef(r);
            if (cols.length === 0) {
              allExpanded = false;
              break;
            }
            expanded.push(...cols);
          }
          if (!allExpanded) {
            canExpandCleanly = false;
            break;
          }
          continue;
        }

        const qualStar = /^(?:(?:`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?(`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*\*$/.exec(
          item
        );
        if (qualStar) {
          const ref = resolveRefByQualifier(qualStar[1], refs);
          const cols = ref ? getColsForRef(ref) : [];
          if (!ref || cols.length === 0) {
            canExpandCleanly = false;
            break;
          }
          expanded.push(...cols);
          continue;
        }

        // Strip trailing `AS alias` or `alias`
        const withoutAlias = item
          .replace(/\s+AS\s+(?:`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s*$/i, '')
          .replace(/\s+(?:`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s*$/, (m) => {
            // Only strip space+alias if preceding expression isn't a trailing keyword
            return /\b(?:FROM|END|NULL|TRUE|FALSE)\s*$/i.test(item.slice(0, -m.length)) ? m : '';
          })
          .trim();

        const qualCol = /^(?:(?:`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?(`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*(`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)$/.exec(
          withoutAlias
        );
        if (qualCol) {
          const ref = resolveRefByQualifier(qualCol[1], refs);
          const colName = unquoteSQLIdent(qualCol[2]);
          expanded.push(ref ? findColumnMeta(getColsForRef(ref), colName) : undefined);
          continue;
        }

        const bareCol = /^(`[^`]+`|"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)$/.exec(withoutAlias);
        if (bareCol) {
          const colName = unquoteSQLIdent(bareCol[1]);
          let found: SQLColumnInfo | undefined;
          for (const r of refs.referencedRefs) {
            found = findColumnMeta(getColsForRef(r), colName);
            if (found) break;
          }
          expanded.push(found);
          continue;
        }

        // Computed expression (e.g., COUNT(*), COALESCE(...))
        expanded.push(undefined);
      }

      if (canExpandCleanly && expanded.length === resultColumns.length) {
        return expanded;
      }
    }
  }

  // Fallback: match each result column by name across referenced tables in order,
  // tracking already-consumed (table, col) pairs so duplicate names (e.g. a.Id & b.Id)
  // match their respective tables rather than colliding.
  const consumed = new Set<string>();
  return resultColumns.map((colName) => {
    const lowerCol = colName.toLowerCase();
    for (let tIdx = 0; tIdx < refs.referencedRefs.length; tIdx++) {
      const ref = refs.referencedRefs[tIdx];
      const match = findColumnMeta(getColsForRef(ref), colName);
      if (!match) continue;
      const key = `${tIdx}::${lowerCol}`;
      if (!consumed.has(key)) {
        consumed.add(key);
        return match;
      }
    }
    for (const ref of refs.referencedRefs) {
      const match = findColumnMeta(getColsForRef(ref), colName);
      if (match) return match;
    }
    return undefined;
  });
}
