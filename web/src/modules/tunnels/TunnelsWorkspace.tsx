import React, { useState } from 'react';
import { Activity, KeyRound, Plus, Shield, Terminal, Trash2 } from 'lucide-react';
import type { SSHTunnel, TunnelStatus } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface TunnelsWorkspaceProps {
  tunnels: SSHTunnel[];
  activeTunnels: TunnelStatus[];
  onRefresh: () => void;
}

export const TunnelsWorkspace: React.FC<TunnelsWorkspaceProps> = ({
  tunnels,
  activeTunnels,
  onRefresh,
}) => {
  const { pushToast, confirmAction, openTab } = useWorkspaceStore();
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [username, setUsername] = useState('root');
  const [authType, setAuthType] = useState<'password' | 'key'>('key');
  const [password, setPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [jumpTunnelId, setJumpTunnelId] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.createTunnel({
        name,
        host,
        port: Number(port) || 22,
        username,
        auth_type: authType,
        password,
        private_key: privateKey,
        passphrase,
        jump_tunnel_id: jumpTunnelId,
      });
      pushToast({ kind: 'success', title: `已创建跳板机隧道：${name}` });
      setName('');
      setHost('');
      setPassword('');
      setPrivateKey('');
      setPassphrase('');
      onRefresh();
    } catch (err) {
      pushToast({ kind: 'error', title: '创建失败', detail: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const res = await api.testTunnel({ id });
      if (res.ok) {
        pushToast({
          kind: 'success',
          title: `SSH 握手成功 (${res.latency_ms}ms)`,
          detail: res.version,
        });
      } else {
        pushToast({ kind: 'error', title: 'SSH 连接失败', detail: res.message });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: '测速异常', detail: (err as Error).message });
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (t: SSHTunnel) => {
    const ok = await confirmAction({
      title: '确认删除跳板机隧道',
      description: '确定要删除以下 SSH 跳板机配置吗？',
      detail: `${t.name} (${t.username}@${t.host})`,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    await api.deleteTunnel(t.id);
    pushToast({ kind: 'info', title: `已删除跳板机：${t.name}` });
    onRefresh();
  };

  return (
    <div className="h-full overflow-auto bg-[var(--bg-canvas)] p-6">
      <div className="mx-auto grid max-w-5xl grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Left list */}
        <div className="lg:col-span-3 space-y-4">
          <div>
            <h1 className="text-base font-semibold text-[var(--text-primary)]">
              跳板机隧道池与本地钥匙串
            </h1>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              一次配置跳板机，MySQL、Redis 等全部通过 Go 内存 DialContext 透明复用，不占用本地端口。凭证均经 AES-256-GCM 加密存储。
            </p>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5 text-xs font-medium">
              <span>已保存的跳板机 ({tunnels.length})</span>
              <span className="text-[var(--success)]">当前活跃复用：{activeTunnels.length}</span>
            </div>

            {tunnels.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                暂无跳板机配置，可在右侧表单添加一台 Bastion 主机。
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {tunnels.map((t) => {
                  const active = activeTunnels.find((a) => a.tunnel_id === t.id);
                  return (
                    <div key={t.id} className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Shield className="h-4 w-4 text-[var(--accent)] shrink-0" />
                          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {t.name}
                          </span>
                          <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--text-muted)]">
                            {t.auth_type === 'key' ? 'SSH Key' : '密码'}
                          </span>
                          {active && (
                            <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] text-[var(--success)]">
                              活跃 · 复用 {active.ref_count} 次
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                          {t.username}@{t.host}:{t.port}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            openTab({
                              id: `ssh-${t.id}`,
                              title: `${t.name} (SSH)`,
                              kind: 'ssh',
                              tunnelId: t.id,
                            })
                          }
                          title="直接打开交互式 SSH 终端与 SFTP 文件管理"
                          className="inline-flex h-7 items-center gap-1 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 text-xs text-[var(--accent)] hover:bg-[var(--accent)]/20"
                        >
                          <Terminal className="h-3.5 w-3.5" />
                          终端 / SFTP
                        </button>
                        <button
                          type="button"
                          disabled={testingId === t.id}
                          onClick={() => handleTest(t.id)}
                          className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs hover:bg-[var(--bg-hover)]"
                        >
                          <Activity className="h-3.5 w-3.5" />
                          {testingId === t.id ? '握手中...' : '测试'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(t)}
                          className="flex h-7 w-7 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right create form */}
        <form
          onSubmit={handleCreate}
          className="lg:col-span-2 h-fit rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
            添加跳板机隧道
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-muted)]">隧道名称 *</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：阿里云生产跳板机"
              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">主机 IP / 域名 *</label>
              <input
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="bastion.example.com"
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">端口</label>
              <input
                type="text"
                inputMode="numeric"
                value={port}
                placeholder="22"
                onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">用户名 *</label>
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">认证方式</label>
              <select
                value={authType}
                onChange={(e) => setAuthType(e.target.value as 'password' | 'key')}
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs"
              >
                <option value="key">SSH 私钥</option>
                <option value="password">密码</option>
              </select>
            </div>
          </div>

          {authType === 'password' ? (
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">SSH 密码</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs"
              />
            </div>
          ) : (
            <>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  PEM 私钥内容（加密保存）
                </label>
                <textarea
                  rows={4}
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  私钥口令 Passphrase（可选）
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs"
                />
              </div>
            </>
          )}

          {tunnels.length > 0 && (
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                前置跳板机（可选，支持多跳 ProxyJump）
              </label>
              <select
                value={jumpTunnelId}
                onChange={(e) => setJumpTunnelId(e.target.value)}
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs"
              >
                <option value="">直连此跳板机</option>
                {tunnels.map((t) => (
                  <option key={t.id} value={t.id}>
                    经由 {t.name} ({t.host})
                  </option>
                ))}
              </select>
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-[var(--accent)] text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {saving ? '保存中...' : '加密保存跳板机'}
          </button>
        </form>
      </div>
    </div>
  );
};
