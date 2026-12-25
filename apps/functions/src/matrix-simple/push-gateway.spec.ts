import { beforeEach, describe, expect, it, vi } from 'vitest';

// The device loop of matrixPushGateway (spec 1.241 §8): which events push, which count in the badge,
// and that a device skipped by its owner's settings is never `rejected`.

const fx = vi.hoisted(() => ({
  users: {} as Record<string, Record<string, unknown> | 'fail'>,
  userReads: [] as string[],
  platform: 'web',
  muted: false,
  alias: '' as string | undefined, // undefined = the room facts could not be read
  send: vi.fn(),
  addChatBadge: vi.fn(),
  readTargetBadges: vi.fn(),
}));

vi.mock('firebase-functions/v2/https', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/v2/https')>()),
  onRequest: (_options: unknown, handler: unknown) => handler,
}));
vi.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: fx.send }) }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => ({
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => {
          if (name !== 'users') return { exists: false, data: () => undefined };
          fx.userReads.push(id);
          const user = fx.users[id];
          if (user === 'fail') throw new Error('unavailable');
          return { exists: user !== undefined, data: () => user };
        },
        collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => ({ platform: fx.platform }) }) }) }),
      }),
    }),
  }),
}));
vi.mock('./shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./shared')>()),
  matrixAdminToken: { value: () => 'admin' },
  pushGatewaySecret: { value: () => 's' },
  getRoomTenantMarker: async () => ['scs'],
  loadRoomFacts: async () => (fx.alias === undefined ? undefined : { roomId: '!r', canonicalAlias: fx.alias, creator: '@bk2-bot:m.test' }),
  getUserGlobalAccountData: async () => (fx.muted ? { all: { scs: null }, rooms: {} } : undefined),
}));
vi.mock('./chat-feature', () => ({ isChatOffForTenant: async () => false }));
vi.mock('../badge/ledger', () => ({ addChatBadge: fx.addChatBadge }));
vi.mock('../badge/device-sum', () => ({ readTargetBadges: fx.readTargetBadges }));

import { matrixPushGateway, takesSourceWithin } from './push';

type Json = Record<string, unknown>;
type Sent = { token: string; data: Record<string, string>; apns: { payload: { aps: { badge?: number } } } };

const device = (pushkey: string, uid?: string, extra: Record<string, string> = {}) =>
  ({ app_id: 'bkaiser.scs.chat', pushkey, data: { tenantId: 'scs', ...(uid ? { uid } : {}), ...extra } });

async function notify(notification: Json): Promise<unknown> {
  const handler = matrixPushGateway as unknown as (req: unknown, res: unknown) => Promise<void>;
  let answer: unknown;
  const res = { status: () => res, json: (body: unknown) => { answer = body; } };
  await handler({ method: 'POST', query: { secret: 's' }, body: { notification: { event_id: '$e', room_id: '!r', ...notification } } }, res);
  return answer;
}

const message = { type: 'm.room.message', sender_display_name: 'Anna', room_name: 'Vorstand', content: { body: 'Hallo' } };
const invitation = {
  type: 'm.room.member', membership: 'invite', user_is_target: true, sender_display_name: 'Bot', room_name: 'Vorstand',
  content: { membership: 'invite' },
};
const sent = () => fx.send.mock.calls.map((c) => c[0] as Sent);

beforeEach(() => {
  fx.users = {};
  fx.userReads.length = 0;
  fx.platform = 'web';
  fx.muted = false;
  fx.alias = '';
  fx.send.mockReset().mockResolvedValue('id');
  fx.addChatBadge.mockReset().mockResolvedValue(3);
  fx.readTargetBadges.mockReset().mockResolvedValue(() => 7);
  vi.spyOn(console, 'log').mockReset().mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockReset().mockImplementation(() => undefined);
});

