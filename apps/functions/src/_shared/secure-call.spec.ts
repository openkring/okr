import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallableRequest, CallableResponse } from 'firebase-functions/v2/https';

// Like the other callable specs: onCall hands the handler back, and the mock has NO HttpsError
// (Review Focus 5): the wrapper must work without it.
vi.mock('firebase-functions/v2/https', () => ({ onCall: (_o: unknown, h: unknown) => h }));
vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

// The real recorder (Review Focus 2) talks to this Firestore: it hangs or throws per test.
const db = vi.hoisted(() => ({ set: (() => Promise.resolve()) as () => Promise<void> }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => ({ collection: () => ({ doc: () => ({ set: () => db.set() }) }) }),
}));

// test-setup.ts mocks the denials module globally: this is that vi.fn.
import { recordDenial } from '../security/denials';
import type { Denial } from '../security/denials';
import { onSecureCall } from './secure-call';

type Handler = (request: CallableRequest<unknown>, response?: CallableResponse) => Promise<unknown>;
const record = vi.mocked(recordDenial);
const asHandler = (f: unknown): Handler => f as Handler;

const req = (data: unknown = {}, over: Record<string, unknown> = {}): CallableRequest<unknown> =>
  ({
    data,
    auth: { uid: 'u1', token: {} },
    rawRequest: { headers: { 'x-forwarded-for': '203.0.113.5' }, ip: '10.0.0.1' },
    ...over,
  }) as unknown as CallableRequest<unknown>;

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

const denials = (): Denial[] => record.mock.calls.map((c) => c[0]);

beforeEach(() => {
  record.mockReset();
  record.mockResolvedValue(undefined);
  db.set = () => Promise.resolve();
});
afterEach(() => vi.useRealTimers());

describe('onSecureCall: other outcomes pass through untouched (Review Focus 1)', () => {
  it('a success returns the identical value and records nothing', async () => {
    const value = { ok: true };
    const fn = asHandler(onSecureCall('fn', {}, async () => value));
    expect(await fn(req())).toBe(value);
    expect(record).not.toHaveBeenCalled();
  });

  it('a synchronous return value is passed through', async () => {
    const fn = asHandler(onSecureCall('fn', {}, () => 42));
    expect(await fn(req())).toBe(42);
  });

  it('invalid-argument, internal, a plain Error, a thrown string, null record nothing and reach the caller identical', async () => {
    const thrown: unknown[] = [
      Object.assign(new Error('bad'), { code: 'invalid-argument' }),
      Object.assign(new Error('boom'), { code: 'internal' }),
      new Error('plain'),
      'a string',
      null,
      { code: 42 },
    ];
    for (const t of thrown) {
      const fn = asHandler(onSecureCall('fn', {}, async () => { throw t; }));
      expect(await caught(fn(req()))).toBe(t);
    }
    expect(record).not.toHaveBeenCalled();
  });

  it('passes (request, response) through untouched', async () => {
    const handler = vi.fn(async () => 'x');
    const fn = asHandler(onSecureCall('fn', {}, handler));
    const request = req({ a: 1 });
    const response = { sendChunk: vi.fn(), signal: new AbortController().signal, acceptsStreaming: true } as unknown as CallableResponse;
    await fn(request, response);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]).toEqual([request, response]);
    expect((handler.mock.calls[0] as unknown[])[0]).toBe(request);
    expect((handler.mock.calls[0] as unknown[])[1]).toBe(response);
  });
});

