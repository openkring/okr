/**
 * Switching apps without signing in again (2026-12-18). The app switcher asks the server for a one-time
 * code for the person's own login in the target tenant (`createTenantHandoff`) and opens the target app
 * at `/auth/handoff#code=<code>`. The code travels in the fragment, which the browser never sends to a
 * server, and the target app removes it from the address bar before redeeming it (`redeemTenantHandoff`).
 */
export const HANDOFF_PATH = '/auth/handoff';

/** The URL that opens `appUrl` signed in through `code`. */
export function handoffUrl(appUrl: string, code: string): string {
  return `${appUrl.replace(/\/+$/, '')}${HANDOFF_PATH}#code=${encodeURIComponent(code)}`;
}

/** The code in a location hash (`#code=…`), or undefined when there is none or it is malformed. */
export function readHandoffCode(hash: string | undefined | null): string | undefined {
  const code = new URLSearchParams((hash ?? '').replace(/^#/, '')).get('code') ?? '';
  return /^[A-Za-z0-9_-]{43}$/.test(code) ? code : undefined;
}
