// apps/functions/src/uhu/send-request.ts
//
// sendUhuRequest (spec 1.188 §7): the only way a request comes into being (rules: `create: if false`).
// Server authority over everything but the requester's own words: the helper is read here, the open counts of
// requester AND helper are counted here (the client cannot read the helper's), `tenants` is ['uhu'] for a 1LS
// helper and [requesterTenant] for a 2LS one, the names are frozen from the helper doc and the requester's
// person doc, and the channels are pruned to what the helper offers. The client may send a whole
// UhuRequestModel; only the fields below are read.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import { DateFormat, getTodayStr, UHU_TENANT } from '@okr/shared-util-core';
import { UhuHelperCollection, UhuRequestCollection, type UhuChannel, type UhuHelperModel } from '@okr/shared-models';
import { checkSendRequest, defaultDisplayName, UHU_DESCRIPTION_MAX, UHU_TITLE_MAX, UHU_TITLE_MIN } from '@okr/social-uhu-util';

import { checkRateLimit } from '../matrix-simple/shared';
import { pushToPersons } from '../srv/push';
import { mailNewRequest } from './mail';
import {
  bestEffort, MAIL_SECRETS, readKey, readText, REGION, requireAuthUid, requireUhuCaller, tenantOfPerson,
  toHelper, UHU_CHANNELS, UHU_OPEN_STATES, uhuRequestPath,
} from './shared';

import { onSecureCall } from '../_shared/secure-call';
const FN = 'sendUhuRequest';

/** The requested channels the helper offers; the helper's first channel when none of them is offered. */
export function pruneToOffered(requested: unknown, offered: UhuChannel[]): UhuChannel[] {
  const wanted = Array.isArray(requested) ? requested.filter((c): c is UhuChannel => UHU_CHANNELS.includes(c as UhuChannel)) : [];
  const kept = [...new Set(wanted)].filter((c) => offered.includes(c));
  return kept.length > 0 ? kept : offered.slice(0, 1);
}

export async function handleSendUhuRequest(request: CallableRequest<Record<string, unknown>>): Promise<{ key: string }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, FN, 10);

  const data = (request.data ?? {}) as Record<string, unknown>;
  const helperKey = readKey(data['helperKey'], 'helperKey');
  const topicKey = readText(data['topicKey'], 'topicKey', { max: 100 }).trim();
  const title = readText(data['title'], 'title', { min: UHU_TITLE_MIN, max: UHU_TITLE_MAX }).trim();
  const description = readText(data['description'], 'description', { max: UHU_DESCRIPTION_MAX });
  const allowsScreenSharing = data['allowsScreenSharing'] === true;
  // «Meinen Verein anzeigen»: the form stores the club in requesterTenant (or ''); the brief names it showClub.
  const showClub = data['showClub'] === true || (typeof data['requesterTenant'] === 'string' && data['requesterTenant'] !== '');

  const db = getFirestore();
  const person = (await db.collection('persons').doc(caller.personKey).get()).data();
  const requesterName = defaultDisplayName(String(person?.['firstName'] ?? ''), String(person?.['lastName'] ?? ''));

  const requests = db.collection(UhuRequestCollection);
  const ref = requests.doc();
  const helper = await db.runTransaction(async (tx) => {
    const helperSnap = await tx.get(db.collection(UhuHelperCollection).doc(helperKey));
    const helper = toHelper(helperKey, helperSnap.data());
    if (helper.isArchived) throw new HttpsError('not-found', 'Helper not found.');
    const [requesterOpen, helperOpen] = await Promise.all([
      tx.get(requests.where('requesterPersonKey', '==', caller.personKey).where('state', 'in', [...UHU_OPEN_STATES])),
      tx.get(requests.where('helperPersonKey', '==', helper.personKey).where('state', 'in', [...UHU_OPEN_STATES])),
    ]);
    const check = checkSendRequest({
      requesterPersonKey: caller.personKey,
      requesterTenant: caller.tenantId,
      helper,
      requesterOpen: requesterOpen.size,
      helperOpen: helperOpen.size,
    });
    if (check !== 'ok') throw new HttpsError('failed-precondition', check);

    const is2ls = helper.level === '2ls';
    tx.create(ref, {
      tenants: is2ls ? [caller.tenantId] : [UHU_TENANT],
      isArchived: false,
      level: is2ls ? '2ls' : '1ls',
      helperKey,
      helperPersonKey: helper.personKey,
      helperName: helper.displayName,
      requesterPersonKey: caller.personKey,
      requesterName,
      requesterTenant: showClub ? caller.tenantId : '',
      topicKey,
      title,
      description,
      preferredChannels: pruneToOffered(data['preferredChannels'], helper.channels ?? []),
      allowsScreenSharing,
      state: 'requested',
      matrixRoomId: '',
      ...(helper.compensation ? { compensation: helper.compensation } : {}),
      hours: 0,
      amountDue: 0,
      paymentKey: '',
      thankedAt: '',
      createdAt: getTodayStr(DateFormat.StoreDateTime),
      answeredAt: '',
      doneAt: '',
    });
    return helper;
  });

  const helperTenant = await helperClub(helper);
  await bestEffort(FN, 'push', () => pushToPersons([helper.personKey], {
    source: 'uhu',
    type: 'uhu',
    tenantId: helperTenant,
    title: `Neue Anfrage: ${title}`,
    body: `${requesterName} bittet dich um Hilfe.`,
    url: uhuRequestPath(ref.id),
    channelId: `uhu-${ref.id}`,
  }, FN));
  await bestEffort(FN, 'mail', () => mailNewRequest(helperTenant, helper.personKey, { requestKey: ref.id, requesterName, title, description }, FN));
  return { key: ref.id };
}

/** The helper's club: the profile's own tenant for 2LS, else their `users` doc. */
async function helperClub(helper: UhuHelperModel): Promise<string> {
  if (helper.level === '2ls' && helper.tenants[0]) return helper.tenants[0];
  return tenantOfPerson(helper.personKey);
}

export const sendUhuRequest = onSecureCall('sendUhuRequest',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [...MAIL_SECRETS] },
  handleSendUhuRequest,
);
