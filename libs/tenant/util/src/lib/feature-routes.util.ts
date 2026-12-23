import type { Route } from '@angular/router';
import type { FeatureBlock, FeatureBlockSummary, MenuKeyNode, MenuSpec } from './feature-catalogue.types';

/**
 * Anything that owns a lazy Angular route fragment for one block. Deliberately NOT
 * `FeatureBlock` — that type is the Angular-free metadata half (see its doc comment);
 * the route half lives in `@okr/tenant-routes`'s `BlockRoutes`, which structurally
 * satisfies this. `composeFeatureRoutes` itself stays here (not in `tenant-routes`)
 * because it is a pure route-matching helper the route-coverage test needs regardless of
 * which side owns the data — only `import type { Route }` is Angular-touching, and type
 * imports are erased at compile time, so this never ships Angular code anywhere.
 */
export interface RouteSource {
  routes: () => unknown[];
}

/** Build a flat route table from block route fragments. Every fragment stays lazy. */
export function composeFeatureRoutes(sources: RouteSource[]): Route[] {
  return sources.flatMap(source => source.routes() as Route[]);
}

/**
 * EVERY block that declares a given `menuItems` doc id anywhere in its menu tree. A key can
 * legitimately be declared by more than one block — the "shared parent" pattern
 * (`cms-menu`/`aoc-menu`, see `cmsMenuParent`/`aocMenuParent` in `feature-blocks.ts`): each
 * owning block redeclares the same parent node with only its own children.
 *
 * This is the multi-owner-aware replacement `blockOfMenuKey` (below) is now built on top
 * of. It matters for real: `cms-menu` is declared by eight blocks (`aoc`, `cms`, `category`,
 * `geo`, `esign`, `pdf-template`, `document`, `forms`) — checking only the FIRST declaring
 * block would hide e.g. `category-all` the instant a tenant switches that first block off,
 * even though `category` is still fully effective (task 12 review round 3, found on
 * `aoc-menu`, which `aoc` alone declares since spec 1.101 phase 5).
 * Returns `[]` for a tenant-authored menu entry (not declared by any block), which is
 * never filtered.
 */
export function blockOwnersOfMenuKey(catalogue: readonly Pick<FeatureBlockSummary, 'id' | 'menu'>[], key: string): string[] {
  const hit = (specs: readonly MenuKeyNode[]): boolean =>
    specs.some(s => s.key === key || hit(s.children ?? []));
  return catalogue.filter(block => hit(block.menu)).map(b => b.id);
}

/**
 * Which block owns a given `menuItems` doc id? Returns the FIRST declaring block in
 * catalogue order — a representative owner, not necessarily the only one. Most callers
 * that need a correct VISIBILITY decision (is this key still effective for the tenant?)
 * should use `blockOwnersOfMenuKey` instead and check whether ANY owner is effective; see
 * its doc comment for why checking only the first owner is a real bug for a shared-parent
 * key. Kept for callers that only need a single representative id (e.g. reporting).
 */
export function blockOfMenuKey(catalogue: readonly Pick<FeatureBlockSummary, 'id' | 'menu'>[], key: string): string | undefined {
  return blockOwnersOfMenuKey(catalogue, key)[0];
}

/**
 * Every non-empty `url` declared anywhere in the catalogue's menu specs, from `navigate`
 * entries ONLY. `MenuSpec.action` is `'navigate' | 'sub' | 'context' | 'call' | 'toggle'`
 * (`feature-catalogue.types.ts`) — only `navigate` carries a router path. `sub`/`context`
 * wrapper docs carry no `url` at all, but `call`/`toggle` docs DO carry a non-empty `url`
 * that is NOT a route: it's an action verb (`'add'`, `'exportRaw'`, `'toggleEditMode'`, ...)
 * the owning list/page component's own handler dispatches on, read straight off the live
 * `menuItems` Firestore doc. Those values are correct data — copy them verbatim — and must
 * be excluded here, not blanked in the catalogue: `menu-seed.util.ts`'s
 * `STRUCTURAL_FIELDS` includes `url` and rewrites it on every seed, so an empty `url` on a
 * `call` entry would ship as a real seed value and silently break that menu item's action
 * dispatch on the next seed against a live tenant. See `feature-routes.util.spec.ts` for
 * the pinning test.
 */
export function collectMenuUrls(catalogue: FeatureBlock[]): string[] {
  const urls: string[] = [];
  const visit = (spec: MenuSpec): void => {
    if (spec.action === 'navigate' && spec.url) urls.push(spec.url);
    (spec.children ?? []).forEach(visit);
  };
  catalogue.forEach(b => b.menu.forEach(visit));
  return urls;
}

const segmentsOf = (url: string): string[] => url.split('/').filter(Boolean);

/**
 * Does `url` resolve against `routes`? A `:param` segment matches any single segment.
 * Deliberately simple — it exists to catch a menu entry pointing at a route the bundle
 * does not ship, which is the p13 failure mode, not to reimplement the Angular matcher.
 */
export function urlResolves(routes: Route[], url: string): boolean {
  // Empty for 'sub'/'context' wrapper entries (no url at all). A non-empty url here is
  // guaranteed to be a real router path IF the caller sourced it from `collectMenuUrls` —
  // that's where the `action === 'navigate'` filter lives, deliberately upstream of this
  // function, because `urlResolves` is also called directly (e.g. from tests) against an
  // arbitrary url and has no `MenuSpec`/`action` in scope to filter on here. `call`/
  // `toggle` entries carry a non-route action-verb payload in `url` and must never reach
  // this function through `collectMenuUrls`.
  if (!url) return true;

  const match = (candidates: Route[], segments: string[]): boolean => {
    if (segments.length === 0) return true;

    for (const route of candidates) {
      const routeSegments = segmentsOf(route.path ?? '');
      if (routeSegments.length > segments.length) continue;

      const head = segments.slice(0, routeSegments.length);
      const fits = routeSegments.every((rs, i) => rs.startsWith(':') || rs === head[i]);
      if (!fits) continue;

      const rest = segments.slice(routeSegments.length);
      if (rest.length === 0) return true;
      if (match(route.children ?? [], rest)) return true;
    }
    return false;
  };

  return match(routes, segmentsOf(url));
}
