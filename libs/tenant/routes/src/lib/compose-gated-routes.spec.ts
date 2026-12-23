import { ApplicationRef, provideZonelessChangeDetection, runInInjectionContext, signal } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { DefaultUrlSerializer, Router, type ActivatedRouteSnapshot, type CanActivateFn, type Route, type RouterStateSnapshot, type UrlTree } from '@angular/router';
import type { Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { isAdminGuard, isAuthenticatedGuard, isPrivilegedGuard } from '@okr/auth-feature';
import { AppStore } from '@okr/shared-feature';
import { FeatureStore } from '@okr/tenant-feature';
import { FEATURE_BLOCKS, urlResolves } from '@okr/tenant-util';

import { composeGatedFeatureRoutes, markedFeatureBlock } from './compose-gated-routes';
import { FEATURE_ROUTES, type BlockRoutes } from './feature-catalogue';

const ROOT_URL = '/public/welcome';

/**
 * Stands in for the three things `isFeatureEnabledGuard` injects. `FeatureStore` and
 * `AppStore` are `signalStore({ providedIn: 'root' })` classes, i.e. usable as plain DI
 * tokens, so a `useValue` override is enough — instantiating the real ones would drag in
 * Firestore (`FeatureRolloutService`, `AppConfigService`) and turn a route-composition test
 * into an integration test of the data layer. `Router` is stubbed down to `parseUrl` alone,
 * backed by the REAL `DefaultUrlSerializer` so the redirect target is a genuine `UrlTree`
 * rather than a string. `settled: true` throughout: WHETHER the gate waits is
 * `feature-enabled.guard.spec.ts`'s subject, this file's is what it decides once it has.
 *
 * `createApplication`, NOT `TestBed` and no longer a bare `Injector.create`. `TestBed`
 * compiles a test NgModule and walks every JIT-compiled Angular class this spec's import
 * graph has pulled in — `@okr/tenant-feature`'s barrel exports `FeaturePicker`, an Ionic
 * standalone component — and blows up in `applyProviderOverridesInScope` with "Cannot read
 * properties of null (reading 'ngModule')". A bare `Injector.create` was enough while the
 * guard was synchronous, but it has no `ChangeDetectionScheduler`, so the `toObservable` the
 * guard now uses to wait for `FeatureStore.settled` throws NG0201 inside `effect()`.
 * `createApplication` gives a real environment injector without compiling a module scope.
 */
async function appFor(effective: string[]): Promise<ApplicationRef> {
  const serializer = new DefaultUrlSerializer();
  return createApplication({
    providers: [
      provideZonelessChangeDetection(),
      { provide: Router, useValue: { parseUrl: (url: string): UrlTree => serializer.parse(url) } },
      { provide: FeatureStore, useValue: { settled: signal(true), effective: signal(new Set(effective)) } },
      { provide: AppStore, useValue: { fbUser: signal({ uid: 'u1' }), appConfig: () => ({ rootUrl: ROOT_URL }) } },
    ],
  });
}

/**
 * The verdict of the FEATURE gate alone — `canActivate[0]`, which the two ordering tests
 * below independently prove is the guard composition prepended. The rest of the chain is
 * deliberately not run: `isAuthenticatedGuard` returns an Observable over Firebase Auth and
 * the role guards read `AppStore.currentUser()`, none of which a route-composition test has
 * any business standing up — and when the feature gate blocks, the router never reaches
 * them either.
 *
 * `appRef.tick()` flushes the effect behind the guard's `toObservable`; the `toBeDefined`
 * doubles as a hang check, since `settled` is stubbed true and the verdict is therefore owed
 * on the first flush.
 */
function featureVerdict(route: Route, appRef: ApplicationRef): true | UrlTree {
  const guard = (route.canActivate ?? [])[0] as CanActivateFn;
  expect(guard, 'fragment has no canActivate — composition did not gate it').toBeTypeOf('function');
  const result = runInInjectionContext(appRef.injector, () =>
    guard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot));

  let verdict: true | UrlTree | undefined;
  (result as Observable<true | UrlTree>).subscribe(v => { verdict = v; });
  appRef.tick();

  expect(verdict, 'guard did not resolve although the effective set was settled').toBeDefined();
  return verdict as true | UrlTree;
}

