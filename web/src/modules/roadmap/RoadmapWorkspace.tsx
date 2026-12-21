import React from 'react';
import { Globe, MessageSquare, SearchCode, Terminal } from 'lucide-react';

const UPCOMING = [
  {
    phase: '已上线 (v0.2.0)',
    name: 'Elasticsearch & OpenSearch DSL 工作区',
    icon: SearchCode,
    desc: '索引/分片健康一览、Kibana DevTools 风格多段 DSL 编辑器、Mapping 字段补全与 JSON/表格切换视图，自动复用已有 SSH 跳板机隧道池与只读护栏。',
  },
  {
    phase: '已上线 (v0.1.7)',
    name: 'SSH 终端（xterm.js）与 SFTP 文件管理',
    icon: Terminal,
    desc: '基于 WebSocket 双向 PTY 流的原生级终端体验，已支持快捷命令片段、SFTP 拖拽上传下载、目录管理、在线文本编辑与安全护栏。',
  },
  {
    phase: '已上线 (v0.2.9)',
    name: 'HTTP / API 调试器（免 CORS）',
    icon: Globe,
    desc: '通过 Go 后端代理发送请求，无缝引用当前顶栏环境的 {{base_url}} / {{token}} 变量，支持 cURL 一键导入导出、接口收藏、调用历史与只读护栏。',
  },
  {
    phase: 'Phase 3',
    name: 'Kafka & RabbitMQ 消息队列工作区',
    icon: MessageSquare,
    desc: 'Kafka Topic/Partition/Consumer Group Lag 监控与消息预览生产；RabbitMQ Exchange/Queue 拓扑与安全 Peek。',
  },
];

export const RoadmapWorkspace: React.FC = () => {
  return (
    <div className="h-full overflow-auto bg-[var(--bg-canvas)] p-6">
      <div className="mx-auto max-w-4xl space-y-4">
        <div>
          <h1 className="text-base font-semibold">扩展模块路线（底座接口已就绪）</h1>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Phase 1 已完成微内核外壳、环境只读护栏、AES-256 凭证库、SSH 跳板机隧道池、SQL、Redis 与 12 合一开发小工具箱。以下模块将按既定架构直接插装接入：
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {UPCOMING.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.name}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Icon className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {item.name}
                    </span>
                  </div>
                  <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--text-muted)]">
                    {item.phase}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{item.desc}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
