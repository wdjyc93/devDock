import React from 'react';
import {
  BookOpen,
  Database,
  FileEdit,
  Globe,
  History,
  LayoutGrid,
  MessageSquare,
  SearchCode,
  Settings,
  Terminal,
  Wrench,
  Zap,
} from 'lucide-react';
import type { Connection, PrimarySection } from '@/types';
import { useWorkspaceStore, type ConfigurableNavItemId } from '@/stores/workspace';

interface ActivityBarProps {
  connections?: Connection[];
}

interface NavItem {
  id: PrimarySection;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  iconColorClass?: string;
  tabTitle: string;
}

const TOP_ITEMS: NavItem[] = [
  { id: 'hub', label: '连接中心', shortLabel: '中心', icon: LayoutGrid, iconColorClass: 'text-sky-400', tabTitle: '连接中心' },
  { id: 'sql', label: '数据库 (SQL)', shortLabel: 'SQL', icon: Database, iconColorClass: 'text-blue-400', tabTitle: '数据库工作区' },
  { id: 'redis', label: 'Redis 缓存', shortLabel: 'Redis', icon: Zap, iconColorClass: 'text-orange-400', tabTitle: 'Redis 工作区' },
  { id: 'es', label: 'ES / OpenSearch DSL', shortLabel: 'ES', icon: SearchCode, iconColorClass: 'text-teal-400', tabTitle: 'ES / OpenSearch' },
  { id: 'mq', label: 'Kafka / RabbitMQ', shortLabel: 'MQ', icon: MessageSquare, iconColorClass: 'text-amber-400', tabTitle: '消息队列 (MQ)' },
  { id: 'ssh', label: 'SSH 终端与 SFTP', shortLabel: 'SSH', icon: Terminal, iconColorClass: 'text-emerald-400', tabTitle: 'SSH 终端' },
  { id: 'http', label: 'HTTP / API 调试器', shortLabel: 'API', icon: Globe, iconColorClass: 'text-violet-400', tabTitle: 'HTTP / API 调试' },
  { id: 'editor', label: '文本编辑器 / 草稿本', shortLabel: '文本', icon: FileEdit, iconColorClass: 'text-sky-300', tabTitle: '文本编辑器' },
  { id: 'diary', label: '日记本 / 工作手记', shortLabel: '日记', icon: BookOpen, iconColorClass: 'text-pink-400', tabTitle: '日记本' },
  { id: 'devtools', label: '开发小工具箱', shortLabel: '工具', icon: Wrench, iconColorClass: 'text-slate-300', tabTitle: '开发小工具箱' },
];

const BOTTOM_ITEMS: NavItem[] = [
  { id: 'audit', label: '安全审计日志', shortLabel: '审计', icon: History, tabTitle: '安全审计日志' },
];

export const ActivityBar: React.FC<ActivityBarProps> = ({ connections = [] }) => {
  const {
    activeSection,
    setActiveSection,
    openTab,
    setActiveTab,
    tabs,
    settings,
    openSettingsModal,
  } = useWorkspaceStore();

  const hiddenNavSet = new Set<ConfigurableNavItemId>(settings.hiddenNavItems || []);
  const visibleTopItems = TOP_ITEMS.filter(
    (item) => item.id === 'hub' || !hiddenNavSet.has(item.id as ConfigurableNavItemId)
  );
  const visibleBottomItems = BOTTOM_ITEMS.filter(
    (item) => !hiddenNavSet.has(item.id as ConfigurableNavItemId)
  );

  const handleSelect = (item: NavItem) => {
    setActiveSection(item.id);
    if (
      item.id === 'hub' ||
      item.id === 'http' ||
      item.id === 'editor' ||
      item.id === 'diary' ||
      item.id === 'devtools' ||
      item.id === 'audit'
    ) {
      openTab({
        id: `tab-${item.id}`,
        title: item.tabTitle,
        kind: item.id,
      });
      return;
    }

    // For SQL / Redis / ES / MQ / SSH icons: focus an existing matching tab first, otherwise open the first matching connection.
    const existingTab = [...tabs]
      .reverse()
      .find((t) => (item.id === 'mq' ? t.kind === 'kafka' || t.kind === 'rabbitmq' : t.kind === item.id));
    if (existingTab) {
      setActiveTab(existingTab.id);
      return;
    }
    if (item.id === 'mq') {
      const mqConn = connections.find((c) => c.type === 'kafka' || c.type === 'rabbitmq');
      if (mqConn) {
        const mqKind = mqConn.type === 'rabbitmq' ? 'rabbitmq' : 'kafka';
        openTab({
          id: `${mqKind}-${mqConn.id}`,
          title: mqConn.name,
          kind: mqKind,
          connectionId: mqConn.id,
        });
      }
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
    }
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
        aria-current={active ? 'page' : undefined}
        onClick={() => handleSelect(item)}
        className={`group relative flex w-full flex-col items-center justify-center gap-0.5 rounded-xl border py-1.5 transition-all cursor-pointer ${
          active
            ? 'border-[var(--chrome-pill-border)] bg-[var(--chrome-pill-bg)] text-[var(--chrome-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
            : 'border-transparent text-[var(--chrome-text-muted)] hover:bg-[var(--chrome-hover)] hover:text-[var(--chrome-text)]'
        }`}
      >
        {/* Glowing optical active rail beam */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -left-[6px] top-1/2 -translate-y-1/2 w-[3px] rounded-full bg-[var(--accent)] transition-all duration-200 ${
            active ? 'h-5 opacity-100' : 'h-0 opacity-0 group-hover:h-2.5 group-hover:opacity-40'
          }`}
          style={active ? { boxShadow: '0 0 10px var(--accent-glow)' } : undefined}
        />
        <Icon
          className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
            active ? `${item.iconColorClass || 'text-[var(--accent)]'} scale-[1.04]` : item.iconColorClass || ''
          }`}
          strokeWidth={active ? 2.1 : 1.8}
        />
        <span
          className={`text-[11px] leading-tight tracking-tight ${
            active ? 'font-semibold text-[var(--chrome-text)]' : 'font-medium'
          }`}
        >
          {item.shortLabel}
        </span>
      </button>
    );
  };

  return (
    <aside className="flex w-16 shrink-0 flex-col items-center justify-between border-r border-[var(--chrome-border)] bg-[var(--chrome-bg)] px-1.5 py-2 overflow-y-auto select-none">
      <div className="flex w-full flex-col items-center gap-1">{visibleTopItems.map(renderBtn)}</div>
      <div className="mt-2 flex w-full flex-col items-center gap-1 border-t border-[var(--chrome-border)] pt-2">
        {visibleBottomItems.map(renderBtn)}
        <button
          type="button"
          title="偏好设置"
          aria-label="偏好设置"
          onClick={openSettingsModal}
          className="flex w-full flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[var(--chrome-text-muted)] transition-colors hover:bg-[var(--chrome-hover)] hover:text-[var(--chrome-text)] cursor-pointer"
        >
          <Settings className="h-4 w-4 shrink-0" strokeWidth={1.8} />
          <span className="text-[11px] leading-tight font-medium">设置</span>
        </button>
      </div>
    </aside>
  );
};
