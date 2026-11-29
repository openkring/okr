// apps/functions/src/infomaniak/infomaniak-client.ts
//
// Minimal Infomaniak REST client (Service Mail redirections). Plain `fetch`, injected so tests never touch the network.
//
// Pinned against https://developer.infomaniak.com/docs/api (Service Mail > Redirections, checked 2026-11-29):
//   - Base https://api.infomaniak.com, header `Authorization: Bearer <token>`, JSON bodies.
//   - Every response is an envelope { result: 'success' | 'error' | 'asynchronous', data } (error: { result: 'error', error: { code, description } }).
//   - {service_mail} is the integer id of the mail hosting; {redirection_id} is a string (UUID).
//   - GET    /1/mail_hostings/{service_mail}/redirections                  list; query: search (min 3 chars), page (default 1),
//            per_page (min 1, no documented maximum; we ask for 100), order_by, order. data: Redirection[]
//            Paging fields relied on (top level of the envelope, present when paginating): `page` (current), `pages` (total).
//            The list is read page by page until page >= pages (or `pages` is absent).
//   - POST   /1/mail_hostings/{service_mail}/redirections                  body { name, targets: string[] (min 1) }; 201, data: true
//            (the created redirection is NOT returned: it is read back through the list)
//   - GET    /1/mail_hostings/{service_mail}/redirections/{redirection_id} show; data: Redirection
//   - PUT    /1/mail_hostings/{service_mail}/redirections/{redirection_id} body { targets: string[] (min 1) }; data: boolean
//            (replaces the WHOLE target list)
//   - DELETE /1/mail_hostings/{service_mail}/redirections/{redirection_id} data: boolean
//   - PUT    .../redirections/{redirection_id}/enable                      (not used here)
//   - PUT    .../redirections/{redirection_id}/send-confirmation-requests  no body; mails every unconfirmed target
//   - There are NO per-target endpoints: a target change is one PUT with the full list (setTargets).
//   - Redirection { id, name (= local part), created_at, updated_at, state,
//       address { id, address (full 'name@domain'), state }, targets: Target[],
//       send_confirmation_requests_enabled, send_confirmation_requests_state }
//     Target { id, address (target email), optin_code, optin_expires_at, opted_in_at (unix seconds once the owner
//       confirmed), created_at, updated_at, state }. The docs do not enumerate Target.state, so "confirmed" is
//       derived from `opted_in_at` being set (unverified against the live API).
//   - Rate limit 60 requests/minute (callers stay sequential).
import { defineSecret } from 'firebase-functions/params';

// Set with: firebase functions:secrets:set INFOMANIAK_API_TOKEN / INFOMANIAK_ACCOUNT_ID
// The account id is only used by the domain operations, not by the mail client below.
export const infomaniakApiToken = defineSecret('INFOMANIAK_API_TOKEN');
export const infomaniakAccountId = defineSecret('INFOMANIAK_ACCOUNT_ID');

const BASE_URL = 'https://api.infomaniak.com';
const PER_PAGE = 100;
/** Safety stop against a paging loop that never ends. */
const MAX_PAGES = 100;

