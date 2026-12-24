import React, { useEffect, useState } from 'react';
import { Activity, ClipboardPaste, Shield, X } from 'lucide-react';
import type { Connection, ConnectionType, Environment, SSHTunnel } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface ConnectionModalProps {
  environments: Environment[];
  tunnels: SSHTunnel[];
  connections: Connection[];
  onSaved: () => void;
}

const DEFAULT_PORTS: Record<string, number> = {
  mysql: 3306,
  redis: 6379,
  es: 9200,
  kafka: 9092,
  rabbitmq: 5672,
  ssh: 22,
};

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
  const [saslMechanism, setSaslMechanism] = useState<'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512' | ''>('');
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

  useEffect(() => {
    if (!newConnectionModalOpen) return;
    setTestMsg(null);
    const sourceId = editingConnectionId || cloningConnectionId;
    const existing = sourceId ? connections.find((c) => c.id === sourceId) : undefined;
    if (existing) {
      const normalizedType: ConnectionType =
        existing.type === 'redis'
          ? 'redis'
          : existing.type === 'es'
            ? 'es'
            : existing.type === 'kafka'
              ? 'kafka'
              : existing.type === 'rabbitmq'
                ? 'rabbitmq'
                : existing.type === 'ssh'
                  ? 'ssh'
                  : 'mysql';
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
    environments,
  ]);

  const handleSmartParse = async (rawText?: string) => {
    const src = (rawText ?? smartPasteText).trim();
    if (!src) return;
    setParsingPaste(true);
    try {
      const p = await api.parseConnectionText(src);
      if (p.type && ['mysql', 'redis', 'es', 'kafka', 'rabbitmq', 'ssh'].includes(p.type)) {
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

  const sourceIdForSecret = editingConnectionId || cloningConnectionId || undefined;
  const editingConnection = editingConnectionId
    ? connections.find((c) => c.id === editingConnectionId)
    : undefined;
  const sourceHasSecret = Boolean(
    sourceIdForSecret && connections.find((c) => c.id === sourceIdForSecret)?.has_secret
  );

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
        setTestMsg({ ok: true, text: `连接成功 · ${res.latency_ms}ms · ${res.version || ''}` });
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <form
        autoComplete="off"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="devdock-glass devdock-pop w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-strong)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <h2 className="text-sm font-semibold">
            {editingConnectionId
              ? '编辑数据源连接'
              : cloningConnectionId
                ? '复制数据源连接'
                : '新建数据源连接'}
          </h2>
          <button
            type="button"
            onClick={closeNewConnectionModal}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[72vh] overflow-y-auto p-4 space-y-3">
          {/* Smart paste parser for JumpServer / CLI / URI */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-secondary)]">
                支持从 JumpServer / <span className="font-mono-code">mysql -h</span> / URI 一键识别填充
              </span>
              <button
                type="button"
                onClick={() => setSmartPasteOpen((v) => !v)}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
              >
                <ClipboardPaste className="h-3 w-3" />
                {smartPasteOpen ? '收起' : '粘贴识别'}
              </button>
            </div>
            {smartPasteOpen && (
              <div className="mt-2 space-y-2">
                <textarea
                  rows={3}
                  value={smartPasteText}
                  onChange={(e) => setSmartPasteText(e.target.value)}
                  placeholder="粘贴整段 JumpServer 连接信息（主机/端口/用户名/密码）或 mysql -h ... 命令"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                />
                <div className="flex justify-end">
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
          </div>

          {/* Type selector */}
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
            {(
              [
                ['mysql', 'MySQL', 'border-[var(--ds-mysql)]/50 bg-[var(--ds-mysql-soft)] text-[var(--ds-mysql)]'],
                ['redis', 'Redis', 'border-[var(--ds-redis)]/50 bg-[var(--ds-redis-soft)] text-[var(--ds-redis)]'],
                ['es', 'ES / OpenSearch', 'border-[var(--ds-es)]/50 bg-[var(--ds-es-soft)] text-[var(--ds-es)]'],
                ['kafka', 'Kafka', 'border-[var(--ds-kafka)]/50 bg-[var(--ds-kafka-soft)] text-[var(--ds-kafka)]'],
                ['rabbitmq', 'RabbitMQ', 'border-[var(--ds-rabbitmq)]/50 bg-[var(--ds-rabbitmq-soft)] text-[var(--ds-rabbitmq)]'],
                ['ssh', 'SSH 服务器', 'border-[var(--ds-ssh)]/50 bg-[var(--ds-ssh-soft)] text-[var(--ds-ssh)]'],
              ] as const
            ).map(([k, label, activeStyle]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setType(k);
                  if (DEFAULT_PORTS[k]) setPort(String(DEFAULT_PORTS[k]));
                  if ((k === 'mysql' || k === 'ssh') && username === '') setUsername('root');
                  if (
                    (k === 'redis' || k === 'es' || k === 'kafka' || k === 'rabbitmq') &&
                    username === 'root'
                  ) {
                    setUsername('');
                  }
                }}
                className={`h-8 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                  type === k
                    ? activeStyle
                    : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">连接名称 *</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：订单主库 / 缓存集群"
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">所属环境 *</label>
              <select
                value={envId}
                onChange={(e) => setEnvId(e.target.value)}
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none focus:border-[var(--accent)]"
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

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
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
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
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
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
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
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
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
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none focus:border-[var(--accent)]"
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
                <input
                  type="password"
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
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}
          </div>

          {type === 'ssh' && authType === 'password' && (
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                SSH 登录密码（AES-256 加密存储）
              </label>
              <input
                type="password"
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
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
              />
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
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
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
                  placeholder={
                    editingConnectionId ? '留空保持原有口令' : '可选'
                  }
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            {type === 'ssh' ? (
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  默认 SFTP 目录 (可选)
                </label>
                <input
                  value={defaultPath}
                  onChange={(e) => setDefaultPath(e.target.value)}
                  placeholder="留空自动定位用户主目录 ~"
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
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
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none focus:border-[var(--accent)]"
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
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
            )}
            <div>
              <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                <Shield className="h-3 w-3 text-[var(--success)]" />
                复用 SSH 跳板机隧道
              </label>
              <select
                value={tunnelId}
                onChange={(e) => setTunnelId(e.target.value)}
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none focus:border-[var(--accent)]"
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

          {type === 'es' && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5 space-y-2.5">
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
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>
          )}

          {type === 'kafka' && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5 space-y-2">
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
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5 space-y-2.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-end">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                    Management HTTP 端口（用于拉取 Queue/Exchange 拓扑，默认 15672）
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={mgmtPort}
                    onChange={(e) => setMgmtPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    placeholder="15672"
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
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
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2.5 space-y-2">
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
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                  />
                </div>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">备注</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="用途说明（可选）"
              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={readOnly}
              onChange={(e) => setReadOnly(e.target.checked)}
              className="rounded accent-[var(--accent)]"
            />
            强制此连接为只读模式（即使非生产环境也禁止写入）
          </label>

          {testMsg && (
            <div
              className={`rounded-md border px-3 py-2 text-xs ${
                testMsg.ok
                  ? 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]'
                  : 'border-[var(--danger)]/35 bg-[var(--danger-soft)] text-[var(--danger)]'
              }`}
            >
              {testMsg.text}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2.5">
          <button
            type="button"
            disabled={testing}
            onClick={handleTest}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Activity className="h-3.5 w-3.5" />
            {testing ? '测试中...' : '测试连接'}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeNewConnectionModal}
              className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-8 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {saving ? '保存中...' : '保存连接'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
