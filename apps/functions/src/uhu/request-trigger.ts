// apps/functions/src/uhu/request-trigger.ts
//
// onUhuRequestWritten (spec 1.188 §7, §8): reacts to a request's state change. It pushes the other party
// (declined, cancelled, done; declined and expired also point the requester to other helpers) and deletes the
// requester's off-platform contact `private/contact` on EVERY transition into declined, cancelled, expired or
// closed (ruling R3: the nightly job only sets the state, this trigger cleans up). It writes nothing on the
// request document itself, so it cannot re-trigger itself; a second delivery deletes nothing twice (a delete of
// a missing document is a no-op) and only repeats a push.

import { logger } from 'firebase-functions/v2';
import type { Change } from 'firebase-functions/v2';
import { onDocumentWritten, type DocumentSnapshot, type FirestoreEvent } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

import { UhuRequestContactPath, UhuRequestCollection, type UhuRequestModel } from '@okr/shared-models';

import { pushToPersons } from '../srv/push';
import { bestEffort, helperTenantOf, REGION, requesterTenantOf, toRequest, uhuRequestPath } from './shared';

const FN = 'onUhuRequestWritten';

/** States whose contact must not outlive the transition into them. */
export const UHU_CONTACT_DELETE_STATES: readonly string[] = ['declined', 'cancelled', 'expired', 'closed'];

export type UhuRequestWrittenEvent = FirestoreEvent<Change<DocumentSnapshot> | undefined, { id: string }>;

/** In-app list of helpers, filtered by the request's topic. */
export function uhuHelpersPath(topicKey: string): string {
  return topicKey ? `/private/uhu/helpers?topic=${encodeURIComponent(topicKey)}` : '/private/uhu/helpers';
}

const OTHER_HELPERS = 'Schau dir andere Helfer:innen an.';

export async function handleUhuRequestWritten(event: UhuRequestWrittenEvent): Promise<void> {
  const after = event.data?.after;
  if (!after?.exists) return;
  const key = event.params.id;
  const afterState = after.data()?.['state'];
  const beforeState = event.data?.before?.exists ? event.data.before.data()?.['state'] : undefined;
  if (typeof afterState !== 'string' || afterState === beforeState) return;

  const request: UhuRequestModel = toRequest(key, after.data());

  if (UHU_CONTACT_DELETE_STATES.includes(afterState)) {
    const [sub, id] = UhuRequestContactPath.split('/');
    await getFirestore().collection(UhuRequestCollection).doc(key).collection(sub).doc(id).delete();
  }

  switch (afterState) {
    case 'declined':
      await bestEffort(FN, 'push requester', async () => pushToPersons([request.requesterPersonKey], {
        type: 'uhu',
        tenantId: await requesterTenantOf(request),
        title: 'Anfrage abgelehnt',
        body: `${request.helperName || 'Die Helferin'} kann dir diesmal nicht helfen. ${OTHER_HELPERS}`,
        url: uhuHelpersPath(request.topicKey),
        channelId: `uhu-${key}`,
      }, FN));
      break;
    case 'expired':
      await bestEffort(FN, 'push requester', async () => pushToPersons([request.requesterPersonKey], {
        type: 'uhu',
        tenantId: await requesterTenantOf(request),
        title: 'Anfrage abgelaufen',
        body: `Deine Anfrage «${request.title}» wurde nicht beantwortet. ${OTHER_HELPERS}`,
        url: uhuHelpersPath(request.topicKey),
        channelId: `uhu-${key}`,
      }, FN));
      break;
    case 'cancelled':
      await bestEffort(FN, 'push helper', async () => pushToPersons([request.helperPersonKey], {
        type: 'uhu',
        tenantId: await helperTenantOf(request),
        title: 'Anfrage zurückgezogen',
        body: `${request.requesterName || 'Die anfragende Person'} hat die Anfrage «${request.title}» zurückgezogen.`,
        url: uhuRequestPath(key),
        channelId: `uhu-${key}`,
      }, FN));
      break;
    case 'done':
      await bestEffort(FN, 'push requester', async () => pushToPersons([request.requesterPersonKey], {
        type: 'uhu',
        tenantId: await requesterTenantOf(request),
        title: 'Hilfe erledigt',
        body: `${request.helperName || 'Die Helferin'} hat «${request.title}» als erledigt markiert. Du kannst jetzt danken und bewerten.`,
        url: uhuRequestPath(key),
        channelId: `uhu-${key}`,
      }, FN));
      break;
    default:
      break;
  }
  logger.info(`${FN}: ${key} ${String(beforeState ?? 'new')} -> ${afterState}`);
}

export const onUhuRequestWritten = onDocumentWritten({ document: 'uhu-requests/{id}', region: REGION }, handleUhuRequestWritten);
