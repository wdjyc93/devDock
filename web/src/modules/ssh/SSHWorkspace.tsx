import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import Editor from '@monaco-editor/react';
import { DEVDOCK_MONACO_BASE_OPTIONS, getDevDockMonacoTheme } from '@/lib/monaco';
import { formatShortcut } from '@/lib/platform';
import {
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  File,
  FileCode2,
  Folder,
  FolderPlus,
  HardDrive,
  PanelLeft,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Shield,
  ShieldAlert,
  Terminal as TerminalIcon,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  Connection,
  Environment,
  GuardDecision,
  SFTPEntry,
  SSHTunnel,
} from '@/types';
import { ApiError, api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';
import { GuardConfirmDialog } from '@/components/GuardConfirmDialog';

interface SSHWorkspaceProps {
  targetId: string;
  title: string;
  connection?: Connection;
  tunnel?: SSHTunnel;
  env?: Environment;
}

interface OpenRemoteFile {
  path: string;
  name: string;
  content: string;
  originalContent: string;
  saving?: boolean;
}

const SFTP_WIDTH_KEY = 'devdock.ssh.sftpWidth';
const SFTP_OPEN_KEY = 'devdock.ssh.sftpOpen';
const DEFAULT_SFTP_WIDTH = 300;

function readSavedSftpWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SFTP_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 200 && raw <= 540) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_SFTP_WIDTH;
}

function readSavedSftpOpen(): boolean {
  try {
    const raw = localStorage.getItem(SFTP_OPEN_KEY);
    if (raw !== null) return raw !== 'false';
  } catch {
    // ignore
  }
  return true;
}

