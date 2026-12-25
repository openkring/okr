import { describe, expect, it } from 'vitest';
import { gatewayData, gatewaySourceOf, membershipBody } from './gateway-source.logic';

const member = (membership: string, userIsTarget?: boolean) => gatewaySourceOf({ type: 'm.room.member', membership, userIsTarget });

describe('gatewaySourceOf', () => {
  it('a message is chat', () => expect(gatewaySourceOf({ type: 'm.room.message' })).toBe('chat'));
  it('an encrypted message and a call are chat', () => {
    expect(gatewaySourceOf({ type: 'm.room.encrypted' })).toBe('chat');
    expect(gatewaySourceOf({ type: 'm.call.invite' })).toBe('chat');
  });
  it('an event without a type is chat', () => expect(gatewaySourceOf({})).toBe('chat'));
  it('my invitation and my join are membership', () => {
    expect(member('invite', true)).toBe('membership');
    expect(member('join', true)).toBe('membership');
  });
  it('others joining or being invited is nothing', () => {
    expect(member('join', false)).toBeUndefined();
    expect(member('invite', false)).toBeUndefined();
  });
  it('leave and ban are nothing', () => {
    expect(member('leave', true)).toBeUndefined();
    expect(member('ban', true)).toBeUndefined();
  });
  it('target unknown: an invitation counts as mine, a join does not', () => {
    expect(member('invite')).toBe('membership');
    expect(member('join')).toBeUndefined();
  });
  it('falls back to content.membership', () =>
    expect(gatewaySourceOf({ type: 'm.room.member', contentMembership: 'invite' })).toBe('membership'));
  it('a member event without any membership is nothing', () =>
    expect(gatewaySourceOf({ type: 'm.room.member', userIsTarget: true })).toBeUndefined());
});

describe('membershipBody', () => {
  it('names the room, or just a group', () => {
    expect(membershipBody('Freitags 8-er')).toBe('Du wurdest zu «Freitags 8-er» hinzugefügt');
    expect(membershipBody('')).toBe('Du wurdest zu einer Gruppe hinzugefügt');
  });
});

describe('gatewayData', () => {
  it('counts a chat message in the web badge ledger', () =>
    expect(gatewayData('chat', { type: 'chat' }, '$e')).toEqual({ type: 'chat', badgeAdd: 'chat', badgeId: '$e' }));
  it('does not count a membership', () => expect(gatewayData('membership', { type: 'chat' }, '$e')).toEqual({ type: 'chat' }));
});
