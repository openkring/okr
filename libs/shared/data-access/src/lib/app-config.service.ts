import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

import { FirestoreService } from './firestore.service';
import { AppConfig, AppConfigCollection, FileTransferLimits } from '@okr/shared-models';
import { I18nService } from "@okr/shared-i18n";

import { PFX } from "./scope";

@Injectable({
  providedIn: 'root'
})
export class AppConfigService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly i18nService = inject(I18nService);

  // i18n
  protected readonly i18n = this.i18nService.translateAll({
    create_conf: PFX + 'appConfig.create.conf',
    create_error: PFX + 'appConfig.create.error',
    update_conf: PFX + 'appConfig.update.conf',
    delete_conf: PFX + 'appConfig.delete.conf',
  });

  /*-------------------------- CRUD operations --------------------------------*/
  /**
   * Create a new AppConfig in the database.
   * @param appConfig the application configuration to store in the database
   * @param key the document id of the AppConfig, if undefined a new random document id will be generated
   * @returns the document id of the newly created AppConfig or undefined if the operation failed
   */
  public async create(appConfig: AppConfig, key: string | undefined): Promise<string | undefined> {
    return this.firestoreService.createObject<AppConfig>(AppConfigCollection, key, appConfig, this.i18n.create_conf(), this.i18n.create_error());
  }

  /**
   * Lookup a AppConfig in the database and return it as an Observable.
   * @param key the document id of the AppConfig (= tenantId)
   * @returns an Observable of the AppConfig
   */
  public read(key: string | undefined): Observable<AppConfig | undefined> {
    return this.firestoreService.readObject<AppConfig>(AppConfigCollection, key);
  }

  /**
   * The tenants listed in the iOS portal's chooser (`listedInPortal`, spec 1.179 §6.2). `app-config`
   * is world-readable, so this works before any login. `complete` is false while the ids come from the
   * local cache only: that snapshot can hold just the app-configs this device happened to read.
   */
  public readListedTenantIds(): Observable<{ ids: string[]; complete: boolean }> {
    return this.firestoreService
      .searchDataWithMeta<AppConfig & { okey?: string }>(AppConfigCollection, [{ key: 'listedInPortal', operator: '==', value: true }], 'none')
      .pipe(map(({ items, fromCache, failed }) => ({
        ids: items.map((c) => c.okey).filter((id): id is string => !!id),
        complete: !fromCache || failed,
      })));
  }

  /**
   * Update an AppConfig in the database with new values.
   * @param appConfig the AppConfig with the new values.
   * @param key the document id of the AppConfig, must be valid (in order to find it in the database)
   * @param message the confirmation message to show in a toast after successful update
   * @returns the document id of the updated AppConfig or undefined if the operation failed
   */
  public async update(appConfig: AppConfig, key: string): Promise<string | undefined> {
    return await this.firestoreService.updateObject<AppConfig>(AppConfigCollection, key, appConfig, false, this.i18n.update_conf());
  }

  /**
   * Write only the given fields of `app-config/{tenantId}` (a merge, never the whole document), for the
   * tenant settings page (spec 1.174 §7). The caller passes the CHANGED fields only: building the patch from
   * a whole hydrated `AppConfig` would push whatever else that snapshot carries back into the document.
   *
   * `enabledFeatures` is dropped here, whatever the caller passes: it is the billing boundary and only a
   * callable may change it (`firestore.rules` refuses a client write to it). Fields that are `undefined` are
   * dropped too, because Firestore rejects them. Nothing left to write means no database call at all.
   *
   * `FirestoreService.updateObject` shows the one confirmation toast on success and the one error toast on
   * failure, so the caller adds none.
   *
   * @param tenantId the tenant whose config to patch — the doc id IS the tenantId
   * @param changes the changed fields and their new values
   * @returns the tenant id when written, or undefined when nothing was written or the write failed
   */
  public async patch(tenantId: string, changes: Partial<AppConfig>): Promise<string | undefined> {
    const fields = Object.fromEntries(
      Object.entries(changes).filter(([name, value]) => name !== 'enabledFeatures' && value !== undefined)) as Partial<AppConfig>;
    if (Object.keys(fields).length === 0) return undefined;
    return await this.firestoreService.updateObject<Partial<AppConfig>>(
      AppConfigCollection, tenantId, fields, false, this.i18n.update_conf());
  }

  /**
   * Write ONLY `hiddenMenuKeys` — the per-row menu opt-out (the fourth visibility gate).
   *
   * Deliberately a single-field `updateDoc` rather than {@link update}, which writes the whole
   * document back: the caller holds an `AppConfig` hydrated from a live stream, and writing all
   * of it would push whatever else that snapshot happens to carry. Here exactly one field moves.
   *
   * Client-writable on purpose. `firestore.rules` lets an admin of their OWN tenant
   * update `app-config` as long as `enabledFeatures` is untouched, because that field is the
   * billing boundary. `hiddenMenuKeys` is not: it can only hide rows of blocks the tenant has
   * already enabled, never enable anything. So this needs no callable and no functions deploy.
   *
   * @param tenantId the tenant whose config to patch — the doc id IS the tenantId
   * @param keys the complete next list; build it with `withHiddenKey` / `withoutHiddenKey`
   */
  public async setHiddenMenuKeys(tenantId: string, keys: string[]): Promise<string | undefined> {
    return await this.firestoreService.updateObject<Partial<AppConfig>>(
      AppConfigCollection, tenantId, { hiddenMenuKeys: keys }, false, this.i18n.update_conf());
  }

  /**
   * Patch the hidden model fields only (single-field write, like {@link setHiddenMenuKeys}). The whole
   * map is written, never a field path, because model keys such as `resource.rboat` contain dots.
   *
   * @param tenantId the tenant whose config to patch — the doc id IS the tenantId
   * @param modelFields the complete next map; build it with `withFieldVisibility`
   */
  public async setModelFields(tenantId: string, modelFields: Record<string, Record<string, boolean>>): Promise<string | undefined> {
    return await this.firestoreService.updateObject<Partial<AppConfig>>(
      AppConfigCollection, tenantId, { modelFields }, false, this.i18n.update_conf());
  }

  /**
   * Patch the hidden dashboard widgets only (single-field write, like {@link setHiddenMenuKeys}).
   *
   * @param tenantId the tenant whose config to patch — the doc id IS the tenantId
   * @param hiddenWidgets the complete next list of widget keys
   */
  public async setHiddenWidgets(tenantId: string, hiddenWidgets: string[]): Promise<string | undefined> {
    return await this.firestoreService.updateObject<Partial<AppConfig>>(
      AppConfigCollection, tenantId, { hiddenWidgets }, false, this.i18n.update_conf());
  }

  /**
   * Patch the task settings only (same single-field pattern as {@link setHiddenMenuKeys}).
   * Typed inline with `Pick<AppConfig, …>` rather than `@okr/project-task-util`'s `TaskSettings` — the
   * two are the same shape by construction, but `shared-data-access` must not import a
   * feature-domain util lib.
   *
   * @param tenantId the tenant whose config to patch — the doc id IS the tenantId
   * @param settings `{ taskArchiveDays }`
   */
  public async setTaskSettings(tenantId: string, settings: Pick<AppConfig, 'taskArchiveDays'>): Promise<string | undefined> {
    return await this.firestoreService.updateObject<Partial<AppConfig>>(
      AppConfigCollection, tenantId, { ...settings }, false, this.i18n.update_conf());
  }

  /**
   * Patch the cookie notice only (same single-field pattern as {@link setTaskSettings}): whether
   * the banner shows, and its text per language. `cookieBannerText` is replaced as a whole map.
   * Client-writable by an admin of the tenant under the existing `app-config` update rule.
   *
   * @param tenantId the tenant whose config to patch — the doc id IS the tenantId
   * @param settings `{ cookieBannerEnabled, cookieBannerText }`
   */
  public async setCookieBanner(tenantId: string, settings: Pick<AppConfig, 'cookieBannerEnabled' | 'cookieBannerText'>): Promise<string | undefined> {
    return await this.firestoreService.updateObject<Partial<AppConfig>>(
      AppConfigCollection, tenantId,
      { cookieBannerEnabled: settings.cookieBannerEnabled, cookieBannerText: { ...settings.cookieBannerText } },
      false, this.i18n.update_conf());
  }

  /**
   * Patch the quick file-transfer limits only (spec 1.115 §4.4); same single-field pattern as
   * {@link setTaskSettings}. The whole `fileTransferLimits` map is replaced, overrides included.
   * The server re-reads these limits on every prepare/send, so nothing else needs to change.
   * Every override's `name` is written empty: `app-config` is world-readable, so no person's name
   * may be stored there (spec 1.115 §7.1); the limits form resolves names from `personKey`.
   *
   * @param tenantId the tenant whose config to patch — the doc id IS the tenantId
   * @param limits the complete limits (sizes in bytes)
   */
  public async setFileTransferLimits(tenantId: string, limits: FileTransferLimits): Promise<string | undefined> {
    return await this.firestoreService.updateObject<Partial<AppConfig>>(
      AppConfigCollection, tenantId,
      { fileTransferLimits: { ...limits, overrides: (limits.overrides ?? []).map(o => ({ ...o, name: '' })) } },
      false, this.i18n.update_conf());
  }

  /**
   * We are not actually deleting an AppConfig. We are just archiving it.
   * @param key the document id of the AppConfig
   * @returns a Promise that resolves when the operation is complete 
   */
  public async delete(key: string): Promise<void> {
    await this.firestoreService.deleteObject(AppConfigCollection, key, this.i18n.update_conf());
  }

  /*-------------------------- LIST / QUERY / FILTER --------------------------------*/

  /**
   * Every tenant's `AppConfig`, `okey` = tenant id (the document id — see the class comment on
   * why the tenant id is never a class FIELD). `addOkey: true` so a caller enumerating tenant ids
   * has something to read; the return type is widened with
   * `& { okey: string }` rather than adding `okey` to the `AppConfig` class itself, which would
   * reintroduce exactly the duplicated-identity trap the class comment warns against. Nothing
   * consumed this list before, so widening it changes no existing caller.
   */
  public list(): Observable<(AppConfig & { okey: string })[]> {
    return this.firestoreService.listAllObjects<AppConfig & { okey: string }>(AppConfigCollection, true);
  }
}
