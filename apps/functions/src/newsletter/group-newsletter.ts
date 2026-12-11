import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { GroupCollection } from '@okr/shared-models';
import { groupNewsletterKey, newsletterScopeOf, zurichStoreDate } from '@okr/shared-util-core';

import type { GroupWrittenEvent } from '../group/group-written-event';
import { newsletterBlockEnabled } from './access';
import { activeSubscriberKeys } from './subscribers';
import { endSubscription } from './unsubscribe';

/*-------------------- the group's own newsletter (spec 1.213 §5.4) --------------------*/

type GroupDoc = Record<string, unknown>;

/** Only an ordinary group owns a newsletter: read as `kind ?? 'group'` (legacy documents carry no kind). */
function isOrdinaryGroup(data: GroupDoc): boolean {
  return (data['kind'] ?? 'group') === 'group';
}

/** The newsletter document of a group: name, admins and tenants only — the shape `asNewsletterGroup` gives (spec 1.169). */
export function buildGroupNewsletter(groupKey: string, group: GroupDoc): GroupDoc {
  const key = groupNewsletterKey(groupKey);
  const name = String(group['name'] ?? '');
  const admins = Array.isArray(group['admins']) ? group['admins'] : [];
  const adminKeys = Array.isArray(group['adminKeys']) ? group['adminKeys'] : [];
  return {
    okey: key, name, kind: 'newsletter', newsletterScope: 'group', subTitle: '', notes: '', tags: '', icon: 'group',
    hasContent: false, hasChat: false, hasCalendar: false, hasTasks: false, hasFiles: false, hasMembers: false,
    hasNewsletter: false, filesFolder: '', matrixRoomId: '',
    admins, adminKeys,
    parentKey: groupKey, parentName: name, parentModelType: 'group',
    visibility: '', notifyType: 'memberOnly',
    tenants: Array.isArray(group['tenants']) ? group['tenants'] : [],
    isArchived: false, index: `n:${name} k:${key}`,
  };
}

/**
 * Creates the group's newsletter, restores an archived one, leaves an active one untouched. One
 * transaction, so two concurrent switch-ons cannot make two documents or overwrite an existing one.
 */
export async function ensureGroupNewsletter(db: Firestore, groupKey: string, group: GroupDoc): Promise<'created' | 'restored' | 'unchanged'> {
  const ref = db.collection(GroupCollection).doc(groupNewsletterKey(groupKey));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.create(ref, buildGroupNewsletter(groupKey, group));
      return 'created';
    }
    if (snap.data()?.['isArchived'] === true) {
      // The archived snapshot may carry stale admins/tenants/name: refresh them from the parent group.
      // Subscriptions and newsletterScope (possibly set by a manager) stay as they are.
      const fresh = buildGroupNewsletter(groupKey, group);
      tx.update(ref, {
        isArchived: false, admins: fresh['admins'], adminKeys: fresh['adminKeys'], tenants: fresh['tenants'],
        name: fresh['name'], parentName: fresh['parentName'], index: fresh['index'],
      });
      return 'restored';
    }
    return 'unchanged';
  });
}

/** Does any tenant of the group still have an active subscriber to the group's newsletter? */
async function hasActiveSubscribers(db: Firestore, newsletterKey: string, tenants: string[]): Promise<boolean> {
  for (const tenant of tenants) {
    if ((await activeSubscriberKeys(db, tenant, newsletterKey)).size > 0) return true;
  }
  return false;
}

/**
 * Group trigger handler (onGroupDocWritten): follows `hasNewsletter` of an ordinary group (spec 1.213 §5.4).
 * - false → true: creates `<groupKey>-newsletter` (or restores an archived one), if the tenant has the newsletter block;
 * - true → false: with active subscribers the switch is written back to `true` (safety net — the client check
 *   is the primary guard); without, the newsletter is archived.
 * Loop-free: it acts only on a change of `hasNewsletter`; the write-back's own run (false → true) finds the
 * newsletter active and does nothing. Deletions and newsletter / chat / pinboard documents are ignored.
 */
