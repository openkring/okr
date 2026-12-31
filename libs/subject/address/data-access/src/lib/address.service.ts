import { Injectable, inject } from "@angular/core";
import { arrayRemove } from "firebase/firestore";
import { Observable, map, of } from "rxjs";

import { activeFirebaseApp, ENV } from "@okr/shared-config";
import { FirestoreService } from "@okr/shared-data-access";
import { AddressCollection, AddressModel, UserModel } from "@okr/shared-models";
import { ADDRESS_VALUE_FIELDS, die, getDeletePatch, getSystemQuery, pickCurrentFavoritePostal, vaultDatesByPerson } from "@okr/shared-util-core";
import { AlertService } from "@okr/shared-util-angular";
import { I18nService } from "@okr/shared-i18n";

import { getAddressIndex, getAddressValueByChannel, isOwnAddress, isSharedRow, ManualAddressInput, mustForkOnEdit, normalizeAddressValue, SwissAddressHit } from "@okr/subject-address-util";
import { ActivityService } from '@okr/activity-data-access';

import { PFX } from "./scope";

/** The `target` of the move callables: a chosen swisstopo hit or a hand-typed address (spec 1.164 §6.2). */
export type PostalTarget = { hit: SwissAddressHit } | { manual: ManualAddressInput };

export interface RecordPostalMoveRequest {
  parentKey: string;
  /** the open (current or future) row moved away from; required when the parent has one */
  fromResidenceKey?: string;
  /** usage of a first residence (no open row); otherwise the server takes the usage of fromResidenceKey */
  addressUsage?: string;
  target: PostalTarget;
  addressValue2: string;
  validFrom: string;
}

@Injectable({
    providedIn: 'root'
})
export class AddressService {
  private readonly env = inject(ENV);
  private readonly activityService = inject(ActivityService);
  private readonly alertService = inject(AlertService);
  private readonly firestoreService = inject(FirestoreService);
  private readonly i18nService = inject(I18nService);

  public groupedItems$ = of([]);

  // i18n
  protected readonly i18n = this.i18nService.translateAll({
    create_conf: PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf: PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf: PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
    favorite_enable_conf: PFX + 'favorite.enable.conf',
    favorite_enable_error: PFX + 'favorite.enable.error',
    favorite_disable_conf: PFX + 'favorite.disable.conf',
    favorite_disable_error: PFX + 'favorite.disable.error'
  });

  /**
   * Activity-log text. The log is readable by every member of the tenant, so a prospect address
   * (parentKey 'prospect.<okey>', admin-only, spec 1.192 F2) logs only the parentKey and the channel,
   * never the e-mail / phone value.
   */
  private activityPayload(address: AddressModel, key: string, detail: string): string {
    if (address.parentKey?.startsWith('prospect.')) return `${address.parentKey}: ${address.addressChannel}`;
    return `${key}: ${detail}`;
  }

  /***************************  CRUD-operations *************************** */
  /**
   * Create a new address 
   * @param address the address to store in the database. It must contain a parentKey with modelType.key.
   * @param currentUser the current user who performs the operation
   * @returns an Observable of the new or existing address or undefined if the operation failed
   */
  public async create(address: AddressModel, currentUser?: UserModel): Promise<string | undefined> {
    const key = await this.insert(address, currentUser);
    // the new doc's key is only known now — demote against it, not against the empty okey
    if (key) await this.demoteOtherFavorites({ ...address, okey: key }, currentUser);
    return key;
  }

