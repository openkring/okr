// apps/functions/src/infomaniak/infomaniak-client.ts
//
// Minimal Infomaniak REST client (Service Mail redirections). Plain `fetch`, injected so tests never touch the network.
//
// Pinned against https://developer.infomaniak.com/docs/api (Service Mail > Redirections, checked 2026-11-29):
//   - Base https://api.infomaniak.com, header `Authorization: Bearer <token>`, JSON bodies.
//   - Every response is an envelope { result: 'success' | 'error' | 'asynchronous', data } (error: { result: 'error', error: { code, description } }).
//   - {service_mail} is the integer id of the mail hosting; {redirection_id} is a string (UUID).
//   - GET    /1/mail_hostings/{service_mail}/redirections                  list; optional ?search= (min 3 chars), ?page=
//            data: Redirection[]
//   - POST   /1/mail_hostings/{service_mail}/redirections                  body { name, targets: string[] (min 1) }; 201, data: true
//            (the created redirection is NOT returned: it is read back through the list)
//   - GET    /1/mail_hostings/{service_mail}/redirections/{redirection_id} show; data: Redirection
//   - PUT    /1/mail_hostings/{service_mail}/redirections/{redirection_id} body { targets: string[] (min 1) }; data: boolean
//            (replaces the WHOLE target list)
//   - DELETE /1/mail_hostings/{service_mail}/redirections/{redirection_id} data: boolean
//   - PUT    .../redirections/{redirection_id}/enable                      (not used here)
//   - PUT    .../redirections/{redirection_id}/send-confirmation-requests  no body; mails every unconfirmed target
//   - There are NO per-target endpoints: add/remove a target = read the redirection, PUT the changed full list.
//   - Redirection { id, name (= local part), created_at, updated_at, state,
//       address { id, address (full 'name@domain'), state }, targets: Target[],
//       send_confirmation_requests_enabled, send_confirmation_requests_state }
//     Target { id, address (target email), optin_code, optin_expires_at, opted_in_at (unix seconds once the owner
//       confirmed), created_at, updated_at, state }. The docs do not enumerate Target.state, so "confirmed" is
//       derived from `opted_in_at` being set.
//   - Rate limit 60 requests/minute (callers stay sequential).
import { defineSecret } from 'firebase-functions/params';

// Set with: firebase functions:secrets:set INFOMANIAK_API_TOKEN / INFOMANIAK_ACCOUNT_ID
// The account id is only used by the domain operations, not by the mail client below.
export const infomaniakApiToken = defineSecret('INFOMANIAK_API_TOKEN');
export const infomaniakAccountId = defineSecret('INFOMANIAK_ACCOUNT_ID');

const BASE_URL = 'https://api.infomaniak.com';

export class InfomaniakError extends Error {
  constructor(message: string, public readonly status: number, public readonly retryable: boolean, public readonly conflict: boolean) {
    super(message);
    this.name = 'InfomaniakError';
  }
}

export interface ProviderRedirection {
  id: string;
  /** Full address, e.g. praesident@club.ch */
  address: string;
  targets: { email: string; confirmed: boolean }[];
}

