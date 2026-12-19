import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTH } from '@okr/shared-config';

const mocks = vi.hoisted(() => ({
  stepUp: vi.fn(), signInWithCustomToken: vi.fn(), signOut: vi.fn(), setPersistence: vi.fn(),
}));
vi.mock('firebase/functions', async (original) => ({
  ...(await original<object>()), getFunctions: () => ({}), httpsCallable: (_f: unknown, name: string) => (name === 'stepUp' ? mocks.stepUp : undefined),
}));
vi.mock('firebase/auth', async (original) => ({
  ...(await original<object>()), signInWithCustomToken: mocks.signInWithCustomToken, signOut: mocks.signOut, setPersistence: mocks.setPersistence,
}));
vi.mock('@okr/shared-config', async (original) => ({ ...(await original<object>()), activeFirebaseApp: () => ({}) }));

import { PasskeyService } from './passkey.service';
import { StepUpService } from './step-up.service';

const tokenOf = (uid: string): string => `h.${btoa(JSON.stringify({ uid }))}.s`;
const failure = (code: string, message = ''): Error => Object.assign(new Error(message), { code });

describe('StepUpService', () => {
  let auth: { currentUser: { uid: string; email?: string | null } | null };
  let order: string[];
  const getIdToken = vi.fn();
  const passkeys = { canSignIn: vi.fn(), prepareStepUp: vi.fn(), getStepUpToken: vi.fn(), cancelCeremony: vi.fn() };
  let service: StepUpService;

  beforeEach(() => {
    vi.resetAllMocks();
    order = [];
    auth = { currentUser: { uid: 'u1', email: 'a@example.test' } };
    getIdToken.mockImplementation(async (force: boolean) => { await Promise.resolve(); order.push(`refresh:${force}`); return 't'; });
    mocks.signInWithCustomToken.mockImplementation(async () => { order.push('signIn'); return { user: { uid: 'u1', getIdToken } }; });
    mocks.stepUp.mockResolvedValue({ data: { token: tokenOf('u1') } });
    passkeys.canSignIn.mockResolvedValue(true);
    let n = 0;
    passkeys.prepareStepUp.mockImplementation(async () => ({ challengeId: `c${++n}`, options: {} }));
    passkeys.getStepUpToken.mockResolvedValue(tokenOf('u1'));
    TestBed.configureTestingModule({
      providers: [{ provide: AUTH, useValue: auth }, { provide: PasskeyService, useValue: passkeys }],
    });
    service = TestBed.inject(StepUpService);
  });

  afterEach(() => { service.close(); vi.useRealTimers(); });

  it('withPassword signs the same user in again and refreshes the ID token before it resolves', async () => {
    await service.withPassword('secret');
    order.push('resolved');
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: 'secret' });
    expect(mocks.signInWithCustomToken).toHaveBeenCalledWith(auth, tokenOf('u1'));
    expect(order).toEqual(['signIn', 'refresh:true', 'resolved']);
    expect(mocks.setPersistence).not.toHaveBeenCalled();
  });

  it('withPassword passes the refusal of the server on and signs nobody in', async () => {
    mocks.stepUp.mockRejectedValue(failure('functions/unauthenticated', 'step-up-failed'));
    await expect(service.withPassword('wrong')).rejects.toMatchObject({ code: 'functions/unauthenticated' });
    expect(mocks.signInWithCustomToken).not.toHaveBeenCalled();
  });

  it.each(['withPassword', 'withPasskey'] as const)('%s refuses a token of another user before signing in', async (method) => {
    mocks.stepUp.mockResolvedValue({ data: { token: tokenOf('u2') } });
    passkeys.getStepUpToken.mockResolvedValue(tokenOf('u2'));
    await expect(service[method]('x')).rejects.toThrow();
    expect(mocks.signInWithCustomToken).not.toHaveBeenCalled();
  });

  it('refuses when the user signed out while the server checked', async () => {
    mocks.stepUp.mockImplementation(async () => { auth.currentUser = null; return { data: { token: tokenOf('u1') } }; });
    await expect(service.withPassword('secret')).rejects.toThrow();
    expect(mocks.signInWithCustomToken).not.toHaveBeenCalled();
  });

  it('signs out when Firebase signed another user in', async () => {
    mocks.signInWithCustomToken.mockResolvedValue({ user: { uid: 'u2', getIdToken } });
    await expect(service.withPassword('secret')).rejects.toThrow();
    expect(mocks.signOut).toHaveBeenCalledWith(auth);
    expect(getIdToken).not.toHaveBeenCalled();
  });

  it('hasPasskey: true with options at hand, which withPasskey then uses', async () => {
    expect(await service.hasPasskey()).toBe(true);
    await service.withPasskey();
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(1);
    expect(passkeys.getStepUpToken).toHaveBeenCalledWith(expect.objectContaining({ challengeId: 'c1' }));
    expect(order).toEqual(['signIn', 'refresh:true']);
  });

  it('hasPasskey: false without device support, asking no server', async () => {
    passkeys.canSignIn.mockResolvedValue(false);
    expect(await service.hasPasskey()).toBe(false);
    expect(passkeys.prepareStepUp).not.toHaveBeenCalled();
  });

  it('hasPasskey: false without a passkey for this host, rejects when the server cannot be reached', async () => {
    passkeys.prepareStepUp.mockRejectedValueOnce(failure('functions/failed-precondition', 'no-passkey'));
    expect(await service.hasPasskey()).toBe(false);
    passkeys.prepareStepUp.mockRejectedValueOnce(failure('functions/internal', 'internal'));
    await expect(service.hasPasskey()).rejects.toMatchObject({ code: 'functions/internal' });
  });

  it('keeps the challenge after a cancelled prompt', async () => {
    await service.hasPasskey();
    passkeys.getStepUpToken.mockRejectedValueOnce(new DOMException('x', 'NotAllowedError'));
    await expect(service.withPasskey()).rejects.toThrow();
    await service.withPasskey();
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(1);
  });

  it('fetches a new challenge at once after a refused attempt (the server burns it)', async () => {
    await service.hasPasskey();
    passkeys.getStepUpToken.mockRejectedValueOnce(failure('functions/unauthenticated'));
    await expect(service.withPasskey()).rejects.toThrow();
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(2);
    await service.withPasskey();
    expect(passkeys.getStepUpToken).toHaveBeenLastCalledWith(expect.objectContaining({ challengeId: 'c2' }));
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(2);
  });

  it('never uses a challenge twice', async () => {
    await service.hasPasskey();
    await service.withPasskey();
    await service.withPasskey();
    expect(passkeys.getStepUpToken).toHaveBeenLastCalledWith(expect.objectContaining({ challengeId: 'c2' }));
  });

  it('fetches options older than 4 minutes, or of another user, again', async () => {
    vi.useFakeTimers();
    await service.hasPasskey();
    service.close(); // no refresh by timer
    vi.advanceTimersByTime(240_001);
    await service.withPasskey();
    expect(passkeys.getStepUpToken).toHaveBeenLastCalledWith(expect.objectContaining({ challengeId: 'c2' }));
    await service.hasPasskey();
    auth.currentUser = { uid: 'u3' };
    passkeys.getStepUpToken.mockResolvedValue(tokenOf('u3'));
    await service.withPasskey().catch(() => undefined);
    expect(passkeys.getStepUpToken).toHaveBeenLastCalledWith(expect.objectContaining({ challengeId: 'c4' }));
  });

  it('shares a fetch that is under way', async () => {
    await Promise.all([service.hasPasskey(), service.hasPasskey(), service.withPasskey()]);
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(1);
  });

  it('a tap right after a refused attempt waits for the fetch that already runs', async () => {
    await service.hasPasskey();
    passkeys.getStepUpToken.mockRejectedValueOnce(failure('functions/unauthenticated', 'step-up-failed'));
    await expect(service.withPasskey()).rejects.toThrow();
    let answer: (options: object) => void = () => undefined;
    // the next fetch is slow
    passkeys.prepareStepUp.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    passkeys.getStepUpToken.mockRejectedValueOnce(failure('functions/unauthenticated', 'step-up-failed'));
    await expect(service.withPasskey()).rejects.toThrow();
    const tap = service.withPasskey();
    answer({ challengeId: 'slow', options: {} });
    await tap;
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(3);
    expect(passkeys.getStepUpToken).toHaveBeenLastCalledWith(expect.objectContaining({ challengeId: 'slow' }));
  });

  it('keeps the options fresh while the dialog is open, and stops when it closes', async () => {
    vi.useFakeTimers();
    await service.hasPasskey();
    await vi.advanceTimersByTimeAsync(239_000);
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(239_000);
    const fetched = passkeys.prepareStepUp.mock.calls.length;
    await service.withPasskey(); // no round trip between the tap and the prompt
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(fetched);
    service.close();
    expect(passkeys.cancelCeremony).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tries a failed refresh again before the options are too old', async () => {
    vi.useFakeTimers();
    await service.hasPasskey();
    passkeys.prepareStepUp.mockRejectedValueOnce(failure('functions/internal', 'internal'));
    await vi.advanceTimersByTimeAsync(239_000);
    expect(passkeys.prepareStepUp).toHaveBeenCalledTimes(3);
  });

  it('starts no timer when the dialog closed before the options arrived', async () => {
    vi.useFakeTimers();
    const asked = service.hasPasskey();
    service.close();
    await asked;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hasEmail tells whether a password can work at all', () => {
    expect(service.hasEmail()).toBe(true);
    auth.currentUser = { uid: 'u1', email: null };
    expect(service.hasEmail()).toBe(false);
  });
});
