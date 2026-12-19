// The blocking function Firebase Auth asks at every sign-in with email and password (spec 1.228, Plan F). Whatever fails here
// must let the sign-in pass: an error would lock every user of every app out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/identity';

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
const block = vi.hoisted(() => ({ decide: vi.fn(), record: vi.fn() }));
vi.mock('./sign-in-block', () => ({ BLOCK_RECORD_MS: 1000, decideSignInBlock: (s: unknown) => block.decide(s), recordBlocked: (...a: unknown[]) => block.record(...a) }));

import { beforeSignIn } from './before-sign-in';

type Run = (event: unknown) => Promise<unknown>;
const run = (beforeSignIn as unknown as { run: Run }).run;
const endpoint = (beforeSignIn as unknown as { __endpoint: Record<string, unknown> }).__endpoint;
const event = (over: Record<string, unknown> = {}) => ({ data: { uid: 'u1', email: 'anna@example.ch' }, ipAddress: '203.0.113.5', userAgent: 'UA', ...over });
const blockedFrom = (asn: number) => ({ tenants: ['scs'], user: {}, geo: { country: 'BR', asn, asnOrg: 'X' }, at: new Date() });
const hang = (): Promise<never> => new Promise<never>(() => undefined);
/** How the call ended and after how many ms. */
async function timed(): Promise<{ refused: boolean; ms: number }> {
  const start = Date.now();
  const done = run(event()).then(() => false, () => true).then((refused) => ({ refused, ms: Date.now() - start }));
  await vi.advanceTimersByTimeAsync(20_000);
  return done;
}

beforeEach(() => {
  vi.useFakeTimers();
  for (const mock of [log.warn, log.error, log.info]) mock.mockReset();
  block.decide.mockReset().mockResolvedValue(blockedFrom(28573));
  block.record.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); });

describe('beforeSignIn', () => {
  it('is a blocking function before the sign-in, with one warm instance', () => {
    expect(endpoint).toMatchObject({
      region: ['europe-west6'], availableMemoryMb: 256, minInstances: 1,
      blockingTrigger: { eventType: 'providers/cloud.auth/eventTypes/user.beforeSignIn' },
    });
  });

  it('refuses a blocked sign-in and records it', async () => {
    const error = await run(event()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpsError);
    expect(error).toMatchObject({ code: 'permission-denied', message: 'sign-in-blocked' });
    const signIn = { uid: 'u1', ip: '203.0.113.5', userAgent: 'UA', method: 'password' };
    expect(block.decide).toHaveBeenCalledWith(signIn);
    expect(block.record).toHaveBeenCalledWith(signIn, blockedFrom(28573));
  });

  it('lets a sign-in pass that is not blocked', async () => {
    block.decide.mockResolvedValue(undefined);
    await expect(run(event())).resolves.toBeUndefined();
    expect(block.record).not.toHaveBeenCalled();
  });

  it.each([['Google', 15169], ['Google Cloud', 396982], ['an unknown network', 0]])('lets %s pass and records nothing: it may be our own server', async (_name, asn) => {
    block.decide.mockResolvedValue(blockedFrom(asn));
    await expect(run(event())).resolves.toBeUndefined();
    expect(block.record).not.toHaveBeenCalled();
  });

  it.each([['no user', { data: undefined }], ['no uid', { data: {} }]])('lets a call with %s pass without asking', async (_name, over) => {
    await expect(run(event(over))).resolves.toBeUndefined();
    expect(block.decide).not.toHaveBeenCalled();
  });

  it('asks with empty texts when the address and the browser are unknown', async () => {
    block.decide.mockResolvedValue(undefined);
    await run(event({ ipAddress: undefined, userAgent: undefined }));
    expect(block.decide).toHaveBeenCalledWith(expect.objectContaining({ ip: '', userAgent: '' }));
  });

  it.each<[string, () => unknown]>([
    ['rejects', () => Promise.reject(new Error('anna@example.ch'))],
    ['throws', () => { throw new Error('anna@example.ch'); }],
    ['rejects with an HttpsError', () => Promise.reject(new HttpsError('internal', 'x'))],
  ])('lets the sign-in pass when the check %s', async (_name, answer) => {
    block.decide.mockImplementation(answer);
    await expect(run(event())).resolves.toBeUndefined();
    expect(JSON.stringify([log.warn.mock.calls, log.error.mock.calls])).not.toContain('anna');
  });

  it('lets the sign-in pass after 3.2 s when the check never answers', async () => {
    block.decide.mockImplementation(hang);
    expect(await timed()).toEqual({ refused: false, ms: 3200 });
  });

  it('still refuses when recording fails', async () => {
    block.record.mockRejectedValue(new Error('x'));
    await expect(run(event())).rejects.toMatchObject({ message: 'sign-in-blocked' });
  });

  it('still refuses, 1 s later, when recording never ends', async () => {
    block.record.mockImplementation(hang);
    expect(await timed()).toEqual({ refused: true, ms: 1000 });
  });
});