/**
 * `BlockRoutes.routes` is a FACTORY — every call rebuilds the fragments, and with them the
 * `isAdminGuard()` closures and `loadComponent` thunks inside. Calling it once and pinning
 * the result is what makes the by-reference assertions below mean anything; comparing two
 * separate invocations would compare different function objects and fail for the wrong
 * reason.
 */
function pin(block: BlockRoutes): { original: Route[]; gated: Route[] } {
  const original = block.routes();
  return { original, gated: composeGatedFeatureRoutes([{ id: block.id, routes: () => original }]) };
}

/**
 * The composed fragment a NAMED block contributes at a given top-level path. Not a lookup
 * over the whole table: two blocks legitimately own a top-level `public` fragment
 * (`calevent`'s `/public/calendar` and `cms`'s `/public/:id`), so a `find` by path alone
 * would silently answer about the wrong block.
 */
function fragmentOf(blockId: string, path: string): Route {
  const block = FEATURE_ROUTES.find(b => b.id === blockId);
  expect(block, `no FEATURE_ROUTES entry '${blockId}'`).toBeDefined();
  const hit = pin(block as BlockRoutes).gated.find(r => r.path === path);
  expect(hit, `block '${blockId}' owns no top-level fragment '${path}'`).toBeDefined();
  return hit as Route;
}

const allBlockIds = (): string[] => FEATURE_BLOCKS.map(b => b.id);

