// apps/functions/src/marketplace/listing-triggers.ts
//
// Spec 1.183 §13, phase A: the approval notices of a listing.
// - → submitted: the board admins are told («Neues Inserat zur Prüfung»), push only.
// - submitted → open (approved) and submitted → draft (rejected): the author is told by push and e-mail.
//   Ruling F10: a rejection carries no note; the text sends the author to the board admins.

import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import type { ListingModel } from '@okr/shared-models';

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

const CONTEXT = 'onListingWritten';

export const onListingWritten = onDocumentWritten(
  { document: 'marketplace-listings/{listingId}', region: REGION },
  async (event) => {
    const listingKey = event.params.listingId;
    const before = event.data?.before.data() as Partial<ListingModel> | undefined;
    const after = event.data?.after.data() as Partial<ListingModel> | undefined;
    const kind = listingNoticeKind(before, after);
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
