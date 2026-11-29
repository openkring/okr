// apps/functions/src/marketplace/comment-trigger.ts
//
// Spec 1.183 §8.1, §13: a new comment (question) on a listing — parentKey `listing.<okey>`.
// Keeps the listing's `commentCount` (client-immutable, see firestore.rules) and tells the author
// («Neue Frage …») and the earlier commenters («Neue Antwort …»), never the comment's own author.
// Create only: a corrected typo is not news. A trigger retry may count a comment twice (the
// counter is a display hint for the list card, not a ledger).
//
// Ruling F14: a comment's fields are client-written, so nothing in it is trusted on its own. It is
// counted and announced only when it shares the listing's tenant and the listing is open or reserved
// and not archived; earlier commenters come only from comments of that tenant; the writer's name in
// the push is read from the person doc, never from `comment.authorName`.

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { ListingCollection, type ListingModel } from '@okr/shared-models';

import { listingKeyFromParent, listingTenantOf, pushListingNotice, readPersonName, REGION, shortText } from './shared';

interface CommentDoc {
  parentKey?: string;
  authorKey?: string;
  description?: string;
  tenants?: string[];
  isArchived?: boolean;
}

const CONTEXT = 'onListingCommentCreated';

/** Who hears of a new comment (pure): the listing author and the earlier commenters, never the writer. */
export function commentRecipients(listingAuthorKey: string, commenterKey: string, earlierCommenterKeys: string[]): { author: string[]; commenters: string[] } {
  const author = listingAuthorKey && listingAuthorKey !== commenterKey ? [listingAuthorKey] : [];
  const commenters = [...new Set(earlierCommenterKeys)].filter((key) => key && key !== commenterKey && key !== listingAuthorKey);
  return { author, commenters };
}

/**
 * Whether a comment is counted and announced (pure, rulings F14/F15): the comment's tenants equal the listing's
 * (the same list the rules require on create), listing open or reserved, not archived.
 */
export function isCountableListingComment(commentTenants: string[] | undefined, listing: Partial<ListingModel>): boolean {
  const tenant = listingTenantOf({ tenants: listing.tenants ?? [] });
  const listingTenants = listing.tenants ?? [];
  const tenants = commentTenants ?? [];
  return !!tenant
    && tenants.length === listingTenants.length
    && tenants.every((t, i) => t === listingTenants[i])
    && (listing.state === 'open' || listing.state === 'reserved')
    && !listing.isArchived;
}

export const onListingCommentCreated = onDocumentCreated(
  { document: 'comments/{commentId}', region: REGION },
  async (event) => {
    const commentKey = event.params.commentId;
    const comment = event.data?.data() as CommentDoc | undefined;
    if (!comment || comment.isArchived) return;
    const listingKey = listingKeyFromParent(comment.parentKey);
    if (!listingKey) return; // a comment on something else

    const db = getFirestore();
    const ref = db.collection(ListingCollection).doc(listingKey);
    const snap = await ref.get();
    const listing = snap.exists ? (snap.data() as Partial<ListingModel>) : undefined;
    if (!listing || !isCountableListingComment(comment.tenants, listing)) {
      logger.warn(`${CONTEXT}: comment ${commentKey} does not belong to a live listing ${listingKey} of its tenant — not counted`);
      return;
    }
    await ref.update({ commentCount: FieldValue.increment(1) });

    const tenantId = listingTenantOf({ tenants: listing.tenants ?? [] });
    const commenterKey = comment.authorKey ?? '';

    const [earlier, writer] = await Promise.all([
      db.collection('comments').where('parentKey', '==', comment.parentKey).get(),
      readPersonName(commenterKey, tenantId),
    ]);
    const earlierKeys = earlier.docs
      .filter((d) => d.id !== commentKey)
      .map((d) => d.data() as CommentDoc)
      .filter((c) => !c.isArchived && (c.tenants ?? []).includes(tenantId))
      .map((c) => c.authorKey ?? '');
    const recipients = commentRecipients(listing.authorKey ?? '', commenterKey, earlierKeys);

    const title = listing.title ?? '';
    const body = `${writer}: ${shortText(comment.description)}`;
    const base = { tenantId, boardKey: listing.boardKey ?? '', listingKey, body };
    await pushListingNotice({ ...base, personKeys: recipients.author, title: `Neue Frage zu deinem Inserat «${title}»` }, CONTEXT);
    await pushListingNotice({ ...base, personKeys: recipients.commenters, title: `Neue Antwort zu «${title}»` }, CONTEXT);
  },
);
