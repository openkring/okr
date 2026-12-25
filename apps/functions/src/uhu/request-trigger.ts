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
import { onDocumentWrittenWithAuthContext, type DocumentSnapshot, type FirestoreAuthEvent } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

import { UhuRequestContactPath, UhuRequestCollection, type UhuRequestModel } from '@okr/shared-models';

import { pushToPersons } from '../srv/push';
import { bestEffort, helperTenantOf, REGION, requesterTenantOf, toRequest, uhuRequestPath } from './shared';

const FN = 'onUhuRequestWritten';

/** States whose contact must not outlive the transition into them. */
export const UHU_CONTACT_DELETE_STATES: readonly string[] = ['declined', 'cancelled', 'expired', 'closed'];

export type UhuRequestWrittenEvent = FirestoreAuthEvent<Change<DocumentSnapshot> | undefined, { id: string }>;

/** Who wrote the change: the requester, the helper, or unknown (no auth id, no users doc or personKey, or neither party).
 *  authType is not checked: an end user arrives as 'unknown' in the typings. */
async function actorOf(event: UhuRequestWrittenEvent, request: UhuRequestModel): Promise<'requester' | 'helper' | 'unknown'> {
  if (!event.authId) return 'unknown';
  const personKey = (await getFirestore().collection('users').doc(event.authId).get()).data()?.['personKey'];
  if (typeof personKey !== 'string' || !personKey) return 'unknown';
  if (personKey === request.requesterPersonKey) return 'requester';
  if (personKey === request.helperPersonKey) return 'helper';
  return 'unknown';
}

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
        source: 'uhu',
        type: 'uhu',
        tenantId: await requesterTenantOf(request),
        title: 'Anfrage abgelehnt',
        body: `${request.helperName || 'Deine Helferperson'} kann dir diesmal nicht helfen. ${OTHER_HELPERS}`,
        url: uhuHelpersPath(request.topicKey),
        channelId: `uhu-${key}`,
      }, FN));
      break;
    case 'expired':
      await bestEffort(FN, 'push requester', async () => pushToPersons([request.requesterPersonKey], {
        source: 'uhu',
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
        source: 'uhu',
        type: 'uhu',
        tenantId: await helperTenantOf(request),
        title: 'Anfrage zurückgezogen',
        body: `${request.requesterName || 'Die anfragende Person'} hat die Anfrage «${request.title}» zurückgezogen.`,
        url: uhuRequestPath(key),
        channelId: `uhu-${key}`,
      }, FN));
      break;
    case 'done': {
      const actor = await actorOf(event, request).catch((err) => {
        logger.warn(`${FN}: actor of ${key} not resolved`, err);
        return 'unknown' as const;
      });
      const base = { source: 'uhu' as const, type: 'uhu', title: 'Hilfe erledigt', url: uhuRequestPath(key), channelId: `uhu-${key}` };
      if (actor !== 'helper') {
        await bestEffort(FN, 'push helper', async () => pushToPersons([request.helperPersonKey], {
          ...base,
          tenantId: await helperTenantOf(request),
          body: actor === 'requester'
            ? `${request.requesterName || 'Die anfragende Person'} hat «${request.title}» als erledigt markiert.`
            : `«${request.title}» wurde als erledigt markiert.`,
        }, FN));
      }
      if (actor !== 'requester') {
        await bestEffort(FN, 'push requester', async () => pushToPersons([request.requesterPersonKey], {
          ...base,
          tenantId: await requesterTenantOf(request),
          body: actor === 'helper'
            ? `${request.helperName || 'Deine Helferperson'} hat «${request.title}» als erledigt markiert. Du kannst jetzt danken und bewerten.`
            : `«${request.title}» wurde als erledigt markiert. Du kannst jetzt danken und bewerten.`,
        }, FN));
      }
      break;
    }
    default:
      break;
  }
  logger.info(`${FN}: ${key} ${String(beforeState ?? 'new')} -> ${afterState}`);
}

export const onUhuRequestWritten = onDocumentWrittenWithAuthContext({ document: 'uhu-requests/{id}', region: REGION }, handleUhuRequestWritten);