  /** Writes a new address row without touching other rows' favorites (the fork must not demote). */
  private async insert(address: AddressModel, currentUser?: UserModel): Promise<string | undefined> {
    normalizeAddressValue(address);
    address.index = getAddressIndex(address);
    const key = await this.firestoreService.createModel<AddressModel>(AddressCollection, address,
      this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    const payload = this.activityPayload(address, key ?? '', `${address.addressChannel}/${getAddressValueByChannel(address)}`);
    if (key) void this.activityService.log('address', 'create', currentUser, payload);
    return key;
  }

 /**
   * Return an Observable of an Address by uid from the database.
   * @param addressKey the key of the address document
   * @return an Observable of the AddressModel or undefined if not found
   */
  public read(addressKey: string): Observable<AddressModel | undefined> {
    return this.firestoreService.readModel<AddressModel>(AddressCollection, addressKey);
  }

  /**
   * Update an existing address.
   * @param address the address with new values
   * @param currentUser the current user who performs the operation
   * @returns the key of the updated address or undefined if the operation failed
   */
  public async update(address: AddressModel, currentUser?: UserModel): Promise<string | undefined> {
    normalizeAddressValue(address);
    address.index = getAddressIndex(address);
    // A shared row whose VALUE changes must not change for the other tenants (spec 1.193): this tenant
    // gets its own copy and the stored row loses only this tenant. Any other edit (label, usage, tags,
    // favorite) keeps the value, which the merge trigger would converge again, so it writes in place.
    // The owner of the data edits the shared row itself. The decision is taken on the STORED row: the
    // client copy may predate a merge that added another tenant. Postal rows are never forked.
    if (address.okey && address.addressChannel !== 'postal') {
      const stored = await this.readStored(address.okey, this.i18n.update_error());
      // unreadable: never fall through to an in-place write, a value change would reach every tenant
      if (!stored) return undefined;
      if (mustForkOnEdit(stored, address, this.env.tenantId, currentUser)) {
        return this.forkSharedRow(address, stored, currentUser);
      }
      // an in-place write never changes tenants: a stale copy would drop a tenant the merge trigger
      // just added
      address.tenants = stored.tenants;
      // A shared row that does not fork keeps its value as stored: the identity is equal, but the
      // normalized spelling may differ, and the rules deny a non-owner any value change on it.
      if (isSharedRow(stored, this.env.tenantId) && !isOwnAddress(stored, currentUser)) {
        for (const field of ADDRESS_VALUE_FIELDS) {
          (address as unknown as Record<string, unknown>)[field] = stored[field];
        }
        address.index = getAddressIndex(address);
      }
    }
    // provenance is server-maintained (the rules deny a client change): the merge write leaves it as stored
    const write = { ...address, collectedBy: undefined } as unknown as AddressModel;
    const key = await this.firestoreService.updateModel<AddressModel>(AddressCollection, write, false, 
      this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = this.activityPayload(address, address.okey, `${address.addressChannel} = ${getAddressValueByChannel(address)}`);
    if (!key) return undefined; // not saved: the previous favorite stays
    void this.activityService.log('address', 'update', currentUser, payload);
    await this.demoteOtherFavorites(address, currentUser);
    return key;
  }

  /**
   * Gives this tenant its own copy of a shared row and detaches it from the stored one. Order: copy first
   * (a failure loses nothing), then a `{ tenants }`-only patch on the stored row (no stale full-model
   * write, which `selfDetach()` would deny), then, if the copy is a favorite, demote this tenant's other
   * favorites (the stored row is out of the tenant's query by then). The copy is written without
   * demoting: demoting before the detach would hit the shared row. If the detach fails the copy stays
   * and the caller sees a failure.
   */
  private async forkSharedRow(edited: AddressModel, stored: AddressModel, currentUser?: UserModel): Promise<string | undefined> {
    const copy: AddressModel = { ...edited, okey: '', tenants: [this.env.tenantId], collectedBy: [this.env.tenantId] };
    const key = await this.insert(copy, currentUser);
    if (!key) return undefined;
    const detached = await this.firestoreService.updateFields(AddressCollection, stored.okey,
      { tenants: arrayRemove(this.env.tenantId) }, this.i18n.update_error());
    if (!detached) return undefined;
    void this.activityService.log('address', 'update', currentUser,
      `${stored.okey}: forked to ${key} (${edited.addressChannel})`);
    if (copy.isFavorite) await this.demoteOtherFavorites({ ...copy, okey: key }, currentUser);
    return key;
  }

  /**
   * Delete an address.
   * We don't delete addresses finally. Instead we deactivate/archive the objects.
   * Admin user may finally delete objects directly in the database.
   * @param address the object to delete
   * @param currentUser the current user who performs the operation
   * @returns a Promise that resolves when the operation is complete
   */
  public async delete(address: AddressModel, currentUser?: UserModel): Promise<void> {
    let key: string | undefined;
    if (address.addressChannel === 'postal') {
      // A postal row is archived for every tenant, never detached from one (spec 1.164): it carries
      // all clubs of its person, and a detach would leave the address live in the other clubs.
      const archived = { ...address, isArchived: true, isFavorite: false };
      key = await this.firestoreService.updateModel<AddressModel>(AddressCollection, archived, false,
        this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    } else if (address.okey) {
      // Detach or archive on the STORED tenants (spec 1.193): the client copy may predate a merge
      // that added another tenant, and archiving it would hide the row from that tenant too.
      const stored = await this.readStored(address.okey, this.i18n.delete_error());
      if (!stored) return;
      const patch = getDeletePatch(stored.tenants, this.env.tenantId);
      // a system row is never deleted from a tenant (empty patch)
      if (Object.keys(patch).length === 0) return;
      const fields = 'tenants' in patch ? { tenants: arrayRemove(this.env.tenantId) } : patch;
      key = await this.firestoreService.updateFields(AddressCollection, address.okey, fields,
        this.i18n.delete_error(), this.i18n.delete_conf());
    } else {
      key = await this.firestoreService.deleteModel<AddressModel>(AddressCollection, address,
        this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    }
    const payload = this.activityPayload(address, address.okey, `${address.addressChannel}/${getAddressValueByChannel(address)}`);
    if (key) void this.activityService.log('address', 'delete', currentUser, payload);
  }

  /**
   * Toggle the favorite attribute. Raising it demotes the channel's previous
   * favorite — there is at most one per parent + channel (see demoteOtherFavorites).
   * @param address the address to toggle
   */
  public async toggleFavorite(address: AddressModel, currentUser?: UserModel): Promise<string | undefined> {
    let conf: string;
    let error: string;
    let payload: string;
    if (address.isFavorite) {
      conf = this.i18n.favorite_disable_conf();
      error = this.i18n.favorite_disable_error();
      payload = `${address.okey}: ${address.addressChannel} = fav disabled`;
    } else {
      conf = this.i18n.favorite_enable_conf();
      error = this.i18n.favorite_enable_error();
      payload = `${address.okey}: ${address.addressChannel} = fav enabled`;
    }
    address.isFavorite = !address.isFavorite; // toggle
    // only the flag: a full-model write of a stale copy could drop a tenant the merge trigger added
    const key = await this.firestoreService.updateFields(AddressCollection, address.okey, { isFavorite: address.isFavorite }, error, conf);
    if (!key) {
      address.isFavorite = !address.isFavorite; // not saved: back to the stored flag, the previous favorite stays
      return undefined;
    }
    void this.activityService.log('address', 'update', currentUser, payload);
    await this.demoteOtherFavorites(address, currentUser);
    return key;
  }

  /**
   * One fresh read of a row before a write that decides on it (spec 1.193). Not `read()`: its cached
   * stream may replay a copy that predates a server-side merge. Shows `errorMessage` when the row is
   * gone or unreadable (e.g. merged into a twin meanwhile).
   */
  private async readStored(okey: string, errorMessage: string): Promise<AddressModel | undefined> {
    const stored = await this.firestoreService.readModelOnce<AddressModel>(AddressCollection, okey);
    if (!stored) this.alertService.error(errorMessage);
    return stored;
  }

  /***************************  favorite address  *************************** */
  /**
   * Enforce ONE favorite per parent + channel by clearing the flag on every other
   * address of that channel — the address just written always wins.
   *
   * The invariant was assumed everywhere but enforced nowhere:
   * `getFavoriteAddressByChannel` `die()`s on a second favorite, `generateQrEzs`
   * and `getFavoritePostalAddress` silently pick an arbitrary one, and since spec
   * 1.19 D-P4-6 the favorite is the single address of its channel that registered
   * members see — so a stray second favorite decides, at random, which address of
   * a person the whole tenant gets to see.
   *
   * Called from every write path that can raise the flag (create, update,
   * toggleFavorite). Demotions are written silently: they are a consequence of the
   * user's action, which has already shown its own confirmation toast.
   */
  private async demoteOtherFavorites(address: AddressModel, currentUser?: UserModel): Promise<void> {
    if (!address.isFavorite || !address.parentKey) return;
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'parentKey', operator: '==', value: address.parentKey });
    query.push({ key: 'addressChannel', operator: '==', value: address.addressChannel });
    query.push({ key: 'isFavorite', operator: '==', value: true });
    const favorites = await this.firestoreService.getDataOnce<AddressModel>(AddressCollection, query, 'none');
    for (const other of favorites.filter((favorite) => favorite.okey !== address.okey)) {
      other.isFavorite = false;
      const key = await this.firestoreService.updateModel<AddressModel>(AddressCollection, other, false, undefined, undefined, currentUser);
      if (key) void this.activityService.log('address', 'update', currentUser,
        `${other.okey}: ${other.addressChannel} = fav disabled (superseded by ${address.okey})`);
    }
  }

  /**
   * Returns a subject's favorite address of the given channel, or null if it has none.
   *
   * Scoped to `parentKey`: the favorite invariant is one per parent + channel (see
   * demoteOtherFavorites), so the query must name the parent. Without it the query
   * matches the channel's favorite of every subject in the tenant and the `die()`
   * below fires as soon as two people have, say, a favorite email.
   *
   * @param parentKey the subject's AddressModel.parentKey, i.e. `person.<okey>` / `org.<okey>`
   * @param channel the channel type (e.g. phone, email, web) to look for
   * @returns the favorite address of the given channel or null
   */
  public getFavoriteAddressByChannel(parentKey: string, channel: string): Observable<AddressModel | null> {
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'parentKey', operator: '==', value: parentKey });
    query.push({ key: 'addressChannel', operator: '==', value: channel });
    query.push({ key: 'isFavorite', operator: '==', value: true });
    return this.firestoreService.searchData<AddressModel>(AddressCollection, query).pipe(map(addresses => {
      if (addresses.length > 1) die(`AddressService.getFavoriteAddressByChannel -> ERROR: only one favorite address can exist per parent + channel (${AddressCollection}: ${parentKey}/${channel})`);
      if (addresses.length === 1) return addresses[0];
      return null;
    }));
  }

