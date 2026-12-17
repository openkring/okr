// OAuth access token of the function's service account (application default credentials), shared by
// the Google REST callers (Translation, Cloud Logging, Cloud Monitoring).

import { applicationDefault } from 'firebase-admin/app';

let token: { value: string; expiresAtMs: number } | null = null;

/** OAuth token of the function's service account, reused until a minute before it expires. */
export async function googleAccessToken(): Promise<string> {
  if (token && Date.now() < token.expiresAtMs - 60_000) return token.value;
  const t = await applicationDefault().getAccessToken();
  token = { value: t.access_token, expiresAtMs: Date.now() + t.expires_in * 1000 };
  return token.value;
}
