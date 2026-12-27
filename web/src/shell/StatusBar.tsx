import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Loader2,
  Lock,
  RefreshCw,
  Shield,
  Sparkles,
} from 'lucide-react';
import type { Environment, UpdateCheckResult, UpdateStatus } from '@/types';
import { api } from '@/lib/api';
import { formatShortcut } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';
import { UpdateModal } from '@/components/UpdateModal';

interface StatusBarProps {
  activeEnv?: Environment;
  connectionCount?: number;
  activeTunnelCount?: number;
  totalTunnelCount?: number;
  dataDir?: string;
  version?: string;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  activeEnv,
  connectionCount = 0,
  activeTunnelCount = 0,
  totalTunnelCount = 0,
  dataDir,
  version,
}) => {
  const {
    pushToast,
    settings,
    updateCheckTrigger,
    aiStreaming,
    toggleAIDrawer,
    setCommandPaletteOpen,
    openTab,
  } = useWorkspaceStore();
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [startingUpdate, setStartingUpdate] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const updateStateRef = useRef<UpdateStatus['state'] | undefined>(undefined);
  const autoForcedVersionRef = useRef<string | null>(null);

  useEffect(() => {
    updateStateRef.current = updateStatus?.state;
  }, [updateStatus?.state]);

  const isUpdating =
    updateStatus?.state === 'downloading' ||
    updateStatus?.state === 'installing' ||
    updateStatus?.state === 'restarting';

  // Check updates once on startup and periodically in background (forced updates cannot be bypassed)
  useEffect(() => {
    let cancelled = false;

    const runCheck = () => {
      api
        .checkUpdate()
        .then((res) => {
          if (cancelled) return;
          if (res.has_update && res.force_update) {
            setUpdateInfo(res);
            setModalOpen(true);
            const curState = updateStateRef.current;
            const shouldAutoStage =
              Boolean(res.can_self_update) &&
              autoForcedVersionRef.current !== res.latest_version &&
              (!curState || curState === 'idle');
            if (shouldAutoStage) {
              autoForcedVersionRef.current = res.latest_version;
              void handleApplyUpdate(true);
            }
            return;
          }
          if (settings.autoCheckUpdate) {
            setUpdateInfo(res);
          }
        })
        .catch(() => {
          // ignore network errors during silent background check
        });
    };

    const startupTimer = setTimeout(runCheck, 1500);
    const intervalTimer = setInterval(runCheck, 30 * 60 * 1000);
    return () => {
      cancelled = true;
      clearTimeout(startupTimer);
      clearInterval(intervalTimer);
    };
  }, [settings.autoCheckUpdate]);

  // Allow Settings modal to trigger a manual update check
  useEffect(() => {
    if (updateCheckTrigger === 0) return;
    void handleManualCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateCheckTrigger]);

  // Poll update progress while download/install is active
  useEffect(() => {
    if (!updateStatus || (updateStatus.state !== 'downloading' && updateStatus.state !== 'installing')) {
      return;
    }
    const timer = setInterval(() => {
      api
        .updateStatus()
        .then((st) => {
          setUpdateStatus(st);
        })
        .catch(() => {
          // backend may already be restarting
        });
    }, 300);
    return () => clearInterval(timer);
  }, [updateStatus?.state]);

  const handleManualCheck = async (forceRefresh = false) => {
    if (!forceRefresh && updateInfo?.has_update) {
      setModalOpen(true);
      return;
    }
    setChecking(true);
    try {
      const res = await api.checkUpdate();
      setUpdateInfo(res);
      setModalOpen(true);
    } catch (e) {
      pushToast({ kind: 'error', title: '检查更新失败', detail: (e as Error).message });
    } finally {
      setChecking(false);
    }
  };

  const handleApplyUpdate = async (stageOnly = false) => {
    setStartingUpdate(true);
    try {
      const st = await api.applyUpdate(stageOnly);
      setUpdateStatus(st);
    } catch (e) {
      const msg = (e as Error).message;
      setUpdateStatus({
        state: 'error',
        downloaded: 0,
        total: 0,
        percent: 0,
        error: msg,
        message: msg,
      });
      pushToast({ kind: 'error', title: '启动自动更新失败', detail: msg });
    } finally {
      setStartingUpdate(false);
    }
  };

  const displayVersion = `v${(version || updateInfo?.current_version || '0.1.0').replace(/^v/, '')}`;

  return (
    <>
      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-shell)] px-3 text-[11px] text-[var(--text-muted)] select-none">
        <div className="flex items-center gap-3 min-w-0">
          {/* Live node count heartbeat */}
          <button
            type="button"
            onClick={() => openTab({ id: 'tab-hub', title: '连接中心', kind: 'hub' })}
            title="回到连接中心查看当前环境全部数据源节点"
            className="inline-flex items-center gap-1.5 font-mono-code tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <span
              className="devdock-heartbeat h-1.5 w-1.5 rounded-full bg-[var(--success)]"
              style={{ boxShadow: '0 0 6px var(--success)' }}
            />
            <span>{connectionCount} 节点</span>
          </button>

          {totalTunnelCount > 0 && (
            <>
              <span className="h-3 w-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => openTab({ id: 'tab-tunnels', title: 'SSH 跳板隧道', kind: 'tunnels' })}
                title="查看和管理 SSH 加密隧道"
                className={`inline-flex items-center gap-1 font-mono-code tabular-nums transition-colors cursor-pointer ${
                  activeTunnelCount > 0
                    ? 'text-[var(--success)] hover:opacity-85'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Shield className="h-3 w-3 shrink-0" />
                <span>
                  隧道 {activeTunnelCount}/{totalTunnelCount}
                </span>
              </button>
            </>
          )}

          {activeEnv && (
            <>
              <span className="hidden sm:inline-block h-3 w-px bg-[var(--border-subtle)]" />
              {activeEnv.level === 'prod' && !activeEnv.read_only_default ? (
                <span className="inline-flex items-center gap-1.5 text-[var(--warning)] font-medium">
                  <span className="devdock-heartbeat h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />
                  <span>生产环境当前可写</span>
                </span>
              ) : activeEnv.read_only_default ? (
                <span className="hidden sm:inline-flex items-center gap-1 text-[var(--text-muted)]">
                  <Lock className="h-2.5 w-2.5" />
                  <span>只读护盾已锁</span>
                </span>
              ) : (
                <span className="hidden sm:inline-flex items-center gap-1 text-[var(--text-muted)]">
                  <span>{activeEnv.name} · 读写就绪</span>
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title={`打开全局命令面板 (${formatShortcut('K')})`}
            className="hidden md:inline-flex items-center gap-1 font-mono-code text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <span>命令面板</span>
            <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-px text-[10px]">
              {formatShortcut('K')}
            </kbd>
          </button>

          <span className="hidden md:inline-block h-3 w-px bg-[var(--border-subtle)]" />

          <button
            type="button"
            onClick={toggleAIDrawer}
            title={`切换 AI 助手 (${formatShortcut('J')})`}
            className={`inline-flex items-center gap-1.5 font-mono-code text-[11px] transition-colors cursor-pointer ${
              aiStreaming
                ? 'text-[var(--accent)] font-medium'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                aiStreaming ? 'devdock-heartbeat bg-[var(--accent)]' : 'bg-[var(--accent)]/75'
              }`}
              style={aiStreaming ? { boxShadow: '0 0 8px var(--accent-glow)' } : undefined}
            />
            <Sparkles className="h-2.5 w-2.5 hidden sm:inline-block" />
            <span>{aiStreaming ? 'AI 推理中' : 'AI 就绪'}</span>
          </button>

          <span className="h-3 w-px bg-[var(--border-subtle)]" />

          {updateInfo?.has_update ? (
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono-code text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors cursor-pointer"
              title="点击查看更新详情并自动更新"
            >
              {isUpdating ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <ArrowUpCircle className="h-3 w-3" />
              )}
              {isUpdating && updateStatus?.state === 'downloading'
                ? `正在更新 ${updateStatus.percent}%`
                : isUpdating
                  ? '正在重启...'
                  : updateStatus?.state === 'ready'
                    ? '已就绪，待重启'
                    : `新版本 v${updateInfo.latest_version}`}
            </button>
          ) : (
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleManualCheck(false)}
              className="inline-flex items-center gap-1 font-mono-code text-[11px] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-60"
              title={
                dataDir
                  ? `点击检查 GitHub Releases 更新\n数据目录：${dataDir}`
                  : '点击检查 GitHub Releases 更新'
              }
            >
              {checking && <RefreshCw className="h-3 w-3 animate-spin" />}
              <span>{displayVersion}</span>
            </button>
          )}
        </div>
      </footer>

      <UpdateModal
        open={modalOpen}
        updateInfo={updateInfo}
        updateStatus={updateStatus}
        checking={checking}
        startingUpdate={startingUpdate}
        onClose={() => setModalOpen(false)}
        onRecheck={() => void handleManualCheck(true)}
        onApplyUpdate={() => void handleApplyUpdate(false)}
      />
    </>
  );
};
