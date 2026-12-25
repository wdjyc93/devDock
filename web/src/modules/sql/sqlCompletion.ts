import type * as Monaco from 'monaco-editor';
import type { SQLColumnInfo, SQLTableInfo } from '@/types';

export interface SQLCompletionSchema {
  activeDB: string;
  databases: string[];
  tables: SQLTableInfo[];
  columnsByTable: Record<string, SQLColumnInfo[]>;
  fetchTableColumns?: (tableName: string, dbName?: string) => Promise<SQLColumnInfo[]>;
  fetchDatabaseTables?: (dbName: string) => Promise<SQLTableInfo[]>;
  getCachedTableColumns?: (tableName: string, dbName?: string) => SQLColumnInfo[] | undefined;
}

interface PreparedSQLCompletionSchema extends SQLCompletionSchema {
  databaseLookup: Map<string, string>;
  tableLookup: Map<string, string>;
  tableDetails: Map<string, string>;
}

const schemaByModelUri = new Map<string, PreparedSQLCompletionSchema>();
const registeredMonacos = new WeakSet<typeof Monaco>();

const MYSQL_KEYWORDS = [
  'SELECT',
  'DISTINCT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'NOT IN',
  'EXISTS',
  'NOT EXISTS',
  'BETWEEN',
  'LIKE',
  'IS NULL',
  'IS NOT NULL',
  'AS',
  'JOIN',
  'INNER JOIN',
  'LEFT JOIN',
  'RIGHT JOIN',
  'CROSS JOIN',
  'ON',
  'USING',
  'GROUP BY',
  'HAVING',
  'ORDER BY',
  'ASC',
  'DESC',
  'LIMIT',
  'OFFSET',
  'UNION',
  'UNION ALL',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'INSERT INTO',
  'VALUES',
  'ON DUPLICATE KEY UPDATE',
  'UPDATE',
  'SET',
  'DELETE FROM',
  'REPLACE INTO',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
  'TRUNCATE TABLE',
  'SHOW DATABASES',
  'SHOW TABLES',
  'SHOW CREATE TABLE',
  'SHOW INDEX FROM',
  'SHOW PROCESSLIST',
  'DESCRIBE',
  'EXPLAIN',
  'WITH',
  'OVER',
  'PARTITION BY',
  'FORCE INDEX',
  'USE INDEX',
  'TRUE',
  'FALSE',
  'NULL',
];

const POST_TABLE_KEYWORDS = [
  'WHERE',
  'LEFT JOIN',
  'INNER JOIN',
  'RIGHT JOIN',
  'JOIN',
  'GROUP BY',
  'ORDER BY',
  'HAVING',
  'LIMIT',
  'AS',
  'ON',
  'SET',
  'UNION ALL',
  'FORCE INDEX',
];

interface SQLFunctionDef {
  name: string;
  snippet: string;
  signature: string;
  doc: string;
}

