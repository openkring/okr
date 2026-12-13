/** Project-wide Firebase Hosting site suffix — identical across every site in `bkaiser-org`. */
export const FIREBASE_HOSTING_SUFFIX = '54aef';

/** Slice of `AppConfig` the switcher needs, per tenant. */
export interface TenantConfigMeta {
  appName?: string;
  logoUrl?: string;
  appDomain?: string;
}

/** A single tile in the app-switcher grid. */
export interface TenantSwitcherEntry {
  tenantId: string;
  label: string;
  logoUrl: string; // raw app-config path; resolved to a full imgix URL in the grid component
  url: string;
  isCurrent: boolean;
  /** Open chat, tasks and invitations of the person's account there (portal design 2026-12-13); absent at 0 or unknown. */
  badge?: number;
}

/**
 * The target app URL for a tenant. Prefers a configured custom domain, otherwise derives the
 * Firebase Hosting URL by convention: `https://{tenantId}-app-{SUFFIX}.web.app`.
 */
export function resolveTenantAppUrl(tenantId: string, appDomain?: string): string {
  const domain = (appDomain ?? '').trim();
  if (domain) {
    return domain.startsWith('http') ? domain : `https://${domain}`;
  }
  return `https://${tenantId}-app-${FIREBASE_HOSTING_SUFFIX}.web.app`;
}

/**
 * Build the ordered switcher entries from the person's tenant memberships and the per-tenant
 * config map. Dedupes, drops empty ids, marks the current tenant, and sorts current-first then
 * alphabetically by label. Missing config falls back to the tenantId as label.
 */
export function buildSwitcherEntries(
  tenants: string[],
  currentTenantId: string,
  configs: Map<string, TenantConfigMeta>,
  badges: Record<string, number> = {},
): TenantSwitcherEntry[] {
  const unique = Array.from(new Set(tenants.filter((t) => !!t)));
  const entries: TenantSwitcherEntry[] = unique.map((tenantId) => {
    const cfg = configs.get(tenantId);
    return {
      tenantId,
      label: cfg?.appName?.trim() || tenantId,
      logoUrl: cfg?.logoUrl ?? '',
      url: resolveTenantAppUrl(tenantId, cfg?.appDomain),
      isCurrent: tenantId === currentTenantId,
      ...badgeField(badges[tenantId]),
    };
  });
  return entries.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}

/** A badge only for a positive, finite count. */
function badgeField(count: number | null | undefined): { badge?: number } {
  return typeof count === 'number' && Number.isFinite(count) && count > 0 ? { badge: Math.trunc(count) } : {};
}

/**
 * The count a chooser entry shows (portal design 2026-12-13 §8): the open tenant's live total, else
 * the device sync's count of a saved tenant, else the person's count from `listMyLoginTenants`.
 * `undefined` when there is nothing to show (0 or unknown).
 */
export function chooserBadgeFor(
  tenantId: string,
  currentTenantId: string,
  own: number | undefined,
  others: Record<string, number | null>,
  loginBadges: Record<string, number>,
): number | undefined {
  const count = tenantId === currentTenantId ? own : typeof others[tenantId] === 'number' ? others[tenantId] : loginBadges[tenantId];
  return badgeField(count).badge;
}
