// The heartbeat of the audit path (spec 1.228 §4.9, rule H2 auditDown). Log sink, topic, subscription and `securityAudit` can stop without an
// error anywhere: deleted, filtered, or without a right. So every sweep reads one small object of the canary bucket. That read is an entry of
// the Data Access log, the sink lets it through, and `securityAudit` notes the time it saw it. The watchdog raises when that time gets old.
//
// Fields of `security-counters/health`: `heartbeatAt` (last read), `heartbeatFrom` (start of the unbroken series of reads: after a break the
// path gets 30 minutes to answer again) and `auditAt` (last entry seen). Without SECURITY_CANARY_BUCKET nothing is read and nothing raises.
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { AUDIT_HEARTBEAT_OBJECT } from '@okr/security-event-util';
import { SecurityCountersCollection } from '@okr/shared-models';
import { withinBudget } from './activity-check';
import { HEALTH_DOC_ID } from './operator-push';
import { runtimeAccountOf } from './runtime-account';
import { SWEEP_NAME } from './sweep-step';
import type { SweepContext } from './sweep-step';

/** the SDK tries again for minutes on a server error */
const READ_MS = 10_000;
/** a longer pause between two reads starts a new series: the watchdog's own limit */
export const HEARTBEAT_STALE_MS = 30 * 60_000;

const healthRef = () => getFirestore().collection(SecurityCountersCollection).doc(HEALTH_DOC_ID);

const fail = (code: string): Error => Object.assign(new Error(code), { code });

/** True when `iso` is a time at most HEARTBEAT_STALE_MS before `now`. Pure. */
export const isFresh = (iso: unknown, now: Date): boolean => typeof iso === 'string' && now.getTime() - Date.parse(iso) <= HEARTBEAT_STALE_MS;

/** Sweep step: one read of the heartbeat object. Not while our own account is unknown: the entry would count as a stranger's. */
export async function sendAuditHeartbeat({ now }: SweepContext): Promise<void> {
  const bucket = (process.env['SECURITY_CANARY_BUCKET'] ?? '').trim();
  if (!bucket) return;
  if (!await runtimeAccountOf(SWEEP_NAME)) throw fail('own-account-unknown');
  const read = getStorage().bucket(bucket).file(AUDIT_HEARTBEAT_OBJECT).download({ validation: false });
  if (await withinBudget(read, READ_MS) === undefined) {
    read.catch(() => undefined);
    throw fail('heartbeat-timeout');
  }
  const health = (await healthRef().get()).data() ?? {};
  const at = now.toISOString();
  await healthRef().set({ heartbeatAt: at, ...(isFresh(health['heartbeatAt'], now) && health['heartbeatFrom'] ? {} : { heartbeatFrom: at }) }, { merge: true });
}

/** securityAudit saw the entry of a heartbeat. */
export async function noteAuditHeartbeat(now: Date): Promise<void> {
  await healthRef().set({ auditAt: now.toISOString() }, { merge: true });
}
