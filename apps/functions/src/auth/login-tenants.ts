import { getAuth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';

/** One login of the person: its uid and its tenants. */
export interface LoginAccount {
  uid: string;
  tenants: string[];
}

/**
 * The badge per tenant of the person's logins (design 2026-12-13-kring-portal-push-badge-design
 * §5, P3): the sum of the ledger sums of that tenant's accounts. A tenant whose ledgers are all
 * unknown (the app never wrote one) is left out — the switcher then shows no count.
 */
export function loginTenantBadges(accounts: LoginAccount[], sums: Map<string, number | undefined>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { uid, tenants } of accounts) {
    const sum = sums.get(uid);
    if (sum === undefined || !Number.isFinite(sum)) continue;
    for (const tenant of new Set(tenants)) out[tenant] = (out[tenant] ?? 0) + Math.max(0, Math.trunc(sum));
  }
  return out;
}

/**
 * The tenants the caller's person can actually log in to: every non-archived `users/{uid}` doc of
 * the same personKey whose Firebase Auth account exists and is not disabled. Shared by
 * `listMyLoginTenants` (tenant switcher) and `listMyDiaryPullOptions` (spec 1.77).
 * Returns `{ personKey: '', tenants: [] }` when the caller has no personKey; `tenants` is sorted.
 */
export async function loginTenantsOf(
  db: Firestore,
  uid: string,
): Promise<{ personKey: string; tenants: string[]; accounts: LoginAccount[] }> {
  const ownSnap = await db.collection('users').doc(uid).get();
  const personKey = (ownSnap.data()?.['personKey'] as string) ?? '';
  if (!personKey) return { personKey: '', tenants: [], accounts: [] };

  const snap = await db
    .collection('users')
    .where('personKey', '==', personKey)
    .where('isArchived', '==', false)
    .get();

  const tenants = new Set<string>();
  const accounts: LoginAccount[] = [];
  await Promise.all(snap.docs.map(async doc => {
    // The caller's own account is signed in right now — no need to ask Auth about it.
    if (doc.id !== uid) {
      try {
        const authUser = await getAuth().getUser(doc.id);
        if (authUser.disabled) return;
      } catch {
        // No Firebase Auth account (or deleted) → that user doc cannot be logged into.
        return;
      }
    }
    const own = ((doc.data()['tenants'] as string[]) ?? []).filter(t => !!t);
    own.forEach(t => tenants.add(t));
    accounts.push({ uid: doc.id, tenants: own });
  }));

  return { personKey, tenants: [...tenants].sort(), accounts };
}
