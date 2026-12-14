import { Card, Rank, RANKS, Seat } from './kringdog.cards';
import { isLegal, KringDogAction, KringDogState, legalPlays } from './kringdog.engine';
import { isKringDogState, isObj, isSeat } from './kringdog.guards';
import { HEARTBEAT_MS, INVITE_TTL_MS, KringDogPublicState, LiveMode, Presence, presenceOf, TABLE_TTL_MS } from './kringdog.live';
import { MarbleRef, Move } from './kringdog.moves';
import { readStored, writeStored } from './kringdog.storage';

/*
 * The host's decisions in a live game (spec 1.227 «Live play», «Move flow», «Dropouts»), as pure functions:
 * `KringDogStore` only wires them to Firestore and timers.
 */

/** One seat of a live table (structurally `KringDogSeat` of shared-models). */
export interface LiveSeat {
  kind: 'host' | 'guest' | 'computer';
  personKey?: string;
  name?: string;
  /** a guest's answer: absent = not answered yet */
  accepted?: boolean;
}

export interface LivePerson {
  personKey: string;
  name: string;
}

const SEATS: Seat[] = [0, 1, 2, 3];
const guest = (p: LivePerson): LiveSeat => ({ kind: 'guest', personKey: p.personKey, name: p.name });

/**
 * The four seats of a new table (spec «Seats»): `with` puts the guest opposite the host (seat 2), `against` beside
 * (seat 1); `four` puts `partnerKey` at seat 2 and the other two guests at seats 1 and 3, in pick order.
 */
export function buildSeats(mode: LiveMode, host: LivePerson, guests: LivePerson[], partnerKey?: string): LiveSeat[] {
  const h: LiveSeat = { kind: 'host', personKey: host.personKey, name: host.name };
  const pc: LiveSeat = { kind: 'computer' };
  switch (mode) {
    case 'with': return [h, pc, guest(guests[0]), { ...pc }];
    case 'against': return [h, guest(guests[0]), pc, { ...pc }];
    case 'four': {
      const partner = guests.find(g => g.personKey === partnerKey) ?? guests[0];
      const others = guests.filter(g => g !== partner);
      return [h, guest(others[0]), guest(partner), guest(others[1])];
    }
  }
}

/** The guests' personKeys in seat order (the table's `guestPersonKeys`). */
export function guestKeysOf(seats: readonly LiveSeat[]): string[] {
  return seats.filter(s => s.kind === 'guest').map(s => s.personKey ?? '');
}

/** The real seats the guests sit at. */
export function guestSeats(seats: readonly LiveSeat[]): Seat[] {
  return SEATS.filter(s => seats[s]?.kind === 'guest');
}

/** Another person on guest seat `seat`, not answered yet (the others keep their answers); unchanged for other seats. */
export function reseat(seats: LiveSeat[], seat: number, person: LivePerson): LiveSeat[] {
  if (seats[seat]?.kind !== 'guest') return seats;
  return seats.map((s, i) => (i === seat ? guest(person) : s));
}

export type SeatAnswer = 'waiting' | 'yes' | 'no' | 'expired';

/** A guest seat's answer to the invitation created at `createdAtIso`; null for the host and the computers. */
export function seatAnswer(seat: LiveSeat, createdAtIso: string, nowMs: number): SeatAnswer | null {
  if (seat.kind !== 'guest') return null;
  if (seat.accepted === true) return 'yes';
  if (seat.accepted === false) return 'no';
  const at = Date.parse(createdAtIso);
  return Number.isFinite(at) && nowMs - at < INVITE_TTL_MS ? 'waiting' : 'expired';
}

/** The game starts only when every guest has said yes (spec «Flow» 4). */
export function allAccepted(seats: readonly LiveSeat[]): boolean {
  const guests = seats.filter(s => s.kind === 'guest');
  return guests.length > 0 && guests.every(s => s.accepted === true);
}

/** The seats this host device plays with the computer: the computer seats and the replaced guests. */
export function computerSeats(seats: readonly LiveSeat[], replaced: readonly number[]): Seat[] {
  return SEATS.filter(s => seats[s]?.kind === 'computer' || (seats[s]?.kind === 'guest' && replaced.includes(s)));
}

