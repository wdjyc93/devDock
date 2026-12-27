import React, { useMemo } from 'react';

function isSafeImageSrc(raw: string): boolean {
  const s = raw.trim();
  return (
    s.startsWith('/api/v1/') ||
    s.startsWith('https://') ||
    s.startsWith('http://') ||
    s.startsWith('data:image/')
  );
}

function isSafeLinkHref(raw: string): boolean {
  const s = raw.trim().toLowerCase();
  return s.startsWith('https://') || s.startsWith('http://') || s.startsWith('mailto:') || s.startsWith('#');
}

export function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const re = /(!\[[^\]]*\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const seg = match[0];
    if (seg.startsWith('![')) {
      const m = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(seg);
      if (m && isSafeImageSrc(m[2])) {
        tokens.push(
          <img
            key={keyIdx++}
            src={m[2].trim()}
            alt={m[1] || '图片'}
            loading="lazy"
            className="my-2 max-h-96 max-w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] object-contain"
          />
        );
      } else {
        tokens.push(seg);
      }
    } else if (seg.startsWith('`') && seg.endsWith('`')) {
      tokens.push(
        <code
          key={keyIdx++}
          className="rounded bg-[var(--bg-panel)] px-1 py-0.5 font-mono-code text-[0.9em] text-[var(--accent)]"
        >
          {seg.slice(1, -1)}
        </code>
      );
    } else if (seg.startsWith('**') && seg.endsWith('**')) {
      tokens.push(
        <strong key={keyIdx++} className="font-semibold text-[var(--text-primary)]">
          {seg.slice(2, -2)}
        </strong>
      );
    } else if (seg.startsWith('~~') && seg.endsWith('~~')) {
      tokens.push(
        <del key={keyIdx++} className="opacity-65 line-through">
          {seg.slice(2, -2)}
        </del>
      );
    } else if (seg.startsWith('*') && seg.endsWith('*')) {
      tokens.push(
        <em key={keyIdx++} className="italic">
          {seg.slice(1, -1)}
        </em>
      );
    } else if (seg.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(seg);
      if (m && isSafeLinkHref(m[2])) {
        tokens.push(
          <a
            key={keyIdx++}
            href={m[2].trim()}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--accent)] underline hover:opacity-80"
          >
            {m[1]}
          </a>
        );
      } else {
        tokens.push(seg);
      }
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function splitTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isMarkdownTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx].trim();
  return header.includes('|') && isMarkdownTableSeparator(lines[idx + 1]);
}

