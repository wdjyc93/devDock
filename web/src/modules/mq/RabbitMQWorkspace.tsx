import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileJson,
  GitBranch,
  Inbox,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { GuardConfirmDialog } from '@/components/GuardConfirmDialog';
import { useWorkspaceStore } from '@/stores/workspace';
import type {
  Connection,
  GuardDecision,
  RabbitMQOverview,
  RabbitMQPeekMessage,
  RabbitMQPeekResult,
} from '@/types';

interface RabbitMQWorkspaceProps {
  connection: Connection;
}

type LeftTab = 'queues' | 'exchanges';
type MainTab = 'peek' | 'publish' | 'bindings';

function tryFormatJson(raw: string): { formatted: string; isJson: boolean } {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return { formatted: raw, isJson: false };
  }
  try {
    return { formatted: JSON.stringify(JSON.parse(trimmed), null, 2), isJson: true };
  } catch {
    return { formatted: raw, isJson: false };
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const RabbitMQWorkspace: React.FC<RabbitMQWorkspaceProps> = ({ connection }) => {
  const { pushToast } = useWorkspaceStore();

  const [vhost, setVhost] = useState(connection.config.database || '/');
  const [overview, setOverview] = useState<RabbitMQOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [leftTab, setLeftTab] = useState<LeftTab>('queues');
  const [sidebarFilter, setSidebarFilter] = useState('');
  const [mainTab, setMainTab] = useState<MainTab>('peek');

  // Selected & target queue
  const [selectedQueue, setSelectedQueue] = useState('');
  const [selectedExchange, setSelectedExchange] = useState<string | null>(null);

  // Peek state
  const [peekCount, setPeekCount] = useState<number>(10);
  const [peekLoading, setPeekLoading] = useState(false);
  const [peekResult, setPeekResult] = useState<RabbitMQPeekResult | null>(null);
  const [selectedMessage, setSelectedMessage] = useState<RabbitMQPeekMessage | null>(null);
  const [prettyPayload, setPrettyPayload] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Publish state
  const [pubExchange, setPubExchange] = useState('');
  const [pubRoutingKey, setPubRoutingKey] = useState('');
  const [pubContentType, setPubContentType] = useState('application/json');
  const [pubPersistent, setPubPersistent] = useState(true);
  const [pubMessageId, setPubMessageId] = useState('');
  const [pubCorrelationId, setPubCorrelationId] = useState('');
  const [pubHeaders, setPubHeaders] = useState<Array<{ key: string; value: string }>>([]);
  const [pubBody, setPubBody] = useState('{\n  "event": "hello",\n  "source": "devdock"\n}');
  const [publishing, setPublishing] = useState(false);

  // Bindings filter
  const [bindingFilter, setBindingFilter] = useState('');

  // Guard dialog state
  const [pendingGuard, setPendingGuard] = useState<{
    decision: GuardDecision;
    preview: string;
    onConfirmAction: () => Promise<void>;
  } | null>(null);
  const [guardLoading, setGuardLoading] = useState(false);

  const loadOverview = useCallback(
    async (targetVhost?: string) => {
      const vh = targetVhost ?? vhost;
      setLoading(true);
      setError(null);
      try {
        const data = await api.rabbitmqOverview(connection.id, vh);
        setOverview(data);
        if (data.active_vhost) setVhost(data.active_vhost);
        if (data.queues.length > 0) {
          setSelectedQueue((prev) => {
            if (prev && data.queues.some((q) => q.name === prev)) return prev;
            return data.queues[0].name;
          });
          setPubRoutingKey((prev) => prev || data.queues[0].name);
        }
      } catch (e) {
        setError((e as Error).message || '加载 RabbitMQ 概览失败');
      } finally {
        setLoading(false);
      }
    },
    [connection.id, vhost],
  );

  useEffect(() => {
    void loadOverview(connection.config.database || '/');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id]);

  const handlePeek = async (queueOverride?: string) => {
    const targetQueue = (queueOverride ?? selectedQueue).trim();
    if (!targetQueue) {
      pushToast({ kind: 'error', title: '请输入或选择目标队列名称' });
      return;
    }
    setPeekLoading(true);
    try {
      const res = await api.rabbitmqPeek(connection.id, {
        vhost,
        queue: targetQueue,
        count: peekCount,
      });
      setPeekResult(res);
      setSelectedMessage(res.messages[0] || null);
    } catch (e) {
      pushToast({ kind: 'error', title: `安全 Peek「${targetQueue}」失败`, detail: (e as Error).message });
    } finally {
      setPeekLoading(false);
    }
  };

  const handlePublish = async (confirmed = false) => {
    setPublishing(true);
    try {
      const headersObj: Record<string, string> = {};
      pubHeaders.forEach((h) => {
        if (h.key.trim()) headersObj[h.key.trim()] = h.value;
      });
      await api.rabbitmqPublish(connection.id, {
        vhost,
        exchange: pubExchange,
        routing_key: pubRoutingKey.trim(),
        content_type: pubContentType.trim() || 'application/json',
        persistent: pubPersistent,
        correlation_id: pubCorrelationId.trim(),
        message_id: pubMessageId.trim(),
        headers: Object.keys(headersObj).length > 0 ? headersObj : undefined,
        body: pubBody,
        confirmed,
      });
      pushToast({
        kind: 'success',
        title: `已发送消息至 ${pubExchange || '(AMQP default)'} → ${pubRoutingKey || '(empty)'}`,
      });
      void loadOverview();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.guard) {
        setPendingGuard({
          decision: e.guard,
          preview: `BASIC.PUBLISH vhost=${vhost} exchange=${pubExchange || '""'} routing_key=${pubRoutingKey}\n${pubBody.slice(0, 400)}`,
          onConfirmAction: () => handlePublish(true),
        });
        return;
      }
      pushToast({ kind: 'error', title: '发送消息失败', detail: (e as Error).message });
    } finally {
      setPublishing(false);
    }
  };

  const handlePurgeQueue = async (queueName: string, confirmed = false) => {
    const q = queueName.trim();
    if (!q) return;
    try {
      const res = await api.rabbitmqPurge(connection.id, {
        vhost,
        queue: q,
        confirmed,
      });
      pushToast({
        kind: 'info',
        title: `已清空队列「${q}」`,
        detail: `共清理 ${res.purged} 条未消费消息`,
      });
      if (peekResult?.queue === q) {
        setPeekResult(null);
        setSelectedMessage(null);
      }
      void loadOverview();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.guard) {
        setPendingGuard({
          decision: e.guard,
          preview: `QUEUE.PURGE vhost=${vhost} queue=${q}`,
          onConfirmAction: () => handlePurgeQueue(q, true),
        });
        return;
      }
      pushToast({ kind: 'error', title: `清空队列「${q}」失败`, detail: (e as Error).message });
    }
  };

  const filteredQueues = useMemo(() => {
    if (!overview) return [];
    const q = sidebarFilter.trim().toLowerCase();
    return overview.queues.filter((item) => !q || item.name.toLowerCase().includes(q));
  }, [overview, sidebarFilter]);

  const filteredExchanges = useMemo(() => {
    if (!overview) return [];
    const q = sidebarFilter.trim().toLowerCase();
    return overview.exchanges.filter((item) => {
      const label = item.name || '(amqp default)';
      return !q || label.toLowerCase().includes(q) || item.type.toLowerCase().includes(q);
    });
  }, [overview, sidebarFilter]);

  const filteredBindings = useMemo(() => {
    if (!overview) return [];
    const q = bindingFilter.trim().toLowerCase();
    return overview.bindings.filter((b) => {
      if (selectedExchange !== null && leftTab === 'exchanges' && b.source !== selectedExchange) {
        return false;
      }
      if (!q) return true;
      return (
        b.source.toLowerCase().includes(q) ||
        b.destination.toLowerCase().includes(q) ||
        b.routing_key.toLowerCase().includes(q)
      );
    });
  }, [bindingFilter, leftTab, overview, selectedExchange]);

  const formattedSelectedPayload = useMemo(() => {
    if (!selectedMessage) return { formatted: '', isJson: false };
    return tryFormatJson(selectedMessage.payload);
  }, [selectedMessage]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(key);
    setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1400);
  };

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 rounded-md bg-[var(--ds-rabbitmq-soft)] px-2 py-1 text-xs font-medium text-[var(--ds-rabbitmq)]">
            <Inbox className="h-3.5 w-3.5" />
            <span>RabbitMQ</span>
          </div>
          <span className="text-xs font-semibold truncate">{connection.name}</span>
          {connection.config.read_only && (
            <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning)]">
              只读模式
            </span>
          )}
          {overview && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] font-mono-code">
              {overview.cluster_name && (
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5">
                  {overview.cluster_name}
                </span>
              )}
              {overview.version && (
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5">
                  v{overview.version}
                </span>
              )}
              {overview.mgmt_available && (
                <>
                  <span>Queues: <strong className="text-[var(--text-primary)]">{overview.totals.queues}</strong></span>
                  <span>Ready: <strong className="text-[var(--text-primary)]">{overview.totals.messages_ready.toLocaleString()}</strong></span>
                  <span>Unacked: <strong className={overview.totals.messages_unacknowledged > 0 ? 'text-[var(--warning)]' : 'text-[var(--text-primary)]'}>{overview.totals.messages_unacknowledged.toLocaleString()}</strong></span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 text-xs">
            <span className="text-[11px] text-[var(--text-muted)]">VHost:</span>
            {overview && overview.vhosts.length > 0 ? (
              <select
                value={vhost}
                onChange={(e) => {
                  const next = e.target.value;
                  setVhost(next);
                  void loadOverview(next);
                }}
                className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-xs outline-none"
              >
                {overview.vhosts.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={vhost}
                onChange={(e) => setVhost(e.target.value)}
                onBlur={() => void loadOverview(vhost)}
                className="h-7 w-24 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-xs outline-none"
              />
            )}
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      </div>

      {error && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <button type="button" onClick={() => void loadOverview()} className="underline cursor-pointer shrink-0">
            重试
          </button>
        </div>
      )}

      {overview && !overview.mgmt_available && (
        <div className="mx-4 mt-3 flex items-start gap-2 rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning)]">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-medium">Management HTTP API 未启用或不可达，已切换至 AMQP 协议模式</div>
            <div className="mt-0.5 opacity-90">
              {overview.mgmt_note || '无法拉取全量 Queue/Exchange 列表，但仍可直接输入 Queue 名称安全 Peek 或发送消息。'}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-1 min-h-0">
        {/* Left Sidebar */}
        <aside className="flex w-72 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          <div className="grid grid-cols-2 gap-1 border-b border-[var(--border-subtle)] p-2">
            <button
              type="button"
              onClick={() => setLeftTab('queues')}
              className={`flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                leftTab === 'queues'
                  ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Inbox className="h-3.5 w-3.5" />
              Queues ({overview?.queues.length || 0})
            </button>
            <button
              type="button"
              onClick={() => setLeftTab('exchanges')}
              className={`flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                leftTab === 'exchanges'
                  ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              Exchanges ({overview?.exchanges.length || 0})
            </button>
          </div>

          <div className="border-b border-[var(--border-subtle)] p-2">
            <div className="flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2">
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
              <input
                value={sidebarFilter}
                onChange={(e) => setSidebarFilter(e.target.value)}
                placeholder={leftTab === 'queues' ? '筛选 Queue...' : '筛选 Exchange...'}
                className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--text-muted)]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {loading && !overview ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" />
                加载拓扑...
              </div>
            ) : leftTab === 'queues' ? (
              filteredQueues.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--text-muted)] px-3">
                  {overview?.mgmt_available ? '无匹配队列' : '请在右侧输入队列名称直接 Peek'}
                </div>
              ) : (
                filteredQueues.map((q) => {
                  const active = selectedQueue === q.name;
                  return (
                    <div
                      key={q.name}
                      onClick={() => {
                        setSelectedQueue(q.name);
                        setPubRoutingKey(q.name);
                      }}
                      className={`group flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                        active
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono-code text-[12px]" title={q.name}>
                          {q.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--text-muted)] tabular-nums">
                          <span>堆积 {q.messages.toLocaleString()}</span>
                          <span>·</span>
                          <span>消费者 {q.consumers}</span>
                          {q.durable && (
                            <span className="rounded bg-[var(--bg-shell)] px-1 text-[10px]">D</span>
                          )}
                        </div>
                      </div>
                      {!connection.config.read_only && (
                        <button
                          type="button"
                          title="清空队列 (Purge)"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handlePurgeQueue(q.name, false);
                          }}
                          className="opacity-0 group-hover:opacity-100 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-opacity cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })
              )
            ) : filteredExchanges.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">无匹配 Exchange</div>
            ) : (
              filteredExchanges.map((ex) => {
                const label = ex.name || '(AMQP default)';
                const active = selectedExchange === ex.name;
                return (
                  <div
                    key={`${ex.name}-${ex.type}`}
                    onClick={() => {
                      setSelectedExchange(ex.name);
                      setPubExchange(ex.name);
                      setMainTab('bindings');
                    }}
                    className={`rounded-lg px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                      active
                        ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono-code text-[12px]" title={label}>
                        {label}
                      </span>
                      <span className="shrink-0 rounded bg-[var(--ds-rabbitmq-soft)] px-1.5 py-px font-mono-code text-[10px] text-[var(--ds-rabbitmq)]">
                        {ex.type}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--text-muted)]">
                      <span>{ex.durable ? 'Durable' : 'Transient'}</span>
                      {ex.internal && <span>· Internal</span>}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Main Panel */}
        <main className="flex flex-1 flex-col min-w-0 min-h-0">
          {/* Sub-navigation */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'peek', label: '安全 Peek 预览', icon: Eye },
                  { id: 'publish', label: '发布消息 (Publish)', icon: Send },
                  { id: 'bindings', label: '拓扑绑定与队列状态', icon: GitBranch },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = mainTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMainTab(t.id)}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--ds-rabbitmq-soft)] text-[var(--ds-rabbitmq)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            <div className="inline-flex items-center gap-1 text-[11px] text-[var(--success)]">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Peek 使用 Nack(requeue=true)，零消息丢失</span>
            </div>
          </div>

          {mainTab === 'peek' && (
            <div className="flex flex-1 flex-col min-h-0">
              <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/50 px-4 py-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">目标 Queue:</span>
                  <input
                    list="rmq-queue-options"
                    value={selectedQueue}
                    onChange={(e) => setSelectedQueue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handlePeek();
                    }}
                    placeholder="输入或选择 Queue 名称..."
                    className="h-7 w-64 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                  />
                  <datalist id="rmq-queue-options">
                    {overview?.queues.map((q) => (
                      <option key={q.name} value={q.name} />
                    ))}
                  </datalist>
                </div>

                <select
                  value={peekCount}
                  onChange={(e) => setPeekCount(Number(e.target.value))}
                  className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs outline-none"
                >
                  <option value={1}>Peek 1 条</option>
                  <option value={5}>Peek 5 条</option>
                  <option value={10}>Peek 10 条</option>
                  <option value={20}>Peek 20 条</option>
                  <option value={50}>Peek 50 条</option>
                </select>

                <button
                  type="button"
                  disabled={peekLoading}
                  onClick={() => void handlePeek()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                >
                  {peekLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                  安全 Peek
                </button>

                {!connection.config.read_only && selectedQueue.trim() && (
                  <button
                    type="button"
                    onClick={() => void handlePurgeQueue(selectedQueue, false)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-2.5 text-xs text-[var(--danger)] hover:opacity-90 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Purge 清空队列
                  </button>
                )}

                {peekResult && (
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    已 Peek {peekResult.messages.length} 条 · 队列当前剩余 {peekResult.remaining_count.toLocaleString()} 条 · {peekResult.duration_ms}ms
                  </span>
                )}
              </div>

              {!peekResult ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                  <Eye className="h-7 w-7 opacity-40" />
                  <span>选择或输入队列名称后点击「安全 Peek」查看队头消息</span>
                </div>
              ) : peekResult.messages.length === 0 ? (
                <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
                  队列「{peekResult.queue}」当前为空，没有可预览的 Ready 消息
                </div>
              ) : (
                <div className="flex flex-1 min-h-0">
                  <div className="w-1/2 min-w-72 overflow-y-auto border-r border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                    {peekResult.messages.map((m) => {
                      const active = selectedMessage?.index === m.index;
                      return (
                        <div
                          key={m.index}
                          onClick={() => setSelectedMessage(m)}
                          className={`px-3 py-2 cursor-pointer transition-colors ${
                            active ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]/70'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-1.5 font-mono-code">
                              <span className="rounded bg-[var(--ds-rabbitmq-soft)] px-1.5 py-px text-[var(--ds-rabbitmq)]">
                                #{m.index}
                              </span>
                              <span className="truncate max-w-44 text-[var(--text-secondary)]">
                                {m.exchange || '(default)'} → {m.routing_key || '(empty)'}
                              </span>
                              {m.redelivered && (
                                <span className="rounded bg-[var(--warning-soft)] px-1 text-[10px] text-[var(--warning)]">
                                  Redelivered
                                </span>
                              )}
                            </div>
                            <span className="text-[var(--text-muted)] tabular-nums shrink-0">
                              {formatBytes(m.size_bytes)}
                            </span>
                          </div>
                          <div className="mt-1 truncate font-mono-code text-xs text-[var(--text-secondary)]">
                            {m.payload || '<empty>'}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[var(--bg-panel)]/35">
                    {selectedMessage && (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 font-mono-code text-xs">
                            <span className="rounded bg-[var(--ds-rabbitmq-soft)] px-2 py-0.5 text-[var(--ds-rabbitmq)]">
                              Message #{selectedMessage.index}
                            </span>
                            <span className="rounded bg-[var(--bg-shell)] px-2 py-0.5 text-[var(--text-secondary)]">
                              {selectedMessage.delivery_mode === 2 ? 'Persistent' : 'Transient'}
                            </span>
                            {selectedMessage.content_type && (
                              <span className="text-[var(--text-muted)]">{selectedMessage.content_type}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPrettyPayload((v) => !v)}
                              className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <FileJson className="h-3 w-3" />
                              {prettyPayload ? '原始文本' : '格式化 JSON'}
                            </button>
                            <button
                              type="button"
                              onClick={() => copyText('rmq-payload', selectedMessage.payload)}
                              className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              {copiedId === 'rmq-payload' ? (
                                <Check className="h-3 w-3 text-[var(--success)]" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              复制 Payload
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs">
                          <div>
                            <span className="text-[11px] text-[var(--text-muted)]">Exchange: </span>
                            <span className="font-mono-code">{selectedMessage.exchange || '(AMQP default)'}</span>
                          </div>
                          <div>
                            <span className="text-[11px] text-[var(--text-muted)]">Routing Key: </span>
                            <span className="font-mono-code">{selectedMessage.routing_key || '-'}</span>
                          </div>
                          {selectedMessage.message_id && (
                            <div>
                              <span className="text-[11px] text-[var(--text-muted)]">Message ID: </span>
                              <span className="font-mono-code">{selectedMessage.message_id}</span>
                            </div>
                          )}
                          {selectedMessage.correlation_id && (
                            <div>
                              <span className="text-[11px] text-[var(--text-muted)]">Correlation ID: </span>
                              <span className="font-mono-code">{selectedMessage.correlation_id}</span>
                            </div>
                          )}
                          {selectedMessage.timestamp && (
                            <div>
                              <span className="text-[11px] text-[var(--text-muted)]">Timestamp: </span>
                              <span className="font-mono-code">{selectedMessage.timestamp}</span>
                            </div>
                          )}
                        </div>

                        {selectedMessage.headers && Object.keys(selectedMessage.headers).length > 0 && (
                          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">Headers</div>
                            <pre className="font-mono-code text-xs whitespace-pre-wrap break-all">
                              {JSON.stringify(selectedMessage.headers, null, 2)}
                            </pre>
                          </div>
                        )}

                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                            <span>Payload {selectedMessage.is_binary ? '(Base64 Binary)' : ''}</span>
                            <span>{formatBytes(selectedMessage.size_bytes)}</span>
                          </div>
                          <pre className="overflow-auto font-mono-code text-xs leading-relaxed whitespace-pre-wrap break-all">
                            {prettyPayload ? formattedSelectedPayload.formatted : selectedMessage.payload}
                          </pre>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {mainTab === 'publish' && (
            <div className="flex-1 overflow-y-auto p-5">
              <div className="mx-auto max-w-3xl space-y-4">
                {connection.config.read_only && (
                  <div className="flex items-center gap-2 rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning)]">
                    <EyeOff className="h-4 w-4 shrink-0" />
                    当前连接处于只读保护模式，禁止发布消息。
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      Target Exchange（留空表示 AMQP Default Exchange）
                    </label>
                    <input
                      list="rmq-exchange-options"
                      value={pubExchange}
                      onChange={(e) => setPubExchange(e.target.value)}
                      placeholder="留空直投 Queue，或填写 Exchange 名称"
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                    />
                    <datalist id="rmq-exchange-options">
                      {overview?.exchanges
                        .filter((e) => e.name)
                        .map((e) => (
                          <option key={e.name} value={e.name} />
                        ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      Routing Key（Default Exchange 下填写目标 Queue 名）
                    </label>
                    <input
                      list="rmq-queue-options"
                      value={pubRoutingKey}
                      onChange={(e) => setPubRoutingKey(e.target.value)}
                      placeholder="routing.key 或队列名"
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Content-Type</label>
                    <input
                      value={pubContentType}
                      onChange={(e) => setPubContentType(e.target.value)}
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">投递持久化</label>
                    <select
                      value={pubPersistent ? '2' : '1'}
                      onChange={(e) => setPubPersistent(e.target.value === '2')}
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none"
                    >
                      <option value="2">Persistent (2)</option>
                      <option value="1">Transient (1)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Message ID（可选）</label>
                    <input
                      value={pubMessageId}
                      onChange={(e) => setPubMessageId(e.target.value)}
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Correlation ID（可选）</label>
                    <input
                      value={pubCorrelationId}
                      onChange={(e) => setPubCorrelationId(e.target.value)}
                      className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none"
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[11px] text-[var(--text-muted)]">Headers（可选）</label>
                    <button
                      type="button"
                      onClick={() => setPubHeaders((prev) => [...prev, { key: '', value: '' }])}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      添加 Header
                    </button>
                  </div>
                  {pubHeaders.length > 0 && (
                    <div className="space-y-1.5">
                      {pubHeaders.map((h, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            value={h.key}
                            onChange={(e) =>
                              setPubHeaders((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                              )
                            }
                            placeholder="Header Key"
                            className="h-7 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-xs outline-none"
                          />
                          <input
                            value={h.value}
                            onChange={(e) =>
                              setPubHeaders((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                              )
                            }
                            placeholder="Header Value"
                            className="h-7 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-xs outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setPubHeaders((prev) => prev.filter((_, i) => i !== idx))}
                            className="flex h-7 w-7 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[11px] text-[var(--text-muted)]">Payload Body</label>
                    <button
                      type="button"
                      onClick={() => {
                        const res = tryFormatJson(pubBody);
                        if (res.isJson) setPubBody(res.formatted);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <FileJson className="h-3 w-3" />
                      格式化 JSON
                    </button>
                  </div>
                  <textarea
                    rows={9}
                    value={pubBody}
                    onChange={(e) => setPubBody(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={publishing || connection.config.read_only}
                    onClick={() => void handlePublish(false)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    {publishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    {publishing ? '发布中...' : '发送消息'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {mainTab === 'bindings' && (
            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              {!overview?.mgmt_available ? (
                <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-[var(--text-muted)]">
                  拓扑绑定与队列速率统计依赖 RabbitMQ Management HTTP API（默认端口 15672）。请在连接配置中开启或检查 Management 端口。
                </div>
              ) : (
                <>
                  <div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-xs font-semibold">Exchange → Queue 路由拓扑 ({filteredBindings.length})</h3>
                        {selectedExchange !== null && leftTab === 'exchanges' && (
                          <button
                            type="button"
                            onClick={() => setSelectedExchange(null)}
                            className="inline-flex items-center gap-1 rounded bg-[var(--bg-shell)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            已筛选 Exchange: {selectedExchange || '(AMQP default)'}
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div className="flex h-7 w-64 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2">
                        <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <input
                          value={bindingFilter}
                          onChange={(e) => setBindingFilter(e.target.value)}
                          placeholder="过滤 Source / Routing Key / Queue..."
                          className="w-full bg-transparent text-xs outline-none"
                        />
                      </div>
                    </div>

                    <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-muted)]">
                          <tr>
                            <th className="px-3 py-2">Source Exchange</th>
                            <th className="px-3 py-2">Routing Key</th>
                            <th className="px-3 py-2">目标类型</th>
                            <th className="px-3 py-2">Destination</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code">
                          {filteredBindings.map((b, idx) => (
                            <tr key={`${b.source}-${b.destination}-${b.routing_key}-${idx}`} className="hover:bg-[var(--bg-hover)]/50">
                              <td className="px-3 py-2">{b.source || '(AMQP default)'}</td>
                              <td className="px-3 py-2 text-[var(--ds-rabbitmq)]">{b.routing_key || '-'}</td>
                              <td className="px-3 py-2 text-[var(--text-muted)]">{b.destination_type}</td>
                              <td
                                className="px-3 py-2 text-[var(--accent)] hover:underline cursor-pointer"
                                onClick={() => {
                                  if (b.destination_type === 'queue') {
                                    setSelectedQueue(b.destination);
                                    setMainTab('peek');
                                  }
                                }}
                              >
                                <span className="inline-flex items-center gap-1">
                                  <ArrowRight className="h-3 w-3 opacity-60" />
                                  {b.destination}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
                      <Activity className="h-3.5 w-3.5 text-[var(--ds-rabbitmq)]" />
                      队列实时堆积与吞吐 ({overview.queues.length})
                    </h3>
                    <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-muted)]">
                          <tr>
                            <th className="px-3 py-2">Queue</th>
                            <th className="px-3 py-2">状态</th>
                            <th className="px-3 py-2 text-right">Ready</th>
                            <th className="px-3 py-2 text-right">Unacked</th>
                            <th className="px-3 py-2 text-right">Consumers</th>
                            <th className="px-3 py-2 text-right">Pub / Del (msg/s)</th>
                            <th className="px-3 py-2 text-right">Memory</th>
                            {!connection.config.read_only && <th className="px-3 py-2 text-right">操作</th>}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code tabular-nums">
                          {overview.queues.map((q) => (
                            <tr key={q.name} className="hover:bg-[var(--bg-hover)]/50">
                              <td
                                className="px-3 py-2 text-[var(--accent)] hover:underline cursor-pointer"
                                onClick={() => {
                                  setSelectedQueue(q.name);
                                  setMainTab('peek');
                                }}
                              >
                                {q.name}
                              </td>
                              <td className="px-3 py-2">{q.state || 'running'}</td>
                              <td className="px-3 py-2 text-right font-semibold">{q.messages_ready.toLocaleString()}</td>
                              <td className={`px-3 py-2 text-right ${q.messages_unacknowledged > 0 ? 'text-[var(--warning)]' : ''}`}>
                                {q.messages_unacknowledged.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-right">{q.consumers}</td>
                              <td className="px-3 py-2 text-right">
                                {q.publish_rate.toFixed(1)} / {q.deliver_rate.toFixed(1)}
                              </td>
                              <td className="px-3 py-2 text-right">{formatBytes(q.memory)}</td>
                              {!connection.config.read_only && (
                                <td className="px-3 py-2 text-right">
                                  <button
                                    type="button"
                                    onClick={() => void handlePurgeQueue(q.name, false)}
                                    className="rounded px-1.5 py-0.5 text-[11px] text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
                                  >
                                    Purge
                                  </button>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </main>
      </div>

      <GuardConfirmDialog
        open={Boolean(pendingGuard)}
        decision={pendingGuard?.decision}
        commandPreview={pendingGuard?.preview || ''}
        loading={guardLoading}
        onCancel={() => setPendingGuard(null)}
        onConfirm={async () => {
          if (!pendingGuard) return;
          setGuardLoading(true);
          try {
            const action = pendingGuard.onConfirmAction;
            setPendingGuard(null);
            await action();
          } finally {
            setGuardLoading(false);
          }
        }}
      />
    </div>
  );
};
