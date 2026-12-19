import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('firebase/functions', () => ({ getFunctions: () => ({}), connectFunctionsEmulator: vi.fn(), httpsCallable: () => h.call }));
vi.mock('@okr/shared-config', () => ({ activeFirebaseApp: () => ({}) }));

import { FirebaseUserModel } from '@okr/shared-models';
import { createCustomToken, updateFirebaseUser } from './user-account.callables';

const login = (over: Partial<FirebaseUserModel> = {}): FirebaseUserModel =>
  Object.assign(new FirebaseUserModel(), { uid: 'u2', email: 'a@example.ch', displayName: 'Anna', phone: '', photoUrl: '' }, over);

describe('user account callables', () => {
  beforeEach(() => h.call.mockReset().mockResolvedValue({ data: { success: true, token: 't1' } }));

  it('updateFirebaseUser leaves the passed login alone (the form keeps editing it) and sends no empty strings', async () => {
    const fbUser = login();
    const before = { ...fbUser };
    await updateFirebaseUser(fbUser);
    expect(fbUser).toEqual(before);
    expect(fbUser.phone).toBe('');
    const payload = h.call.mock.calls[0][0];
    expect(payload).toMatchObject({ op: 'updateFirebaseUser', uid: 'u2', email: 'a@example.ch' });
    expect(payload.phone).toBeUndefined();
    expect(payload.photoUrl).toBeUndefined();
  });

  it('updateFirebaseUser sends a phone and a photo', async () => {
    await updateFirebaseUser(login({ phone: '+41790000000', photoUrl: 'https://example.ch/a.png' }));
    expect(h.call.mock.calls[0][0]).toMatchObject({ phone: '+41790000000', photoUrl: 'https://example.ch/a.png' });
  });

  it('createCustomToken answers the token itself', async () => {
    expect(await createCustomToken('u2')).toBe('t1');
  });
});
