import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Sparkles, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';
import { getTodayDateStr } from './diaryUtils';

export const DIARY_CHANGED_EVENT = 'devdock:diary-changed';

export const QuickMomentModal: React.FC = () => {
  const {
    quickMomentModalOpen,
    quickMomentDraft,
    quickMomentSource,
    closeQuickMomentModal,
    activeSection,
    openTab,
    pushToast,
  } = useWorkspaceStore();

  const [content, setContent] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (quickMomentModalOpen) {
      setContent(quickMomentDraft || '');
      setTagInput('');
      setTimeout(() => textareaRef.current?.focus(), 20);
    }
  }, [quickMomentModalOpen, quickMomentDraft]);

  useEffect(() => {
    if (!quickMomentModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeQuickMomentModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickMomentModalOpen, closeQuickMomentModal]);

  if (!quickMomentModalOpen) return null;

  const today = getTodayDateStr();
  const sourceModule = quickMomentSource || activeSection || 'manual';

  const handleSubmit = async () => {
    const clean = content.trim();
    if (!clean || saving) return;
    setSaving(true);
    try {
      const tags = tagInput
        .split(/[\s,，]+/)
        .map((s) => s.replace(/^#/, '').trim())
        .filter(Boolean);
      await api.diaryCreateMoment({
        entry_date: today,
        content: clean,
        tags,
        source_module: sourceModule,
      });
      window.dispatchEvent(new CustomEvent(DIARY_CHANGED_EVENT, { detail: { date: today } }));
      closeQuickMomentModal();
      pushToast({
        kind: 'success',
        title: `已记入今日闪念（${today}）`,
        detail: clean.slice(0, 60),
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '保存闪念失败', detail: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 backdrop-blur-[4px] pt-[14vh] px-4"
      onClick={closeQuickMomentModal}
    >
      <div
        className="devdock-glass devdock-pop w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border-strong)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Sparkles className="h-4 w-4 text-[var(--ds-diary)]" />
            <span>快速记一笔闪念（{today}）</span>
            <span className="rounded-md bg-[var(--bg-panel)] px-1.5 py-0.5 text-[11px] font-normal text-[var(--text-muted)]">
              不打断当前工作区
            </span>
          </div>
          <button
            type="button"
            onClick={closeQuickMomentModal}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <textarea
            ref={textareaRef}
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder="记录此刻的排查结论、SQL 备忘、灵感或生活片段...（⌘/Ctrl + Enter 快速保存）"
            className="w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <span className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-muted)]">
                来源：{sourceModule}
              </span>
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder="可选标签（空格分隔，如 排障 灵感）"
                className="h-7 flex-1 min-w-[140px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  closeQuickMomentModal();
                  openTab({ id: 'tab-diary', title: '日记本', kind: 'diary' });
                }}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <BookOpen className="h-3.5 w-3.5 text-[var(--ds-diary)]" />
                <span>打开日记本</span>
              </button>
              <button
                type="button"
                disabled={!content.trim() || saving}
                onClick={() => void handleSubmit()}
                className="h-8 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45 cursor-pointer"
              >
                {saving ? '保存中...' : '保存到今日时间轴'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
