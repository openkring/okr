// apps/functions/src/marketplace/inquiry-trigger.ts
//
// Spec 1.183 §8.2: the e-mail relay of a direct-contact inquiry (`channel: 'email'`).
// The author's and the sender's favourite e-mail are resolved here from `addresses` — the inquiry
// itself never carries an address (§6.4). The mail goes to the author with Reply-To = the sender, so
// the sender's address reaches the poster only because the sender chose to write, and the poster's
// address is never revealed. The sender gets a copy. The author is also told by push.
// Without either address: push only, the inquiry stays `new`. `channel: 'dm'` is statistics only.
// Ruling F8: inquiries exist only for open listings (rules) — nothing to check here.

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { InquiryCollection, ListingCollection, type InquiryModel, type ListingModel } from '@okr/shared-models';

import { createFirestoreDeps } from '../workflow/firestore-deps';
import { storeDateTimeInZurich } from '../ledger/ledger-balance.util';
import { listingTenantOf, pushListingNotice, REGION } from './shared';
import { inquiryCopyContent, inquiryCopySubject, inquiryMailContent, inquirySubject, listingUrl, mailContext, sendMarketplaceMail } from './mail';

const CONTEXT = 'onInquiryCreated';

export const onInquiryCreated = onDocumentCreated(
  { document: 'marketplace-inquiries/{inquiryId}', region: REGION },
  async (event) => {
    const inquiryKey = event.params.inquiryId;
    const inquiry = event.data?.data() as Partial<InquiryModel> | undefined;
    if (!inquiry || inquiry.channel !== 'email') return;

    const db = getFirestore();
    const listingKey = inquiry.listingKey ?? '';
    const listingSnap = listingKey ? await db.collection(ListingCollection).doc(listingKey).get() : undefined;
    if (!listingSnap?.exists) {
      logger.warn(`${CONTEXT}: listing ${listingKey} of inquiry ${inquiryKey} not found — nothing sent`);
      return;
    }
    const listing = listingSnap.data() as Partial<ListingModel>;
    const tenantId = listingTenantOf({ tenants: listing.tenants ?? [] });
    const authorKey = inquiry.listingAuthorKey ?? '';
    const senderKey = inquiry.senderKey ?? '';
    const boardKey = inquiry.boardKey ?? listing.boardKey ?? '';
    const title = listing.title ?? '';
    const senderName = inquiry.senderName ?? '';

    await pushListingNotice({
      personKeys: [authorKey], tenantId, boardKey, listingKey,
      title: 'Neue Anfrage zu deinem Inserat',
      body: senderName ? `${senderName} hat dir zu «${title}» geschrieben.` : `Neue Nachricht zu «${title}».`,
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
      authorName: listing.authorName ?? '',
      message: inquiry.message ?? '',
      url: listingUrl(appDomain, boardKey, listingKey),
    };
    const sent = await sendMarketplaceMail(tenantId, from, { to, replyTo, subject: inquirySubject(title), content: inquiryMailContent(params) }, CONTEXT);
    if (!sent) {
      logger.warn(`${CONTEXT}: inquiry ${inquiryKey} not forwarded, stays new`);
      return;
    }
    const copied = await sendMarketplaceMail(tenantId, from, { to: replyTo, subject: inquiryCopySubject(params.authorName), content: inquiryCopyContent(params) }, CONTEXT);
    await db.collection(InquiryCollection).doc(inquiryKey).update({ state: 'forwarded', forwardedAt: storeDateTimeInZurich(new Date()) });
    logger.info(`${CONTEXT}: inquiry ${inquiryKey} forwarded (copy ${copied ? 'sent' : 'failed'})`);
  },
);
