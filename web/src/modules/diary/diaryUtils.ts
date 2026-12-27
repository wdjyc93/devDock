export interface MoodOption {
  id: string;
  emoji: string;
  label: string;
}

export const MOOD_OPTIONS: MoodOption[] = [
  { id: 'great', emoji: '✨', label: '充实' },
  { id: 'happy', emoji: '🚀', label: '高效' },
  { id: 'calm', emoji: '🌙', label: '平静' },
  { id: 'thinking', emoji: '💡', label: '思考' },
  { id: 'tired', emoji: '☕', label: '疲惫' },
  { id: 'low', emoji: '🌧', label: '低落' },
];

export function getMoodOption(id?: string): MoodOption | undefined {
  if (!id) return undefined;
  return MOOD_OPTIONS.find((m) => m.id === id);
}

export function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getTodayDateStr(): string {
  return formatLocalDate(new Date());
}

export function getISOWeekKey(date: Date = new Date()): string {
  const tmp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function formatChineseDatePill(scopeType: string, scopeKey: string): string {
  if (scopeType === 'weekly') {
    return `${scopeKey} · 周报复盘`;
  }
  if (scopeType === 'monthly') {
    return `${scopeKey} · 月度复盘`;
  }
  const parts = scopeKey.split('-').map(Number);
  if (parts.length === 3 && !parts.some(Number.isNaN)) {
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    return `${scopeKey} · ${WEEKDAYS_ZH[dt.getDay()]}`;
  }
  return scopeKey;
}

export function formatShortDayBadge(scopeType: string, scopeKey: string): string {
  if (scopeType === 'weekly') {
    const parts = scopeKey.split('-');
    return `${parts[1] || scopeKey} 周报`;
  }
  if (scopeType === 'monthly') {
    return `${scopeKey} 月报`;
  }
  const parts = scopeKey.split('-').map(Number);
  if (parts.length === 3 && !parts.some(Number.isNaN)) {
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    return `${String(parts[2]).padStart(2, '0')} ${WEEKDAYS_ZH[dt.getDay()]}`;
  }
  return scopeKey;
}

export function formatTimeHHMM(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function countDiaryWords(content: string): number {
  const cjk = (content.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const nonCjk = content
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => /[a-zA-Z0-9]/.test(w)).length;
  return cjk + nonCjk;
}

export function countMarkdownTodos(content: string): { total: number; done: number } {
  let total = 0;
  let done = 0;
  for (const line of content.split('\n')) {
    const m = /^\s*[-*+]\s+\[([ xX])\]\s+/.exec(line);
    if (m) {
      total++;
      if (m[1].toLowerCase() === 'x') done++;
    }
  }
  return { total, done };
}

export function toggleTodoLineInMarkdown(
  content: string,
  lineIndex: number,
  nextChecked: boolean
): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return content;
  lines[lineIndex] = nextChecked
    ? lines[lineIndex].replace(/^(\s*[-*+]\s+)\[ \]/, '$1[x]')
    : lines[lineIndex].replace(/^(\s*[-*+]\s+)\[[xX]\]/, '$1[ ]');
  return lines.join('\n');
}

export interface MonthCell {
  date: string | null; // YYYY-MM-DD or null for leading blank
  day: number;
}

export function buildMonthGrid(year: number, month: number): MonthCell[] {
  const first = new Date(year, month - 1, 1);
  // Monday = 0 ... Sunday = 6
  const leadBlanks = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const cells: MonthCell[] = [];
  for (let i = 0; i < leadBlanks; i++) {
    cells.push({ date: null, day: 0 });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const mm = String(month).padStart(2, '0');
    const dd = String(d).padStart(2, '0');
    cells.push({ date: `${year}-${mm}-${dd}`, day: d });
  }
  return cells;
}

export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}
