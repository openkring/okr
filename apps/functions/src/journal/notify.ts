import { logger } from 'firebase-functions/v2';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { DocumentReference, Firestore, getFirestore, Timestamp } from 'firebase-admin/firestore';

import {
  JournalChange, JournalChangeCollection, JournalCollection, JournalGuestLink, JournalGuestLinksDoc, JournalNotifyDoc, JournalPrivateCollection,
  PersonCollection,
} from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import {
  acceptRecord, DigestItem, digestOf, fillNoticePlaceholders, materialize, noticeTripValues, NoticeValues, publishedFootprintsOf,
} from '@okr/travel-journal-util';

import { notifyPersons, tenantLinks } from '../calendar/deliver';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { OutboxDoc, WorkflowOutboxCollection } from '../workflow/outbox';
import { renderEmail } from '../email/render-email';
import { journalMailFrame, journalMailSender } from './journal-mail';
import { chooseChannel, chosenRecipients, digestRecipients, GuestChannelChoice, guestComments, guestMessage, proposedNotice } from './notify.logic';

/*
 * News of the travel journals (spec 1.113 §8, plans 7 and 8). Guests are notified only when an author sends a
 * notice (manageJournalGuest previewNotice / sendNotice): the system collects what changed since the last notice
 * and proposes the text, the author may change it. The authors themselves are told about guest comments by the
 * hourly function below.
 */

type Journal = Record<string, unknown>;
/** One notice per journal at most every five minutes — a double tap or a loop never reaches every guest twice. */
export const NOTICE_INTERVAL_MS = 5 * 60 * 1000;

export class NoticeTooSoon extends Error {}
const privateRef = (db: Firestore, jk: string, doc: string) => db.doc(`${JournalCollection}/${jk}/${JournalPrivateCollection}/${doc}`);

/** The accepted records uploaded after `cursor`, the merged journal and the newest upload time. */
async function newsSince(db: Firestore, journalKey: string, cursor: Timestamp | undefined): Promise<{ news: JournalChange[]; state: ReturnType<typeof materialize>; newest?: Timestamp }> {
  const accepted = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) => docs
    .map((d) => ({ change: d.data() as unknown as JournalChange, at: (d.data()['uploadedAt'] as Timestamp | undefined)?.toMillis() ?? 0 }))
    .filter((r) => acceptRecord(r.change, r.at)).map((r) => r.change);
  const all = await db.collection(JournalChangeCollection).where('journalKey', '==', journalKey).orderBy('uploadedAt').get();
  const fresh = cursor ? all.docs.filter((d) => ((d.data()['uploadedAt'] as Timestamp | undefined)?.toMillis() ?? 0) > cursor.toMillis()) : all.docs;
  const newest = all.docs.length > 0 ? (all.docs[all.docs.length - 1].data()['uploadedAt'] as Timestamp) : undefined;
  return { news: accepted(fresh), state: materialize(accepted(all.docs)), newest };
}

/** `signal` is always 0 since the Signal channel was retired; kept for clients older than that release. */
export interface NoticePreview {
  items: DigestItem[]; subject: string; text: string; recipients: Record<GuestChannelChoice | 'muted' | 'signal', number>;
  /** the guests counted under `email`, for the author to choose from */
  guests: { personKey: string; name: string }[];
}

interface Recipient { link: JournalGuestLink; channel: GuestChannelChoice; email: string; firstName: string; lastName: string }

/** Every guest with a live link, their channel and addresses — muted ones are counted, never contacted. */
async function recipientsOf(db: Firestore, journalKey: string, tenantId: string): Promise<{ recipients: Recipient[]; muted: number }> {
  const links = ((await privateRef(db, journalKey, JournalGuestLinksDoc).get()).data()?.['links'] ?? []) as JournalGuestLink[];
  const now = new Date().toISOString();
  const live = digestRecipients(links, now);
  const muted = digestRecipients(links.map((l) => ({ ...l, mutedAt: undefined })), now).length - live.length;
  const deps = createFirestoreDeps();
  const recipients = await Promise.all(live.map(async (link): Promise<Recipient> => {
    const person = (await db.collection(PersonCollection).doc(link.personKey).get()).data();
    const email = await deps.emailFor(link.personKey, tenantId);
    return {
      link, email, channel: chooseChannel(person?.['newsDelivery'], email !== ''),
      firstName: String(person?.['firstName'] ?? '').trim(), lastName: String(person?.['lastName'] ?? '').trim(),
    };
  }));
  return { recipients, muted };
}

