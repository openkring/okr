import { inject, Injectable } from '@angular/core';
import { deleteField, doc, runTransaction } from 'firebase/firestore';
import { combineLatest, firstValueFrom, map, Observable, of } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { Attendee, AvatarInfo, CalEventCollection, CalEventModel, CommentCollection, InvitationCollection, InvitationModel, InvitationModelName, InvitationState, PersonModelName, UserModel } from '@okr/shared-models';
import { DateFormat, getFullName, getSystemQuery, getTodayStr, removeKeyFromOkrModel } from '@okr/shared-util-core';

import { applyAttendanceFor, applyInvitationAnswer, removeInvitedAttendee, stampActedBy } from '@okr/calendar-calevent-util';
import { createComment } from '@okr/comment-util';
import { getInvitationIndex, getLockCommentKey, getResponseComment, isInvitationAnswerable, normaliseInvitation } from '@okr/relationship-invitation-util';

const PFX = '@relationship/invitation/data-access.';

/** Firestore allows 30 disjunctions per query; getSystemQuery's two tenants double every key. */
const MAX_KEYS_PER_QUERY = 15;

/** Which invitations a list shows: those of one event, those of some persons, or all of the tenant. */
export type InvitationScope = { caleventKey?: string; inviteeKeys?: string[]; all?: boolean };

function byName(a: InvitationModel, b: InvitationModel): number {
  return (a.name ?? '').localeCompare(b.name ?? '');
}