export async function handleGroupNewsletterSwitch(event: GroupWrittenEvent): Promise<void> {
  const after = event.data?.after;
  if (!after?.exists) return;
  const data = (after.data() ?? {}) as GroupDoc;
  if (!isOrdinaryGroup(data)) return;
  const before = event.data?.before?.exists ? (event.data.before.data() as GroupDoc) : undefined;
  const has = data['hasNewsletter'] === true;
  const had = before?.['hasNewsletter'] === true;
  if (has === had) return;

  const groupKey = event.params.groupId;
  const tenants = Array.isArray(data['tenants']) ? (data['tenants'] as string[]) : [];
  const db = getFirestore();
  try {
    if (has) {
      // Only the group's tenants that have the newsletter block carry the newsletter (the group's tenants are client-editable).
      const enabledTenants: string[] = [];
      for (const tenant of tenants) if (await newsletterBlockEnabled(db, tenant)) enabledTenants.push(tenant);
      if (enabledTenants.length === 0) return;
      const result = await ensureGroupNewsletter(db, groupKey, { ...data, tenants: enabledTenants });
      logger.info('groupNewsletter: switched on', { groupKey, result });
      return;
    }
    const newsletterKey = groupNewsletterKey(groupKey);
    if (await hasActiveSubscribers(db, newsletterKey, tenants)) {
      await after.ref.update({ hasNewsletter: true });
      logger.warn('groupNewsletter: switch-off refused, the newsletter has subscribers', { groupKey });
      return;
    }
    const ref = db.collection(GroupCollection).doc(newsletterKey);
    if ((await ref.get()).exists) {
      await ref.update({ isArchived: true });
      logger.info('groupNewsletter: switched off, newsletter archived', { groupKey });
    }
  } catch (error) {
    logger.error('groupNewsletter: switch failed', { groupKey, error });
  }
}

/**
 * Group trigger handler (onGroupDocWritten): a person who leaves the group (a key dropped from `memberKeys`)
 * is signed off the group's own newsletter when that has scope `group` (spec 1.213 §5.5). A `tenant`-scope
 * newsletter is open to anyone of the tenant, so its subscriptions stay. Only updates of ordinary groups count;
 * the newsletter is looked up only when somebody actually left, and an archived one is ignored.
 * `endSubscription` is per tenant, so it runs for each tenant of the newsletter; a removed member without an
 * active subscription is a no-op there. Loop-free: it writes subscriptions only, never the group.
 */
export async function handleGroupNewsletterMemberExit(event: GroupWrittenEvent): Promise<void> {
  const before = event.data?.before;
  const after = event.data?.after;
  if (!before?.exists || !after?.exists) return;
  const data = (after.data() ?? {}) as GroupDoc;
  if (!isOrdinaryGroup(data)) return;
  const keysOf = (d: GroupDoc): string[] => (Array.isArray(d['memberKeys']) ? (d['memberKeys'] as string[]) : []);
  const remaining = new Set(keysOf(data));
  const removed = keysOf((before.data() ?? {}) as GroupDoc).filter((k) => !remaining.has(k));
  if (removed.length === 0) return;

  const groupKey = event.params.groupId;
  const newsletterKey = groupNewsletterKey(groupKey);
  const db = getFirestore();
  try {
    const nl = (await db.collection(GroupCollection).doc(newsletterKey).get()).data();
    if (!nl || nl['isArchived'] === true || newsletterScopeOf(nl as never) !== 'group') return;
    const nlTenants = Array.isArray(nl['tenants']) ? (nl['tenants'] as string[]) : [];
    const today = zurichStoreDate();
    for (const personKey of removed) {
      for (const tenant of nlTenants) await endSubscription(db, tenant, personKey, newsletterKey, today);
    }
    logger.info('groupNewsletter: member exit ended subscriptions', { groupKey, removed: removed.length });
  } catch (error) {
    logger.error('groupNewsletter: member exit failed', { groupKey, error });
  }
}
