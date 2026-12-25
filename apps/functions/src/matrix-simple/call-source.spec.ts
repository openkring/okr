import { describe, expect, it, vi } from 'vitest';

// Both call senders ask for the devices with the source `call` (spec 1.241 §8): they do not go
// through pushToPersons, so this is where their choice is applied.

const fx = vi.hoisted(() => ({ collectTokens: vi.fn(async () => []) }));

vi.mock('../_shared/secure-call', () => ({ onSecureCall: (_name: string, _options: unknown, handler: unknown) => handler }));
vi.mock('./shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./shared')>()),
  checkRateLimit: vi.fn(),
  getUserTenants: async () => ['scs'],
}));
vi.mock('../srv/push', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../srv/push')>()),
  collectTokens: fx.collectTokens,
}));

import { sendRingPush } from '../video/video-call.push';
import { sendCallNotification } from './push';

describe('call senders', () => {
  it('sendCallNotification asks for `call`', async () => {
    const send = sendCallNotification as unknown as (request: unknown) => Promise<unknown>;
    await send({ auth: { uid: 'u' }, data: { roomId: '!r', calleeMatrixUserIds: ['@p1:m.test'] } });
    expect(fx.collectTokens).toHaveBeenLastCalledWith(['p1'], 'scs', 'call');
  });

  it('the video-call ring asks for `call`', async () => {
    await sendRingPush(['p2'], 'scs', 'Anna', 'c1');
    expect(fx.collectTokens).toHaveBeenLastCalledWith(['p2'], 'scs', 'call');
  });
});
