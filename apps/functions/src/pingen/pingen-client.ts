// apps/functions/src/pingen/pingen-client.ts
//
// Minimal Pingen REST client (letters). Plain `fetch`, injected so tests never touch the network.
//
// Pinned against https://api.pingen.com/documentation (OpenAPI 2.0.0, checked 2026-11-09):
//   - Token (client credentials): POST {identity}/auth/access-tokens, form-urlencoded
//     grant_type=client_credentials, client_id, client_secret, optional scope.
//     identity = https://identity.pingen.com (production) | https://identity-staging.pingen.com (staging).
//     Response { token_type: 'Bearer', expires_in, access_token }.
//   - Resource API: https://api.pingen.com (production) | https://api-staging.pingen.com (staging).
//   - Staging is a fully separate environment with its own account and client ids.
//   - Rate limit 300 requests/minute; 429 carries Retry-After.
import { defineSecret } from 'firebase-functions/params';
import type { PostOptions } from '@okr/shared-models';

// Set with: firebase functions:secrets:set PINGEN_CLIENT_ID / PINGEN_CLIENT_SECRET / PINGEN_ORGANISATION_ID
// The organisation id is a secret, not a defineString: a string param without a default makes `firebase deploy`
// prompt for it, which blocks every scripted deploy (see auth/login-with-login-id.ts and srv/shared.ts).
export const pingenClientId = defineSecret('PINGEN_CLIENT_ID');
export const pingenClientSecret = defineSecret('PINGEN_CLIENT_SECRET');
export const pingenOrganisationId = defineSecret('PINGEN_ORGANISATION_ID');

/**
 * The Pingen environment every function talks to. A code constant, not a deploy parameter: production is switched
 * on by a deliberate commit (this line -> 'production', with the production secrets set) after the staging run of
 * spec 1.150, never by a value someone types at deploy time.
 */
export const PINGEN_ENV: 'staging' | 'production' = 'production';

const HOSTS = {
  staging: { api: 'https://api-staging.pingen.com', identity: 'https://identity-staging.pingen.com' },
  production: { api: 'https://api.pingen.com', identity: 'https://identity.pingen.com' },
} as const;

/** Refresh the token this long before it expires. */
const TOKEN_SAFETY_MS = 60_000;

export class PingenError extends Error {
  constructor(message: string, public readonly status: number, public readonly retryable: boolean, public readonly retryAfterSeconds?: number) {
    super(message);
    this.name = 'PingenError';
  }
}

export interface PingenLetter {
  id: string;
  status: string;
  /** NaN while Pingen has not counted the pages yet (null at creation with auto_send) */
  filePages: number;
  /** CHF decimal as Pingen returns it (not Rappen); NaN while Pingen has not priced the letter yet (null at creation). */
  priceValue: number;
  priceCurrency: string;
}

export interface PingenClient {
  createLetter(input: { pdf: Buffer; fileName: string; options: PostOptions; idempotencyKey: string }): Promise<PingenLetter>;
  /** One letter as it is now: Pingen prices a held or auto_send letter only after its creation (price_value null until then). */
  getLetter(letterId: string): Promise<PingenLetter>;
  /** billingBalance and missingCredits are decimals in `currency` (CHF) as Pingen returns them, not Rappen. */
  readOrganisation(): Promise<{ billingBalance: number; missingCredits: number; currency: string }>;
}

export interface PingenClientDeps {
  fetch: typeof fetch;
  now: () => number;
  clientId: string;
  clientSecret: string;
  organisationId: string;
  env: 'staging' | 'production';
}

// 429 and 5xx (and network failures, status 0) can succeed on retry; other 4xx cannot.
const isRetryable = (status: number): boolean => status === 429 || status >= 500;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A numeric attribute; null / missing / '' is NaN (Number(null) would be a false 0). */
const numberOrNaN = (v: unknown): number => (v === null || v === undefined || v === '' ? NaN : Number(v));

