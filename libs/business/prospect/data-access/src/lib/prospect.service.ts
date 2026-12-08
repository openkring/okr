import { inject, Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Observable } from 'rxjs';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { ActivityType, ProspectCollection, ProspectMilestoneKind, ProspectModel, PROSPECT_SOURCE, UserModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

import { CommentService } from '@okr/comment-data-access';
import { CRM_EDITABLE_FIELDS, isWritableSource, commentTags, UserHistory } from '@okr/business-prospect-util';

/** What `revokeProspect` returns (`apps/functions/src/business/prospect.ts`). */
export interface RevokeProspectResponse {
  ok: boolean;
  /** `PartnerModel.okey` of the partner holding the claim at the moment of revocation; '' if none. */
  partnerToNotify: string;
  partnerName: string;
}

/** Search index of a prospect — the lower-cased organisation name (same shape as `submitProspect`). */
function prospectIndex(name: string): string {
  return `name:${name.toLowerCase()}`;
}

/**
 * Read side of the prospect pool (C5), bkaiser-side in tenant `kring`, plus the CRM writes of
 * spec 1.192 (`updateCrm`, `createManual`, `addActivity`).
 *
 * **There is no write path to the pool fields here.** A prospect from the public signup is created by
 * `submitProspect`, claimed and released by the partner-facing callables, and converted only by an
 * observed metering push (C5 §7 — never self-declared). `firestore.rules` matches that: an admin may
 * create a lead by hand (`open`, a writable source (`isWritableSource`), any stage except customer, pool fields empty) and update
 * only `CRM_EDITABLE_FIELDS` (the stage of a converted lead included; `source` unless it is self-signup); `status`, the claim and the conversion fields stay
 * Admin-SDK-only, and delete is denied. An admin who could edit a claim from this screen could also
 * register a conversion by hand, which is the one thing the observed definition of "converted" exists
 * to make impossible.
 *
 * The single mutation offered is the revocation, and that goes through a callable too — because it
 * has to report back which partner must now be told to stop (C5 §7).
 */
@Injectable({ providedIn: 'root' })
export class ProspectService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly commentService = inject(CommentService);
  private readonly functions = getFunctions(activeFirebaseApp(), 'europe-west6');

  private readonly tenantId = this.env.tenantId;

  /** Newest first: the pool is worked from the top, and a fresh lead is the one worth acting on. */
  public list(): Observable<ProspectModel[]> {
    return this.firestoreService.searchData<ProspectModel>(
      ProspectCollection, getSystemQuery(this.tenantId), 'consentAt', 'desc');
  }

  /** One prospect, live. */
  public read(key: string): Observable<ProspectModel | undefined> {
    return this.firestoreService.readModel<ProspectModel>(ProspectCollection, key);
  }

  /**
   * Partial CRM update. Only `CRM_EDITABLE_FIELDS` keys of `patch` are sent (a whole-model write
   * would be denied by the rules because of the pool fields), and `index` is recomputed.
   * Throws when the write failed; `FirestoreService` has already shown the toast.
   */
  public async updateCrm(p: ProspectModel, patch: Partial<ProspectModel>): Promise<void> {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (CRM_EDITABLE_FIELDS.includes(k) && v !== undefined) fields[k] = v;
    }
    fields['index'] = prospectIndex(String(fields['name'] ?? p.name));
    const key = await this.firestoreService.updateFields(ProspectCollection, p.okey, fields);
    if (!key) throw new Error(`ProspectService.updateCrm(${p.okey}) failed`);
  }

  /**
   * Create a lead by hand (or from a cold list). Produces exactly what the create rule allows:
   * `open`, a writable source (`isWritableSource`), stage anything but customer, pool fields empty.
   *
   * No `currentUser` goes to `createModel`: it would write an initial-confirmation comment on
   * `prospects.<okey>` (plural), which the admin-only rule for `prospect.<okey>` does not match, so
   * every member could read it.
   */
  public async createManual(p: ProspectModel): Promise<string | undefined> {
    const model: ProspectModel = {
      ...p,
      status: 'open',
      source: isWritableSource(p.source) ? p.source : PROSPECT_SOURCE.manual,
      stage: p.stage === 'customer' || !p.stage ? 'new' : p.stage,
      claimedByPartnerKey: '',
      claimedAt: '',
      claimExpiresAt: '',
      convertedTenantId: '',
      convertedAt: '',
      consentAt: '',
      revokedAt: '',
      index: prospectIndex(p.name),
    };
    return this.firestoreService.createModel<ProspectModel>(ProspectCollection, model);
  }

  /**
   * Add an activity entry (comment tagged with its type) to the lead's timeline. With a `milestone` the
   * comment is tagged `milestone:<kind>` instead and shows under that milestone on the page (spec 1.209 §4.7).
   */
  public addActivity(prospectKey: string, type: ActivityType, text: string, currentUser?: UserModel, milestone?: ProspectMilestoneKind): Promise<string | undefined> {
    return this.commentService.create(`prospect.${prospectKey}`, text, currentUser, [], commentTags(type, milestone));
  }

  /**
   * C5 §7 — a revocation beats an active claim, immediately. Errors are not caught here: this is a
   * critical, user-initiated write and the store decides how to surface a failure.
   */
  public async revoke(prospectKey: string): Promise<RevokeProspectResponse> {
    const fn = httpsCallable<{ prospectKey: string }, RevokeProspectResponse>(
      this.functions, 'revokeProspect');
    const result = await fn({ prospectKey });
    return result.data;
  }

  /** Users per month plus the go-live markers for the CRM chart; platform tenant only (the callable rejects others). */
  public async userHistory(): Promise<UserHistory> {
    const fn = httpsCallable<undefined, UserHistory>(this.functions, 'prospectUserHistory');
    const result = await fn();
    return result.data;
  }
}