const MYSQL_FUNCTIONS: SQLFunctionDef[] = [
  { name: 'COUNT', snippet: 'COUNT(${1:*})', signature: 'COUNT(expr)', doc: '统计非 NULL 行数' },
  { name: 'SUM', snippet: 'SUM(${1:col})', signature: 'SUM(expr)', doc: '求和' },
  { name: 'AVG', snippet: 'AVG(${1:col})', signature: 'AVG(expr)', doc: '求平均值' },
  { name: 'MIN', snippet: 'MIN(${1:col})', signature: 'MIN(expr)', doc: '求最小值' },
  { name: 'MAX', snippet: 'MAX(${1:col})', signature: 'MAX(expr)', doc: '求最大值' },
  { name: 'COALESCE', snippet: 'COALESCE(${1:val1}, ${2:val2})', signature: 'COALESCE(v1, v2, ...)', doc: '返回第一个非 NULL 值' },
  { name: 'IFNULL', snippet: 'IFNULL(${1:expr}, ${2:alt})', signature: 'IFNULL(expr, alt)', doc: '为 NULL 时返回替代值' },
  { name: 'IF', snippet: 'IF(${1:cond}, ${2:true_val}, ${3:false_val})', signature: 'IF(cond, t, f)', doc: '条件三元表达式' },
  { name: 'CONCAT', snippet: 'CONCAT(${1:str1}, ${2:str2})', signature: 'CONCAT(s1, s2, ...)', doc: '拼接字符串' },
  { name: 'CONCAT_WS', snippet: "CONCAT_WS('${1:,}', ${2:str1}, ${3:str2})", signature: 'CONCAT_WS(sep, s1, ...)', doc: '带分隔符拼接字符串' },
  { name: 'GROUP_CONCAT', snippet: 'GROUP_CONCAT(${1:col})', signature: 'GROUP_CONCAT(expr)', doc: '将分组内多行值拼接为字符串' },
  { name: 'SUBSTRING', snippet: 'SUBSTRING(${1:str}, ${2:1}, ${3:10})', signature: 'SUBSTRING(str, pos, len)', doc: '截取子字符串' },
  { name: 'TRIM', snippet: 'TRIM(${1:str})', signature: 'TRIM(str)', doc: '去除首尾空白' },
  { name: 'LOWER', snippet: 'LOWER(${1:str})', signature: 'LOWER(str)', doc: '转为小写' },
  { name: 'UPPER', snippet: 'UPPER(${1:str})', signature: 'UPPER(str)', doc: '转为大写' },
  { name: 'LENGTH', snippet: 'LENGTH(${1:str})', signature: 'LENGTH(str)', doc: '返回字节长度' },
  { name: 'CHAR_LENGTH', snippet: 'CHAR_LENGTH(${1:str})', signature: 'CHAR_LENGTH(str)', doc: '返回字符数' },
  { name: 'REPLACE', snippet: "REPLACE(${1:str}, '${2:from}', '${3:to}')", signature: 'REPLACE(str, from, to)', doc: '替换子串' },
  { name: 'ROUND', snippet: 'ROUND(${1:num}, ${2:2})', signature: 'ROUND(x, d)', doc: '四舍五入保留 d 位小数' },
  { name: 'CAST', snippet: 'CAST(${1:expr} AS ${2:CHAR})', signature: 'CAST(expr AS type)', doc: '类型转换' },
  { name: 'NOW', snippet: 'NOW()', signature: 'NOW()', doc: '当前日期时间' },
  { name: 'CURDATE', snippet: 'CURDATE()', signature: 'CURDATE()', doc: '当前日期' },
  { name: 'DATE_FORMAT', snippet: "DATE_FORMAT(${1:col}, '${2:%Y-%m-%d %H:%i:%s}')", signature: 'DATE_FORMAT(date, fmt)', doc: '格式化日期时间' },
  { name: 'DATE_ADD', snippet: 'DATE_ADD(${1:NOW()}, INTERVAL ${2:1} ${3:DAY})', signature: 'DATE_ADD(date, INTERVAL n unit)', doc: '日期加减' },
  { name: 'DATE_SUB', snippet: 'DATE_SUB(${1:NOW()}, INTERVAL ${2:7} ${3:DAY})', signature: 'DATE_SUB(date, INTERVAL n unit)', doc: '日期减去指定间隔' },
  { name: 'DATEDIFF', snippet: 'DATEDIFF(${1:end_date}, ${2:start_date})', signature: 'DATEDIFF(d1, d2)', doc: '计算两个日期相差天数' },
  { name: 'UNIX_TIMESTAMP', snippet: 'UNIX_TIMESTAMP(${1:col})', signature: 'UNIX_TIMESTAMP([date])', doc: '转为秒级 Unix 时间戳' },
  { name: 'FROM_UNIXTIME', snippet: 'FROM_UNIXTIME(${1:ts})', signature: 'FROM_UNIXTIME(ts)', doc: 'Unix 时间戳转日期时间' },
  { name: 'JSON_EXTRACT', snippet: "JSON_EXTRACT(${1:col}, '${2:$.key}')", signature: 'JSON_EXTRACT(doc, path)', doc: '提取 JSON 字段' },
  { name: 'JSON_UNQUOTE', snippet: 'JSON_UNQUOTE(${1:expr})', signature: 'JSON_UNQUOTE(val)', doc: '去除 JSON 字符串引号' },
  { name: 'ROW_NUMBER', snippet: 'ROW_NUMBER() OVER (PARTITION BY ${1:col} ORDER BY ${2:id} DESC)', signature: 'ROW_NUMBER() OVER (...)', doc: '窗口行号函数' },
];

interface SQLSnippetDef {
  label: string;
  insertText: string;
  detail: string;
}

