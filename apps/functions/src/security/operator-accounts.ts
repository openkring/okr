// Is the login of an operator still usable? (spec 1.228 §4.9, rule O1). An attacker who disables or deletes it keeps the
// operator out of the app and of the lock page.
//
// - The sweep asks Firebase Auth for every operator in each run (checkOperatorAccounts): this does not depend on what a log says.
// - securityAudit asks here whether an account that an audit entry names as disabled or deleted is an operator's
//   (raiseOperatorsOff): faster, and with the principal. Google does not document that the entry names the account.
// - One event per operator and day from the sweep, as long as the login is off: somebody who is no operator any more needs the role
//   taken away. Never locks.
import { getAuth } from 'firebase-admin/auth';
import { logger } from 'firebase-functions/v2';
import type { AuditFinding } from '@okr/security-event-util';
import { TRIGGER_RULE_SCORES } from '@okr/security-event-util';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import type { RaiseEventInput } from './events';
import { operatorsOf } from './operator-push';
import type { Operator } from './operator-push';
import { raiseAndNotify } from './raise-and-notify';
import { forEachInTime, throwCollected, SWEEP_NAME, withClaim } from './sweep-step';
import type { SweepContext } from './sweep-step';

const RULE = 'operatorAccountOff';
/** accounts one getUsers call takes */
const ACCOUNTS_PER_CALL = 100;

type Reason = 'disabled' | 'deleted';

const eventOf = (o: Operator, activityKey: string, at: Date, details: Record<string, string>): RaiseEventInput => ({
  type: 'credentialChanged', tenants: [], subject: `${RULE}:${o.uid}`, rules: [RULE], score: TRIGGER_RULE_SCORES[RULE], activityKey, at,
  fields: { uid: o.uid, personKey: o.personKey, details },
});

/** Sweep step: raises O1 for every operator whose login is missing or disabled. Fails when there is no operator at all. */
export async function checkOperatorAccounts({ now, deadline }: SweepContext): Promise<void> {
  const operators = await operatorsOf();
  if (operators.length === 0) throw Object.assign(new Error('no operator'), { code: 'no-operator' });
  const off: { operator: Operator; reason: Reason }[] = [];
  for (let i = 0; i < operators.length; i += ACCOUNTS_PER_CALL) {
    const chunk = operators.slice(i, i + ACCOUNTS_PER_CALL);
    const { users } = await getAuth().getUsers(chunk.map(({ uid }) => ({ uid })));
    const byUid = new Map(users.map((u) => [u.uid, u]));
    for (const operator of chunk) {
      const user = byUid.get(operator.uid);
      if (!user || user.disabled) off.push({ operator, reason: user ? 'disabled' : 'deleted' });
    }
  }
  throwCollected(await forEachInTime(off, deadline, 'raising an operator account', ({ operator, reason }) =>
    withClaim(`${RULE}:${operator.uid}|${now.toISOString().slice(0, 10)}`, 1, async () => {
      const details = { signal: RULE, reason };
      const activityKey = await recordActivity({
        type: 'accountOff', tenants: [], at: now.toISOString(), functionName: SWEEP_NAME, uid: operator.uid, personKey: operator.personKey, details,
      });
      await raiseAndNotify(eventOf(operator, activityKey, now, details));
    })));
}

/**
 * The events of an audit entry that says accounts were disabled or deleted: one per operator among them, none for anybody else (a member's
 * account is deleted every week). `id` is the activity id of the entry: a redelivery gives no event again, unless the raise is `pending`.
 * Throws when the operators cannot be read.
 */
export async function operatorsOffEvents(
  f: AuditFinding, act: { id: string; at: Date; ip: string; userAgent: string; pending: boolean }, details: Record<string, string>, functionName: string,
): Promise<RaiseEventInput[]> {
  const named = new Set((f.details['uids'] ?? '').split(',').filter(Boolean));
  const hit = (await operatorsOf()).filter((o) => named.has(o.uid));
  const events: RaiseEventInput[] = [];
  for (const [i, o] of hit.entries()) {
    const id = i === 0 ? act.id : `${act.id}_${i}`;
    const own = { signal: RULE, kind: f.details['kind'] ?? '', ...details };
    let recorded = id;
    try {
      recorded = await recordActivity({
        type: 'accountOff', tenants: [], at: act.at.toISOString(), functionName, uid: o.uid, personKey: o.personKey, ip: act.ip, userAgent: act.userAgent, details: own,
      }, id);
    } catch (error) { // the alarm matters more than its record
      logger.error(`${functionName}: recording accountOff failed (${safeErrorCode(error)})`);
    }
    if (recorded || act.pending) events.push(eventOf(o, id, act.at, own));
  }
  return events;
}
