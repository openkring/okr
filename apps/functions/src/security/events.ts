// Security events (spec 1.228 §3.1): the findings. Repeats of the same subject and type within one
// UTC hour aggregate into one open event (count, activityKeys, max score); everything else opens a
// new event. Race-safe: the open event of a dedupe key has a deterministic document id, read and
// written in one transaction, so two concurrent raises end in one doc.
import { createHash } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { severityOf } from '@okr/security-event-util';
import { SecurityEventCollection, SecurityEventHistoryCollection, SecurityEventModel } from '@okr/shared-models';
import type { SecurityEventType, SecuritySeverity } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { toSecurityDoc } from './activity';
import { appendHistory, chainedEntry, historyId } from './history';
import type { HistoryInput } from './history';

export interface RaiseEventInput {
  type: SecurityEventType;
  tenants: string[];
  subject: string; // uid, or ip for anonymous
  rules: string[];
  score: number;
  activityKey: string;
  fields: Partial<SecurityEventModel>; // uid, personKey, loginName, ip, country, asn, asnOrg, userAgent, details
}

const BY = 'system:raiseEvent';

/** `subject|type|yyyyMMddHH`, the hour in UTC. */
export function dedupeKeyOf(subject: string, type: SecurityEventType, now: Date): string {
  return `${subject}|${type}|${now.toISOString().slice(0, 13).replace(/[-T]/g, '')}`;
}

/** Deterministic id of the (first) event of a dedupe key. */
const eventIdOf = (dedupeKey: string): string => createHash('sha256').update(dedupeKey).digest('hex').slice(0, 20);

export async function raiseEvent(input: RaiseEventInput): Promise<{ eventKey: string; created: boolean; severity: SecuritySeverity }> {
  const db = getFirestore();
  const events = db.collection(SecurityEventCollection);
  const now = new Date();
  const dedupeKey = dedupeKeyOf(input.subject, input.type, now);
  const keyedRef = events.doc(eventIdOf(dedupeKey));

  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(keyedRef);
    if (snap.exists && snap.get('status') === 'open') {
      const prev = snap.data() as SecurityEventModel;
      const score = Math.max(prev.score ?? 0, input.score);
      const severity = severityOf(score);
      const count = (prev.count ?? 1) + 1;
      const activityKeys = [...(prev.activityKeys ?? [])];
      if (!activityKeys.includes(input.activityKey)) activityKeys.push(input.activityKey);
      const rules = [...new Set([...(prev.rules ?? []), ...input.rules])];
      tx.update(keyedRef, { count, score, severity, activityKeys, rules });
      return { eventKey: keyedRef.id, created: false, severity, prevCount: prev.count ?? 1, prevScore: prev.score ?? 0, count, score };
    }
    // the keyed doc is free, or holds an event that was already handled: open a new one
    const ref = snap.exists ? events.doc() : keyedRef;
    const severity = severityOf(input.score);
    const model: SecurityEventModel = Object.assign(new SecurityEventModel(input.tenants[0] ?? 'system'), toSecurityDoc(input.fields), {
      tenants: input.tenants,
      type: input.type,
      score: input.score,
      severity,
      rules: [...new Set(input.rules)],
      activityKeys: [input.activityKey],
      count: 1,
      status: 'open',
      dedupeKey,
      createdAt: zurichStoreDateTime(now),
      isArchived: false,
      legalHold: false,
      lastPushAt: '',
      handledBy: '',
      handledAt: '',
    } satisfies Partial<SecurityEventModel>);
    // the `created` entry is written in the same transaction: it is always entry 1 of the chain,
    // even when a concurrent raise aggregates into this event right after the commit
    const created = chainedEntry({ by: BY, kind: 'created', text: `Ereignis angelegt (Score ${input.score}, ${severity})`,
      details: { dedupeKey, rules: input.rules.join(','), activityKey: input.activityKey } }, '');
    model.historyCount = 1;
    model.historyHash = created.hash;
    tx.set(ref, toSecurityDoc(model));
    tx.set(ref.collection(SecurityEventHistoryCollection).doc(historyId(1)), { ...created });
    return { eventKey: ref.id, created: true, severity, prevCount: 0, prevScore: 0, count: 1, score: input.score };
  });

  const entries: HistoryInput[] = [];
  if (!outcome.created) {
    // an event only aggregates within its own hour, so «once per event» is «at most once per hour»
    if (outcome.prevCount === 1) {
      entries.push({ by: BY, kind: 'countIncreased', text: `Anzahl ${outcome.prevCount} → ${outcome.count}`,
        details: { from: String(outcome.prevCount), to: String(outcome.count) } });
    }
    if (outcome.score > outcome.prevScore) {
      entries.push({ by: BY, kind: 'scoreRaised', text: `Score ${outcome.prevScore} → ${outcome.score} (${outcome.severity})`,
        details: { from: String(outcome.prevScore), to: String(outcome.score), severity: outcome.severity, rules: input.rules.join(',') } });
    }
  }
  for (const e of entries) await appendHistory(outcome.eventKey, e);
  return { eventKey: outcome.eventKey, created: outcome.created, severity: outcome.severity };
}
