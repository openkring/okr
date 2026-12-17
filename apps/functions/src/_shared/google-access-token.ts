// OAuth access token of the function's service account (application default credentials), shared by
// the Google REST callers (Translation, Cloud Logging, Cloud Monitoring).

import { applicationDefault } from 'firebase-admin/app';

/** The metadata server answers within milliseconds. Two hanging tries still fit the shortest sweep step that needs a token (10 s). */
const TIMEOUT_MS = 3_000;

let token: { value: string; expiresAtMs: number } | null = null;

/** OAuth token of the function's service account, reused until a minute before it expires. Rejects with code `timeout` after 3 s. */
export async function googleAccessToken(): Promise<string> {
  if (token && Date.now() < token.expiresAtMs - 60_000) return token.value;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('no access token in time'), { code: 'timeout' })), TIMEOUT_MS);
  });
  try {
    const t = await Promise.race([applicationDefault().getAccessToken(), timeout]);
    token = { value: t.access_token, expiresAtMs: Date.now() + t.expires_in * 1000 };
    return token.value;
  } finally {
    clearTimeout(timer);
  }
}
