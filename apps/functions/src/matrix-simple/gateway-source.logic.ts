// apps/functions/src/matrix-simple/gateway-source.logic.ts
//
// What a Matrix event means for its recipient (spec 1.241 §8): a message, or «you are in a group
// now». Synapse pushes both through the same gateway; only a message is unread.

import type { NotificationSource } from '@okr/shared-models';

export type GatewaySource = Extract<NotificationSource, 'chat' | 'membership'>;

/** The slice of a pushed event that decides its source. */
export interface GatewayEvent {
  type?: string;
  membership?: string;
  /** `content.membership`, for a homeserver that does not send `membership` itself */
  contentMembership?: unknown;
  /** Whether the member event is about the recipient; optional in the push gateway API. */
  userIsTarget?: boolean;
}

/**
 * The notification source of an event; undefined = no push at all (someone else joined, left, was
 * renamed …). Without `userIsTarget` an invitation counts as the recipient's own, because the
 * default push rules only push one's own; a join does not, it could be anybody's.
 */
export function gatewaySourceOf(event: GatewayEvent): GatewaySource | undefined {
  if (event.type !== 'm.room.member') return 'chat';
  const membership = event.membership ?? event.contentMembership;
  if (membership === 'invite') return event.userIsTarget === false ? undefined : 'membership';
  if (membership === 'join') return event.userIsTarget === true ? 'membership' : undefined;
  return undefined;
}

const MEMBERSHIPS: readonly unknown[] = ['invite', 'join', 'leave', 'ban', 'knock'];

/** A membership for the log: only the values Matrix defines, never other text from the event. */
export function membershipLabel(membership: unknown): string {
  if (membership === undefined || membership === null) return 'none';
  return MEMBERSHIPS.includes(membership) ? String(membership) : 'other';
}

/** `user_is_target` for the log: the request body is not validated, so anything but a boolean is `none`. */
export function targetLabel(userIsTarget: unknown): string {
  return typeof userIsTarget === 'boolean' ? String(userIsTarget) : 'none';
}

export function membershipBody(roomName: string): string {
  return roomName ? `Du wurdest zu «${roomName}» hinzugefügt` : 'Du wurdest zu einer Gruppe hinzugefügt';
}

/**
 * The push data of an event. Only a message is one new chat item for the web device ledger (spec
 * 1.93). Never Synapse's `counts.unread`: it spans every tenant's rooms and the badge's other parts
 * are unknown.
 */
export function gatewayData(source: GatewaySource, base: Record<string, string>, eventId: string): Record<string, string> {
  return source === 'chat' ? { ...base, badgeAdd: 'chat', badgeId: eventId } : base;
}
