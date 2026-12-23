import React from 'react';
import {
  Braces,
  Database,
  File,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Settings,
  Terminal,
} from 'lucide-react';

interface FileTypeIconProps {
  name: string;
  isDir?: boolean;
  expanded?: boolean;
  className?: string;
}

export const FileTypeIcon: React.FC<FileTypeIconProps> = ({
  name,
  isDir = false,
  expanded = false,
  className = 'h-3.5 w-3.5',
}) => {
  if (isDir) {
    const lowerDir = name.toLowerCase();
    const isSpecialAccent =
      lowerDir === 'assets' || lowerDir === 'images' || lowerDir === 'img';
    const Icon = expanded ? FolderOpen : Folder;
    return (
      <Icon
        className={`shrink-0 ${className} ${
          isSpecialAccent
            ? 'text-sky-400'
            : expanded
              ? 'text-[var(--text-primary)]'
              : 'text-[var(--text-muted)]'
        }`}
      />
    );
  }

  const lower = name.toLowerCase();
  const ext = lower.includes('.') ? lower.split('.').pop() || '' : '';

  if (ext === 'md' || ext === 'markdown') {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono-code text-[9px] font-bold leading-none text-sky-400"
      >
        M↓
      </span>
    );
  }

  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg'].includes(ext)) {
    return <ImageIcon className={`shrink-0 ${className} text-purple-400`} />;
  }

  if (ext === 'html' || ext === 'htm' || ext === 'xml') {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono-code text-[9px] font-bold leading-none text-orange-400"
      >
        &lt;/&gt;
      </span>
    );
  }

  if (ext === 'py') {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono-code text-[9px] font-bold leading-none text-emerald-400"
      >
        py
      </span>
    );
  }

  if (ext === 'ts' || ext === 'tsx') {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono-code text-[9px] font-bold leading-none text-blue-400"
      >
        TS
      </span>
    );
  }

  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono-code text-[9px] font-bold leading-none text-amber-400"
      >
        JS
      </span>
    );
  }

  if (ext === 'go') {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono-code text-[9px] font-bold leading-none text-cyan-400"
      >
        Go
      </span>
    );
  }

  if (ext === 'json' || ext === 'jsonl' || ext === 'ndjson') {
    return <Braces className={`shrink-0 ${className} text-amber-400`} />;
  }

  if (ext === 'sql') {
    return <Database className={`shrink-0 ${className} text-cyan-400`} />;
  }

  if (ext === 'sh' || ext === 'bash' || ext === 'zsh' || ext === 'command') {
    return <Terminal className={`shrink-0 ${className} text-emerald-400`} />;
  }

  if (['yml', 'yaml', 'toml', 'ini', 'conf', 'cnf', 'env', 'properties'].includes(ext)) {
    return <Settings className={`shrink-0 ${className} text-slate-400`} />;
  }

  if (ext === 'css' || ext === 'scss' || ext === 'less') {
    return <FileCode2 className={`shrink-0 ${className} text-indigo-400`} />;
  }

  if (ext === 'txt' || ext === 'log') {
    return <FileText className={`shrink-0 ${className} text-[var(--text-muted)]`} />;
  }

  return <File className={`shrink-0 ${className} text-[var(--text-muted)]`} />;
};
