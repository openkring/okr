import { inject, Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Observable } from 'rxjs';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { ActivityType, ProspectCollection, ProspectModel, PROSPECT_SOURCE, UserModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

import { CommentService } from '@okr/comment-data-access';
import { CRM_EDITABLE_FIELDS } from '@okr/business-prospect-util';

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
 * **There is no write path to the pool fields here.** A prospect is created by `submitProspect` from the
 * public signup, claimed and released by the partner-facing callables, and converted only by an
 * observed metering push (C5 §7 — never self-declared). `firestore.rules` matches that: the
 * collection is admin-**read**, `allow write: if false`. An admin who could edit a claim from this
 * screen could also register a conversion by hand, which is the one thing the observed definition
 * of "converted" exists to make impossible.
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
   * `open`, source manual|cold, stage new|contacted, pool fields empty.
   */
  public async createManual(p: ProspectModel, currentUser?: UserModel): Promise<string | undefined> {
    const model: ProspectModel = {
      ...p,
      status: 'open',
      source: p.source === PROSPECT_SOURCE.cold ? PROSPECT_SOURCE.cold : PROSPECT_SOURCE.manual,
      stage: p.stage === 'contacted' ? 'contacted' : 'new',
      claimedByPartnerKey: '',
      claimedAt: '',
      claimExpiresAt: '',
      convertedTenantId: '',
      convertedAt: '',
      consentAt: '',
      revokedAt: '',
      index: prospectIndex(p.name),
    };
    return this.firestoreService.createModel<ProspectModel>(
      ProspectCollection, model, undefined, undefined, currentUser);
  }

  /** Add an activity entry (comment tagged with its type) to the lead's timeline. */
  public addActivity(prospectKey: string, type: ActivityType, text: string, currentUser?: UserModel): Promise<string | undefined> {
    return this.commentService.create(`prospect.${prospectKey}`, text, currentUser, [], type);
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
}