  /**
   * Returns all bank account addresses for a given parent (person/org).
   * @param parentKey the key of the parent model
   * @returns an Observable of AddressModel[] sorted by isFavorite descending
   */
  public listBankAccounts(parentKey: string): Observable<AddressModel[]> {
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'addressChannel', operator: '==', value: 'bankaccount' });
    query.push({ key: 'parentKey', operator: '==', value: parentKey });
    return this.firestoreService.searchData<AddressModel>(AddressCollection, query, 'isFavorite', 'desc');
  }

  /**
   * All active addresses of one channel across the tenant — a raw vault read.
   *
   * There is no projection for this: `address-directory` deliberately drops the sensitive
   * scalar channels and `getAddressView` is per-parent. The `addresses` rule
   * (owner ∨ privileged ∨ memberAdmin) is therefore the access control — a plain member's
   * query simply returns []. Callers must gate the UI on the same roles rather than
   * present an empty list as "nobody has a birthday".
   *
   * Unordered ('none'): sensitive channels carry no meaningful `name`, and ordering by it
   * would need a composite index that the existing equality-prefix index already avoids.
   */
  public listByChannel(channel: string): Observable<AddressModel[]> {
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'addressChannel', operator: '==', value: channel });
    return this.firestoreService.searchData<AddressModel>(AddressCollection, query, 'none');
  }

  /**
   * The complete dates of birth ('dob') or death ('dod') of all persons of the tenant by person key, read once.
   * Only privileged and memberAdmin may read them (rule of `addresses`), so gate the caller on the same roles.
   * Rejects when the read fails, so that a denied read never looks like «nobody has a date».
   */
  public async readVaultDates(channel: 'dob' | 'dod'): Promise<Map<string, string>> {
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'addressChannel', operator: '==', value: channel });
    return vaultDatesByPerson(await this.firestoreService.getDataOnceStrict<AddressModel>(AddressCollection, query, 'none'), channel);
  }

  /**
   * Returns the CURRENT favourite postal address for a subject (person or org), or undefined — never a
   * past or future residence (spec 1.164 §7.3).
   * @param parentKey the subject's okey (AddressModel.parentKey)
   */
  public getFavoritePostalAddress(parentKey: string): Observable<AddressModel | undefined> {
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'parentKey', operator: '==', value: parentKey });
    query.push({ key: 'addressChannel', operator: '==', value: 'postal' });
    return this.firestoreService
      .searchData<AddressModel>(AddressCollection, query, 'isFavorite', 'desc')
      .pipe(map((addresses) => pickCurrentFavoritePostal(addresses)));
  }

  /***************************  postal moves (spec 1.164)  *************************** */
  // The four callables are the only write path for moves and corrections. Errors are not caught:
  // the caller maps the error code to a toast (postalMoveErrorKind).

  /** swisstopo address search; the query needs at least 3 characters. Only the query leaves the app. */
  public async searchSwissAddress(query: string): Promise<SwissAddressHit[]> {
    const result = await this.callPostal<{ query: string }, { hits: SwissAddressHit[] }>('searchSwissAddress', { query });
    return result.hits ?? [];
  }

  /** A new residence from `validFrom`; the open row of the same usage ends the day before. */
  public async recordMove(request: RecordPostalMoveRequest): Promise<string> {
    const data: RecordPostalMoveRequest = { ...request };
    if (!data.fromResidenceKey) delete data.fromResidenceKey;
    if (!data.addressUsage) delete data.addressUsage;
    const result = await this.callPostal<RecordPostalMoveRequest, { residenceKey: string }>('recordPostalMove', data);
    return result.residenceKey;
  }

  /** «Adresse korrigieren»: relinks the residence to the right address, dates unchanged. */
  public async correctAddress(residenceKey: string, target: PostalTarget, addressValue2: string): Promise<string> {
    const result = await this.callPostal<{ residenceKey: string; target: PostalTarget; addressValue2: string }, { locationKey: string }>(
      'correctPostalAddress', { residenceKey, target, addressValue2 });
    return result.locationKey;
  }

  /** «Umzug absagen»: archives an announced residence and reopens the row it would have closed. */
  public async cancelMove(residenceKey: string): Promise<void> {
    await this.callPostal<{ residenceKey: string }, void>('cancelPostalMove', { residenceKey });
  }

  private async callPostal<Req, Res>(name: string, data: Req): Promise<Res> {
    // dynamic: keeps firebase/functions out of the eager bundle of every page that shows an address
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<Req, Res>(getFunctions(activeFirebaseApp(), 'europe-west6'), name);
    return (await fn(data)).data;
  }
}