describe('matrixPushGateway: messages', () => {
  it('delivers and counts a message', async () => {
    fx.users = { u: {} };
    expect(await notify({ ...message, devices: [device('t1', 'u')] })).toEqual({ rejected: [] });
    expect(sent()[0].data).toMatchObject({ type: 'chat', body: 'Hallo', badgeAdd: 'chat', badgeId: '$e' });
    expect(fx.addChatBadge).toHaveBeenCalledWith('u', '$e');
  });

  it('skips only the account whose chat is off, before the ledger and never as rejected', async () => {
    fx.users = { off: { notifications: { chat: [] } }, on: { notifications: { chat: ['chat'] } } };
    const answer = await notify({ ...message, devices: [device('t1', 'off'), device('t2', 'off'), device('t3', 'on')] });
    expect(answer).toEqual({ rejected: [] });
    expect(sent().map((m) => m.token)).toEqual(['t3']);
    expect(fx.addChatBadge.mock.calls).toEqual([['on', '$e']]);
    // one read per account, not per device
    expect(fx.userReads).toEqual(['off', 'on']);
  });

  it('rejects only the dead token, not the device its owner switched off', async () => {
    fx.users = { off: { notifications: { chat: [] } }, on: {} };
    fx.send.mockRejectedValue(Object.assign(new Error('gone'), { code: 'messaging/registration-token-not-registered' }));
    expect(await notify({ ...message, devices: [device('t1', 'off'), device('t2', 'on')] })).toEqual({ rejected: ['t2'] });
  });

  it('delivers without a uid, without an account doc and after a failed read', async () => {
    fx.users = { broken: 'fail' };
    await notify({ ...message, devices: [device('t1'), device('t2', 'missing'), device('t3', 'broken')] });
    expect(sent().map((m) => m.token)).toEqual(['t1', 't2', 't3']);
  });

  it.each(['#group_scs_support:m.test', '#ask_scs_support_p1:m.test', '#group_scs_notfall:m.test', '#ask_scs_notfall_p1:m.test'])(
    'delivers and counts a message in %s also while chat is off', async (alias) => {
      fx.alias = alias;
      fx.users = { off: { notifications: { chat: [] } } };
      await notify({ ...message, devices: [device('t1', 'off')] });
      expect(sent().map((m) => m.token)).toEqual(['t1']);
      expect(fx.addChatBadge.mock.calls).toEqual([['off', '$e']]);
    });

  it('keeps other groups and another tenant\'s support silent while chat is off', async () => {
    fx.users = { off: { notifications: { chat: [] } } };
    for (const alias of ['#group_scs_vorstand:m.test', '#ask_scs_vorstand_p1:m.test', '#group_kring_support:m.test']) {
      fx.alias = alias;
      await notify({ ...message, devices: [device('t1', 'off')] });
    }
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('delivers while chat is off when the room cannot be identified', async () => {
    fx.alias = undefined;
    fx.users = { off: { notifications: { chat: [] } } };
    await notify({ ...message, devices: [device('t1', 'off')] });
    expect(fx.send).toHaveBeenCalledTimes(1);
  });

  it('asks for the settings only after the mute check', async () => {
    fx.muted = true;
    fx.users = { u: {} };
    await notify({ ...message, devices: [device('t1', 'u', { matrixUserId: '@p1:m.test' })] });
    expect(fx.send).not.toHaveBeenCalled();
    expect(fx.userReads).toEqual([]);
  });

  it('drops a badge-only notification without an event', async () => {
    fx.users = { u: {} };
    expect(await notify({ event_id: undefined, devices: [device('t1', 'u')] })).toEqual({ rejected: [] });
    expect(fx.send).not.toHaveBeenCalled();
  });
});

describe('matrixPushGateway: membership', () => {
  it('tells me about the group without counting it', async () => {
    fx.users = { u: { notifications: { chat: [] } } };
    await notify({ ...invitation, devices: [device('t1', 'u')] });
    const [push] = sent();
    expect(push.data).toMatchObject({ type: 'chat', body: 'Du wurdest zu «Vorstand» hinzugefügt' });
    expect(push.data).not.toHaveProperty('badgeAdd');
    expect(push.data).not.toHaveProperty('badgeId');
    expect(fx.addChatBadge).not.toHaveBeenCalled();
  });

  it('carries the unchanged device sum on iOS', async () => {
    fx.platform = 'ios';
    fx.users = { u: {} };
    await notify({ ...invitation, devices: [device('t1', 'u')] });
    expect(fx.readTargetBadges.mock.calls[0][0]).toEqual([{ token: 't1', uid: 'u', platform: 'ios' }]);
    expect(sent()[0].apns.payload.aps.badge).toBe(7);
  });

  it('leaves the icon alone when the sum cannot be read', async () => {
    fx.readTargetBadges.mockRejectedValue(new Error('unavailable'));
    fx.users = { u: {} };
    await notify({ ...invitation, devices: [device('t1', 'u')] });
    expect(sent()[0].apns.payload.aps).not.toHaveProperty('badge');
  });

  it('does not print a technical room alias', async () => {
    fx.users = { u: {} };
    await notify({ ...invitation, room_name: undefined, room_alias: '#group_x:m.test', devices: [device('t1', 'u')] });
    expect(sent()[0].data['body']).toBe('Du wurdest zu einer Gruppe hinzugefügt');
  });

  it('follows its own setting', async () => {
    fx.users = { u: { notifications: { membership: [] } } };
    expect(await notify({ ...invitation, devices: [device('t1', 'u')] })).toEqual({ rejected: [] });
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('follows its own setting in a support room, too', async () => {
    fx.alias = '#ask_scs_support_p1:m.test';
    fx.users = { u: { notifications: { membership: [] } } };
    await notify({ ...invitation, devices: [device('t1', 'u')] });
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('sends nothing when somebody else joins', async () => {
    fx.users = { u: {} };
    const answer = await notify({ ...invitation, membership: 'join', user_is_target: false, devices: [device('t1', 'u')] });
    expect(answer).toEqual({ rejected: [] });
    expect(fx.send).not.toHaveBeenCalled();
  });

  it('logs the kind of the event without room, user or token', async () => {
    fx.users = { u: {} };
    await notify({ ...invitation, devices: [device('t1', 'u')] });
    const lines = vi.mocked(console.log).mock.calls.map((c) => String(c[0]));
    expect(lines).toContain('matrixPushGateway: member event membership=invite target=true contentMembership=invite source=membership');
  });

  it('logs no free text in place of a membership', async () => {
    await notify({ ...invitation, membership: undefined, user_is_target: 'Anna', content: { membership: 'Anna\nVorstand' }, devices: [device('t1', 'u')] });
    const lines = vi.mocked(console.log).mock.calls.map((c) => String(c[0]));
    expect(lines).toContain('matrixPushGateway: member event membership=none target=none contentMembership=other source=none');
  });
});

describe('takesSourceWithin', () => {
  it('delivers when the read is slow', async () => {
    expect(await takesSourceWithin('u', 'chat', () => new Promise<never>(() => undefined), 10)).toBe(true);
  });
});
