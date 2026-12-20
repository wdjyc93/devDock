import type * as Monaco from 'monaco-editor';
import type { ESFieldInfo } from '@/types';

export const ES_DSL_LANGUAGE_ID = 'devdock-es-dsl';

export interface ESCompletionContext {
  activeIndex: string;
  indices: string[];
  fieldsByIndex: Record<string, ESFieldInfo[]>;
}

const schemaByModelUri = new Map<string, ESCompletionContext>();
const registeredMonacos = new WeakSet<typeof Monaco>();

const DSL_SNIPPETS: Array<{ label: string; detail: string; insertText: string }> = [
  {
    label: 'query (bool)',
    detail: 'Bool 复合查询 (must / filter / should / must_not)',
    insertText:
      '"query": {\n  "bool": {\n    "must": [\n      { "match": { "${1:field}": "${2:value}" } }\n    ],\n    "filter": [\n      { "term": { "${3:status}": "${4:ok}" } }\n    ]\n  }\n}',
  },
  {
    label: 'match',
    detail: '全文匹配查询',
    insertText: '"match": { "${1:field}": "${2:keyword}" }',
  },
  {
    label: 'match_phrase',
    detail: '短语精确匹配',
    insertText: '"match_phrase": { "${1:field}": "${2:phrase}" }',
  },
  {
    label: 'term',
    detail: '精确词项过滤',
    insertText: '"term": { "${1:field.keyword}": "${2:value}" }',
  },
  {
    label: 'terms',
    detail: '多值 IN 过滤',
    insertText: '"terms": { "${1:field.keyword}": ["${2:val1}", "${3:val2}"] }',
  },
  {
    label: 'range',
    detail: '范围过滤（时间 / 数值）',
    insertText:
      '"range": {\n  "${1:@timestamp}": {\n    "gte": "${2:now-24h/h}",\n    "lte": "${3:now}"\n  }\n}',
  },
  {
    label: 'exists',
    detail: '字段非空判断',
    insertText: '"exists": { "field": "${1:field}" }',
  },
  {
    label: 'aggs (terms)',
    detail: 'Terms 分组统计聚合',
    insertText:
      '"aggs": {\n  "${1:group_by_field}": {\n    "terms": {\n      "field": "${2:field.keyword}",\n      "size": ${3:20}\n    }\n  }\n}',
  },
  {
    label: 'aggs (date_histogram)',
    detail: '时间直方图聚合',
    insertText:
      '"aggs": {\n  "${1:by_hour}": {\n    "date_histogram": {\n      "field": "${2:@timestamp}",\n      "fixed_interval": "${3:1h}"\n    }\n  }\n}',
  },
  {
    label: 'sort',
    detail: '结果排序',
    insertText: '"sort": [\n  { "${1:@timestamp}": { "order": "${2:desc}" } }\n]',
  },
  {
    label: '_source',
    detail: '指定返回字段',
    insertText: '"_source": ["${1:field1}", "${2:field2}"]',
  },
  {
    label: 'track_total_hits',
    detail: '返回精确命中总数',
    insertText: '"track_total_hits": true',
  },
];

const DSL_JSON_KEYS = [
  'query',
  'bool',
  'must',
  'must_not',
  'should',
  'filter',
  'match',
  'match_all',
  'match_phrase',
  'multi_match',
  'term',
  'terms',
  'range',
  'gte',
  'gt',
  'lte',
  'lt',
  'exists',
  'prefix',
  'wildcard',
  'regexp',
  'nested',
  'path',
  'aggs',
  'aggregations',
  'terms',
  'date_histogram',
  'avg',
  'sum',
  'min',
  'max',
  'cardinality',
  'sort',
  'from',
  'size',
  '_source',
  'includes',
  'excludes',
  'highlight',
  'collapse',
  'track_total_hits',
  'script',
  'mappings',
  'settings',
  'properties',
  'number_of_shards',
  'number_of_replicas',
];

const ENDPOINT_TEMPLATES = [
  { method: 'GET', path: '_cluster/health', detail: '集群健康状态' },
  { method: 'GET', path: '_cat/indices?v&s=store.size:desc', detail: '列出所有索引及容量' },
  { method: 'GET', path: '_cat/nodes?v', detail: '查看集群节点负载' },
  { method: 'GET', path: '_cat/shards?v', detail: '查看分片分布' },
  { method: 'POST', path: '_search', detail: '搜索当前索引或全集群' },
  { method: 'POST', path: '_count', detail: '统计命中文档数' },
  { method: 'GET', path: '_mapping', detail: '查看索引 Mapping' },
  { method: 'GET', path: '_settings', detail: '查看索引配置' },
];

function hasOddQuotes(s: string): boolean {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"' && s[i - 1] !== '\\') count++;
  }
  return count % 2 === 1;
}

export function setESCompletionContext(modelUri: string, ctx: ESCompletionContext): void {
  schemaByModelUri.set(modelUri, ctx);
}

export function clearESCompletionContext(modelUri: string): void {
  schemaByModelUri.delete(modelUri);
}

