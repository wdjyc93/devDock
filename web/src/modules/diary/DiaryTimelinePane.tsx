import React, { useState } from 'react';
import {
  ArrowRight,
  Bug,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Copy,
  FileText,
  Pencil,
  Plus,
  Rocket,
  X,
} from 'lucide-react';
import type { DiaryMoment } from '@/types';
import { formatTimeHHMM } from './diaryUtils';

export type MomentKind = 'log' | 'fix' | 'deploy';

interface KindSpec {
  id: MomentKind;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeClass: string;
}

const KIND_SPECS: KindSpec[] = [
  {
    id: 'log',
    label: '进展',
    icon: FileText,
    badgeClass: 'bg-[var(--success-soft)] text-[var(--success)]',
  },
  {
    id: 'fix',
    label: '排障',
    icon: Bug,
    badgeClass: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  },
  {
    id: 'deploy',
    label: '部署',
    icon: Rocket,
    badgeClass: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  },
];

function getMomentKind(m: DiaryMoment): MomentKind {
  const raw = m.meta?.kind;
  if (raw === 'fix' || raw === 'deploy' || raw === 'log') return raw;
  return 'log';
}

function getMomentDone(m: DiaryMoment): boolean {
  return Boolean(m.meta?.done);
}

function splitMomentContent(raw: string): { headline: string; detail: string; extraLines: number; isLongSingleLine: boolean } {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const lines = normalized.split('\n');
  if (lines.length > 1) {
    return {
      headline: lines[0],
      detail: lines.slice(1).join('\n'),
      extraLines: lines.length - 1,
      isLongSingleLine: false,
    };
  }
  if (normalized.length > 135) {
    return {
      headline: normalized.slice(0, 110).trimEnd() + '…',
      detail: normalized,
      extraLines: 0,
      isLongSingleLine: true,
    };
  }
  return {
    headline: normalized,
    detail: '',
    extraLines: 0,
    isLongSingleLine: false,
  };
}

interface DiaryTimelinePaneProps {
  moments: DiaryMoment[];
  fullWidth?: boolean;
  canInsertToNote?: boolean;
  onCreateMoment: (content: string, kind: MomentKind) => Promise<void>;
  onUpdateMoment: (id: string, content: string, tags: string[], meta: Record<string, unknown>) => Promise<void>;
  onDeleteMoment: (id: string) => Promise<void>;
  onInsertSingleToNote: (moment: DiaryMoment) => void;
  onMergeAllToNote: () => void;
  onCopyMoment: (content: string) => void;
}

