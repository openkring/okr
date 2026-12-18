// apps/functions/src/newsletter/manage.ts
//
// The in-app newsletter callables (spec 1.213 §5.2, §5.3, §5.5, §5.10):
// - `saveNewsletter`: create an org newsletter, change or archive one the caller manages;
// - `subscribeNewsletter`: the caller subscribes their own person;
// - `addNewsletterSubscriber`: a manager subscribes persons of the tenant (the membership question); without a
//   manager role only current members of the parent group;
// - `listNewsletterIssues`: the past issues, for an active subscriber or a manager;
// - `getNewsletterIssue`: one past issue, for the same readers — also one sent before they subscribed, which the
//   notices rules (recipients only) would refuse.
// Every callable is tenant-scoped (the newsletter's `tenants` must contain the caller's tenant — a newsletter of
// another tenant is answered like a missing one) and refuses while the `newsletter` block is off for the tenant.

import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type DocumentData, type Firestore } from 'firebase-admin/firestore';

import {
  AvatarInfo, GroupCollection, GroupModel, MembershipCollection, NewsletterScope, NewsletterSubscriptionCollection, NoticeCollection, OrgCollection,
  PersonCollection,
} from '@okr/shared-models';
import { canManageNewsletter, getFullName, isNewsletterVisibleTo, newsletterInvariantErrors, zurichStoreDate, type NewsletterViewer } from '@okr/shared-util-core';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';

import { groupMemberKeys, type MemberKeySource } from '../group/group-member-keys';
import { toStoreDate, toStoreDateTime } from '../srv/zurich-time';
import { canManageLoaded, loadNewsletter, loadViewer, newsletterBlockEnabled, type LoadedNewsletter } from './access';
import { subscriptionDoc } from './subscriber';
import { activeSubscriberKeys } from './subscribers';
import { isActiveSubscription } from './tenant-link.logic';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';
const SCOPES: readonly NewsletterScope[] = ['group', 'tenant', 'public'];
/** At most this many persons per `addNewsletterSubscriber` call (one membership dialog adds a handful). */
const MAX_PERSON_KEYS = 200;
const MAX_NAME = 200;
const MAX_SUBTITLE = 2000;

/*-------------------- shared steps --------------------*/

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') throw new HttpsError('invalid-argument', `${name} is required.`);
  return value;
}

/** Auth, App Check, tenant, block, caller: the common opening of every callable here. */
async function open(request: CallableRequest<{ tenantId?: unknown }>, cfName: string): Promise<{ db: Firestore; viewer: NewsletterViewer }> {
  checkAppCheckToken(request as never, cfName);
  checkAuthentication(request as never, cfName);
  const tenantId = requireString(request.data?.tenantId, 'tenantId');
  const db = getFirestore();
  const viewer = await loadViewer(db, request.auth?.uid ?? '', tenantId);
  if (!viewer) throw new HttpsError('permission-denied', 'Caller does not belong to this tenant.');
  if (!(await newsletterBlockEnabled(db, tenantId))) throw new HttpsError('failed-precondition', 'The newsletter is not enabled for this tenant.');
  return { db, viewer };
}

async function requireNewsletter(db: Firestore, tenantId: string, key: string): Promise<LoadedNewsletter> {
  const loaded = await loadNewsletter(db, tenantId, key);
  if (!loaded) throw new HttpsError('not-found', 'No such newsletter.');
  return loaded;
}

/** The person's active subscription exists → 'already'; else it is created → 'added'. One transaction per person. */
async function ensureSubscription(
  db: Firestore, tenantId: string, nl: GroupModel, personKey: string, personName: string, confirmedAt: string, now: Date,
): Promise<'added' | 'already'> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(db.collection(NewsletterSubscriptionCollection)
      .where('tenants', 'array-contains', tenantId)
      .where('personKey', '==', personKey)
      .where('groupKey', '==', nl.okey));
    if (snap.docs.some((d) => isActiveSubscription(d.data()))) return 'already';
    tx.create(db.collection(NewsletterSubscriptionCollection).doc(), subscriptionDoc({
      tenantId, groupKey: nl.okey, groupName: nl.name ?? '', dateOfEntry: toStoreDate(now), source: 'app', confirmedAt,
    }, personKey, personName));
    return 'added';
  });
}

