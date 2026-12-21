import { inject, Injectable } from "@angular/core";
import { combineLatest, map, Observable, of } from "rxjs";

import { ENV } from "@okr/shared-config";
import { FirestoreService } from "@okr/shared-data-access";
import { I18nService } from "@okr/shared-i18n";
import { LocationCollection, LocationModel, UserModel } from "@okr/shared-models";
import { SharedPlaceType } from "@okr/shared-constants";
import { SYSTEM_TENANT } from "@okr/shared-util-core";

import { getLocationIndex, locationListQueries, mergeLocationLists } from "@okr/location-util";
import { PFX } from "./scope";
import { TimezoneService } from "./timezone.service";

@Injectable({
    providedIn: 'root'
})
export class LocationService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly timezoneService = inject(TimezoneService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
  });

  private readonly tenantId = this.env.tenantId;

  /*-------------------------- CRUD operations --------------------------------*/
  /**
   * Create a new location in the database.
   * @param location the LocationModel to store in the database
   * @param quiet drops the confirmation toast for a caller that sums up the outcome itself; errors still toast
   * @returns the document id of the newly created location
   */
  public async create(location: LocationModel, currentUser?: UserModel, quiet = false): Promise<string | undefined> {
    location.index = getLocationIndex(location);
    await this.timezoneService.fill(location);
    return await this.firestoreService.createModel<LocationModel>(
      LocationCollection, location, quiet ? undefined : this.i18n.create_conf(), this.i18n.create_error(), currentUser);
  }

  /**
   * Lookup a location in the database by its document id and return it as an Observable.
   * @param key the document id of the location
   * @returns an Observable of the LocationModel
   */
  public read(key: string): Observable<LocationModel | undefined> {
    return this.firestoreService.readTenantModel<LocationModel>(LocationCollection, key, this.tenantId);
  }

  /**
   * Read several locations by key — the by-key fallback for places the lists leave out (shared places).
   * Duplicate and empty keys are dropped, missing or foreign documents are skipped.
   */
  public readMany(keys: string[]): Observable<LocationModel[]> {
    const unique = [...new Set(keys.filter(k => !!k))];
    if (!unique.length) return of([]);
    return combineLatest(unique.map(k => this.read(k))).pipe(
      map(found => found.filter((l): l is LocationModel => !!l)));
  }

  /**
   * Update a location in the database with new values.
   * @param location the LocationModel with the new values. Its key must be valid (in order to find it in the database)
   * @param currentUser the user performing the operation
   * @returns the document id of the updated location or undefined if the operation failed
   */
  public async update(location: LocationModel, currentUser?: UserModel): Promise<string | undefined> {
    location.index = getLocationIndex(location);
    await this.timezoneService.fill(location, true);
    return await this.firestoreService.updateModel<LocationModel>(LocationCollection, location, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
  }

  /**
   * Delete a location.
   * We are not actually deleting a location. We are just archiving it.
   * @param location the LocationModel to delete
   * @param currentUser the user performing the operation
   */
  public async delete(location: LocationModel, currentUser?: UserModel) {
    await this.firestoreService.deleteModel<LocationModel>(LocationCollection, location, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
  }

  /*-------------------------- LIST / QUERY / FILTER --------------------------------*/
  /**
   * The tenant's locations (own + shared `system` ones of the non-hierarchy types) with live updates.
   * The shared place hierarchy (continent … locality, ~13'000 documents) is NOT loaded here: browse it
   * with `listShared` / `listChildren`, and read a referenced place by key with `read`.
   */
  public list(type?: string, orderBy = 'address', sortOrder = 'asc'): Observable<LocationModel[]> {
    const lists$ = locationListQueries(this.tenantId, type).map(q =>
      this.firestoreService.searchData<LocationModel>(LocationCollection, q, orderBy, sortOrder));
    return combineLatest(lists$).pipe(map(lists => mergeLocationLists(lists, orderBy, sortOrder)));
  }

  /**
   * Same locations as `list()` as ONE consistent snapshot (server when online) — for a one-off pick
   * where `firstValueFrom(list())` could return the cache-first subset. Rejects when a read fails.
   */
  public async listOnce(orderBy = 'address', sortOrder = 'asc'): Promise<LocationModel[]> {
    const lists = await Promise.all(locationListQueries(this.tenantId).map(q =>
      this.firestoreService.getDataOnceStrict<LocationModel>(LocationCollection, q, orderBy, sortOrder)));
    return mergeLocationLists(lists, orderBy, sortOrder);
  }

  /**
   * Shared places of one hierarchy type, optionally only the children of `parentKey`
   * (e.g. the countries of a continent). With the default '' parentKey the roots are returned.
   */
  public listShared(type: SharedPlaceType, parentKey = ''): Observable<LocationModel[]> {
    return this.firestoreService.searchData<LocationModel>(LocationCollection, [
      { key: 'tenants', operator: 'array-contains-any', value: [this.tenantId, SYSTEM_TENANT] },
      { key: 'isArchived', operator: '==', value: false },
      { key: 'type', operator: '==', value: type },
      { key: 'parentKey', operator: '==', value: parentKey },
    ], 'name', 'asc');
  }

  /** The places directly below `parentKey` in the hierarchy, of any type. */
  public listChildren(parentKey: string): Observable<LocationModel[]> {
    return this.firestoreService.searchData<LocationModel>(LocationCollection, [
      { key: 'tenants', operator: 'array-contains-any', value: [this.tenantId, SYSTEM_TENANT] },
      { key: 'isArchived', operator: '==', value: false },
      { key: 'parentKey', operator: '==', value: parentKey },
    ], 'name', 'asc');
  }
}
