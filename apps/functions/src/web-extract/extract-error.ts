import { BlockedUrlError, isBlockedUrlError } from '../_gateway/ssrf';

import type { ExtractErrorCode } from '@okr/web-extract-util';

/** Why a website could not be read (spec 1.230 §4.1). Carries no URL and no page content. */
export class ExtractError extends Error {
  public constructor(public readonly code: ExtractErrorCode) {
    super(`web-extract: ${code}`);
    this.name = 'ExtractError';
  }
}

/** The error code of an HTTP status, or undefined when the answer is usable. */
export function statusError(status: number): ExtractErrorCode | undefined {
  if (status >= 200 && status < 300) return undefined;
  if (status === 404 || status === 410) return 'gone';
  if (status === 401 || status === 403 || status === 429 || status === 451) return 'refused';
  return 'unavailable';
}

/** Walks the `cause` chain (axios → follow-redirects → node) and returns every `code` and message on it. */
function facts(err: unknown): { codes: string[]; messages: string[] } {
  const codes: string[] = [];
  const messages: string[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 6 && cur && typeof cur === 'object'; i++) {
    const { code, message, cause } = cur as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof code === 'string') codes.push(code);
    if (typeof message === 'string') messages.push(message);
    cur = cause;
  }
  return { codes, messages };
}

/** Maps anything thrown while downloading to an ExtractError. */
export function toExtractError(err: unknown): ExtractError {
  if (err instanceof ExtractError) return err;
  const { codes, messages } = facts(err);
  if (err instanceof BlockedUrlError || isBlockedUrlError(err)) {
    // the guard reports an unknown host and an internal host with the same class
    return new ExtractError(messages.some((m) => m.includes('does not resolve')) ? 'notFound' : 'invalid');
  }
  if (codes.includes('ENOTFOUND')) return new ExtractError('notFound');
  if (codes.some((c) => c.includes('CERT') || c.startsWith('UNABLE_TO_') || c.startsWith('ERR_TLS') || c.startsWith('ERR_SSL') || c === 'EPROTO')) {
    return new ExtractError('insecure');
  }
  return new ExtractError('unavailable');
}