/** The computer seat to act next: in the exchange the first that has not given, in play the seat on turn. */
export function computerSeatToAct(g: KringDogState, computers: readonly Seat[]): Seat | null {
  if (g.phase === 'exchange') return computers.find(s => g.given[s] === null) ?? null;
  if (g.phase === 'play' && computers.includes(g.turn)) return g.turn;
  return null;
}

/**
 * A fallback when the computer's choice was refused (it should never be): the first card in the exchange, else the
 * first legal play, else a discard. Null when the seat has nothing to do.
 */
export function firstLegalAction(g: KringDogState, seat: Seat): KringDogAction | null {
  if (g.phase === 'exchange') {
    const card = g.given[seat] === null ? g.hands[seat][0] : undefined;
    return card ? { type: 'exchange', seat, cardId: card.id } : null;
  }
  if (g.phase !== 'play' || g.turn !== seat) return null;
  const p = legalPlays(g, seat)[0];
  return p ? { type: 'play', seat, cardId: p.cardId, as: p.as, move: p.moves[0] } : { type: 'discard', seat };
}

// ---- a guest's action -----------------------------------------------------------------------------------------

const isInt = (v: unknown): v is number => Number.isInteger(v);
const PLAY_RANKS: readonly unknown[] = RANKS;

function refOf(v: unknown): MarbleRef | null {
  return isObj(v) && isSeat(v['seat']) && isSeat(v['n']) ? { seat: v['seat'], n: v['n'] } : null;
}

function stepOf(v: unknown): { marble: MarbleRef; steps: number; intoHome: boolean } | null {
  if (!isObj(v)) return null;
  const marble = refOf(v['marble']);
  return marble && isInt(v['steps']) && typeof v['intoHome'] === 'boolean'
    ? { marble, steps: v['steps'], intoHome: v['intoHome'] } : null;
}

function moveOf(v: unknown): Move | null {
  if (!isObj(v)) return null;
  switch (v['kind']) {
    case 'out': {
      const marble = refOf(v['marble']);
      return marble && { kind: 'out', marble };
    }
    case 'step': {
      const s = stepOf(v);
      return s && { kind: 'step', ...s };
    }
    case 'swap': {
      const marble = refOf(v['marble']);
      const other = refOf(v['other']);
      return marble && other && { kind: 'swap', marble, other };
    }
    case 'split': {
      const raw = v['parts'];
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > 7) return null;
      const parts = raw.map(stepOf);
      return parts.every(p => p !== null) ? { kind: 'split', parts: parts as NonNullable<ReturnType<typeof stepOf>>[] } : null;
    }
    default: return null;
  }
}

/**
 * A guest's action as read from Firestore, checked and rebuilt field by field: only for `seat`, only the three
 * action types, real ranks and well-formed moves. Null for anything else; `isLegal` then decides the rest.
 */
export function guestActionOf(raw: unknown, seat: Seat): KringDogAction | null {
  if (!isObj(raw) || raw['seat'] !== seat) return null;
  switch (raw['type']) {
    case 'exchange': return isInt(raw['cardId']) ? { type: 'exchange', seat, cardId: raw['cardId'] } : null;
    case 'discard': return { type: 'discard', seat };
    case 'play': {
      const move = moveOf(raw['move']);
      const as = raw['as'];
      return move && isInt(raw['cardId']) && PLAY_RANKS.includes(as)
        ? { type: 'play', seat, cardId: raw['cardId'], as: as as Rank, move }
        : null;
    }
    default: return null;
  }
}

/**
 * The host takes a guest's pending action only once (new `id`), only for the guest's own seat while it is not
 * replaced by the computer, and only if it is legal now. Returns the rebuilt action, or null (refused).
 */
export function hostAccepts(
  g: KringDogState, pending: { id: string; action: unknown }, seat: Seat, lastId: string | null, replaced: readonly number[],
): KringDogAction | null {
  if (pending.id === lastId || replaced.includes(seat)) return null;
  const a = guestActionOf(pending.action, seat);
  if (!a) return null;
  try {
    return isLegal(g, a) ? a : null;
  } catch {
    return null; // a move the rules cannot even read
  }
}

