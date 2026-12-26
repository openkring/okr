// apps/functions/src/marketplace/listing-triggers.ts
//
// Spec 1.183 §13.
// Phase A — the approval notices of a listing:
// - → submitted: the board admins are told («Neues Inserat zur Prüfung»), push only.
// - submitted → open (approved) and submitted → draft (rejected): the author is told by push and e-mail.
//   Ruling F10: a rejection carries no note; the text sends the author to the board admins.
// Phase B — a listing that opens for the first time (publish or approve, never a reopen):
// - an offer: the authors of matching open requests on the board («Passt zu deinem Gesuch»);
// - any listing: the board's subscribers whose direction and categories match.
// Push only (owner decision B3). Both phases run on the same write (an approval is also a new listing).

import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { ListingCollection, MarketplaceSubscriptionCollection, ResourceCollection, type ListingDirection, type ListingModel, type MarketplaceSubscriptionModel } from '@okr/shared-models';
import { isNewlyOpened, newListingRecipients, requestMatchesOffer, subscriptionMatches } from '@okr/social-marketplace-util';

import { createFirestoreDeps } from '../workflow/firestore-deps';
import { boardAdminKeys, listingTenantOf, pushListingNotice, readBoard, readPersonName, REGION, UNKNOWN_WRITER } from './shared';
import { APPROVED_TITLE, approvedText, decisionMailContent, decisionSubject, listingUrl, mailContext, REJECTED_TITLE, rejectedText, sendMarketplaceMail } from './mail';

export type ListingNoticeKind = 'submitted' | 'approved' | 'rejected';

/** Which notice a state change sends, if any (pure). */
export function listingNoticeKind(before: Partial<ListingModel> | undefined, after: Partial<ListingModel> | undefined): ListingNoticeKind | undefined {
  if (!after || after.isArchived) return undefined;
  const from = before?.state;
  const to = after.state;
  if (to === 'submitted' && from !== 'submitted') return 'submitted';
  if (from === 'submitted' && to === 'open') return 'approved';
  if (from === 'submitted' && to === 'draft') return 'rejected';
  return undefined;
}

/** Push body of «Neues Inserat zur Prüfung» (pure): «<author>: <title>», the title alone when the author is unknown. */
export function submittedNoticeBody(authorName: string, title: string): string {
  return authorName && authorName !== UNKNOWN_WRITER ? `${authorName}: ${title}` : title;
}

/** Push text for the author of a matching request (pure). */
export function matchNoticeText(offerTitle: string, boardName: string): { title: string; body: string } {
  return { title: 'Passt zu deinem Gesuch', body: `«${offerTitle}» auf ${boardName}` };
}

/** Push text for a board subscriber (pure). */
export function subscriberNoticeText(direction: ListingDirection, listingTitle: string, boardName: string): { title: string; body: string } {
  return { title: `${direction === 'request' ? 'Neues Gesuch' : 'Neues Angebot'} auf ${boardName}`, body: listingTitle };
}

/**
 * D11: what happens to the listing's own item (`resources/<listing okey>`) on a listing write (pure).
 * A linked club resource (`resourceKey` ≠ the listing key) and a legacy listing without an item are never touched.
 */
export function itemFollowUp(listingKey: string, before: Partial<ListingModel> | undefined, after: Partial<ListingModel> | undefined): 'archive' | 'delete' | undefined {
  if (!after) return before?.resourceKey === listingKey ? 'delete' : undefined;
  if (after.resourceKey !== listingKey) return undefined;
  return after.isArchived && !before?.isArchived ? 'archive' : undefined;
}

/**
 * Whether a stored resource is the listing's own item (pure). The listing id is client-chosen, so a listing could
 * borrow the id of a club resource: only a `marketplace` resource in exactly the listing's tenants may follow it.
 */
export function isOwnItemOf(stored: { type?: string; tenants?: string[] } | undefined, listingTenants: string[]): boolean {
  if (!stored || stored.type !== 'marketplace') return false;
  const tenants = stored.tenants ?? [];
  return tenants.length === listingTenants.length && tenants.every((t) => listingTenants.includes(t));
}

/** Archives or deletes the own item with its listing; a missing item or a resource that is not its item is left alone. */
async function followItem(listingKey: string, listingTenants: string[], action: 'archive' | 'delete'): Promise<void> {
  const ref = getFirestore().collection(ResourceCollection).doc(listingKey);
  const snap = await ref.get();
  if (!snap.exists) return;
  if (!isOwnItemOf(snap.data(), listingTenants)) {
    logger.warn(`${CONTEXT}: resource ${listingKey} is not the listing's item — left alone`);
    return;
  }
  if (action === 'delete') await ref.delete();
  else await ref.update({ isArchived: true });
  logger.info(`${CONTEXT}: item ${listingKey} ${action}d with its listing`);
}

const CONTEXT = 'onListingWritten';

