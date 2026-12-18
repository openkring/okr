import { GeminiControlCollection, GeminiControlDoc, GeminiControlKey, GeminiUsageCollection, GeminiUsageDoc } from '@okr/shared-models';
import { DateFormat, geminiStatus } from '@okr/shared-util-core';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { monthKey } from '../_gateway/quota';
import { REGION } from '../uhu/shared';
import { assertOperator } from '../website/operator';
import { ControlError, RequestError, activityRow, parseControlRequest, planControl } from './control.util';
import { utcStamp } from './usage.util';

import { onSecureCall } from '../_shared/secure-call';
const FN = 'updateGeminiControl';

/** Budget, block and unblock of the Gemini spend (spec 1.231 §5). Control, claimed warnings and activity go in one transaction. */
export const updateGeminiControl = onSecureCall('updateGeminiControl', { region: REGION, enforceAppCheck: true, cors: true }, async (request) => {
  const db = getFirestore();
  const { personKey } = await assertOperator(db, request, FN);

  let req;
  try {
    req = parseControlRequest(request.data);
  } catch (err) {
    if (err instanceof RequestError) throw new HttpsError('invalid-argument', 'Die Anfrage ist nicht gültig.');
    throw err;
  }

  const now = Date.now();
  const month = monthKey(now);
  const at = utcStamp(now, DateFormat.StoreDateTime);
  const controlRef = db.collection(GeminiControlCollection).doc(GeminiControlKey);
  const usageRef = db.collection(GeminiUsageCollection).doc(month);

  try {
    const status = await db.runTransaction(async (tx) => {
      const [controlSnap, usageSnap] = await Promise.all([tx.get(controlRef), tx.get(usageRef)]);
      const usage = usageSnap.data() as GeminiUsageDoc | undefined;
      const plan = planControl(controlSnap.data() as GeminiControlDoc | undefined, usage, req, month, at);
      // a lowered budget can cross a threshold without any call; the mail trigger sees the claim
      if (usage && plan.claimed.length > 0) tx.update(usageRef, { warnings: [...(usage.warnings ?? []), ...plan.claimed] });
      if (plan.activity) {
        tx.set(controlRef, plan.control);
        const author = { key: personKey, name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' } as const;
        tx.create(db.collection('activities').doc(), { ...activityRow(plan.activity, author, at), createdAt: FieldValue.serverTimestamp() });
      }
      return geminiStatus(plan.control, usage, month);
    });
    return { status };
  } catch (err) {
    if (err instanceof ControlError) {
      const message = err.reason === 'amount' ? 'Der Betrag ist nicht zulässig.' : 'Das Budget ist erreicht. Gib ein höheres Limit für diesen Monat an.';
      throw new HttpsError('failed-precondition', message, { reason: err.reason });
    }
    throw err;
  }
});
