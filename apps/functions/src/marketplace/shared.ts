// apps/functions/src/marketplace/shared.ts
//
// What the marketplace triggers share (spec 1.183 §13): the board admins, the listing deep link and
// the push call. Logs name keys only — never an e-mail address or a message text (privacy).

import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { ListingModelName, MarketplaceBoardCollection, type ListingModel, type MarketplaceBoardModel } from '@okr/shared-models';
import { getFullName } from '@okr/shared-util-core';
import { getListingPath } from '@okr/social-marketplace-util';

import { pushToPersons } from '../srv/push';

export const REGION = 'europe-west6';

/** The push `type` of every marketplace notice. */
export const MARKETPLACE_PUSH_TYPE = 'marketplace';

/** `listing.<okey>` (the comment parentKey) → `<okey>`; undefined for a comment on anything else. */
export function listingKeyFromParent(parentKey: string | undefined): string | undefined {
  const prefix = `${ListingModelName}.`;
  if (!parentKey?.startsWith(prefix)) return undefined;
  const key = parentKey.slice(prefix.length);
  return key.length > 0 ? key : undefined;
}

/** The listing's tenant: a listing has exactly the board's one tenant. */
export function listingTenantOf(listing: Pick<ListingModel, 'tenants'>): string {
  return listing.tenants?.[0] ?? '';
}

/** Cut a user text for a push body. */
export function shortText(text: string | undefined, max = 120): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** The neutral name when the person doc gives none. */
export const UNKNOWN_WRITER = 'Jemand';

interface PersonNameDoc { firstName?: string; lastName?: string; tenants?: string[] }

/** A display name from a person doc of the tenant, or the neutral word (pure). */
export function personDisplayName(person: PersonNameDoc | undefined, tenantId: string): string {
  if (!person || !(person.tenants ?? []).includes(tenantId)) return UNKNOWN_WRITER;
  return getFullName(person.firstName, person.lastName) || UNKNOWN_WRITER;
}

/**
 * The name shown for a writer (ruling F14): read from `persons/<personKey>`, never from a client-written
 * name field on the comment or inquiry.
 */
export async function readPersonName(personKey: string, tenantId: string): Promise<string> {
  if (!personKey) return UNKNOWN_WRITER;
  const snap = await getFirestore().collection('persons').doc(personKey).get();
  return personDisplayName(snap.exists ? (snap.data() as PersonNameDoc) : undefined, tenantId);
}

export async function readBoard(boardKey: string): Promise<MarketplaceBoardModel | undefined> {
  if (!boardKey) return undefined;
  const snap = await getFirestore().collection(MarketplaceBoardCollection).doc(boardKey).get();
  return snap.exists ? ({ ...(snap.data() as MarketplaceBoardModel), okey: snap.id }) : undefined;
}

interface UserDoc { personKey?: string; tenants?: string[]; isArchived?: boolean }
interface GroupDoc { tenants?: string[]; adminKeys?: string[] }

/**
 * The person keys of the board admins, as the rules define them (isMarketplaceBoardAdmin): every tenant
 * admin — `users/{uid}.roles.admin`, never a token claim (role claims are never minted) — plus, for a board
 * owned by `group.<okey>`, that group's `adminKeys` when the group belongs to the tenant. The tenant is
 * narrowed in memory, so no composite (roles.admin, tenants) index is needed.
 */
export async function boardAdminKeys(board: Pick<MarketplaceBoardModel, 'owner'>, tenantId: string): Promise<string[]> {
  const db = getFirestore();
  const keys = new Set<string>();
  const admins = await db.collection('users').where('roles.admin', '==', true).get();
  for (const doc of admins.docs) {
    const user = doc.data() as UserDoc;
    if (!user.isArchived && (user.tenants ?? []).includes(tenantId) && user.personKey) keys.add(user.personKey);
  }
  const owner = board.owner ?? '';
  if (owner.startsWith('group.')) {
    const groupKey = owner.slice('group.'.length);
    if (groupKey) {
      const group = (await db.collection('groups').doc(groupKey).get()).data() as GroupDoc | undefined;
      if (group && (group.tenants ?? []).includes(tenantId)) {
        for (const key of group.adminKeys ?? []) if (key) keys.add(key);
      }
    }
  }
  return [...keys];
}

export interface ListingNotice {
  personKeys: string[];
  tenantId: string;
  boardKey: string;
  listingKey: string;
  title: string;
  body: string;
}

/** One push about a listing; never throws (pushToPersons does not either — a notice is an extra). */
export async function pushListingNotice(notice: ListingNotice, context: string): Promise<void> {
  const keys = [...new Set(notice.personKeys)].filter(Boolean);
  if (keys.length === 0 || !notice.tenantId) return;
  try {
    const result = await pushToPersons(keys, {
      source: 'marketplace',
      type: MARKETPLACE_PUSH_TYPE,
      tenantId: notice.tenantId,
      title: notice.title,
      body: notice.body,
      url: getListingPath(notice.boardKey, notice.listingKey),
      channelId: `${ListingModelName}.${notice.listingKey}`,
    }, context);
    logger.info(`${context}: listing ${notice.listingKey} — ${result.recipients} device(s), ${result.sent} sent, ${result.failed} failed`);
  } catch (err) {
    logger.warn(`${context}: push for listing ${notice.listingKey} failed:`, err);
  }
}