// ---- hands ----------------------------------------------------------------------------------------------------

/** What a written hand doc holds: its round and its cards. */
export function handSignature(round: number, cards: readonly Card[]): string {
  return `${round}:${cards.map(c => c.id).join(',')}`;
}

/** The guest seats whose hand differs from the one last written (`written`: seat → `handSignature`). */
export function handsToWrite(g: KringDogState, seats: readonly Seat[], written: ReadonlyMap<Seat, string>): Seat[] {
  return seats.filter(s => written.get(s) !== handSignature(g.round, g.hands[s]));
}

/** The hands are written once per change; the host pushes their TTL on after half of it (from its heartbeat). */
export function handTtlDue(lastPushMs: number, nowMs: number): boolean {
  return nowMs - lastPushMs >= TABLE_TTL_MS / 2;
}

/** Host, per guest seat: the seats whose hand TTL is due again (each seat counts from its own last push). */
export function handsTtlDue(pushedMs: ReadonlyMap<Seat, number>, nowMs: number): Seat[] {
  return [...pushedMs.entries()].filter(([, at]) => handTtlDue(at, nowMs)).map(([s]) => s).sort();
}

/**
 * Host: whether the stored pending move is still the one just answered. Only then is it deleted, so a move the
 * guest sent meanwhile is never wiped.
 */
export function actionAnswered(stored: { id: string } | undefined, answeredId: string): boolean {
  return !!stored && stored.id === answeredId;
}

/**
 * Guest: whether the move it sent is answered, so it may send the next one. `sent` is the public state when it was
 * sent, `now` the current one. Answered once the host deleted the pending move (applied or refused), or once the
 * state moved on for `seat`: another phase or round, another seat on turn, or its own exchange card given. Any other
 * table write (a heartbeat, a computer giving its card in the exchange) keeps the move locked.
 */
export function sentMoveAnswered(
  sent: KringDogPublicState | null, now: KringDogPublicState | null, seat: Seat, actionGone: boolean,
): boolean {
  if (actionGone) return true;
  if (!sent || !now) return false;
  return now.phase !== sent.phase || now.round !== sent.round || now.turn !== sent.turn
    || now.givenDone[seat] !== sent.givenDone[seat];
}

// ---- presence and dropouts ------------------------------------------------------------------------------------

export type BeatsSeen = Record<string, { beat: number; seenMs: number }>;

/** Each heartbeat counter with the local time it was last seen to change (new counters: now). */
export function beatsSeen(prev: BeatsSeen, heartbeat: Record<string, number>, nowMs: number): BeatsSeen {
  const next: BeatsSeen = {};
  for (const [k, beat] of Object.entries(heartbeat)) {
    const p = prev[k];
    next[k] = p && p.beat === beat ? p : { beat, seenMs: nowMs };
  }
  return next;
}

/**
 * Presence per real seat, for every human but `mySeat`; null for me and the computers. A person whose counter was
 * not seen yet counts from `sinceMs` (when this device started watching).
 */
export function presenceBySeat(
  seats: readonly LiveSeat[], seen: BeatsSeen, nowMs: number, mySeat: Seat, sinceMs: number,
): (Presence | null)[] {
  return SEATS.map(s => {
    const seat = seats[s];
    if (s === mySeat || !seat || seat.kind === 'computer' || !seat.personKey) return null;
    return presenceOf(seen[seat.personKey]?.seenMs ?? sinceMs, nowMs);
  });
}

/** Guest seats that are lost and not replaced yet: the computer plays them from the next action on. */
export function seatsLost(seats: readonly LiveSeat[], presence: readonly (Presence | null)[], replaced: readonly number[]): Seat[] {
  return guestSeats(seats).filter(s => presence[s] === 'lost' && !replaced.includes(s));
}

/**
 * Replaced seats whose guest is back: they get the seat again at the start of a round, i.e. in the exchange before
 * the computer gave for them.
 */
