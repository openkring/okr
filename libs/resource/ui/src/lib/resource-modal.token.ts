import { InjectionToken, Injector, Type } from '@angular/core';
import type { AvatarInfo } from '@okr/shared-models';

/** Resolves the resource edit modal's component class on demand. A loader, not the class: the modal
 *  lives in @okr/resource-feature, which depends on @okr/relationship-ownership-feature — the ownership
 *  lists open the modal through this token so that the dependency stays one-way.
 *  Provide it as `() => a dynamic import of the feature lib resolving ResourceEditModal`. */
export type ResourceEditModalLoader = () => Promise<Type<unknown>>;
export const RESOURCE_EDIT_MODAL = new InjectionToken<ResourceEditModalLoader>('ResourceEditModal');

/** Files a damage report («Schaden melden») on a rowing boat — the Logbuch's report flow, prefilled with
 *  this boat. It lives in the trips feature lib; the resource and ownership lists reach it through this token
 *  (a loader, like RESOURCE_EDIT_MODAL) so that neither depends on the trips lib. `injector` is the
 *  caller's: the reporter builds its own short-lived TripStore below it.
 *  The routes provide it as a dynamic import of the trips feature lib resolving reportBoatDamage. */
export type BoatDamageReporter = (injector: Injector, boat: AvatarInfo) => Promise<void>;
export type BoatDamageReporterLoader = () => Promise<BoatDamageReporter>;
export const BOAT_DAMAGE_REPORTER = new InjectionToken<BoatDamageReporterLoader>('BoatDamageReporter');
