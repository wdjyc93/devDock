import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  PanelLeft,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { DEVTOOLS_CATALOG } from './catalog';

interface DevToolsWorkspaceProps {
  initialToolId?: string;
  initialPayload?: string;
  compact?: boolean;
}

export const DevToolsWorkspace: React.FC<DevToolsWorkspaceProps> = ({
  initialToolId,
  initialPayload,
  compact = false,
}) => {
  const [selectedTool, setSelectedTool] = useState<string>(initialToolId || 'json');
  const [listOpen, setListOpen] = useState<boolean>(!compact);
  const [search, setSearch] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    setListOpen(!compact);
  }, [compact]);

  useEffect(() => {
    if (initialToolId) setSelectedTool(initialToolId);
  }, [initialToolId]);

  const copyText = (text: string, key = 'main') => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1400);
  };

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return DEVTOOLS_CATALOG;
    return DEVTOOLS_CATALOG.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
    );
  }, [search]);

  const activeMeta = DEVTOOLS_CATALOG.find((t) => t.id === selectedTool) || DEVTOOLS_CATALOG[0];

  return (
    <div className="flex h-full min-h-0 bg-[var(--bg-canvas)]">
      {/* Left tool list */}
      {listOpen && (
      <div className="flex w-52 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-panel)]">
        <div className="border-b border-[var(--border-subtle)] p-2.5">
          <div className="flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 h-7 focus-within:border-[var(--accent)]">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索 12 个离线工具..."
              className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--text-muted)]"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {filteredTools.map((tool) => {
            const active = tool.id === selectedTool;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => setSelectedTool(tool.id)}
                className={`flex w-full flex-col items-start rounded-md px-2.5 py-2 text-left transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="text-xs font-medium leading-snug">{tool.name}</span>
                <span className="mt-0.5 text-[10px] text-[var(--text-muted)]">{tool.category}</span>
              </button>
            );
          })}
        </div>
      </div>
      )}

      {/* Right tool viewport */}
      <div className="flex flex-1 min-w-0 flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setListOpen((v) => !v)}
              title="展开/收起工具列表"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PanelLeft className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Wrench className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.8} />
                <h2 className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {activeMeta.name}
                </h2>
                <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] shrink-0">
                  离线
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                {activeMeta.description}
              </p>
            </div>
          </div>
          {!listOpen && (
            <select
              aria-label="切换开发小工具"
              value={selectedTool}
              onChange={(e) => setSelectedTool(e.target.value)}
              className="h-7 shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)] outline-none"
            >
              {DEVTOOLS_CATALOG.map((t) => (
                <option key={t.id} value={t.id} className="bg-[var(--bg-panel)]">
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex-1 overflow-auto p-4">
          {selectedTool === 'json' && (
            <JsonTool initialPayload={initialPayload} onCopy={copyText} copiedKey={copiedKey} />
          )}
          {selectedTool === 'jwt' && <JwtTool initialPayload={initialPayload} />}
          {selectedTool === 'timestamp' && (
            <TimestampTool initialPayload={initialPayload} onCopy={copyText} copiedKey={copiedKey} />
          )}
          {selectedTool === 'diff' && <DiffTool initialPayload={initialPayload} />}
          {selectedTool === 'base64' && (
            <EncodingTool initialPayload={initialPayload} onCopy={copyText} copiedKey={copiedKey} />
          )}
          {selectedTool === 'hash' && <HashTool onCopy={copyText} copiedKey={copiedKey} />}
          {selectedTool === 'uuid' && <UuidTool onCopy={copyText} copiedKey={copiedKey} />}
          {selectedTool === 'cron' && <CronTool />}
          {selectedTool === 'regex' && <RegexTool />}
          {selectedTool === 'sqlfmt' && <SqlFormatTool onCopy={copyText} copiedKey={copiedKey} />}
          {selectedTool === 'urlparse' && <UrlParseTool onCopy={copyText} copiedKey={copiedKey} />}
          {selectedTool === 'radix' && <RadixTool />}
        </div>
      </div>
    </div>
  );
};

/* --- 1. JSON Formatter & Type Generator --- */
const JsonTool: React.FC<{
  initialPayload?: string;
  onCopy: (text: string, k?: string) => void;
  copiedKey: string;
}> = ({ initialPayload, onCopy, copiedKey }) => {
  const [input, setInput] = useState(
    initialPayload ||
      `{"order_no":"ORD-20261218-0001","amount":5198.0,"paid":true,"customer":{"id":1,"name":"lin_wei","tier":"vip"},"items":[{"sku":"KB-75-PRO","qty":1}]}`
  );
  const [mode, setMode] = useState<'pretty' | 'minify' | 'ts' | 'go'>('pretty');

  useEffect(() => {
    if (initialPayload) setInput(initialPayload);
  }, [initialPayload]);

  const { output, error } = useMemo(() => {
    if (!input.trim()) return { output: '', error: '' };
    try {
      const parsed = JSON.parse(input);
      if (mode === 'pretty') return { output: JSON.stringify(parsed, null, 2), error: '' };
      if (mode === 'minify') return { output: JSON.stringify(parsed), error: '' };
      if (mode === 'ts') return { output: jsonToTypeScript(parsed, 'Root'), error: '' };
      return { output: jsonToGoStruct(parsed, 'Root'), error: '' };
    } catch (err) {
      return { output: '', error: (err as Error).message };
    }
  }, [input, mode]);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
          {[
            ['pretty', '美化 (2空格)'],
            ['minify', '压缩单行'],
            ['ts', '转 TypeScript'],
            ['go', '转 Go Struct'],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setMode(k as typeof mode)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === k
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!output}
            onClick={() => onCopy(output, 'json')}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            {copiedKey === 'json' ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
            复制结果
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 font-mono-code text-xs text-[var(--danger)]">
          JSON 解析错误：{error}
        </div>
      )}

      <div className="grid flex-1 min-h-[380px] grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="flex flex-col">
          <label className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">输入原始 JSON</label>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            spellCheck={false}
            className="flex-1 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
        </div>
        <div className="flex flex-col">
          <label className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">输出结果</label>
          <textarea
            readOnly
            value={output}
            spellCheck={false}
            className="flex-1 resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3 font-mono-code text-xs text-[var(--text-primary)] outline-none"
          />
        </div>
      </div>
    </div>
  );
};

/* --- 2. JWT Decoder --- */
const JwtTool: React.FC<{ initialPayload?: string }> = ({ initialPayload }) => {
  const [token, setToken] = useState(
    initialPayload ||
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEwMDQyIiwibmFtZSI6Imxpbl93ZWkiLCJyb2xlIjoiYWRtaW4iLCJpYXQiOjE3NjYwMjAwMDAsImV4cCI6MTc5NzU1NjAwMH0.demo_signature_placeholder'
  );

  const decoded = useMemo(() => {
    const parts = token.trim().split('.');
    if (parts.length < 2) return { error: '无效的 JWT 格式：应包含至少 2 段由 . 分隔的 Base64URL 字符串' };
    try {
      const decodePart = (p: string) => {
        const padded = p.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p.length / 4) * 4, '=');
        const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
        return JSON.parse(new TextDecoder().decode(bytes));
      };
      const header = decodePart(parts[0]);
      const payload = decodePart(parts[1]);
      return { header, payload, signature: parts[2] || '' };
    } catch (e) {
      return { error: `解码失败：${(e as Error).message}` };
    }
  }, [token]);

  const expSec = decoded.payload && typeof decoded.payload.exp === 'number' ? decoded.payload.exp : null;
  const expired = expSec !== null ? expSec * 1000 < Date.now() : false;

  return (
    <div className="space-y-4">
      <div>
        <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">JWT Token</label>
        <textarea
          rows={3}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          spellCheck={false}
          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
        />
      </div>

      {decoded.error ? (
        <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-3 text-xs text-[var(--danger)]">
          {decoded.error}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
            <div className="mb-2 text-xs font-semibold text-[var(--text-primary)]">Header</div>
            <pre className="font-mono-code text-xs text-[var(--text-secondary)] overflow-auto">
              {JSON.stringify(decoded.header, null, 2)}
            </pre>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-primary)]">Payload</span>
              {expSec !== null && (
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                    expired
                      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                      : 'bg-[var(--success-soft)] text-[var(--success)]'
                  }`}
                >
                  {expired ? '已过期' : '有效'} · {new Date(expSec * 1000).toLocaleString()}
                </span>
              )}
            </div>
            <pre className="font-mono-code text-xs text-[var(--text-secondary)] overflow-auto">
              {JSON.stringify(decoded.payload, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};

/* --- 3. Timestamp Converter --- */
const TimestampTool: React.FC<{
  initialPayload?: string;
  onCopy: (t: string, k?: string) => void;
  copiedKey: string;
}> = ({ initialPayload, onCopy, copiedKey }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [input, setInput] = useState(initialPayload || String(Math.floor(Date.now() / 1000)));

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const parsedDate = useMemo(() => {
    const v = input.trim();
    if (!v) return null;
    if (/^\d+$/.test(v)) {
      const n = Number(v);
      const ms = v.length <= 10 ? n * 1000 : n;
      const d = new Date(ms);
      return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }, [input]);

  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
        <div>
          <div className="text-[11px] text-[var(--text-muted)]">当前 Unix 时间戳</div>
          <div className="mt-0.5 flex items-center gap-3 font-mono-code text-sm font-semibold tabular-nums">
            <span>{Math.floor(nowMs / 1000)} (秒)</span>
            <span className="text-[var(--text-muted)]">|</span>
            <span>{nowMs} (毫秒)</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setInput(String(Math.floor(Date.now() / 1000)))}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 text-xs hover:bg-[var(--bg-hover)]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          填入当前时间
        </button>
      </div>

      <div>
        <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
          输入时间戳（秒 / 毫秒）或日期字符串（如 2026-12-19 00:00:00）
        </label>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
        />
      </div>

      {parsedDate ? (
        <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
          {[
            ['本地时间', parsedDate.toLocaleString('zh-CN', { hour12: false })],
            ['ISO 8601 (UTC)', parsedDate.toISOString()],
            ['Unix 秒 (10位)', String(Math.floor(parsedDate.getTime() / 1000))],
            ['Unix 毫秒 (13位)', String(parsedDate.getTime())],
          ].map(([label, val]) => (
            <div key={label} className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-xs text-[var(--text-muted)]">{label}</span>
              <div className="flex items-center gap-2">
                <span className="font-mono-code text-xs text-[var(--text-primary)]">{val}</span>
                <button
                  type="button"
                  onClick={() => onCopy(val, label)}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {copiedKey === label ? (
                    <Check className="h-3.5 w-3.5 text-[var(--success)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-[var(--danger)]">无法识别的时间格式</div>
      )}
    </div>
  );
};

/* --- 4. Line Diff --- */
const DiffTool: React.FC<{ initialPayload?: string }> = ({ initialPayload }) => {
  const [left, setLeft] = useState(
    initialPayload || '{\n  "timeout": 3000,\n  "retry": 2,\n  "cache": true\n}'
  );
  const [right, setRight] = useState(
    '{\n  "timeout": 5000,\n  "retry": 3,\n  "cache": true,\n  "poolSize": 16\n}'
  );

  const diffLines = useMemo(() => computeLineDiff(left.split('\n'), right.split('\n')), [left, right]);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <textarea
          rows={7}
          value={left}
          onChange={(e) => setLeft(e.target.value)}
          placeholder="原始文本（左）"
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
        />
        <textarea
          rows={7}
          value={right}
          onChange={(e) => setRight(e.target.value)}
          placeholder="对比文本（右）"
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
        />
      </div>

      <div className="flex-1 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] font-mono-code text-xs">
        {diffLines.map((line, i) => (
          <div
            key={i}
            className={`flex px-3 py-0.5 whitespace-pre-wrap ${
              line.type === 'add'
                ? 'bg-[var(--success-soft)] text-[var(--success)]'
                : line.type === 'del'
                  ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                  : 'text-[var(--text-secondary)]'
            }`}
          >
            <span className="w-5 shrink-0 select-none opacity-70">
              {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
            </span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

/* --- 5. Base64 / URL / Unicode --- */
const EncodingTool: React.FC<{
  initialPayload?: string;
  onCopy: (t: string, k?: string) => void;
  copiedKey: string;
}> = ({ initialPayload, onCopy, copiedKey }) => {
  const [codec, setCodec] = useState<'base64' | 'url' | 'unicode'>('base64');
  const [dir, setDir] = useState<'encode' | 'decode'>('encode');
  const [input, setInput] = useState(initialPayload || 'DevDock 开发工作台 2026');

  const { output, error } = useMemo(() => {
    try {
      if (codec === 'base64') {
        if (dir === 'encode') {
          const bytes = new TextEncoder().encode(input);
          let bin = '';
          bytes.forEach((b) => (bin += String.fromCharCode(b)));
          return { output: btoa(bin), error: '' };
        }
        const bin = atob(input.trim());
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        return { output: new TextDecoder().decode(bytes), error: '' };
      }
      if (codec === 'url') {
        return {
          output: dir === 'encode' ? encodeURIComponent(input) : decodeURIComponent(input),
          error: '',
        };
      }
      if (dir === 'encode') {
        const out = Array.from(input)
          .map((ch) => {
            const code = ch.charCodeAt(0);
            return code > 127 ? `\\u${code.toString(16).padStart(4, '0')}` : ch;
          })
          .join('');
        return { output: out, error: '' };
      }
      return {
        output: input.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
        error: '',
      };
    } catch (e) {
      return { output: '', error: (e as Error).message };
    }
  }, [codec, dir, input]);

  return (
    <div className="space-y-3 max-w-3xl">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
          {(['base64', 'url', 'unicode'] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCodec(c)}
              className={`rounded px-2.5 py-1 text-xs font-medium uppercase ${
                codec === c ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)]'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-0.5">
          <button
            type="button"
            onClick={() => setDir('encode')}
            className={`rounded px-2.5 py-1 text-xs font-medium ${
              dir === 'encode' ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }`}
          >
            编码
          </button>
          <button
            type="button"
            onClick={() => setDir('decode')}
            className={`rounded px-2.5 py-1 text-xs font-medium ${
              dir === 'decode' ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }`}
          >
            解码
          </button>
        </div>
      </div>

      <textarea
        rows={5}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
      />
      {error && <div className="text-xs text-[var(--danger)]">{error}</div>}
      <div className="relative">
        <textarea
          rows={5}
          readOnly
          value={output}
          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3 font-mono-code text-xs outline-none"
        />
        <button
          type="button"
          onClick={() => onCopy(output, 'codec')}
          className="absolute right-2 top-2 inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs"
        >
          {copiedKey === 'codec' ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
          复制
        </button>
      </div>
    </div>
  );
};

/* --- 6. WebCrypto Hash --- */
const HashTool: React.FC<{ onCopy: (t: string, k?: string) => void; copiedKey: string }> = ({
  onCopy,
  copiedKey,
}) => {
  const [input, setInput] = useState('devdock-secret-payload');
  const [hashes, setHashes] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    const run = async () => {
      const data = new TextEncoder().encode(input);
      const algos = ['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'];
      const out: Record<string, string> = {};
      for (const algo of algos) {
        const buf = await crypto.subtle.digest(algo, data);
        out[algo] = Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      }
      if (active) setHashes(out);
    };
    run();
    return () => {
      active = false;
    };
  }, [input]);

  return (
    <div className="max-w-3xl space-y-4">
      <textarea
        rows={4}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="输入待计算哈希的文本..."
        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
      />
      <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
        {Object.entries(hashes).map(([algo, val]) => (
          <div key={algo} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="w-20 shrink-0 font-mono-code text-xs font-medium text-[var(--text-muted)]">
              {algo}
            </span>
            <span className="flex-1 truncate font-mono-code text-xs text-[var(--text-primary)]">
              {val}
            </span>
            <button
              type="button"
              onClick={() => onCopy(val, algo)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              {copiedKey === algo ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

/* --- 7. UUID & Secret Generator --- */
const UuidTool: React.FC<{ onCopy: (t: string, k?: string) => void; copiedKey: string }> = ({
  onCopy,
  copiedKey,
}) => {
  const [count, setCount] = useState(6);
  const [seed, setSeed] = useState(0);

  const uuids = useMemo(() => {
    void seed;
    return Array.from({ length: count }, () => crypto.randomUUID());
  }, [count, seed]);

  const secretHex = useMemo(() => {
    void seed;
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  }, [seed]);

  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setSeed((s) => s + 1)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
        >
          <Sparkles className="h-3.5 w-3.5" />
          重新生成
        </button>
        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          数量
          <input
            type="number"
            min={1}
            max={30}
            value={count}
            onChange={(e) => setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
            className="h-8 w-16 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-xs"
          />
        </label>
        <button
          type="button"
          onClick={() => onCopy(uuids.join('\n'), 'all-uuid')}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs"
        >
          {copiedKey === 'all-uuid' ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
          复制全部 UUID
        </button>
      </div>

      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs space-y-1.5">
        {uuids.map((u) => (
          <div key={u} className="flex items-center justify-between">
            <span>{u}</span>
            <button type="button" onClick={() => onCopy(u, u)} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
              {copiedKey === u ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>
        ))}
      </div>

      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
        <div className="mb-1 text-[11px] text-[var(--text-muted)]">256-bit 随机 Hex 密钥</div>
        <div className="flex items-center justify-between gap-2 font-mono-code text-xs break-all">
          <span>{secretHex}</span>
          <button type="button" onClick={() => onCopy(secretHex, 'hex')} className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)]">
            {copiedKey === 'hex' ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
};

/* --- 8. Cron Parser --- */
const CronTool: React.FC = () => {
  const [expr, setExpr] = useState('*/15 9-18 * * 1-5');
  const presets = [
    ['每 5 分钟', '*/5 * * * *'],
    ['每天凌晨 2 点', '0 2 * * *'],
    ['工作日早 9 点', '0 9 * * 1-5'],
    ['每周日 0 点', '0 0 * * 0'],
  ];

  const parts = expr.trim().split(/\s+/);
  const labels = ['分钟 (0-59)', '小时 (0-23)', '日 (1-31)', '月 (1-12)', '星期 (0-6)'];

  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex flex-wrap gap-1.5">
        {presets.map(([label, val]) => (
          <button
            key={val}
            type="button"
            onClick={() => setExpr(val)}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            {label} <span className="ml-1 font-mono-code text-[var(--text-muted)]">{val}</span>
          </button>
        ))}
      </div>
      <input
        type="text"
        value={expr}
        onChange={(e) => setExpr(e.target.value)}
        className="h-10 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 font-mono-code text-sm outline-none focus:border-[var(--accent)]"
      />
      {parts.length !== 5 ? (
        <div className="text-xs text-[var(--danger)]">请输入标准 5 段 Unix Cron 表达式（分 时 日 月 周）</div>
      ) : (
        <div className="grid grid-cols-5 gap-2">
          {parts.map((p, idx) => (
            <div key={idx} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 text-center">
              <div className="font-mono-code text-base font-semibold text-[var(--accent)]">{p}</div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">{labels[idx]}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/* --- 9. Regex Tester --- */
const RegexTool: React.FC = () => {
  const [pattern, setPattern] = useState('ORD-(\\d{8})-(\\d{4})');
  const [flags, setFlags] = useState('g');
  const [text, setText] = useState('订单 ORD-20261218-0001 已支付，关联子单 ORD-20261218-0006 等待发货。');

  const { matches, error } = useMemo(() => {
    try {
      const safeFlags = flags.includes('g') ? flags : flags + 'g';
      const re = new RegExp(pattern, safeFlags);
      const list: { match: string; index: number; groups: string[] }[] = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        list.push({ match: m[0], index: m.index, groups: m.slice(1) });
        if (m[0] === '') re.lastIndex++;
        if (list.length > 100) break;
      }
      return { matches: list, error: '' };
    } catch (e) {
      return { matches: [], error: (e as Error).message };
    }
  }, [pattern, flags, text]);

  return (
    <div className="max-w-3xl space-y-3">
      <div className="flex gap-2">
        <input
          type="text"
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          placeholder="正则表达式"
          className="h-9 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
        />
        <input
          type="text"
          value={flags}
          onChange={(e) => setFlags(e.target.value)}
          placeholder="flags"
          className="h-9 w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
        />
      </div>
      <textarea
        rows={4}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
      />
      {error ? (
        <div className="text-xs text-[var(--danger)]">{error}</div>
      ) : (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
          <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">
            共命中 <span className="font-mono-code text-[var(--accent)]">{matches.length}</span> 处
          </div>
          <div className="space-y-1.5 font-mono-code text-xs">
            {matches.map((m, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 rounded bg-[var(--bg-sidebar)] px-2.5 py-1.5">
                <span className="text-[var(--text-muted)]">#{i + 1} @{m.index}</span>
                <span className="text-[var(--success)] font-medium">{m.match}</span>
                {m.groups.length > 0 && (
                  <span className="text-[var(--text-secondary)]">
                    Groups: [{m.groups.join(', ')}]
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/* --- 10. SQL Formatter --- */
const SqlFormatTool: React.FC<{ onCopy: (t: string, k?: string) => void; copiedKey: string }> = ({
  onCopy,
  copiedKey,
}) => {
  const [sql, setSql] = useState(
    'select o.id, o.order_no, u.username, o.total_amount from orders o inner join users u on o.user_id = u.id where o.status = \'PAID\' and o.total_amount > 1000 order by o.created_at desc limit 20;'
  );

  const formatted = useMemo(() => {
    const keywords = [
      'SELECT', 'FROM', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'JOIN',
      'WHERE', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'AND', 'OR', 'ON', 'SET', 'VALUES',
    ];
    let res = sql.replace(/\s+/g, ' ').trim();
    keywords.forEach((kw) => {
      const re = new RegExp(`\\b${kw}\\b`, 'gi');
      res = res.replace(re, kw === 'AND' || kw === 'OR' ? `\n  ${kw}` : `\n${kw}`);
    });
    return res.trim();
  }, [sql]);

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 max-w-5xl">
      <textarea
        rows={12}
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
      />
      <div className="relative">
        <textarea
          rows={12}
          readOnly
          value={formatted}
          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3 font-mono-code text-xs outline-none"
        />
        <button
          type="button"
          onClick={() => onCopy(formatted, 'sqlfmt')}
          className="absolute right-2 top-2 inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs"
        >
          {copiedKey === 'sqlfmt' ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
          复制
        </button>
      </div>
    </div>
  );
};

/* --- 11. URL Parser --- */
const UrlParseTool: React.FC<{ onCopy: (t: string, k?: string) => void; copiedKey: string }> = ({
  onCopy,
  copiedKey,
}) => {
  const [rawUrl, setRawUrl] = useState(
    'https://api.example.com:8443/v2/orders?status=PAID&env=prod&page=1&sort=created_at_desc#summary'
  );

  const parsed = useMemo(() => {
    try {
      const u = new URL(rawUrl.trim());
      return {
        protocol: u.protocol,
        host: u.host,
        pathname: u.pathname,
        hash: u.hash,
        params: Array.from(u.searchParams.entries()),
        error: '',
      };
    } catch (e) {
      return { error: (e as Error).message, params: [] as [string, string][] };
    }
  }, [rawUrl]);

  return (
    <div className="max-w-3xl space-y-4">
      <input
        type="text"
        value={rawUrl}
        onChange={(e) => setRawUrl(e.target.value)}
        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
      />
      {parsed.error ? (
        <div className="text-xs text-[var(--danger)]">{parsed.error}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['Protocol', parsed.protocol],
              ['Host', parsed.host],
              ['Path', parsed.pathname],
              ['Hash', parsed.hash || '(无)'],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
                <div className="text-[10px] text-[var(--text-muted)]">{k}</div>
                <div className="mt-0.5 truncate font-mono-code text-xs">{v}</div>
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-xs font-medium">
              <span>Query 参数 ({parsed.params.length})</span>
              <button
                type="button"
                onClick={() => onCopy(JSON.stringify(Object.fromEntries(parsed.params), null, 2), 'urljson')}
                className="text-[var(--accent)] hover:underline"
              >
                {copiedKey === 'urljson' ? '已复制 JSON' : '复制为 JSON'}
              </button>
            </div>
            <div className="divide-y divide-[var(--border-subtle)] font-mono-code text-xs">
              {parsed.params.map(([k, v], i) => (
                <div key={i} className="grid grid-cols-3 px-3 py-2">
                  <span className="text-[var(--accent)]">{k}</span>
                  <span className="col-span-2 text-[var(--text-primary)] break-all">{v}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

/* --- 12. Radix & Byte Unit Converter --- */
const RadixTool: React.FC = () => {
  const [dec, setDec] = useState('65535');
  const [bytes, setBytes] = useState('1048576');

  const n = /^\d+$/.test(dec.trim()) ? BigInt(dec.trim()) : null;
  const b = Number(bytes) || 0;

  return (
    <div className="grid max-w-3xl grid-cols-1 gap-4 md:grid-cols-2">
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4 space-y-3">
        <div className="text-xs font-semibold">整数进制换算</div>
        <input
          type="text"
          value={dec}
          onChange={(e) => setDec(e.target.value)}
          placeholder="输入十进制整数"
          className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs"
        />
        {n !== null && (
          <div className="space-y-1.5 font-mono-code text-xs">
            <div className="flex justify-between"><span className="text-[var(--text-muted)]">HEX (16)</span><span>0x{n.toString(16).toUpperCase()}</span></div>
            <div className="flex justify-between"><span className="text-[var(--text-muted)]">OCT (8)</span><span>0o{n.toString(8)}</span></div>
            <div className="flex justify-between"><span className="text-[var(--text-muted)]">BIN (2)</span><span className="truncate max-w-44">{n.toString(2)}</span></div>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4 space-y-3">
        <div className="text-xs font-semibold">字节容量换算 (Bytes)</div>
        <input
          type="number"
          value={bytes}
          onChange={(e) => setBytes(e.target.value)}
          className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs"
        />
        <div className="space-y-1.5 font-mono-code text-xs tabular-nums">
          <div className="flex justify-between"><span className="text-[var(--text-muted)]">KiB</span><span>{(b / 1024).toFixed(2)}</span></div>
          <div className="flex justify-between"><span className="text-[var(--text-muted)]">MiB</span><span>{(b / 1024 / 1024).toFixed(4)}</span></div>
          <div className="flex justify-between"><span className="text-[var(--text-muted)]">GiB</span><span>{(b / 1024 / 1024 / 1024).toFixed(6)}</span></div>
        </div>
      </div>
    </div>
  );
};

/* --- Helper algorithms --- */
function jsonToTypeScript(val: unknown, name: string): string {
  const interfaces: string[] = [];
  const cap = (s: string) => s.replace(/(^|_|\s)([a-z])/g, (_, __, c) => c.toUpperCase());

  const infer = (v: unknown, hint: string): string => {
    if (v === null) return 'null';
    if (Array.isArray(v)) {
      if (v.length === 0) return 'unknown[]';
      return `${infer(v[0], hint + 'Item')}[]`;
    }
    if (typeof v === 'object') {
      const ifaceName = cap(hint);
      const lines = Object.entries(v as Record<string, unknown>).map(
        ([k, child]) => `  ${k}: ${infer(child, k)};`
      );
      interfaces.push(`export interface ${ifaceName} {\n${lines.join('\n')}\n}`);
      return ifaceName;
    }
    return typeof v;
  };
  infer(val, name);
  return interfaces.reverse().join('\n\n');
}

function jsonToGoStruct(val: unknown, name: string): string {
  const structs: string[] = [];
  const pascal = (s: string) =>
    s
      .split(/[^a-zA-Z0-9]+/)
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join('');

  const infer = (v: unknown, hint: string): string => {
    if (v === null) return 'any';
    if (Array.isArray(v)) {
      if (v.length === 0) return '[]any';
      return `[]${infer(v[0], hint + 'Item')}`;
    }
    if (typeof v === 'object') {
      const stName = pascal(hint) || 'AutoGenerated';
      const lines = Object.entries(v as Record<string, unknown>).map(([k, child]) => {
        const goType = infer(child, k);
        return `\t${pascal(k)} ${goType} \`json:"${k}"\``;
      });
      structs.push(`type ${stName} struct {\n${lines.join('\n')}\n}`);
      return stName;
    }
    if (typeof v === 'number') return Number.isInteger(v) ? 'int64' : 'float64';
    if (typeof v === 'boolean') return 'bool';
    return 'string';
  };
  infer(val, name);
  return structs.reverse().join('\n\n');
}

function computeLineDiff(a: string[], b: string[]): { type: 'same' | 'add' | 'del'; text: string }[] {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: { type: 'same' | 'add' | 'del'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: a[i] });
      i++;
    } else {
      out.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < m) out.push({ type: 'del', text: a[i++] });
  while (j < n) out.push({ type: 'add', text: b[j++] });
  return out;
}
