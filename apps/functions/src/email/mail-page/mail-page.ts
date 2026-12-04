// apps/functions/src/email/mail-page/mail-page.ts
//
// Firestore I/O around a Versand mail page (spec 1.172): load page + sections + event lines and render, and the
// nightly reap of unsent drafts. The rules themselves are pure, in mail-page.logic.ts.
import { logger } from 'firebase-functions/v2';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

import { CalEventCollection, MailPageCollection, MailPageSectionCollection } from '@okr/shared-models';
import type { CalEventModel, EmailLayoutChoice, MailPageModel } from '@okr/shared-models';
import { DateFormat, getTodayStr, mailContentWidth, mailEventLine, MAX_MAIL_EVENTS, publicAppOrigin, upcomingEventLines, type MailEventLine } from '@okr/shared-util-core';

import { mailColorOf } from '../../_shared/brand-color';
import { sanitizeEmailBody } from '../../pdf/sanitize';
import { layoutMailWidth } from '../render-email';
import { asLayoutChoice } from '../render-email.logic';
import { mailCalendarKeys, mailRegistrationKeysOf, renderMailContent, type MailContent } from './mail-content';
import { isReapableDraft, MAIL_PAGE_DRAFT_DAYS, mailPageRefusal } from './mail-page.logic';
import { MailPageError, orderedMailSections, type MailSection } from './render-mail-page.logic';

const REFUSAL_TEXT = {
  'not-found': 'Die Mailseite existiert nicht.',
  foreign: 'Die Mailseite gehört nicht zu dir.',
  sent: 'Die Mailseite wurde schon versendet.',
} as const;

/**
 * Reads the page, its sections and the event lines of its sections and blocks, and renders the content of the mail, laid out for the
 * width of its layout: `layout` (the one the caller sends in), else the one the page keeps.
 */
export async function renderMailPage(tenantId: string, pageKey: string, uid: string, layout?: EmailLayoutChoice): Promise<MailContent & { page: MailPageModel }> {
  const db = getFirestore();
  const pageRef = db.collection(MailPageCollection).doc(pageKey);
  const snap = await pageRef.get();
  const page = snap.exists ? ({ ...snap.data(), okey: snap.id } as MailPageModel) : undefined;
  const refusal = mailPageRefusal(page, { tenantId, uid });
  if (refusal || !page) {
    const code = refusal ?? 'not-found';
    throw new MailPageError(REFUSAL_TEXT[code as keyof typeof REFUSAL_TEXT] ?? 'Die Mailseite ist nicht verfügbar.', code);
  }

  const sectionSnap = await pageRef.collection(MailPageSectionCollection).get();
  const sections = sectionSnap.docs.map((d) => ({ ...d.data(), okey: d.id }) as MailSection);

  const today = getTodayStr(DateFormat.StoreDate);
  const loadLines = async (calendarKey: string): Promise<[string, MailEventLine[]]> => {
    const evSnap = await db.collection(CalEventCollection).where('calendars', 'array-contains', calendarKey).get();
    const rows = evSnap.docs
      .map((d) => ({ ...d.data(), okey: d.id }) as CalEventModel)
      .filter((e) => e.tenants?.includes(tenantId));
    // loaded once per calendar at the cap; each section or block lists its own maxEvents of them (mailEventLimit)
    return [calendarKey, upcomingEventLines(rows, today, MAX_MAIL_EVENTS)];
  };
  // only of what the page shows
  const shown = orderedMailSections(page.sections ?? [], sections);
  const events = await Promise.all(mailCalendarKeys(shown).map(loadLines));
  const registrations = await loadRegistrations(db, tenantId, mailRegistrationKeysOf(shown));

  const appConfig = (await db.collection('app-config').doc(tenantId).get()).data();
  const appOrigin = publicAppOrigin(appConfig?.['appDomain'] as string | undefined, tenantId);

  const contentWidth = mailContentWidth(await layoutMailWidth(tenantId, layout ?? asLayoutChoice(page.layout)));
  const { default: hb } = await import('handlebars');
  const content = await renderMailContent(page.sections ?? [], sections, {
    hb, sanitize: sanitizeEmailBody, events: Object.fromEntries(events), registrations, appOrigin, color: mailColorOf(appConfig?.['brandColor']), contentWidth,
  });
  return { ...content, page };
}

/**
 * The events of the Anmeldung blocks as a mail lists them, by key: only those of this tenant. One that is gone or foreign is left
 * out (its block then shows no event); whether an event may still be answered is `sendMailing`'s check, not the renderer's.
 */
async function loadRegistrations(db: Firestore, tenantId: string, keys: string[]): Promise<Record<string, MailEventLine>> {
  if (keys.length === 0) return {};
  const snaps = await db.getAll(...keys.map((key) => db.collection(CalEventCollection).doc(key)));
  const out: Record<string, MailEventLine> = {};
  for (const snap of snaps) {
    const event = snap.data() as CalEventModel | undefined;
    if (event?.tenants?.includes(tenantId)) out[snap.id] = mailEventLine(event);
  }
  return out;
}

/** Nightly: deletes drafts that were never sent and not edited for 30 days (`changedAt`, else `createdAt`). */
export async function runMailPageDraftReap(): Promise<void> {
  const deleted = await reapMailPageDrafts(getFirestore(), new Date().toISOString());
  logger.info(`mailPageDraftReap: deleted ${deleted} draft page(s)`);
}

/**
 * Deletes the drafts that `isReapableDraft` gives up at `nowIso`; how many. The query is only a candidate list: each page is read again in a
 * transaction and deleted only when it still is such a draft, so a draft continued or sent meanwhile stays. The page goes first, then its
 * sections: a page is never left without the sections it shows.
 */
export async function reapMailPageDrafts(db: Firestore, nowIso: string): Promise<number> {
  // single-field range on createdAt, no composite index: normally changedAt ≥ createdAt, so a page edited later is
  // older by createdAt and this is a superset; the changedAt rule and the mailingKey check stay in isReapableDraft
  const cutoffIso = new Date(Date.parse(nowIso) - MAIL_PAGE_DRAFT_DAYS * 86_400_000).toISOString();
  const old = await db.collection(MailPageCollection).where('createdAt', '<', cutoffIso).get();
  let deleted = 0;
  for (const d of old.docs) {
    if (!isReapableDraft(d.data() as MailPageModel, nowIso)) continue;
    try {
      const reaped = await db.runTransaction(async (tx) => {
        const live = await tx.get(d.ref);
        if (!live.exists || !isReapableDraft(live.data() as MailPageModel, nowIso)) return false;
        tx.delete(d.ref);
        return true;
      });
      if (!reaped) continue;
      deleted++;
      const sections = await d.ref.collection(MailPageSectionCollection).listDocuments();
      for (let i = 0; i < sections.length; i += 500) {
        const batch = db.batch();
        for (const ref of sections.slice(i, i + 500)) batch.delete(ref);
        await batch.commit();
      }
    } catch (e) {
      logger.warn(`mailPageDraftReap: draft ${d.id} not deleted (or its sections not all)`, e);
    }
  }
  return deleted;
}
