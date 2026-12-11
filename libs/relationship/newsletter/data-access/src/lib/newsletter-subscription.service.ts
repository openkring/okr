import { inject, Injectable } from '@angular/core';
import { AlertController, ToastController } from '@ionic/angular';
import { Observable } from 'rxjs';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { FirestoreService } from '@okr/shared-data-access';
import { confirm, showToast } from '@okr/shared-util-angular';
import { DbQuery, GroupCollection, GroupModel, NewsletterSubscriptionCollection, NewsletterSubscriptionModel } from '@okr/shared-models';
import { ImportRow, isActiveSubscription } from '@okr/relationship-newsletter-util';
import { activeFirebaseApp } from '@okr/shared-config';

/** The editable fields of a newsletter, as `saveNewsletter` takes them (no `okey` creates one). */
export type NewsletterDraft = Pick<GroupModel, 'name' | 'subTitle' | 'newsletterScope' | 'admins'> & { okey?: string };

/** One past issue of a newsletter, as `listNewsletterIssues` answers. */
export interface NewsletterIssue { key: string; title: string; date: string }
/** One past issue with its content, as `getNewsletterIssue` answers: the sanitised HTML body, no sender, no recipients. */
export interface NewsletterIssueContent { key: string; subject: string; sentAt: string; body: string }

/** The outcome of an import: how many rows ended where. */
export interface ImportSummary {
  imported: number;
  alreadySubscribed: number;
  matchedExisting: number;
  /** subscribed to one of several persons with the same email and name; the member admins got a duplicates task */
  ambiguous: number;
  invalid: number;
}

/** The texts of the subscriber's «abbestellen» dialog and its toasts, already translated. */
export interface LeaveTexts {
  confirm: string;
  ok: string;
  cancel: string;
  done: string;
  error: string;
}

/**
 * Reads newsletter subscriptions (spec 1.169 §5.8). The client never writes one: subscribe, confirm,
 * unsubscribe and import all run in Cloud Functions.
 *
 * Every query carries `tenants array-contains <tenantId>` plus `groupKey ==` or `personKey ==`: the
 * read rule tests the caller against `resource.data.groupKey` / `personKey`, and Firestore refuses a
 * list query that could return a document the rule would deny. No `orderBy`, so no composite index
 * is needed; the caller sorts.
 */
