/**
 * Wire shapes of the five video-call callables (spec 1.187 §5). The functions return them, the
 * client (`libs/video/data-access`) reads them. A refusal is a normal result, never an error.
 */

/**
 * Why a callable refused; the client maps each value to an i18n text. `busy` (spec 1.187 R13): everyone
 * to be rung is in a conversation in another call right now — nobody was rung, the caller sees «Besetzt».
 */
export type VideoCallRefusal = 'not-enabled' | 'no-account' | 'not-participant' | 'ended' | 'invalid' | 'busy';

export type VideoCallRefused = { ok: false; reason: VideoCallRefusal };

/** A Jitsi pass for one participant of one call. */
export type VideoCallPass = { domain: string; roomName: string; jwt: string };

/**
 * `uhuRequestKey` (spec 1.188, O12): a call between the two parties of an accepted «Users help users» request —
 * `inviteeKeys` is exactly the other party; no `video` add-on is needed in either club.
 */
export type StartVideoCallRequest = { inviteeKeys?: string[]; origin: 'person' | 'chat'; matrixRoomId?: string; uhuRequestKey?: string };
/**
 * `busyKeys` (R13): the persons left out because they are in another call (not rung, not in the call). Optional:
 * a server from before R13 does not send it.
 */
export type StartVideoCallResponse =
  | ({ ok: true; callId: string; rungKeys: string[]; ringLimitExceeded: boolean; busyKeys?: string[] } & VideoCallPass)
  | VideoCallRefused;

export type AnswerVideoCallRequest = { callId: string; accept: boolean };
export type AnswerVideoCallResponse = ({ ok: true } & VideoCallPass) | { ok: true; declined: true } | VideoCallRefused;

export type InviteToVideoCallRequest = { callId: string; inviteeKeys: string[] };
export type InviteToVideoCallResponse = { ok: true; rungKeys: string[]; busyKeys?: string[] } | VideoCallRefused;

export type RejoinVideoCallRequest = { callId: string };
export type RejoinVideoCallResponse = ({ ok: true } & VideoCallPass) | VideoCallRefused;

export type LeaveVideoCallRequest = { callId: string };
export type LeaveVideoCallResponse = { ok: true };

/** Where the shared Jitsi view was opened from: an event meeting (1.184) or an ad-hoc call (1.187). */
export type JitsiCallOrigin = 'event' | 'person' | 'chat';
