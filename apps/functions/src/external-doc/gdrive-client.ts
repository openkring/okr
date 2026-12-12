// apps/functions/src/external-doc/gdrive-client.ts
// Thin fetch-based Google OAuth + Drive v3 client for the external office integration (drive.file scope).
// Error messages carry only the HTTP status and Google's reason string: never tokens, codes or file ids.

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const SCOPES = 'https://www.googleapis.com/auth/drive.file openid email';

export type ExportPlan =
  | { kind: 'export'; mimeType: 'application/pdf' }
  | { kind: 'download'; mimeType: string };

export type FileMeta = {
  name: string;
  mimeType: string;
  version: string;
  webViewLink: string;
  trashed: boolean;
  size?: number;
};

export class TokenRevokedError extends Error {
  public constructor(message = 'google token revoked') {
    super(message);
    this.name = 'TokenRevokedError';
  }
}

export class UpstreamGoneError extends Error {
  public constructor(message = 'drive file not found') {
    super(message);
    this.name = 'UpstreamGoneError';
  }
}

export class ExportTooLargeError extends Error {
  public constructor(message = 'drive export size limit exceeded') {
    super(message);
    this.name = 'ExportTooLargeError';
  }
}

/** Google's error reason from a JSON error body, read defensively. Never returns the raw body. */
async function errorReason(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as {
      error?: string | { errors?: { reason?: unknown }[]; status?: unknown };
    };
    if (typeof body.error === 'string') return body.error;
    const reason = body.error?.errors?.[0]?.reason;
    return typeof reason === 'string' ? reason : undefined;
  } catch {
    return undefined;
  }
}

async function failure(what: string, res: Response): Promise<Error> {
  const reason = await errorReason(res);
  return new Error(`${what} failed: ${res.status}${reason ? ` ${reason}` : ''}`);
}

export function buildAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  });
  return `${AUTH_URL}?${params}`;
}

function form(body: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    signal: short(),
  };
}

export async function exchangeCode(
  code: string,
  redirectUri: string,
  clientId: string,
  clientSecret: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ refreshToken: string; accessToken: string; email: string; scopes: string[] }> {
  const res = await fetchFn(
    TOKEN_URL,
    form({
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
    }),
  );
  if (!res.ok) throw await failure('google code exchange', res);
  const tok = (await res.json()) as { access_token?: string; refresh_token?: string; scope?: string };
  if (!tok.access_token || !tok.refresh_token) {
    throw new Error('google code exchange returned no tokens');
  }
  const info = await fetchFn(USERINFO_URL, { headers: { Authorization: `Bearer ${tok.access_token}` }, signal: short() });
  if (!info.ok) throw await failure('google userinfo', info);
  const { email } = (await info.json()) as { email?: string };
  if (!email) throw new Error('google userinfo returned no email');
  return {
    refreshToken: tok.refresh_token,
    accessToken: tok.access_token,
    email,
    scopes: (tok.scope ?? '').split(' ').filter(Boolean),
  };
}

export async function refreshAccess(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchFn(
    TOKEN_URL,
    form({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  );
  if (!res.ok) {
    const reason = await errorReason(res);
    if (res.status === 400 && reason === 'invalid_grant') throw new TokenRevokedError();
    throw new Error(`google token refresh failed: ${res.status}${reason ? ` ${reason}` : ''}`);
  }
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) throw new Error('google token refresh returned no access_token');
  return json.access_token;
}

const SHORT_TIMEOUT_MS = 30_000;
const FETCH_TIMEOUT_MS = 120_000;
const short = () => AbortSignal.timeout(SHORT_TIMEOUT_MS);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function getFileMeta(token: string, fileId: string, fetchFn: typeof fetch = fetch): Promise<FileMeta> {
  const params = new URLSearchParams({ fields: 'name,mimeType,version,webViewLink,trashed,size' });
  const res = await fetchFn(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params}`, {
    headers: auth(token),
    signal: short(),
  });
  if (res.status === 404) throw new UpstreamGoneError();
  if (!res.ok) throw await failure('drive file meta', res);
  const m = (await res.json()) as {
    name: string;
    mimeType: string;
    version: string;
    webViewLink: string;
    trashed?: boolean;
    size?: string;
  };
  return {
    name: m.name,
    mimeType: m.mimeType,
    version: m.version,
    webViewLink: m.webViewLink,
    trashed: m.trashed === true,
    ...(m.size !== undefined ? { size: Number(m.size) } : {}),
  };
}

export async function fetchBytes(
  token: string,
  fileId: string,
  plan: ExportPlan,
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array> {
  const id = encodeURIComponent(fileId);
  const url =
    plan.kind === 'export'
      ? `${DRIVE_API}/files/${id}/export?${new URLSearchParams({ mimeType: 'application/pdf' })}`
      : `${DRIVE_API}/files/${id}?alt=media`;
  const res = await fetchFn(url, { headers: auth(token), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (res.status === 404) throw new UpstreamGoneError();
  if (!res.ok) {
    const reason = await errorReason(res);
    if (res.status === 403 && reason === 'exportSizeLimitExceeded') throw new ExportTooLargeError();
    throw new Error(`drive fetch failed: ${res.status}${reason ? ` ${reason}` : ''}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function watchFile(
  token: string,
  fileId: string,
  channelId: string,
  address: string,
  channelTok: string,
  expirationMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ resourceId: string; expiration: number }> {
  const res = await fetchFn(`${DRIVE_API}/files/${encodeURIComponent(fileId)}/watch`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: channelId,
      type: 'web_hook',
      address,
      token: channelTok,
      expiration: expirationMs,
    }),
    signal: short(),
  });
  if (res.status === 404) throw new UpstreamGoneError();
  if (!res.ok) throw await failure('drive watch', res);
  const json = (await res.json()) as { resourceId?: string; expiration?: string | number };
  const expiration = Number(json.expiration);
  if (!json.resourceId || !Number.isFinite(expiration)) {
    throw new Error(`drive watch returned an incomplete response: ${res.status}`);
  }
  return { resourceId: json.resourceId, expiration };
}

export async function stopChannel(
  token: string,
  channelId: string,
  resourceId: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchFn(`${DRIVE_API}/channels/stop`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: channelId, resourceId }),
    signal: short(),
  });
  if (res.status === 404) return;
  if (!res.ok) throw await failure('drive channel stop', res);
}

export async function revokeToken(token: string, fetchFn: typeof fetch = fetch): Promise<void> {
  const res = await fetchFn(REVOKE_URL, form({ token }));
  if (res.status === 400 && (await errorReason(res.clone())) === 'invalid_token') return; // already revoked
  if (!res.ok) throw await failure('google token revoke', res);
}