/** The person of this tenant (not archived), or undefined. */
async function tenantPerson(db: Firestore, tenantId: string, personKey: string): Promise<DocumentData | undefined> {
  if (!personKey) return undefined;
  const p = (await db.collection(PersonCollection).doc(personKey).get()).data();
  if (!p || p['isArchived'] === true || !Array.isArray(p['tenants']) || !(p['tenants'] as unknown[]).includes(tenantId)) return undefined;
  return p;
}

const personNameOf = (p: DocumentData): string => getFullName(String(p['firstName'] ?? ''), String(p['lastName'] ?? ''));

/*-------------------- saveNewsletter --------------------*/

interface NewsletterDraft { okey?: unknown; name?: unknown; subTitle?: unknown; newsletterScope?: unknown; admins?: unknown }
interface SaveRequest { tenantId?: unknown; newsletter?: NewsletterDraft; archive?: unknown }

/** Only the AvatarInfo fields, as strings; entries without a key are dropped, duplicates keep the first. */
function sanitizeAdmins(value: unknown): AvatarInfo[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new HttpsError('invalid-argument', 'admins must be a list.');
  const seen = new Set<string>();
  const out: AvatarInfo[] = [];
  for (const raw of value) {
    const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const key = typeof a['key'] === 'string' ? a['key'] : '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const s = (f: string): string => (typeof a[f] === 'string' ? (a[f] as string) : '');
    out.push({ key, name1: s('name1'), name2: s('name2'), modelType: (s('modelType') || 'person') as AvatarInfo['modelType'], type: s('type'), subType: s('subType'), label: s('label') });
  }
  return out;
}

/**
 * The fields a client may set: name, description, scope, admins. Never kind, tenants or the parent. `admins` left out
 * (undefined) leaves `admins` / `adminKeys` out too, so an update keeps the stored ones; only an explicit list replaces them.
 */
function editableFields(draft: NewsletterDraft): Pick<GroupModel, 'name' | 'subTitle' | 'newsletterScope'> & Partial<Pick<GroupModel, 'admins' | 'adminKeys'>> {
  const name = typeof draft.name === 'string' ? draft.name.trim() : '';
  if (!name) throw new HttpsError('invalid-argument', 'name is required.');
  if (name.length > MAX_NAME) throw new HttpsError('invalid-argument', 'name is too long.');
  const subTitle = typeof draft.subTitle === 'string' ? draft.subTitle : '';
  if (subTitle.length > MAX_SUBTITLE) throw new HttpsError('invalid-argument', 'subTitle is too long.');
  const scope = draft.newsletterScope as NewsletterScope;
  if (!SCOPES.includes(scope)) throw new HttpsError('invalid-argument', 'newsletterScope is invalid.');
  if (draft.admins === undefined) return { name, subTitle, newsletterScope: scope };
  const admins = sanitizeAdmins(draft.admins);
  return { name, subTitle, newsletterScope: scope, admins, adminKeys: admins.map((a) => a.key) };
}

function assertInvariants(nl: Pick<GroupModel, 'kind' | 'newsletterScope' | 'parentModelType' | 'parentKey'>): void {
  const errors = newsletterInvariantErrors(nl);
  if (errors.length > 0) throw new HttpsError('invalid-argument', `Invalid newsletter: ${errors.join(', ')}.`);
}

