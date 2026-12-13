import { Injectable, inject } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Observable, of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { UserModel, WebsiteCollection, WebsiteModel } from '@okr/shared-models';

import { PFX } from './scope';
import { activeFirebaseApp } from '@okr/shared-config';
import type { LinkCheckResult, WebsiteReviewRow } from '@okr/cms-website-render';

/** Result of the `publishWebsite` callable (apps/functions/src/website/publish-website.ts). `problems` non-empty = nothing was published. */
export interface PublishWebsiteResult {
  version?: string;
  files: number;
  pages: number;
  durationMs: number;
  problems: { code: string; nodeId?: string; pageKey?: string; sectionKey?: string; detail?: string }[];
}
export interface RollbackWebsiteResult { version: string }

/** Input of the operator's `createWebsite` callable (apps/functions/src/website/website-admin.ts). */
export interface CreateWebsiteInput { tenantId: string; siteId: string; name: string; domain?: string; languages: string[] }
/** Stable ids of the next steps; each maps to the i18n key `review.checklist.<id>`. */
export type WebsiteChecklistId = 'dns' | 'scaffold' | 'hosting' | 'deploy';
export interface CreateWebsiteResult { siteId: string; hostingSite: string; checklist: WebsiteChecklistId[] }
/** The only fields `updateWebsiteOperator` accepts. */
export interface WebsiteOperatorPatch { name?: string; languages?: string[]; tagline?: string; taglineI18n?: Record<string, string> }

/** Written by the Admin SDK only (publishWebsite, developer deploy, import); a client save never sends them. */
export const WEBSITE_SERVER_FIELDS = ['hostingSite', 'domain', 'templateVersion', 'lastPublishedAt', 'lastPublishedBy', 'lastPublishedVersion'] as const;

@Injectable({
  providedIn: 'root'
})
export class WebsiteService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
  });

  /**
   * Read a website document (`websites/{siteId}`) as a live stream.
   * @param siteId the document id, e.g. 'scs'
   */
  public read(siteId: string | undefined): Observable<WebsiteModel | undefined> {
    if (!siteId) return of(undefined);
    return this.firestoreService.readModel<WebsiteModel>(WebsiteCollection, siteId);
  }

  /**
   * Whether `websites/{siteId}` does not exist. `read()` emits undefined for a missing document AND for one that
   * could not be read (a denied listener, offline); this asks the server and rejects in the second case.
   */
  public async isMissing(siteId: string): Promise<boolean> {
    return (await this.firestoreService.readObjectStrict<WebsiteModel>(`${WebsiteCollection}/${siteId}`)) === null;
  }

  /**
   * Create a website document. The document id is the model's `okey` (the siteId).
   * @returns the document id, or undefined when the write failed (the error is toasted)
   */
  public async create(site: WebsiteModel, currentUser?: UserModel): Promise<string | undefined> {
    return await this.firestoreService.createModel<WebsiteModel>(
      WebsiteCollection, site, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
  }

  /**
   * Save an edited navigation tree. Bumps `draftChangedAt` in the same write so the site shows as
   * "changed since last publish". The caller's `site` object is not mutated.
   * @returns the document key, or undefined when the write failed (`updateModel` toasts it and does not throw)
   */
  public async saveTree(
    site: WebsiteModel,
    patch: Pick<WebsiteModel, 'nav'> & Partial<Pick<WebsiteModel, 'footer' | 'homePageKey'>>,
    currentUser?: UserModel
  ): Promise<string | undefined> {
    // updateModel merges: leaving the server-owned fields out keeps their stored values, so a stale `site`
    // cannot overwrite a newer publish stamp (and firestore.rules refuses client changes to them anyway).
    const next = { ...site, ...patch, draftChangedAt: new Date().toISOString() } as Partial<WebsiteModel>;
    for (const key of WEBSITE_SERVER_FIELDS) delete next[key];
    return await this.firestoreService.updateModel<WebsiteModel>(
      WebsiteCollection, next as WebsiteModel, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
  }

  /**
   * Publish the site (callable `publishWebsite`). With `dryRun` only the checks run.
   * Rejects with the callable's error (`message` = code, e.g. 'alreadyRunning'); a draft that cannot be
   * published is NOT an error but a non-empty `problems` list.
   */
  public async publish(siteId: string, dryRun = false): Promise<PublishWebsiteResult> {
    const fn = httpsCallable<{ siteId: string; dryRun?: boolean }, PublishWebsiteResult>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'publishWebsite',
      // the function may run up to 300 s (clone polling); the SDK default would give up after 70 s while it still releases
      { timeout: 310_000 });
    return (await fn({ siteId, dryRun })).data;
  }

  /** Put the previous published state back (callable `rollbackWebsite`, admin). Rejects on refusal. */
  public async rollback(siteId: string): Promise<RollbackWebsiteResult> {
    const fn = httpsCallable<{ siteId: string }, RollbackWebsiteResult>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'rollbackWebsite',
      { timeout: 130_000 });
    return (await fn({ siteId })).data;
  }

  /** Operator only (callable `listWebsiteReview`): every website with its probes. Takes a second or two. */
  public async listReview(): Promise<WebsiteReviewRow[]> {
    const fn = httpsCallable<void, { rows: WebsiteReviewRow[] }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'listWebsiteReview', { timeout: 130_000 });
    return (await fn()).data.rows ?? [];
  }

  /** Operator only (callable `checkWebsiteLinks`): crawl one published site and return its broken links. */
  public async checkLinks(siteId: string): Promise<LinkCheckResult> {
    const fn = httpsCallable<{ siteId: string }, LinkCheckResult>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'checkWebsiteLinks',
      // the crawl may take up to 120 s
      { timeout: 150_000 });
    return (await fn({ siteId })).data;
  }

  /** Operator only (callable `createWebsite`): website doc plus Hosting site. Rejects with the callable's error. */
  public async createOperator(input: CreateWebsiteInput): Promise<CreateWebsiteResult> {
    const fn = httpsCallable<CreateWebsiteInput, CreateWebsiteResult>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'createWebsite', { timeout: 130_000 });
    return (await fn(input)).data;
  }

  /** Operator only (callable `setWebsiteArchived`): archive or unarchive, then publish once. */
  public async setArchived(siteId: string, archived: boolean): Promise<PublishWebsiteResult> {
    const fn = httpsCallable<{ siteId: string; archived: boolean }, PublishWebsiteResult>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'setWebsiteArchived', { timeout: 310_000 });
    return (await fn({ siteId, archived })).data;
  }

  /** Operator only (callable `updateWebsiteOperator`): save the non-server fields of any site. */
  public async updateOperator(siteId: string, patch: WebsiteOperatorPatch): Promise<void> {
    const fn = httpsCallable<{ siteId: string; patch: WebsiteOperatorPatch }, void>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'updateWebsiteOperator', { timeout: 70_000 });
    await fn({ siteId, patch });
  }
}
