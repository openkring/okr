import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const credential = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('firebase-admin/app', () => ({ applicationDefault: () => ({ getAccessToken: credential.get }) }));

let googleAccessToken: typeof import('./google-access-token').googleAccessToken;
beforeEach(async () => {
  vi.resetModules(); // a token is cached per instance
  credential.get.mockReset();
  ({ googleAccessToken } = await import('./google-access-token'));
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

describe('googleAccessToken', () => {
  it('reuses a token until a minute before it expires', async () => {
    credential.get.mockResolvedValue({ access_token: 'T', expires_in: 3600 });
    expect(await googleAccessToken()).toBe('T');
    vi.advanceTimersByTime(3_539_000);
    await googleAccessToken();
    expect(credential.get).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    await googleAccessToken();
    expect(credential.get).toHaveBeenCalledTimes(2);
  });

  it('gives up after 3 s with the code timeout, and asks again the next time', async () => {
    credential.get.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValueOnce({ access_token: 'T', expires_in: 3600 });
    const failed = expect(googleAccessToken()).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(3_000);
    await failed;
    expect(await googleAccessToken()).toBe('T');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('passes a failure on', async () => {
    credential.get.mockRejectedValue(Object.assign(new Error('x'), { code: 'no-credential' }));
    await expect(googleAccessToken()).rejects.toMatchObject({ code: 'no-credential' });
  });
});
