// The activities a legal hold covers (spec 1.228 §7): the documents in the event's `activityKeys`, whatever their user,
// network or age, and every activity of the event's uid and ip from 7 days before its earliest activity (or its creation)
// until `to`. One instance serves several events (the forensic report holds up to 20): a user or network that they share
// is read once, over the widest window any of them needs.
import { isIP } from 'node:net';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { chunk } from '@okr/shared-util-functions';
import { within } from './deadline';
import { zurichStoreDateTimeToIso } from './register-session';

/** A legal hold reaches this far before the event's first activity (spec 1.228 §6.2). */
export const HOLD_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** Activities per read: an address of a long attack can have very many. */
const PAGE_SIZE = 1000;
const KEYS_PER_READ = 500;
const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/;

export type HoldEvent = Pick<SecurityEventModel, 'uid' | 'ip' | 'activityKeys' | 'createdAt'>;
export interface ActivityHit { ref: DocumentReference; uid: string; ip: string; at: string; hold: boolean }

/** The ids of the activities linked to the event. */
export const linkedKeys = (event: Pick<SecurityEventModel, 'activityKeys'>): string[] =>
  (Array.isArray(event.activityKeys) ? event.activityKeys : []).filter((k) => typeof k === 'string' && DOC_ID.test(k));

type Subject = { field: 'uid' | 'ip'; value: string };
/** The user and the network of the event. 'unknown' is no network: it stands on activities that have nothing to do with each other. */
function subjectsOf(event: HoldEvent): Subject[] {
  const uid = String(event.uid ?? '');
  const ip = String(event.ip ?? '');
  return [...(uid ? [{ field: 'uid' as const, value: uid }] : []), ...(isIP(ip) ? [{ field: 'ip' as const, value: ip }] : [])];
}
const keyOf = (s: Subject): string => `${s.field}|${s.value}`;

export class HoldActivities {
  private readonly hits = new Map<string, ActivityHit>();
  private readonly missing = new Set<string>();
  private readonly widest = new Map<string, string>();
  private readonly read = new Map<string, { from: string; hits: ActivityHit[] }>();

  /** `to`: end of every window, ISO 8601. After `untilMs` every read fails with a DeadlineError. */
  public constructor(public readonly to: string, public readonly untilMs = Infinity) {}

  /** Announces the events whose activities will be asked for, so that each shared user and network is read once. */
  public async prepare(events: readonly HoldEvent[]): Promise<void> {
    await this.load(events.flatMap(linkedKeys));
    for (const event of events) {
      const from = await this.from(event);
      for (const key of subjectsOf(event).map(keyOf)) if (from < (this.widest.get(key) ?? '~')) this.widest.set(key, from);
    }
  }

  /** Window start of the hold: 7 days before the earlier of the event's creation and its earliest linked activity. */
  public async from(event: HoldEvent): Promise<string> {
    const starts = (await this.linked(event)).map((h) => Date.parse(h.at)).filter((ms) => !Number.isNaN(ms));
    // createdAt always counts: activityKeys is capped (newest kept), so the earliest kept key can move
    // later while a hold is set — the window must not shrink, or releaseHold strands older holds.
    const created = Date.parse(zurichStoreDateTimeToIso(String(event.createdAt ?? '')));
    if (!Number.isNaN(created)) starts.push(created);
    return new Date((starts.length ? Math.min(...starts) : Date.now()) - HOLD_LOOKBACK_MS).toISOString();
  }

  /** Every activity the hold of `event` covers, each once. */
  public async of(event: HoldEvent): Promise<ActivityHit[]> {
    const from = await this.from(event);
    const bySubject = await Promise.all(subjectsOf(event).map((s) => this.inWindow(s, from)));
    return [...new Set([...await this.linked(event), ...bySubject.flat()])];
  }

  /**
   * Activities with the network 'unknown' that were held for such an event before holds left them out. Only for a release.
   */
  public async ofUnknownNetwork(event: HoldEvent): Promise<ActivityHit[]> {
    const value = String(event.ip ?? '');
    return value && !isIP(value) ? this.inWindow({ field: 'ip', value }, await this.from(event)) : [];
  }

  private async linked(event: HoldEvent): Promise<ActivityHit[]> {
    const keys = linkedKeys(event);
    await this.load(keys);
    return [...new Set(keys)].flatMap((k) => this.hits.get(k) ?? []);
  }

  private async load(keys: readonly string[]): Promise<void> {
    const col = getFirestore().collection(SecurityActivityCollection);
    const wanted = [...new Set(keys)].filter((k) => !this.hits.has(k) && !this.missing.has(k));
    for (const part of chunk(wanted, KEYS_PER_READ)) {
      for (const snap of await within(this.untilMs, () => getFirestore().getAll(...part.map((k) => col.doc(k))))) {
        if (snap.exists) this.hitOf(snap);
        else this.missing.add(snap.id);
      }
    }
  }

  /** Activities of one user or network with from ≤ at ≤ to (index uid/at and ip/at). */
  private async inWindow(subject: Subject, from: string): Promise<ActivityHit[]> {
    const key = keyOf(subject);
    let done = this.read.get(key);
    if (!done || done.from > from) {
      const wide = this.widest.get(key);
      done = { from: wide && wide < from ? wide : from, hits: [] };
      const query = getFirestore().collection(SecurityActivityCollection).where(subject.field, '==', subject.value)
        .where('at', '>=', done.from).where('at', '<=', this.to).orderBy('at', 'desc').limit(PAGE_SIZE);
      let next = query;
      for (;;) {
        const snap = await within(this.untilMs, () => next.get());
        for (const doc of snap.docs) done.hits.push(this.hitOf(doc));
        if (snap.size < PAGE_SIZE) break;
        next = query.startAfter(snap.docs[snap.size - 1]);
      }
      this.read.set(key, done);
    }
    return done.hits.filter((h) => h.at >= from);
  }

  /** The one object for this document: a hold set for one event is seen by the next. */
  private hitOf(doc: DocumentSnapshot): ActivityHit {
    let hit = this.hits.get(doc.id);
    if (!hit) {
      hit = { ref: doc.ref, uid: String(doc.get('uid') ?? ''), ip: String(doc.get('ip') ?? ''), at: String(doc.get('at') ?? ''), hold: doc.get('hold') === true };
      this.hits.set(doc.id, hit);
    }
    return hit;
  }
}

/** Does the hold of another event, with window start `from`, still need this activity? */
export function isCovered(hit: ActivityHit, other: { event: HoldEvent; from: string; keys: ReadonlySet<string> }): boolean {
  return other.keys.has(hit.ref.id) || (hit.at >= other.from && subjectsOf(other.event).some((s) => hit[s.field] === s.value));
}
