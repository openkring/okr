// onCall that counts denied calls (spec 1.228 §4.8, Plan D): a `permission-denied`, `not-found` or
// `unauthenticated` answer is handed to recordDenial (self-bounded to 2 s, never throws) and then re-thrown as
// the SAME object. Every other outcome — a success, any other code, a plain Error, a thrown string — passes
// through untouched and records nothing. A success is never delayed.
//
// Deliberately light imports: every callable module loads this file, and many specs mock
// `firebase-functions/v2/https` with nothing but `onCall` (no HttpsError), so a denial is recognised by shape.
// The client IP comes from trustedClientIp, the parser clientIpOf/originOf (security/server-export.ts) wrap,
// without their geo/storage import chain.
import { onCall } from 'firebase-functions/v2/https';
import type { CallableOptions, CallableRequest, CallableResponse } from 'firebase-functions/v2/https';
import { DENIAL_CODES } from '@okr/security-event-util';
import type { DenialCode } from '@okr/security-event-util';
import { trustedClientIp } from '../forms/client-ip';
import { recordDenial } from '../security/denials';
import { isImpersonated } from './impersonation';

/** The denial code of a thrown value, recognised by shape (never `instanceof HttpsError`), else undefined. */
function denialCodeOf(err: unknown): DenialCode | undefined {
  const code: unknown = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === 'string' && (DENIAL_CODES as readonly string[]).includes(code) ? (code as DenialCode) : undefined;
}

/** `<name>:<op>` when `data.op` is one of the router's own ops, else `<name>`: a caller never invents a label. */
function labelOf(name: string, data: unknown, ops: readonly string[] | undefined): string {
  const op: unknown = typeof data === 'object' && data !== null ? (data as { op?: unknown }).op : undefined;
  return ops && typeof op === 'string' && ops.includes(op) ? `${name}:${op}` : name;
}

function ipOf(raw: { headers?: Record<string, string | string[] | undefined>; ip?: string } | undefined): string {
  try {
    return raw ? trustedClientIp(raw.headers?.['x-forwarded-for'], raw.ip) : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function record(name: string, code: DenialCode, request: CallableRequest<unknown>, ops: readonly string[] | undefined): Promise<void> {
  try {
    await recordDenial({
      label: labelOf(name, request.data, ops),
      code,
      uid: request.auth?.uid ?? '',
      ip: ipOf(request.rawRequest),
      impersonated: isImpersonated({ impersonatedBy: request.auth?.token?.['impersonatedBy'] }),
      // no tenant claim is minted in this project (esign/shared.ts): recordDenial falls back to the users doc
      tenantId: '',
    });
  } catch {
    // recordDenial never throws; this only guards the denial against a broken recorder
  }
}

/**
 * `onCall(options, handler)` that counts denials under `name` (the export name), or `name:op` for a router
 * whose `ops` contain `request.data.op`. Handler arguments, return value and thrown errors pass through as is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function onSecureCall<T = any, R = any>(
  name: string,
  options: CallableOptions,
  handler: (request: CallableRequest<T>, response?: CallableResponse) => R | Promise<R>,
  ops?: readonly string[],
): ReturnType<typeof onCall<T, R>> {
  const secured = async (request: CallableRequest<T>, response?: CallableResponse): Promise<R> => {
    try {
      return await handler(request, response);
    } catch (err) {
      const code = denialCodeOf(err);
      if (code) await record(name, code, request as CallableRequest<unknown>, ops);
      throw err;
    }
  };
  return onCall<T, Promise<R>>(options, secured) as unknown as ReturnType<typeof onCall<T, R>>;
}