describe('onSecureCall: a denial', () => {
  it.each(['permission-denied', 'not-found', 'unauthenticated'] as const)('%s is recorded once and re-thrown identical', async (code) => {
    const err = Object.assign(new Error('no'), { code });
    const fn = asHandler(onSecureCall('fn', {}, async () => { throw err; }));
    expect(await caught(fn(req()))).toBe(err);
    expect(record).toHaveBeenCalledTimes(1);
    expect(denials()[0]).toEqual({ label: 'fn', code, uid: 'u1', ip: '203.0.113.5', impersonated: false, tenantId: '' });
  });

  it('a real HttpsError is recognised by shape', async () => {
    const { HttpsError } = await vi.importActual<typeof import('firebase-functions/v2/https')>('firebase-functions/v2/https');
    const err = new HttpsError('permission-denied', 'nope');
    const fn = asHandler(onSecureCall('fn', {}, async () => { throw err; }));
    expect(await caught(fn(req()))).toBe(err);
    expect(denials()[0].code).toBe('permission-denied');
  });

  it('a synchronous throw is a denial as well', async () => {
    const err = { code: 'not-found' };
    const fn = asHandler(onSecureCall('fn', {}, () => { throw err; }));
    expect(await caught(fn(req()))).toBe(err);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('an anonymous caller: uid empty, IP from the socket when no header', async () => {
    const fn = asHandler(onSecureCall('fn', {}, async () => { throw { code: 'unauthenticated' }; }));
    await caught(fn(req({}, { auth: undefined, rawRequest: { headers: {}, ip: '198.51.100.7' } })));
    expect(denials()[0]).toMatchObject({ uid: '', ip: '198.51.100.7', impersonated: false });
  });

  it("no rawRequest: IP 'unknown'", async () => {
    const fn = asHandler(onSecureCall('fn', {}, async () => { throw { code: 'unauthenticated' }; }));
    await caught(fn(req({}, { rawRequest: undefined })));
    expect(denials()[0].ip).toBe('unknown');
  });

  it('impersonated comes from the token (impersonatedBy)', async () => {
    const fn = asHandler(onSecureCall('fn', {}, async () => { throw { code: 'permission-denied' }; }));
    await caught(fn(req({}, { auth: { uid: 'u1', token: { impersonatedBy: 'admin1' } } })));
    expect(denials()[0].impersonated).toBe(true);
  });
});

describe('onSecureCall: labels (Review Focus 3)', () => {
  const deny = async () => { throw { code: 'permission-denied' }; };

  it('a router op: name:op', async () => {
    const fn = asHandler(onSecureCall('authAdmin', {}, deny, ['setPassword', 'disable']));
    await caught(fn(req({ op: 'disable' })));
    expect(denials()[0].label).toBe('authAdmin:disable');
  });

  it('data.op on a callable that is not a router never becomes part of the label', async () => {
    const fn = asHandler(onSecureCall('fn', {}, deny));
    await caught(fn(req({ op: 'anything.with.dots' })));
    expect(denials()[0].label).toBe('fn');
  });

  it('an invented or non-string op on a router is counted under the router name', async () => {
    const fn = asHandler(onSecureCall('authAdmin', {}, deny, ['setPassword']));
    for (const data of [{ op: 'invented' }, { op: '__proto__' }, { op: 'toString' }, { op: 5 }, {}, null, 'str']) {
      await caught(fn(req(data)));
    }
    expect(denials().map((d) => d.label)).toEqual(Array(7).fill('authAdmin'));
  });
});

describe('onSecureCall: a failing or slow recorder (Review Focus 2)', () => {
  const realRecorder = async () => {
    const actual = await vi.importActual<typeof import('../security/denials')>('../security/denials');
    record.mockImplementation(actual.recordDenial);
  };

  it('a recorder that rejects: the caller still gets the original denial', async () => {
    record.mockRejectedValue(new Error('recorder broke'));
    const err = { code: 'permission-denied' };
    const fn = asHandler(onSecureCall('fn', {}, async () => { throw err; }));
    expect(await caught(fn(req()))).toBe(err);
  });

  it('Firestore throws: the real recorder swallows it, the caller gets the original denial', async () => {
    await realRecorder();
    db.set = () => Promise.reject(new Error('firestore down'));
    const err = { code: 'not-found' };
    const fn = asHandler(onSecureCall('fn', {}, async () => { throw err; }));
    expect(await caught(fn(req()))).toBe(err);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('Firestore hangs: the caller gets the original denial after the 2 s budget', async () => {
    await realRecorder();
    vi.useFakeTimers();
    db.set = () => new Promise<void>(() => undefined);
    const err = { code: 'permission-denied' };
    const fn = asHandler(onSecureCall('authAdmin', {}, async () => { throw err; }, ['setPassword']));
    let settled: unknown = 'pending';
    const p = fn(req({ op: 'setPassword' })).catch((e: unknown) => { settled = e; });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(settled).toBe(err);
  });
});
