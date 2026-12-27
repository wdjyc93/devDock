import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  Edit3,
  ExternalLink,
  FilePlus2,
  Filter,
  FolderOpen,
  FolderPlus,
  FolderX,
  PanelLeftClose,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { IS_MAC } from '@/lib/platform';
import { useWorkspaceStore } from '@/stores/workspace';
import type { LocalFSEntry, LocalFSQuickDir } from '@/types';
import { FileTypeIcon } from './FileTypeIcon';

const RECENT_ROOTS_KEY = 'devdock.editor.recentFolders.v1';
const EDITABLE_ONLY_KEY = 'devdock.editor.editableOnly.v1';

const NON_EDITABLE_BINARY_EXTS = new Set([
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'wps', 'et', 'dps',
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'dmg', 'pkg', 'iso',
  'exe', 'dll', 'so', 'dylib', 'bin', 'wasm', 'msi', 'apk', 'ipa',
  'mp3', 'mp4', 'mov', 'avi', 'mkv', 'wav', 'flac', 'm4a', 'webm',
  'ttf', 'otf', 'woff', 'woff2', 'eot',
  'db', 'sqlite', 'sqlite3', 'class', 'jar', 'pyc', 'o', 'a', 'syso',
]);

function getFileExt(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

function isNonEditableBinaryFile(name: string): boolean {
  const ext = getFileExt(name);
  return ext !== '' && NON_EDITABLE_BINARY_EXTS.has(ext);
}

function readSavedEditableOnly(): boolean {
  try {
    return localStorage.getItem(EDITABLE_ONLY_KEY) === 'true';
  } catch {
    return false;
  }
}

function loadRecentRoots(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_ROOTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 6);
      }
    }
  } catch {
    // ignore
  }
  return [];
}

