// Our own service account (spec 1.228, Plan E): the identity our functions run as, so their work can be told from a
// stranger's. SECURITY_RUNTIME_SA overrides it, else the metadata server gives the identity of this function.
import { logger } from 'firebase-functions/v2';
import { safeErrorCode } from '../_shared/error-code';

const METADATA_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email';
const METADATA_MS = 1000;

let runtimeAccount: string | undefined;

/** Forgets the cached identity (tests). */
export function resetRuntimeAccount(): void {
  runtimeAccount = undefined;
}

/** True for the email of any Google service account. Pure. */
export const isServiceAccount = (email: string): boolean => /@([a-z0-9-]+\.)*gserviceaccount\.com$/i.test(email);

/** Our own service account; '' when unknown (asked again with the next call). `caller` names the function in the log. Never throws. */
export async function runtimeAccountOf(caller: string): Promise<string> {
  const override = (process.env['SECURITY_RUNTIME_SA'] ?? '').trim();
  if (override) return override;
  if (runtimeAccount) return runtimeAccount;
  try {
    const res = await fetch(METADATA_URL, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(METADATA_MS) });
    const email = res.ok ? (await res.text()).trim() : '';
    if (/^[^\s@<>]+@[^\s@<>]+$/.test(email)) runtimeAccount = email;
    else logger.warn(`${caller}: own service account unknown (${res.status})`);
  } catch (error) {
    logger.warn(`${caller}: own service account unknown (${safeErrorCode(error)})`);
  }
  return runtimeAccount ?? '';
}
