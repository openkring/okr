/**
 * Pure part of scripts/seed-crm-rollout.mjs (spec 1.209 §4.10, final review C1).
 *
 * NO LONGER NEEDED since 2026-12-11: `crm` is `ga` for every tenant. AVAILABILITY follows the catalogue so a
 * re-run on a missing doc cannot take the block away from the other tenants. What it was for:
 *
 * The `crm` block was `beta`, so `resolveAvailability` offers it only to tenants listed in
 * `feature-rollout/crm.allowTenants`. `business → crm` does NOT help: `effectiveFeatures`
 * filters every block, dependencies included, through its own rollout doc. Without this doc
 * `kring` loses `/prospect` and the `prospect-all` menu row on release.
 */
export const DOC_ID = 'crm';
export const AVAILABILITY = 'ga';
export const REQUIRED_TENANTS = ['kring'];
export const REASON = 'spec 1.209 §4.10 — CRM (ga since 2026-12-11)';
export const UPDATED_BY = 'scripts/seed-crm-rollout.mjs';

export const USAGE = 'Usage: node scripts/seed-crm-rollout.mjs [--dry-run | --apply]\n  default: dry run, nothing is written.';

/** yyyyMMdd StoreDate in local time, like the other scripts/*.mjs (no TS date helpers in a .mjs script). */
export function storeDate(d = new Date()) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/** CLI args → { apply } or { error }. Dry run is the default. */
export function parseArgs(args) {
  const known = ['--apply', '--dry-run'];
  if (args.some((a) => !known.includes(a))) return { error: USAGE };
  if (args.includes('--apply') && args.includes('--dry-run')) return { error: USAGE };
  return { apply: args.includes('--apply') };
}

const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/**
 * The doc to merge into `feature-rollout/crm`, or `null` when nothing needs writing.
 * Idempotent: an existing doc keeps its allow/deny lists, availability and reason; only the
 * missing required tenants are appended. A required tenant on the deny-list is reported, not
 * silently removed (an operator put it there).
 *
 * @param existing the current doc data, or undefined when it does not exist
 * @param now      the StoreDate (yyyyMMdd) to stamp into `updatedAt`
 * @returns {{ write: object | null, warnings: string[] }}
 */
export function planRollout(existing, now) {
  const warnings = [];
  if (!existing) {
    return {
      write: {
        availability: AVAILABILITY, allowTenants: [...REQUIRED_TENANTS], denyTenants: [],
        reason: REASON, updatedAt: now, updatedBy: UPDATED_BY,
      },
      warnings,
    };
  }
  const allow = arr(existing.allowTenants);
  const deny = arr(existing.denyTenants);
  for (const t of REQUIRED_TENANTS) {
    if (deny.includes(t)) warnings.push(`${t} is on denyTenants — it stays withheld; remove it by hand if intended`);
  }
  if (existing.availability && existing.availability !== AVAILABILITY) {
    warnings.push(`availability is '${existing.availability}', not '${AVAILABILITY}' — left as is`);
  }
  const missing = REQUIRED_TENANTS.filter((t) => !allow.includes(t));
  if (missing.length === 0) return { write: null, warnings };
  return {
    write: {
      availability: existing.availability ?? AVAILABILITY,
      allowTenants: [...allow, ...missing],
      denyTenants: deny,
      reason: existing.reason || REASON,
      updatedAt: now,
      updatedBy: UPDATED_BY,
    },
    warnings,
  };
}