describe('composeGatedFeatureRoutes', () => {
  /**
   * THE RULING THIS WHOLE FUNCTION EXISTS FOR. The repo owner set the quiz to
   * `defaultAvailability: 'disabled'` on 2026-08-04 intending `/quiz` to disappear, and the
   * block deliberately KEEPS its route fragment (disabling is not deleting). The ruling was
   * recorded on the whole-domain `games` block then and moved to its own `quiz` block in the
   * 2026-09-27 per-game split, which is why this test names `quiz` on both axes now. With
   * the ungated `composeFeatureRoutes` from `@okr/tenant-util` — which is what
   * `feature-catalogue.spec.ts` calls, and therefore the obvious thing to copy — `/quiz`
   * would stay reachable behind nothing but `isAuthenticatedGuard` and the ruling would do
   * nothing at all.
   */
  it('a route belonging to a block the tenant does not have is NOT reachable', async () => {
    const appRef = await appFor(allBlockIds().filter(id => id !== 'quiz'));
    const verdict = featureVerdict(fragmentOf('quiz', 'quiz'), appRef);

    expect(verdict).not.toBe(true);
    expect(String(verdict)).toBe(ROOT_URL);
  });

  it('the same route IS reachable for a tenant that has the block', async () => {
    expect(featureVerdict(fragmentOf('quiz', 'quiz'), await appFor(['games', 'quiz']))).toBe(true);
  });

  /**
   * `core: true` bypasses ENABLEMENT inside `effectiveFeatures`, never ROLLOUT — a core
   * block whose `feature-rollout/<id>` doc says `disabled` (or deny-lists the tenant) drops
   * out of `effective()` and must then be unreachable. That is the "kill a broken core block
   * without a redeploy" lever, and it only exists if the guard is applied to core blocks
   * too. `cms` is `core: true`; `/private` is a fragment only `cms` owns.
   */
  it('a core: true block is gated as well (rollout can still kill it)', async () => {
    expect(FEATURE_BLOCKS.find(b => b.id === 'cms')?.core).toBe(true);

    const withoutCms = await appFor(allBlockIds().filter(id => id !== 'cms'));
    expect(featureVerdict(fragmentOf('cms', 'private'), withoutCms)).not.toBe(true);

    expect(featureVerdict(fragmentOf('cms', 'private'), await appFor(['cms']))).toBe(true);
  });

  /**
   * Order matters twice over: the feature gate must run FIRST (so a tenant without the block
   * is redirected before a role check can leak that the feature exists), and the fragment's
   * own guards must survive unchanged AFTER it — not reordered, not replaced. A synthetic
   * block keeps the guard identities checkable by reference.
   */
  it('preserves the fragment\'s own guards, in order, after the feature guard', () => {
    const admin = isAdminGuard();
    const [route] = composeGatedFeatureRoutes([{
      id: 'x',
      routes: (): Route[] => [{ path: 'x', canActivate: [isAuthenticatedGuard, admin] }],
    }]);

    expect(route.canActivate).toHaveLength(3);
    expect(route.canActivate?.[1]).toBe(isAuthenticatedGuard);
    expect(route.canActivate?.[2]).toBe(admin);
    expect(route.canActivate?.[0]).not.toBe(isAuthenticatedGuard);
    expect(route.canActivate?.[0]).not.toBe(admin);
  });

  /**
   * The same invariant over the REAL catalogue rather than one synthetic fragment: for every
   * top-level fragment of every block, the composed `canActivate` must be exactly the
   * original array with one guard prepended. Catches a partial application (some blocks
   * gated, some not) and a guard dropped or reordered during composition — neither of which
   * the synthetic test above would see.
   */
  it('every top-level fragment of every block is gated, with its original guards intact', () => {
    const defects: string[] = [];

    FEATURE_ROUTES.forEach(block => {
      const { original, gated } = pin(block);
      if (gated.length !== original.length) {
        defects.push(`${block.id}: fragment count ${original.length} → ${gated.length}`);
        return;
      }
      original.forEach((before, i) => {
        const after = gated[i].canActivate ?? [];
        const own = before.canActivate ?? [];
        // A redirect is passed through ungated — see the next test.
        if (before.redirectTo !== undefined) {
          if (gated[i].canActivate !== undefined) defects.push(`${block.id}[${i}] '${before.path}': redirect got a guard`);
          return;
        }
        if (after.length !== own.length + 1) {
          defects.push(`${block.id}[${i}] '${before.path}': ${own.length} guard(s) → ${after.length}`);
          return;
        }
        own.forEach((guard, g) => {
          if (after[g + 1] !== guard) defects.push(`${block.id}[${i}] '${before.path}': guard ${g} changed`);
        });
      });
    });

    expect(defects).toEqual([]);
  });

  /**
   * A top-level REDIRECT must stay ungated: Angular rejects `redirectTo` together with
   * `canActivate` at bootstrap (NG04014) — the whole app fails to start. Redirects run before
   * guards anyway, and the target route carries its own gate. Spec 1.100 added the first such
   * fragment (`invoice-aging` → `accounting/:books/aging`).
   */
  it('passes a top-level redirect through without a guard', () => {
    const redirect = { path: 'old', redirectTo: '/new' };
    const block = { id: 'finance', routes: () => [redirect] };
    const [composed] = composeGatedFeatureRoutes([block]);
    expect(composed).toBe(redirect);
    expect(composed.canActivate).toBeUndefined();
  });

  /**
   * The gate is applied to the top-level fragment ONLY, never pushed down into `children`: a
   * child inherits its ancestor's `canActivate`, so duplicating it would cost an extra
   * `inject`/`Set.has` per segment and buy nothing. Also pins that a child's OWN guards come
   * through untouched — the `whiteboard` block's list child carries `isPrivilegedGuard` (the
   * `user` list child used to, until spec 1.101 phase 4 made it `isAdminGuard()`).
   *
   * That example used to be `cms`'s `/page` child; ruling R-6 (2026-08-05) swapped it to
   * `isContentAdminGuard()`, a FACTORY whose every call mints a fresh closure — nothing left to
   * compare by reference. `isPrivilegedGuard` is a plain `CanActivateFn` registered uncalled and
   * stays identity-comparable, which is the whole point of this assertion.
   */
  it('does not touch children (the subtree is passed through by reference) unless a child is marked with a block', () => {
    const hasMarker = (routes: Route[] | undefined): boolean =>
      (routes ?? []).some(r => markedFeatureBlock(r) !== undefined || hasMarker(r.children));
    FEATURE_ROUTES.forEach(block => {
      const { original, gated } = pin(block);
      original.forEach((before, i) => {
        if (hasMarker(before.children)) return; // the finance shell — see 'finance split gates'
        expect(gated[i].children, `${block.id} '${before.path}'`).toBe(before.children);
      });
    });

    expect(fragmentOf('whiteboard', 'whiteboard').children?.[0].canActivate).toEqual([isPrivilegedGuard]);
  });

  /**
   * The `presentation` block: the editor and the presenter view (speaker notes are an editor tool)
   * carry `isContentAdminGuard()`; print and player stay on the fragment's `isAuthenticatedGuard`.
   * The factory mints a fresh closure per call, so only the guard count is comparable.
   */
  it('presentation: edit and presenter children carry a content-admin guard, print and player none', () => {
    const children = fragmentOf('presentation', 'presentation').children ?? [];
    const byPath = (p: string) => children.find(c => c.path === p);
    expect(byPath('edit/:presentationKey')?.canActivate).toHaveLength(1);
    expect(byPath('presenter/:presentationKey')?.canActivate).toHaveLength(1);
    expect(byPath('print/:presentationKey')?.canActivate).toBeUndefined();
    expect(byPath(':presentationKey')?.canActivate).toBeUndefined();
  });

  /** Nothing is dropped: one composed fragment per fragment the catalogue declares. */
  it('composes every block\'s fragments and no others', () => {
    const declared = FEATURE_ROUTES.reduce((n, b) => n + b.routes().length, 0);
    expect(composeGatedFeatureRoutes(FEATURE_ROUTES)).toHaveLength(declared);
  });
});