/** What changed since the last notice, the proposed text and who would receive it (nothing is sent). */
export async function previewNotice(db: Firestore, journalKey: string, journal: Journal, tenantId: string): Promise<NoticePreview> {
  const cursor = (await privateRef(db, journalKey, JournalNotifyDoc).get()).data()?.['lastNotifiedAt'] as Timestamp | undefined;
  const { news, state } = await newsSince(db, journalKey, cursor);
  const items = digestOf(news, state, journalKey);
  const { recipients, muted } = await recipientsOf(db, journalKey, tenantId);
  const count = (c: GuestChannelChoice) => recipients.filter((r) => r.channel === c).length;
  const guests = recipients.filter((r) => r.channel === 'email')
    .map((r) => ({ personKey: r.link.personKey, name: `${r.firstName} ${r.lastName}`.trim() }));
  return { items, ...proposedNotice(String(journal['title'] ?? ''), items), guests, recipients: { email: count('email'), signal: 0, none: count('none'), muted } };
}

/** How a notice is framed (1.234): a banner url instead of the layout's own, and the chosen email template. */
export interface NoticeFrame { bannerUrl?: string; layout?: string }

/** The notice for one guest: its placeholders filled with the guest's name and the trip's newest footprint. */
function noticeFor(notice: { subject: string; text: string }, values: NoticeValues): { subject: string; text: string } {
  return { subject: fillNoticePlaceholders(notice.subject, values), text: fillNoticePlaceholders(notice.text, values) };
}

/**
 * The notice as a guest will see it (1.234): the author's text in the chosen or the journal's layout, with the chosen
 * banner, the placeholders filled for the first (chosen) guest (or shown as [Vorname] / [Nachname] without one). The link leads to
 * the journal without a guest code, so the preview opens nothing. Nothing is sent and no cursor moves.
 */
export async function renderNotice(
  db: Firestore, tenantId: string, journalKey: string, appUrl: string, notice: { subject: string; text: string }, frameOf: NoticeFrame = {},
  personKeys?: string[],
): Promise<string> {
  const { state } = await newsSince(db, journalKey, undefined);
  const { recipients } = await recipientsOf(db, journalKey, tenantId);
  const first = chosenRecipients(recipients, personKeys).chosen[0];
  const values: NoticeValues = {
    firstName: first ? first.firstName : '[Vorname]', lastName: first ? first.lastName : '[Nachname]',
    ...noticeTripValues(publishedFootprintsOf(state, journalKey)),
  };
  const frame = await journalMailFrame(tenantId, journalKey, renderEmail, frameOf.bannerUrl, frameOf.layout);
  const link = `${appUrl}/g/${journalKey}`;
  return frame(guestMessage(noticeFor(notice, values), link, link).html);
}

/**
 * Sends the author's notice to every live, unmuted guest, or to those of `personKeys` only. The cursor moves only when
 * no guest was left out: the others have not heard the news yet, so the next proposal lists it again. Returns how many were reached
 * (`signal` is always 0, kept for clients older than the release that retired the Signal channel).
 */