@Injectable({
  providedIn: 'root'
})
export class InvitationService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
  });

  /*-------------------------- CRUD operations --------------------------------*/
    /**
   * Create a new invitation relationship and save it to the database.
   * @param invitation the new invitation to save
   * @param currentUser the user who is creating the invitation
   * @returns the document id of the stored invitation in the database or undefined if the operation failed
   */
  public async create(invitation: InvitationModel, currentUser?: UserModel): Promise<string | undefined> {
    invitation.index = getInvitationIndex(invitation);
    if (!invitation.sentAt) invitation.sentAt = getTodayStr(DateFormat.StoreDateTime);
    return await this.firestoreService.createModel<InvitationModel>(InvitationCollection, invitation, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
  }
  
  /**
   * Retrieve an existing invitation relationship from the cached list of all invitations.
   * @param key the key of the invitation to retrieve
   * @returns the invitation as an Observable or undefined if not found
   */
  public read(key: string): Observable<InvitationModel | undefined> {
    return this.firestoreService.readTenantModel<InvitationModel>(InvitationCollection, key, this.env.tenantId);    
  }

  /**
   * Update an existing invitation relationship with new values.
   * @param invitation the invitation to update
   * @param currentUser the user who is updating the invitation
   * @param options `silent` shows no toast; a failure is reported to Sentry instead
   * @returns the document id of the updated invitation or undefined if the operation failed
   */
  public async update(invitation: InvitationModel, currentUser?: UserModel, options?: { silent?: boolean }): Promise<string | undefined> {
    const model = normaliseInvitation(invitation) as InvitationModel;   // legacy StoreDate timestamps -> StoreDateTime
    model.index = getInvitationIndex(model);
    // sentAt/respondedAt are stamped here, not entered: the form shows them read-only
    if (!model.sentAt) model.sentAt = getTodayStr(DateFormat.StoreDateTime);
    if (model.state !== 'pending' && !model.respondedAt) model.respondedAt = getTodayStr(DateFormat.StoreDateTime);
    return await this.firestoreService.updateModel<InvitationModel>(InvitationCollection, model, false,
      options?.silent ? undefined : this.i18n.update_conf(), this.i18n.update_error(), currentUser, options?.silent ?? false);
  }

  /*-------------------------- responses --------------------------------*/
  /**
   * Record an invitee's answer: stamp `respondedAt` with the current StoreDateTime, write the new
   * state and append the answer as a comment on `invitation.<okey>`. This is the ONLY way a state
   * change should be written — every caller (invitation list, invitees accordion, invitations
   * section, calevent action sheet) routes through here so the answer history stays complete.
   *
   * A locked invitation is refused: the organiser has frozen the responses. Callers are expected
   * to have told the user already (see `isLocked`); returning false keeps this safe as a last line
   * of defence rather than a silent write.
   *
   * @param invitation the invitation being answered
   * @param newState   the invitee's answer
   * @param currentUser the responding user — also the comment's author
   * @param note       optional free text the invitee added to their answer
   * @param actedByKey personKey of who answers FOR the invitee under a Vollmacht (spec 1.180 §4.3); omitted or equal
   *                   to `inviteeKey` = the invitee answers themself. Stamped on the invitation and the attendee entry,
   *                   and removed from both on a self answer. The comment author stays `currentUser` (the one acting).
   * @param options    `silent` shows no toast at all, for a caller that answers many invitations and shows one summary
   * @returns true when the answer was written; false when the invitation is locked, or could not be written (nothing
   *          else is written then and `invitation` is as before). When only the event's attendee list could not be
   *          written, a normal answer throws and a silent one returns false; the invitation is answered in both cases.
   *          A failed comment throws in both modes: a bulk caller treats a throw like false.
   */
  public async respond(invitation: InvitationModel, newState: InvitationState, currentUser?: UserModel, note?: string, actedByKey?: string,
    options?: { silent?: boolean }): Promise<boolean> {
    if (invitation.isLocked) return false;
    const { state, respondedAt, actedByKey: stamp } = invitation;
    const delegatedBy = actedByKey && actedByKey !== invitation.inviteeKey ? actedByKey : undefined;
    const hadStamp = !!invitation.actedByKey;
    invitation.state = newState;
    invitation.respondedAt = getTodayStr(DateFormat.StoreDateTime);
    if (delegatedBy) invitation.actedByKey = delegatedBy;
    else delete invitation.actedByKey;
    // deliberately without currentUser: that would add FirestoreService's generic 'record changed'
    // comment on top of the specific one below, and every answer would show up twice in the thread
    if (!await this.update(invitation, undefined, options)) {
      Object.assign(invitation, { state, respondedAt });
      if (stamp === undefined) delete invitation.actedByKey;
      else invitation.actedByKey = stamp;
      return false;
    }
    // update() merges, so an omitted field stays: a self answer after a delegated one removes the stamp explicitly
    if (!delegatedBy && hadStamp) {
      const fields = { actedByKey: deleteField() };
      if (options?.silent) await this.firestoreService.updateFieldsFromStored(InvitationCollection, invitation.okey, () => fields, undefined, true);
      else await this.firestoreService.updateFields(InvitationCollection, invitation.okey, fields, this.i18n.update_error());
    }
    await this.addResponseComment(invitation, getResponseComment(newState, note), currentUser);
    return await this.recordAnswerOnCalevent(invitation, newState, delegatedBy, options?.silent);
  }

  /**
   * Whether the invitation can still be answered, see `isInvitationAnswerable`. The tenant-scoped
   * read gives undefined for an archived event, which counts as gone.
   */
  public async isAnswerable(invitation: InvitationModel): Promise<boolean> {
    const calevent = invitation.caleventKey && !invitation.isLocked
      ? await firstValueFrom(this.firestoreService.readTenantModel<CalEventModel>(CalEventCollection, invitation.caleventKey, this.env.tenantId))
      : undefined;
    return isInvitationAnswerable(invitation, calevent);
  }

  /**
   * Mirror the answer into the event's attendee list — the second half of every response.
   *
   * Since 2026-09 the invitation holds the ask and the answer trail, while `calevent.attendees` is
   * the ONLY place an answer is read from: the participant list, the series table, the participant
   * count and the recipients of a cancellation all look there
   * (planning/specs/2026-09-06-open-events-invitation-model-spec.md, decision 3). This lives in the
   * service rather than in a store because both answer paths — the calevent action sheet and the
   * invitation list/section — route through `respond`; a store-level write would silently miss one.
   *
   * A transaction, not a plain update: `attendees` is one array field that several people answer
   * independently, and a read-modify-write outside a transaction would drop a concurrent answer.
   *
   * Best-effort by design: an event that no longer exists (deleted while an invitation survived)
   * is skipped rather than failing the response the invitee just gave.
   *
   * A delegated yes/no (`actedByKey`, Vollmacht) goes through `applyAttendanceFor`, the write every sign-up for
   * somebody else uses; a self answer keeps `applyInvitationAnswer` and only loses a stamp an earlier delegated
   * answer may have left (`stampActedBy` returns the list unchanged when there is none).
   *
   * @returns false when a `silent` write failed (reported to Sentry); a normal one throws. A skipped event counts as true.
   */
  private async recordAnswerOnCalevent(invitation: InvitationModel, newState: InvitationState, actedByKey?: string, silent = false): Promise<boolean> {
    if (!invitation.caleventKey || !invitation.inviteeKey) return true;
    const person: AvatarInfo = {
      key: invitation.inviteeKey,
      name1: invitation.inviteeFirstName,
      name2: invitation.inviteeLastName,
      modelType: PersonModelName,
      type: '',
      subType: '',
      label: '',
    };
    const decide = (calevent: CalEventModel): { attendees: Attendee[] } => {
      const attendees = calevent.attendees ?? [];
      const next = actedByKey && (newState === 'accepted' || newState === 'declined')
        ? applyAttendanceFor(attendees, person, newState, actedByKey, calevent.maxAttendees).attendees
        : stampActedBy(applyInvitationAnswer(attendees, person, newState), person.key, actedByKey);
      return { attendees: next };
    };
    if (silent) {
      return await this.firestoreService.updateFieldsFromStored<CalEventModel>(CalEventCollection, invitation.caleventKey, decide, undefined, true) !== undefined;
    }
    const ref = doc(this.firestoreService.firestore, `${CalEventCollection}/${invitation.caleventKey}`);
    await runTransaction(this.firestoreService.firestore, async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists()) return;
      transaction.update(ref, decide(snapshot.data() as CalEventModel));
    });
    return true;
  }

  /**
   * Lock or release every invitation of one calevent in a single batch, and record the change as a
   * comment on each of them. Locking is an organiser action (see the calevent action sheet); the
   * flag itself lives per invitation so a query never has to join back to the event.
   *
   * @param invitations every invitation of the calevent — already filtered by the caller
   * @param isLocked    true to freeze the responses, false to release them
   * @param currentUser the organiser performing the change
   * @returns the number of invitations whose lock state actually changed
   */
  public async setLocked(invitations: InvitationModel[], isLocked: boolean, currentUser?: UserModel): Promise<number> {
    const changed = invitations.filter(inv => (inv.isLocked ?? false) !== isLocked);
    if (changed.length === 0) return 0;
    const batch = this.firestoreService.getBatch();
    const authorName = currentUser ? getFullName(currentUser.firstName, currentUser.lastName) : '';
    for (const invitation of changed) {
      batch.update(doc(this.firestoreService.firestore, `${InvitationCollection}/${invitation.okey}`), { isLocked });
      if (!currentUser) continue;
      // the comment rides along in the same batch: a lock that is not traceable is worse than none
      const comment = createComment(currentUser.personKey, authorName, getLockCommentKey(isLocked),
        `${InvitationModelName}.${invitation.okey}`, this.env.tenantId);
      batch.set(doc(this.firestoreService.firestore, `${CommentCollection}/${comment.okey}`), removeKeyFromOkrModel(structuredClone(comment)));
    }
    await batch.commit();
    return changed.length;
  }

  /**
   * Appends one comment to an invitation. Silently does nothing without a current user or before
   * the invitation exists — a response by an anonymous caller is already impossible upstream.
   */
  private async addResponseComment(invitation: InvitationModel, description: string, currentUser?: UserModel): Promise<void> {
    if (!currentUser || !invitation.okey) return;
    const comment = createComment(currentUser.personKey, getFullName(currentUser.firstName, currentUser.lastName),
      description, `${InvitationModelName}.${invitation.okey}`, this.env.tenantId);
    await this.firestoreService.saveComment(comment);
  }

  /**
   * Hard-delete an existing invitation relationship (admin only, see InvitationList).
   * An invitation is never shared across tenants, so there is nothing to detach or archive.
   *
   * Deleting the ask also takes the unanswered attendee entry off the event. Inviting writes BOTH
   * documents (`CalEventStore.invitePersons`), so deleting only one of them left a ghost behind:
   * an 'invited' attendee whose invitation no longer exists, still counted in the participant list
   * and still in the recipients of a cancellation. An answer the person gave themselves survives —
   * see `removeInvitedAttendee`.
   *
   * @param invitation the invitation to delete
   * @returns a promise that resolves when the invitation is deleted
   */
  public async delete(invitation: InvitationModel): Promise<void> {
    await this.removeInviteeFromCalevent(invitation);
    await this.firestoreService.deleteObject(InvitationCollection, invitation.okey, this.i18n.delete_conf());
  }

  /**
   * Takes the invitee's unanswered attendee entry off the event — the second half of withdrawing an
   * invitation, mirroring `recordAnswerOnCalevent`.
   *
   * A transaction for the same reason: `attendees` is one array field several people write
   * independently. Best-effort in the same way too — an event that is already gone is skipped
   * rather than blocking the deletion of the invitation that outlived it.
   */
  private async removeInviteeFromCalevent(invitation: InvitationModel): Promise<void> {
    if (!invitation.caleventKey || !invitation.inviteeKey) return;
    const ref = doc(this.firestoreService.firestore, `${CalEventCollection}/${invitation.caleventKey}`);
    await runTransaction(this.firestoreService.firestore, async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists()) return;
      const attendees = (snapshot.data() as CalEventModel).attendees ?? [];
      transaction.update(ref, { attendees: removeInvitedAttendee(attendees, invitation.inviteeKey) });
    });
  }

  /*-------------------------- LIST  --------------------------------*/
  /**
   * The live invitations of the given persons, sorted by name: one listener per person. The query is the one
   * AppStore's badge runs for the signed-in person, so Firestore serves both from the same listen target.
   */
  public listOfInvitees(personKeys: string[]): Observable<InvitationModel[]> {
    const keys = [...new Set(personKeys.filter(key => !!key))];
    if (keys.length === 0) return of([]);
    return combineLatest(keys.map(key => this.firestoreService.searchData<InvitationModel>(InvitationCollection,
      [...getSystemQuery(this.env.tenantId), { key: 'inviteeKey', operator: '==', value: key }], 'date', 'asc')))
      .pipe(map(lists => lists.flat().sort(byName)));
  }

  /** The live invitations to one event, sorted by name. */
  public listOfCalevent(caleventKey: string): Observable<InvitationModel[]> {
    if (!caleventKey) return of([]);
    return this.firestoreService.searchData<InvitationModel>(InvitationCollection,
      [...getSystemQuery(this.env.tenantId), { key: 'caleventKey', operator: '==', value: caleventKey }], 'none')
      .pipe(map(invitations => [...invitations].sort(byName)));
  }

  /** Only what the scope needs. An empty scope (not set yet, or a user without a person) reads nothing. */
  public listOfScope(scope: InvitationScope): Observable<InvitationModel[]> {
    if (scope.caleventKey) return this.listOfCalevent(scope.caleventKey);
    if (scope.inviteeKeys?.length) return this.listOfInvitees(scope.inviteeKeys);
    return scope.all ? this.list() : of([]);
  }

  /**
   * Every invitation to the given events, read once. A one-shot read on purpose: the first emission of a live
   * query can be a partial answer from the cache (e.g. only the user's own invitation).
   */
  public async readOfCalevents(caleventKeys: string[]): Promise<InvitationModel[]> {
    const keys = [...new Set(caleventKeys.filter(key => !!key))];
    const chunks: string[][] = [];
    for (let i = 0; i < keys.length; i += MAX_KEYS_PER_QUERY) chunks.push(keys.slice(i, i + MAX_KEYS_PER_QUERY));
    const lists = await Promise.all(chunks.map(chunk => this.firestoreService.getDataOnce<InvitationModel>(InvitationCollection,
      [...getSystemQuery(this.env.tenantId), { key: 'caleventKey', operator: 'in', value: chunk }], 'none')));
    return lists.flat();
  }

  /** The live invitations of one person, read once from the server. Throws when the server cannot be reached. */
  public async readOfInvitee(personKey: string): Promise<InvitationModel[]> {
    if (!personKey) return [];
    return await this.firestoreService.getDataFromServerStrict<InvitationModel>(InvitationCollection,
      [...getSystemQuery(this.env.tenantId), { key: 'inviteeKey', operator: '==', value: personKey }]);
  }

  /** Every invitation of the tenant — for the admin list only. */
  public list(orderBy = 'name', sortOrder = 'asc'): Observable<InvitationModel[]> {
    return this.firestoreService.searchData<InvitationModel>(InvitationCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }

  /*-------------------------- export --------------------------------*/
  public export(): void {
    console.log('InvitationService.export: not yet implemented.');
  }
}
