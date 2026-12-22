import { describe, expect, it } from 'vitest';

import { closedRoomIntruders, isSupportGroup, needsClosedRoomCleanup, needsSupportAskCleanup } from './chat-mode-sync';

const room = '!abc:bkchat.etke.host';

describe('needsClosedRoomCleanup', () => {
  it('fires when a group switches to members-only', () => {
    expect(needsClosedRoomCleanup({ chatMode: 'shared', matrixRoomId: room }, { chatMode: 'members', matrixRoomId: room })).toBe(true);
    expect(needsClosedRoomCleanup({ matrixRoomId: room }, { chatMode: 'members', matrixRoomId: room })).toBe(true);
  });

  it('fires when an admin is removed from a members-only group', () => {
    const before = { chatMode: 'members', matrixRoomId: room, admins: [{ key: 'A' }, { key: 'kaiser' }] };
    const after = { chatMode: 'members', matrixRoomId: room, admins: [{ key: 'A' }] };
    expect(needsClosedRoomCleanup(before, after)).toBe(true);
  });

  it('ignores unrelated writes and admin re-ordering', () => {
    const before = { chatMode: 'members', matrixRoomId: room, admins: [{ key: 'A' }, { key: 'B' }] };
    const after = { chatMode: 'members', matrixRoomId: room, admins: [{ key: 'b' }, { key: 'a' }] };
    expect(needsClosedRoomCleanup(before, after)).toBe(false);
  });

  it('never touches shared/ask groups, creations, deletions or room-less groups', () => {
    expect(needsClosedRoomCleanup({ chatMode: 'members', matrixRoomId: room }, { chatMode: 'shared', matrixRoomId: room })).toBe(false);
    expect(needsClosedRoomCleanup(undefined, { chatMode: 'members', matrixRoomId: room })).toBe(false);
    expect(needsClosedRoomCleanup({ chatMode: 'members', matrixRoomId: room }, undefined)).toBe(false);
    expect(needsClosedRoomCleanup({ chatMode: 'shared' }, { chatMode: 'members', matrixRoomId: ' ' })).toBe(false);
  });
});

describe('closedRoomIntruders', () => {
  it('reports joined users who are neither member, admin nor service account', () => {
    // the 2026-10-05 «4x Mittwoch» case: @kaiser sat in the room without a membership
    const roomMembers = ['a90orkkkzf5lnfj81zkt', 'x5evmgmvv0dce8v2dsfk', 'bk2-bot', 'kaiser', 'bruno'];
    expect(closedRoomIntruders(roomMembers, ['X5evmGmVV0DcE8v2dsfk'], ['A90ORkKKzF5LNfJ81zKt'])).toEqual(['kaiser']);
  });

  it('returns nothing for a room that mirrors its member list', () => {
    expect(closedRoomIntruders(['m1', 'bk2-bot'], ['M1'], [])).toEqual([]);
  });
});

describe('needsSupportAskCleanup', () => {
  const t = { tenants: ['p13'], matrixRoomId: room };

  it('fires when the support group switches from shared (or no mode) to ask', () => {
    expect(needsSupportAskCleanup('p13_support', { ...t }, { ...t, chatMode: 'ask' })).toBe(true);
    expect(needsSupportAskCleanup('p13_support', { ...t, chatMode: 'shared' }, { ...t, chatMode: 'ask' })).toBe(true);
  });

  it('fires without a room id too: the handler resolves the room itself', () => {
    expect(needsSupportAskCleanup('p13_support', { tenants: ['p13'] }, { tenants: ['p13'], chatMode: 'ask', matrixRoomId: ' ' })).toBe(true);
  });

  it('ignores other groups, writes that keep ask and creations', () => {
    expect(needsSupportAskCleanup('vorstand', { ...t }, { ...t, chatMode: 'ask' })).toBe(false);
    expect(needsSupportAskCleanup('scs_support', { ...t }, { ...t, chatMode: 'ask' })).toBe(false);
    expect(needsSupportAskCleanup('p13_support', { ...t, chatMode: 'ask' }, { ...t, chatMode: 'ask' })).toBe(false);
    expect(needsSupportAskCleanup('p13_support', undefined, { ...t, chatMode: 'ask' })).toBe(false);
  });

  it('fires when an admin is removed from a support group already in ask', () => {
    const before = { ...t, chatMode: 'ask', admins: [{ key: 'kaiser' }, { key: 'x' }] };
    expect(needsSupportAskCleanup('p13_support', before, { ...before, admins: [{ key: 'kaiser' }] })).toBe(true);
    expect(needsSupportAskCleanup('p13_support', before, { ...before, admins: [{ key: 'X' }, { key: 'Kaiser' }] })).toBe(false);
  });

  it('does not touch a support group that goes back to shared', () => {
    expect(needsSupportAskCleanup('p13_support', { ...t, chatMode: 'ask' }, { ...t, chatMode: 'shared' })).toBe(false);
  });
});

describe('isSupportGroup', () => {
  it('matches the reserved key of one of the group tenants only', () => {
    expect(isSupportGroup('p13_support', { tenants: ['p13'] })).toBe(true);
    expect(isSupportGroup('p13_support', { tenants: ['scs'] })).toBe(false);
    expect(isSupportGroup('support', { tenants: ['scs'] })).toBe(false);
  });
});
