import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ClipboardPaste,
  Database,
  Eye,
  EyeOff,
  Inbox,
  Loader2,
  MessageSquare,
  SearchCode,
  Shield,
  Terminal,
  X,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { Connection, ConnectionType, Environment, SSHTunnel } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface ConnectionModalProps {
  environments: Environment[];
  tunnels: SSHTunnel[];
  connections: Connection[];
  onSaved: () => void;
}

interface DataSourceMeta {
  type: ConnectionType;
  label: string;
  defaultPort: number;
  icon: LucideIcon;
  softClass: string;
  textClass: string;
  activeBorderClass: string;
}

const DATA_SOURCES: DataSourceMeta[] = [
  {
    type: 'mysql',
    label: 'MySQL',
    defaultPort: 3306,
    icon: Database,
    softClass: 'bg-[var(--ds-mysql-soft)]',
    textClass: 'text-[var(--ds-mysql)]',
    activeBorderClass: 'border-[var(--ds-mysql)]/50',
  },
  {
    type: 'redis',
    label: 'Redis',
    defaultPort: 6379,
    icon: Zap,
    softClass: 'bg-[var(--ds-redis-soft)]',
    textClass: 'text-[var(--ds-redis)]',
    activeBorderClass: 'border-[var(--ds-redis)]/50',
  },
  {
    type: 'es',
    label: 'ES / OpenSearch',
    defaultPort: 9200,
    icon: SearchCode,
    softClass: 'bg-[var(--ds-es-soft)]',
    textClass: 'text-[var(--ds-es)]',
    activeBorderClass: 'border-[var(--ds-es)]/50',
  },
  {
    type: 'kafka',
    label: 'Kafka',
    defaultPort: 9092,
    icon: MessageSquare,
    softClass: 'bg-[var(--ds-kafka-soft)]',
    textClass: 'text-[var(--ds-kafka)]',
    activeBorderClass: 'border-[var(--ds-kafka)]/50',
  },
  {
    type: 'rabbitmq',
    label: 'RabbitMQ',
    defaultPort: 5672,
    icon: Inbox,
    softClass: 'bg-[var(--ds-rabbitmq-soft)]',
    textClass: 'text-[var(--ds-rabbitmq)]',
    activeBorderClass: 'border-[var(--ds-rabbitmq)]/50',
  },
  {
    type: 'ssh',
    label: 'SSH 服务器',
    defaultPort: 22,
    icon: Terminal,
    softClass: 'bg-[var(--ds-ssh-soft)]',
    textClass: 'text-[var(--ds-ssh)]',
    activeBorderClass: 'border-[var(--ds-ssh)]/50',
  },
];

const DEFAULT_PORTS: Record<ConnectionType, number> = {
  mysql: 3306,
  redis: 6379,
  es: 9200,
  kafka: 9092,
  rabbitmq: 5672,
  ssh: 22,
};

const DATA_SOURCE_BY_TYPE: Record<ConnectionType, DataSourceMeta> = Object.fromEntries(
  DATA_SOURCES.map((ds) => [ds.type, ds])
) as Record<ConnectionType, DataSourceMeta>;

