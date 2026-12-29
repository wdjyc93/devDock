import React from 'react';

interface TreeIconProps {
  className?: string;
  active?: boolean;
  kind?: 'folder' | 'item';
}

/**
 * Layered database cylinder with soft translucent fill for schema/database nodes.
 */
export const SqlDatabaseIcon: React.FC<TreeIconProps> = ({
  className = 'h-3.5 w-3.5',
  active = false,
}) => (
  <svg
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <path
      d="M2.75 4.25C2.75 3.08 5.1 2.15 8 2.15C10.9 2.15 13.25 3.08 13.25 4.25V11.75C13.25 12.92 10.9 13.85 8 13.85C5.1 13.85 2.75 12.92 2.75 11.75V4.25Z"
      fill="currentColor"
      fillOpacity={active ? 0.16 : 0.06}
    />
    <ellipse
      cx="8"
      cy="4.25"
      rx="5.25"
      ry="2.1"
      fill="currentColor"
      fillOpacity={active ? 0.3 : 0.14}
      stroke="currentColor"
      strokeWidth="1.15"
    />
    <path
      d="M2.75 8C2.75 9.17 5.1 10.1 8 10.1C10.9 10.1 13.25 9.17 13.25 8"
      stroke="currentColor"
      strokeWidth="1.15"
    />
    <path
      d="M2.75 4.25V11.75C2.75 12.92 5.1 13.85 8 13.85C10.9 13.85 13.25 12.92 13.25 11.75V4.25"
      stroke="currentColor"
      strokeWidth="1.15"
    />
  </svg>
);

/**
 * Duotone database table glyph with filled header strip and subtle cell grid.
 */
export const SqlTableIcon: React.FC<TreeIconProps> = ({
  className = 'h-3.5 w-3.5',
  active = false,
  kind = 'item',
}) => {
  const headerOpacity = kind === 'folder' ? 0.72 : active ? 0.85 : 0.45;
  const bodyOpacity = kind === 'folder' ? 0.1 : active ? 0.16 : 0.06;

  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        fill="currentColor"
        fillOpacity={bodyOpacity}
      />
      <path
        d="M2 4.5C2 3.395 2.895 2.5 4 2.5H12C13.105 2.5 14 3.395 14 4.5V5.85H2V4.5Z"
        fill="currentColor"
        fillOpacity={headerOpacity}
      />
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.15"
      />
      <path d="M2 5.85H14" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M2 9.65H14M6.1 5.85V13.5M9.9 5.85V13.5"
        stroke="currentColor"
        strokeOpacity={active || kind === 'folder' ? 0.48 : 0.34}
        strokeWidth="1"
      />
    </svg>
  );
};

/**
 * Duotone SQL view glyph combining a tinted header window and geometric eye lens.
 */
export const SqlViewIcon: React.FC<TreeIconProps> = ({
  className = 'h-3.5 w-3.5',
  active = false,
  kind = 'item',
}) => {
  const headerOpacity = kind === 'folder' ? 0.72 : active ? 0.84 : 0.45;
  const bodyOpacity = kind === 'folder' ? 0.1 : active ? 0.16 : 0.06;

  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        fill="currentColor"
        fillOpacity={bodyOpacity}
      />
      <path
        d="M2 4.5C2 3.395 2.895 2.5 4 2.5H12C13.105 2.5 14 3.395 14 4.5V5.4H2V4.5Z"
        fill="currentColor"
        fillOpacity={headerOpacity}
      />
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.15"
      />
      <path
        d="M4.45 9.45C5.6 7.8 10.4 7.8 11.55 9.45C10.4 11.1 5.6 11.1 4.45 9.45Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="9.45" r="1.1" fill="currentColor" />
    </svg>
  );
};

/**
 * Duotone function / stored-procedure squircle badge with crisp geometric fx paths.
 */
export const SqlFunctionIcon: React.FC<TreeIconProps> = ({
  className = 'h-3.5 w-3.5',
  active = false,
  kind = 'item',
}) => (
  <svg
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <rect
      x="2"
      y="2"
      width="12"
      height="12"
      rx="2.75"
      fill="currentColor"
      fillOpacity={kind === 'folder' || active ? 0.14 : 0.08}
      stroke="currentColor"
      strokeWidth="1.15"
    />
    <path
      d="M7.15 4.85C6.2 4.85 5.7 5.32 5.7 6.25V11.2M4.5 7.85H7.2"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
    />
    <path
      d="M8.85 7.95L11.3 11M11.3 7.95L8.85 11"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
  </svg>
);

/**
 * Duotone SQL query script sheet with folded corner and prompt chevron.
 */
export const SqlQueryIcon: React.FC<TreeIconProps> = ({
  className = 'h-3.5 w-3.5',
  active = false,
  kind = 'item',
}) => (
  <svg
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <path
      d="M4.65 2.15H9.55L12.6 5.2V12.4C12.6 13.2 11.95 13.85 11.15 13.85H4.8C4 13.85 3.35 13.2 3.35 12.4V3.45C3.35 2.73 3.93 2.15 4.65 2.15Z"
      fill="currentColor"
      fillOpacity={kind === 'folder' || active ? 0.14 : 0.07}
    />
    <path
      d="M9.55 2.15V4.45C9.55 4.86 9.89 5.2 10.3 5.2H12.6L9.55 2.15Z"
      fill="currentColor"
      fillOpacity="0.38"
    />
    <path
      d="M4.65 2.15H9.55L12.6 5.2V12.4C12.6 13.2 11.95 13.85 11.15 13.85H4.8C4 13.85 3.35 13.2 3.35 12.4V3.45C3.35 2.73 3.93 2.15 4.65 2.15Z"
      stroke="currentColor"
      strokeWidth="1.15"
      strokeLinejoin="round"
    />
    <path
      d="M5.15 8.1L6.85 9.5L5.15 10.9M7.85 10.95H10.65"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
