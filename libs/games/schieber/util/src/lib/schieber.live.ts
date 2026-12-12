import { Card, Rank, Seat, Suit, TRUMP_MODES, TrumpMode, sameCard } from './schieber.cards';
import { SchieberAction, SchieberState } from './schieber.engine';
import { hasSharedFields, isCard, isObj } from './schieber.guards';
import { PlayedCard } from './schieber.rules';
import { isSchieberState } from './schieber.storage';

/**
 * Live partner mode (spec 1.215 «Mode 2»): the host's device runs the game and mirrors this public view of it
 * into `schieber-tables/{id}.state`. It never holds a card of a hand, nor the seed the deal follows from, nor a
 * Weis that is not shown yet (a seat's Weis shows with its first card).
 */
export type SchieberPublicState = Omit<SchieberState, 'hands' | 'seed'> & { handCounts: number[] };

/** The guest always sits opposite the host, who is seat 0. */
export const GUEST_SEAT: Seat = 2;
/** Each device bumps its heartbeat counter this often. */
export const HEARTBEAT_MS = 5_000;
/** A partner whose heartbeat has not changed for this long is away… */
export const AWAY_MS = 20_000;
/** …and after another 60 s of grace, lost: the computer takes the guest's seat, or the game ends for the guest. */
export const LOST_MS = 80_000;
/** An invitation not answered within this time is ignored. */
export const INVITE_TTL_MS = 5 * 60_000;
/** While playing, every host write pushes the table's TTL this far ahead. */
export const TABLE_TTL_MS = 10 * 60_000;

export type Presence = 'here' | 'away' | 'lost';

/** The public view of `s`: hand sizes instead of hands, no seed, only the Weis already shown. */
export function toPublicState(s: SchieberState): SchieberPublicState {
  const { hands, seed: _seed, ...rest } = s;
  const shown = s.played.length >= 4 ? s.declared : s.declared.filter(d => s.played.some(p => p.seat === d.seat));
  return { ...rest, declared: shown, handCounts: hands.map(h => h.length) };
}

/** A full `SchieberState` for the guest: the public state with only the guest's own hand in it. */
export function guestState(pub: SchieberPublicState, myHand: Card[], mySeat: Seat): SchieberState {
  const { handCounts: _counts, ...rest } = pub;
  return { ...rest, seed: 0, hands: [0, 1, 2, 3].map(i => (i === mySeat ? myHand : [])) };
}

const turnBy = (seat: Seat, by: number): Seat => ((seat + by) % 4) as Seat;

/**
 * The state as seen from the seat `by` steps on: seat `by` becomes 0. With `by = 2` the sides do not change
 * (seats 0 and 2 are partners), so scores and results stay valid. Rotating twice by 2 gives `s` back.
 */
export function rotateState(s: SchieberState, by: 0 | 2): SchieberState {
  if (by === 0) return s;
  const seat = (x: Seat) => turnBy(x, by);
  const played = (p: { seat: Seat; card: Card }) => ({ ...p, seat: seat(p.seat) });
  return {
    ...s,
    hands: [0, 1, 2, 3].map(i => s.hands[turnBy(i as Seat, by)]),
    announcer: seat(s.announcer),
    trumpMaker: s.trumpMaker === null ? null : seat(s.trumpMaker),
    turn: seat(s.turn),
    trick: s.trick.map(played),
    lastTrick: s.lastTrick ? s.lastTrick.map(played) : null,
    played: s.played.map(played),
    declared: s.declared.map(d => ({ ...d, seat: seat(d.seat) })),
    results: s.results.map(r => ({ ...r, trumpMaker: seat(r.trumpMaker) })),
  };
}

/** True when `raw` (read from Firestore) has the shape of a `SchieberPublicState`, and no hands in it. */
export function isSchieberPublicState(raw: unknown): raw is SchieberPublicState {
  if (!isObj(raw) || 'hands' in raw || 'seed' in raw) return false;
  const counts = raw['handCounts'];
  return hasSharedFields(raw)
    && Array.isArray(counts) && counts.length === 4 && counts.every(n => typeof n === 'number' && n >= 0 && n <= 9);
}

/** How present a partner is, from the local time their heartbeat was last seen to change. */
export function presenceOf(lastSeenMs: number, nowMs: number): Presence {
  const quiet = nowMs - lastSeenMs;
  return quiet >= LOST_MS ? 'lost' : quiet >= AWAY_MS ? 'away' : 'here';
}

/** True while an invitation created at `createdAtIso` may still be answered. */
export function isFreshInvite(createdAtIso: string, nowMs: number): boolean {
  const at = Date.parse(createdAtIso);
  return Number.isFinite(at) && nowMs - at < INVITE_TTL_MS;
}

