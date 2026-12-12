/**
 * One live Schieber table (spec 1.215 «Mode 2 — live partner»): a host and a guest, partners against two
 * computer players. The host's device runs the game and is the only writer of `state`; the guest writes only
 * `pendingAction`, its own heartbeat and the answer to the invitation (see firestore.rules).
 *
 * Members are matched by personKey, not uid: a member cannot read another member's `users/{uid}`.
 * The guest's hand is in the subcollection `hands/{guestPersonKey}`; the host's and the computers' hands never
 * leave the host's device.
 */
export type SchieberTableStatus = 'invited' | 'declined' | 'playing' | 'finished' | 'aborted';

/** A move of the guest, consumed (and cleared) by the host. `action` is a `SchieberAction` of seat 2. */
export interface SchieberPendingAction {
  id: string;
  action: Record<string, unknown>;
}

/** `schieber-tables/{id}/hands/{guestPersonKey}`: the guest's cards of hand `handNo`. */
export interface SchieberHandDoc {
  cards: { suit: string; rank: number }[];
  handNo: number;
}

export class SchieberTableModel {
  public okey = '';
  public tenants: string[] = []; // exactly [tenantId]
  public hostPersonKey = '';
  public guestPersonKey = '';
  public hostName = ''; // "<first> <last>", for the invitation and the seat names
  public guestName = '';
  public status: SchieberTableStatus = 'invited';
  /** the public game state (`SchieberPublicState`), validated on read; null until the host deals */
  public state: Record<string, unknown> | null = null;
  public pendingAction: SchieberPendingAction | null = null;
  /** counters each side bumps every few seconds; the other side watches them change (never compares clocks) */
  public heartbeat: { host: number; guest: number } = { host: 0, guest: 0 };
  /** true once the computer took over the guest's seat: the guest's device then does not save the game */
  public guestReplaced = false;
  public createdAt = ''; // ISO 8601 UTC
  public updatedAt = ''; // ISO 8601 UTC
  /** Firestore TTL field: an invitation +5 min, a running table pushed to now +10 min on every host write */
  public expiresAt: Date | null = null;
}

export const SchieberTableCollection = 'schieber-tables';
export const SchieberTableModelName = 'schieberTable';
export const SchieberHandCollection = 'hands';
