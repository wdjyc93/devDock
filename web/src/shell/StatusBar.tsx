import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  Loader2,
  RefreshCw,
  Shield,
  Terminal,
} from 'lucide-react';
import type { Environment, TunnelStatus, UpdateCheckResult, UpdateStatus } from '@/types';
import { api } from '@/lib/api';
import { formatShortcut } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';
import { UpdateModal } from '@/components/UpdateModal';

interface StatusBarProps {
  activeEnv?: Environment;
  activeTunnels: TunnelStatus[];
  dataDir?: string;
  version?: string;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  activeEnv,
  activeTunnels,
  dataDir,
  version,
}) => {
  const { pushToast, settings, updateCheckTrigger } = useWorkspaceStore();
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [startingUpdate, setStartingUpdate] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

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

  const handleApplyUpdate = async () => {
    setStartingUpdate(true);
    try {
      const st = await api.applyUpdate();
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
        <div className="flex items-center gap-4 min-w-0">
          <span className="inline-flex items-center gap-1.5">
            <Shield className="h-3 w-3 text-[var(--text-muted)]" strokeWidth={1.75} />
            <span>活跃 SSH 隧道</span>
            <span className="tabular-nums font-medium text-[var(--text-secondary)]">
              {activeTunnels.length}
            </span>
          </span>
          {activeEnv?.level === 'prod' && !activeEnv.read_only_default && (
            <span className="inline-flex items-center gap-1 text-[var(--warning)] font-medium">
              生产环境当前可写
            </span>
          )}
        </div>

        <div className="flex items-center gap-3.5 shrink-0">
          <span
            title={dataDir ? `Vault 数据目录：${dataDir}` : undefined}
            className="hidden sm:inline-flex items-center gap-1.5 text-[var(--text-muted)]"
          >
            <Terminal className="h-3 w-3" strokeWidth={1.75} />
            <span>{formatShortcut('K')} 命令面板</span>
            <span className="opacity-40">|</span>
            <span>{formatShortcut('J')} AI 助手</span>
          </span>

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
        onApplyUpdate={() => void handleApplyUpdate()}
      />
    </>
  );
};
