export const IS_WINDOWS =
  typeof navigator !== 'undefined' &&
  /win/i.test(navigator.userAgent || navigator.platform || '');

export const IS_MAC =
  typeof navigator !== 'undefined' &&
  !IS_WINDOWS &&
  /mac|iphone|ipad|ipod/i.test(navigator.userAgent || navigator.platform || '');

export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

export function formatShortcut(key: string): string {
  return `${MOD_KEY}${key}`;
}

export function postNativeWindowMessage(payload: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  const win = window as unknown as {
    webkit?: {
      messageHandlers?: {
        devdockWindow?: { postMessage: (msg: unknown) => void };
      };
    };
    chrome?: {
      webview?: {
        postMessage: (msg: unknown) => void;
      };
    };
  };
  win.webkit?.messageHandlers?.devdockWindow?.postMessage(payload);
  win.chrome?.webview?.postMessage(JSON.stringify(payload));
}
