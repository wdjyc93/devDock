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
      d="M2.5 4.25C2.5 3.01 4.96 2 8 2C11.04 2 13.5 3.01 13.5 4.25V11.75C13.5 12.99 11.04 14 8 14C4.96 14 2.5 12.99 2.5 11.75V4.25Z"
      fill="currentColor"
      fillOpacity={active ? 0.14 : 0.08}
    />
    <ellipse
      cx="8"
      cy="4.25"
      rx="5.5"
      ry="2.25"
      fill="currentColor"
      fillOpacity={active ? 0.34 : 0.18}
      stroke="currentColor"
      strokeWidth="1.2"
    />
    <path
      d="M2.5 8C2.5 9.24 4.96 10.25 8 10.25C11.04 10.25 13.5 9.24 13.5 8"
      stroke="currentColor"
      strokeWidth="1.2"
    />
    <path
      d="M2.5 4.25V11.75C2.5 12.99 4.96 14 8 14C11.04 14 13.5 12.99 13.5 11.75V4.25"
      stroke="currentColor"
      strokeWidth="1.2"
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
  const headerOpacity = kind === 'folder' ? 0.88 : active ? 0.9 : 0.62;
  const bodyOpacity = kind === 'folder' ? 0.13 : active ? 0.18 : 0.08;

  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="1.75"
        y="2.25"
        width="12.5"
        height="11.5"
        rx="2"
        fill="currentColor"
        fillOpacity={bodyOpacity}
      />
      <path
        d="M1.75 4.25C1.75 3.145 2.645 2.25 3.75 2.25H12.25C13.355 2.25 14.25 3.145 14.25 4.25V5.9H1.75V4.25Z"
        fill="currentColor"
        fillOpacity={headerOpacity}
      />
      <rect
        x="1.75"
        y="2.25"
        width="12.5"
        height="11.5"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path d="M1.75 5.9H14.25" stroke="currentColor" strokeWidth="1.15" />
      <path
        d="M1.75 9.8H14.25M6 5.9V13.75M10.1 5.9V13.75"
        stroke="currentColor"
        strokeOpacity={active || kind === 'folder' ? 0.52 : 0.38}
        strokeWidth="1.05"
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
  const headerOpacity = kind === 'folder' ? 0.85 : active ? 0.88 : 0.58;
  const bodyOpacity = kind === 'folder' ? 0.12 : active ? 0.18 : 0.08;

  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect
        x="1.75"
        y="2.25"
        width="12.5"
        height="11.5"
        rx="2"
        fill="currentColor"
        fillOpacity={bodyOpacity}
      />
      <path
        d="M1.75 4.25C1.75 3.145 2.645 2.25 3.75 2.25H12.25C13.355 2.25 14.25 3.145 14.25 4.25V5.35H1.75V4.25Z"
        fill="currentColor"
        fillOpacity={headerOpacity}
      />
      <rect
        x="1.75"
        y="2.25"
        width="12.5"
        height="11.5"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M4.3 9.5C5.5 7.75 10.5 7.75 11.7 9.5C10.5 11.25 5.5 11.25 4.3 9.5Z"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="9.5" r="1.15" fill="currentColor" />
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
      x="1.75"
      y="1.75"
      width="12.5"
      height="12.5"
      rx="3"
      fill="currentColor"
      fillOpacity={kind === 'folder' || active ? 0.17 : 0.1}
      stroke="currentColor"
      strokeWidth="1.2"
    />
    <path
      d="M7.15 4.75C6.15 4.75 5.65 5.25 5.65 6.2V11.35M4.35 7.85H7.2"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
    <path
      d="M8.9 7.9L11.45 11.1M11.45 7.9L8.9 11.1"
      stroke="currentColor"
      strokeWidth="1.25"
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
      d="M4.65 2H9.65L12.75 5.1V12.5C12.75 13.328 12.078 14 11.25 14H4.75C3.922 14 3.25 13.328 3.25 12.5V3.4C3.25 2.627 3.877 2 4.65 2Z"
      fill="currentColor"
      fillOpacity={kind === 'folder' || active ? 0.16 : 0.09}
    />
    <path
      d="M9.65 2V4.35C9.65 4.764 9.986 5.1 10.4 5.1H12.75L9.65 2Z"
      fill="currentColor"
      fillOpacity="0.45"
    />
    <path
      d="M4.65 2H9.65L12.75 5.1V12.5C12.75 13.328 12.078 14 11.25 14H4.75C3.922 14 3.25 13.328 3.25 12.5V3.4C3.25 2.627 3.877 2 4.65 2Z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path
      d="M5.1 8.05L6.85 9.5L5.1 10.95M7.85 11H10.75"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
