import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Database,
  FileEdit,
  Globe,
  Inbox,
  Lock,
  MessageSquare,
  Plus,
  Search,
  SearchCode,
  Sparkles,
  Terminal,
  Wrench,
  Zap,
} from 'lucide-react';
import type { Connection, Environment } from '@/types';
import { formatShortcut } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';
import { DEVTOOLS_CATALOG } from '@/modules/devtools/catalog';

interface CommandPaletteProps {
  connections: Connection[];
  environments: Environment[];
  activeEnv?: Environment;
  onToggleReadOnly: (env: Environment) => void;
}

interface CommandItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  badge?: string;
  icon: 'sql' | 'redis' | 'es' | 'kafka' | 'rabbitmq' | 'ssh' | 'http' | 'editor' | 'diary' | 'tool' | 'env' | 'ai' | 'action';
  run: (split: boolean) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  connections,
  environments,
  activeEnv,
  onToggleReadOnly,
}) => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    openTab,
    setActiveEnv,
    setActiveProject,
    toggleTheme,
    openNewConnectionModal,
    openAIDrawer,
    openQuickMomentModal,
    sendToDevTool,
  } = useWorkspaceStore();

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const moveSelection = (nextIdx: number) => {
    setSelectedIdx(nextIdx);
    itemRefs.current[nextIdx]?.scrollIntoView({ block: 'nearest' });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
      } else if (e.key === 'Escape' && commandPaletteOpen) {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [commandPaletteOpen]);

  const envMap = useMemo(() => {
    const m = new Map<string, Environment>();
    environments.forEach((e) => m.set(e.id, e));
    return m;
  }, [environments]);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];

    // Connections across all environments
    connections.forEach((c) => {
      const env = envMap.get(c.env_id);
      const kind =
        c.type === 'redis'
          ? 'redis'
          : c.type === 'es'
            ? 'es'
            : c.type === 'kafka'
              ? 'kafka'
              : c.type === 'rabbitmq'
                ? 'rabbitmq'
                : c.type === 'ssh'
                  ? 'ssh'
                  : 'sql';
      list.push({
        id: `conn-${c.id}`,
        group: '数据源连接',
        title: c.name,
        subtitle: `${c.type.toUpperCase()} · ${c.config.host || '127.0.0.1'}`,
        badge: env?.name,
        icon: kind,
        run: (split) => {
          if (env) {
            setActiveProject(env.project_id);
            setActiveEnv(env.id);
          }
          openTab(
            {
              id: `${kind}-${c.id}`,
              title: c.name,
              kind,
              connectionId: c.id,
            },
            split
          );
        },
      });
    });

    // DevTools
    DEVTOOLS_CATALOG.forEach((tool) => {
      list.push({
        id: `tool-${tool.id}`,
        group: '开发小工具箱',
        title: tool.name,
        subtitle: tool.description,
        badge: tool.category,
        icon: 'tool',
        run: (split) => sendToDevTool(tool.id, '', split),
      });
    });

    // Environments
    environments.forEach((env) => {
      list.push({
        id: `env-${env.id}`,
        group: '切换环境',
        title: `切换到 ${env.name}`,
        subtitle: env.read_only_default ? '默认只读保护' : '读写模式',
        badge: env.level.toUpperCase(),
        icon: 'env',
        run: () => {
          setActiveProject(env.project_id);
          setActiveEnv(env.id);
        },
      });
    });

    // Quick workspace actions
    list.push(
      {
        id: 'act-ai',
        group: '快捷操作',
        title: `打开 AI 助手 (本机 CLI · ${formatShortcut('J')})`,
        subtitle: '默认 Antigravity CLI (agy)，支持生成 SQL / DSL / 排障',
        icon: 'ai',
        run: () => openAIDrawer(),
      },
      {
        id: 'act-new-conn',
        group: '快捷操作',
        title: '新建数据源连接',
        subtitle: '配置 MySQL / Redis / SSH',
        icon: 'action',
        run: () => openNewConnectionModal(null),
      },
      {
        id: 'act-http',
        group: '快捷操作',
        title: '打开 HTTP / API 调试器 (免 CORS)',
        subtitle: 'Go 后端代理发送请求，支持 {{base_url}}/{{token}} 与 cURL 导入导出',
        icon: 'http',
        run: (split) => openTab({ id: 'tab-http', title: 'HTTP / API 调试', kind: 'http' }, split),
      },
      {
        id: 'act-editor',
        group: '快捷操作',
        title: '打开文本编辑器 / 草稿本',
        subtitle: '多标签笔记、代码高亮、Markdown 预览与本地文件打开导出',
        icon: 'editor',
        run: (split) => openTab({ id: 'tab-editor', title: '文本编辑器', kind: 'editor' }, split),
      },
      {
        id: 'act-diary',
        group: '快捷操作',
        title: '打开今日日记本',
        subtitle: '每日开发日志、闪念时间轴、月历热力图、周报与私密加密锁',
        icon: 'diary',
        run: (split) => openTab({ id: 'tab-diary', title: '日记本', kind: 'diary' }, split),
      },
      {
        id: 'act-quick-moment',
        group: '快捷操作',
        title: '快速记一笔闪念（追加到今日日记）',
        subtitle: '不打断当前 SQL / SSH / HTTP 调试，随手记录时间戳备忘',
        icon: 'diary',
        run: () => openQuickMomentModal(),
      },
      {
        id: 'act-audit',
        group: '快捷操作',
        title: '查看安全审计日志',
        subtitle: '检查最近执行的 SQL 与 Redis 操作记录',
        icon: 'action',
        run: (split) => openTab({ id: 'tab-audit', title: '安全审计日志', kind: 'audit' }, split),
      },
      {
        id: 'act-theme',
        group: '快捷操作',
        title: '切换暗色 / 浅色主题',
        icon: 'action',
        run: () => toggleTheme(),
      }
    );

    if (activeEnv) {
      list.push({
        id: 'act-ro',
        group: '快捷操作',
        title: activeEnv.read_only_default ? '解除当前环境只读锁' : '锁定当前环境为只读模式',
        subtitle: activeEnv.name,
        icon: 'action',
        run: () => onToggleReadOnly(activeEnv),
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list.slice(0, 18);
    return list
      .filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          (item.subtitle || '').toLowerCase().includes(q) ||
          (item.badge || '').toLowerCase().includes(q) ||
          item.group.toLowerCase().includes(q)
      )
      .slice(0, 20);
  }, [
    connections,
    environments,
    envMap,
    activeEnv,
    query,
    openTab,
    setActiveEnv,
    setActiveProject,
    toggleTheme,
    openNewConnectionModal,
    openAIDrawer,
    openQuickMomentModal,
    sendToDevTool,
    onToggleReadOnly,
  ]);

  if (!commandPaletteOpen) return null;

  const execute = (item: CommandItem, split: boolean) => {
    setCommandPaletteOpen(false);
    item.run(split);
  };

  const renderIcon = (kind: CommandItem['icon']) => {
    switch (kind) {
      case 'sql':
        return <Database className="h-4 w-4 text-[var(--ds-mysql)]" strokeWidth={1.8} />;
      case 'redis':
        return <Zap className="h-4 w-4 text-[var(--ds-redis)]" strokeWidth={1.8} />;
      case 'es':
        return <SearchCode className="h-4 w-4 text-[var(--ds-es)]" strokeWidth={1.8} />;
      case 'kafka':
        return <MessageSquare className="h-4 w-4 text-[var(--ds-kafka)]" strokeWidth={1.8} />;
      case 'rabbitmq':
        return <Inbox className="h-4 w-4 text-[var(--ds-rabbitmq)]" strokeWidth={1.8} />;
      case 'ssh':
        return <Terminal className="h-4 w-4 text-[var(--ds-ssh)]" strokeWidth={1.8} />;
      case 'http':
        return <Globe className="h-4 w-4 text-[var(--ds-http)]" strokeWidth={1.8} />;
      case 'editor':
        return <FileEdit className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.8} />;
      case 'diary':
        return <BookOpen className="h-4 w-4 text-[var(--ds-diary)]" strokeWidth={1.8} />;
      case 'tool':
        return <Wrench className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.8} />;
      case 'env':
        return <Lock className="h-4 w-4 text-[var(--warning)]" strokeWidth={1.8} />;
      case 'ai':
        return <Sparkles className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.8} />;
      default:
        return <Plus className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.8} />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 backdrop-blur-[4px] pt-[12vh] px-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="devdock-glass devdock-pop w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-strong)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--accent)] shrink-0" strokeWidth={2} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                moveSelection(Math.min(selectedIdx + 1, Math.max(items.length - 1, 0)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                moveSelection(Math.max(selectedIdx - 1, 0));
              } else if (e.key === 'Enter' && items[selectedIdx]) {
                e.preventDefault();
                execute(items[selectedIdx], e.shiftKey);
              }
            }}
            placeholder="输入连接名、小工具名、环境名或操作..."
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          <span className="shrink-0 font-mono-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
            {items.length} 项
          </span>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-1.5 py-0.5 font-mono-code text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            ESC
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              没有匹配的结果
            </div>
          ) : (
            items.map((item, idx) => {
              const selected = idx === selectedIdx;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={(e) => execute(item, e.shiftKey)}
                  className={`relative flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${
                    selected
                      ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--text-primary)] shadow-[inset_0_1px_0_var(--specular-edge)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-1 top-1/2 h-4 w-[2.5px] -translate-y-1/2 rounded-full bg-[var(--accent)]"
                      style={{ boxShadow: '0 0 8px var(--accent-glow)' }}
                    />
                  )}
                  <div className="flex items-center gap-2.5 min-w-0 pl-1">
                    {renderIcon(item.icon)}
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                        {item.title}
                      </div>
                      {item.subtitle && (
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 pl-2">
                    {item.badge && (
                      <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                        {item.badge}
                      </span>
                    )}
                    <span className="text-[11px] text-[var(--text-muted)]">{item.group}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-shell)]/65 px-4 py-2 font-mono-code text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>↵ 打开</span>
            <span>ESC 关闭</span>
          </div>
          <span>DevDock 全局指令</span>
        </div>
      </div>
    </div>
  );
};
