import { inject } from '@angular/core';
import { CanActivateFn, CanMatchFn, Route, Router } from '@angular/router';
import { isAdminGuard } from '@okr/auth-feature';
import { ENV } from '@okr/shared-config';
import { OPERATOR_TENANT_ID } from '@okr/shared-util-core';
import { loadOperatorSettingsPage } from '@okr/tenant-feature';

/**
 * Matches only while the app runs as the operator tenant; for any other tenant the url falls through to the app's `**`
 * route. `canMatch`, not `canActivate`: the iOS portal serves every tenant from one route table.
 */
const isOperatorTenant: CanMatchFn = () => inject(ENV).tenantId === OPERATOR_TENANT_ID;

/**
 * A guard, not `redirectTo`: Angular rejects `redirectTo` next to `canMatch` (NG04014), and only its dev builds say so, by
 * not starting at all.
 */
const websitesRedirectGuard: CanActivateFn = () => inject(Router).parseUrl('/operator/websites/all/websites-review-context');

/**
 * Operator-only tools (spec 1.101 §6), the targets of the operator cards in `AOC_AREAS`. Deliberately NOT in the feature
 * catalogue: no feature block, not in the picker. Only two route tables contain them: bka-app and the runtime build of
 * kring-app (the iOS portal, spec 1.179), which runs as tenant bka too and so shows the same cards.
 * The callables and firestore.rules behind them refuse every tenant but bka on the server.
 */
export const OPERATOR_ROUTES: Route[] = [
  { path: 'operator/allocation', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/aoc-feature').then(m => m.AocTenantAllocation) },
  // Chat-Wartung for the operator (spec 1.101 phase 4). bka does not enable the `chat` block, so the catalogue route
  // `/chat/maintenance` is gated away there. Lazy: @okr/chat-feature pulls matrix-js-sdk.
  { path: 'operator/chat', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/chat-feature').then(m => m.ChatMaintenance) },
  // The settings of every tenant (spec 1.174 §9.2).
  { path: 'operator/settings', canActivate: [isAdminGuard()], loadComponent: loadOperatorSettingsPage },
  // Security events of every tenant (spec 1.228 §6.2). `:eventKey` is the push deep link: it opens that event's detail
  // over the list.
  { path: 'operator/security', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/security-event-feature').then(m => m.SecurityEventList) },
  { path: 'operator/security/:eventKey', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/security-event-feature').then(m => m.SecurityEventList) },
  // Every tenant website with its state (spec 1.223).
  { path: 'operator/websites', pathMatch: 'full' as const, canActivate: [websitesRedirectGuard], children: [] },
  { path: 'operator/websites/:listId/:contextMenuName', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/cms-website-feature').then(m => m.WebsiteReviewList) },
].map(route => ({ ...route, canMatch: [isOperatorTenant] }));