const MYSQL_SNIPPETS: SQLSnippetDef[] = [
  {
    label: 'sel',
    insertText: 'SELECT ${1:*}\nFROM ${2:table_name}\nWHERE ${3:1 = 1}\nLIMIT ${4:100};',
    detail: '模板：SELECT ... FROM ... WHERE ... LIMIT',
  },
  {
    label: 'selc',
    insertText: 'SELECT COUNT(*) AS total\nFROM ${1:table_name}\nWHERE ${2:1 = 1};',
    detail: '模板：COUNT(*) 统计行数',
  },
  {
    label: 'selg',
    insertText:
      'SELECT ${1:column_name}, COUNT(*) AS cnt\nFROM ${2:table_name}\nGROUP BY ${1:column_name}\nORDER BY cnt DESC\nLIMIT ${3:50};',
    detail: '模板：GROUP BY 分组聚合统计',
  },
  {
    label: 'selj',
    insertText:
      'SELECT a.*, b.*\nFROM ${1:table_a} a\nLEFT JOIN ${2:table_b} b ON a.${3:id} = b.${4:a_id}\nWHERE ${5:1 = 1}\nLIMIT ${6:100};',
    detail: '模板：LEFT JOIN 联表查询',
  },
  {
    label: 'ins',
    insertText: 'INSERT INTO ${1:table_name} (${2:col1, col2})\nVALUES (${3:val1, val2});',
    detail: '模板：INSERT INTO 插入数据',
  },
  {
    label: 'upd',
    insertText: 'UPDATE ${1:table_name}\nSET ${2:col} = ${3:val}\nWHERE ${4:id = 1};',
    detail: '模板：UPDATE ... SET ... WHERE',
  },
  {
    label: 'del',
    insertText: 'DELETE FROM ${1:table_name}\nWHERE ${2:id = 1};',
    detail: '模板：DELETE FROM ... WHERE',
  },
];

const NON_ALIAS_KEYWORDS = new Set([
  'WHERE',
  'ON',
  'USING',
  'SET',
  'LEFT',
  'RIGHT',
  'INNER',
  'OUTER',
  'FULL',
  'CROSS',
  'NATURAL',
  'STRAIGHT_JOIN',
  'JOIN',
  'GROUP',
  'ORDER',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'VALUES',
  'SELECT',
  'FROM',
  'AND',
  'OR',
  'NOT',
  'AS',
  'BY',
  'FORCE',
  'USE',
  'IGNORE',
  'PARTITION',
  'FOR',
  'LOCK',
  'INTO',
  'WINDOW',
]);

type ClauseContext = 'table' | 'post_table' | 'column' | 'general';

export function stripCommentsAndStrings(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ')
    .replace(/'(?:\\.|''|[^'])*'/g, "''")
    .replace(/"(?:\\.|""|[^"])*"/g, '""');
}

export function getCurrentStatement(fullText: string, cursorOffset: number): { statement: string; relativeOffset: number } {
  let start = 0;
  let end = fullText.length;
  let inQuote: string | null = null;

  for (let i = 0; i < fullText.length; i++) {
    const ch = fullText[i];
    if (inQuote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      inQuote = ch;
      continue;
    }
    if (ch === ';') {
      if (i < cursorOffset) {
        start = i + 1;
      } else {
        end = i;
        break;
      }
    }
  }

  return {
    statement: fullText.slice(start, end),
    relativeOffset: Math.max(0, cursorOffset - start),
  };
}

export interface TableRef {
  db?: string;
  table: string;
}

export interface ParsedTableRefs {
  aliasToRef: Map<string, TableRef>; // lower alias -> { db?, table }
  tableToAlias: Map<string, string>; // canonical table name -> display alias
  tableToDb: Map<string, string>; // lower table name -> canonical db name
  referencedRefs: TableRef[]; // referenced tables in order of appearance
}