export async function sendNotice(
  db: Firestore, journalKey: string, tenantId: string, notice: { subject: string; text: string }, frameOf: NoticeFrame = {},
  personKeys?: string[],
): Promise<{ email: number; signal: number }> {
  // reserve the send slot first (transaction), so two calls cannot both pass the throttle
  const notifyRef = privateRef(db, journalKey, JournalNotifyDoc);
  await db.runTransaction(async (tx) => {
    const last = (await tx.get(notifyRef)).data()?.['lastNoticeSentAt'] as Timestamp | undefined;
    if (last && Date.now() - last.toMillis() < NOTICE_INTERVAL_MS) throw new NoticeTooSoon('notice too soon');
    tx.set(notifyRef, { lastNoticeSentAt: Timestamp.now() }, { merge: true });
  });
  const appUrl = (await tenantLinks(tenantId)).appUrl;
  const { newest, state } = await newsSince(db, journalKey, undefined);
  const { recipients } = await recipientsOf(db, journalKey, tenantId);
  const { chosen, leftOut } = chosenRecipients(recipients, personKeys);
  const trip = noticeTripValues(publishedFootprintsOf(state, journalKey));
  const day = getTodayStr(DateFormat.StoreDate);
  const frame = await journalMailFrame(tenantId, journalKey, renderEmail, frameOf.bannerUrl, frameOf.layout);
  const sender = await journalMailSender(db, journalKey);
  let email = 0;
  for (const r of chosen) {
    const link = `${appUrl}/g/${journalKey}/${r.link.linkCode}`;
    const message = guestMessage(noticeFor(notice, { firstName: r.firstName, lastName: r.lastName, ...trip }), link, `${link}?mute=1`);
    try {
      if (r.channel === 'none' || !r.email) continue;
      const doc: OutboxDoc = {
        tenants: [tenantId], kind: 'sendEmail', ruleKey: `journal:${journalKey}`, day, state: 'pending',
        payload: { to: r.email, subject: message.subject, body: frame(message.html), template: '', ...sender },
      };
      await db.collection(WorkflowOutboxCollection).add(doc);
      email += 1;
    } catch (error) {
      // one guest failing never stops the others; no address in the log
      logger.warn(`journal notice: one guest of ${journalKey} not reached`, { error: String((error as Error)?.message ?? error) });
    }
  }
  if (!leftOut) await privateRef(db, journalKey, JournalNotifyDoc).set({ lastNotifiedAt: newest ?? Timestamp.now() }, { merge: true });
  logger.info(`journal notice: ${journalKey}: ${email} email(s)`);
  return { email, signal: 0 };
}

/**
 * Hourly: tells the authors about new guest comments (push/email through notifyPersons). Guests are no longer
 * notified automatically (plan 8). The function keeps its name until the Cloud Functions consolidation renames it.
 */
export const notifyJournalGuests = onSchedule(
  { schedule: 'every 60 minutes', region: 'europe-west6', cpu: 'gcf_gen1', memory: '512MiB', maxInstances: 1, timeoutSeconds: 540 },
  async () => {
    const db = getFirestore();
    const journals = await db.collection(JournalCollection).where('isArchived', '==', false).get();
    for (const journal of journals.docs) {
      try {
        await notifyAuthors(db, journal.id, journal.data(), privateRef(db, journal.id, JournalNotifyDoc));
      } catch (error) {
        logger.warn(`notifyJournalGuests: journal ${journal.id} failed`, { error: String((error as Error)?.message ?? error) });
      }
    }
  },
);

async function notifyAuthors(db: Firestore, journalKey: string, journal: Journal, cursorRef: DocumentReference): Promise<void> {
  const cursor = (await cursorRef.get()).data()?.['lastAuthorNotifiedAt'] as Timestamp | undefined;
  if (!cursor) {
    await cursorRef.set({ lastAuthorNotifiedAt: Timestamp.now() }, { merge: true });
    return;
  }
  const { news, newest } = await newsSince(db, journalKey, cursor);
  if (news.length === 0 || !newest) return;
  const tenantId = (journal['tenants'] as string[] | undefined)?.[0] ?? '';
  const title = String(journal['title'] ?? '');
  const authorKeys = (journal['authorKeys'] as string[] | undefined) ?? [];
  const comments = guestComments(news, authorKeys);
  if (comments.size > 0) {
    const appUrl = (await tenantLinks(tenantId)).appUrl;
    const total = [...comments.values()].reduce((n, c) => n + c, 0);
    const body = total === 1 ? 'Ein Gast hat einen Kommentar geschrieben.' : `Gäste haben ${total} Kommentare geschrieben.`;
    await notifyPersons({
      personKeys: authorKeys, tenantId, ruleKey: `journal:${journalKey}`, context: 'notifyJournalGuests',
      push: { source: 'journal', type: 'journalComment', tenantId, title: title || 'Reisetagebuch', body, url: `/journal/${journalKey}`, channelId: `journal-${journalKey}` },
      email: () => ({ subject: `Neue Kommentare im Reisetagebuch «${title}»`, html: `<p>${body}</p><p><a href="${appUrl}/journal/${journalKey}">Zum Reisetagebuch</a></p>` }),
    });
  }
  await cursorRef.set({ lastAuthorNotifiedAt: newest }, { merge: true });
}