export const saveNewsletter = onSecureCall('saveNewsletter',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<SaveRequest>): Promise<{ key: string }> => {
    const CF_NAME = 'saveNewsletter';
    const { db, viewer } = await open(request, CF_NAME);
    const tenantId = viewer.tenantId;
    const draft = request.data?.newsletter;
    if (!draft || typeof draft !== 'object') throw new HttpsError('invalid-argument', 'newsletter is required.');
    const archive = request.data?.archive === true;

    if (draft.okey === undefined || draft.okey === '') {
      // create: an org newsletter owned by the tenant org, for tenant-level managers only (group newsletters come from the group, §5.4)
      // a role decides: the new document has no admins yet, so its own adminKeys cannot grant anything
      if (!canManageNewsletter({ adminKeys: [], tenants: [tenantId] } as unknown as GroupModel, viewer)) {
        throw new HttpsError('permission-denied', 'Only a manager of the tenant may create a newsletter.');
      }
      if (archive) throw new HttpsError('invalid-argument', 'A new newsletter cannot be archived.');
      const fields = editableFields(draft);
      const doc = {
        kind: 'newsletter' as const, parentModelType: 'org' as const, parentKey: tenantId, tenants: [tenantId],
        admins: [] as AvatarInfo[], adminKeys: [] as string[], ...fields,
      };
      assertInvariants(doc);
      const org = (await db.collection(OrgCollection).doc(tenantId).get()).data();
      const ref = db.collection(GroupCollection).doc();
      await ref.create({
        ...doc, parentName: String(org?.['name'] ?? ''),
        notes: '', tags: '', icon: 'group', color: '',
        hasContent: false, hasChat: false, hasCalendar: false, hasTasks: false, hasFiles: false, hasMembers: false,
        hasNewsletter: false, filesFolder: '', matrixRoomId: '', memberKeys: [],
        visibility: '', notifyType: 'memberOnly', isArchived: false, index: `n:${fields.name} k:${ref.id}`,
      });
      logger.info(`${CF_NAME}: created (tenant ${tenantId})`);
      return { key: ref.id };
    }

    const key = requireString(draft.okey, 'newsletter.okey');
    const loaded = await requireNewsletter(db, tenantId, key);
    if (!canManageLoaded(loaded, viewer)) throw new HttpsError('permission-denied', 'Caller does not manage this newsletter.');
    const fields = editableFields(draft);
    // kind, tenants and parent stay as stored; the invariants are checked on the result
    assertInvariants({ ...loaded.nl, ...fields });
    const patch: DocumentData = { ...fields, index: `n:${fields.name} k:${key}` };
    if (archive && loaded.nl.isArchived !== true) {
      // a group's newsletter follows the group's switch (§5.4); subscribers must be removed first (1.169)
      if (loaded.nl.parentModelType === 'group') {
        throw new HttpsError('failed-precondition', 'A group newsletter is switched off in the group.');
      }
      if ((await activeSubscriberKeys(db, tenantId, key)).size > 0) {
        throw new HttpsError('failed-precondition', 'The newsletter still has subscribers.');
      }
      patch['isArchived'] = true;
    }
    await db.collection(GroupCollection).doc(key).update(patch);
    logger.info(`${CF_NAME}: updated (tenant ${tenantId})`);
    return { key };
  },
);

/*-------------------- subscribeNewsletter --------------------*/

interface NewsletterRequest { tenantId?: unknown; newsletterKey?: unknown }

