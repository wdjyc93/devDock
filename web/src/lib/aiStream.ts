import type { AIChatMessage, AIProviderId, AISchemaMemorySummary } from '@/types';

export interface AIStreamParams {
  provider: AIProviderId;
  custom_paths?: Record<string, string>;
  model?: string;
  effort?: string;
  custom_instruction?: string;
  task?: string;
  prompt: string;
  images?: Array<{ name?: string; mime_type: string; data: string }>;
  context?: string;
  connection_id?: string;
  scope?: 'current' | 'connection' | 'none';
  active_target?: string;
  workspace_root?: string;
  can_edit_doc?: boolean;
  history?: AIChatMessage[];
}

export interface AIDocEditEvent {
  mode: 'replace' | 'append';
  content: string;
}

export interface AIStreamMeta {
  provider: AIProviderId;
  name: string;
  version?: string;
  path?: string;
  memory?: AISchemaMemorySummary;
  can_query_readonly?: boolean;
  query_engine?: string;
}

export interface AIToolEvent {
  id: string;
  phase: 'running' | 'done' | 'error';
  engine?: string;
  label: string;
  summary?: string;
  duration_ms?: number;
}

export async function streamAIChat(
  params: AIStreamParams,
  callbacks: {
    onMeta?: (meta: AIStreamMeta) => void;
    onTool?: (tool: AIToolEvent) => void;
    onDocEdit?: (edit: AIDocEditEvent) => void;
    onDelta: (text: string) => void;
    onKBUpdate?: (info: { count: number; title?: string }) => void;
    onDone?: (durationMs: number) => void;
  },
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch('/api/v1/ai/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal,
  });

  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    throw new Error(payload.error || `AI 请求失败 (${res.status})`);
  }
  if (!res.body) {
    throw new Error('后端未返回流式响应');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchEvent = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    let eventName = 'message';
    const dataParts: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataParts.push(line.slice(5).trimStart());
      }
    }
    if (dataParts.length === 0) return;
    const rawJson = dataParts.join('\n');
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      // ignore non-json
    }

    if (eventName === 'meta' && callbacks.onMeta) {
      callbacks.onMeta(parsed as unknown as AIStreamMeta);
    } else if (eventName === 'tool' && callbacks.onTool) {
      callbacks.onTool(parsed as unknown as AIToolEvent);
    } else if (eventName === 'doc_edit' && callbacks.onDocEdit) {
      const mode = parsed.mode === 'append' ? 'append' : 'replace';
      const content = typeof parsed.content === 'string' ? parsed.content : '';
      if (content) callbacks.onDocEdit({ mode, content });
    } else if (eventName === 'delta') {
      const text = typeof parsed.text === 'string' ? parsed.text : '';
      if (text) callbacks.onDelta(text);
    } else if (eventName === 'error') {
      throw new Error(typeof parsed.message === 'string' ? parsed.message : 'AI CLI 执行异常');
    } else if (eventName === 'kb_update' && callbacks.onKBUpdate) {
      callbacks.onKBUpdate({
        count: typeof parsed.count === 'number' ? parsed.count : 0,
        title: typeof parsed.title === 'string' ? parsed.title : undefined,
      });
    } else if (eventName === 'done' && callbacks.onDone) {
      callbacks.onDone(typeof parsed.duration_ms === 'number' ? parsed.duration_ms : 0);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const block = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      if (block.trim()) dispatchEvent(block);
      sepIdx = buffer.indexOf('\n\n');
    }
  }
  if (buffer.trim()) {
    dispatchEvent(buffer);
  }
}

export interface MarkdownSegment {
  kind: 'text' | 'code';
  lang?: string;
  content: string;
}

/** Split markdown text into prose and fenced code segments for clean action buttons. */
export function splitMarkdownSegments(md: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(md)) !== null) {
    if (match.index > lastIdx) {
      const text = md.slice(lastIdx, match.index).trim();
      if (text) segments.push({ kind: 'text', content: text });
    }
    segments.push({
      kind: 'code',
      lang: match[1] || 'text',
      content: match[2].trimEnd(),
    });
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < md.length) {
    const tail = md.slice(lastIdx).trim();
    if (tail) segments.push({ kind: 'text', content: tail });
  }
  return segments;
}

export function extractFirstCodeBlock(md: string): string | null {
  const segs = splitMarkdownSegments(md);
  const code = segs.find((s) => s.kind === 'code' && s.content.trim());
  return code ? code.content.trim() : null;
}
