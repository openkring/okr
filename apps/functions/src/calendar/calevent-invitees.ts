// apps/functions/src/calendar/calevent-invitees.ts
//
// Keeps the invitation part of the server badge ledger right when the EVENT changes (spec 1.127,
// follow-up of phase 3): an invitation counts only while its event takes answers
// (`isCaleventAttendanceClosed`), so cancelling, locking, archiving, deleting or moving an event
// moves the count of every invitee who has not answered yet. `onInvitationWritten` covers changes
// of the invitation itself; this covers the event's side.

import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

import type { AnswerableEvent, InvitationDoc } from './invitation';
import { recomputeInvitationBadge } from './invitation';

const REGION = 'europe-west6';
const CONTEXT = 'onCaleventWritten';

/** The event fields `isCountableInvitation` reads. */
const ANSWERABLE_FIELDS = ['state', 'isLocked', 'isArchived', 'startDate', 'endDate'] as const;

/** An event write as the trigger sees it; `externalUid` marks an event imported from a subscribed feed (1.240). */
type WrittenEvent = AnswerableEvent & { externalUid?: string };

/**
 * Whether an event write can move its invitees' count: a delete, or a change of a field that decides
 * whether it still takes answers, or of its tenants. False on create — no invitation points at a new event yet.
 * False when both sides are imported events (1.240): they take no invitations, and every sync may rewrite many of them
 * at once, so the trigger would only cost a query each.
 */
export function shouldRecomputeEventInvitees(before: WrittenEvent | undefined, after: WrittenEvent | undefined): boolean {
  if (!before) return false;
  if (!after) return true;
  if ((before.externalUid ?? '') !== '' && (after.externalUid ?? '') !== '') return false;
  if (ANSWERABLE_FIELDS.some((field) => before[field] !== after[field])) return true;
  return (before.tenants ?? []).join('\u0000') !== (after.tenants ?? []).join('\u0000');
}

/** One (invitee, tenant) pair per pending invitation, each once. */
export function inviteeTenantPairs(invitations: InvitationDoc[]): Array<{ personKey: string; tenantId: string }> {
  const seen = new Set<string>();
  const pairs: Array<{ personKey: string; tenantId: string }> = [];
  for (const inv of invitations) {
    const personKey = inv.inviteeKey ?? '';
    const tenantId = inv.tenants?.[0] ?? '';
    if (!personKey || !tenantId || inv.state !== 'pending' || inv.isArchived) continue;
    const id = `${personKey}\u0000${tenantId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    pairs.push({ personKey, tenantId });
  }
  return pairs;
}

export const onCaleventWritten = onDocumentWritten(
  // explicit cap (europe-west6 CPU quota is full, see init.ts)
  { document: 'calevents/{caleventId}', region: REGION, maxInstances: 5 },
  async (trigger) => {
    const before = trigger.data?.before?.exists ? (trigger.data.before.data() as WrittenEvent) : undefined;
    const after = trigger.data?.after?.exists ? (trigger.data.after.data() as WrittenEvent) : undefined;
    if (!shouldRecomputeEventInvitees(before, after)) return;
    const caleventKey = trigger.params.caleventId;
    let pairs: Array<{ personKey: string; tenantId: string }>;
    try {
      const snap = await getFirestore().collection('invitations')
        .where('caleventKey', '==', caleventKey)
        .where('state', '==', 'pending')
        .get();
      pairs = inviteeTenantPairs(snap.docs.map((doc) => doc.data() as InvitationDoc));
    } catch (err) {
      logger.warn(`${CONTEXT}: invitees of ${caleventKey} not read:`, err);
      return;
    }
    for (const { personKey, tenantId } of pairs) {
      await recomputeInvitationBadge(personKey, tenantId, CONTEXT);
    }
    if (pairs.length > 0) logger.info(`${CONTEXT}: recomputed ${pairs.length} invitee(s) of ${caleventKey}`);
  },
);