export const ConnectionModal: React.FC<ConnectionModalProps> = ({
  environments,
  tunnels,
  connections,
  onSaved,
}) => {
  const {
    newConnectionModalOpen,
    editingConnectionId,
    cloningConnectionId,
    activeEnvId,
    activeSection,
    closeNewConnectionModal,
    pushToast,
  } = useWorkspaceStore();

  const [type, setType] = useState<ConnectionType>('mysql');
  const [envId, setEnvId] = useState(activeEnvId);
  const [name, setName] = useState('');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('3306');
  const [username, setUsername] = useState('root');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authType, setAuthType] = useState<'password' | 'key'>('password');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [database, setDatabase] = useState('');
  const [defaultPath, setDefaultPath] = useState('');
  const [sentinel, setSentinel] = useState(false);
  const [masterName, setMasterName] = useState('');
  const [tlsEnabled, setTlsEnabled] = useState(false);
  const [skipTLSVerify, setSkipTLSVerify] = useState(false);
  const [token, setToken] = useState('');
  const [saslMechanism, setSaslMechanism] = useState<
    'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512' | ''
  >('');
  const [mgmtPort, setMgmtPort] = useState('15672');
  const [mgmtTLS, setMgmtTLS] = useState(false);
  const [tunnelId, setTunnelId] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [smartPasteOpen, setSmartPasteOpen] = useState(false);
  const [smartPasteText, setSmartPasteText] = useState('');
  const [parsingPaste, setParsingPaste] = useState(false);
  const formBodyRef = React.useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!newConnectionModalOpen) return;
    setTestMsg(null);
    setShowPassword(false);
    setSmartPasteOpen(false);
    setSmartPasteText('');

    const sourceId = editingConnectionId || cloningConnectionId;
    const existing = sourceId ? connections.find((c) => c.id === sourceId) : undefined;
    if (existing) {
      const normalizedType: ConnectionType =
        existing.type in DATA_SOURCE_BY_TYPE ? existing.type : 'mysql';
      setType(normalizedType);
      setEnvId(existing.env_id);
      setName(cloningConnectionId ? `${existing.name} (副本)` : existing.name);
      setHost(existing.config.host || '127.0.0.1');
      setPort(String(existing.config.port || DEFAULT_PORTS[normalizedType] || 3306));
      setUsername(existing.config.username || '');
      setPassword('');
      setAuthType(existing.config.auth_type === 'key' ? 'key' : 'password');
      setPrivateKey('');
      setPassphrase('');
      setDatabase(existing.config.database || '');
      setDefaultPath(existing.config.default_path || '');
      setSentinel(Boolean(existing.config.sentinel));
      setMasterName(existing.config.master_name || '');
      setTlsEnabled(Boolean(existing.config.tls));
      setSkipTLSVerify(Boolean(existing.config.skip_tls_verify));
      setToken('');
      setSaslMechanism(
        (existing.config.sasl_mechanism as 'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512' | '') || ''
      );
      setMgmtPort(String(existing.config.mgmt_port || 15672));
      setMgmtTLS(Boolean(existing.config.mgmt_tls));
      setTunnelId(existing.tunnel_id || '');
      setReadOnly(Boolean(existing.config.read_only));
      setNotes(existing.config.notes || '');
    } else {
      const defaultType: ConnectionType =
        activeSection === 'redis'
          ? 'redis'
          : activeSection === 'es'
            ? 'es'
            : activeSection === 'mq'
              ? 'kafka'
              : activeSection === 'ssh'
                ? 'ssh'
                : 'mysql';
      setType(defaultType);
      setEnvId(activeEnvId || environments[0]?.id || '');
      setName('');
      setHost('127.0.0.1');
      setPort(String(DEFAULT_PORTS[defaultType] || 3306));
      setUsername(defaultType === 'mysql' || defaultType === 'ssh' ? 'root' : '');
      setPassword('');
      setAuthType('password');
      setPrivateKey('');
      setPassphrase('');
      setDatabase('');
      setDefaultPath('');
      setSentinel(false);
      setMasterName('');
      setTlsEnabled(false);
      setSkipTLSVerify(false);
      setToken('');
      setSaslMechanism('');
      setMgmtPort('15672');
      setMgmtTLS(false);
      setTunnelId('');
      setReadOnly(false);
      setNotes('');
    }
  }, [
    newConnectionModalOpen,
    editingConnectionId,
    cloningConnectionId,
    connections,
    activeEnvId,
    activeSection,
    environments,
  ]);

  useEffect(() => {
    if (!newConnectionModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeNewConnectionModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [newConnectionModalOpen, closeNewConnectionModal]);

  const handleSmartParse = async (rawText?: string) => {
    const src = (rawText ?? smartPasteText).trim();
    if (!src) return;
    setParsingPaste(true);
    try {
      const p = await api.parseConnectionText(src);
      if (p.type && p.type in DATA_SOURCE_BY_TYPE) {
        setType(p.type);
      }
      if (p.name && !name.trim()) setName(p.name);
      if (p.host) setHost(p.host);
      if (p.port) setPort(String(p.port));
      if (p.username !== undefined && p.username !== '') setUsername(p.username);
      if (p.password !== undefined && p.password !== '') {
        setPassword(p.password);
        if (p.type === 'es') setToken(p.password);
      }
      if (p.database) setDatabase(p.database);
      if (p.tls) setTlsEnabled(true);
      setSmartPasteOpen(false);
      setSmartPasteText('');
      pushToast({ kind: 'success', title: '已智能识别并填入连接字段' });
    } catch (e) {
      pushToast({ kind: 'error', title: '识别失败', detail: (e as Error).message });
    } finally {
      setParsingPaste(false);
    }
  };

  if (!newConnectionModalOpen) return null;

  const activeMeta = DATA_SOURCE_BY_TYPE[type];
  const ActiveIcon = activeMeta.icon;
  const selectedEnv = environments.find((env) => env.id === envId);

  const sourceIdForSecret = editingConnectionId || cloningConnectionId || undefined;
  const editingConnection = editingConnectionId
    ? connections.find((c) => c.id === editingConnectionId)
    : undefined;
  const sourceHasSecret = Boolean(
    sourceIdForSecret && connections.find((c) => c.id === sourceIdForSecret)?.has_secret
  );

  const handleSelectType = (nextType: ConnectionType) => {
    setType(nextType);
    setTestMsg(null);
    if (formBodyRef.current) formBodyRef.current.scrollTop = 0;
    if (DEFAULT_PORTS[nextType]) setPort(String(DEFAULT_PORTS[nextType]));
    if ((nextType === 'mysql' || nextType === 'ssh') && username === '') setUsername('root');
    if (
      (nextType === 'redis' ||
        nextType === 'es' ||
        nextType === 'kafka' ||
        nextType === 'rabbitmq') &&
      username === 'root'
    ) {
      setUsername('');
    }
  };

  const buildPayload = () => {
    const trimmedHost = host.trim();
    const resolvedPort = Number(port) || DEFAULT_PORTS[type];
    const preserveJumpServerMeta = Boolean(
      editingConnection?.config.jumpserver_asset_id &&
        editingConnection.type === type &&
        trimmedHost === (editingConnection.config.host || '') &&
        resolvedPort ===
          (editingConnection.config.port || DEFAULT_PORTS[editingConnection.type] || 3306)
    );
    return {
      env_id: envId,
      type,
      name: name.trim() || `${type.toUpperCase()} (${host})`,
      tunnel_id: tunnelId,
      password,
      token: type === 'es' ? token : '',
      private_key: type === 'ssh' ? privateKey : '',
      passphrase: type === 'ssh' ? passphrase : '',
      source_connection_id: sourceHasSecret ? sourceIdForSecret : undefined,
      config: {
        ...(preserveJumpServerMeta
          ? {
              jumpserver_asset_id: editingConnection?.config.jumpserver_asset_id,
              jumpserver_asset_name: editingConnection?.config.jumpserver_asset_name,
              jumpserver_account: editingConnection?.config.jumpserver_account,
              jumpserver_protocol: editingConnection?.config.jumpserver_protocol,
              jumpserver_token_expires_at: editingConnection?.config.jumpserver_token_expires_at,
              jumpserver_token_reusable: editingConnection?.config.jumpserver_token_reusable,
            }
          : {}),
        host: trimmedHost,
        port: resolvedPort,
        username: username.trim(),
        database: type !== 'ssh' && type !== 'kafka' ? database.trim() : undefined,
        auth_type: type === 'ssh' ? authType : undefined,
        default_path: type === 'ssh' ? defaultPath.trim() : undefined,
        tls: type === 'es' || type === 'kafka' || type === 'rabbitmq' ? tlsEnabled : undefined,
        skip_tls_verify:
          (type === 'es' || type === 'kafka' || type === 'rabbitmq') && tlsEnabled
            ? skipTLSVerify
            : undefined,
        sasl_mechanism: type === 'kafka' && saslMechanism ? saslMechanism : undefined,
        mgmt_port: type === 'rabbitmq' && mgmtPort.trim() ? Number(mgmtPort) || 15672 : undefined,
        mgmt_tls: type === 'rabbitmq' ? mgmtTLS : undefined,
        sentinel: type === 'redis' ? sentinel : undefined,
        master_name: type === 'redis' && sentinel ? masterName.trim() : undefined,
        read_only: readOnly,
        notes: notes.trim(),
      },
    };
  };

  const handleTest = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const res = await api.testRawConnection(buildPayload());
      if (res.ok) {
        const parts = [`已连通`, `${res.latency_ms}ms`];
        if (res.version) parts.push(res.version);
        setTestMsg({ ok: true, text: parts.join(' · ') });
      } else {
        setTestMsg({ ok: false, text: res.message || '连接失败' });
      }
    } catch (e) {
      setTestMsg({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = buildPayload();
      if (editingConnectionId) {
        await api.updateConnection(editingConnectionId, payload);
        pushToast({ kind: 'success', title: `已更新连接：${payload.name}` });
      } else {
        await api.createConnection(payload);
        pushToast({ kind: 'success', title: `已创建连接：${payload.name}` });
      }
      onSaved();
      closeNewConnectionModal();
    } catch (err) {
      pushToast({ kind: 'error', title: '保存失败', detail: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    'h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)] focus:bg-[var(--bg-panel)]';
  const monoInputClass = `${inputClass} font-mono-code`;

  return (
    <div
      onClick={closeNewConnectionModal}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
    >
      <form
        autoComplete="off"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="devdock-glass devdock-pop flex h-[650px] max-h-[calc(100vh-2rem)] w-full max-w-[820px] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-[var(--shadow-elevated)]"
      >
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${activeMeta.softClass} ${activeMeta.textClass}`}
            >
              <ActiveIcon className="h-[18px] w-[18px]" strokeWidth={1.9} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                {editingConnectionId
                  ? '编辑数据源连接'
                  : cloningConnectionId
                    ? '复制数据源连接'
                    : '新建数据源连接'}
              </h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                配置连接参数与安全隧道，凭据使用 AES-256 本地加密存储
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setSmartPasteOpen((v) => !v)}
              title="支持从 JumpServer / mysql -h / URI 一键识别填充"
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors cursor-pointer ${
                smartPasteOpen
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--accent)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)]'
              }`}
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              <span>{smartPasteOpen ? '收起粘贴识别' : '粘贴识别 JumpServer / URI'}</span>
            </button>

            <button
              type="button"
              aria-label="关闭弹窗"
              onClick={closeNewConnectionModal}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Two-Column Body: Left Data Source Nav + Right Grouped Form */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Left Data Source Selector Sidebar */}
          <aside className="shrink-0 overflow-y-auto border-b sm:border-b-0 sm:border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/70 p-3 sm:w-[224px]">
            <div className="mb-2 px-1.5 text-[11px] font-medium text-[var(--text-muted)]">
              选择数据源
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-1 gap-1">
              {DATA_SOURCES.map((ds) => {
                const Icon = ds.icon;
                const isActive = type === ds.type;
                return (
                  <button
                    key={ds.type}
                    type="button"
                    onClick={() => handleSelectType(ds.type)}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-all cursor-pointer ${
                      isActive
                        ? `bg-[var(--bg-panel)] ${ds.activeBorderClass} shadow-xs text-[var(--text-primary)]`
                        : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${ds.softClass} ${ds.textClass}`}
                      >
                        <Icon className="h-3.5 w-3.5" strokeWidth={1.9} />
                      </span>
                      <span
                        className={`truncate text-xs ${
                          isActive ? 'font-semibold' : 'font-medium'
                        }`}
                      >
                        {ds.label}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums">
                      {ds.defaultPort}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Form Content */}
          <div
            ref={formBodyRef}
            className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)]/55 p-3.5 space-y-2.5"
          >
            {/* Collapsible Smart Paste Drawer */}
            {smartPasteOpen && (
              <div className="rounded-xl border border-[var(--accent)]/35 bg-[var(--bg-panel)] p-3 space-y-2.5 shadow-xs">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-[var(--text-primary)]">
                    智能识别连接串（JumpServer 文本 / <span className="font-mono-code">mysql -h</span> / URI）
                  </span>
                </div>
                <textarea
                  autoFocus
                  rows={3}
                  value={smartPasteText}
                  onChange={(e) => setSmartPasteText(e.target.value)}
                  placeholder="粘贴整段 JumpServer 连接信息（主机/端口/用户名/密码）或 mysql -h ... / redis://... / amqp://..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono-code text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setSmartPasteOpen(false)}
                    className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={parsingPaste || !smartPasteText.trim()}
                    onClick={() => void handleSmartParse()}
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-3 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    {parsingPaste ? '解析中...' : '立即识别并填表'}
                  </button>
                </div>
              </div>
            )}

            {/* Section 1: Basic Connection */}
            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 space-y-2.5">
              <div className="text-xs font-semibold text-[var(--text-primary)]">基础连接</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    连接名称 <span className="text-[var(--danger)]">*</span>
                  </label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：订单主库 / 缓存集群"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    所属环境 <span className="text-[var(--danger)]">*</span>
                  </label>
                  <div className="relative flex items-center">
                    {selectedEnv && (
                      <span
                        className="pointer-events-none absolute left-2.5 h-2 w-2 rounded-full"
                        style={{ backgroundColor: selectedEnv.color || 'var(--accent)' }}
                      />
                    )}
                    <select
                      value={envId}
                      onChange={(e) => setEnvId(e.target.value)}
                      className={`${inputClass} ${selectedEnv ? 'pl-6' : ''} cursor-pointer`}
                    >
                      {environments.map((env) => (
                        <option
                          key={env.id}
                          value={env.id}
                          className="bg-[var(--bg-panel)] text-[var(--text-primary)]"
                        >
                          {env.name} ({env.level.toUpperCase()})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    {type === 'redis' && sentinel
                      ? '哨兵地址（多个用逗号分隔）'
                      : type === 'es'
                        ? '节点地址 / URL（如 127.0.0.1 或 https://es.host）'
                        : type === 'kafka'
                          ? 'Broker 地址（多节点用逗号分隔，如 b1:9092,b2:9092）'
                          : '主机地址'}
                  </label>
                  <input
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder={
                      type === 'redis' && sentinel
                        ? '10.0.0.10 或 host1:26380,host2:26380'
                        : type === 'kafka'
                          ? '127.0.0.1 或 kafka1:9092,kafka2:9092'
                          : '127.0.0.1'
                    }
                    className={monoInputClass}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">端口</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={port}
                    placeholder={String(DEFAULT_PORTS[type] || 3306)}
                    onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    className={monoInputClass}
                  />
                </div>
              </div>
            </section>

            {/* Section 2: Authentication & Network */}
            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 space-y-2.5">
              <div className="text-xs font-semibold text-[var(--text-primary)]">认证与网络</div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    {type === 'redis'
                      ? 'ACL 用户名 (可选)'
                      : type === 'es'
                        ? '用户名 (Basic Auth 可选，如 elastic)'
                        : type === 'kafka'
                          ? 'SASL 用户名 (无认证留空)'
                          : type === 'rabbitmq'
                            ? '用户名 (如 guest)'
                            : '用户名'}
                  </label>
                  <input
                    name="devdock-conn-user"
                    autoComplete="off"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    spellCheck={false}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className={monoInputClass}
                  />
                </div>

                {type === 'ssh' ? (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      SSH 认证方式
                    </label>
                    <select
                      value={authType}
                      onChange={(e) => setAuthType(e.target.value as 'password' | 'key')}
                      className={`${inputClass} cursor-pointer`}
                    >
                      <option value="password">账号密码</option>
                      <option value="key">SSH 私钥</option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      密码（AES-256 加密存储）
                    </label>
                    <div className="relative flex items-center">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        name="devdock-conn-pass"
                        autoComplete="new-password"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={
                          editingConnectionId
                            ? '留空保持原密码'
                            : cloningConnectionId && sourceHasSecret
                              ? '留空复用原连接密码'
                              : '无密码可留空'
                        }
                        className={`${monoInputClass} pr-8`}
                      />
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={showPassword ? '隐藏密码' : '显示密码'}
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {type === 'ssh' && authType === 'password' && (
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    SSH 登录密码（AES-256 加密存储）
                  </label>
                  <div className="relative flex items-center">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      name="devdock-ssh-pass"
                      autoComplete="new-password"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={
                        editingConnectionId
                          ? '留空保持原密码'
                          : cloningConnectionId && sourceHasSecret
                            ? '留空复用原连接凭据'
                            : '请输入 SSH 密码'
                      }
                      className={`${monoInputClass} pr-8`}
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              {type === 'ssh' && authType === 'key' && (
                <div className="space-y-2.5">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      SSH 私钥内容（OpenSSH / PEM 格式，AES-256 加密存储）
                    </label>
                    <textarea
                      rows={3}
                      value={privateKey}
                      onChange={(e) => setPrivateKey(e.target.value)}
                      placeholder={
                        editingConnectionId || (cloningConnectionId && sourceHasSecret)
                          ? '留空保持原有私钥不变'
                          : '-----BEGIN OPENSSH PRIVATE KEY-----'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      私钥密码口令 Passphrase（无口令可留空）
                    </label>
                    <input
                      type="password"
                      name="devdock-ssh-passphrase"
                      autoComplete="new-password"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder={editingConnectionId ? '留空保持原有口令' : '可选'}
                      className={monoInputClass}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {type === 'ssh' ? (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      默认 SFTP 目录 (可选)
                    </label>
                    <input
                      value={defaultPath}
                      onChange={(e) => setDefaultPath(e.target.value)}
                      placeholder="留空自动定位用户主目录 ~"
                      className={monoInputClass}
                    />
                  </div>
                ) : type === 'kafka' ? (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      SASL 认证机制
                    </label>
                    <select
                      value={saslMechanism}
                      onChange={(e) =>
                        setSaslMechanism(
                          e.target.value as 'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512' | ''
                        )
                      }
                      className={`${inputClass} cursor-pointer`}
                    >
                      <option value="">自动 / 无 SASL 认证</option>
                      <option value="PLAIN">PLAIN</option>
                      <option value="SCRAM-SHA-256">SCRAM-SHA-256</option>
                      <option value="SCRAM-SHA-512">SCRAM-SHA-512</option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      {type === 'redis'
                        ? '默认 DB 编号 (0-15)'
                        : type === 'es'
                          ? '默认索引名 (可选)'
                          : type === 'rabbitmq'
                            ? 'Virtual Host (默认 /)'
                            : '默认数据库名 (可选)'}
                    </label>
                    <input
                      value={database}
                      onChange={(e) => setDatabase(e.target.value)}
                      placeholder={
                        type === 'redis'
                          ? '0'
                          : type === 'es'
                            ? '例如 orders-*'
                            : type === 'rabbitmq'
                              ? '/'
                              : '例如 app_db'
                      }
                      className={monoInputClass}
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                    <Shield className="h-3 w-3 text-[var(--success)]" />
                    <span>SSH 跳板机隧道</span>
                  </label>
                  <select
                    value={tunnelId}
                    onChange={(e) => setTunnelId(e.target.value)}
                    className={`${inputClass} cursor-pointer`}
                  >
                    <option value="">直连（不走跳板机）</option>
                    {tunnels.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.username}@{t.host})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Type-specific TLS / Sentinel / Management options */}
              {type === 'es' && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-2.5 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={tlsEnabled}
                        onChange={(e) => setTlsEnabled(e.target.checked)}
                        className="rounded accent-[var(--accent)]"
                      />
                      启用 HTTPS / TLS（常见于 ES 8.x / OpenSearch）
                    </label>
                    {tlsEnabled && (
                      <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={skipTLSVerify}
                          onChange={(e) => setSkipTLSVerify(e.target.checked)}
                          className="rounded accent-[var(--accent)]"
                        />
                        忽略自签名证书校验
                      </label>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                      API Key / Bearer Token（可选，优先于 Basic 认证；支持 ApiKey xxx 或 Bearer xxx）
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      placeholder={
                        editingConnectionId && sourceHasSecret
                          ? '留空保持原 Token / API Key'
                          : '留空则走上方用户名密码或无认证'
                      }
                      className={monoInputClass}
                    />
                  </div>
                </div>
              )}

              {type === 'kafka' && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-2.5">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={tlsEnabled}
                        onChange={(e) => setTlsEnabled(e.target.checked)}
                        className="rounded accent-[var(--accent)]"
                      />
                      启用 TLS 加密传输 (SSL / SASL_SSL)
                    </label>
                    {tlsEnabled && (
                      <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={skipTLSVerify}
                          onChange={(e) => setSkipTLSVerify(e.target.checked)}
                          className="rounded accent-[var(--accent)]"
                        />
                        忽略自签名证书校验
                      </label>
                    )}
                  </div>
                </div>
              )}

              {type === 'rabbitmq' && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-2.5 space-y-2.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-end">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        Management HTTP 端口（拉取拓扑，默认 15672）
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={mgmtPort}
                        onChange={(e) => setMgmtPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                        placeholder="15672"
                        className={monoInputClass}
                      />
                    </div>
                    <label className="flex h-8 items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={mgmtTLS}
                        onChange={(e) => setMgmtTLS(e.target.checked)}
                        className="rounded accent-[var(--accent)]"
                      />
                      Management API 使用 HTTPS
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={tlsEnabled}
                        onChange={(e) => setTlsEnabled(e.target.checked)}
                        className="rounded accent-[var(--accent)]"
                      />
                      启用 AMQPS (TLS)
                    </label>
                    {tlsEnabled && (
                      <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={skipTLSVerify}
                          onChange={(e) => setSkipTLSVerify(e.target.checked)}
                          className="rounded accent-[var(--accent)]"
                        />
                        忽略自签名证书校验
                      </label>
                    )}
                  </div>
                </div>
              )}

              {type === 'redis' && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-2.5 space-y-2">
                  <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={sentinel}
                      onChange={(e) => setSentinel(e.target.checked)}
                      className="rounded accent-[var(--accent)]"
                    />
                    启用哨兵模式（Redis Sentinel，自动发现 Master）
                  </label>
                  {sentinel && (
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        Master 名称（可选，留空自动从哨兵获取）
                      </label>
                      <input
                        autoComplete="off"
                        value={masterName}
                        onChange={(e) => setMasterName(e.target.value)}
                        placeholder="例如 mymaster（留空自动发现）"
                        className={monoInputClass}
                      />
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Section 3: Safety & Notes */}
            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 space-y-2.5">
              <div className="text-xs font-semibold text-[var(--text-primary)]">安全与备注</div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">备注</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="用途说明（可选）"
                  className={inputClass}
                />
              </div>

              <div
                role="switch"
                aria-checked={readOnly}
                tabIndex={0}
                onClick={() => setReadOnly((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault();
                    setReadOnly((v) => !v);
                  }
                }}
                className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors cursor-pointer select-none ${
                  readOnly
                    ? 'border-[var(--danger)]/35 bg-[var(--danger-soft)]/50'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      readOnly
                        ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                        : 'bg-[var(--success-soft)] text-[var(--success)]'
                    }`}
                  >
                    <Shield className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      强制只读保护模式
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      即使在非生产环境也自动拦截写入与高危语句
                    </div>
                  </div>
                </div>

                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    readOnly ? 'bg-[var(--danger)]' : 'bg-[var(--border-strong)]'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                      readOnly ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </span>
              </div>
            </section>
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-5 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              disabled={testing}
              onClick={handleTest}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-60 cursor-pointer transition-colors"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Activity className="h-3.5 w-3.5" />
              )}
              <span>{testing ? '测试中...' : '测试连接'}</span>
            </button>

            {testMsg && (
              <div
                className={`inline-flex max-w-[340px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                  testMsg.ok
                    ? 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]'
                    : 'border-[var(--danger)]/35 bg-[var(--danger-soft)] text-[var(--danger)]'
                }`}
              >
                {testMsg.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="truncate" title={testMsg.text}>
                  {testMsg.text}
                </span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={closeNewConnectionModal}
              className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-8 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer transition-colors"
            >
              {saving ? '保存中...' : '保存连接'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
