import React, { useCallback, useEffect, useState } from 'react';
import { History, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import type { AuditLog } from '@/types';
import { api } from '@/lib/api';

const MODULE_OPTIONS = [
  { value: 'all', label: '全部模块' },
  { value: 'sql', label: 'SQL' },
  { value: 'ai', label: 'AI' },
  { value: 'redis', label: 'Redis' },
  { value: 'es', label: 'ES' },
  { value: 'mq', label: 'MQ (Kafka/RabbitMQ)' },
  { value: 'http', label: 'HTTP / API' },
  { value: 'ssh', label: 'SSH / SFTP' },
];

const STATUS_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'ok', label: '成功 (OK)' },
  { value: 'blocked', label: '已拦截 (BLOCKED)' },
  { value: 'error', label: '报错 (ERROR)' },
];

const DAYS_OPTIONS = [
  { value: 0, label: '全部时间' },
  { value: 1, label: '近 24 小时' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
];

function formatAuditTime(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const AuditWorkspace: React.FC = () => {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [moduleFilter, setModuleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [daysFilter, setDaysFilter] = useState(0);
  const [keywordInput, setKeywordInput] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedKeyword(keywordInput.trim());
    }, 220);
    return () => window.clearTimeout(id);
  }, [keywordInput]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listAudit({
        limit: 200,
        module: moduleFilter,
        status: statusFilter,
        days: daysFilter,
        keyword: debouncedKeyword,
      });
      setLogs(list);
    } finally {
      setLoading(false);
    }
  }, [moduleFilter, statusFilter, daysFilter, debouncedKeyword]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasActiveFilter =
    moduleFilter !== 'all' ||
    statusFilter !== 'all' ||
    daysFilter !== 0 ||
    keywordInput.trim() !== '';

  const resetFilters = () => {
    setModuleFilter('all');
    setStatusFilter('all');
    setDaysFilter(0);
    setKeywordInput('');
    setDebouncedKeyword('');
  };

  return (
    <div className="h-full overflow-auto bg-[var(--bg-canvas)] p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-base font-semibold">
              <History className="h-4 w-4 text-[var(--accent)]" />
              本地安全审计日志
            </h1>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              记录 SQL、AI、Redis、ES、MQ、HTTP 与 SSH 的执行、拦截与耗时明细，存储在本地 SQLite 数据库中。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 text-xs">
          <div className="flex h-8 min-w-[200px] flex-1 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 focus-within:border-[var(--accent)] transition-colors">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <input
              type="text"
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
              placeholder="搜索 SQL、表名、命令、URL 摘要..."
              className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />
            {keywordInput && (
              <button
                type="button"
                onClick={() => {
                  setKeywordInput('');
                  setDebouncedKeyword('');
                }}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="清空关键词"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <select
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            aria-label="按模块筛选"
            className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer"
          >
            {MODULE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[var(--bg-panel)]">
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="按状态筛选"
            className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer"
          >
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[var(--bg-panel)]">
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={daysFilter}
            onChange={(e) => setDaysFilter(Number(e.target.value))}
            aria-label="按时间范围筛选"
            className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer"
          >
            {DAYS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[var(--bg-panel)]">
                {opt.label}
              </option>
            ))}
          </select>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置</span>
            </button>
          )}

          <span className="ml-auto font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
            共 {logs.length} 条
          </span>
        </div>

        <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[var(--text-muted)]">
                <th className="px-3 py-2">时间</th>
                <th className="px-3 py-2">模块</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">耗时</th>
                <th className="px-3 py-2">命令 / 语句摘要</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[var(--text-muted)]">
                    {hasActiveFilter ? '没有符合筛选条件的审计记录' : '暂无操作记录'}
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-[var(--bg-hover)]/40">
                    <td className="px-3 py-2 text-[var(--text-muted)] whitespace-nowrap tabular-nums">
                      {formatAuditTime(l.created_at)}
                    </td>
                    <td className="px-3 py-2 uppercase text-[var(--text-secondary)]">{l.module}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${
                          l.status === 'ok'
                            ? 'bg-[var(--success-soft)] text-[var(--success)]'
                            : l.status === 'blocked'
                              ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                              : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                        }`}
                      >
                        {l.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[var(--text-muted)] tabular-nums">
                      {l.duration_ms}ms
                    </td>
                    <td className="px-3 py-2 text-[var(--text-primary)] max-w-xl truncate" title={l.summary}>
                      {l.summary}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