export function makePingenClient(deps: PingenClientDeps): PingenClient {
  const hosts = HOSTS[deps.env];
  let token: { value: string; expiresAt: number } | undefined;

  async function send(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await deps.fetch(url, init);
    } catch (e) {
      throw new PingenError(`Pingen request failed: ${(e as Error).message}`, 0, true);
    }
    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after'));
      // Only status and Pingen's error code/title: the body can echo recipient data (privacy).
      let reason = '';
      try {
        const first = ((await res.json()) as Json)['errors']?.[0] as Json | undefined;
        reason = [first?.['code'], first?.['title']].filter(v => typeof v === 'string' || typeof v === 'number').join(' ');
      } catch {
        /* body unreadable or not JSON */
      }
      throw new PingenError(`Pingen ${init.method ?? 'GET'} ${new URL(url).pathname} -> ${res.status}${reason ? ` ${reason}` : ''}`, res.status, isRetryable(res.status), Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
    }
    return res;
  }

  async function accessToken(): Promise<string> {
    if (token && deps.now() < token.expiresAt - TOKEN_SAFETY_MS) return token.value;
    const res = await send(`${hosts.identity}/auth/access-tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: deps.clientId, client_secret: deps.clientSecret }).toString(),
    });
    const body = await readJson(res);
    const value = body['access_token'];
    const expiresIn = Number(body['expires_in']);
    if (typeof value !== 'string' || !value || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new PingenError('Pingen token response invalid', 200, true);
    }
    token = { value, expiresAt: deps.now() + expiresIn * 1000 };
    return value;
  }

  /** A 200 whose body is not the expected JSON is a transient server problem, not a caller error. */
  async function readJson(res: Response): Promise<Json> {
    try {
      const body = (await res.json()) as unknown;
      if (body && typeof body === 'object') return body as Json;
    } catch {
      /* fall through */
    }
    throw new PingenError('Pingen response is not valid JSON', res.status, true);
  }

  async function api(path: string, init: RequestInit = {}, extra: Record<string, string> = {}): Promise<Json> {
    const call = async () => send(`${hosts.api}${path}`, { ...init, headers: { Authorization: `Bearer ${await accessToken()}`, ...extra } });
    let res: Response;
    try {
      res = await call();
    } catch (e) {
      if (!(e instanceof PingenError) || e.status !== 401) throw e;
      token = undefined; // revoked or expired early: re-authenticate once, retry once
      res = await call();
    }
    return readJson(res);
  }

  const attributes = (body: Json): Json => {
    const a = body['data']?.['attributes'];
    if (!a || typeof a !== 'object') throw new PingenError('Pingen response lacks data.attributes', 200, true);
    return a as Json;
  };

  const letterOf = (body: Json): PingenLetter => {
    const a = attributes(body);
    const d = body['data'] as Json;
    return {
      id: String(d['id']),
      status: String(a['status']),
      filePages: numberOrNaN(a['file_pages']),
      priceValue: numberOrNaN(a['price_value']),
      priceCurrency: typeof a['price_currency'] === 'string' ? a['price_currency'] : '',
    };
  };

  return {
    async createLetter({ pdf, fileName, options, idempotencyKey }) {
      const upload = attributes(await api('/file-upload'));
      await send(String(upload['url']), { method: 'PUT', body: new Uint8Array(pdf) });
      const body = await api(
        `/organisations/${encodeURIComponent(deps.organisationId)}/deliveries/letters`,
        {
          method: 'POST',
          body: JSON.stringify({
            data: {
              type: 'letters',
              attributes: {
                file_original_name: fileName,
                file_url: upload['url'],
                file_url_signature: upload['url_signature'],
                address_position: 'right',
                auto_send: true,
                delivery_product: options.deliveryProduct,
                print_mode: options.printMode,
                print_spectrum: options.printSpectrum,
              },
            },
          }),
        },
        { 'Content-Type': 'application/vnd.api+json', 'Idempotency-Key': idempotencyKey }
      );
      return letterOf(body);
    },

    async getLetter(letterId) {
      return letterOf(await api(`/organisations/${encodeURIComponent(deps.organisationId)}/deliveries/letters/${encodeURIComponent(letterId)}`));
    },

    async readOrganisation() {
      const a = attributes(await api(`/organisations/${encodeURIComponent(deps.organisationId)}`));
      return { billingBalance: Number(a['billing_balance']), missingCredits: Number(a['missing_credits']), currency: String(a['billing_currency']) };
    },
  };
}
