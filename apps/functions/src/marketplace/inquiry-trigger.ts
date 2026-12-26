// apps/functions/src/marketplace/inquiry-trigger.ts
//
// Spec 1.183 §8.2: the e-mail relay of a direct-contact inquiry (`channel: 'email'`).
// The author's and the sender's favourite e-mail are resolved here from `addresses` — the inquiry
// itself never carries an address (§6.4). The mail goes to the author with Reply-To = the sender, so
// the sender's address reaches the poster only because the sender chose to write, and the poster's
// address is never revealed. The sender gets a copy. The author is also told by push.
// Without either address: push only, the inquiry stays `new`. `channel: 'dm'` is statistics only.
//
// Ruling F14: the inquiry is client-written, so the recipient is the LISTING's author, read here, and
// both names (sender and author) come from the person docs; the relay runs only on a board in direct
// contact mode that allows e-mail contact (mirrors the create rule), and the relay aborts (keys logged only) when the inquiry does not match its listing — author, board,
// open state, tenant. Double-delivery guard: right before sending, the inquiry is re-read and the relay
// skipped unless it is still `new` (a re-read, not a transaction: the model has no «claimed» state, and
// a transaction cannot hold across the mail send; with retry off the only duplicate is an at-least-once
// redelivery, which the re-read catches once the first run has set `forwarded`).

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { InquiryCollection, ListingCollection, type InquiryModel, type ListingModel, type MarketplaceBoardModel } from '@okr/shared-models';

import { createFirestoreDeps } from '../workflow/firestore-deps';
import { storeDateTimeInZurich } from '../ledger/ledger-balance.util';
import { listingTenantOf, pushListingNotice, readBoard, readPersonName, REGION } from './shared';
import { inquiryCopyContent, inquiryCopySubject, inquiryMailContent, inquirySubject, listingUrl, mailContext, sendMarketplaceMail } from './mail';

const CONTEXT = 'onInquiryCreated';

/** Why an inquiry must not be relayed (pure, ruling F14); undefined when it matches its listing. */
export function inquiryMismatch(inquiry: Partial<InquiryModel>, listing: Partial<ListingModel> | undefined): string | undefined {
  if (!listing) return 'listing not found';
  const tenantId = listingTenantOf({ tenants: listing.tenants ?? [] });
  if (!tenantId || !(inquiry.tenants ?? []).includes(tenantId)) return 'tenant differs';
  if (!listing.authorKey || inquiry.listingAuthorKey !== listing.authorKey) return 'author differs';
  if (inquiry.boardKey !== listing.boardKey) return 'board differs';
  if (listing.state !== 'open' || listing.isArchived) return 'listing not open';
  if (!inquiry.senderKey || inquiry.senderKey === listing.authorKey) return 'sender invalid';
  return undefined;
}

/**
 * Why the board does not offer the e-mail relay (pure, §8.2); undefined when it does. A missing field
 * takes the MarketplaceBoardModel default (`contactMode: 'direct'`, `allowEmailContact: true`); a missing
 * board never relays. Mirrors emailContactAllowed in firestore.rules.
 */
export function emailRelayBlocked(board: Partial<MarketplaceBoardModel> | undefined): string | undefined {
  if (!board) return 'board not found';
  if ((board.contactMode ?? 'direct') !== 'direct') return 'board not in direct contact mode';
  if (board.allowEmailContact === false) return 'board does not allow e-mail contact';
  return undefined;
}

export const onInquiryCreated = onDocumentCreated(
  { document: 'marketplace-inquiries/{inquiryId}', region: REGION, secrets: ['SENTRY_FUNCTIONS_DSN'] },
  async (event) => {
    const inquiryKey = event.params.inquiryId;
    const inquiry = event.data?.data() as Partial<InquiryModel> | undefined;
    if (!inquiry || inquiry.channel !== 'email') return;

    const db = getFirestore();
    const listingKey = inquiry.listingKey ?? '';
    const listingSnap = listingKey ? await db.collection(ListingCollection).doc(listingKey).get() : undefined;
    const listing = listingSnap?.exists ? (listingSnap.data() as Partial<ListingModel>) : undefined;
    const board = listing ? await readBoard(listing.boardKey ?? '') : undefined;
    const mismatch = inquiryMismatch(inquiry, listing) ?? emailRelayBlocked(board);
    if (mismatch || !listing) {
      logger.warn(`${CONTEXT}: inquiry ${inquiryKey} on listing ${listingKey} not relayed — ${mismatch}`);
      return;
    }
    const tenantId = listingTenantOf({ tenants: listing.tenants ?? [] });
    const authorKey = listing.authorKey ?? '';
    const senderKey = inquiry.senderKey ?? '';
    const boardKey = listing.boardKey ?? '';
    const title = listing.title ?? '';
    // Both names from the person docs, never the client-written inquiry.senderName / listing.authorName.
    const [senderName, authorName] = await Promise.all([readPersonName(senderKey, tenantId), readPersonName(authorKey, tenantId)]);

    const inquiryRef = db.collection(InquiryCollection).doc(inquiryKey);
    const current = await inquiryRef.get();
    if ((current.data() as Partial<InquiryModel> | undefined)?.state !== 'new') {
      logger.info(`${CONTEXT}: inquiry ${inquiryKey} is no longer new — skipped (redelivery)`);
      return;
    }

    await pushListingNotice({
      personKeys: [authorKey], tenantId, boardKey, listingKey,
      title: 'Neue Anfrage zu deinem Inserat',
      body: `${senderName} hat dir zu «${title}» geschrieben.`,
    }, CONTEXT);

    const deps = createFirestoreDeps();
    const [to, replyTo] = await Promise.all([deps.emailFor(authorKey, tenantId), deps.emailFor(senderKey, tenantId)]);
    if (!to || !replyTo) {
      logger.warn(`${CONTEXT}: inquiry ${inquiryKey} — ${!to ? 'author' : 'sender'} has no e-mail address, push only`);
      return;
    }

    const { appDomain, from } = await mailContext(tenantId);
    const params = {
      title,
      senderName,
      authorName,
      message: inquiry.message ?? '',
      url: listingUrl(appDomain, boardKey, listingKey),
    };
    const sent = await sendMarketplaceMail(tenantId, from, { to, replyTo, subject: inquirySubject(title), content: inquiryMailContent(params) }, CONTEXT);
    if (!sent) {
      logger.warn(`${CONTEXT}: inquiry ${inquiryKey} not forwarded, stays new`);
      return;
    }
    const copied = await sendMarketplaceMail(tenantId, from, { to: replyTo, subject: inquiryCopySubject(params.authorName), content: inquiryCopyContent(params) }, CONTEXT);
    await inquiryRef.update({ state: 'forwarded', forwardedAt: storeDateTimeInZurich(new Date()) });
    logger.info(`${CONTEXT}: inquiry ${inquiryKey} forwarded (copy ${copied ? 'sent' : 'failed'})`);
  },
);