function getDevDockXTermTheme(theme: 'dark' | 'light', preset?: string) {
  if (preset === 'daylight' || theme === 'light') {
    return {
      background: '#ffffff',
      foreground: '#111827',
      cursor: '#2563eb',
      selectionBackground: 'rgba(37, 99, 235, 0.22)',
    };
  }
  if (preset === 'telemetry') {
    return {
      background: '#0e1524',
      foreground: '#e6eefb',
      cursor: '#38bdf8',
      cursorAccent: '#070b14',
      selectionBackground: 'rgba(56, 189, 248, 0.28)',
      black: '#141e33',
      red: '#fb7185',
      green: '#34d399',
      yellow: '#fbbf24',
      blue: '#60a5fa',
      magenta: '#c084fc',
      cyan: '#38bdf8',
      white: '#dce7f7',
      brightBlack: '#526785',
      brightRed: '#fda4af',
      brightGreen: '#6ee7b7',
      brightYellow: '#fde68a',
      brightBlue: '#93c5fd',
      brightMagenta: '#d8b4fe',
      brightCyan: '#7dd3fc',
      brightWhite: '#f8fafc',
    };
  }
  if (preset === 'graphite') {
    return {
      background: '#2f343c',
      foreground: '#eceff4',
      cursor: '#5e97f6',
      selectionBackground: 'rgba(94, 151, 246, 0.34)',
    };
  }
  if (preset === 'aurora') {
    return {
      background: '#142035',
      foreground: '#eaf1fb',
      cursor: '#38bdf8',
      selectionBackground: 'rgba(56, 189, 248, 0.3)',
    };
  }
  return {
    background: '#191e27',
    foreground: '#eef2f7',
    cursor: '#4c8dff',
    selectionBackground: 'rgba(76, 141, 255, 0.34)',
  };
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function parentDirOf(p: string): string {
  const cleaned = p.replace(/\/+$/, '');
  if (!cleaned || cleaned === '/') return '/';
  const idx = cleaned.lastIndexOf('/');
  if (idx <= 0) return '/';
  return cleaned.slice(0, idx);
}

function joinRemotePath(dir: string, name: string): string {
  const base = dir === '/' ? '' : dir.replace(/\/+$/, '');
  return `${base}/${name.replace(/^\/+/, '')}`;
}

function detectMonacoLang(filename: string): string {
  const lower = filename.toLowerCase();
  const ext = lower.includes('.') ? lower.split('.').pop() || '' : '';
  const map: Record<string, string> = {
    json: 'json',
    yml: 'yaml',
    yaml: 'yaml',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    py: 'python',
    go: 'go',
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    sql: 'sql',
    md: 'markdown',
    xml: 'xml',
    html: 'html',
    css: 'css',
    ini: 'ini',
    conf: 'ini',
    cnf: 'ini',
    env: 'ini',
    toml: 'ini',
    properties: 'ini',
    dockerfile: 'dockerfile',
  };
  if (lower === 'dockerfile') return 'dockerfile';
  return map[ext] || 'plaintext';
}

const QUICK_COMMANDS = [
  { label: 'll', cmd: 'ls -lah\r' },
  { label: '磁盘 df -h', cmd: 'df -h\r' },
  { label: '内存 free -h', cmd: 'free -h\r' },
  { label: '进程 ps', cmd: 'ps aux --sort=-%mem | head -n 20\r' },
  { label: 'docker ps', cmd: 'docker ps\r' },
];

export const SSHWorkspace: React.FC<SSHWorkspaceProps> = ({
  targetId,
  title,
  connection,
  tunnel,
  env,
}) => {
  const {
    theme,
    settings,
    activeTabId,
    pushToast,
    confirmAction,
    setAIContext,
  } = useWorkspaceStore();

  // SFTP Panel state
  const [sftpOpen, setSftpOpen] = useState<boolean>(readSavedSftpOpen);
  const [sftpWidth, setSftpWidth] = useState<number>(readSavedSftpWidth);
  const [resizingSftp, setResizingSftp] = useState(false);
  const [currentPath, setCurrentPath] = useState<string>(connection?.config.default_path || '');
  const [pathInput, setPathInput] = useState<string>(connection?.config.default_path || '');
  const [entries, setEntries] = useState<SFTPEntry[]>([]);
  const [sftpFilter, setSftpFilter] = useState('');
  const [loadingSftp, setLoadingSftp] = useState(false);
  const [sftpError, setSftpError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Modals for mkdir / rename
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const [renameTarget, setRenameTarget] = useState<SFTPEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // Context menu for SFTP entries
  const [sftpCtxMenu, setSftpCtxMenu] = useState<{
    entry: SFTPEntry;
    x: number;
    y: number;
  } | null>(null);
  const sftpCtxRef = useRef<HTMLDivElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Opened remote files + active center view ('terminal' or file path)
  const [openFiles, setOpenFiles] = useState<OpenRemoteFile[]>([]);
  const [activeView, setActiveView] = useState<string>('terminal');

  // Guard confirm for Prod SFTP delete
  const [pendingGuard, setPendingGuard] = useState<{
    decision: GuardDecision;
    preview: string;
    runConfirmed: () => Promise<void>;
  } | null>(null);

  // xterm.js state & refs
  const [termStatus, setTermStatus] = useState<'connecting' | 'connected' | 'disconnected'>(
    'connecting'
  );
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const termContainerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const isReadOnly = Boolean(env?.read_only_default || connection?.config.read_only);
  const hostDisplay = connection
    ? `${connection.config.username || 'root'}@${connection.config.host || '127.0.0.1'}:${connection.config.port || 22}`
    : tunnel
      ? `${tunnel.username}@${tunnel.host}:${tunnel.port}`
      : title;

  // Dismiss SFTP context menu
  useEffect(() => {
    if (!sftpCtxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (sftpCtxRef.current && sftpCtxRef.current.contains(e.target as Node)) return;
      setSftpCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSftpCtxMenu(null);
    };
    const close = () => setSftpCtxMenu(null);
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
  }, [sftpCtxMenu]);

  // SFTP directory listing
  const loadDir = useCallback(
    async (dir = currentPath) => {
      setLoadingSftp(true);
      setSftpError('');
      try {
        const res = await api.sftpList(targetId, dir);
        setCurrentPath(res.path);
        setPathInput(res.path);
        setEntries(res.entries);
      } catch (e) {
        setSftpError((e as Error).message);
      } finally {
        setLoadingSftp(false);
      }
    },
    [targetId, currentPath]
  );

  useEffect(() => {
    void loadDir(connection?.config.default_path || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetId]);

  // Initialize xterm.js + WebSocket PTY connection
  useEffect(() => {
    const container = termContainerRef.current;
    if (!container) return;

    const term = new XTerm({
      cursorBlink: true,
      scrollback: 5000,
      fontSize: settings.editorFontSize,
      fontFamily: settings.editorFontFamily,
      theme: getDevDockXTermTheme(theme, settings.themePreset),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    fitAddon.fit();

    termRef.current = term;
    fitAddonRef.current = fitAddon;

    // Support macOS Cmd+C/V and Windows/Linux Ctrl+C/V & Ctrl+Shift+C/V nicely inside xterm
    term.attachCustomKeyEventHandler((ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.type === 'keydown') {
        const k = ev.key.toLowerCase();
        if (k === 'c' && (term.hasSelection() || ev.shiftKey)) {
          if (term.hasSelection()) {
            navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
          }
          return false;
        }
        if (k === 'v') {
          navigator.clipboard
            ?.readText()
            .then((txt) => {
              if (txt && wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(JSON.stringify({ type: 'input', data: txt }));
              }
            })
            .catch(() => {});
          return false;
        }
      }
      return true;
    });

    setTermStatus('connecting');
    term.writeln(`\x1b[90m正在连接 ${hostDisplay} ...\x1b[0m`);

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/api/v1/ssh/${encodeURIComponent(targetId)}/terminal?cols=${term.cols}&rows=${term.rows}`;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      setTermStatus('connected');
      fitAddon.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      term.focus();
    };

    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
      } else if (typeof ev.data === 'string') {
        term.write(ev.data);
      }
    };

    ws.onerror = () => {
      setTermStatus('disconnected');
    };

    ws.onclose = () => {
      setTermStatus('disconnected');
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const resizeSub = term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });

    const observer = new ResizeObserver(() => {
      if (container.offsetWidth > 0 && container.offsetHeight > 0) {
        try {
          fitAddon.fit();
        } catch {
          // ignore
        }
      }
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      dataSub.dispose();
      resizeSub.dispose();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitAddonRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetId, reconnectSeq]);

  // Live-sync theme & font settings to active xterm instance without reconnecting
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = settings.editorFontSize;
    term.options.fontFamily = settings.editorFontFamily;
    term.options.theme = getDevDockXTermTheme(theme, settings.themePreset);
    try {
      fitAddonRef.current?.fit();
    } catch {
      // ignore
    }
  }, [theme, settings.themePreset, settings.editorFontSize, settings.editorFontFamily]);

  // Refit xterm when switching back from a file editor tab or toggling SFTP panel
  useEffect(() => {
    if (activeView === 'terminal') {
      setTimeout(() => {
        try {
          fitAddonRef.current?.fit();
          termRef.current?.focus();
        } catch {
          // ignore
        }
      }, 20);
    }
  }, [activeView, sftpOpen, sftpWidth]);

  const sendTerminalCmd = (cmd: string) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) {
      pushToast({ kind: 'warning', title: 'SSH 终端未连接', detail: '请先点击重连' });
      return;
    }
    setActiveView('terminal');
    wsRef.current.send(JSON.stringify({ type: 'input', data: cmd }));
    termRef.current?.focus();
  };

  const toggleSftpOpen = () => {
    setSftpOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SFTP_OPEN_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleResizeSftpStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sftpWidth;
    setResizingSftp(true);
    let latest = startWidth;

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(540, Math.max(200, Math.round(startWidth + (ev.clientX - startX))));
      latest = next;
      setSftpWidth(next);
    };
    const onUp = () => {
      setResizingSftp(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem(SFTP_WIDTH_KEY, String(latest));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResetSftpWidth = () => {
    setSftpWidth(DEFAULT_SFTP_WIDTH);
    try {
      localStorage.setItem(SFTP_WIDTH_KEY, String(DEFAULT_SFTP_WIDTH));
    } catch {
      // ignore
    }
  };

  const handleOpenRemoteFile = async (entry: SFTPEntry) => {
    if (entry.is_dir) {
      await loadDir(entry.path);
      return;
    }
    const existing = openFiles.find((f) => f.path === entry.path);
    if (existing) {
      setActiveView(entry.path);
      return;
    }
    try {
      const res = await api.sftpReadFile(targetId, entry.path);
      setOpenFiles((prev) => [
        ...prev,
        {
          path: entry.path,
          name: entry.name,
          content: res.content,
          originalContent: res.content,
        },
      ]);
      setActiveView(entry.path);
    } catch (e) {
      pushToast({ kind: 'error', title: '无法在线打开文件', detail: (e as Error).message });
    }
  };

  const handleSaveRemoteFile = async (filePath: string) => {
    const file = openFiles.find((f) => f.path === filePath);
    if (!file) return;
    setOpenFiles((prev) => prev.map((f) => (f.path === filePath ? { ...f, saving: true } : f)));
    try {
      await api.sftpWriteFile(targetId, file.path, file.content);
      setOpenFiles((prev) =>
        prev.map((f) =>
          f.path === filePath ? { ...f, originalContent: f.content, saving: false } : f
        )
      );
      pushToast({ kind: 'success', title: `已保存远程文件：${file.name}` });
      void loadDir(currentPath);
    } catch (e) {
      setOpenFiles((prev) => prev.map((f) => (f.path === filePath ? { ...f, saving: false } : f)));
      pushToast({ kind: 'error', title: '保存失败', detail: (e as Error).message });
    }
  };

  const handleCloseRemoteFile = (filePath: string) => {
    setOpenFiles((prev) => {
      const next = prev.filter((f) => f.path !== filePath);
      if (activeView === filePath) {
        setActiveView(next.length > 0 ? next[next.length - 1].path : 'terminal');
      }
      return next;
    });
  };

  const handleDownloadFile = (entry: SFTPEntry) => {
    const url = api.sftpDownloadUrl(targetId, entry.path);
    const a = document.createElement('a');
    a.href = url;
    a.download = entry.name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    pushToast({
      kind: 'info',
      title: `开始下载：${entry.name}`,
      detail: '将保存至系统「下载」目录',
    });
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploading(true);
    try {
      let okCount = 0;
      for (const file of files) {
        await api.sftpUpload(targetId, currentPath || '/', file);
        okCount++;
      }
      pushToast({
        kind: 'success',
        title: `成功上传 ${okCount} 个文件至 ${currentPath}`,
      });
      await loadDir(currentPath);
    } catch (e) {
      pushToast({ kind: 'error', title: '上传失败', detail: (e as Error).message });
    } finally {
      setUploading(false);
    }
  };

  const handleCreateMkdir = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = mkdirName.trim();
    if (!name) return;
    try {
      await api.sftpMkdir(targetId, joinRemotePath(currentPath || '/', name));
      pushToast({ kind: 'success', title: `已新建目录：${name}` });
      setMkdirOpen(false);
      setMkdirName('');
      await loadDir(currentPath);
    } catch (err) {
      pushToast({ kind: 'error', title: '创建目录失败', detail: (err as Error).message });
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;
    const nextName = renameValue.trim();
    if (!nextName || nextName === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    const newPath = joinRemotePath(parentDirOf(renameTarget.path), nextName);
    try {
      await api.sftpRename(targetId, renameTarget.path, newPath);
      pushToast({ kind: 'success', title: `已重命名为：${nextName}` });
      setRenameTarget(null);
      await loadDir(currentPath);
    } catch (err) {
      pushToast({ kind: 'error', title: '重命名失败', detail: (err as Error).message });
    }
  };

  const handleDeleteEntry = async (entry: SFTPEntry, confirmed = false) => {
    if (!confirmed) {
      const ok = await confirmAction({
        title: `确认删除${entry.is_dir ? '目录' : '文件'}`,
        description: entry.is_dir
          ? '即将递归删除整个目录及其中所有文件，此操作不可恢复：'
          : '即将永久删除以下远程文件，此操作不可恢复：',
        detail: entry.path,
        confirmText: '确认删除',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await api.sftpDelete(targetId, entry.path, entry.is_dir, confirmed);
      pushToast({ kind: 'info', title: `已删除：${entry.name}` });
      setPendingGuard(null);
      if (openFiles.some((f) => f.path === entry.path)) {
        handleCloseRemoteFile(entry.path);
      }
      await loadDir(currentPath);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.guard) {
        setPendingGuard({
          decision: err.guard,
          preview: `SFTP RM ${entry.path}`,
          runConfirmed: () => handleDeleteEntry(entry, true),
        });
      } else {
        pushToast({ kind: 'error', title: '删除失败', detail: (err as Error).message });
      }
    }
  };

  const copyText = (text: string, msg: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => pushToast({ kind: 'info', title: msg }))
      .catch(() => {});
  };

  const filteredEntries = useMemo(() => {
    const q = sftpFilter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, sftpFilter]);

  const activeRemoteFile = useMemo(
    () => openFiles.find((f) => f.path === activeView) || null,
    [openFiles, activeView]
  );

  const sshAIContext = useMemo(
    () => ({
      source: 'ssh' as const,
      label: `SSH · ${title} (${currentPath || '~'})`,
      text: [
        `目标主机名称: ${title}`,
        `当前 SFTP 工作目录: ${currentPath || '~'}`,
        activeRemoteFile
          ? `当前打开远程文件: ${activeRemoteFile.path}\n内容片段:\n${activeRemoteFile.content.slice(0, 2000)}`
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
      applyLabel: '填入终端（不自动回车）',
    }),
    [title, currentPath, activeRemoteFile]
  );

  const fillTerminalWithoutEnter = useCallback(
    (code: string) => {
      const cmd = code.replace(/[\r\n]+$/, '').trim();
      if (!cmd) return;
      sendTerminalCmd(cmd);
      pushToast({ kind: 'success', title: '已填入终端命令行，请确认后按回车执行' });
    },
    [pushToast]
  );

  useEffect(() => {
    if (activeTabId === `ssh-${targetId}`) {
      setAIContext(sshAIContext, fillTerminalWithoutEnter);
    }
  }, [activeTabId, targetId, sshAIContext, fillTerminalWithoutEnter, setAIContext]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Top SSH Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs shrink-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={toggleSftpOpen}
            title={sftpOpen ? '收起 SFTP 文件管理' : '展开 SFTP 文件管理'}
            className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-xs transition-colors cursor-pointer ${
              sftpOpen
                ? 'border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span>SFTP</span>
          </button>

          <span className="truncate font-mono-code text-xs text-[var(--text-primary)]">
            {hostDisplay}
          </span>

          {connection?.tunnel_id && (
            <span className="inline-flex items-center gap-1 rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[11px] text-[var(--success)]">
              <Shield className="h-2.5 w-2.5" />
              走跳板机
            </span>
          )}

          {isReadOnly && (
            <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--danger)]">
              <ShieldAlert className="h-3 w-3" />
              SFTP 写入已拦截
            </span>
          )}

          <span
            className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[11px] font-medium ${
              termStatus === 'connected'
                ? 'bg-[var(--success-soft)] text-[var(--success)]'
                : termStatus === 'connecting'
                  ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                  : 'bg-[var(--bg-sidebar)] text-[var(--text-muted)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                termStatus === 'connected'
                  ? 'bg-[var(--success)]'
                  : termStatus === 'connecting'
                    ? 'bg-[var(--warning)] animate-pulse'
                    : 'bg-[var(--text-muted)]'
              }`}
            />
            {termStatus === 'connected'
              ? 'PTY 已连接'
              : termStatus === 'connecting'
                ? '连接中...'
                : '已断开'}
          </span>
        </div>

        {/* Quick commands + terminal controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="hidden xl:flex items-center gap-1">
            {QUICK_COMMANDS.map((q) => (
              <button
                key={q.label}
                type="button"
                onClick={() => sendTerminalCmd(q.cmd)}
                className="h-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {q.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              termRef.current?.clear();
              termRef.current?.focus();
            }}
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            清屏
          </button>
          <button
            type="button"
            onClick={() => setReconnectSeq((n) => n + 1)}
            title="重新建立 SSH 终端连接"
            className="inline-flex h-7 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <RotateCw className="h-3.5 w-3.5" />
            重连
          </button>
        </div>
      </div>

      {/* Main Split: SFTP File Manager (left) + xterm / File Editor (right) */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {sftpOpen && (
          <div
            style={{ width: `${sftpWidth}px` }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setDragOver(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files);
              }
            }}
            className={`relative flex shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] select-none ${
              dragOver ? 'ring-2 ring-inset ring-[var(--accent)]' : ''
            }`}
          >
            {/* Path navigation bar */}
            <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] p-2">
              <button
                type="button"
                title="返回上一级目录"
                onClick={() => void loadDir(parentDirOf(currentPath || '/'))}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadDir(pathInput);
                }}
                className="flex flex-1 min-w-0"
              >
                <input
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                  placeholder="/path/to/dir"
                  className="h-6 w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                />
              </form>
              <button
                type="button"
                title="刷新目录"
                onClick={() => void loadDir(currentPath)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingSftp ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* SFTP Action + Filter bar */}
            <div className="flex items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] px-2 py-1.5">
              <div className="flex flex-1 min-w-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 h-6 focus-within:border-[var(--accent)]">
                <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <input
                  value={sftpFilter}
                  onChange={(e) => setSftpFilter(e.target.value)}
                  placeholder="筛选当前目录..."
                  className="w-full bg-transparent text-[11px] outline-none placeholder:text-[var(--text-muted)]"
                />
              </div>
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleUploadFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={uploading}
                title="上传文件到当前目录（也支持直接拖拽文件到列表）"
                onClick={() => uploadInputRef.current?.click()}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
              >
                <Upload className="h-3 w-3" />
                <span>{uploading ? '上传中' : '上传'}</span>
              </button>
              <button
                type="button"
                title="新建文件夹"
                onClick={() => {
                  setMkdirName('');
                  setMkdirOpen(true);
                }}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* File list */}
            <div className="flex-1 overflow-y-auto px-1 py-1 text-xs">
              {sftpError ? (
                <div className="m-2 rounded-md border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-2.5 text-[11px] text-[var(--danger)] break-words">
                  {sftpError}
                </div>
              ) : filteredEntries.length === 0 ? (
                <div className="p-6 text-center text-[11px] text-[var(--text-muted)]">
                  {loadingSftp ? '加载目录中...' : '目录为空（可拖拽文件到此处上传）'}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {filteredEntries.map((entry) => (
                    <div
                      key={entry.path}
                      title={`${entry.path}\n权限: ${entry.mode}\n大小: ${formatSize(entry.size)}`}
                      onClick={() => {
                        if (entry.is_dir) void loadDir(entry.path);
                      }}
                      onDoubleClick={() => void handleOpenRemoteFile(entry)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 188));
                        const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 200));
                        setSftpCtxMenu({ entry, x, y });
                      }}
                      className="group relative flex h-[28px] items-center justify-between gap-2 rounded px-1.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {entry.is_dir ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                        ) : (
                          <File className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                        <span className="truncate font-mono-code">{entry.name}</span>
                        {entry.is_symlink && (
                          <span className="shrink-0 text-[11px] text-[var(--accent)]">→</span>
                        )}
                      </div>

                      <div className="relative flex h-5 shrink-0 items-center justify-end min-w-[42px]">
                        {!entry.is_dir && (
                          <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular-nums group-hover:opacity-0 group-focus-within:opacity-0">
                            {formatSize(entry.size)}
                          </span>
                        )}
                        {!entry.is_dir && (
                          <div className="absolute right-0 flex items-center gap-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto">
                            <button
                              type="button"
                              title="在线查看/编辑文本"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleOpenRemoteFile(entry);
                              }}
                              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--accent)]"
                            >
                              <FileCode2 className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title="下载到本地"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDownloadFile(entry);
                              }}
                              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                            >
                              <Download className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                        {entry.is_dir && (
                          <ChevronRight className="h-3 w-3 text-[var(--text-muted)] opacity-60" />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Drag upload hint overlay */}
            {dragOver && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[var(--accent)]/15 text-xs font-semibold text-[var(--accent)]">
                松开鼠标上传到 {currentPath || '/'}
              </div>
            )}

            {/* Right-edge horizontal resize handle */}
            <div
              role="separator"
              aria-orientation="vertical"
              title="左右拖拽调整 SFTP 宽度（双击恢复默认）"
              onPointerDown={handleResizeSftpStart}
              onDoubleClick={handleResetSftpWidth}
              className={`absolute top-0 right-0 z-20 h-full w-1 cursor-col-resize touch-none transition-colors ${
                resizingSftp ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
              }`}
            />
          </div>
        )}

        {/* Right: View tabs (Terminal + Opened SFTP Text Files) */}
        <div className="flex flex-1 min-w-0 flex-col overflow-hidden">
          {openFiles.length > 0 && (
            <div className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 select-none">
              <button
                type="button"
                onClick={() => setActiveView('terminal')}
                className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded px-2.5 text-[11px] cursor-pointer ${
                  activeView === 'terminal'
                    ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <TerminalIcon className="h-3 w-3 text-[var(--success)]" />
                <span>交互终端</span>
              </button>

              {openFiles.map((f) => {
                const dirty = f.content !== f.originalContent;
                const active = activeView === f.path;
                return (
                  <div
                    key={f.path}
                    onClick={() => setActiveView(f.path)}
                    title={f.path}
                    className={`inline-flex h-6 max-w-48 shrink-0 items-center gap-1.5 rounded px-2 text-[11px] cursor-pointer ${
                      active
                        ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <FileCode2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                    <span className="truncate font-mono-code">{f.name}</span>
                    {dirty && <span className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseRemoteFile(f.path);
                      }}
                      className="rounded p-0.5 opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Keep xterm container ALWAYS mounted so switching to SFTP editor never drops PTY */}
          <div
            className={`flex-1 min-h-0 p-1.5 ${
              theme === 'dark' ? 'bg-[#0c0f14]' : 'bg-white'
            } ${activeView === 'terminal' ? 'flex flex-col' : 'hidden'}`}
          >
            <div ref={termContainerRef} className="h-full w-full overflow-hidden" />
          </div>

          {/* SFTP Remote Text File Monaco Editor */}
          {activeRemoteFile && (
            <div className="flex flex-1 min-h-0 flex-col">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="truncate font-mono-code text-[11px] text-[var(--text-secondary)]">
                    {activeRemoteFile.path}
                  </span>
                  {activeRemoteFile.content !== activeRemoteFile.originalContent && (
                    <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[11px] text-[var(--warning)]">
                      未保存
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={activeRemoteFile.saving}
                    onClick={() => void handleSaveRemoteFile(activeRemoteFile.path)}
                    className="inline-flex h-6 items-center gap-1 rounded bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="h-3 w-3" />
                    <span>{activeRemoteFile.saving ? '保存中...' : `保存 (${formatShortcut('S')})`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCloseRemoteFile(activeRemoteFile.path)}
                    className="inline-flex h-6 items-center rounded border border-[var(--border-subtle)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    返回终端
                  </button>
                </div>
              </div>
              <div className="flex-1 min-h-0">
                <Editor
                  height="100%"
                  path={`sftp://${targetId}${activeRemoteFile.path}`}
                  language={detectMonacoLang(activeRemoteFile.name)}
                  theme={getDevDockMonacoTheme(theme)}
                  value={activeRemoteFile.content}
                  onChange={(val) =>
                    setOpenFiles((prev) =>
                      prev.map((f) =>
                        f.path === activeRemoteFile.path ? { ...f, content: val ?? '' } : f
                      )
                    )
                  }
                  onMount={(editor, monaco) => {
                    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
                      void handleSaveRemoteFile(activeRemoteFile.path);
                    });
                  }}
                  options={{
                    ...DEVDOCK_MONACO_BASE_OPTIONS,
                    fontSize: settings.editorFontSize,
                    fontFamily: settings.editorFontFamily,
                    lineNumbers: settings.sqlLineNumbers ? 'on' : 'off',
                    wordWrap: settings.sqlWordWrap ? 'on' : 'off',
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* SFTP Context Menu */}
      {sftpCtxMenu && (
        <div
          ref={sftpCtxRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: sftpCtxMenu.x, top: sftpCtxMenu.y }}
          className="devdock-glass devdock-pop fixed z-[70] w-44 overflow-hidden rounded-xl border border-[var(--border-strong)] p-1 text-xs select-none"
        >
          {sftpCtxMenu.entry.is_dir ? (
            <button
              type="button"
              onClick={() => {
                const entry = sftpCtxMenu.entry;
                setSftpCtxMenu(null);
                void loadDir(entry.path);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Folder className="h-3.5 w-3.5 text-[var(--warning)]" />
              <span>打开目录</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  const entry = sftpCtxMenu.entry;
                  setSftpCtxMenu(null);
                  void handleOpenRemoteFile(entry);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <FileCode2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>查看 / 编辑文本</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const entry = sftpCtxMenu.entry;
                  setSftpCtxMenu(null);
                  handleDownloadFile(entry);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>下载文件</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              const entry = sftpCtxMenu.entry;
              setSftpCtxMenu(null);
              copyText(entry.path, `已复制路径：${entry.path}`);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>复制完整路径</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const entry = sftpCtxMenu.entry;
              setSftpCtxMenu(null);
              setRenameTarget(entry);
              setRenameValue(entry.name);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Edit3 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>重命名</span>
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            type="button"
            onClick={() => {
              const entry = sftpCtxMenu.entry;
              setSftpCtxMenu(null);
              void handleDeleteEntry(entry, false);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除</span>
          </button>
        </div>
      )}

      {/* New Directory Modal */}
      {mkdirOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={handleCreateMkdir}
            className="devdock-glass devdock-pop w-full max-w-sm rounded-xl border border-[var(--border-strong)] p-4 space-y-3"
          >
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">新建远程目录</h3>
            <div className="font-mono-code text-[11px] text-[var(--text-muted)] truncate">
              所在目录：{currentPath || '/'}
            </div>
            <input
              autoFocus
              required
              value={mkdirName}
              onChange={(e) => setMkdirName(e.target.value)}
              placeholder="例如：logs / backup"
              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMkdirOpen(false)}
                className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-7 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                创建
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={handleRenameSubmit}
            className="devdock-glass devdock-pop w-full max-w-sm rounded-xl border border-[var(--border-strong)] p-4 space-y-3"
          >
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              重命名{renameTarget.is_dir ? '目录' : '文件'}
            </h3>
            <input
              autoFocus
              required
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-7 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                确认
              </button>
            </div>
          </form>
        </div>
      )}

      <GuardConfirmDialog
        open={Boolean(pendingGuard)}
        decision={pendingGuard?.decision}
        commandPreview={pendingGuard?.preview || ''}
        onCancel={() => setPendingGuard(null)}
        onConfirm={() => pendingGuard?.runConfirmed()}
      />
    </div>
  );
};