@Injectable({ providedIn: 'root' })
export class NewsletterSubscriptionService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly functions = getFunctions(activeFirebaseApp(), 'europe-west6');

  /** All subscriptions of a newsletter, ended and archived ones included (filter with `isActiveSubscription`). */
  public listByGroup(tenantId: string, groupKey: string): Observable<NewsletterSubscriptionModel[]> {
    return this.firestoreService.searchData<NewsletterSubscriptionModel>(
      NewsletterSubscriptionCollection, this.query(tenantId, 'groupKey', groupKey), 'none');
  }

  /**
   * The live newsletters of a tenant (`kind == 'newsletter'`, not archived); the caller narrows to what it may see.
   * Unordered on purpose: `tenants` + `kind` + `isArchived` ordered by `name` would need a composite index, and
   * `searchData` turns the missing index into an empty list. `partitionNewsletters` sorts by name.
   */
  public listNewsletters(tenantId: string): Observable<GroupModel[]> {
    return this.firestoreService.searchData<GroupModel>(GroupCollection, [
      { key: 'tenants', operator: 'array-contains', value: tenantId },
      { key: 'kind', operator: '==', value: 'newsletter' },
      { key: 'isArchived', operator: '==', value: false },
    ], 'none');
  }

  /** The subscriptions of one person (the profile's «meine Newsletter»). */
  public listMine(tenantId: string, personKey: string): Observable<NewsletterSubscriptionModel[]> {
    return this.firestoreService.searchData<NewsletterSubscriptionModel>(
      NewsletterSubscriptionCollection, this.query(tenantId, 'personKey', personKey), 'none');
  }

  /**
   * Whether the newsletter still has an active subscriber, read once from the server. A failed read answers
   * true: the caller uses it to decide whether the group may be deleted, and doubt keeps the group.
   */
  public async hasActiveSubscribers(tenantId: string, groupKey: string): Promise<boolean> {
    try {
      const subscriptions = await this.firestoreService.getDataOnceStrict<NewsletterSubscriptionModel>(
        NewsletterSubscriptionCollection, this.query(tenantId, 'groupKey', groupKey), 'none');
      return subscriptions.some((s) => isActiveSubscription(s));
    } catch (err) {
      console.warn('NewsletterSubscriptionService.hasActiveSubscribers: read failed', err);
      return true;
    }
  }

  /**
   * Ends a subscription through the `leaveNewsletter` callable. The server allows the subscriber,
   * a member admin, a privileged user or an admin of the newsletter. Throws on failure.
   */
  public async leave(tenantId: string, subscriptionKey: string): Promise<void> {
    const fn = httpsCallable<{ tenantId: string; subscriptionKey: string }, { ok: true }>(this.functions, 'leaveNewsletter');
    await fn({ tenantId, subscriptionKey });
  }

  /** Subscribes the caller to a newsletter (`subscribeNewsletter`); the authenticated click is the consent. */
  public async subscribe(tenantId: string, newsletterKey: string): Promise<'subscribed' | 'alreadyActive'> {
    const fn = httpsCallable<{ tenantId: string; newsletterKey: string }, { state: 'subscribed' | 'alreadyActive' }>(this.functions, 'subscribeNewsletter');
    return (await fn({ tenantId, newsletterKey })).data.state;
  }

  /** Subscribes persons on a manager's behalf (`addNewsletterSubscriber`). */
  public async addSubscribers(tenantId: string, newsletterKey: string, personKeys: string[]): Promise<{ added: number; already: number }> {
    const fn = httpsCallable<{ tenantId: string; newsletterKey: string; personKeys: string[] }, { added: number; already: number }>(this.functions, 'addNewsletterSubscriber');
    return (await fn({ tenantId, newsletterKey, personKeys })).data;
  }

  /** The past issues of a newsletter, newest first (`listNewsletterIssues`; subscribers and managers only). */
  public async listIssues(tenantId: string, newsletterKey: string): Promise<NewsletterIssue[]> {
    const fn = httpsCallable<{ tenantId: string; newsletterKey: string }, { issues: NewsletterIssue[] }>(this.functions, 'listNewsletterIssues');
    return (await fn({ tenantId, newsletterKey })).data.issues;
  }

  /**
   * One past issue of a newsletter (`getNewsletterIssue`; subscribers and managers only) — also one sent before the
   * reader subscribed, which the notice itself (recipients only) would not show.
   */
  public async getIssue(tenantId: string, newsletterKey: string, noticeKey: string): Promise<NewsletterIssueContent> {
    const fn = httpsCallable<{ tenantId: string; newsletterKey: string; noticeKey: string }, NewsletterIssueContent>(this.functions, 'getNewsletterIssue');
    return (await fn({ tenantId, newsletterKey, noticeKey })).data;
  }

  /** Creates (no `okey`) or updates a newsletter (`saveNewsletter`); `archive` archives it. Answers the document key. */
  public async save(tenantId: string, newsletter: NewsletterDraft, archive = false): Promise<string> {
    const fn = httpsCallable<{ tenantId: string; newsletter: NewsletterDraft; archive: boolean }, { key: string }>(this.functions, 'saveNewsletter');
    return (await fn({ tenantId, newsletter, archive })).data.key;
  }

  /** Imports parsed Mailchimp rows into a newsletter (`importNewsletterSubscribers`); answers five counts, never an address. */
  public async importRows(tenantId: string, groupKey: string, rows: ImportRow[]): Promise<ImportSummary> {
    const fn = httpsCallable<{ tenantId: string; groupKey: string; rows: ImportRow[] }, ImportSummary>(this.functions, 'importNewsletterSubscribers');
    return (await fn({ tenantId, groupKey, rows })).data;
  }

  /**
   * The subscriber's own «abbestellen»: asks first (Abbestellen / Abbrechen), ends the subscription through
   * `leave`, and answers with a toast. Resolves true only when the subscription ended.
   */
  public async leaveWithConfirm(tenantId: string, subscriptionKey: string, texts: LeaveTexts): Promise<boolean> {
    const confirmed = await confirm(this.alertController, texts.confirm, texts.ok, texts.cancel, true);
    if (!confirmed) return false;
    try {
      await this.leave(tenantId, subscriptionKey);
      await showToast(this.toastController, texts.done);
      return true;
    } catch (err) {
      console.error('NewsletterSubscriptionService.leaveWithConfirm: leaveNewsletter failed', err);
      await showToast(this.toastController, texts.error);
      return false;
    }
  }

  private query(tenantId: string, key: 'groupKey' | 'personKey', value: string): DbQuery[] {
    return [
      { key: 'tenants', operator: 'array-contains', value: tenantId },
      { key, operator: '==', value },
    ];
  }
}
