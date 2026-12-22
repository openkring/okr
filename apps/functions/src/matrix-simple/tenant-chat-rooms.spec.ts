import { beforeEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({
  askRoomAliasLocalpart: vi.fn((g: string, p: string) => `ask_${g}_${p}`),
  ensureAdminInRoom: vi.fn(),
  kickFromAskRooms: vi.fn(),
  kickUserFromRoom: vi.fn(),
  matrixAdminToken: { value: () => 'tok' },
  resolveGroupRoom: vi.fn(),
  resolveRoomAlias: vi.fn(),
  serverHostname: () => 'bkchat.example',
}));
vi.mock('./shared', () => shared);

import { removeFromTenantChatRooms } from './tenant-chat-rooms';

describe('removeFromTenantChatRooms', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    shared.resolveGroupRoom.mockImplementation(async (key: string) => `!${key}:x`);
    shared.resolveRoomAlias.mockResolvedValue('!own:x');
    shared.kickUserFromRoom.mockResolvedValue(true);
    shared.kickFromAskRooms.mockResolvedValue(2);
  });

  it('kicks from club chat, support, own ask room and the other ask rooms', async () => {
    const kicked = await removeFromTenantChatRooms('scs', 'P1');

    expect(shared.resolveGroupRoom).toHaveBeenCalledWith('scs_all', 'bkchat.example', 'tok', { create: false });
    expect(shared.resolveGroupRoom).toHaveBeenCalledWith('scs_support', 'bkchat.example', 'tok', { create: false });
    expect(shared.resolveRoomAlias).toHaveBeenCalledWith('#ask_scs_support_P1:bkchat.example', 'tok');
    for (const room of ['!scs_all:x', '!scs_support:x', '!own:x']) {
      expect(shared.kickUserFromRoom).toHaveBeenCalledWith(room, '@p1:bkchat.example', 'tok', 'Account closed');
    }
    expect(shared.kickFromAskRooms).toHaveBeenCalledWith('scs_support', 'P1', '@p1:bkchat.example', 'tok');
    expect(kicked).toEqual(['!scs_all:x', '!scs_support:x', '!own:x']);
  });

  it('skips a missing hidden group and a missing own ask room', async () => {
    shared.resolveGroupRoom.mockResolvedValue(undefined);
    shared.resolveRoomAlias.mockResolvedValue(undefined);

    expect(await removeFromTenantChatRooms('scs', 'p1')).toEqual([]);
    expect(shared.kickUserFromRoom).not.toHaveBeenCalled();
  });

  it('does not list rooms the person was not in', async () => {
    shared.kickUserFromRoom.mockResolvedValue(false);
    expect(await removeFromTenantChatRooms('scs', 'p1')).toEqual([]);
  });

  it('keeps going when one kick fails, and never throws', async () => {
    shared.kickUserFromRoom.mockImplementation(async (room: string) => {
      if (room === '!scs_all:x') throw new Error('boom');
      return true;
    });
    shared.kickFromAskRooms.mockRejectedValue(new Error('list failed'));

    const kicked = await removeFromTenantChatRooms('scs', 'p1');

    expect(kicked).toEqual(['!scs_support:x', '!own:x']);
  });
});
