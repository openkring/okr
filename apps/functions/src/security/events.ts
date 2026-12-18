// Security events (spec 1.228 §3.1): the findings. Repeats of the same subject and type within one
// UTC hour aggregate into one open event (count, activityKeys, max score); everything else opens a
// new event. Race-safe: the first event of a dedupe key has a deterministic document id, read and
// written in one transaction, so two concurrent raises end in one doc. Once that event is handled,
// later raises in the hour aggregate into one follow-up event (`followUpKey` on the keyed doc).
import { createHash } from 'node:crypto';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference } from 'firebase-admin/firestore';
import { severityAtLeast, severityOf } from '@okr/security-event-util';
import { SecurityEventCollection, SecurityEventHistoryCollection, SecurityEventModel } from '@okr/shared-models';
import type { SecurityEventType, SecuritySeverity } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { securityTenants, toSecurityDoc } from './activity';
import { appendHistory, chainedEntry, historyId } from './history';
import type { HistoryInput } from './history';

export interface RaiseEventInput {
  type: SecurityEventType;
  tenants: string[];
  subject: string; // uid, or ip for anonymous (hashed before it enters the dedupe key)
  rules: string[];
  score: number;
  activityKey: string;
  fields: Partial<SecurityEventModel>; // uid, personKey, loginName, ip, country, asn, asnOrg, userAgent, details
  /** Absolute number of attempts of a counted finding (sweep): a new event takes it, an open one keeps the larger. Absent: one more. */
  count?: number;
  /** Time of the last attempt: decides the dedupe hour (default now). `createdAt` stays the time of raising. */
  at?: Date;
  /**
   * Forces the severity, whatever the score (observe-only rules): a new event takes it, an open one keeps the
   * higher of its own and this. The score is stored as usual. Absent: the severity of the score.
   */
  severity?: SecuritySeverity;
}

const BY = 'system:raiseEvent';
/** activityKeys kept on one event (the newest; `count` keeps counting): bounds the doc size of a long burst */
export const MAX_ACTIVITY_KEYS = 200;

/** yyyyMMddHH of a date, UTC. */
export const utcHourOf = (d: Date): string => d.toISOString().slice(0, 13).replace(/[-T]/g, '');

/** `subject|type|yyyyMMddHH`, the hour in UTC. */
export function dedupeKeyOf(subject: string, type: SecurityEventType, now: Date): string {
  return `${subject}|${type}|${utcHourOf(now)}`;
}

/** Deterministic id of the (first) event of a dedupe key. */
const eventIdOf = (dedupeKey: string): string => createHash('sha256').update(dedupeKey).digest('hex').slice(0, 20);

export async function raiseEvent(input: RaiseEventInput): Promise<{ eventKey: string; created: boolean; severity: SecuritySeverity }> {
  const db = getFirestore();
  const events = db.collection(SecurityEventCollection);
  const now = new Date();
  // an anonymous subject is an IP: it never enters the dedupe key (stored on the event and in the
  // hash-chained history, where the 90-day clearing cannot reach it) — a hash prefix stands in
  const subject = input.fields.uid ? input.subject : createHash('sha256').update(input.subject).digest('hex').slice(0, 16);
  const dedupeKey = dedupeKeyOf(subject, input.type, input.at ?? now);
  const keyedRef = events.doc(eventIdOf(dedupeKey));

  const outcome = await db.runTransaction(async (tx) => {
    // reads first: the keyed doc, then (when it was handled) its follow-up
    const keyed = await tx.get(keyedRef);
    let target: DocumentReference | undefined;
    let prev: SecurityEventModel | undefined;
    if (keyed.exists && keyed.get('status') === 'open') {
      target = keyedRef;
      prev = keyed.data() as SecurityEventModel;
    } else if (keyed.exists) {
      const followUpKey = String(keyed.get('followUpKey') ?? '');
      if (followUpKey) {
        const followUpRef = events.doc(followUpKey);
        const followUp = await tx.get(followUpRef);
        if (followUp.exists && followUp.get('status') === 'open') {
          target = followUpRef;
          prev = followUp.data() as SecurityEventModel;
        }
      }
    }

    if (target && prev) {
      const score = Math.max(prev.score ?? 0, input.score);
      const severity = input.severity === undefined ? severityOf(score)
        : severityAtLeast(prev.severity ?? 'info', input.severity) ? prev.severity ?? 'info' : input.severity;
      const count = input.count === undefined ? (prev.count ?? 1) + 1 : Math.max(prev.count ?? 1, input.count);
      const activityKeys = [...(prev.activityKeys ?? [])];
      if (!activityKeys.includes(input.activityKey)) activityKeys.push(input.activityKey);
      if (activityKeys.length > MAX_ACTIVITY_KEYS) activityKeys.splice(0, activityKeys.length - MAX_ACTIVITY_KEYS);
      const rules = [...new Set([...(prev.rules ?? []), ...input.rules])];
      // a raise that scores normally ends the observe-only marker of the open event (spec 1.228 change 5)
      const scored = input.severity === undefined && prev.details?.['observeOnly'] !== undefined;
      tx.update(target, { count, score, severity, activityKeys, rules, ...(scored ? { 'details.observeOnly': FieldValue.delete() } : {}) });
      return { eventKey: target.id, created: false, severity, prevCount: prev.count ?? 1, prevScore: prev.score ?? 0, count, score };
    }

    // no open event for this key: the keyed doc is free, or it (and its follow-up) was handled.
    // A follow-up gets a random id and is recorded on the keyed doc, so further raises within the
    // hour aggregate into it (spec §4.3: no event per attempt). Writing the keyed doc also makes two
    // concurrent raises conflict on it, so exactly one follow-up is opened.
    const ref = keyed.exists ? events.doc() : keyedRef;
    if (keyed.exists) tx.update(keyedRef, { followUpKey: ref.id });
    const severity = input.severity ?? severityOf(input.score);
    const tenants = securityTenants(input.tenants);
    const model: SecurityEventModel = Object.assign(new SecurityEventModel(tenants[0]), toSecurityDoc(input.fields), {
      tenants,
      type: input.type,
      score: input.score,
      severity,
      rules: [...new Set(input.rules)],
      activityKeys: [input.activityKey],
      count: input.count ?? 1,
      status: 'open',
      dedupeKey,
      createdAt: zurichStoreDateTime(now),
      isArchived: false,
      legalHold: false,
      lastPushAt: '',
      handledBy: '',
      handledAt: '',
      followUpKey: '',
    } satisfies Partial<SecurityEventModel>);
    // the `created` entry is written in the same transaction: it is always entry 1 of the chain,
    // even when a concurrent raise aggregates into this event right after the commit
    const created = chainedEntry({ by: BY, kind: 'created', text: `Ereignis angelegt (Score ${input.score}, ${severity})`,
      details: { dedupeKey, rules: input.rules.join(','), activityKey: input.activityKey } }, '');
    model.historyCount = 1;
    model.historyHash = created.hash;
    tx.set(ref, toSecurityDoc(model));
    tx.set(ref.collection(SecurityEventHistoryCollection).doc(historyId(1)), { ...created });
    return { eventKey: ref.id, created: true, severity, prevCount: 0, prevScore: 0, count: model.count, score: input.score };
  });

  const entries: HistoryInput[] = [];
  if (!outcome.created) {
    // an event only aggregates within its own hour, so «once per event» is «at most once per hour»
    if (outcome.prevCount === 1 && outcome.count > 1) {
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