export class InfomaniakError extends Error {
  /**
   * `unknownOutcome`: the create was accepted but could not be read back, so the redirection may exist without the
   * caller knowing its id. Set by createRedirection's read-back and by a 5xx or network failure on the create POST itself.
   */
  constructor(
    message: string, public readonly status: number, public readonly retryable: boolean, public readonly conflict: boolean,
    public readonly unknownOutcome = false,
  ) {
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
  /** One PUT with the full target list. An empty list throws without calling the API (it needs at least one); delete the redirection instead. */
  setTargets(hostingId: string, redirectionId: string, targets: string[]): Promise<void>;
  /** A redirection that is already gone (404) counts as deleted. */
  deleteRedirection(hostingId: string, redirectionId: string): Promise<void>;
  /** The API resends to every unconfirmed target of the redirection. */
  resendConfirmation(hostingId: string, redirectionId: string): Promise<void>;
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
    let parsed: Json | undefined;
    try {
      parsed = (await res.json()) as Json;
    } catch {
      /* non-JSON body: handled below */
    }
    if (parsed === null || typeof parsed !== 'object') parsed = undefined;
    const detail = String(parsed?.['error']?.description ?? parsed?.['error']?.code ?? res.statusText ?? '');
    if (!res.ok) {
      const conflict = res.status === 409 || (res.status === 422 && /already exist/i.test(detail));
      throw new InfomaniakError(`Infomaniak ${method} ${path} -> ${res.status} ${detail}`.trim(), res.status, isRetryable(res.status), conflict);
    }
    if (parsed?.['result'] !== 'success') {
      throw new InfomaniakError(`Infomaniak ${method} ${path} -> unexpected body (result ${String(parsed?.['result'])}) ${detail}`.trim(), res.status, false, false);
    }
    return parsed;
  };

  const base = (hostingId: string): string => `/1/mail_hostings/${encodeURIComponent(hostingId)}/redirections`;

  const list = async (hostingId: string): Promise<ProviderRedirection[]> => {
    const all: ProviderRedirection[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await request('GET', `${base(hostingId)}?page=${page}&per_page=${PER_PAGE}`);
      all.push(...((res?.['data'] as Json[] | undefined) ?? []).map(toRedirection));
      const pages = Number(res?.['pages']);
      if (!Number.isFinite(pages) || page >= pages) return all;
    }
    throw new InfomaniakError(`Infomaniak redirection list exceeds ${MAX_PAGES} pages`, 0, false, false);
  };

  const putTargets = async (hostingId: string, redirectionId: string, targets: string[]): Promise<void> => {
    await request('PUT', `${base(hostingId)}/${encodeURIComponent(redirectionId)}`, { targets });
  };

  return {
    listRedirections: list,

    async createRedirection(hostingId, localPart, targets) {
      try {
        await request('POST', base(hostingId), { name: localPart, targets });
      } catch (e) {
        // A 5xx or a network failure/timeout on the POST itself: the redirection may exist without us knowing. A 4xx
        // (including a conflict) was refused, so that outcome is known.
        if (e instanceof InfomaniakError) {
          if (e.status >= 500) throw new InfomaniakError(e.message, e.status, true, false, true);
          throw e;
        }
        throw new InfomaniakError(`Infomaniak POST ${base(hostingId)} failed before a response (${e instanceof Error ? e.name : typeof e})`, 0, true, false, true);
      }
      let listed: ProviderRedirection[];
      try {
        listed = await list(hostingId);
      } catch (e) {
        if (!(e instanceof InfomaniakError)) throw e;
        throw new InfomaniakError(`${e.message} (read-back after creating ${localPart})`, e.status, true, false, true);
      }
      const created = listed.find((r) => r.address.split('@')[0]?.toLowerCase() === localPart.toLowerCase());
      if (!created) throw new InfomaniakError(`Infomaniak redirection ${localPart} not found after creation`, 0, true, false, true);
      return created;
    },

    async setTargets(hostingId, redirectionId, targets) {
      if (targets.length === 0) throw new InfomaniakError('Infomaniak redirection needs at least one target; delete the redirection instead', 0, false, false);
      await putTargets(hostingId, redirectionId, targets);
    },

    async deleteRedirection(hostingId, redirectionId) {
      await request('DELETE', `${base(hostingId)}/${encodeURIComponent(redirectionId)}`, undefined, true);
    },

    async resendConfirmation(hostingId, redirectionId) {
      await request('PUT', `${base(hostingId)}/${encodeURIComponent(redirectionId)}/send-confirmation-requests`);
    },
  };
}

/** An error as safe to log: the provider message can echo a target address, so only its kind and status are kept. */
export const describeError = (e: unknown): string =>
  e instanceof InfomaniakError ? `InfomaniakError ${e.status}` : e instanceof Error ? e.name : typeof e;