export function seatsBack(replaced: readonly number[], presence: readonly (Presence | null)[], g: KringDogState): Seat[] {
  if (g.phase !== 'exchange') return [];
  return SEATS.filter(s => replaced.includes(s) && presence[s] === 'here' && g.given[s] === null);
}

/** Longest pause between two 1 s presence ticks that still counts as the device being awake (as Schieber). */
export const CLOCK_GAP_MS = 3_000;

/** True when the device slept between two ticks: presence then starts afresh instead of declaring everyone lost. */
export function isClockGap(prevTickMs: number, nowMs: number): boolean {
  return nowMs - prevTickMs > CLOCK_GAP_MS;
}

/** How long the table may read as missing before it counts as gone: a denied listener re-attaches within it. */
export const TABLE_GONE_GRACE_MS = 15_000;

/** True when the table has read as missing since `goneSinceMs` for longer than the grace period. */
export function tableGoneTooLong(goneSinceMs: number | null, nowMs: number): boolean {
  return goneSinceMs !== null && nowMs - goneSinceMs > TABLE_GONE_GRACE_MS;
}

// ---- the live game on this device -----------------------------------------------------------------------------

/** localStorage key of the live game this user takes part in. */
export const KRINGDOG_LIVE_KEY = (uid: string): string => `kringdog.live.${uid}`;

/**
 * What a device keeps of a live game: the guest only the table id (everything else is on the table); the host the
 * full game (null until it starts), the seats and the replaced seats, so a reload resumes it.
 */
export type KringDogStoredLive =
  | { tableId: string; role: 'guest' }
  | { tableId: string; role: 'host'; mode: LiveMode; seats: LiveSeat[]; replaced: Seat[]; game: KringDogState | null };

const MODES: readonly unknown[] = ['with', 'against', 'four'];

function isSeatRecord(v: unknown): v is LiveSeat {
  return isObj(v) && (v['kind'] === 'host' || v['kind'] === 'guest' || v['kind'] === 'computer')
    && (v['personKey'] === undefined || typeof v['personKey'] === 'string')
    && (v['name'] === undefined || typeof v['name'] === 'string')
    && (v['accepted'] === undefined || typeof v['accepted'] === 'boolean');
}

export function isStoredLive(raw: unknown): raw is KringDogStoredLive {
  if (!isObj(raw) || typeof raw['tableId'] !== 'string' || !raw['tableId']) return false;
  if (raw['role'] === 'guest') return true;
  const seats = raw['seats'];
  const replaced = raw['replaced'];
  return raw['role'] === 'host' && MODES.includes(raw['mode'])
    && Array.isArray(seats) && seats.length === 4 && seats.every(isSeatRecord)
    && Array.isArray(replaced) && replaced.every(s => s === 1 || s === 2 || s === 3)
    && (raw['game'] === null || isKringDogState(raw['game']));
}

/** The stored live game of `uid`, or null. Never throws. */
export function readLive(uid: string): KringDogStoredLive | null {
  const parsed = readStored(KRINGDOG_LIVE_KEY(uid));
  return isStoredLive(parsed) ? parsed : null;
}

/** Stores the live game of `uid`; null removes it. Never throws. */
export function writeLive(uid: string, rec: KringDogStoredLive | null): void {
  writeStored(KRINGDOG_LIVE_KEY(uid), rec);
}

/** How recent the last server-confirmed table snapshot must be for this device to trust its own view. */
export const SERVER_FRESH_MS = 2 * HEARTBEAT_MS;

/**
 * Guest: it may write «host lost» (status `aborted`) only while online and with a server-confirmed snapshot
 * (not from the cache, no pending writes) seen within `SERVER_FRESH_MS`. A device that is itself offline sees
 * everyone as lost; its write would land on reconnect and end a healthy game, so it keeps waiting instead.
 */
export function mayDeclareHostLost(lastServerMs: number | null, nowMs: number, online: boolean): boolean {
  return online && lastServerMs !== null && nowMs - lastServerMs <= SERVER_FRESH_MS;
}