export function ensureESDSLMonacoLanguage(monaco: typeof Monaco): void {
  if (registeredMonacos.has(monaco)) return;
  registeredMonacos.add(monaco);

  if (!monaco.languages.getLanguages().some((l) => l.id === ES_DSL_LANGUAGE_ID)) {
    monaco.languages.register({ id: ES_DSL_LANGUAGE_ID });
  }

  monaco.languages.setLanguageConfiguration(ES_DSL_LANGUAGE_ID, {
    comments: { lineComment: '//' },
    brackets: [
      ['{', '}'],
      ['[', ']'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '"', close: '"' },
    ],
    surroundingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '"', close: '"' },
    ],
  });

  monaco.languages.setMonarchTokensProvider(ES_DSL_LANGUAGE_ID, {
    tokenizer: {
      root: [
        [/^\s*(GET|POST|PUT|DELETE|HEAD)\b/, 'keyword'],
        [/\/\/.*$/, 'comment'],
        [/#.*$/, 'comment'],
        [/"([^"\\]|\\.)*"(?=\s*:)/, 'type.identifier'],
        [/"([^"\\]|\\.)*"/, 'string'],
        [/\b(true|false|null)\b/, 'constant'],
        [/-?\d+(\.\d+)?([eE][+-]?\d+)?/, 'number'],
        [/[{}[\],:]/, 'delimiter'],
        [/[^\s{}[\],:]+/, 'identifier'],
      ],
    },
  });

  monaco.languages.registerCompletionItemProvider(ES_DSL_LANGUAGE_ID, {
    triggerCharacters: ['"', '.', '/', '_'],
    provideCompletionItems(model, position) {
      const ctx = schemaByModelUri.get(model.uri.toString());
      const lineContent = model.getLineContent(position.lineNumber);
      const beforeCursor = lineContent.slice(0, position.column - 1);
      const word = model.getWordUntilPosition(position);
      const range: Monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };

      const suggestions: Monaco.languages.CompletionItem[] = [];
      const activeIdx = ctx?.activeIndex || 'my-index';

      // 1. Line start or HTTP verb line: suggest HTTP endpoints & index names
      const trimmedBefore = beforeCursor.trimStart();
      if (/^(GET|POST|PUT|DELETE|HEAD)\s+\S*$/i.test(trimmedBefore)) {
        const afterVerb = trimmedBefore.replace(/^(GET|POST|PUT|DELETE|HEAD)\s+/i, '');
        if (!afterVerb.includes('/')) {
          (ctx?.indices || []).slice(0, 80).forEach((idx) => {
            suggestions.push({
              label: `${idx}/_search`,
              kind: monaco.languages.CompletionItemKind.Folder,
              detail: '索引搜索端点',
              insertText: `${idx}/_search`,
              range,
            });
            suggestions.push({
              label: `${idx}/_mapping`,
              kind: monaco.languages.CompletionItemKind.Folder,
              detail: '查看 Mapping',
              insertText: `${idx}/_mapping`,
              range,
            });
          });
        }
        ENDPOINT_TEMPLATES.forEach((ep) => {
          const targetPath = ep.path.startsWith('_') && activeIdx && !ep.path.startsWith('_cat') && !ep.path.startsWith('_cluster')
            ? `${activeIdx}/${ep.path}`
            : ep.path;
          suggestions.push({
            label: targetPath,
            kind: monaco.languages.CompletionItemKind.Method,
            detail: ep.detail,
            insertText: targetPath,
            range,
          });
        });
        return { suggestions };
      }

      if (/^[A-Za-z]{0,6}$/.test(trimmedBefore)) {
        ['GET', 'POST', 'PUT', 'DELETE', 'HEAD'].forEach((verb) => {
          const insertText =
            verb === 'POST'
              ? `POST ${activeIdx}/_search\n{\n  "query": {\n    "match_all": {}\n  },\n  "size": 20\n}`
              : `${verb} ${activeIdx}/`;
          suggestions.push({
            label: verb,
            kind: monaco.languages.CompletionItemKind.Keyword,
            detail: verb === 'POST' ? '新建搜索请求块' : `HTTP ${verb} 请求`,
            insertText,
            range,
          });
        });
      }

      // 2. Inside quotes or JSON body: suggest active index Mapping fields + DSL keys
      const seenFields = new Set<string>();
      const activeFields = (ctx?.activeIndex && ctx.fieldsByIndex[ctx.activeIndex]) || [];
      activeFields.forEach((f) => {
        if (seenFields.has(f.path)) return;
        seenFields.add(f.path);
        suggestions.push({
          label: f.path,
          kind: monaco.languages.CompletionItemKind.Field,
          detail: `${ctx?.activeIndex} · ${f.type}`,
          insertText: f.path,
          range,
          sortText: '0_' + f.path,
        });
      });

      // Include fields from other cached indices at lower priority
      if (ctx) {
        for (const [idxName, fList] of Object.entries(ctx.fieldsByIndex)) {
          if (idxName === ctx.activeIndex) continue;
          for (const f of fList) {
            if (seenFields.has(f.path)) continue;
            seenFields.add(f.path);
            suggestions.push({
              label: f.path,
              kind: monaco.languages.CompletionItemKind.Field,
              detail: `${idxName} · ${f.type}`,
              insertText: f.path,
              range,
              sortText: '1_' + f.path,
            });
          }
        }
      }

      // 3. DSL Snippets & Keywords
      const inQuotes = hasOddQuotes(beforeCursor);
      if (!inQuotes) {
        DSL_SNIPPETS.forEach((sn) => {
          suggestions.push({
            label: sn.label,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: sn.detail,
            insertText: sn.insertText,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: '2_' + sn.label,
          });
        });
      }

      DSL_JSON_KEYS.forEach((k) => {
        suggestions.push({
          label: k,
          kind: monaco.languages.CompletionItemKind.Property,
          detail: 'DSL 关键字',
          insertText: k,
          range,
          sortText: '3_' + k,
        });
      });

      return { suggestions };
    },
  });
}
