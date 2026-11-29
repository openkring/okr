/**
 * An ad-hoc video call (spec 1.187 §4). Written only by the video callables (Admin SDK);
 * a participant reads it, nobody writes it from the client. No room name and no pass are
 * stored: the server derives the room from tenantId + callId + secret.
 */
export type CallInviteeState = 'ringing' | 'accepted' | 'declined' | 'missed' | 'left' | 'cancelled';

export type CallOrigin = 'person' | 'chat';

export type CallState = 'ringing' | 'active' | 'ended';

export interface CallInvitee {
  state: CallInviteeState;
  name: string; // "<first> <last>", for the status strip
  invitedBy: string; // personKey of the person who rang this invitee
  invitedAt: string; // ISO 8601 UTC
  answeredAt?: string; // ISO 8601 UTC, set on accept or decline
}

export class CallModel {
  public okey = ''; // callId, random
  public tenants: string[] = []; // exactly one tenant
  public callerKey = ''; // personKey of the person who started it
  public callerName = ''; // "<first> <last>", for the ringing screen
  public origin: CallOrigin = 'person';
  public matrixRoomId = ''; // origin 'chat' only — for the missed-call notice
  public state: CallState = 'ringing';
  /** personKey → invitee state. The caller is in here too, as 'accepted'. */
  public invitees: Record<string, CallInvitee> = {};
  /** personKeys whose state is 'ringing'. */
  public ringingKeys: string[] = [];
  /** Every personKey ever invited, caller included — the read rule and the ringing listener check it. */
  public participantKeys: string[] = [];
  public createdAt = ''; // ISO 8601 UTC
  public endedAt = ''; // ISO 8601 UTC, '' while not ended
  /** Firestore TTL field: createdAt + 30 days (a Timestamp in Firestore). */
  public expireAt: Date | null = null;
}

/** Days a call document lives before the Firestore TTL policy on `expireAt` deletes it. */
export const CALL_RETENTION_DAYS = 30;

export const CallCollection = 'calls';
export const CallModelName = 'call';