export function parseTableReferences(
  statement: string,
  tableLookup: Map<string, string>,
  databaseLookup: Map<string, string>
): ParsedTableRefs {
  const cleaned = stripCommentsAndStrings(statement);
  const aliasToRef = new Map<string, TableRef>();
  const tableToAlias = new Map<string, string>();
  const tableToDb = new Map<string, string>();
  const referencedSet = new Set<string>();
  const referencedRefs: TableRef[] = [];

  const registerRef = (rawDb: string | undefined, rawTable: string, rawAlias?: string) => {
    const db = rawDb ? databaseLookup.get(rawDb.toLowerCase()) || rawDb : undefined;
    const canonical = db ? rawTable : tableLookup.get(rawTable.toLowerCase()) || rawTable;
    const dedupeKey = `${(db || '').toLowerCase()}::${canonical.toLowerCase()}`;
    if (!referencedSet.has(dedupeKey)) {
      referencedSet.add(dedupeKey);
      referencedRefs.push({ db, table: canonical });
    }
    if (db && !tableToDb.has(canonical.toLowerCase())) {
      tableToDb.set(canonical.toLowerCase(), db);
    }
    if (rawAlias) {
      const upperAlias = rawAlias.toUpperCase();
      if (!NON_ALIAS_KEYWORDS.has(upperAlias)) {
        aliasToRef.set(rawAlias.toLowerCase(), { db, table: canonical });
        if (!tableToAlias.has(canonical)) {
          tableToAlias.set(canonical, rawAlias);
        }
      }
    }
  };

  // Match FROM / JOIN / UPDATE / INTO [db.]table [AS] [alias]
  const refRegex =
    /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:(?:`([^`]+)`|([a-zA-Z0-9_$]+))\s*\.\s*)?(?:`([^`]+)`|([a-zA-Z0-9_$]+))(?:\s+(?:AS\s+)?(?:`([^`]+)`|([a-zA-Z0-9_$]+)))?/gi;
  let m: RegExpExecArray | null;
  while ((m = refRegex.exec(cleaned)) !== null) {
    const rawDb = m[1] || m[2];
    const tbl = m[3] || m[4];
    const alias = m[5] || m[6];
    if (tbl && !NON_ALIAS_KEYWORDS.has(tbl.toUpperCase())) {
      registerRef(rawDb, tbl, alias);
    }
  }

  // Also parse comma-separated table lists in FROM clause: FROM a t1, other_db.b t2 WHERE ...
  const fromClauseRegex = /\bFROM\s+([\s\S]*?)(?:\bWHERE\b|\bJOIN\b|\bLEFT\b|\bRIGHT\b|\bINNER\b|\bCROSS\b|\bGROUP\b|\bORDER\b|\bHAVING\b|\bLIMIT\b|\bUNION\b|$)/gi;
  while ((m = fromClauseRegex.exec(cleaned)) !== null) {
    const segment = m[1];
    if (!segment.includes(',')) continue;
    const parts = segment.split(',');
    for (const part of parts) {
      const pm = part
        .trim()
        .match(/^(?:(?:`([^`]+)`|([a-zA-Z0-9_$]+))\s*\.\s*)?(?:`([^`]+)`|([a-zA-Z0-9_$]+))(?:\s+(?:AS\s+)?(?:`([^`]+)`|([a-zA-Z0-9_$]+)))?/i);
      if (pm) {
        const rawDb = pm[1] || pm[2];
        const tbl = pm[3] || pm[4];
        const alias = pm[5] || pm[6];
        if (tbl && !NON_ALIAS_KEYWORDS.has(tbl.toUpperCase())) {
          registerRef(rawDb, tbl, alias);
        }
      }
    }
  }

  return { aliasToRef, tableToAlias, tableToDb, referencedRefs };
}

function detectClauseContext(textBeforeCursor: string): ClauseContext {
  const cleaned = stripCommentsAndStrings(textBeforeCursor);
  const trimmedEnd = cleaned.trimEnd();
  if (!trimmedEnd) return 'general';

  // Find the last major SQL clause token before cursor.
  const clauseRegex =
    /\b(GROUP\s+BY|ORDER\s+BY|INSERT\s+INTO|DELETE\s+FROM|LEFT\s+JOIN|RIGHT\s+JOIN|INNER\s+JOIN|CROSS\s+JOIN|OUTER\s+JOIN|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|TRUNCATE\s+TABLE|SHOW\s+CREATE\s+TABLE|SELECT|FROM|JOIN|WHERE|HAVING|ON|USING|SET|UPDATE|INTO|DESCRIBE|DESC|TABLE|AND|OR|WHEN|THEN|ELSE|CASE|VALUES|LIMIT|OFFSET|UNION)\b/gi;

  let lastMatch: { keyword: string; endIndex: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = clauseRegex.exec(cleaned)) !== null) {
    lastMatch = {
      keyword: m[1].replace(/\s+/g, ' ').toUpperCase(),
      endIndex: m.index + m[0].length,
    };
  }

  if (!lastMatch) return 'general';

  const afterClause = cleaned.slice(lastMatch.endIndex);
  const kw = lastMatch.keyword;

  if (
    kw === 'FROM' ||
    kw === 'DELETE FROM' ||
    kw === 'JOIN' ||
    kw === 'LEFT JOIN' ||
    kw === 'RIGHT JOIN' ||
    kw === 'INNER JOIN' ||
    kw === 'CROSS JOIN' ||
    kw === 'OUTER JOIN' ||
    kw === 'INTO' ||
    kw === 'INSERT INTO' ||
    kw === 'UPDATE' ||
    kw === 'TABLE' ||
    kw === 'DESC' ||
    kw === 'DESCRIBE' ||
    kw === 'CREATE TABLE' ||
    kw === 'ALTER TABLE' ||
    kw === 'DROP TABLE' ||
    kw === 'TRUNCATE TABLE' ||
    kw === 'SHOW CREATE TABLE'
  ) {
    // If the user hasn't typed a completed table name followed by space yet (or ended with a comma), suggest tables!
    const trimmedAfter = afterClause.trim();
    if (!trimmedAfter || trimmedAfter.endsWith(',')) {
      return 'table';
    }
    // Single partial token with no trailing whitespace -> still typing table name
    if (!/\s/.test(trimmedAfter) && !/\s$/.test(afterClause)) {
      return 'table';
    }
    // User already finished typing a table name (and optional alias) followed by space -> suggest WHERE/JOIN/etc.
    return 'post_table';
  }

  if (
    kw === 'SELECT' ||
    kw === 'WHERE' ||
    kw === 'ON' ||
    kw === 'USING' ||
    kw === 'AND' ||
    kw === 'OR' ||
    kw === 'SET' ||
    kw === 'GROUP BY' ||
    kw === 'ORDER BY' ||
    kw === 'HAVING' ||
    kw === 'CASE' ||
    kw === 'WHEN' ||
    kw === 'THEN' ||
    kw === 'ELSE'
  ) {
    return 'column';
  }

  return 'general';
}

