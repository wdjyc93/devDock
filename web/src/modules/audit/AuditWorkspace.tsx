import React, { useEffect, useState } from 'react';
import { History, RefreshCw } from 'lucide-react';
import type { AuditLog } from '@/types';
import { api } from '@/lib/api';

export const AuditWorkspace: React.FC = () => {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const list = await api.listAudit(100);
      setLogs(list);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="h-full overflow-auto bg-[var(--bg-canvas)] p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-base font-semibold">
              <History className="h-4 w-4 text-[var(--accent)]" />
              本地安全审计日志
            </h1>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              记录 SQL 与 Redis 的执行、拦截与耗时明细，存储在本地 SQLite 数据库中。
            </p>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs hover:bg-[var(--bg-hover)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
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
                    暂无操作记录
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-[var(--bg-hover)]/40">
                    <td className="px-3 py-2 text-[var(--text-muted)] whitespace-nowrap tabular-nums">
                      {new Date(l.created_at).toLocaleTimeString('zh-CN', { hour12: false })}
                    </td>
                    <td className="px-3 py-2 uppercase text-[var(--text-secondary)]">{l.module}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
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
