import React, { useMemo, useState } from 'react';
import { Lock, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { Connection, EnvLevel, Environment } from '@/types';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface EnvManagerModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  environments: Environment[];
  connections: Connection[];
  activeEnvId: string;
  onChanged: (nextActiveEnvId?: string) => void;
}

const PRESET_COLORS = [
  '#64748b',
  '#10b981',
  '#3b82f6',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
];

const LEVEL_OPTIONS: { value: EnvLevel; label: string }[] = [
  { value: 'local', label: '本地 (LOCAL)' },
  { value: 'dev', label: '普通/开发 (DEV)' },
  { value: 'test', label: '测试 (TEST)' },
  { value: 'staging', label: '预发 (STAGING)' },
  { value: 'prod', label: '生产 (PROD·写操作二次确认)' },
];

export const EnvManagerModal: React.FC<EnvManagerModalProps> = ({
  open,
  onClose,
  projectId,
  environments,
  connections,
  activeEnvId,
  onChanged,
}) => {
  const { pushToast, confirmAction } = useWorkspaceStore();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [level, setLevel] = useState<EnvLevel>('dev');
  const [color, setColor] = useState('#10b981');
  const [readOnlyDefault, setReadOnlyDefault] = useState(false);
  const [varRows, setVarRows] = useState<Array<{ key: string; value: string }>>([]);
  const [saving, setSaving] = useState(false);

  const connCounts = useMemo(() => {
    const map = new Map<string, number>();
    connections.forEach((c) => map.set(c.env_id, (map.get(c.env_id) || 0) + 1));
    return map;
  }, [connections]);

  if (!open) return null;

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setLevel('dev');
    setColor('#10b981');
    setReadOnlyDefault(false);
    setVarRows([]);
  };

  const startEdit = (env: Environment) => {
    setEditingId(env.id);
    setName(env.name);
    setLevel(env.level);
    setColor(env.color || '#10b981');
    setReadOnlyDefault(env.read_only_default);
    const entries = Object.entries(env.variables || {}).map(([key, value]) => ({ key, value }));
    setVarRows(entries);
  };

  const buildVarsRecord = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const row of varRows) {
      const k = row.key.trim();
      if (k) out[k] = row.value;
    }
    return out;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const variables = buildVarsRecord();
      if (editingId) {
        await api.updateEnvironment(editingId, {
          name: trimmed,
          level,
          color,
          read_only_default: readOnlyDefault,
        });
        await api.updateEnvironmentVariables(editingId, variables);
        pushToast({ kind: 'success', title: `已更新分组：${trimmed}` });
        onChanged();
      } else {
        const created = await api.createEnvironment({
          project_id: projectId,
          name: trimmed,
          level,
          color,
          read_only_default: readOnlyDefault,
        });
        if (Object.keys(variables).length > 0) {
          await api.updateEnvironmentVariables(created.id, variables);
        }
        pushToast({ kind: 'success', title: `已新建分组：${created.name}` });
        onChanged(created.id);
      }
      resetForm();
    } catch (err) {
      pushToast({ kind: 'error', title: '保存分组失败', detail: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (env: Environment) => {
    if (environments.length <= 1) {
      pushToast({ kind: 'warning', title: '至少需要保留一个分组' });
      return;
    }
    const count = connCounts.get(env.id) || 0;
    const ok = await confirmAction({
      title: '确认删除分组',
      description:
        count > 0
          ? `分组「${env.name}」下有 ${count} 个连接，删除后这些连接将一并移除。`
          : `确定要删除分组「${env.name}」吗？`,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;

    try {
      await api.deleteEnvironment(env.id);
      pushToast({ kind: 'info', title: `已删除分组：${env.name}` });
      if (editingId === env.id) resetForm();
      const nextId =
        activeEnvId === env.id
          ? environments.find((e) => e.id !== env.id)?.id
          : undefined;
      onChanged(nextId);
    } catch (err) {
      pushToast({ kind: 'error', title: '删除失败', detail: (err as Error).message });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">自定义分组 / 环境</h2>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              可自由增删、重命名或调整颜色与默认只读保护。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto p-4 space-y-4">
          {/* Existing groups list */}
          <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
            {environments.map((env) => {
              const count = connCounts.get(env.id) || 0;
              const isEditing = editingId === env.id;
              return (
                <div
                  key={env.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 text-xs ${
                    isEditing ? 'bg-[var(--accent-soft)]' : ''
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: env.color }}
                    />
                    <span className="font-medium text-[var(--text-primary)] truncate">
                      {env.name}
                    </span>
                    <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] uppercase text-[var(--text-muted)]">
                      {env.level}
                    </span>
                    {env.read_only_default && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] text-[var(--danger)]">
                        <Lock className="h-2.5 w-2.5" />
                        只读
                      </span>
                    )}
                    <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                      {count} 个连接
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => startEdit(env)}
                      title="编辑分组"
                      className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={environments.length <= 1}
                      onClick={() => handleDelete(env)}
                      title={environments.length <= 1 ? '至少保留一个分组' : '删除分组'}
                      className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] disabled:opacity-30 disabled:cursor-not-allowed"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Add / Edit form */}
          <form
            onSubmit={handleSubmit}
            className="space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-primary)]">
                {editingId ? '编辑分组' : '新增分组'}
              </span>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  取消编辑
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">分组名称 *</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：测试 / 生产 / 个人"
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">安全级别</label>
                <select
                  value={level}
                  onChange={(e) => setLevel(e.target.value as EnvLevel)}
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none focus:border-[var(--accent)]"
                >
                  {LEVEL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)] mr-1">颜色</span>
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`h-5 w-5 rounded-full transition-transform ${
                      color === c ? 'scale-110 ring-2 ring-[var(--text-primary)] ring-offset-1 ring-offset-[var(--bg-sidebar)]' : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c }}
                    title={c}
                  />
                ))}
              </div>

              <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={readOnlyDefault}
                  onChange={(e) => setReadOnlyDefault(e.target.checked)}
                  className="rounded accent-[var(--accent)]"
                />
                默认只读保护
              </label>
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  环境变量（AES-256 加密存储，支持 HTTP <code className="font-mono-code text-[var(--accent)]">{'{{变量名}}'}</code>）
                </span>
                <div className="flex items-center gap-1.5">
                  {!varRows.some((r) => r.key.trim() === 'base_url') && (
                    <button
                      type="button"
                      onClick={() => setVarRows((prev) => [...prev, { key: 'base_url', value: 'http://127.0.0.1:8080' }])}
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      + base_url
                    </button>
                  )}
                  {!varRows.some((r) => r.key.trim() === 'token') && (
                    <button
                      type="button"
                      onClick={() => setVarRows((prev) => [...prev, { key: 'token', value: '' }])}
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      + token
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setVarRows((prev) => [...prev, { key: '', value: '' }])}
                    className="inline-flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    添加变量
                  </button>
                </div>
              </div>
              {varRows.length > 0 && (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                  {varRows.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <input
                        value={row.key}
                        onChange={(e) =>
                          setVarRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r))
                          )
                        }
                        placeholder="变量名 (如 base_url)"
                        className="h-7 w-36 shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                      />
                      <input
                        value={row.value}
                        onChange={(e) =>
                          setVarRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r))
                          )
                        }
                        placeholder="变量值"
                        className="h-7 flex-1 min-w-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="button"
                        onClick={() => setVarRows((prev) => prev.filter((_, i) => i !== idx))}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {saving ? '保存中...' : editingId ? '保存修改' : '添加分组'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
