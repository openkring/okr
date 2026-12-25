/**
 * Spec 1.226 — the two server paths of the organiser features:
 *
 * - Callable `notifyCaleventOrganiser`: after a save that made somebody organiser, the editor may send them a
 *   message. The client can neither email (server secrets) nor push to another person's devices, so this
 *   sends it — over the recipient's own `event` channels (`notifyPersons`). Only someone who may change
 *   the events (or made their latest organiser change) may send, and only to their organisers: no general mail relay.
 * - `runCaleventOrganiserReminders` (MORNING_JOBS): the reminder on `organiserReminderDate`, once
 *   (`organiserReminderSentAt`).
 *
 * Never log names, addresses or the message text.
 */
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { CalEventCollection, PersonCollection, type UserModel } from '@okr/shared-models';
import { getEventLocationName, hasRole, isExternalCalevent, zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { mayChangeCalevent } from '@okr/calendar-calevent-util';

import { checkRateLimit } from '../matrix-simple/shared';
import { brandOf, eventUrl, notifyPersons, tenantLinks } from './deliver';
import { isCalendarGroupAdmin, isCourseTrainer } from './invite-guest';
import { eventWhen, organiserEmail } from './mail';
import { caleventDeepLink } from './recipients';
import { isReminderDue, madeLatestOrganiserChange, messageableRecipients, messageWithSender, organiserKeysOf, reminderText, validateOrganiserMessageInput } from './organiser.logic';

import { onSecureCall } from '../_shared/secure-call';
const CF_NAME = 'notifyCaleventOrganiser';
const RATE_LIMIT_MAX = 100;
const RATE_LIMIT_WINDOW_MS = 86_400_000;

type Doc = Record<string, any>;
type Result = { ok: true; reached: number } | { ok: false; reason: 'not-allowed' | 'invalid' };

export const notifyCaleventOrganiser = onSecureCall('notifyCaleventOrganiser',
  { region: 'europe-west6', enforceAppCheck: true, cors: true },
  async (request): Promise<Result> => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'Sign in first.');
    const input = validateOrganiserMessageInput(request.data);
    if (!input) return { ok: false, reason: 'invalid' };
    await checkRateLimit(`${CF_NAME}_${uid}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);

    const db = getFirestore();
    const user = (await db.collection('users').doc(uid).get()).data();
    if (!user || user['isArchived'] === true) return { ok: false, reason: 'not-allowed' };
    const tenantId: string = ((user['tenants'] ?? []) as string[])[0] ?? '';
    const personKey: string = user['personKey'] ?? '';
    if (!tenantId) return { ok: false, reason: 'not-allowed' };
    const roleHolder = { roles: user['roles'] ?? {} } as UserModel;

    const snaps = await db.getAll(...input.caleventKeys.map((k) => db.collection(CalEventCollection).doc(k)));
    const events: Doc[] = [];
    for (const snap of snaps) {
      const ev = snap.data();
      if (!ev || !((ev['tenants'] ?? []) as string[]).includes(tenantId)) return { ok: false, reason: 'not-allowed' };
      // the same rule as the client's canChange, plus whoever made the latest organiser change: an organiser
      // who handed the duty on and removed themselves no longer passes the responsible branch
      const allowed = madeLatestOrganiserChange(ev, personKey) || mayChangeCalevent({
        isEventAdmin: hasRole('eventAdmin', roleHolder),
        isPrivileged: hasRole('privileged', roleHolder),
        isPageGroupAdmin: false,
        isCalendarGroupAdmin: await isCalendarGroupAdmin(db, (ev['calendars'] ?? []) as string[], personKey, tenantId),
        isCourseTrainer: await isCourseTrainer(db, ev['courseKey'] ?? '', personKey, tenantId),
        isResponsible: !!personKey && organiserKeysOf(ev).includes(personKey),
        isExternal: isExternalCalevent(ev),
      });
      if (!allowed) return { ok: false, reason: 'not-allowed' };
      events.push({ okey: snap.id, ...ev });
    }

    const recipients = messageableRecipients(events, input.personKeys);
    if (recipients.length === 0) return { ok: true, reached: 0 };

    // who wrote it comes from the server, never from the client: a member cannot send an unsigned tenant mail
    const sender = personKey ? (await db.collection(PersonCollection).doc(personKey).get()).data() : undefined;
    const senderName = [sender?.['firstName'], sender?.['lastName']].filter(Boolean).join(' ');
    const text = messageWithSender(senderName, input.message);

    events.sort((a, b) => String(a['startDate'] ?? '').localeCompare(String(b['startDate'] ?? '')));
    const first = events[0];
    const links = await tenantLinks(tenantId);
    const mail = organiserEmail({
      ...brandOf(links),
      eventName: first['name'] ?? '',
      when: eventWhen(first['startDate'], first['fullDay'] ? '' : first['startTime']),
      location: getEventLocationName(first['locations']),
      subject: `Du bist neu zuständig: ${first['name'] ?? ''}`,
      message: text,
      eventUrl: links.appUrl ? eventUrl(links, first['okey']) : '',
    });
    const { pushed, mailed } = await notifyPersons({
      personKeys: recipients,
      tenantId,
      ruleKey: `calevent:${first['okey']}`,
      context: CF_NAME,
      push: { source: 'event', type: 'calevent', tenantId, title: first['name'] ?? '', body: text.slice(0, 180), url: caleventDeepLink(first['okey']), channelId: `calevent.${first['okey']}.organiser` },
      email: () => mail,
    });
    logger.info(CF_NAME, { tenant: tenantId, events: events.length, recipients: recipients.length });
    return { ok: true, reached: pushed + mailed };
  },
);

/** MORNING_JOBS: today's due organiser reminders, each sent once. */
export async function runCaleventOrganiserReminders(now: Date = new Date()): Promise<{ due: number; sent: number }> {
  const db = getFirestore();
  const today = zurichStoreDate(now);
  const snap = await db.collection(CalEventCollection).where('organiserReminderDate', '==', today).get();
  let due = 0;
  let sent = 0;
  for (const doc of snap.docs) {
    const ev = doc.data();
    if (!isReminderDue(ev, today)) continue;
    due += 1;
    const tenantId = ((ev['tenants'] ?? []) as string[])[0] ?? '';
    if (!tenantId) continue;
    try {
      const links = await tenantLinks(tenantId);
      const text = reminderText(ev['name'] ?? '', ev['startDate'] ?? '');
      const mail = organiserEmail({
        ...brandOf(links),
        eventName: ev['name'] ?? '',
        when: eventWhen(ev['startDate'], ev['fullDay'] ? '' : ev['startTime']),
        location: getEventLocationName(ev['locations']),
        subject: text,
        message: text,
        eventUrl: links.appUrl ? eventUrl(links, doc.id) : '',
      });
      await notifyPersons({
        personKeys: organiserKeysOf(ev),
        tenantId,
        ruleKey: `calevent:${doc.id}`,
        context: 'caleventOrganiserReminders',
        push: { source: 'event', type: 'calevent', tenantId, title: ev['name'] ?? '', body: text, url: caleventDeepLink(doc.id), channelId: `calevent.${doc.id}.reminder` },
        email: () => mail,
      });
      // stamped even when nobody was reachable: the job must not retry the same event every morning
      await doc.ref.update({ organiserReminderSentAt: zurichStoreDateTime(now) });
      sent += 1;
    } catch (err) {
      logger.warn(`caleventOrganiserReminders: ${doc.id} failed:`, err);
    }
  }
  logger.info(`caleventOrganiserReminders: ${due} due, ${sent} sent (${today})`);
  return { due, sent };
}
