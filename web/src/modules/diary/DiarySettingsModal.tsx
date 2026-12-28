import React, { useEffect, useState } from 'react';
import {
  Clock,
  Download,
  FolderGit2,
  FolderOpen,
  HardDrive,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import type { DiarySettingsResponse } from '@/types';
import { useWorkspaceStore } from '@/stores/workspace';

interface DiarySettingsModalProps {
  open: boolean;
  initialTab?: 'ai' | 'mirror' | 'lock';
  onClose: () => void;
  onChanged: () => void;
}

export const DiarySettingsModal: React.FC<DiarySettingsModalProps> = ({
  open,
  initialTab = 'ai',
  onClose,
  onChanged,
}) => {
  const { pushToast } = useWorkspaceStore();
  const [tab, setTab] = useState<'ai' | 'mirror' | 'lock'>(initialTab);
  const [settings, setSettings] = useState<DiarySettingsResponse | null>(null);
  const [autoSummaryEnabled, setAutoSummaryEnabled] = useState(true);
  const [autoSummaryTime, setAutoSummaryTime] = useState('18:00');
  const [gitRepos, setGitRepos] = useState<string[]>([]);
  const [gitRepoInput, setGitRepoInput] = useState('');
  const [gitAuthor, setGitAuthor] = useState('');
  const [savingAI, setSavingAI] = useState(false);

  const [mirrorEnabled, setMirrorEnabled] = useState(false);
  const [mirrorDir, setMirrorDir] = useState('');
  const [savingMirror, setSavingMirror] = useState(false);
  const [syncingMirror, setSyncingMirror] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [timeoutMinutes, setTimeoutMinutes] = useState(15);
  const [savingLock, setSavingLock] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setCurrentPin('');
    setNewPin('');
    setConfirmPin('');
    void api
      .diaryGetSettings()
      .then((res) => {
        setSettings(res);
        setAutoSummaryEnabled(res.auto_summary_enabled ?? true);
        setAutoSummaryTime(res.auto_summary_time || '18:00');
        setGitRepos(res.git_repos || []);
        setGitAuthor(res.git_author || '');
        setGitRepoInput('');
        setMirrorEnabled(res.mirror_enabled);
        setMirrorDir(res.mirror_dir || '');
        setTimeoutMinutes(res.timeout_minutes || 15);
      })
      .catch((e) => {
        pushToast({ kind: 'error', title: '加载日记设置失败', detail: (e as Error).message });
      });
  }, [open, initialTab, pushToast]);

  if (!open) return null;

  const handlePickGitRepoDir = async () => {
    try {
      const res = await api.fsPickFolder();
      if (!res.canceled && res.path) {
        setGitRepos((prev) => (prev.includes(res.path) ? prev : [...prev, res.path]));
      }
    } catch (e) {
      pushToast({ kind: 'error', title: '选择代码目录失败', detail: (e as Error).message });
    }
  };

  const handleAddManualGitRepo = () => {
    const clean = gitRepoInput.trim();
    if (!clean) return;
    setGitRepos((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setGitRepoInput('');
  };

  const handleSaveAISettings = async () => {
    setSavingAI(true);
    try {
      const pending = gitRepoInput.trim();
      const nextRepos = pending && !gitRepos.includes(pending) ? [...gitRepos, pending] : gitRepos;
      const res = await api.diarySaveSettings({
        auto_summary_enabled: autoSummaryEnabled,
        auto_summary_time: autoSummaryTime || '18:00',
        git_repos: nextRepos,
        git_author: gitAuthor.trim(),
      });
      setGitRepos(res.git_repos || []);
      setGitRepoInput('');
      setSettings((prev) =>
        prev
          ? {
              ...prev,
              auto_summary_enabled: res.auto_summary_enabled,
              auto_summary_time: res.auto_summary_time,
              git_repos: res.git_repos,
              git_author: res.git_author,
            }
          : prev
      );
      pushToast({
        kind: 'success',
        title: '已保存 AI 自动日报设置',
        detail: res.auto_summary_enabled
          ? `每日 ${res.auto_summary_time} 后正文为空自动总结 · 已关联 ${res.git_repos.length} 个代码目录`
          : `已关闭自动触发（仍可手动一键总结） · 已关联 ${res.git_repos.length} 个代码目录`,
      });
      onChanged();
    } catch (e) {
      pushToast({ kind: 'error', title: '保存失败', detail: (e as Error).message });
    } finally {
      setSavingAI(false);
    }
  };

  const handlePickMirrorDir = async () => {
    try {
      const res = await api.fsPickFolder();
      if (!res.canceled && res.path) {
        setMirrorDir(res.path);
      }
    } catch (e) {
      pushToast({ kind: 'error', title: '选择文件夹失败', detail: (e as Error).message });
    }
  };

  const handleSaveMirror = async () => {
    setSavingMirror(true);
    try {
      const res = await api.diarySaveSettings({
        mirror_enabled: mirrorEnabled,
        mirror_dir: mirrorDir.trim(),
      });
      setSettings((prev) =>
        prev
          ? { ...prev, mirror_enabled: res.mirror_enabled, mirror_dir: res.mirror_dir }
          : prev
      );
      pushToast({
        kind: 'success',
        title: res.mirror_enabled ? '已开启本地 Markdown 自动同步' : '已关闭本地自动同步',
        detail: res.mirror_enabled
          ? `已同步 ${res.synced_count} 篇公开日记到 ${res.mirror_dir}`
          : '已同步到本地的 .md 文件不会被删除',
      });
      onChanged();
    } catch (e) {
      pushToast({ kind: 'error', title: '保存失败', detail: (e as Error).message });
    } finally {
      setSavingMirror(false);
    }
  };

  const handleSyncAll = async () => {
    setSyncingMirror(true);
    try {
      const res = await api.diarySyncMirror();
      pushToast({
        kind: 'success',
        title: `已全量同步 ${res.synced_count} 篇公开日记`,
        detail: res.mirror_dir,
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '同步失败', detail: (e as Error).message });
    } finally {
      setSyncingMirror(false);
    }
  };

  const handleExportZip = async () => {
    setExporting(true);
    try {
      const res = await api.diaryExportZIP();
      const a = document.createElement('a');
      a.href = res.download_url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      pushToast({
        kind: 'success',
        title: `已打包导出 ${res.entry_count} 篇公开日记`,
        detail: `${res.filename}（私密加密篇已自动排除）`,
      });
    } catch (e) {
      pushToast({ kind: 'error', title: '导出失败', detail: (e as Error).message });
    } finally {
      setExporting(false);
    }
  };

  const handleSaveLock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPin.trim().length < 4) {
      pushToast({ kind: 'warning', title: '密码长度至少 4 位' });
      return;
    }
    if (newPin !== confirmPin) {
      pushToast({ kind: 'warning', title: '两次输入的密码不一致' });
      return;
    }
    setSavingLock(true);
    try {
      const res = await api.diaryLockSetup({
        current_pin: settings?.lock_configured ? currentPin.trim() : undefined,
        new_pin: newPin.trim(),
        timeout_minutes: timeoutMinutes,
      });
      setSettings((prev) =>
        prev
          ? {
              ...prev,
              lock_configured: true,
              lock_unlocked: res.unlocked,
              timeout_minutes: res.timeout_minutes,
            }
          : prev
      );
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      pushToast({
        kind: 'success',
        title: settings?.lock_configured ? '私密锁密码已更新' : '日记私密锁已启用并解锁',
        detail:
          res.reencrypted && res.reencrypted > 0
            ? `已自动重加密 ${res.reencrypted} 篇私密日记`
            : `空闲 ${res.timeout_minutes} 分钟后自动上锁`,
      });
      onChanged();
    } catch (err) {
      pushToast({ kind: 'error', title: '设置私密锁失败', detail: (err as Error).message });
    } finally {
      setSavingLock(false);
    }
  };

  const handleLockNow = async () => {
    try {
      await api.diaryLockLock();
      setSettings((prev) => (prev ? { ...prev, lock_unlocked: false } : prev));
      pushToast({ kind: 'info', title: '私密日记已立即上锁' });
      onChanged();
    } catch (err) {
      pushToast({ kind: 'error', title: '上锁失败', detail: (err as Error).message });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[3px] p-4"
      onClick={onClose}
    >
      <div
        className="devdock-glass devdock-pop w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border-strong)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <ShieldCheck className="h-4 w-4 text-[var(--ds-diary)]" />
            <span>日记设置</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2 text-xs">
          <button
            type="button"
            onClick={() => setTab('ai')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors cursor-pointer ${
              tab === 'ai'
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>AI 自动日报</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('mirror')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors cursor-pointer ${
              tab === 'mirror'
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span>本地同步与导出</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('lock')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors cursor-pointer ${
              tab === 'lock'
                ? 'bg-[var(--ds-diary-soft)] text-[var(--ds-diary)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>私密密码锁</span>
          </button>
        </div>

        <div className="p-4 text-xs">
          {tab === 'ai' ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 space-y-3">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">
                      到了下班时间且正文为空时，自动汇总写入今日正文
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
                      综合左侧时间轴、工作台 SQL/HTTP 脱敏操作记录与关联的 Git 提交，直接生成结构化日报写进正文（支持一键撤销；正文已有内容时绝不覆盖，仅提示增量更新）。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoSummaryEnabled}
                    onChange={(e) => setAutoSummaryEnabled(e.target.checked)}
                    className="mt-1 h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                    <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>自动触发时间（下班点）</span>
                  </div>
                  <input
                    type="time"
                    value={autoSummaryTime}
                    onChange={(e) => setAutoSummaryTime(e.target.value)}
                    disabled={!autoSummaryEnabled}
                    className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                      <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>关联本地 Git 仓库 / 代码工作区</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      可直接选择单个项目，或选择父级代码目录（自动向下扫描 2 层内的 Git 仓库）采集当天代码提交。
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePickGitRepoDir()}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>添加目录</span>
                  </button>
                </div>

                {gitRepos.length > 0 ? (
                  <div className="max-h-32 space-y-1 overflow-y-auto">
                    {gitRepos.map((repo) => (
                      <div
                        key={repo}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                      >
                        <span className="truncate font-mono-code text-[11px] text-[var(--text-primary)]">
                          {repo}
                        </span>
                        <button
                          type="button"
                          onClick={() => setGitRepos((prev) => prev.filter((x) => x !== repo))}
                          title="移除该目录"
                          className="shrink-0 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-3 py-2 text-[11px] text-[var(--text-muted)]">
                    暂未关联本地代码目录（不影响使用时间轴和工作台操作生成日报）
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={gitRepoInput}
                    onChange={(e) => setGitRepoInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddManualGitRepo();
                      }
                    }}
                    placeholder="或手动粘贴路径，如 ~/codeSpace/work"
                    className="h-7 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={handleAddManualGitRepo}
                    disabled={!gitRepoInput.trim()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>加入</span>
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <label className="text-[11px] text-[var(--text-secondary)] shrink-0">
                    Git 提交作者过滤（可选）
                  </label>
                  <input
                    type="text"
                    value={gitAuthor}
                    onChange={(e) => setGitAuthor(e.target.value)}
                    placeholder="留空自动读取本机 git config"
                    className="h-7 w-56 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 rounded-lg border border-[var(--border-subtle)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingAI}
                  onClick={() => void handleSaveAISettings()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <span>{savingAI ? '保存中...' : '保存设置'}</span>
                </button>
              </div>
            </div>
          ) : tab === 'mirror' ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 space-y-3">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">
                      自动保存为本地 Markdown 文件夹
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
                      每次保存公开日记时，自动同步写入 `年/月/日期.md`（带标准 Frontmatter），方便用 Obsidian、VS Code、Git 或 iCloud 备份管理。私密日记不会导出明文。
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={mirrorEnabled}
                    onChange={(e) => setMirrorEnabled(e.target.checked)}
                    className="mt-1 h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    本地同步目录
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={mirrorDir}
                      onChange={(e) => setMirrorDir(e.target.value)}
                      placeholder="~/.devdock/diary"
                      className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={handlePickMirrorDir}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      <span>选择目录</span>
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={syncingMirror}
                    onClick={handleSyncAll}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingMirror ? 'animate-spin' : ''}`} />
                    <span>立即全量同步</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingMirror}
                    onClick={handleSaveMirror}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    <span>{savingMirror ? '保存中...' : '保存设置'}</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">
                    打包导出 Markdown + 图片附件 (.zip)
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    导出所有非私密日记、周报与本地粘贴的图片，便于归档迁移。
                  </div>
                </div>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={handleExportZip}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{exporting ? '打包中...' : '导出 ZIP'}</span>
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSaveLock} className="space-y-3.5">
              <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5">
                <div className="flex items-center gap-2">
                  {settings?.lock_unlocked ? (
                    <Unlock className="h-4 w-4 text-[var(--success)]" />
                  ) : (
                    <Lock className="h-4 w-4 text-[var(--ds-diary)]" />
                  )}
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">
                      {settings?.lock_configured
                        ? settings.lock_unlocked
                          ? '私密锁已启用 · 当前已解锁'
                          : '私密锁已启用 · 当前已锁定'
                        : '尚未设置私密锁密码'}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      私密日记在本地高强度加密保存，且自动隔离：不进明文检索、不发给 AI、不同步明文文件。
                    </div>
                  </div>
                </div>
                {settings?.lock_configured && settings?.lock_unlocked && (
                  <button
                    type="button"
                    onClick={handleLockNow}
                    className="shrink-0 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-2.5 py-1 text-xs font-medium text-[var(--danger)] hover:opacity-90 cursor-pointer"
                  >
                    立即上锁
                  </button>
                )}
              </div>

              {settings?.lock_configured && (
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    当前私密锁密码
                  </label>
                  <input
                    type="password"
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value)}
                    placeholder="输入当前密码以验证身份"
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    {settings?.lock_configured ? '新密码（4~64 位）' : '设置密码（4~64 位）'}
                  </label>
                  <input
                    type="password"
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value)}
                    placeholder="支持数字 PIN 或口令"
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    确认密码
                  </label>
                  <input
                    type="password"
                    value={confirmPin}
                    onChange={(e) => setConfirmPin(e.target.value)}
                    placeholder="再次输入密码"
                    className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between">
                <label className="text-[11px] text-[var(--text-secondary)]">
                  空闲自动重新上锁时间
                </label>
                <select
                  value={timeoutMinutes}
                  onChange={(e) => setTimeoutMinutes(Number(e.target.value))}
                  className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] outline-none"
                >
                  <option value={5}>5 分钟</option>
                  <option value={15}>15 分钟（推荐）</option>
                  <option value={30}>30 分钟</option>
                  <option value={60}>60 分钟</option>
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 rounded-lg border border-[var(--border-subtle)] px-3 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingLock}
                  className="h-8 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                >
                  {savingLock
                    ? '加密处理中...'
                    : settings?.lock_configured
                      ? '更新密码并重加密'
                      : '启用私密锁'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
