import { afterEach, describe, expect, it, vi } from 'vitest';
import { readRoomMemberState } from './membership-sync';

const member = (userId: string, membership: string, displayname = userId) =>
  ({ type: 'm.room.member', state_key: userId, content: { membership, displayname } });

describe('readRoomMemberState', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubState(): void {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        state: [
          member('@AnnaKey:kring.ch', 'join', 'Anna'),
          member('@beatkey:kring.ch', 'invite', 'Beat'),
          member('@carla:kring.ch', 'leave'),
          { type: 'm.room.name', state_key: '', content: { name: 'Room' } },
        ],
      }),
    })));
  }

  it('counts join and invite by default, lowercased localpart → displayname', async () => {
    stubState();
    expect([...await readRoomMemberState('!r:kring.ch', 'token')]).toEqual([['annakey', 'Anna'], ['beatkey', 'Beat']]);
  });

  it('counts only the given memberships (video calls: join only)', async () => {
    stubState();
    expect([...await readRoomMemberState('!r:kring.ch', 'token', ['join'])]).toEqual([['annakey', 'Anna']]);
  });
});