export const subscribeNewsletter = onSecureCall('subscribeNewsletter',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<NewsletterRequest>): Promise<{ state: 'subscribed' | 'alreadyActive' }> => {
    const CF_NAME = 'subscribeNewsletter';
    const { db, viewer } = await open(request, CF_NAME);
    const key = requireString(request.data?.newsletterKey, 'newsletterKey');
    const loaded = await requireNewsletter(db, viewer.tenantId, key);
    if (loaded.nl.isArchived === true) throw new HttpsError('not-found', 'No such newsletter.');
    if (!isNewsletterVisibleTo(loaded.nl, viewer, loaded.parent)) throw new HttpsError('permission-denied', 'This newsletter is not open to the caller.');
    const person = await tenantPerson(db, viewer.tenantId, viewer.personKey);
    if (!person) throw new HttpsError('failed-precondition', 'The caller has no person in this tenant.');
    // the authenticated click is the consent: no double opt-in
    const now = new Date();
    const result = await ensureSubscription(db, viewer.tenantId, loaded.nl, viewer.personKey, personNameOf(person), toStoreDateTime(now), now);
    logger.info(`${CF_NAME}: ${result} (tenant ${viewer.tenantId})`);
    return { state: result === 'added' ? 'subscribed' : 'alreadyActive' };
  },
);

/*-------------------- addNewsletterSubscriber --------------------*/

/**
 * Are all `personKeys` current members of the newsletter's parent group? false without a parent group (an org
 * newsletter). The `memberKeys` mirror is read first; keys it lacks are checked against the memberships
 * themselves (same rule as the mirror), because the membership dialog asks right after creating the membership,
 * before the trigger has updated the mirror.
 */
async function allParentMembers(db: Firestore, loaded: LoadedNewsletter, personKeys: string[]): Promise<boolean> {
  const parent = loaded.parent;
  if (!parent?.okey) return false;
  const mirror = new Set(parent.memberKeys ?? []);
  const missing = personKeys.filter((k) => !mirror.has(k));
  if (missing.length === 0) return true;
  const snap = await db.collection(MembershipCollection).where('orgKey', '==', parent.okey).get();
  const live = new Set(groupMemberKeys(snap.docs.map((d) => d.data() as MemberKeySource), zurichStoreDate(), parent.tenants));
  return missing.every((k) => live.has(k));
}

/** A tenant-level manager role: `canManageNewsletter` on a document without admins and without a parent decides on roles only. */
function hasManagerRole(viewer: NewsletterViewer): boolean {
  return canManageNewsletter({ adminKeys: [], tenants: [viewer.tenantId] } as unknown as GroupModel, { ...viewer, personKey: '' });
}

interface AddRequest { tenantId?: unknown; newsletterKey?: unknown; personKeys?: unknown }

export const addNewsletterSubscriber = onSecureCall('addNewsletterSubscriber',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<AddRequest>): Promise<{ added: number; already: number }> => {
    const CF_NAME = 'addNewsletterSubscriber';
    const { db, viewer } = await open(request, CF_NAME);
    const key = requireString(request.data?.newsletterKey, 'newsletterKey');
    const raw = request.data?.personKeys;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PERSON_KEYS || !raw.every((k) => typeof k === 'string' && k !== '')) {
      throw new HttpsError('invalid-argument', `personKeys must be 1 to ${MAX_PERSON_KEYS} keys.`);
    }
    const personKeys = [...new Set(raw as string[])];
    const loaded = await requireNewsletter(db, viewer.tenantId, key);
    if (loaded.nl.isArchived === true) throw new HttpsError('not-found', 'No such newsletter.');
    if (!canManageLoaded(loaded, viewer)) throw new HttpsError('permission-denied', 'Caller does not manage this newsletter.');

    // without a manager role, a newsletter / parent-group admin may add only current members of the parent group:
    // the membership dialog's flow. Anyone else must subscribe themselves (consent). Checked before the first write.
    if (!hasManagerRole(viewer) && !(await allParentMembers(db, loaded, personKeys))) {
      throw new HttpsError('permission-denied', 'Only members of the group may be added to this newsletter.');
    }

    // every person must belong to the tenant — checked for all before the first write
    const persons = new Map<string, string>();
    for (const personKey of personKeys) {
      const p = await tenantPerson(db, viewer.tenantId, personKey);
      if (!p) throw new HttpsError('invalid-argument', 'A person does not belong to this tenant.');
      persons.set(personKey, personNameOf(p));
    }
    const now = new Date();
    let added = 0;
    let already = 0;
    for (const [personKey, personName] of persons) {
      // added by a manager: no confirmation of the person's own
      if (await ensureSubscription(db, viewer.tenantId, loaded.nl, personKey, personName, '', now) === 'added') added++;
      else already++;
    }
    logger.info(`${CF_NAME}: ${added} added, ${already} already (tenant ${viewer.tenantId})`);
    return { added, already };
  },
);

