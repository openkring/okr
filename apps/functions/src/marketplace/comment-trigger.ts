// apps/functions/src/marketplace/comment-trigger.ts
//
// Spec 1.183 §8.1, §13: a new comment (question) on a listing — parentKey `listing.<okey>`.
// Keeps the listing's `commentCount` (client-immutable, see firestore.rules) and tells the author
// («Neue Frage …») and the earlier commenters («Neue Antwort …»), never the comment's own author.
// Create only: a corrected typo is not news. A trigger retry may count a comment twice (the
// counter is a display hint for the list card, not a ledger).

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { ListingCollection, type ListingModel } from '@okr/shared-models';

import { listingKeyFromParent, listingTenantOf, pushListingNotice, REGION, shortText } from './shared';

interface CommentDoc {
  parentKey?: string;
  authorKey?: string;
  authorName?: string;
  description?: string;
  isArchived?: boolean;
}

const CONTEXT = 'onListingCommentCreated';

/** Who hears of a new comment (pure): the listing author and the earlier commenters, never the writer. */
export function commentRecipients(listingAuthorKey: string, commenterKey: string, earlierCommenterKeys: string[]): { author: string[]; commenters: string[] } {
  const author = listingAuthorKey && listingAuthorKey !== commenterKey ? [listingAuthorKey] : [];
  const commenters = [...new Set(earlierCommenterKeys)].filter((key) => key && key !== commenterKey && key !== listingAuthorKey);
  return { author, commenters };
}

export const onListingCommentCreated = onDocumentCreated(
  { document: 'comments/{commentId}', region: REGION },
  async (event) => {
    const comment = event.data?.data() as CommentDoc | undefined;
    if (!comment || comment.isArchived) return;
    const listingKey = listingKeyFromParent(comment.parentKey);
    if (!listingKey) return; // a comment on something else

    const db = getFirestore();
    const ref = db.collection(ListingCollection).doc(listingKey);
    const snap = await ref.get();
    if (!snap.exists) {
      logger.warn(`${CONTEXT}: listing ${listingKey} not found — comment ${event.params.commentId} not counted`);
      return;
    }
    await ref.update({ commentCount: FieldValue.increment(1) });

    const listing = snap.data() as Partial<ListingModel>;
    const tenantId = listingTenantOf({ tenants: listing.tenants ?? [] });
    const commenterKey = comment.authorKey ?? '';

    const earlier = await db.collection('comments').where('parentKey', '==', comment.parentKey).get();
    const earlierKeys = earlier.docs
      .filter((d) => d.id !== event.params.commentId && !(d.data() as CommentDoc).isArchived)
      .map((d) => (d.data() as CommentDoc).authorKey ?? '');
    const recipients = commentRecipients(listing.authorKey ?? '', commenterKey, earlierKeys);

    const title = listing.title ?? '';
    const writer = comment.authorName ?? '';
    const text = shortText(comment.description);
    const body = writer ? `${writer}: ${text}` : text;
    const base = { tenantId, boardKey: listing.boardKey ?? '', listingKey, body };
    await pushListingNotice({ ...base, personKeys: recipients.author, title: `Neue Frage zu deinem Inserat «${title}»` }, CONTEXT);
    await pushListingNotice({ ...base, personKeys: recipients.commenters, title: `Neue Antwort zu «${title}»` }, CONTEXT);
  },
);
