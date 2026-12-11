/**
 * Pure planning of `migrate-newsletter-scopes.ts` (spec 1.213). No Firestore here.
 *
 * Every newsletter group (`kind: 'newsletter'`) that has no `newsletterScope` yet becomes a public newsletter of its
 * tenant's org (`parentModelType: 'org'`, `parentKey` = `tenants[0]`). Each such tenant needs the `newsletter` feature
 * block: stored in `enabledFeatures` and, because the block is `beta`, listed in `allowTenants` of its `feature-rollout`
 * doc (otherwise `effectiveFeatures` keeps it off and the website sign-up is refused).
 */

export const NEWSLETTER_BLOCK_ID = 'newsletter';
export const NEWSLETTER_SCOPE_PUBLIC = 'public';

export interface GroupInput {
  okey: string;
  kind?: string;
  name?: string;
  tenants?: string[];
  newsletterScope?: string;
}

export interface AppConfigInput {
  id: string;
  /** `undefined` = legacy doc with no field: every non-internal block is on already. */
  enabledFeatures?: string[];
}

export interface RolloutInput {
  allowTenants?: string[];
}

export interface GroupPatch {
  parentModelType: 'org';
  parentKey: string;
  parentName: string;
  newsletterScope: 'public';
}

export type MigrationChange =
  | { type: 'group'; groupKey: string; groupName: string; tenantId: string; patch: GroupPatch }
  | { type: 'enable-block'; tenantId: string }
  | { type: 'rollout-allow'; tenantIds: string[]; createDoc: boolean }
  | { type: 'warn'; message: string };

export interface MigrationInput {
  groups: GroupInput[];
  /** org name by org key (= tenant id) */
  orgNames: Record<string, string>;
  apps: AppConfigInput[];
  /** the `feature-rollout/newsletter` doc, `undefined` when it does not exist */
  rollout: RolloutInput | undefined;
}

export function planNewsletterMigration(input: MigrationInput): MigrationChange[] {
  const out: MigrationChange[] = [];
  const tenants: string[] = [];

  for (const g of input.groups) {
    if (g.kind !== 'newsletter') continue;
    const tenantId = g.tenants?.[0];
    // Tenants come from EVERY newsletter group, scoped or not: a half-applied run (groups stamped, block not
    // enabled) must still be repairable by running again.
    if (tenantId && !tenants.includes(tenantId)) tenants.push(tenantId);
    if (g.newsletterScope) continue;
    if (!tenantId) {
      out.push({ type: 'warn', message: `group ${g.okey} has no tenant, skipped` });
      continue;
    }
    const parentName = input.orgNames[tenantId];
    if (parentName === undefined) {
      out.push({ type: 'warn', message: `group ${g.okey}: org '${tenantId}' not found, skipped` });
      continue;
    }
    out.push({
      type: 'group', groupKey: g.okey, groupName: g.name ?? '', tenantId,
      patch: { parentModelType: 'org', parentKey: tenantId, parentName, newsletterScope: NEWSLETTER_SCOPE_PUBLIC },
    });
  }

  for (const tenantId of tenants) {
    const app = input.apps.find(a => a.id === tenantId);
    if (!app) {
      out.push({ type: 'warn', message: `app-config/${tenantId} not found, block not enabled` });
    } else if (Array.isArray(app.enabledFeatures) && !app.enabledFeatures.includes(NEWSLETTER_BLOCK_ID)) {
      out.push({ type: 'enable-block', tenantId });
    }
  }

  const allowed = new Set(input.rollout?.allowTenants ?? []);
  const missing = tenants.filter(t => !allowed.has(t));
  if (missing.length > 0 || (tenants.length > 0 && !input.rollout)) {
    out.push({ type: 'rollout-allow', tenantIds: missing, createDoc: !input.rollout });
  }
  return out;
}

/** One printable line per change. Never names a person: a group name is the newsletter's, not a person's. */
export function describeChange(c: MigrationChange): string {
  switch (c.type) {
    case 'group':
      return `groups/${c.groupKey} [${c.tenantId}] "${c.groupName}": newsletterScope=public, parent=org ${c.patch.parentKey} (${c.patch.parentName})`;
    case 'enable-block':
      return `app-config/${c.tenantId}: enabledFeatures += '${NEWSLETTER_BLOCK_ID}' (+ menu row, via applySelection)`;
    case 'rollout-allow':
      return `feature-rollout/${NEWSLETTER_BLOCK_ID}: ${c.createDoc ? 'CREATE (availability beta) with ' : ''}allowTenants += [${c.tenantIds.join(', ')}]`;
    case 'warn':
      return `WARN ${c.message}`;
  }
}
