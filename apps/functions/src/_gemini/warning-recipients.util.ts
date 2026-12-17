import { OPERATOR_TENANT_ID, publicAppOrigin } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { logger } from 'firebase-functions/v2';

const PAGE_PATH = '/aoc/gemini';

/** The person keys of the operator admins among the given `users` documents, once each. */
export function operatorPersonKeys(users: Record<string, unknown>[]): string[] {
  const keys = new Set<string>();
  for (const user of users) {
    const personKey = user['personKey'];
    if (isOperatorUserData(user) && typeof personKey === 'string' && personKey) keys.add(personKey);
  }
  return [...keys];
}

/**
 * One address per person, no duplicates (case-insensitive), nobody without one. A person whose lookup fails is skipped
 * and logged without name or address; the others still get their mail.
 */
export async function collectAddresses(personKeys: string[], emailFor: (personKey: string) => Promise<string>): Promise<string[]> {
  const addresses = new Map<string, string>();
  let failed = 0;
  for (const personKey of personKeys) {
    try {
      const email = await emailFor(personKey);
      if (email && !addresses.has(email.toLowerCase())) addresses.set(email.toLowerCase(), email);
    } catch {
      failed++; // the error text may carry the person or the address
    }
  }
  if (failed > 0) logger.error(`gemini warning: the address of ${failed} operator admin(s) could not be read`);
  return [...addresses.values()];
}

/** The absolute link to the Gemini page on the operator's own app (from its app-config `appDomain`). */
export function pageUrlFor(appDomain: string | undefined): string {
  return `${publicAppOrigin(appDomain, OPERATOR_TENANT_ID)}${PAGE_PATH}`;
}