export const DiaryTimelinePane: React.FC<DiaryTimelinePaneProps> = ({
  moments,
  fullWidth = false,
  canInsertToNote = true,
  onCreateMoment,
  onUpdateMoment,
  onDeleteMoment,
  onInsertSingleToNote,
  onMergeAllToNote,
  onCopyMoment,
}) => {
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState<MomentKind>('log');
  const [submitting, setSubmitting] = useState(false);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const handleSubmit = async () => {
    const clean = draft.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await onCreateMoment(clean, kind);
      setDraft('');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const startEdit = (m: DiaryMoment) => {
    setEditingId(m.id);
    setEditingText(m.content);
  };

  const commitEdit = async (m: DiaryMoment) => {
    const clean = editingText.trim();
    if (!clean || savingEdit) return;
    setSavingEdit(true);
    try {
      await onUpdateMoment(m.id, clean, m.tags || [], { ...(m.meta || {}) });
      setEditingId(null);
      setEditingText('');
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleDone = async (m: DiaryMoment) => {
    const nextDone = !getMomentDone(m);
    await onUpdateMoment(m.id, m.content, m.tags || [], {
      ...(m.meta || {}),
      done: nextDone,
    });
  };

  return (
    <section
      className={`flex min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)] ${
        fullWidth
          ? 'flex-1'
          : 'w-[44%] min-w-[310px] max-w-[490px] shrink-0 border-r border-[var(--border-subtle)]'
      }`}
    >
      {/* Pane Sub-Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 text-xs select-none">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-[var(--text-primary)]">今日时间轴</span>
          <span className="rounded-full bg-[var(--accent-soft)] px-2 py-px text-[11px] font-semibold text-[var(--accent)] tabular-nums">
            {moments.length}
          </span>
        </div>
        {moments.length > 0 && canInsertToNote && (
          <button
            type="button"
            onClick={onMergeAllToNote}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
          >
            <span>全部插入右侧正文</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* Scrollable Inner Shell (centered nicely if fullWidth) */}
      <div className={`flex flex-1 min-h-0 flex-col overflow-hidden ${fullWidth ? 'mx-auto w-full max-w-3xl' : ''}`}>
        {/* Multi-line Top Quick Composer */}
        <div className="shrink-0 border-b border-[var(--border-subtle)] p-3">
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-2.5 shadow-xs focus-within:border-[var(--accent)] transition-colors">
            <textarea
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="记录此刻进展、粘贴多行部署参数或排障结论...（Enter 记录，Shift+Enter 换行）"
              className="w-full resize-none bg-transparent text-xs leading-5 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
              <div className="flex items-center gap-1">
                {KIND_SPECS.map((spec) => {
                  const Icon = spec.icon;
                  const active = kind === spec.id;
                  return (
                    <button
                      key={spec.id}
                      type="button"
                      onClick={() => setKind(spec.id)}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        active
                          ? `${spec.badgeClass} font-medium`
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Icon className="h-3 w-3" />
                      <span>{spec.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={!draft.trim() || submitting}
                onClick={() => void handleSubmit()}
                className="inline-flex h-6 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45 cursor-pointer transition-colors"
              >
                <Plus className="h-3 w-3" />
                <span>{submitting ? '保存中' : '记录'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Full-Height Vertical Timeline List */}
        <div className="flex-1 overflow-y-auto px-4 py-3">
          {moments.length === 0 ? (
            <div className="flex h-full min-h-[160px] flex-col items-center justify-center px-6 text-center">
              <div className="text-xs font-medium text-[var(--text-secondary)]">
                今天还没有时间轴记录
              </div>
              <div className="mt-1 max-w-xs text-[11px] leading-relaxed text-[var(--text-muted)]">
                在上方随手记下部署、排查结论或粘贴多行参数，按时间自动串起今日工作脉络。
              </div>
            </div>
          ) : (
            <div className="relative ml-2 space-y-2.5 border-l-2 border-[var(--accent)]/25 pl-4">
              {moments.map((m) => {
                const mKind = getMomentKind(m);
                const spec = KIND_SPECS.find((s) => s.id === mKind) || KIND_SPECS[0];
                const SpecIcon = spec.icon;
                const isDone = getMomentDone(m);
                const isEditing = editingId === m.id;
                const { headline, detail, extraLines, isLongSingleLine } = splitMomentContent(m.content);
                const isExpanded = Boolean(expandedIds[m.id]);

                return (
                  <div
                    key={m.id}
                    className="group relative rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 transition-colors hover:border-[var(--border-strong)]"
                  >
                    {/* Rail dot */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -left-[22px] top-3.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-canvas)]"
                      style={{
                        backgroundColor: isDone ? 'var(--success)' : 'var(--accent)',
                      }}
                    />

                    {/* Card Header */}
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-mono-code font-semibold text-[var(--accent)] tabular-nums">
                          {formatTimeHHMM(m.created_at)}
                        </span>
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-px text-[10.5px] font-medium ${spec.badgeClass}`}
                        >
                          <SpecIcon className="h-2.5 w-2.5" />
                          <span>{spec.label}</span>
                        </span>
                        {m.source_module && m.source_module !== 'manual' && (
                          <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-px text-[10.5px] text-[var(--text-muted)]">
                            {m.source_module}
                          </span>
                        )}
                        {m.tags.map((t) => (
                          <span key={t} className="text-[10.5px] text-[var(--text-muted)]">
                            #{t}
                          </span>
                        ))}
                      </div>

                      {/* Card Actions */}
                      {!isEditing && (
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void toggleDone(m)}
                            title={isDone ? '取消完成标记' : '标记为已完成'}
                            className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                              isDone
                                ? 'bg-[var(--success-soft)] text-[var(--success)] font-medium'
                                : 'text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {isDone ? (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                <span>已完</span>
                              </>
                            ) : (
                              <Circle className="h-3 w-3" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => onCopyMoment(m.content)}
                            title="复制内容"
                            className="rounded-md p-1 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity"
                          >
                            <Copy className="h-3 w-3" />
                          </button>

                          <button
                            type="button"
                            onClick={() => startEdit(m)}
                            title="编辑此条记录"
                            className="rounded-md p-1 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>

                          {canInsertToNote && (
                            <button
                              type="button"
                              onClick={() => onInsertSingleToNote(m)}
                              title="插入右侧正文"
                              className="rounded-md p-1 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] cursor-pointer transition-opacity"
                            >
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void onDeleteMoment(m.id)}
                            title="删除记录"
                            className="rounded-md p-1 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer transition-opacity"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Card Body / Inline Edit */}
                    {isEditing ? (
                      <div className="mt-2 space-y-2">
                        <textarea
                          rows={Math.min(8, Math.max(2, editingText.split('\n').length + 1))}
                          autoFocus
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void commitEdit(m);
                            } else if (e.key === 'Escape') {
                              setEditingId(null);
                            }
                          }}
                          className="w-full resize-y rounded-lg border border-[var(--accent)] bg-[var(--bg-canvas)] p-2 font-mono-code text-xs leading-5 text-[var(--text-primary)] outline-none"
                        />
                        <div className="flex items-center justify-end gap-1.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={!editingText.trim() || savingEdit}
                            onClick={() => void commitEdit(m)}
                            className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-0.5 font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                          >
                            <Check className="h-3 w-3" />
                            <span>保存</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-1.5 space-y-1.5">
                        <div
                          className={`break-words text-xs leading-5 ${
                            isDone ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {isLongSingleLine && isExpanded ? detail : headline}
                        </div>

                        {detail && (
                          <div>
                            <button
                              type="button"
                              onClick={() => toggleExpand(m.id)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              {isExpanded ? (
                                <>
                                  <ChevronUp className="h-3 w-3" />
                                  <span>收起详情</span>
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="h-3 w-3" />
                                  <span>
                                    {extraLines > 0 ? `展开剩余 ${extraLines} 行详情` : '展开完整内容'}
                                  </span>
                                </>
                              )}
                            </button>

                            {isExpanded && !isLongSingleLine && (
                              <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono-code text-[11.5px] leading-5 text-[var(--text-secondary)] select-text">
                                {detail}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