/*-------------------- listNewsletterIssues --------------------*/

export interface NewsletterIssue { key: string; title: string; date: string }

/** The past issues are for an active subscriber of the newsletter or one of its managers (spec 1.213 §5.10). */
async function requireIssueReader(db: Firestore, viewer: NewsletterViewer, loaded: LoadedNewsletter, key: string): Promise<void> {
  const allowed = canManageLoaded(loaded, viewer)
    || (viewer.personKey !== '' && (await activeSubscriberKeys(db, viewer.tenantId, key)).has(viewer.personKey));
  if (!allowed) throw new HttpsError('permission-denied', 'Only an active subscriber or a manager may read the past issues.');
}

export const listNewsletterIssues = onSecureCall('listNewsletterIssues',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<NewsletterRequest>): Promise<{ issues: NewsletterIssue[] }> => {
    const CF_NAME = 'listNewsletterIssues';
    const { db, viewer } = await open(request, CF_NAME);
    const key = requireString(request.data?.newsletterKey, 'newsletterKey');
    const loaded = await requireNewsletter(db, viewer.tenantId, key);
    await requireIssueReader(db, viewer, loaded, key);

    // all issues, regardless of the subscription date (owner decision); sorted here, so no composite index
    const snap = await db.collection(NoticeCollection)
      .where('tenants', 'array-contains', viewer.tenantId)
      .where('newsletterGroupKey', '==', key)
      .get();
    const issues = snap.docs
      .filter((d) => d.data()['isArchived'] !== true)
      .map((d) => ({ key: d.id, title: String(d.data()['subject'] ?? ''), date: String(d.data()['sentAt'] ?? '') }))
      .sort((a, b) => b.date.localeCompare(a.date));
    return { issues };
  },
);

/*-------------------- getNewsletterIssue --------------------*/

/** One past issue as the notice page draws it: subject, send time and the sanitised HTML body. No sender, no recipients. */
export interface NewsletterIssueContent { key: string; subject: string; sentAt: string; body: string }

export const getNewsletterIssue = onSecureCall('getNewsletterIssue',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<NewsletterRequest & { noticeKey?: unknown }>): Promise<NewsletterIssueContent> => {
    const CF_NAME = 'getNewsletterIssue';
    const { db, viewer } = await open(request, CF_NAME);
    const key = requireString(request.data?.newsletterKey, 'newsletterKey');
    const noticeKey = requireString(request.data?.noticeKey, 'noticeKey');
    const loaded = await requireNewsletter(db, viewer.tenantId, key);
    await requireIssueReader(db, viewer, loaded, key);

    // a notice of another newsletter or tenant, or an archived one, is answered like a missing one
    const snap = await db.collection(NoticeCollection).doc(noticeKey).get();
    const notice = snap.exists ? snap.data() : undefined;
    const tenants = Array.isArray(notice?.['tenants']) ? notice['tenants'] as unknown[] : [];
    if (!notice || notice['newsletterGroupKey'] !== key || !tenants.includes(viewer.tenantId) || notice['isArchived'] === true) {
      throw new HttpsError('not-found', 'No such issue.');
    }
    // `body` holds the rendered HTML also for a notice written in the block editor (NoticeModel.blocks)
    return { key: noticeKey, subject: String(notice['subject'] ?? ''), sentAt: String(notice['sentAt'] ?? ''), body: String(notice['body'] ?? '') };
  },
);
