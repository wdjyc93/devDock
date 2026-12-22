export function isNumericSQLType(colType?: string): boolean {
  if (!colType) return false;
  const upper = colType.toUpperCase();
  return /\b(BIGINT|INT|INTEGER|SMALLINT|TINYINT|MEDIUMINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|YEAR)\b/.test(
    upper
  );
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
