import React from 'react';
import { Lock, Shield, Terminal } from 'lucide-react';
import type { Environment, TunnelStatus } from '@/types';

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
  return (
    <footer className="flex h-6 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 text-[11px] text-[var(--text-muted)] select-none">
      <div className="flex items-center gap-3 min-w-0">
        {activeEnv && (
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: activeEnv.color }}
            />
            <span>{activeEnv.name}</span>
          </span>
        )}
        {activeEnv?.read_only_default && (
          <span className="inline-flex items-center gap-1 text-[var(--danger)]">
            <Lock className="h-3 w-3" strokeWidth={2} />
            只读护栏生效中
          </span>
        )}
        <span className="inline-flex items-center gap-1">
          <Shield className="h-3 w-3" strokeWidth={1.75} />
          活跃 SSH 隧道：<span className="tabular-nums text-[var(--text-secondary)]">{activeTunnels.length}</span>
        </span>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        {dataDir && (
          <span className="hidden lg:inline truncate max-w-64 font-mono-code text-[10px]">
            Vault: {dataDir}
          </span>
        )}
        <span className="hidden sm:inline-flex items-center gap-1">
          <Terminal className="h-3 w-3" strokeWidth={1.75} />
          ⌘K 命令面板 · ⌘Enter 执行查询
        </span>
        <span className="font-mono-code text-[10px]">{version || 'v0.1.0'}</span>
      </div>
    </footer>
  );
};
