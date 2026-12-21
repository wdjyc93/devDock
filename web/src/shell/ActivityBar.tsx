import React from 'react';
import {
  Compass,
  Database,
  FileEdit,
  History,
  LayoutGrid,
  SearchCode,
  Settings,
  Shield,
  Terminal,
  Wrench,
  Zap,
} from 'lucide-react';
import type { Connection, PrimarySection } from '@/types';
import { useWorkspaceStore } from '@/stores/workspace';

interface ActivityBarProps {
  connections?: Connection[];
}

interface NavItem {
  id: PrimarySection;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  tabTitle: string;
}

const TOP_ITEMS: NavItem[] = [
  { id: 'hub', label: '连接中心', icon: LayoutGrid, tabTitle: '连接中心' },
  { id: 'sql', label: '数据库 (SQL)', icon: Database, tabTitle: '数据库工作区' },
  { id: 'redis', label: 'Redis 缓存', icon: Zap, tabTitle: 'Redis 工作区' },
  { id: 'es', label: 'ES / OpenSearch DSL', icon: SearchCode, tabTitle: 'ES / OpenSearch' },
  { id: 'ssh', label: 'SSH 终端与 SFTP', icon: Terminal, tabTitle: 'SSH 终端' },
  { id: 'editor', label: '文本编辑器 / 草稿本', icon: FileEdit, tabTitle: '文本编辑器' },
  { id: 'devtools', label: '开发小工具箱', icon: Wrench, tabTitle: '开发小工具箱' },
];

const BOTTOM_ITEMS: NavItem[] = [
  { id: 'tunnels', label: '跳板机与钥匙串', icon: Shield, tabTitle: '跳板机与钥匙串' },
  { id: 'audit', label: '安全审计日志', icon: History, tabTitle: '安全审计日志' },
  { id: 'roadmap', label: 'HTTP / MQ 路线', icon: Compass, tabTitle: '扩展模块路线' },
];

export const ActivityBar: React.FC<ActivityBarProps> = ({ connections = [] }) => {
  const {
    activeSection,
    setActiveSection,
    openTab,
    setActiveTab,
    tabs,
    pushToast,
    openSettingsModal,
  } = useWorkspaceStore();

  const handleSelect = (item: NavItem) => {
    setActiveSection(item.id);
    if (
      item.id === 'hub' ||
      item.id === 'editor' ||
      item.id === 'devtools' ||
      item.id === 'tunnels' ||
      item.id === 'audit' ||
      item.id === 'roadmap'
    ) {
      openTab({
        id: `tab-${item.id}`,
        title: item.tabTitle,
        kind: item.id,
      });
      return;
    }

    // For SQL / Redis / SSH icons: focus an existing matching tab first, otherwise open the first matching connection.
    const existingTab = [...tabs].reverse().find((t) => t.kind === item.id);
    if (existingTab) {
      setActiveTab(existingTab.id);
      return;
    }
    const targetType =
      item.id === 'sql'
        ? 'mysql'
        : item.id === 'redis'
          ? 'redis'
          : item.id === 'es'
            ? 'es'
            : 'ssh';
    const firstConn = connections.find((c) => c.type === targetType);
    if (firstConn) {
      openTab({
        id: `${item.id}-${firstConn.id}`,
        title: firstConn.name,
        kind: item.id,
        connectionId: firstConn.id,
      });
      return;
    }
    const typeLabel =
      item.id === 'sql'
        ? 'MySQL'
        : item.id === 'redis'
          ? 'Redis'
          : item.id === 'es'
            ? 'Elasticsearch / OpenSearch'
            : 'SSH 服务器';
    pushToast({
      kind: 'info',
      title: `当前环境暂无 ${typeLabel} 连接`,
      detail: '可在连接中心新建、切换顶栏环境，或从「跳板机与钥匙串」直接打开终端',
    });
    openTab({ id: 'tab-hub', title: '连接中心', kind: 'hub' });
  };

  const renderBtn = (item: NavItem) => {
    const Icon = item.icon;
    const active = activeSection === item.id;
    return (
      <button
        key={item.id}
        type="button"
        title={item.label}
        aria-label={item.label}
        onClick={() => handleSelect(item)}
        className={`relative flex h-9 w-9 items-center justify-center rounded-md transition-colors cursor-pointer ${
          active
            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
            : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }`}
      >
        {active && (
          <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-r bg-[var(--accent)]" />
        )}
        <Icon className="h-[18px] w-[18px]" strokeWidth={active ? 2 : 1.75} />
      </button>
    );
  };

  return (
    <aside className="flex w-12 shrink-0 flex-col items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] py-2 select-none">
      <div className="flex flex-col items-center gap-1.5">{TOP_ITEMS.map(renderBtn)}</div>
      <div className="flex flex-col items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2">
        {BOTTOM_ITEMS.map(renderBtn)}
        <button
          type="button"
          title="偏好设置"
          aria-label="偏好设置"
          onClick={openSettingsModal}
          className="relative flex h-9 w-9 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <Settings className="h-[18px] w-[18px]" strokeWidth={1.75} />
        </button>
      </div>
    </aside>
  );
};
