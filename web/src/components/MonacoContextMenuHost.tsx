import React, { useEffect, useRef, useState } from 'react';
import {
  Clipboard,
  Copy,
  Replace,
  Scissors,
  Search,
  Sparkles,
  TextSelect,
  Wand2,
  Play,
  Zap,
} from 'lucide-react';
import {
  DEVDOCK_MONACO_CONTEXT_EVENT,
  type MonacoContextMenuDetail,
  type MonacoExtraMenuItem,
} from '@/lib/monaco';
import { formatShortcut } from '@/lib/platform';

const MENU_WIDTH = 228;

function renderExtraIcon(icon?: MonacoExtraMenuItem['icon']) {
  switch (icon) {
    case 'play':
      return <Play className="h-3.5 w-3.5 text-[var(--accent)] fill-current shrink-0" />;
    case 'explain':
      return <Zap className="h-3.5 w-3.5 text-[var(--warning)] shrink-0" />;
    case 'format':
      return <Wand2 className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />;
    case 'ai':
      return <Sparkles className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />;
    default:
      return null;
  }
}

export const MonacoContextMenuHost: React.FC = () => {
  const [menu, setMenu] = useState<MonacoContextMenuDetail | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<MonacoContextMenuDetail>).detail;
      if (!detail) return;
      const estimatedHeight = 260 + detail.extraItems.length * 32;
      const x = Math.max(8, Math.min(detail.x, window.innerWidth - MENU_WIDTH - 8));
      const y = Math.max(8, Math.min(detail.y, window.innerHeight - estimatedHeight - 8));
      setMenu({ ...detail, x, y });
    };
    window.addEventListener(DEVDOCK_MONACO_CONTEXT_EVENT, onOpen);
    return () => window.removeEventListener(DEVDOCK_MONACO_CONTEXT_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    const close = () => setMenu(null);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  if (!menu) return null;

  const { editor, readOnly, hasSelection, extraItems } = menu;

  const getSelectedText = (): string => {
    const sel = editor.getSelection();
    const model = editor.getModel();
    if (!sel || !model || sel.isEmpty()) return '';
    return model.getValueInRange(sel);
  };

  const handleCopy = async () => {
    const text = getSelectedText();
    setMenu(null);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      editor.focus();
      document.execCommand('copy');
    }
    editor.focus();
  };

  const handleCut = async () => {
    const sel = editor.getSelection();
    const text = getSelectedText();
    setMenu(null);
    if (readOnly || !sel || sel.isEmpty()) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore clipboard write error before deleting selection
    }
    editor.focus();
    editor.executeEdits('devdock-context-menu', [
      { range: sel, text: '', forceMoveMarkers: true },
    ]);
  };

  const handlePaste = async () => {
    setMenu(null);
    if (readOnly) return;
    editor.focus();
    try {
      const text = await navigator.clipboard.readText();
      const sel = editor.getSelection();
      if (sel && text !== undefined) {
        editor.executeEdits('devdock-context-menu', [
          { range: sel, text, forceMoveMarkers: true },
        ]);
        return;
      }
    } catch {
      // Fall back to Monaco clipboard paste action
    }
    editor.trigger('devdock-context-menu', 'editor.action.clipboardPasteAction', null);
  };

  const handleSelectAll = () => {
    setMenu(null);
    const model = editor.getModel();
    if (!model) return;
    editor.focus();
    editor.setSelection(model.getFullModelRange());
  };

  const handleFind = () => {
    setMenu(null);
    editor.focus();
    editor.trigger('devdock-context-menu', 'actions.find', null);
  };

  const handleChangeAll = () => {
    setMenu(null);
    if (readOnly) return;
    editor.focus();
    editor.trigger('devdock-context-menu', 'editor.action.changeAll', null);
  };

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: menu.x, top: menu.y, width: MENU_WIDTH }}
      className="devdock-glass devdock-pop fixed z-[80] overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
    >
      {extraItems.length > 0 && (
        <>
          {extraItems.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                setMenu(null);
                item.run();
              }}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              <span className="flex items-center gap-2 min-w-0">
                {renderExtraIcon(item.icon)}
                <span className="truncate">{item.label}</span>
              </span>
              {item.shortcut && (
                <span className="font-mono-code text-[11px] text-[var(--text-muted)] shrink-0">
                  {item.shortcut}
                </span>
              )}
            </button>
          ))}
          <div className="my-1 border-t border-[var(--border-subtle)]" />
        </>
      )}

      {!readOnly && (
        <button
          type="button"
          disabled={!hasSelection}
          onClick={() => void handleCut()}
          className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Scissors className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>剪切</span>
          </span>
          <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
            {formatShortcut('X')}
          </span>
        </button>
      )}

      <button
        type="button"
        disabled={!hasSelection}
        onClick={() => void handleCopy()}
        className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <Copy className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <span>复制</span>
        </span>
        <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
          {formatShortcut('C')}
        </span>
      </button>

      {!readOnly && (
        <button
          type="button"
          onClick={() => void handlePaste()}
          className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Clipboard className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>粘贴</span>
          </span>
          <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
            {formatShortcut('V')}
          </span>
        </button>
      )}

      <div className="my-1 border-t border-[var(--border-subtle)]" />

      <button
        type="button"
        onClick={handleSelectAll}
        className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <TextSelect className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <span>全选</span>
        </span>
        <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
          {formatShortcut('A')}
        </span>
      </button>

      <button
        type="button"
        onClick={handleFind}
        className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <Search className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <span>查找与替换</span>
        </span>
        <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
          {formatShortcut('F')}
        </span>
      </button>

      {!readOnly && (
        <button
          type="button"
          onClick={handleChangeAll}
          className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Replace className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>修改所有匹配项</span>
          </span>
          <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
            {formatShortcut('F2')}
          </span>
        </button>
      )}
    </div>
  );
};
