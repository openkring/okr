/**
 * One live KringDog table (spec 1.227 «Live play»): the host and one guest (mode `with` / `against`, two computer
 * seats) or three guests (mode `four`). The host's device runs the game and is the only writer of `state`, `seats`,
 * `replaced` and the hands; a guest writes only its own heartbeat entry, its own seat's `accepted` (a «no» leaves the
 * table `invited`) and its leave, plus its pending action in `actions/{guestPersonKey}` (see firestore.rules).
 *
 * Members are matched by personKey, not uid: a member cannot read another member's `users/{uid}`.
 * A guest's hand is in the subcollection `hands/{guestPersonKey}`; the host's and the computers' hands never leave
 * the host's device.
 */
export type KringDogTableStatus = 'invited' | 'playing' | 'finished' | 'aborted';

/** The three live setups: mode 2 with the guest as partner or opponent, mode 3 with three guests. */
export type KringDogTableMode = 'with' | 'against' | 'four';

/** One of the four seats; seat 0 is always the host. `accepted` is the guest's answer to the invitation. */
export interface KringDogSeat {
  kind: 'host' | 'guest' | 'computer';
  personKey?: string;
  name?: string;
  accepted?: boolean;
}

/** `kringdog-tables/{id}/hands/{guestPersonKey}`: the guest's cards of round `round`. */
export interface KringDogHandDoc {
  cards: { id: number; rank: string; suit: string | null }[];
  round: number;
  /** Firestore TTL field, required by the rules (at most now +15 min); write it as a `Date` in the same write */
  expiresAt: Date;
}

/** `kringdog-tables/{id}/actions/{guestPersonKey}`: the guest's pending move, consumed (and deleted) by the host. */
export interface KringDogActionDoc {
  id: string;
  /** at most 8 top-level keys; `type` at most 32 characters (firestore.rules) */
  action: Record<string, unknown>;
  /** Firestore TTL field, required by the rules (at most now +15 min); write it as a `Date` in the same write */
  expiresAt: Date;
}

export class KringDogTableModel {
  public okey = '';
  public tenants: string[] = []; // exactly [tenantId]
  public hostPersonKey = '';
  public hostName = ''; // "<first> <last>", for the invitation and the seat names
  public mode: KringDogTableMode = 'with';
  /** always four seats, seat 0 = host (see the seat table of the spec) */
  public seats: KringDogSeat[] = [];
  /** the guests' personKeys (1 for `with` / `against`, 3 for `four`): read access and the invitation query */
  public guestPersonKeys: string[] = [];
  public status: KringDogTableStatus = 'invited';
  /** the public game state, validated on read; null until the host deals */
  public state: Record<string, unknown> | null = null;
  /** seats a computer took over after a dropout */
  public replaced: number[] = [];
  /** a counter per human (personKey), bumped every few seconds; the others watch it change (never compare clocks) */
  public heartbeat: Record<string, number> = {};
  public createdAt = ''; // ISO 8601 UTC
  public updatedAt = ''; // ISO 8601 UTC
  /**
   * Firestore TTL field: an invitation +5 min, a running table pushed to now +10 min on every host write. The rules
   * require it on create and cap it at now +15 min, so it must be written as a `Date` in the create itself (a batch
   * `set`, not `createObject`, which serialises through JSON and would store a string).
   */
  public expiresAt: Date | null = null;
}

export const KringDogTableCollection = 'kringdog-tables';
export const KringDogTableModelName = 'kringdogTable';
export const KringDogHandCollection = 'hands'; // hands/{guestPersonKey}: { cards, round }
export const KringDogActionCollection = 'actions'; // actions/{guestPersonKey}: { id, action }
