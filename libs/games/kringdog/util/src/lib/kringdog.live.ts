import { Card, Seat } from './kringdog.cards';
import { isLegal, KringDogAction, KringDogState } from './kringdog.engine';
import { isKringDogState } from './kringdog.guards';

/*
 * Presence constants and `presenceOf` are a local copy of Schieber's (libs/games/schieber/util): a re-export would
 * make games-kringdog depend on games-schieber. The values must stay equal to Schieber's (the spec's "as in Schieber").
 */
/** Each device bumps its heartbeat counter this often. */
export const HEARTBEAT_MS = 5_000;
/** A partner whose heartbeat has not changed for this long is away… */
export const AWAY_MS = 20_000;
/** …and after another 60 s of grace, lost. */
export const LOST_MS = 80_000;
/** An invitation not answered within this time is ignored. */
export const INVITE_TTL_MS = 5 * 60_000;
/** While playing, every host write pushes the table's TTL this far ahead. */
export const TABLE_TTL_MS = 10 * 60_000;

export type Presence = 'here' | 'away' | 'lost';

/** How present a partner is, from the local time their heartbeat was last seen to change. */
export function presenceOf(lastSeenMs: number, nowMs: number): Presence {
  const quiet = nowMs - lastSeenMs;
  return quiet >= LOST_MS ? 'lost' : quiet >= AWAY_MS ? 'away' : 'here';
}

export type LiveMode = 'with' | 'against' | 'four';
export type SeatKind = 'host' | 'guest' | 'computer';

/** Who sits where (spec «Seats»); the host is always seat 0. */
export function seatKinds(mode: LiveMode): SeatKind[] {
  switch (mode) {
    case 'with': return ['host', 'computer', 'guest', 'computer'];
    case 'against': return ['host', 'guest', 'computer', 'computer'];
    case 'four': return ['host', 'guest', 'guest', 'guest'];
  }
}

/** What goes into `kringdog-tables/{id}.state`: no cards of any hand, no seed or deck, no given card ids. */
export type KringDogPublicState = Omit<KringDogState, 'hands' | 'seed' | 'deck' | 'given'>
  & { handCounts: number[]; givenDone: boolean[] };

export function toPublicState(s: KringDogState): KringDogPublicState {
  const { hands, seed: _seed, deck: _deck, given, ...rest } = s;
  return { ...rest, handCounts: hands.map(h => h.length), givenDone: given.map(g => g !== null) };
}

/**
 * Card id of the placeholders that stand in for hands the guest does not hold. Negative, so it never matches a real
 * card (ids are >= 0); the guest UI shows `handCounts` backs, never these cards.
 */
export const HIDDEN_CARD_ID = -1;

/**
 * A `KringDogState` for a guest, for display and `legalPlays` only (never `apply` it): `myHand` at `mySeat`,
 * placeholders of the right count elsewhere, `given[i] = -1` where a seat has already given (the engine only checks
 * for null), no deck, seed 0.
 */
export function guestState(pub: KringDogPublicState, myHand: Card[], mySeat: Seat): KringDogState {
  const { handCounts, givenDone, ...rest } = pub;
  const hidden = (n: number): Card[] => Array.from({ length: n }, () => ({ id: HIDDEN_CARD_ID, rank: '2', suit: null }));
  return {
    ...rest,
    seed: 0,
    deck: [],
    hands: handCounts.map((n, i) => (i === mySeat ? myHand : hidden(n))),
    given: givenDone.map(done => (done ? -1 : null)),
  };
}

/** True when `raw` (read from Firestore) has the shape of a `KringDogPublicState`, and no hands in it. */
export function isKringDogPublicState(raw: unknown): raw is KringDogPublicState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if ('hands' in r || 'seed' in r || 'deck' in r || 'given' in r) return false;
  const counts = r['handCounts'];
  const done = r['givenDone'];
  if (!Array.isArray(counts) || counts.length !== 4 || !counts.every(n => Number.isInteger(n) && n >= 0 && n <= 6)) return false;
  if (!Array.isArray(done) || done.length !== 4 || !done.every(d => typeof d === 'boolean')) return false;
  const { handCounts: _c, givenDone: _d, ...rest } = r;
  return isKringDogState({ ...rest, seed: 0, deck: [], hands: [[], [], [], []], given: [null, null, null, null] });
}

/** The host takes a guest's action only once (new `id`), only for the guest's own seat, and only if legal. */
export function acceptGuestAction(
  s: KringDogState, a: KringDogAction, seatOfGuest: Seat, lastId: string | null, id: string,
): boolean {
  return id !== lastId && a.seat === seatOfGuest && isLegal(s, a);
}

/** Longest name stored on a table (host name, seat names); firestore.rules caps them at 60 characters. */
export const TABLE_NAME_MAX = 60;

/** True while an invitation created at `createdAtIso` may still be answered. */
export function isFreshInvite(createdAtIso: string, nowMs: number): boolean {
  const at = Date.parse(createdAtIso);
  return Number.isFinite(at) && nowMs - at < INVITE_TTL_MS;
}

/** The part of a table's seat the invitation logic reads (structurally `KringDogSeat` of shared-models). */
export interface InviteSeat {
  kind: string;
  personKey?: string;
  accepted?: boolean;
}

/**
 * True when `personKey` has said no to this invitation: its own guest seat has `accepted === false`. A decline
 * leaves the table `invited` (ruling R12), so the invitation query still returns it.
 */
export function hasDeclined(seats: readonly InviteSeat[], personKey: string): boolean {
  return seats.some(s => s.kind === 'guest' && s.personKey === personKey && s.accepted === false);
}

/** The newest invitation `personKey` may still answer, not declined and not shown on this device yet. */
export function nextInvite<T extends { okey: string; createdAt: string; seats: readonly InviteSeat[] }>(
  invites: T[], shown: ReadonlySet<string>, nowMs: number, personKey: string,
): T | undefined {
  return invites
    .filter(t => !shown.has(t.okey) && isFreshInvite(t.createdAt, nowMs) && !hasDeclined(t.seats, personKey))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/** The host's name for the invitation toast, whose message is HTML: trimmed, bounded and escaped. */
export function inviteName(raw: string): string {
  return raw.trim().slice(0, TABLE_NAME_MAX)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
