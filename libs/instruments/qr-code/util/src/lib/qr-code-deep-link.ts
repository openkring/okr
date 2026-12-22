import { ALIAS_TARGET_ROUTES } from '@okr/system-alias-util';

/**
 * Canonical deep link to a record's detail page, for a printed QR code (spec 3.66 «Deep links»).
 *
 * The route segment comes from `ALIAS_TARGET_ROUTES`, the checked modelType → detail-route map that
 * `alias-target-routes.spec.ts` verifies against the route catalogue — so a QR code is only ever built
 * for a model that really has a detail route, and no call site hand-concatenates a path.
 *
 * `origin` must be the tenant's public origin (`publicAppOrigin`), never `window.location.origin`:
 * a code printed from `nx serve` must not point to localhost.
 *
 * Returns '' when the model type has no detail route or an argument is empty.
 */
export function buildModelDeepLink(origin: string, modelType: string, okey: string): string {
  const segment = ALIAS_TARGET_ROUTES[modelType];
  const base = origin.trim().replace(/\/+$/, '');
  if (!segment || !base || !okey) return '';
  return `${base}/${segment}/${encodeURIComponent(okey)}`;
}

/**
 * Identity of a record's QR short link (`AliasModel.original`): `resolveAlias` returns the existing code for
 * it, so the same record always gets the same printed code. Prefixed `qr.` so it never collides with another
 * feature's identity in the same space (e.g. the calendar's `schedulePoll.<id>`).
 */
export function qrAliasOriginal(modelType: string, okey: string): string {
  return `qr.${modelType}.${okey}`;
}