export interface InfomaniakClient {
  listRedirections(hostingId: string): Promise<ProviderRedirection[]>;
  createRedirection(hostingId: string, localPart: string, targets: string[]): Promise<ProviderRedirection>;
  addTarget(hostingId: string, redirectionId: string, email: string): Promise<void>;
  /** Throws when `email` is the only target (the API requires at least one); delete the redirection instead. */
  removeTarget(hostingId: string, redirectionId: string, email: string): Promise<void>;
  /** A redirection that is already gone (404) counts as deleted. */
  deleteRedirection(hostingId: string, redirectionId: string): Promise<void>;
  /** The API resends to every unconfirmed target of the redirection; `email` is not sent. */
  resendConfirmation(hostingId: string, redirectionId: string, email: string): Promise<void>;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const isRetryable = (status: number): boolean => status === 429 || status >= 500;

const toRedirection = (r: Json): ProviderRedirection => ({
  id: String(r['id']),
  address: String(r['address']?.address ?? ''),
  targets: ((r['targets'] as Json[] | undefined) ?? []).map((t) => ({ email: String(t['address']), confirmed: !!t['opted_in_at'] })),
});

export function createInfomaniakClient(token: string, fetchFn: typeof fetch = fetch): InfomaniakClient {
  const request = async (method: string, path: string, body?: unknown, okOn404 = false): Promise<Json | undefined> => {
    const res = await fetchFn(`${BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (okOn404 && res.status === 404) return undefined;
    let parsed: Json = {};
    try {
      parsed = (await res.json()) as Json;
    } catch {
      /* non-JSON body: handled through the status below */
    }
    const detail = String(parsed['error']?.description ?? parsed['error']?.code ?? res.statusText ?? '');
    if (!res.ok) {
      const conflict = res.status === 409 || (res.status === 422 && /already exist/i.test(detail));
      throw new InfomaniakError(`Infomaniak ${method} ${path} -> ${res.status} ${detail}`.trim(), res.status, isRetryable(res.status), conflict);
    }
    if (parsed['result'] === 'error') {
      throw new InfomaniakError(`Infomaniak ${method} ${path} -> error ${detail}`.trim(), res.status, false, false);
    }
    return parsed;
  };

  const base = (hostingId: string): string => `/1/mail_hostings/${encodeURIComponent(hostingId)}/redirections`;

  const list = async (hostingId: string): Promise<ProviderRedirection[]> => {
    const res = await request('GET', base(hostingId));
    return ((res?.['data'] as Json[] | undefined) ?? []).map(toRedirection);
  };

  const show = async (hostingId: string, redirectionId: string): Promise<ProviderRedirection> => {
    const res = await request('GET', `${base(hostingId)}/${encodeURIComponent(redirectionId)}`);
    return toRedirection((res?.['data'] as Json) ?? {});
  };

  const putTargets = async (hostingId: string, redirectionId: string, targets: string[]): Promise<void> => {
    await request('PUT', `${base(hostingId)}/${encodeURIComponent(redirectionId)}`, { targets });
  };

  return {
    listRedirections: list,

    async createRedirection(hostingId, localPart, targets) {
      await request('POST', base(hostingId), { name: localPart, targets });
      const created = (await list(hostingId)).find((r) => r.address.split('@')[0]?.toLowerCase() === localPart.toLowerCase());
      if (!created) throw new InfomaniakError(`Infomaniak redirection ${localPart} not found after creation`, 0, true, false);
      return created;
    },

    async addTarget(hostingId, redirectionId, email) {
      const current = await show(hostingId, redirectionId);
      const emails = current.targets.map((t) => t.email);
      if (emails.some((e) => e.toLowerCase() === email.toLowerCase())) return;
      await putTargets(hostingId, redirectionId, [...emails, email]);
    },

    async removeTarget(hostingId, redirectionId, email) {
      const current = await show(hostingId, redirectionId);
      const emails = current.targets.map((t) => t.email);
      const rest = emails.filter((e) => e.toLowerCase() !== email.toLowerCase());
      if (rest.length === emails.length) return;
      if (rest.length === 0) throw new InfomaniakError('Infomaniak redirection needs at least one target; delete the redirection instead', 0, false, false);
      await putTargets(hostingId, redirectionId, rest);
    },

    async deleteRedirection(hostingId, redirectionId) {
      await request('DELETE', `${base(hostingId)}/${encodeURIComponent(redirectionId)}`, undefined, true);
    },

    async resendConfirmation(hostingId, redirectionId) {
      await request('PUT', `${base(hostingId)}/${encodeURIComponent(redirectionId)}/send-confirmation-requests`);
    },
  };
}