/** The cards `seat` still holds: those dealt to it, minus those it has played this hand. */
export function cardsLeft(dealt: Card[], played: PlayedCard[], seat: Seat): Card[] {
  const gone = played.filter(p => p.seat === seat).map(p => p.card);
  return dealt.filter(c => !gone.some(g => sameCard(g, c)));
}

/** localStorage key of a live game; scoped per user with `jassUserKey`. Separate from the solo game. */
export const SCHIEBER_LIVE_KEY = 'schieber.live';

/**
 * What a device keeps of a live game: the host the whole game (with every hand, so a reload resumes it), the guest
 * only the table id. `savedAt` is set once the game went into the Jasstafel history.
 */
export type StoredLive =
  | { tableId: string; role: 'host'; game: SchieberState; savedAt: string | null; seat2Computer?: boolean }
  | { tableId: string; role: 'guest'; savedAt: string | null };

export function isStoredLive(raw: unknown): raw is StoredLive {
  if (!isObj(raw) || typeof raw['tableId'] !== 'string' || !raw['tableId']) return false;
  if (raw['savedAt'] !== null && typeof raw['savedAt'] !== 'string') return false;
  if (raw['role'] === 'guest') return true;
  const s2c = raw['seat2Computer'];
  return raw['role'] === 'host' && isSchieberState(raw['game']) && (s2c === undefined || typeof s2c === 'boolean');
}

/** Longest name a table carries; firestore.rules caps `hostName`/`guestName` at the same length. */
export const TABLE_NAME_MAX = 60;

/**
 * A table's name for an HTML message: the invitation toast renders its message as HTML (the apps enable Ionic's
 * innerHTML templates), and the name is whatever the host's device wrote. Trimmed, capped, escaped.
 */
export function inviteName(raw: string): string {
  return raw.trim().slice(0, TABLE_NAME_MAX)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Longest pause between two 1 s presence ticks that still counts as the device being awake. */
export const CLOCK_GAP_MS = 3_000;

/**
 * True when the device was asleep (locked phone, suspended PWA) between two presence ticks. The partner's heartbeat
 * has not arrived yet over the reconnecting socket, so presence is not judged on that tick: it starts afresh.
 */
export function isClockGap(prevTickMs: number, nowMs: number): boolean {
  return nowMs - prevTickMs > CLOCK_GAP_MS;
}

/** How long the table may read as missing before it counts as gone: a denied listener re-attaches within it. */
export const TABLE_GONE_GRACE_MS = 15_000;

/** True when the table has read as missing since `goneSinceMs` for longer than the grace period. */
export function tableGoneTooLong(goneSinceMs: number | null, nowMs: number): boolean {
  return goneSinceMs !== null && nowMs - goneSinceMs > TABLE_GONE_GRACE_MS;
}

/** True when the stored live record is a game still running on this device: no invitation is shown then. */
export function blocksInvites(raw: unknown): boolean {
  return isStoredLive(raw) && raw.savedAt === null;
}

/** The newest invitation that may still be answered and was not shown on this device yet. */
export function nextInvite<T extends { okey: string; createdAt: string }>(invites: T[], shown: ReadonlySet<string>, nowMs: number): T | undefined {
  return invites
    .filter(t => !shown.has(t.okey) && isFreshInvite(t.createdAt, nowMs))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/**
 * True when the guest's hand doc needs its TTL pushed on: halfway to expiry. The hand is written once per deal, so
 * a hand played slowly would otherwise expire under the guest.
 */
export function handTtlDue(lastPushMs: number, nowMs: number): boolean {
  return nowMs - lastPushMs >= TABLE_TTL_MS / 2;
}

/**
 * A move the guest sent, checked and rebuilt field by field: only the guest's seat, only the moves a player makes
 * (no `nextHand`), a real trump and a real card. Null for anything else; the rules then decide whether it is legal.
 */
export function guestAction(raw: unknown): SchieberAction | null {
  if (!isObj(raw) || raw['seat'] !== GUEST_SEAT) return null;
  const seat = GUEST_SEAT;
  switch (raw['type']) {
    case 'push':
      return { type: 'push', seat };
    case 'chooseTrump':
      return (TRUMP_MODES as readonly unknown[]).includes(raw['trump']) ? { type: 'chooseTrump', seat, trump: raw['trump'] as TrumpMode } : null;
    case 'playCard': {
      const c = raw['card'] as Record<string, unknown>;
      return isCard(c) ? { type: 'playCard', seat, card: { suit: c['suit'] as Suit, rank: c['rank'] as Rank } } : null;
    }
    default:
      return null;
  }
}
