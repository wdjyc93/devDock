import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileJson,
  Filter,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Server,
  Settings2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { GuardConfirmDialog } from '@/components/GuardConfirmDialog';
import { useWorkspaceStore } from '@/stores/workspace';
import type {
  Connection,
  GuardDecision,
  KafkaConsumerGroupDetail,
  KafkaMessageRecord,
  KafkaOverview,
  KafkaPeekResult,
  KafkaTopicDetail,
} from '@/types';

interface KafkaWorkspaceProps {
  connection: Connection;
}

type LeftTab = 'topics' | 'groups';
type TopicSubTab = 'peek' | 'produce' | 'partitions' | 'configs';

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

export const KafkaWorkspace: React.FC<KafkaWorkspaceProps> = ({ connection }) => {
  const { pushToast } = useWorkspaceStore();

  const [overview, setOverview] = useState<KafkaOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [leftTab, setLeftTab] = useState<LeftTab>('topics');
  const [sidebarFilter, setSidebarFilter] = useState('');
  const [showInternal, setShowInternal] = useState(false);

  // Selection
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [topicDetail, setTopicDetail] = useState<KafkaTopicDetail | null>(null);
  const [topicLoading, setTopicLoading] = useState(false);
  const [topicSubTab, setTopicSubTab] = useState<TopicSubTab>('peek');

  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [groupDetail, setGroupDetail] = useState<KafkaConsumerGroupDetail | null>(null);
  const [groupLoading, setGroupLoading] = useState(false);

  // Peek state
  const [peekPartition, setPeekPartition] = useState<number>(-1);
  const [peekMode, setPeekMode] = useState<'latest' | 'earliest' | 'offset'>('latest');
  const [peekOffset, setPeekOffset] = useState<string>('0');
  const [peekLimit, setPeekLimit] = useState<number>(20);
  const [peekFilter, setPeekFilter] = useState<string>('');
  const [peekLoading, setPeekLoading] = useState(false);
  const [peekResult, setPeekResult] = useState<KafkaPeekResult | null>(null);
  const [selectedMessage, setSelectedMessage] = useState<KafkaMessageRecord | null>(null);
  const [prettyPayload, setPrettyPayload] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Produce state
  const [producePartition, setProducePartition] = useState<number>(-1);
  const [produceKey, setProduceKey] = useState('');
  const [produceValue, setProduceValue] = useState('{\n  "event": "test",\n  "ts": 1700000000\n}');
  const [produceHeaders, setProduceHeaders] = useState<Array<{ key: string; value: string }>>([]);
  const [producing, setProducing] = useState(false);

  // Config filter
  const [configFilter, setConfigFilter] = useState('');

  // Create topic modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newTopicName, setNewTopicName] = useState('');
  const [newPartitions, setNewPartitions] = useState(3);
  const [newReplicas, setNewReplicas] = useState(1);
  const [creatingTopic, setCreatingTopic] = useState(false);

  // Guard confirmation state
  const [pendingGuard, setPendingGuard] = useState<{
    decision: GuardDecision;
    preview: string;
    onConfirmAction: () => Promise<void>;
  } | null>(null);
  const [guardLoading, setGuardLoading] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.kafkaOverview(connection.id);
      setOverview(data);
      setSelectedTopic((prev) => {
        if (prev && data.topics.some((t) => t.name === prev)) return prev;
        const firstUser = data.topics.find((t) => !t.internal);
        return firstUser ? firstUser.name : data.topics[0]?.name || null;
      });
    } catch (e) {
      setError((e as Error).message || '加载 Kafka 集群概览失败');
    } finally {
      setLoading(false);
    }
  }, [connection.id]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const loadTopicDetail = useCallback(
    async (topic: string) => {
      setTopicLoading(true);
      try {
        const detail = await api.kafkaTopicDetail(connection.id, topic);
        setTopicDetail(detail);
      } catch (e) {
        pushToast({ kind: 'error', title: `获取 Topic「${topic}」详情失败`, detail: (e as Error).message });
      } finally {
        setTopicLoading(false);
      }
    },
    [connection.id, pushToast],
  );

  const handlePeek = useCallback(
    async (topicName?: string) => {
      const target = topicName ?? selectedTopic;
      if (!target) return;
      setPeekLoading(true);
      try {
        const res = await api.kafkaPeek(connection.id, {
          topic: target,
          partition: peekPartition,
          mode: peekMode,
          offset: peekMode === 'offset' ? Math.max(0, Number(peekOffset) || 0) : 0,
          limit: peekLimit,
          filter: peekFilter.trim(),
        });
        setPeekResult(res);
        setSelectedMessage(res.messages[0] || null);
      } catch (e) {
        pushToast({ kind: 'error', title: '拉取消息失败', detail: (e as Error).message });
      } finally {
        setPeekLoading(false);
      }
    },
    [connection.id, peekFilter, peekLimit, peekMode, peekOffset, peekPartition, pushToast, selectedTopic],
  );

  useEffect(() => {
    if (leftTab === 'topics' && selectedTopic) {
      setPeekPartition(-1);
      setPeekResult(null);
      setSelectedMessage(null);
      void loadTopicDetail(selectedTopic);
    }
  }, [leftTab, loadTopicDetail, selectedTopic]);

  const loadGroupDetail = useCallback(
    async (group: string) => {
      setGroupLoading(true);
      try {
        const detail = await api.kafkaGroupDetail(connection.id, group);
        setGroupDetail(detail);
      } catch (e) {
        pushToast({ kind: 'error', title: `获取 Consumer Group「${group}」失败`, detail: (e as Error).message });
      } finally {
        setGroupLoading(false);
      }
    },
    [connection.id, pushToast],
  );

  useEffect(() => {
    if (leftTab === 'groups' && selectedGroup) {
      void loadGroupDetail(selectedGroup);
    }
  }, [leftTab, loadGroupDetail, selectedGroup]);

  const filteredTopics = useMemo(() => {
    if (!overview) return [];
    const q = sidebarFilter.trim().toLowerCase();
    return overview.topics.filter((t) => {
      if (!showInternal && t.internal) return false;
      if (q && !t.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [overview, showInternal, sidebarFilter]);

  const filteredGroups = useMemo(() => {
    if (!overview) return [];
    const q = sidebarFilter.trim().toLowerCase();
    return overview.consumer_groups.filter((g) => !q || g.group.toLowerCase().includes(q));
  }, [overview, sidebarFilter]);

  const filteredConfigs = useMemo(() => {
    if (!topicDetail?.configs) return [];
    const q = configFilter.trim().toLowerCase();
    if (!q) return topicDetail.configs;
    return topicDetail.configs.filter(
      (c) => c.key.toLowerCase().includes(q) || c.value.toLowerCase().includes(q),
    );
  }, [configFilter, topicDetail]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(key);
    setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1400);
  };

  const handleProduce = async (confirmed = false) => {
    if (!selectedTopic) return;
    setProducing(true);
    try {
      const headers = produceHeaders.filter((h) => h.key.trim() !== '');
      const res = await api.kafkaProduce(connection.id, {
        topic: selectedTopic,
        partition: producePartition,
        key: produceKey,
        value: produceValue,
        headers,
        confirmed,
      });
      pushToast({
        kind: 'success',
        title: `消息已发送至 ${res.topic} [P${res.partition} @ ${res.offset}]`,
      });
      void loadTopicDetail(selectedTopic);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.guard) {
        setPendingGuard({
          decision: e.guard,
          preview: `PRODUCE TO ${selectedTopic} (partition=${producePartition === -1 ? 'auto' : producePartition}, key=${produceKey || '<empty>'})\n${produceValue.slice(0, 400)}`,
          onConfirmAction: () => handleProduce(true),
        });
        return;
      }
      pushToast({ kind: 'error', title: '发送消息失败', detail: (e as Error).message });
    } finally {
      setProducing(false);
    }
  };

  const handleCreateTopic = async (confirmed = false) => {
    const name = newTopicName.trim();
    if (!name) {
      pushToast({ kind: 'error', title: '请输入 Topic 名称' });
      return;
    }
    setCreatingTopic(true);
    try {
      await api.kafkaCreateTopic(connection.id, {
        topic: name,
        partitions: newPartitions,
        replication_factor: newReplicas,
        confirmed,
      });
      pushToast({ kind: 'success', title: `已创建 Topic：${name}` });
      setCreateOpen(false);
      setNewTopicName('');
      await loadOverview();
      setLeftTab('topics');
      setSelectedTopic(name);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.guard) {
        setPendingGuard({
          decision: e.guard,
          preview: `CREATE TOPIC ${name} (partitions=${newPartitions}, replication_factor=${newReplicas})`,
          onConfirmAction: () => handleCreateTopic(true),
        });
        return;
      }
      pushToast({ kind: 'error', title: '创建 Topic 失败', detail: (e as Error).message });
    } finally {
      setCreatingTopic(false);
    }
  };

  const handleDeleteTopic = async (topic: string, confirmed = false) => {
    try {
      await api.kafkaDeleteTopic(connection.id, topic, confirmed);
      pushToast({ kind: 'info', title: `已删除 Topic：${topic}` });
      if (selectedTopic === topic) {
        setSelectedTopic(null);
        setTopicDetail(null);
      }
      await loadOverview();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.guard) {
        setPendingGuard({
          decision: e.guard,
          preview: `DELETE TOPIC ${topic}`,
          onConfirmAction: () => handleDeleteTopic(topic, true),
        });
        return;
      }
      pushToast({ kind: 'error', title: '删除 Topic 失败', detail: (e as Error).message });
    }
  };

  const formattedSelectedPayload = useMemo(() => {
    if (!selectedMessage) return { formatted: '', isJson: false };
    return tryFormatJson(selectedMessage.value);
  }, [selectedMessage]);

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top cluster bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 rounded-md bg-[var(--ds-kafka-soft)] px-2 py-1 text-xs font-medium text-[var(--ds-kafka)]">
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Kafka</span>
          </div>
          <span className="text-xs font-semibold truncate">{connection.name}</span>
          {connection.config.read_only && (
            <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning)]">
              只读模式
            </span>
          )}
          {overview && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] font-mono-code">
              <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5">
                <Server className="h-3 w-3 text-[var(--ds-kafka)]" />
                {overview.brokers.length} Brokers
              </span>
              {overview.cluster_id && (
                <span className="hidden md:inline rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5">
                  Cluster: {overview.cluster_id}
                </span>
              )}
              <span>
                Topics: <strong className="text-[var(--text-primary)]">{overview.topics.filter((t) => !t.internal).length}</strong>
              </span>
              <span>
                Groups: <strong className="text-[var(--text-primary)]">{overview.consumer_groups.length}</strong>
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!connection.config.read_only && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新建 Topic
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新集群
          </button>
        </div>
      </div>

      {error && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="shrink-0 rounded px-2 py-0.5 font-medium underline cursor-pointer"
          >
            重试
          </button>
        </div>
      )}

      {/* Split Layout */}
      <div className="flex flex-1 min-h-0">
        {/* Left Navigation Panel */}
        <aside className="flex w-72 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          <div className="grid grid-cols-2 gap-1 border-b border-[var(--border-subtle)] p-2">
            <button
              type="button"
              onClick={() => setLeftTab('topics')}
              className={`flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                leftTab === 'topics'
                  ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Topics ({overview ? overview.topics.filter((t) => showInternal || !t.internal).length : 0})
            </button>
            <button
              type="button"
              onClick={() => {
                setLeftTab('groups');
                if (!selectedGroup && overview?.consumer_groups[0]) {
                  setSelectedGroup(overview.consumer_groups[0].group);
                }
              }}
              className={`flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                leftTab === 'groups'
                  ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              消费组 ({overview?.consumer_groups.length || 0})
            </button>
          </div>

          <div className="p-2 space-y-1.5 border-b border-[var(--border-subtle)]">
            <div className="flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2">
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
              <input
                value={sidebarFilter}
                onChange={(e) => setSidebarFilter(e.target.value)}
                placeholder={leftTab === 'topics' ? '筛选 Topic...' : '筛选 Consumer Group...'}
                className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--text-muted)]"
              />
            </div>
            {leftTab === 'topics' && (
              <label className="flex items-center gap-1.5 px-0.5 text-[11px] text-[var(--text-muted)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showInternal}
                  onChange={(e) => setShowInternal(e.target.checked)}
                  className="rounded accent-[var(--ds-kafka)]"
                />
                显示内部 Topic（如 __consumer_offsets）
              </label>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {loading && !overview ? (
              <div className="flex items-center justify-center py-10 text-xs text-[var(--text-muted)] gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在加载元数据...
              </div>
            ) : leftTab === 'topics' ? (
              filteredTopics.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">无匹配 Topic</div>
              ) : (
                filteredTopics.map((t) => {
                  const active = selectedTopic === t.name;
                  return (
                    <div
                      key={t.name}
                      onClick={() => setSelectedTopic(t.name)}
                      className={`group flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                        active
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono-code text-[12px]" title={t.name}>
                          {t.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--text-muted)] tabular-nums">
                          <span>{t.partitions} 分区</span>
                          <span>·</span>
                          <span>{t.total_messages.toLocaleString()} 条</span>
                        </div>
                      </div>
                      {!connection.config.read_only && !t.internal && (
                        <button
                          type="button"
                          title="删除 Topic"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteTopic(t.name, false);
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
            ) : filteredGroups.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">无 Consumer Group</div>
            ) : (
              filteredGroups.map((g) => {
                const active = selectedGroup === g.group;
                const isStable = g.state.toLowerCase() === 'stable';
                return (
                  <div
                    key={g.group}
                    onClick={() => setSelectedGroup(g.group)}
                    className={`rounded-lg px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                      active
                        ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono-code text-[12px]" title={g.group}>
                        {g.group}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-px text-[10px] ${
                          isStable
                            ? 'bg-[var(--success-soft)] text-[var(--success)]'
                            : 'bg-[var(--bg-shell)] text-[var(--text-muted)]'
                        }`}
                      >
                        {g.state || 'Unknown'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)] font-mono-code">
                      Coordinator #{g.coordinator}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Detail Workspace */}
        <main className="flex flex-1 flex-col min-w-0 min-h-0">
          {leftTab === 'topics' ? (
            !selectedTopic ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                <Layers className="h-8 w-8 opacity-40" />
                <span>请在左侧选择一个 Topic 查看分区、Lag 或消费预览</span>
              </div>
            ) : (
              <>
                {/* Topic Header + SubTabs */}
                <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 pt-3 pb-2 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <h2 className="font-mono-code text-sm font-semibold truncate">{selectedTopic}</h2>
                      {topicDetail?.internal && (
                        <span className="rounded bg-[var(--bg-shell)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                          Internal
                        </span>
                      )}
                      {topicLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />}
                    </div>

                    {topicDetail && (
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)] tabular-nums">
                        <span>
                          分区数: <strong className="text-[var(--text-primary)]">{topicDetail.partitions.length}</strong>
                        </span>
                        <span>
                          总消息: <strong className="text-[var(--text-primary)]">{topicDetail.total_messages.toLocaleString()}</strong>
                        </span>
                        <span>
                          总 Lag:{' '}
                          <strong
                            className={
                              topicDetail.total_lag > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'
                            }
                          >
                            {topicDetail.total_lag.toLocaleString()}
                          </strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => void loadTopicDetail(selectedTopic)}
                          className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <RefreshCw className="h-3 w-3" />
                          刷新
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: 'peek', label: '消息预览 (Peek)', icon: Eye },
                        { id: 'produce', label: '生产消息 (Produce)', icon: Send },
                        { id: 'partitions', label: '分区与消费 Lag', icon: Activity },
                        { id: 'configs', label: 'Topic 配置', icon: Settings2 },
                      ] as const
                    ).map((tab) => {
                      const Icon = tab.icon;
                      const active = topicSubTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setTopicSubTab(tab.id)}
                          className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--ds-kafka-soft)] text-[var(--ds-kafka)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* SubTab Body */}
                <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                  {topicSubTab === 'peek' && (
                    <div className="flex flex-1 flex-col min-h-0">
                      {/* Peek Filter Bar */}
                      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/50 px-4 py-2 text-xs">
                        <select
                          value={peekPartition}
                          onChange={(e) => setPeekPartition(Number(e.target.value))}
                          className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs outline-none"
                        >
                          <option value={-1}>全部分区</option>
                          {topicDetail?.partitions.map((p) => (
                            <option key={p.partition} value={p.partition}>
                              Partition {p.partition} ({p.start_offset}..{p.end_offset})
                            </option>
                          ))}
                        </select>

                        <select
                          value={peekMode}
                          onChange={(e) => setPeekMode(e.target.value as 'latest' | 'earliest' | 'offset')}
                          className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs outline-none"
                        >
                          <option value="latest">最新消息 (Tail)</option>
                          <option value="earliest">最早消息 (Head)</option>
                          <option value="offset">指定 Offset</option>
                        </select>

                        {peekMode === 'offset' && (
                          <input
                            type="number"
                            value={peekOffset}
                            onChange={(e) => setPeekOffset(e.target.value)}
                            placeholder="Offset"
                            className="h-7 w-24 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-xs outline-none"
                          />
                        )}

                        <select
                          value={peekLimit}
                          onChange={(e) => setPeekLimit(Number(e.target.value))}
                          className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs outline-none"
                        >
                          <option value={10}>10 条</option>
                          <option value={20}>20 条</option>
                          <option value={50}>50 条</option>
                          <option value={100}>100 条</option>
                        </select>

                        <div className="flex h-7 flex-1 min-w-44 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2">
                          <Filter className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                          <input
                            value={peekFilter}
                            onChange={(e) => setPeekFilter(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handlePeek();
                            }}
                            placeholder="按 Key / Payload 关键字过滤..."
                            className="w-full bg-transparent text-xs outline-none"
                          />
                        </div>

                        <button
                          type="button"
                          disabled={peekLoading}
                          onClick={() => void handlePeek()}
                          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                        >
                          {peekLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                          拉取消息
                        </button>

                        {peekResult && (
                          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            命中 {peekResult.messages.length} 条（扫描 {peekResult.scanned} 条 · {peekResult.duration_ms}ms）
                          </span>
                        )}
                      </div>

                      {/* Messages List + Inspector */}
                      {!peekResult ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                          <Eye className="h-7 w-7 opacity-40" />
                          <span>点击「拉取消息」安全只读预览分区记录（不提交 Consumer Offset）</span>
                        </div>
                      ) : peekResult.messages.length === 0 ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-1 text-xs text-[var(--text-muted)]">
                          <span>当前条件下未查询到消息</span>
                        </div>
                      ) : (
                        <div className="flex flex-1 min-h-0">
                          {/* Left list */}
                          <div className="w-1/2 min-w-72 overflow-y-auto border-r border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                            {peekResult.messages.map((m) => {
                              const isSel =
                                selectedMessage?.partition === m.partition && selectedMessage?.offset === m.offset;
                              return (
                                <div
                                  key={`${m.partition}-${m.offset}`}
                                  onClick={() => setSelectedMessage(m)}
                                  className={`px-3 py-2 cursor-pointer transition-colors ${
                                    isSel ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]/70'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <div className="flex items-center gap-1.5 font-mono-code">
                                      <span className="rounded bg-[var(--ds-kafka-soft)] px-1.5 py-px text-[var(--ds-kafka)]">
                                        P{m.partition}
                                      </span>
                                      <span className="font-semibold text-[var(--text-primary)]">
                                        @{m.offset}
                                      </span>
                                      {m.key && (
                                        <span className="max-w-36 truncate rounded bg-[var(--bg-shell)] px-1.5 py-px text-[var(--text-secondary)]">
                                          key: {m.key}
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[var(--text-muted)] tabular-nums shrink-0">
                                      {formatBytes(m.size_bytes)}
                                    </span>
                                  </div>
                                  <div className="mt-1 truncate font-mono-code text-xs text-[var(--text-secondary)]">
                                    {m.value || '<empty>'}
                                  </div>
                                  <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">{m.timestamp}</div>
                                </div>
                              );
                            })}
                          </div>

                          {/* Right Message Detail */}
                          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[var(--bg-panel)]/35">
                            {selectedMessage ? (
                              <>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 font-mono-code text-xs">
                                    <span className="rounded bg-[var(--ds-kafka-soft)] px-2 py-0.5 text-[var(--ds-kafka)]">
                                      Partition {selectedMessage.partition}
                                    </span>
                                    <span className="font-semibold">Offset {selectedMessage.offset}</span>
                                    <span className="text-[var(--text-muted)]">{selectedMessage.timestamp}</span>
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
                                      onClick={() => copyText('payload', selectedMessage.value)}
                                      className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                                    >
                                      {copiedId === 'payload' ? (
                                        <Check className="h-3 w-3 text-[var(--success)]" />
                                      ) : (
                                        <Copy className="h-3 w-3" />
                                      )}
                                      复制 Value
                                    </button>
                                  </div>
                                </div>

                                {selectedMessage.key && (
                                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                                    <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">Message Key</div>
                                    <div className="font-mono-code text-xs break-all">{selectedMessage.key}</div>
                                  </div>
                                )}

                                {selectedMessage.headers && selectedMessage.headers.length > 0 && (
                                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                                    <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                                      Headers ({selectedMessage.headers.length})
                                    </div>
                                    <div className="space-y-1 font-mono-code text-xs">
                                      {selectedMessage.headers.map((h, idx) => (
                                        <div key={idx} className="flex gap-2">
                                          <span className="text-[var(--text-muted)] shrink-0">{h.key}:</span>
                                          <span className="break-all">{h.value}</span>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                                  <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                                    <span>
                                      Payload {selectedMessage.is_binary ? '(Base64 Binary)' : formattedSelectedPayload.isJson ? '(JSON)' : '(Text)'}
                                    </span>
                                    <span>{formatBytes(selectedMessage.size_bytes)}</span>
                                  </div>
                                  <pre className="overflow-auto font-mono-code text-xs leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-all">
                                    {prettyPayload ? formattedSelectedPayload.formatted : selectedMessage.value}
                                  </pre>
                                </div>
                              </>
                            ) : (
                              <div className="text-xs text-[var(--text-muted)]">选择左侧一条消息查看详情</div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {topicSubTab === 'produce' && (
                    <div className="flex-1 overflow-y-auto p-5">
                      <div className="mx-auto max-w-3xl space-y-4">
                        {connection.config.read_only && (
                          <div className="flex items-center gap-2 rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning)]">
                            <EyeOff className="h-4 w-4 shrink-0" />
                            当前连接处于只读保护模式，禁止发送消息。
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">目标分区</label>
                            <select
                              value={producePartition}
                              onChange={(e) => setProducePartition(Number(e.target.value))}
                              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none"
                            >
                              <option value={-1}>自动分配（按 Key Hash / Sticky）</option>
                              {topicDetail?.partitions.map((p) => (
                                <option key={p.partition} value={p.partition}>
                                  Partition {p.partition}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Message Key（可选）</label>
                            <input
                              value={produceKey}
                              onChange={(e) => setProduceKey(e.target.value)}
                              placeholder="用于分区路由或业务幂等键"
                              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                        </div>

                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <label className="text-[11px] text-[var(--text-muted)]">Headers（可选）</label>
                            <button
                              type="button"
                              onClick={() => setProduceHeaders((prev) => [...prev, { key: '', value: '' }])}
                              className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              <Plus className="h-3 w-3" />
                              添加 Header
                            </button>
                          </div>
                          {produceHeaders.length > 0 && (
                            <div className="space-y-1.5">
                              {produceHeaders.map((h, idx) => (
                                <div key={idx} className="flex items-center gap-2">
                                  <input
                                    value={h.key}
                                    onChange={(e) =>
                                      setProduceHeaders((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                                      )
                                    }
                                    placeholder="Header Key"
                                    className="h-7 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-xs outline-none"
                                  />
                                  <input
                                    value={h.value}
                                    onChange={(e) =>
                                      setProduceHeaders((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                                      )
                                    }
                                    placeholder="Header Value"
                                    className="h-7 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-xs outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setProduceHeaders((prev) => prev.filter((_, i) => i !== idx))}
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
                            <label className="text-[11px] text-[var(--text-muted)]">Message Value (Payload)</label>
                            <button
                              type="button"
                              onClick={() => {
                                const res = tryFormatJson(produceValue);
                                if (res.isJson) setProduceValue(res.formatted);
                              }}
                              className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <FileJson className="h-3 w-3" />
                              格式化 JSON
                            </button>
                          </div>
                          <textarea
                            rows={10}
                            value={produceValue}
                            onChange={(e) => setProduceValue(e.target.value)}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                          />
                        </div>

                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={producing || connection.config.read_only}
                            onClick={() => void handleProduce(false)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                          >
                            {producing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                            {producing ? '发送中...' : `发送至 ${selectedTopic}`}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {topicSubTab === 'partitions' && topicDetail && (
                    <div className="flex-1 overflow-y-auto p-4 space-y-5">
                      <div>
                        <h3 className="mb-2 text-xs font-semibold text-[var(--text-primary)]">
                          分区分布与水位线 ({topicDetail.partitions.length})
                        </h3>
                        <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                          <table className="w-full text-left text-xs">
                            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-muted)]">
                              <tr>
                                <th className="px-3 py-2">Partition</th>
                                <th className="px-3 py-2">Leader</th>
                                <th className="px-3 py-2">Replicas</th>
                                <th className="px-3 py-2">ISR</th>
                                <th className="px-3 py-2 text-right">Start Offset</th>
                                <th className="px-3 py-2 text-right">End Offset</th>
                                <th className="px-3 py-2 text-right">消息数</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code tabular-nums">
                              {topicDetail.partitions.map((p) => (
                                <tr key={p.partition} className="hover:bg-[var(--bg-hover)]/50">
                                  <td className="px-3 py-2 font-semibold">{p.partition}</td>
                                  <td className="px-3 py-2">Broker #{p.leader}</td>
                                  <td className="px-3 py-2">{p.replicas.join(', ')}</td>
                                  <td className="px-3 py-2">{p.isr.join(', ')}</td>
                                  <td className="px-3 py-2 text-right">{p.start_offset.toLocaleString()}</td>
                                  <td className="px-3 py-2 text-right">{p.end_offset.toLocaleString()}</td>
                                  <td className="px-3 py-2 text-right font-semibold">{p.message_count.toLocaleString()}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div>
                        <h3 className="mb-2 text-xs font-semibold text-[var(--text-primary)]">
                          关联 Consumer Group Lag ({topicDetail.group_lags.length})
                        </h3>
                        {topicDetail.group_lags.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-muted)]">
                            暂无消费组在该 Topic 上提交过 Offset
                          </div>
                        ) : (
                          <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                            <table className="w-full text-left text-xs">
                              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-muted)]">
                                <tr>
                                  <th className="px-3 py-2">Consumer Group</th>
                                  <th className="px-3 py-2">状态</th>
                                  <th className="px-3 py-2">Partition</th>
                                  <th className="px-3 py-2 text-right">Committed</th>
                                  <th className="px-3 py-2 text-right">End Offset</th>
                                  <th className="px-3 py-2 text-right">Lag</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code tabular-nums">
                                {topicDetail.group_lags.map((l, idx) => (
                                  <tr key={`${l.group}-${l.partition}-${idx}`} className="hover:bg-[var(--bg-hover)]/50">
                                    <td
                                      className="px-3 py-2 text-[var(--accent)] hover:underline cursor-pointer"
                                      onClick={() => {
                                        setLeftTab('groups');
                                        setSelectedGroup(l.group);
                                      }}
                                    >
                                      {l.group}
                                    </td>
                                    <td className="px-3 py-2">{l.state}</td>
                                    <td className="px-3 py-2">{l.partition}</td>
                                    <td className="px-3 py-2 text-right">{l.committed_offset.toLocaleString()}</td>
                                    <td className="px-3 py-2 text-right">{l.end_offset.toLocaleString()}</td>
                                    <td
                                      className={`px-3 py-2 text-right font-semibold ${
                                        l.lag > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'
                                      }`}
                                    >
                                      {l.lag.toLocaleString()}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {topicSubTab === 'configs' && (
                    <div className="flex-1 overflow-y-auto p-4 space-y-3">
                      <div className="flex h-8 max-w-sm items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5">
                        <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <input
                          value={configFilter}
                          onChange={(e) => setConfigFilter(e.target.value)}
                          placeholder="搜索 Topic 配置项..."
                          className="w-full bg-transparent text-xs outline-none"
                        />
                      </div>
                      <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-muted)]">
                            <tr>
                              <th className="px-3 py-2">配置项</th>
                              <th className="px-3 py-2">当前值</th>
                              <th className="px-3 py-2">来源</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code">
                            {filteredConfigs.map((c) => (
                              <tr key={c.key} className="hover:bg-[var(--bg-hover)]/50">
                                <td className="px-3 py-2 text-[var(--text-primary)]">{c.key}</td>
                                <td className="px-3 py-2 text-[var(--text-secondary)] break-all">{c.value}</td>
                                <td className="px-3 py-2 text-[var(--text-muted)]">{c.source || '-'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )
          ) : !selectedGroup ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Users className="h-8 w-8 opacity-40" />
              <span>请在左侧选择一个 Consumer Group 查看成员与消费 Lag</span>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-mono-code text-sm font-semibold">{selectedGroup}</h2>
                    {groupLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />}
                  </div>
                  {groupDetail && (
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
                      <span>状态: <strong className="text-[var(--text-primary)]">{groupDetail.state}</strong></span>
                      <span>Coordinator: <strong className="font-mono-code">Broker #{groupDetail.coordinator}</strong></span>
                      <span>成员数: <strong>{groupDetail.members.length}</strong></span>
                      <span>
                        总 Lag:{' '}
                        <strong className={groupDetail.total_lag > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'}>
                          {groupDetail.total_lag.toLocaleString()}
                        </strong>
                      </span>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void loadGroupDetail(selectedGroup)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  刷新
                </button>
              </div>

              {groupDetail && (
                <>
                  <div>
                    <h3 className="mb-2 text-xs font-semibold">活跃消费者成员 ({groupDetail.members.length})</h3>
                    {groupDetail.members.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-3 text-xs text-[var(--text-muted)]">
                        当前无在线消费实例
                      </div>
                    ) : (
                      <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-muted)]">
                            <tr>
                              <th className="px-3 py-2">Client ID</th>
                              <th className="px-3 py-2">Host</th>
                              <th className="px-3 py-2">Member ID</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code">
                            {groupDetail.members.map((m) => (
                              <tr key={m.member_id}>
                                <td className="px-3 py-2">{m.client_id}</td>
                                <td className="px-3 py-2">{m.client_host}</td>
                                <td className="px-3 py-2 text-[var(--text-muted)] break-all">{m.member_id}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="mb-2 text-xs font-semibold">Topic 消费进度与 Lag ({groupDetail.offsets.length})</h3>
                    {groupDetail.offsets.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-3 text-xs text-[var(--text-muted)]">
                        暂无已提交的 Offset 记录
                      </div>
                    ) : (
                      <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-muted)]">
                            <tr>
                              <th className="px-3 py-2">Topic</th>
                              <th className="px-3 py-2">Partition</th>
                              <th className="px-3 py-2 text-right">Committed</th>
                              <th className="px-3 py-2 text-right">End Offset</th>
                              <th className="px-3 py-2 text-right">Lag</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code tabular-nums">
                            {groupDetail.offsets.map((o, idx) => (
                              <tr key={`${o.topic}-${o.partition}-${idx}`} className="hover:bg-[var(--bg-hover)]/50">
                                <td
                                  className="px-3 py-2 text-[var(--accent)] hover:underline cursor-pointer"
                                  onClick={() => {
                                    setLeftTab('topics');
                                    setSelectedTopic(o.topic);
                                  }}
                                >
                                  {o.topic}
                                </td>
                                <td className="px-3 py-2">{o.partition}</td>
                                <td className="px-3 py-2 text-right">{o.committed_offset.toLocaleString()}</td>
                                <td className="px-3 py-2 text-right">{o.end_offset.toLocaleString()}</td>
                                <td
                                  className={`px-3 py-2 text-right font-semibold ${
                                    o.lag > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'
                                  }`}
                                >
                                  {o.lag.toLocaleString()}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Create Topic Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="devdock-glass w-full max-w-md rounded-xl border border-[var(--border-strong)] overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
              <span className="text-sm font-semibold">新建 Kafka Topic</span>
              <button type="button" onClick={() => setCreateOpen(false)} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Topic 名称</label>
                <input
                  value={newTopicName}
                  onChange={(e) => setNewTopicName(e.target.value)}
                  placeholder="例如 user-events-dev"
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">分区数 (Partitions)</label>
                  <input
                    type="number"
                    min={1}
                    max={256}
                    value={newPartitions}
                    onChange={(e) => setNewPartitions(Math.max(1, Number(e.target.value) || 1))}
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">副本因子 (Replication)</label>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={newReplicas}
                    onChange={(e) => setNewReplicas(Math.max(1, Number(e.target.value) || 1))}
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none"
                  />
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={creatingTopic}
                onClick={() => void handleCreateTopic(false)}
                className="h-8 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {creatingTopic ? '创建中...' : '创建 Topic'}
              </button>
            </div>
          </div>
        </div>
      )}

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