export const onListingWritten = onDocumentWritten(
  { document: 'marketplace-listings/{listingId}', region: REGION, secrets: ['SENTRY_FUNCTIONS_DSN'] },
  async (event) => {
    const listingKey = event.params.listingId;
    const before = event.data?.before.data() as Partial<ListingModel> | undefined;
    const after = event.data?.after.data() as Partial<ListingModel> | undefined;
    const itemAction = itemFollowUp(listingKey, before, after);
    if (itemAction) {
      try {
        await followItem(listingKey, (after ?? before)?.tenants ?? [], itemAction);
      } catch (err) {
        logger.warn(`${CONTEXT}: item ${listingKey} ${itemAction} failed:`, err);
      }
    }
    const kind = listingNoticeKind(before, after);
    if (isNewlyOpened(before, after) && after) {
      try {
        await sendNewListingNotices(listingKey, after);
      } catch (err) {
        logger.warn(`${CONTEXT}: new-listing notices for ${listingKey} failed:`, err);
      }
    }
    if (!kind || !after) return;

    const tenantId = listingTenantOf({ tenants: after.tenants ?? [] });
    const boardKey = after.boardKey ?? '';
    const title = after.title ?? '';
    const authorKey = after.authorKey ?? '';
    if (!tenantId) {
      logger.warn(`${CONTEXT}: listing ${listingKey} has no tenant — no notice`);
      return;
    }

    if (kind === 'submitted') {
      const board = await readBoard(boardKey);
      if (!board) {
        logger.warn(`${CONTEXT}: board ${boardKey} of listing ${listingKey} not found — no notice`);
        return;
      }
      const admins = (await boardAdminKeys(board, tenantId)).filter((key) => key !== authorKey);
      const author = await readPersonName(authorKey, tenantId); // never the client-written after.authorName
      await pushListingNotice({
        personKeys: admins, tenantId, boardKey, listingKey,
        title: 'Neues Inserat zur Prüfung',
        body: submittedNoticeBody(author, title),
      }, CONTEXT);
      return;
    }

    const approved = kind === 'approved';
    await pushListingNotice({
      personKeys: [authorKey], tenantId, boardKey, listingKey,
      title: approved ? APPROVED_TITLE : REJECTED_TITLE,
      body: approved ? approvedText(title) : rejectedText(title),
    }, CONTEXT);

    const to = await createFirestoreDeps().emailFor(authorKey, tenantId);
    if (!to) {
      logger.warn(`${CONTEXT}: author ${authorKey} of listing ${listingKey} has no e-mail address — push only`);
      return;
    }
    const { appDomain, from } = await mailContext(tenantId);
    const sent = await sendMarketplaceMail(tenantId, from, {
      to,
      subject: decisionSubject(approved),
      content: decisionMailContent(approved, title, listingUrl(appDomain, boardKey, listingKey)),
    }, CONTEXT);
    logger.info(`${CONTEXT}: listing ${listingKey} ${kind}, e-mail ${sent ? 'sent' : 'failed'}`);
  },
);

/** Phase B: matching request authors and subscribers of a newly opened listing; push only, counts in the log. */
async function sendNewListingNotices(listingKey: string, listing: Partial<ListingModel>): Promise<void> {
  const tenantId = listingTenantOf({ tenants: listing.tenants ?? [] });
  const boardKey = listing.boardKey ?? '';
  if (!tenantId || !boardKey) return;
  const board = await readBoard(boardKey);
  if (!board) {
    logger.warn(`${CONTEXT}: board ${boardKey} of listing ${listingKey} not found — no new-listing notice`);
    return;
  }
  const db = getFirestore();
  const direction = listing.direction ?? 'offer';
  const target = { direction, categoryKey: listing.categoryKey ?? '' };

  let matchKeys: string[] = [];
  if (direction === 'offer') {
    const requests = await db.collection(ListingCollection)
      .where('tenants', 'array-contains', tenantId)
      .where('boardKey', '==', boardKey)
      .where('direction', '==', 'request')
      .where('state', '==', 'open')
      .get();
    matchKeys = requests.docs
      .map((doc) => doc.data() as Partial<ListingModel>)
      .filter((request) => !request.isArchived && requestMatchesOffer({ categoryKey: request.categoryKey ?? '' }, target))
      .map((request) => request.authorKey ?? '');
  }

  const subs = await db.collection(MarketplaceSubscriptionCollection)
    .where('tenants', 'array-contains', tenantId)
    .where('boardKey', '==', boardKey)
    .get();
  const subscriberKeys = subs.docs
    .map((doc) => doc.data() as Partial<MarketplaceSubscriptionModel>)
    .filter((sub) => subscriptionMatches({ isArchived: !!sub.isArchived, directions: sub.directions ?? ['offer'], categoryKeys: sub.categoryKeys ?? [] }, target))
    .map((sub) => sub.personKey ?? '');

  const recipients = newListingRecipients(listing.authorKey ?? '', matchKeys, subscriberKeys);
  const title = listing.title ?? '';
  const boardName = board.name ?? '';
  if (recipients.match.length > 0) {
    await pushListingNotice({ personKeys: recipients.match, tenantId, boardKey, listingKey, ...matchNoticeText(title, boardName) }, CONTEXT);
  }
  if (recipients.subscribers.length > 0) {
    await pushListingNotice({ personKeys: recipients.subscribers, tenantId, boardKey, listingKey, ...subscriberNoticeText(direction, title, boardName) }, CONTEXT);
  }
  logger.info(`${CONTEXT}: listing ${listingKey} opened — ${recipients.match.length} match, ${recipients.subscribers.length} subscriber notice(s)`);
}