export interface MarkdownPreviewProps {
  content: string;
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
  onToggleTodoLine?: (lineIndex: number, nextChecked: boolean) => void;
  emptyPlaceholder?: string;
  className?: string;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = React.memo(
  ({
    content,
    scrollRef,
    onScroll,
    onToggleTodoLine,
    emptyPlaceholder = '左侧输入 Markdown 内容，此处实时预览渲染效果',
    className = 'h-full overflow-y-auto p-5',
  }) => {
    const blocks = useMemo(() => {
      const lines = content.replace(/\r\n/g, '\n').split('\n');
      const out: React.ReactNode[] = [];
      let i = 0;
      let key = 0;

      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
          i++;
          continue;
        }

        // Fenced code block
        if (trimmed.startsWith('```')) {
          const startLine = i + 1;
          const lang = trimmed.slice(3).trim();
          const codeLines: string[] = [];
          i++;
          while (i < lines.length && !lines[i].trim().startsWith('```')) {
            codeLines.push(lines[i]);
            i++;
          }
          const endLine = i < lines.length ? i + 1 : lines.length;
          if (i < lines.length) i++;
          out.push(
            <div
              key={key++}
              data-line-start={startLine}
              data-line-end={endLine}
              className="my-2 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
            >
              {lang && (
                <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1 font-mono-code text-[11px] text-[var(--text-muted)]">
                  {lang}
                </div>
              )}
              <pre className="overflow-x-auto p-3 font-mono-code text-xs leading-relaxed text-[var(--text-primary)]">
                {codeLines.join('\n')}
              </pre>
            </div>
          );
          continue;
        }

        // Horizontal rule
        if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
          out.push(
            <hr
              key={key++}
              data-line-start={i + 1}
              data-line-end={i + 1}
              className="my-3 border-[var(--border-subtle)]"
            />
          );
          i++;
          continue;
        }

        // Headings
        const hMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
        if (hMatch) {
          const level = hMatch[1].length;
          const sizes = ['text-lg', 'text-base', 'text-sm', 'text-xs', 'text-xs', 'text-xs'];
          out.push(
            <div
              key={key++}
              data-line-start={i + 1}
              data-line-end={i + 1}
              className={`mt-3 mb-1.5 font-semibold text-[var(--text-primary)] ${sizes[level - 1]}`}
            >
              {renderInlineMarkdown(hMatch[2])}
            </div>
          );
          i++;
          continue;
        }

        // Standalone image line
        const imgLineMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(trimmed);
        if (imgLineMatch && isSafeImageSrc(imgLineMatch[2])) {
          out.push(
            <figure
              key={key++}
              data-line-start={i + 1}
              data-line-end={i + 1}
              className="my-2.5"
            >
              <img
                src={imgLineMatch[2].trim()}
                alt={imgLineMatch[1] || '图片'}
                loading="lazy"
                className="max-h-[420px] max-w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] object-contain shadow-xs"
              />
              {imgLineMatch[1] && (
                <figcaption className="mt-1 text-[11px] text-[var(--text-muted)]">
                  {imgLineMatch[1]}
                </figcaption>
              )}
            </figure>
          );
          i++;
          continue;
        }

        // GFM Table
        if (isMarkdownTableStart(lines, i)) {
          const headerLine = i + 1;
          const headers = splitTableRow(lines[i]);
          i += 2;
          const rows: { lineNum: number; cells: string[] }[] = [];
          while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
            rows.push({ lineNum: i + 1, cells: splitTableRow(lines[i]) });
            i++;
          }
          out.push(
            <div
              key={key++}
              className="my-2 overflow-x-auto rounded-lg border border-[var(--border-subtle)]"
            >
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                  <tr data-line-start={headerLine} data-line-end={headerLine + 1}>
                    {headers.map((h, idx) => (
                      <th
                        key={idx}
                        className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-semibold"
                      >
                        {renderInlineMarkdown(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
                  {rows.map((row) => (
                    <tr
                      key={row.lineNum}
                      data-line-start={row.lineNum}
                      data-line-end={row.lineNum}
                      className="hover:bg-[var(--bg-panel)]/40"
                    >
                      {headers.map((_, idx) => (
                        <td key={idx} className="px-3 py-1.5 align-top">
                          {renderInlineMarkdown(row.cells[idx] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
          continue;
        }

        // Blockquote
        if (trimmed.startsWith('>')) {
          const quoteLines: { lineNum: number; text: string }[] = [];
          while (i < lines.length && lines[i].trim().startsWith('>')) {
            quoteLines.push({
              lineNum: i + 1,
              text: lines[i].trim().replace(/^>\s?/, ''),
            });
            i++;
          }
          out.push(
            <blockquote
              key={key++}
              className="my-2 rounded-r-lg border-l-2 border-[var(--accent)] bg-[var(--bg-panel)]/60 py-1.5 pl-3 pr-2 text-xs text-[var(--text-secondary)]"
            >
              {quoteLines.map((ql) => (
                <div
                  key={ql.lineNum}
                  data-line-start={ql.lineNum}
                  data-line-end={ql.lineNum}
                >
                  {ql.text ? renderInlineMarkdown(ql.text) : <br />}
                </div>
              ))}
            </blockquote>
          );
          continue;
        }

        // Unordered list (including interactive GitHub-style task list items `- [ ]` / `- [x]`)
        if (/^[-*+]\s+/.test(trimmed)) {
          const items: {
            lineIdx: number;
            lineNum: number;
            text: string;
            isTodo: boolean;
            checked: boolean;
          }[] = [];
          while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
            const rawItem = lines[i].trim().replace(/^[-*+]\s+/, '');
            const todoMatch = /^\[([ xX])\]\s*(.*)$/.exec(rawItem);
            if (todoMatch) {
              items.push({
                lineIdx: i,
                lineNum: i + 1,
                text: todoMatch[2],
                isTodo: true,
                checked: todoMatch[1].toLowerCase() === 'x',
              });
            } else {
              items.push({
                lineIdx: i,
                lineNum: i + 1,
                text: rawItem,
                isTodo: false,
                checked: false,
              });
            }
            i++;
          }
          const hasAnyTodo = items.some((it) => it.isTodo);
          out.push(
            <ul
              key={key++}
              className={`my-1.5 space-y-1 text-xs text-[var(--text-secondary)] ${
                hasAnyTodo ? 'list-none pl-1' : 'list-disc pl-5'
              }`}
            >
              {items.map((it) =>
                it.isTodo ? (
                  <li
                    key={it.lineNum}
                    data-line-start={it.lineNum}
                    data-line-end={it.lineNum}
                    className="flex items-start gap-2 leading-relaxed"
                  >
                    <input
                      type="checkbox"
                      checked={it.checked}
                      disabled={!onToggleTodoLine}
                      onChange={(e) => onToggleTodoLine?.(it.lineIdx, e.target.checked)}
                      className={`mt-[3px] h-3.5 w-3.5 shrink-0 rounded accent-[var(--accent)] ${
                        onToggleTodoLine ? 'cursor-pointer' : 'cursor-default opacity-80'
                      }`}
                    />
                    <span className={it.checked ? 'line-through opacity-55' : 'text-[var(--text-primary)]'}>
                      {renderInlineMarkdown(it.text)}
                    </span>
                  </li>
                ) : (
                  <li
                    key={it.lineNum}
                    data-line-start={it.lineNum}
                    data-line-end={it.lineNum}
                    className={hasAnyTodo ? 'ml-4 list-disc' : undefined}
                  >
                    {renderInlineMarkdown(it.text)}
                  </li>
                )
              )}
            </ul>
          );
          continue;
        }

        // Ordered list
        if (/^\d+\.\s+/.test(trimmed)) {
          const items: { lineNum: number; text: string }[] = [];
          while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
            items.push({
              lineNum: i + 1,
              text: lines[i].trim().replace(/^\d+\.\s+/, ''),
            });
            i++;
          }
          out.push(
            <ol key={key++} className="my-1.5 list-decimal space-y-1 pl-5 text-xs text-[var(--text-secondary)]">
              {items.map((it) => (
                <li key={it.lineNum} data-line-start={it.lineNum} data-line-end={it.lineNum}>
                  {renderInlineMarkdown(it.text)}
                </li>
              ))}
            </ol>
          );
          continue;
        }

        // Paragraph
        const startLine = i + 1;
        const paraLines: string[] = [line];
        i++;
        while (
          i < lines.length &&
          lines[i].trim() !== '' &&
          !lines[i].trim().startsWith('#') &&
          !lines[i].trim().startsWith('```') &&
          !lines[i].trim().startsWith('>') &&
          !/^(-{3,}|\*{3,})$/.test(lines[i].trim()) &&
          !/^[-*+]\s+/.test(lines[i].trim()) &&
          !/^\d+\.\s+/.test(lines[i].trim()) &&
          !isMarkdownTableStart(lines, i)
        ) {
          paraLines.push(lines[i]);
          i++;
        }
        const endLine = i;
        out.push(
          <p
            key={key++}
            data-line-start={startLine}
            data-line-end={endLine}
            className="my-1.5 text-xs leading-relaxed text-[var(--text-secondary)]"
          >
            {renderInlineMarkdown(paraLines.join(' '))}
          </p>
        );
      }
      return out;
    }, [content, onToggleTodoLine]);

    if (!content.trim()) {
      return (
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="flex h-full items-center justify-center overflow-y-auto px-6 text-center text-xs text-[var(--text-muted)]"
        >
          {emptyPlaceholder}
        </div>
      );
    }
    return (
      <div ref={scrollRef} onScroll={onScroll} className={className}>
        {blocks}
      </div>
    );
  }
);

MarkdownPreview.displayName = 'MarkdownPreview';