/**
 * The finance split (owner decision 2026-11-10, plan 2 Task 7b): Kostenrechnung, Spesen/OCR and Anlagen are
 * paid options of their own, so their screens must be gated by their own block — a tenant that pays for
 * Buchhaltung alone must not reach them through `finance`'s gate. Inside the accounting shell this is a
 * per-child gate (`data.featureBlock`), so the shell itself stays ONE route.
 */
describe('finance split gates', () => {
  const routesOf = (id: string): Route[] => (FEATURE_ROUTES.find(b => b.id === id) as BlockRoutes).routes();
  const SHELL = 'accounting/:accountingTenantId';
  const shellChild = (path: string): Route => {
    const child = fragmentOf('finance', SHELL).children?.find(c => c.path === path);
    expect(child, `no shell child '${path}'`).toBeDefined();
    return child as Route;
  };

  it('a route of expense is gated by expense, not finance', async () => {
    expect(routesOf('finance').some(r => r.path === 'expense')).toBe(false);
    const withoutExpense = await appFor(allBlockIds().filter(id => id !== 'expense'));
    expect(featureVerdict(fragmentOf('expense', 'expense'), withoutExpense)).not.toBe(true);
    expect(featureVerdict(fragmentOf('expense', 'expense'), await appFor(['finance', 'expense']))).toBe(true);
  });

  it('Kostenstellen and Übersicht share the same shell routeConfig (one shell, no re-init)', () => {
    const shells = composeGatedFeatureRoutes(FEATURE_ROUTES).filter(r => r.path === SHELL);
    expect(shells).toHaveLength(1);
    const paths = (shells[0].children ?? []).map(c => c.path);
    expect(paths).toEqual(expect.arrayContaining(['overview', 'cost-center', 'budget', 'allocation', 'assets', 'depreciation-run']));
  });

  it.each([
    ['cost-center', 'cost-accounting'], ['budget', 'cost-accounting'], ['allocation', 'cost-accounting'],
    ['assets', 'asset'], ['depreciation-run', 'asset'],
  ])('a tenant without the block is redirected from the shell child %s (%s)', async (path, block) => {
    const child = shellChild(path);
    expect(featureVerdict(child, await appFor(['finance']))).not.toBe(true);
    expect(String(featureVerdict(child, await appFor(['finance'])))).toBe(ROOT_URL);
    expect(featureVerdict(child, await appFor(['finance', block]))).toBe(true);
  });

  it('keeps a marked child\'s own guards after its block gate, and leaves unmarked shell children ungated', () => {
    const own = isAdminGuard();
    const [frag] = composeGatedFeatureRoutes([{ id: 'x', routes: (): Route[] => [{
      path: 'x', children: [{ path: 'a', data: { featureBlock: 'y' }, canActivate: [own] }, { path: 'b' }],
    }] }]);
    expect(frag.children?.[0].canActivate).toHaveLength(2);
    expect(frag.children?.[0].canActivate?.[1]).toBe(own);
    expect(frag.children?.[1].canActivate).toBeUndefined();
    expect(shellChild('overview').canActivate).toBeUndefined();
  });

  it.each([
    ['/accounting/scs/cost-center/c-cost-center'], ['/accounting/scs/assets'], ['/accounting/scs/overview'],
    ['/my-cost-centers/scs'], ['/annual-accounts'], ['/expense/all/c-expense'], ['/accounting-ocr-rules/scs/ocr-rule-context'],
  ])('%s still resolves against the composed table', (url) => {
    expect(urlResolves(composeGatedFeatureRoutes(FEATURE_ROUTES), url)).toBe(true);
  });
});
