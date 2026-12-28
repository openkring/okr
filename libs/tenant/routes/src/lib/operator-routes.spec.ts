import { Component, Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ActivatedRouteSnapshot, CanActivateFn, CanMatchFn, RouterStateSnapshot } from '@angular/router';
import { provideRouter, Router } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { AOC_AREAS } from '@okr/aoc-util';
import { ENV } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { OPERATOR_TENANT_ID } from '@okr/shared-util-core';
import { composeFeatureRoutes, urlResolves } from '@okr/tenant-util';

import { FEATURE_ROUTES } from './feature-catalogue';
import { OPERATOR_ROUTES } from './operator-routes';
import { UNGATED_ROUTES } from './ungated-routes';

const matchesFor = (tenantId: string): boolean[] => {
  const injector = Injector.create({ providers: [{ provide: ENV, useValue: { tenantId } }] });
  return OPERATOR_ROUTES.map(route => runInInjectionContext(injector, () =>
    (route.canMatch as CanMatchFn[]).every(guard => (guard as (...args: unknown[]) => unknown)(route, []) === true)));
};

@Component({ template: '' })
class Screen {}

/** The real routes in a real Router; only the screens (and their admin guard, tested below) are replaced by a stub. */
const routerFor = (tenantId: string): Router => {
  const routes = OPERATOR_ROUTES.map(route => route.loadComponent
    ? { ...route, canActivate: [], loadComponent: undefined, component: Screen }
    : route);
  TestBed.configureTestingModule({
    providers: [{ provide: ENV, useValue: { tenantId } }, provideRouter([...routes, { path: '**', component: Screen }])],
  });
  return TestBed.inject(Router);
};

describe('OPERATOR_ROUTES', () => {
  // Angular validates the table in dev builds only, and a rejected one leaves the app blank (NG04014).
  it('is a configuration the Router accepts', () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const router = TestBed.inject(Router);
    expect(() => router.resetConfig(OPERATOR_ROUTES)).not.toThrow();
  });

  it('/operator/websites leads the operator tenant to the review list', async () => {
    const router = routerFor(OPERATOR_TENANT_ID);
    await router.navigateByUrl('/operator/websites');
    expect(router.url).toBe('/operator/websites/all/websites-review-context');
  });

  it('/operator/websites falls through to the not-found route for any other tenant', async () => {
    const router = routerFor('scs');
    await router.navigateByUrl('/operator/websites');
    expect(router.url).toBe('/operator/websites');
    expect(router.routerState.snapshot.root.firstChild?.routeConfig?.path).toBe('**');
  });

  // A card without a route is a 404: the iOS portal showed bka's operator cards but had none of these routes.
  it('together with the shared routes opens every AOC card', () => {
    const routes = [...OPERATOR_ROUTES, ...composeFeatureRoutes(FEATURE_ROUTES), ...UNGATED_ROUTES];
    const urls = AOC_AREAS.flatMap(card => 'route' in card.target ? [card.target.route] : []);
    expect(urls.filter(url => !urlResolves(routes, url))).toEqual([]);
  });

  it('match for the operator tenant only', () => {
    expect(matchesFor(OPERATOR_TENANT_ID).every(Boolean)).toBe(true);
    expect(matchesFor('kring').some(Boolean)).toBe(false);
    expect(matchesFor('scs').some(Boolean)).toBe(false);
  });

  it('every screen is admin-only', () => {
    for (const route of OPERATOR_ROUTES.filter(r => r.loadComponent)) {
      const admits = (roles: Record<string, boolean>): boolean => {
        const injector = Injector.create({ providers: [{ provide: AppStore, useValue: { currentUser: () => ({ roles }) } }] });
        return (route.canActivate as CanActivateFn[]).every(guard =>
          runInInjectionContext(injector, () => guard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot)) === true);
      };
      expect(admits({ admin: true }), route.path).toBe(true);
      expect(admits({ privileged: true, contentAdmin: true }), route.path).toBe(false);
    }
  });
});