function saveRecentRoot(rootPath: string): string[] {
  const prev = loadRecentRoots();
  const next = [rootPath, ...prev.filter((p) => p !== rootPath)].slice(0, 6);
  try {
    localStorage.setItem(RECENT_ROOTS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

function baseNameOf(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

function parentDirOf(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (idx < 0) return '';
  if (idx === 0) return cleaned.slice(0, 1);
  return cleaned.slice(0, idx);
}

export interface FileExplorerProps {
  rootPath: string;
  activeFilePath?: string | null;
  dirtyPaths?: Set<string>;
  refreshSignal?: number;
  onChangeRoot: (newRoot: string) => void;
  onCloseFolder?: () => void;
  onOpenFile: (entry: LocalFSEntry) => void;
  onFileRenamed?: (oldPath: string, entry: LocalFSEntry) => void;
  onEntryDeleted?: (deletedPath: string, isDir: boolean) => void;
  onCollapseSidebar: () => void;
}

export const FileExplorer: React.FC<FileExplorerProps> = ({
  rootPath,
  activeFilePath,
  dirtyPaths,
  refreshSignal = 0,
  onChangeRoot,
  onCloseFolder,
  onOpenFile,
  onFileRenamed,
  onEntryDeleted,
  onCollapseSidebar,
}) => {
  const { pushToast, confirmAction } = useWorkspaceStore();

  const [rootName, setRootName] = useState<string>(() => (rootPath ? baseNameOf(rootPath) : ''));
  const [rootExpanded, setRootExpanded] = useState(true);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [entriesByDir, setEntriesByDir] = useState<Record<string, LocalFSEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [filterVisible, setFilterVisible] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [editableOnly, setEditableOnly] = useState<boolean>(readSavedEditableOnly);

  const toggleEditableOnly = useCallback(() => {
    setEditableOnly((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(EDITABLE_ONLY_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Quick folder & manual path input state
  const [quickDirs, setQuickDirs] = useState<LocalFSQuickDir[]>([]);
  const [recentRoots, setRecentRoots] = useState<string[]>(() => loadRecentRoots());
  const [pathPromptOpen, setPathPromptOpen] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [pickingFolder, setPickingFolder] = useState(false);

  // Inline create state
  const [inlineCreate, setInlineCreate] = useState<{
    parentPath: string;
    isDir: boolean;
  } | null>(null);
  const [inlineCreateName, setInlineCreateName] = useState('');
  const inlineCreateInputRef = useRef<HTMLInputElement | null>(null);

  // Inline rename state
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // Context menu
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    entry: LocalFSEntry | null; // null means root / empty area
  } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api
      .fsHome()
      .then((res) => setQuickDirs(res.quick_dirs || []))
      .catch(() => {});
  }, []);

  const loadDirectory = useCallback(
    async (targetRoot: string, dirPath: string) => {
      if (!targetRoot) return;
      const key = dirPath || targetRoot;
      setLoadingDirs((prev) => ({ ...prev, [key]: true }));
      try {
        const res = await api.fsList(targetRoot, dirPath);
        if (res.root && res.root !== targetRoot) {
          onChangeRoot(res.root);
        }
        setRootName(res.root_name || baseNameOf(res.root || targetRoot));
        setEntriesByDir((prev) => ({ ...prev, [res.path]: res.entries || [] }));
        setRecentRoots(saveRecentRoot(res.root || targetRoot));
      } catch (e) {
        pushToast({
          kind: 'error',
          title: '读取文件夹失败',
          detail: (e as Error).message,
        });
        if (!dirPath || dirPath === targetRoot) {
          onChangeRoot('');
        }
      } finally {
        setLoadingDirs((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [onChangeRoot, pushToast]
  );

  // Load root whenever rootPath changes
  useEffect(() => {
    if (!rootPath) {
      setEntriesByDir({});
      setExpandedDirs({});
      setRootName('');
      return;
    }
    setRootName(baseNameOf(rootPath));
    setRootExpanded(true);
    setExpandedDirs({});
    setEntriesByDir({});
    setSelectedPath(null);
    setInlineCreate(null);
    setRenamingPath(null);
    void loadDirectory(rootPath, rootPath);
  }, [rootPath, loadDirectory]);

  const refreshTree = useCallback(async () => {
    if (!rootPath) return;
    const dirsToReload = new Set<string>([rootPath]);
    Object.entries(expandedDirs).forEach(([dir, isOpen]) => {
      if (isOpen) dirsToReload.add(dir);
    });
    await Promise.all(Array.from(dirsToReload).map((d) => loadDirectory(rootPath, d)));
  }, [rootPath, expandedDirs, loadDirectory]);

  useEffect(() => {
    if (refreshSignal > 0 && rootPath) {
      void refreshTree();
    }
  }, [refreshSignal, rootPath, refreshTree]);

  // Dismiss context menu
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && ctxMenuRef.current.contains(e.target as Node)) return;
      setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', () => setCtxMenu(null));
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  useEffect(() => {
    if (inlineCreate) {
      requestAnimationFrame(() => inlineCreateInputRef.current?.focus());
    }
  }, [inlineCreate]);

  useEffect(() => {
    if (renamingPath) {
      requestAnimationFrame(() => {
        const input = renameInputRef.current;
        if (!input) return;
        input.focus();
        const dotIdx = input.value.lastIndexOf('.');
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
        } else {
          input.select();
        }
      });
    }
  }, [renamingPath]);

  const openFolderWithPicker = async () => {
    if (pickingFolder) return;
    setPickingFolder(true);
    try {
      const res = await api.fsPickFolder(rootPath || '');
      if (res.unsupported) {
        setManualPath(rootPath || '');
        setPathPromptOpen(true);
        return;
      }
      if (!res.canceled && res.path) {
        onChangeRoot(res.path);
        setPathPromptOpen(false);
      }
    } catch (e) {
      pushToast({
        kind: 'warning',
        title: '无法拉起系统文件夹选择框，可手动输入路径',
        detail: (e as Error).message,
      });
      setManualPath(rootPath || '');
      setPathPromptOpen(true);
    } finally {
      setPickingFolder(false);
    }
  };

  const handleOpenManualPath = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) return;
    try {
      const res = await api.fsList(trimmed, '');
      onChangeRoot(res.root);
      setPathPromptOpen(false);
      setManualPath('');
    } catch (e) {
      pushToast({
        kind: 'error',
        title: '无法打开该目录',
        detail: (e as Error).message,
      });
    }
  };

  const toggleDir = (entry: LocalFSEntry) => {
    setSelectedPath(entry.path);
    const nextOpen = !expandedDirs[entry.path];
    setExpandedDirs((prev) => ({ ...prev, [entry.path]: nextOpen }));
    if (nextOpen && !entriesByDir[entry.path]) {
      void loadDirectory(rootPath, entry.path);
    }
  };

  const collapseAllDirs = () => {
    setExpandedDirs({});
  };

  const resolveCreateTargetDir = (): string => {
    if (!selectedPath) return rootPath;
    if (expandedDirs[selectedPath] || entriesByDir[selectedPath]) {
      return selectedPath;
    }
    // Check if selectedPath is a directory in any loaded list
    for (const list of Object.values(entriesByDir)) {
      const found = list.find((e) => e.path === selectedPath);
      if (found) {
        return found.is_dir ? found.path : parentDirOf(found.path) || rootPath;
      }
    }
    return rootPath;
  };

  const startInlineCreate = (isDir: boolean, explicitParent?: string) => {
    if (!rootPath) return;
    const parentPath = explicitParent || resolveCreateTargetDir();
    setRootExpanded(true);
    if (parentPath !== rootPath) {
      setExpandedDirs((prev) => ({ ...prev, [parentPath]: true }));
      if (!entriesByDir[parentPath]) {
        void loadDirectory(rootPath, parentPath);
      }
    }
    setInlineCreate({ parentPath, isDir });
    setInlineCreateName('');
  };

  const commitInlineCreate = async () => {
    if (!inlineCreate || !rootPath) return;
    const { parentPath, isDir } = inlineCreate;
    const name = inlineCreateName.trim();
    setInlineCreate(null);
    setInlineCreateName('');
    if (!name) return;

    try {
      const res = await api.fsCreate(rootPath, parentPath, name, isDir);
      await loadDirectory(rootPath, parentPath);
      setSelectedPath(res.entry.path);
      if (res.entry.is_dir) {
        setExpandedDirs((prev) => ({ ...prev, [res.entry.path]: true }));
        void loadDirectory(rootPath, res.entry.path);
      } else {
        onOpenFile(res.entry);
      }
    } catch (e) {
      pushToast({
        kind: 'error',
        title: `创建${isDir ? '文件夹' : '文件'}失败`,
        detail: (e as Error).message,
      });
    }
  };

  const startRenameEntry = (entry: LocalFSEntry) => {
    setRenamingPath(entry.path);
    setRenameValue(entry.name);
  };

  const commitRenameEntry = async (entry: LocalFSEntry) => {
    const nextName = renameValue.trim();
    setRenamingPath(null);
    if (!nextName || nextName === entry.name) return;

    try {
      const res = await api.fsRename(rootPath, entry.path, nextName);
      const parentDir = parentDirOf(entry.path) || rootPath;
      await loadDirectory(rootPath, parentDir);
      setSelectedPath(res.entry.path);
      if (entry.is_dir) {
        setExpandedDirs((prev) => {
          const next = { ...prev };
          if (next[entry.path]) {
            delete next[entry.path];
            next[res.entry.path] = true;
          }
          return next;
        });
      }
      onFileRenamed?.(res.old_path, res.entry);
    } catch (e) {
      pushToast({
        kind: 'error',
        title: '重命名失败',
        detail: (e as Error).message,
      });
    }
  };

  const handleDeleteEntry = async (entry: LocalFSEntry) => {
    const ok = await confirmAction({
      title: `确认删除${entry.is_dir ? '文件夹' : '文件'}`,
      description: entry.is_dir
        ? '将从本地磁盘永久删除该文件夹及其所有内容，无法恢复。'
        : '将从本地磁盘永久删除该文件，无法恢复。',
      detail: entry.path,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;

    try {
      await api.fsDelete(rootPath, entry.path);
      const parentDir = parentDirOf(entry.path) || rootPath;
      await loadDirectory(rootPath, parentDir);
      if (selectedPath === entry.path) setSelectedPath(null);
      onEntryDeleted?.(entry.path, entry.is_dir);
      pushToast({ kind: 'info', title: `已删除：${entry.name}` });
    } catch (e) {
      pushToast({
        kind: 'error',
        title: '删除失败',
        detail: (e as Error).message,
      });
    }
  };

  const copyPathText = (text: string, label: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast({ kind: 'info', title: label }))
      .catch(() => pushToast({ kind: 'error', title: '复制失败' }));
  };

  const normalizedFilter = useMemo(() => filterText.trim().toLowerCase(), [filterText]);

  const renderInlineCreateRow = (depth: number) => {
    if (!inlineCreate) return null;
    return (
      <div
        style={{ paddingLeft: `${depth * 14 + 10}px` }}
        className="flex h-[24px] items-center gap-1.5 pr-2 bg-[var(--accent-soft)]/50"
      >
        <span className="w-3 shrink-0" />
        <FileTypeIcon
          name={inlineCreateName || (inlineCreate.isDir ? 'folder' : 'file.txt')}
          isDir={inlineCreate.isDir}
          expanded={false}
        />
        <input
          ref={inlineCreateInputRef}
          value={inlineCreateName}
          placeholder={inlineCreate.isDir ? '输入文件夹名...' : '输入文件名（如 note.md）'}
          onChange={(e) => setInlineCreateName(e.target.value)}
          onBlur={() => void commitInlineCreate()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commitInlineCreate();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setInlineCreate(null);
              setInlineCreateName('');
            }
          }}
          className="h-5 flex-1 min-w-0 rounded border border-[var(--accent)] bg-[var(--bg-canvas)] px-1.5 text-[12px] text-[var(--text-primary)] outline-none"
        />
      </div>
    );
  };

  const renderDirChildren = (dirPath: string, depth: number): React.ReactNode => {
    const rawEntries = entriesByDir[dirPath] || [];
    let hiddenBinaryCount = 0;
    const afterEditableFilter = editableOnly
      ? rawEntries.filter((e) => {
          if (e.is_dir) return true;
          if (isNonEditableBinaryFile(e.name)) {
            hiddenBinaryCount += 1;
            return false;
          }
          return true;
        })
      : rawEntries;
    const entries = normalizedFilter
      ? afterEditableFilter.filter(
          (e) => e.is_dir || e.name.toLowerCase().includes(normalizedFilter)
        )
      : afterEditableFilter;

    const showInlineHere = inlineCreate && inlineCreate.parentPath === dirPath;

    if (loadingDirs[dirPath] && rawEntries.length === 0 && !showInlineHere) {
      return (
        <div
          style={{ paddingLeft: `${depth * 14 + 26}px` }}
          className="py-1 text-[11px] text-[var(--text-muted)]"
        >
          加载中...
        </div>
      );
    }

    return (
      <div className="relative">
        {depth > 0 && (
          <div
            aria-hidden="true"
            style={{ left: `${(depth - 1) * 14 + 16}px` }}
            className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--border-subtle)]/75"
          />
        )}
        {showInlineHere && renderInlineCreateRow(depth)}
        {entries.map((entry) => {
          const isExpanded = entry.is_dir && !!expandedDirs[entry.path];
          const isSelected = selectedPath === entry.path;
          const isOpenActive = !entry.is_dir && activeFilePath === entry.path;
          const isDirty = !entry.is_dir && !!dirtyPaths?.has(entry.path);
          const isRenaming = renamingPath === entry.path;
          const isDimBinary = !entry.is_dir && isNonEditableBinaryFile(entry.name);
          const extTag = isDimBinary ? getFileExt(entry.name).toUpperCase() : '';

          return (
            <div key={entry.path}>
              <div
                role="treeitem"
                aria-expanded={entry.is_dir ? isExpanded : undefined}
                aria-selected={isSelected || isOpenActive}
                style={{ paddingLeft: `${depth * 14 + 8}px` }}
                onClick={() => {
                  if (isRenaming) return;
                  if (entry.is_dir) {
                    toggleDir(entry);
                  } else {
                    setSelectedPath(entry.path);
                    onOpenFile(entry);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelectedPath(entry.path);
                  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
                  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 255));
                  setCtxMenu({ x, y, entry });
                }}
                title={
                  isDimBinary
                    ? `${entry.rel_path}（二进制文件，可右键用系统默认应用打开）`
                    : entry.rel_path
                }
                className={`group flex h-[24px] items-center gap-1.5 pr-2 text-[12px] cursor-pointer select-none transition-colors ${
                  isSelected
                    ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent)]/60'
                    : isOpenActive
                      ? 'bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium'
                      : isDimBinary
                        ? 'text-[var(--text-muted)]/75 hover:bg-[var(--bg-hover)]/65 hover:text-[var(--text-secondary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/75 hover:text-[var(--text-primary)]'
                }`}
              >
                {entry.is_dir ? (
                  <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--text-muted)]">
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </span>
                ) : (
                  <span className="w-3.5 shrink-0" />
                )}

                <span className={isDimBinary ? 'opacity-65' : undefined}>
                  <FileTypeIcon
                    name={entry.name}
                    isDir={entry.is_dir}
                    expanded={isExpanded}
                  />
                </span>

                {isRenaming ? (
                  <input
                    ref={renameInputRef}
                    value={renameValue}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => void commitRenameEntry(entry)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void commitRenameEntry(entry);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setRenamingPath(null);
                      }
                    }}
                    className="h-5 flex-1 min-w-0 rounded border border-[var(--accent)] bg-[var(--bg-canvas)] px-1 text-[12px] text-[var(--text-primary)] outline-none"
                  />
                ) : (
                  <span className="flex-1 truncate leading-[24px]">{entry.name}</span>
                )}

                {isDimBinary && extTag && !isRenaming && (
                  <span className="shrink-0 rounded bg-[var(--bg-panel)]/85 px-1 py-px font-mono-code text-[9.5px] text-[var(--text-muted)]/85">
                    {extTag}
                  </span>
                )}

                {isDirty && !isRenaming && (
                  <span
                    title="有未保存的修改"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warning)]"
                  />
                )}
              </div>

              {entry.is_dir && isExpanded && renderDirChildren(entry.path, depth + 1)}
            </div>
          );
        })}
        {!loadingDirs[dirPath] && hiddenBinaryCount > 0 && !normalizedFilter && (
          <div
            style={{ paddingLeft: `${depth * 14 + 26}px` }}
            className="flex items-center gap-1.5 py-1 pr-2 text-[11px] text-[var(--text-muted)]/85 select-none"
          >
            <span className="truncate">已隐藏 {hiddenBinaryCount} 个其他文件</span>
            <button
              type="button"
              onClick={toggleEditableOnly}
              className="shrink-0 text-[var(--accent)] hover:underline cursor-pointer"
            >
              显示全部
            </button>
          </div>
        )}
        {!loadingDirs[dirPath] && entries.length === 0 && hiddenBinaryCount === 0 && !showInlineHere && (
          <div
            style={{ paddingLeft: `${depth * 14 + 28}px` }}
            className="py-1 text-[11px] text-[var(--text-muted)]/70 italic select-none"
          >
            {normalizedFilter ? '无匹配文件' : '空文件夹'}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-sidebar)] select-none">
      {/* Top Explorer Header */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-2.5">
        <span className="text-[11px] font-semibold tracking-wide text-[var(--text-secondary)]">
          资源管理器
        </span>
        <div className="flex items-center gap-0.5">
          {rootPath && (
            <>
              <button
                type="button"
                onClick={toggleEditableOnly}
                title={
                  editableOnly
                    ? '当前仅显示可编辑/可预览文件（点击显示全部文件）'
                    : '仅显示可编辑/可预览文件（隐藏 Word/Excel/压缩包等二进制文件）'
                }
                aria-pressed={editableOnly}
                className={`rounded p-1 cursor-pointer transition-colors ${
                  editableOnly
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Filter className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setFilterVisible((v) => {
                    if (v) setFilterText('');
                    return !v;
                  });
                }}
                title="按文件名筛选"
                className={`rounded p-1 cursor-pointer ${
                  filterVisible
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            disabled={pickingFolder}
            onClick={() => void openFolderWithPicker()}
            title="打开 / 切换本地文件夹"
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          {rootPath && (
            <button
              type="button"
              onClick={() => (onCloseFolder ? onCloseFolder() : onChangeRoot(''))}
              title="关闭当前文件夹"
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--danger)] cursor-pointer"
            >
              <FolderX className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onCollapseSidebar}
            title="收起左侧资源管理器"
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Fallback manual path input (only shown if native folder picker is unsupported) */}
      {pathPromptOpen && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 space-y-1.5">
          <div className="flex items-center gap-1">
            <input
              autoFocus
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleOpenManualPath(manualPath);
                if (e.key === 'Escape') setPathPromptOpen(false);
              }}
              placeholder="输入目录路径，如 ~/Documents"
              className="h-6 flex-1 min-w-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={() => void handleOpenManualPath(manualPath)}
              className="h-6 shrink-0 rounded bg-[var(--accent)] px-2 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              打开
            </button>
            <button
              type="button"
              onClick={() => setPathPromptOpen(false)}
              title="关闭"
              className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Optional filename filter */}
      {rootPath && filterVisible && (
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1">
          <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          <input
            autoFocus
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="筛选当前已展开目录的文件..."
            className="w-full bg-transparent text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText('')}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {/* Main Content */}
      {!rootPath ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)]/60 p-3 space-y-2.5">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              尚未打开文件夹
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              选择一个本地目录后，可直接浏览目录树、新建/重命名/删除文件，并在右侧编辑器实时保存。
            </p>
            <button
              type="button"
              disabled={pickingFolder}
              onClick={() => void openFolderWithPicker()}
              className="flex w-full h-7 items-center justify-center gap-1.5 rounded-md bg-[var(--accent)] text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>{pickingFolder ? '正在打开...' : '打开文件夹'}</span>
            </button>
          </div>

          {recentRoots.length > 0 && (
            <div className="space-y-1">
              <div className="px-1 text-[11px] font-medium text-[var(--text-muted)]">
                最近文件夹
              </div>
              {recentRoots.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => void handleOpenManualPath(p)}
                  title={p}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{baseNameOf(p) || p}</div>
                    <div className="truncate font-mono-code text-[10px] text-[var(--text-muted)]">
                      {p}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          {quickDirs.length > 0 && (
            <div className="space-y-1">
              <div className="px-1 text-[11px] font-medium text-[var(--text-muted)]">
                常用目录
              </div>
              {quickDirs.map((q) => (
                <button
                  key={q.path}
                  type="button"
                  onClick={() => void handleOpenManualPath(q.path)}
                  title={q.path}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <FileTypeIcon name={q.name} isDir className="h-3.5 w-3.5" />
                  <span className="truncate">{q.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 flex-col">
          {/* Root folder bar (like VS Code "v 个人工作台 [+] [folder+] [refresh]") */}
          <div
            onClick={() => setRootExpanded((v) => !v)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setSelectedPath(rootPath);
              const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
              const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 230));
              setCtxMenu({ x, y, entry: null });
            }}
            title={rootPath}
            className="group flex h-7 shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-panel)]/55 px-1.5 cursor-pointer"
          >
            <div className="flex items-center gap-1 min-w-0">
              {rootExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              )}
              <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                {rootName || rootPath}
              </span>
            </div>
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex items-center gap-0.5 shrink-0"
            >
              <button
                type="button"
                onClick={() => startInlineCreate(false)}
                title="新建文件"
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => startInlineCreate(true)}
                title="新建文件夹"
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void refreshTree()}
                title="刷新目录"
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingDirs[rootPath] ? 'animate-spin' : ''}`}
                />
              </button>
              <button
                type="button"
                onClick={collapseAllDirs}
                title="全部折叠"
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <ChevronsDownUp className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Scrollable directory tree */}
          {rootExpanded && (
            <div
              role="tree"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  setSelectedPath(rootPath);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setSelectedPath(rootPath);
                const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
                const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 230));
                setCtxMenu({ x, y, entry: null });
              }}
              className="flex-1 overflow-y-auto py-1"
            >
              {renderDirChildren(rootPath, 0)}
            </div>
          )}
        </div>
      )}

      {/* Context Menu */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="devdock-glass devdock-pop fixed z-[75] w-44 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
        >
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.entry;
              setCtxMenu(null);
              const parentDir = target
                ? target.is_dir
                  ? target.path
                  : parentDirOf(target.path) || rootPath
                : rootPath;
              startInlineCreate(false, parentDir);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <FilePlus2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>新建文件</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.entry;
              setCtxMenu(null);
              const parentDir = target
                ? target.is_dir
                  ? target.path
                  : parentDirOf(target.path) || rootPath
                : rootPath;
              startInlineCreate(true, parentDir);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <FolderPlus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>新建文件夹</span>
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          {ctxMenu.entry && !ctxMenu.entry.is_dir && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.entry!;
                setCtxMenu(null);
                void api.fsOpen(rootPath, target.path).catch((e) =>
                  pushToast({ kind: 'error', title: '调用系统应用打开失败', detail: (e as Error).message })
                );
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>用系统默认应用打开</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.entry;
              setCtxMenu(null);
              const p = target ? target.path : rootPath;
              void api.fsReveal(rootPath, p).catch((e) =>
                pushToast({ kind: 'error', title: '定位失败', detail: (e as Error).message })
              );
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{IS_MAC ? '在访达中显示' : '在资源管理器中显示'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.entry;
              setCtxMenu(null);
              copyPathText(target ? target.path : rootPath, '已复制绝对路径');
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>复制路径</span>
          </button>
          {ctxMenu.entry && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.entry!;
                setCtxMenu(null);
                copyPathText(target.rel_path, '已复制相对路径');
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>复制相对路径</span>
            </button>
          )}
          {ctxMenu.entry && (
            <>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  const target = ctxMenu.entry!;
                  setCtxMenu(null);
                  startRenameEntry(target);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Edit3 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>重命名</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = ctxMenu.entry!;
                  setCtxMenu(null);
                  void handleDeleteEntry(target);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除</span>
              </button>
            </>
          )}
          {!ctxMenu.entry && (
            <>
              <div className="my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  void refreshTree();
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>刷新目录</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  if (onCloseFolder) {
                    onCloseFolder();
                  } else {
                    onChangeRoot('');
                  }
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <FolderX className="h-3.5 w-3.5" />
                <span>关闭当前文件夹</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