function formatColumnDetail(col: SQLColumnInfo, tableName?: string): string {
  const parts: string[] = [];
  if (tableName) parts.push(tableName);
  parts.push(col.data_type);
  if (col.primary_key) parts.push('PK');
  if (!col.nullable) parts.push('NOT NULL');
  return parts.join(' · ');
}

function formatColumnDocs(col: SQLColumnInfo, tableName: string): string {
  const lines = [
    `**${tableName}.${col.name}** (\`${col.data_type}\`)`,
    `可空: ${col.nullable ? 'YES' : 'NO'}${col.primary_key ? ' · 主键 (PK)' : ''}${col.default_val ? ` · 默认值: \`${col.default_val}\`` : ''}`,
  ];
  if (col.comment) {
    lines.push(`\n${col.comment}`);
  }
  return lines.join('\n');
}

function formatTableDetail(t: SQLTableInfo, activeDB: string): string {
  const parts: string[] = [t.type === 'VIEW' ? 'VIEW' : 'TABLE'];
  if (activeDB) parts.push(activeDB);
  if (t.engine) parts.push(t.engine);
  if (typeof t.rows === 'number' && t.rows > 0) parts.push(`~${t.rows}行`);
  if (t.comment) parts.push(t.comment);
  return parts.join(' · ');
}

export function setSQLCompletionSchema(modelUri: string, schema: SQLCompletionSchema): void {
  const databaseLookup = new Map<string, string>();
  for (const db of schema.databases) {
    databaseLookup.set(db.toLowerCase(), db);
  }
  const tableLookup = new Map<string, string>();
  const tableDetails = new Map<string, string>();
  for (const t of schema.tables) {
    tableLookup.set(t.name.toLowerCase(), t.name);
    tableDetails.set(t.name, formatTableDetail(t, schema.activeDB));
  }
  for (const tName of Object.keys(schema.columnsByTable)) {
    if (!tableLookup.has(tName.toLowerCase())) {
      tableLookup.set(tName.toLowerCase(), tName);
    }
  }
  schemaByModelUri.set(modelUri, {
    ...schema,
    databaseLookup,
    tableLookup,
    tableDetails,
  });
}

export function clearSQLCompletionSchema(modelUri: string): void {
  schemaByModelUri.delete(modelUri);
}

export function ensureSQLCompletionProvider(monaco: typeof Monaco): void {
  if (registeredMonacos.has(monaco)) return;
  registeredMonacos.add(monaco);

  const registerForLanguage = (lang: string) => {
    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['.', ' ', '`'],
      async provideCompletionItems(model, position, context) {
        const schema = schemaByModelUri.get(model.uri.toString());
        const tables = schema?.tables || [];
        const databases = schema?.databases || [];
        const columnsByTable = schema?.columnsByTable || {};
        const activeDB = schema?.activeDB || '';
        const databaseLookup = schema?.databaseLookup ?? new Map<string, string>();
        const tableLookup = schema?.tableLookup ?? new Map<string, string>();
        const tableDetails = schema?.tableDetails;

        const resolveColumnsForRef = async (ref: TableRef): Promise<SQLColumnInfo[]> => {
          const targetDB = ref.db || activeDB;
          const isCurrentDB = !targetDB || targetDB === activeDB;
          let cols = isCurrentDB
            ? columnsByTable[ref.table]
            : schema?.getCachedTableColumns?.(ref.table, targetDB);
          if ((!cols || cols.length === 0) && schema?.fetchTableColumns) {
            try {
              cols = await schema.fetchTableColumns(ref.table, targetDB);
            } catch {
              cols = [];
            }
          }
          return cols || [];
        };

        const buildColumnSuggestionsForRef = (
          cols: SQLColumnInfo[],
          displayTable: string,
          replaceRange: Monaco.IRange
        ): Monaco.languages.CompletionItem[] => {
          const suggestions: Monaco.languages.CompletionItem[] = cols.map((col, idx) => ({
            label: {
              label: col.name,
              detail: ` ${col.data_type}`,
              description: col.comment || (col.primary_key ? 'PK' : displayTable),
            },
            kind: monaco.languages.CompletionItemKind.Field,
            insertText: col.name,
            detail: formatColumnDetail(col, displayTable),
            documentation: { value: formatColumnDocs(col, displayTable) },
            sortText: `0_${String(idx).padStart(4, '0')}_${col.name}`,
            range: replaceRange,
          }));
          suggestions.push({
            label: '*',
            kind: monaco.languages.CompletionItemKind.Operator,
            insertText: '*',
            detail: `${displayTable} 全部字段`,
            sortText: '1_*',
            range: replaceRange,
          });
          return suggestions;
        };

        const buildTableSuggestionsForDB = (
          dbTables: SQLTableInfo[],
          targetDB: string,
          replaceRange: Monaco.IRange
        ): Monaco.languages.CompletionItem[] =>
          dbTables.map((t, idx) => ({
            label: {
              label: t.name,
              description: t.comment
                ? `${targetDB} · ${t.comment}`
                : t.type === 'VIEW'
                  ? `${targetDB} · VIEW`
                  : `${targetDB} · TABLE`,
            },
            kind:
              t.type === 'VIEW'
                ? monaco.languages.CompletionItemKind.Interface
                : monaco.languages.CompletionItemKind.Class,
            insertText: t.name,
            detail: formatTableDetail(t, targetDB),
            sortText: `0_${String(idx).padStart(4, '0')}_${t.name}`,
            range: replaceRange,
          }));

        const fullText = model.getValue();
        const cursorOffset = model.getOffsetAt(position);
        const { statement, relativeOffset } = getCurrentStatement(fullText, cursorOffset);
        const textBeforeCursorInStmt = statement.slice(0, relativeOffset);

        // When triggered automatically by pressing Space, only pop up right after table-introducing clauses
        // (e.g. "FROM ", "JOIN ", "INTO ", "UPDATE ") so normal spacing doesn't hijack Enter.
        if (
          context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter &&
          context.triggerCharacter === ' '
        ) {
          const cleanedBefore = stripCommentsAndStrings(textBeforeCursorInStmt).trimEnd();
          if (!/\b(?:FROM|JOIN|INTO|UPDATE|TABLE|DESC|DESCRIBE)$/i.test(cleanedBefore)) {
            return { suggestions: [] };
          }
        }

        const { aliasToRef, tableToAlias, tableToDb, referencedRefs } = parseTableReferences(
          statement,
          tableLookup,
          databaseLookup
        );

        const lineContent = model.getLineContent(position.lineNumber);
        const lineUntilCursor = lineContent.slice(0, position.column - 1);

        // 1a. Check two-level dot-qualified completion: db.table.col
        const twoDotMatch = lineUntilCursor.match(
          /(?:`([^`]+)`|([a-zA-Z0-9_$]+))\s*\.\s*(?:`([^`]+)`|([a-zA-Z0-9_$]+))\s*\.\s*`?([a-zA-Z0-9_$]*)$/
        );
        if (twoDotMatch) {
          const rawDb = (twoDotMatch[1] || twoDotMatch[2] || '').trim();
          const rawTable = (twoDotMatch[3] || twoDotMatch[4] || '').trim();
          const partial = twoDotMatch[5] || '';
          const matchedDb = databaseLookup.get(rawDb.toLowerCase());
          if (matchedDb && rawTable) {
            const replaceRange: Monaco.IRange = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: position.column - partial.length,
              endColumn: position.column,
            };
            const dbTables =
              matchedDb === activeDB
                ? tables
                : schema?.fetchDatabaseTables
                  ? await schema.fetchDatabaseTables(matchedDb)
                  : [];
            const canonicalTbl =
              dbTables.find((t) => t.name.toLowerCase() === rawTable.toLowerCase())?.name ||
              rawTable;
            const cols = await resolveColumnsForRef({ db: matchedDb, table: canonicalTbl });
            if (cols.length > 0) {
              return {
                suggestions: buildColumnSuggestionsForRef(
                  cols,
                  `${matchedDb}.${canonicalTbl}`,
                  replaceRange
                ),
              };
            }
          }
        }

        // 1b. Check single-level dot-qualified completion: alias.col | table.col | db.table
        const dotMatch = lineUntilCursor.match(
          /(?:`([^`]+)`|([a-zA-Z0-9_$]+))\s*\.\s*`?([a-zA-Z0-9_$]*)$/
        );
        if (dotMatch) {
          const qualifier = (dotMatch[1] || dotMatch[2] || '').trim();
          const partial = dotMatch[3] || '';
          const qualifierLower = qualifier.toLowerCase();
          const replaceRange: Monaco.IRange = {
            startLineNumber: position.lineNumber,
            endLineNumber: position.lineNumber,
            startColumn: position.column - partial.length,
            endColumn: position.column,
          };

          const ctxBeforeDot = detectClauseContext(
            textBeforeCursorInStmt.slice(0, Math.max(0, textBeforeCursorInStmt.length - dotMatch[0].length))
          );
          const matchedDb = databaseLookup.get(qualifierLower);
          const aliasRef = aliasToRef.get(qualifierLower);
          const currentTable = tableLookup.get(qualifierLower);
          const crossDbForTable = tableToDb.get(qualifierLower);

          const suggestTablesForMatchedDB = async (dbName: string) => {
            const dbTables =
              dbName === activeDB
                ? tables
                : schema?.fetchDatabaseTables
                  ? await schema.fetchDatabaseTables(dbName)
                  : [];
            return { suggestions: buildTableSuggestionsForDB(dbTables, dbName, replaceRange) };
          };

          if (ctxBeforeDot === 'table' && matchedDb) {
            return await suggestTablesForMatchedDB(matchedDb);
          }

          if (aliasRef) {
            const cols = await resolveColumnsForRef(aliasRef);
            if (cols.length > 0) {
              const display =
                aliasRef.db && aliasRef.db !== activeDB
                  ? `${aliasRef.db}.${aliasRef.table}`
                  : aliasRef.table;
              return { suggestions: buildColumnSuggestionsForRef(cols, display, replaceRange) };
            }
          }

          if (currentTable || crossDbForTable) {
            const ref: TableRef = currentTable
              ? { db: activeDB, table: currentTable }
              : { db: crossDbForTable, table: qualifier };
            const cols = await resolveColumnsForRef(ref);
            if (cols.length > 0) {
              const display =
                ref.db && ref.db !== activeDB ? `${ref.db}.${ref.table}` : ref.table;
              return { suggestions: buildColumnSuggestionsForRef(cols, display, replaceRange) };
            }
          }

          if (matchedDb) {
            return await suggestTablesForMatchedDB(matchedDb);
          }

          return { suggestions: [] };
        }

        // 2. Non-dot completion: compute word range & SQL clause context
        const word = model.getWordUntilPosition(position);
        const range: Monaco.IRange = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };

        const clause = detectClauseContext(textBeforeCursorInStmt);
        const suggestions: Monaco.languages.CompletionItem[] = [];
        const seenKeys = new Set<string>();

        const pushUnique = (dedupeKey: string, item: Monaco.languages.CompletionItem) => {
          if (seenKeys.has(dedupeKey)) return;
          seenKeys.add(dedupeKey);
          suggestions.push(item);
        };

        const addTables = (priority: string) => {
          tables.forEach((t, idx) => {
            pushUnique(`table:${t.name}`, {
              label: {
                label: t.name,
                description: t.comment || (t.type === 'VIEW' ? 'VIEW' : 'TABLE'),
              },
              kind:
                t.type === 'VIEW'
                  ? monaco.languages.CompletionItemKind.Interface
                  : monaco.languages.CompletionItemKind.Class,
              insertText: t.name,
              detail: tableDetails?.get(t.name) ?? formatTableDetail(t, activeDB),
              sortText: `${priority}_${String(idx).padStart(4, '0')}_${t.name}`,
              range,
            });
          });
        };

        const addDatabases = (priority: string) => {
          databases.forEach((db, idx) => {
            pushUnique(`db:${db}`, {
              label: {
                label: db,
                description: db === activeDB ? '当前库' : 'DATABASE',
              },
              kind: monaco.languages.CompletionItemKind.Module,
              insertText: db,
              detail: db === activeDB ? '当前数据库' : '数据库',
              sortText: `${priority}_${String(idx).padStart(3, '0')}_${db}`,
              range,
            });
          });
        };

        const addReferencedColumns = async (priority: string) => {
          // Suggest aliases first if user has aliased tables in this statement
          let aliasIdx = 0;
          for (const ref of referencedRefs) {
            const alias = tableToAlias.get(ref.table);
            if (alias) {
              const targetLabel = ref.db && ref.db !== activeDB ? `${ref.db}.${ref.table}` : ref.table;
              pushUnique(`alias:${alias}`, {
                label: {
                  label: alias,
                  description: `表别名 -> ${targetLabel}`,
                },
                kind: monaco.languages.CompletionItemKind.Variable,
                insertText: alias,
                detail: `别名 (${targetLabel})`,
                sortText: `${priority}_0_${String(aliasIdx++).padStart(3, '0')}_${alias}`,
                range,
              });
            }
          }

          const resolvedRefsCols = await Promise.all(
            referencedRefs.slice(0, 4).map(async (ref) => ({
              ref,
              cols: await resolveColumnsForRef(ref),
            }))
          );

          resolvedRefsCols.forEach(({ ref, cols }, tIdx) => {
            const tbl = ref.table;
            const alias = tableToAlias.get(tbl);
            const fullTable = ref.db && ref.db !== activeDB ? `${ref.db}.${tbl}` : tbl;
            const prefixLabel = alias || fullTable;
            cols.forEach((col, cIdx) => {
              pushUnique(`refcol:${fullTable}.${col.name}`, {
                label: {
                  label: col.name,
                  detail: ` ${col.data_type}`,
                  description: col.comment ? `${prefixLabel} · ${col.comment}` : prefixLabel,
                },
                kind: monaco.languages.CompletionItemKind.Field,
                insertText: col.name,
                filterText: `${col.name} ${prefixLabel}.${col.name} ${fullTable}.${col.name}`,
                detail: formatColumnDetail(col, fullTable),
                documentation: { value: formatColumnDocs(col, fullTable) },
                sortText: `${priority}_1_${String(tIdx).padStart(2, '0')}_${String(cIdx).padStart(4, '0')}_${col.name}`,
                range,
              });
            });
          });
        };

        const addAllOtherColumns = (priority: string, maxItems = 150) => {
          const refSet = new Set(referencedRefs.map((r) => r.table));
          const prefixLower = word.word.toLowerCase();
          let count = 0;
          for (const [tbl, cols] of Object.entries(columnsByTable)) {
            if (refSet.has(tbl)) continue;
            for (const col of cols) {
              if (prefixLower && !col.name.toLowerCase().includes(prefixLower)) continue;
              if (count >= maxItems) return;
              pushUnique(`col:${tbl}.${col.name}`, {
                label: {
                  label: col.name,
                  detail: ` ${col.data_type}`,
                  description: tbl,
                },
                kind: monaco.languages.CompletionItemKind.Field,
                insertText: col.name,
                detail: formatColumnDetail(col, tbl),
                sortText: `${priority}_${col.name}_${tbl}`,
                range,
              });
              count++;
            }
          }
        };

        const addKeywords = (priority: string, list: string[] = MYSQL_KEYWORDS) => {
          list.forEach((kw, idx) => {
            pushUnique(`kw:${kw}`, {
              label: kw,
              kind: monaco.languages.CompletionItemKind.Keyword,
              insertText: kw,
              detail: 'SQL 关键字',
              sortText: `${priority}_${String(idx).padStart(3, '0')}_${kw}`,
              range,
            });
          });
        };

        const addFunctions = (priority: string) => {
          MYSQL_FUNCTIONS.forEach((fn, idx) => {
            pushUnique(`fn:${fn.name}`, {
              label: {
                label: fn.name,
                description: fn.doc,
              },
              kind: monaco.languages.CompletionItemKind.Function,
              insertText: fn.snippet,
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              detail: fn.signature,
              documentation: fn.doc,
              sortText: `${priority}_${String(idx).padStart(3, '0')}_${fn.name}`,
              range,
            });
          });
        };

        const addSnippets = (priority: string) => {
          MYSQL_SNIPPETS.forEach((sn, idx) => {
            pushUnique(`snip:${sn.label}`, {
              label: {
                label: sn.label,
                description: sn.detail,
              },
              kind: monaco.languages.CompletionItemKind.Snippet,
              insertText: sn.insertText,
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              detail: sn.detail,
              documentation: { value: '```sql\n' + sn.insertText + '\n```' },
              sortText: `${priority}_${String(idx).padStart(3, '0')}_${sn.label}`,
              range,
            });
          });
        };

        if (clause === 'table') {
          addTables('0');
          addDatabases('1');
          addKeywords('2');
        } else if (clause === 'post_table') {
          addKeywords('0', POST_TABLE_KEYWORDS);
          addTables('1');
          addDatabases('2');
          addKeywords('3');
        } else if (clause === 'column') {
          await addReferencedColumns('0');
          addFunctions('1');
          addKeywords('2');
          addTables('3');
          if (referencedRefs.length === 0) {
            addAllOtherColumns('4');
          }
          addDatabases('5');
        } else {
          addSnippets('0');
          addKeywords('1');
          addTables('2');
          await addReferencedColumns('3');
          addFunctions('4');
          addDatabases('5');
        }

        return { suggestions };
      },
    });
  };

  registerForLanguage('mysql');
  registerForLanguage('sql');
}
