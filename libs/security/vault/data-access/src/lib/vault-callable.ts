import { getFunctions, httpsCallable } from 'firebase/functions';
import { activeFirebaseApp } from '@okr/shared-config';

/** Region of the `vault` callable (apps/functions/src/vault/vault-callable.ts). */
export const VAULT_CALLABLE_REGION = 'europe-west6';

/** Calls one op of the `vault` router callable. Never pass plaintext or key material. */
export async function callVault<R>(op: string, data: Record<string, unknown>): Promise<R> {
  const fn = httpsCallable<Record<string, unknown>, R>(getFunctions(activeFirebaseApp(), VAULT_CALLABLE_REGION), 'vault');
  return (await fn({ op, ...data })).data;
}
