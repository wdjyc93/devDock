export interface DSLBlock {
  method: string;
  path: string;
  body: string;
  startLine: number; // 1-based line number of METHOD /path
  endLine: number;   // 1-based last line belonging to this block
  bodyStartLine: number;
  bodyEndLine: number;
}

const REQUEST_LINE_RE = /^\s*(GET|POST|PUT|DELETE|HEAD)\s+(\S+)(?:\s*(?:#|\/\/).*)?$/i;

function isCommentOrBlank(line: string): boolean {
  const t = line.trim();
  return t === '' || t.startsWith('#') || t.startsWith('//');
}

/**
 * Parse Kibana DevTools style multi-request DSL text into discrete blocks.
 * Each block starts with `GET|POST|PUT|DELETE|HEAD <path>` and optionally
 * includes a JSON or NDJSON body until the next request line.
 */
export function parseDSLBlocks(source: string): DSLBlock[] {
  const lines = source.split(/\r?\n/);
  const blocks: DSLBlock[] = [];
  let current: {
    method: string;
    path: string;
    startLine: number;
    rawLines: { lineNo: number; text: string }[];
  } | null = null;

  const flush = () => {
    if (!current) return;
    // Trim leading/trailing blank/comment lines from body
    const bodyEntries = [...current.rawLines];
    while (bodyEntries.length > 0 && isCommentOrBlank(bodyEntries[0].text)) {
      bodyEntries.shift();
    }
    while (bodyEntries.length > 0 && isCommentOrBlank(bodyEntries[bodyEntries.length - 1].text)) {
      bodyEntries.pop();
    }
    const body = bodyEntries.map((e) => e.text).join('\n').trim();
    const endLine =
      bodyEntries.length > 0
        ? bodyEntries[bodyEntries.length - 1].lineNo
        : current.startLine;

    blocks.push({
      method: current.method,
      path: current.path,
      body,
      startLine: current.startLine,
      endLine,
      bodyStartLine: bodyEntries[0]?.lineNo ?? current.startLine,
      bodyEndLine: endLine,
    });
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    const match = line.match(REQUEST_LINE_RE);
    if (match) {
      flush();
      current = {
        method: match[1].toUpperCase(),
        path: match[2].trim(),
        startLine: lineNo,
        rawLines: [],
      };
      continue;
    }
    if (current) {
      current.rawLines.push({ lineNo, text: line });
    }
  }
  flush();

  return blocks;
}

/** Find the DSL block containing (or immediately preceding) the given 1-based cursor line. */
export function findDSLBlockAtLine(blocks: DSLBlock[], lineNumber: number): DSLBlock | null {
  if (blocks.length === 0) return null;
  for (const b of blocks) {
    if (lineNumber >= b.startLine && lineNumber <= b.endLine) {
      return b;
    }
  }
  // If cursor is in trailing blank lines between blocks, pick the nearest preceding block
  let candidate: DSLBlock | null = null;
  for (const b of blocks) {
    if (b.startLine <= lineNumber) {
      candidate = b;
    }
  }
  return candidate || blocks[0];
}

/** Format JSON bodies across all DSL blocks cleanly (leaves NDJSON `_bulk`/`_msearch` intact). */
export function formatDSLSource(source: string): { formatted: string; changedCount: number } {
  const blocks = parseDSLBlocks(source);
  if (blocks.length === 0) {
    try {
      const parsed = JSON.parse(source);
      return { formatted: JSON.stringify(parsed, null, 2), changedCount: 1 };
    } catch {
      return { formatted: source, changedCount: 0 };
    }
  }

  const lines = source.split(/\r?\n/);
  let changedCount = 0;
  // Replace from bottom to top so line indices remain valid
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (!b.body) continue;
    const cleanPath = b.path.split('?')[0].toLowerCase();
    if (cleanPath.endsWith('/_bulk') || cleanPath.endsWith('/_msearch')) continue;
    try {
      const parsed = JSON.parse(b.body);
      const prettyLines = JSON.stringify(parsed, null, 2).split('\n');
      const deleteCount = b.bodyEndLine - b.bodyStartLine + 1;
      lines.splice(b.bodyStartLine - 1, deleteCount, ...prettyLines);
      changedCount++;
    } catch {
      // Skip unparseable block so user edits are not lost
    }
  }
  return { formatted: lines.join('\n'), changedCount };
}
