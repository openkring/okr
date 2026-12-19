import { beforeEach, describe, expect, it, vi } from 'vitest';

const setDoc = vi.hoisted(() => vi.fn());
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getFirestore: vi.fn(), setDoc }));
vi.mock('@okr/shared-config', () => ({ activeFirebaseApp: vi.fn() }));

import { retryServerBadgeLedger, writeServerBadgeLedger } from './server-badge-ledger';

const refused = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });

describe('writeServerBadgeLedger', () => {
  beforeEach(() => {
    retryServerBadgeLedger();
    setDoc.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('stops after a refused write, however often the counts change', async () => {
    setDoc.mockRejectedValue(refused);
    for (let chat = 0; chat < 5; chat++) await writeServerBadgeLedger('u1', { chat });
    expect(setDoc).toHaveBeenCalledTimes(1);
  });

  it('tries again once the app is back in front', async () => {
    setDoc.mockRejectedValueOnce(refused);
    await writeServerBadgeLedger('u1', { chat: 1 });
    expect(retryServerBadgeLedger()).toBe(true);
    await writeServerBadgeLedger('u1', { chat: 1 });
    expect(setDoc).toHaveBeenCalledTimes(2);
    expect(retryServerBadgeLedger()).toBe(false);
  });

  it('goes on after another error, and for another member', async () => {
    setDoc.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'unavailable' })).mockRejectedValueOnce(refused);
    await writeServerBadgeLedger('u1', { chat: 1 });
    await writeServerBadgeLedger('u1', { chat: 1 });
    await writeServerBadgeLedger('u2', { chat: 1 });
    expect(setDoc).toHaveBeenCalledTimes(3);
  });
});
