import { describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({}), defineString: () => ({}) }));

import { createInfomaniakClient, InfomaniakError } from './infomaniak-client';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const redirection = (id: string, name: string, targets: { address: string; opted_in_at: number | null }[]) => ({
  id,
  name,
  targets: targets.map((t, i) => ({ id: String(i), address: t.address, opted_in_at: t.opted_in_at, state: 'x' })),
  address: { id: 'a' + id, address: `${name}@club.ch`, state: 'enable' },
  state: 'enable',
});

const call = (fn: ReturnType<typeof vi.fn>, i: number) => {
  const [url, init] = fn.mock.calls[i] as [string, RequestInit];
  return { url, method: init.method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined };
};

describe('infomaniak client', () => {
  it('sends the bearer token and maps the list response', async () => {
    const f = vi.fn().mockResolvedValue(json(200, { result: 'success', data: [redirection('r1', 'praesident', [{ address: 'a@x.ch', opted_in_at: 5 }, { address: 'b@x.ch', opted_in_at: null }])] }));
    const list = await createInfomaniakClient('tok', f).listRedirections('42');
    const c = call(f, 0);
    expect(c.url).toBe('https://api.infomaniak.com/1/mail_hostings/42/redirections?page=1&per_page=100');
    expect(c.method).toBe('GET');
    expect(c.headers.Authorization).toBe('Bearer tok');
    expect(list).toEqual([{ id: 'r1', address: 'praesident@club.ch', targets: [{ email: 'a@x.ch', confirmed: true }, { email: 'b@x.ch', confirmed: false }] }]);
  });

  it('createRedirection posts name and targets, then reads the redirection back', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(201, { result: 'success', data: true }))
      .mockResolvedValueOnce(json(200, { result: 'success', data: [redirection('r9', 'praesident', [{ address: 'a@x.ch', opted_in_at: null }])] }));
    const r = await createInfomaniakClient('tok', f).createRedirection('42', 'praesident', ['a@x.ch']);
    expect(call(f, 0)).toMatchObject({ method: 'POST', url: 'https://api.infomaniak.com/1/mail_hostings/42/redirections', body: { name: 'praesident', targets: ['a@x.ch'] } });
    expect(r).toEqual({ id: 'r9', address: 'praesident@club.ch', targets: [{ email: 'a@x.ch', confirmed: false }] });
  });

  it('setTargets sends one PUT with the whole list', async () => {
    const f = vi.fn().mockResolvedValue(json(200, { result: 'success', data: true }));
    await createInfomaniakClient('t', f).setTargets('42', 'r1', ['a@x.ch', 'b@x.ch']);
    expect(f).toHaveBeenCalledTimes(1);
    expect(call(f, 0)).toMatchObject({ method: 'PUT', url: 'https://api.infomaniak.com/1/mail_hostings/42/redirections/r1', body: { targets: ['a@x.ch', 'b@x.ch'] } });
  });

  it('setTargets rejects an empty list without calling the API', async () => {
    const f = vi.fn();
    const err = await createInfomaniakClient('t', f).setTargets('42', 'r1', []).catch((e) => e);
    expect(err).toBeInstanceOf(InfomaniakError);
    expect(err).toMatchObject({ retryable: false });
    expect(f).not.toHaveBeenCalled();
  });

  it('resendConfirmation PUTs send-confirmation-requests', async () => {
    const f = vi.fn().mockResolvedValue(json(200, { result: 'success', data: true }));
    await createInfomaniakClient('t', f).resendConfirmation('42', 'r1');
    expect(call(f, 0)).toMatchObject({ method: 'PUT', url: 'https://api.infomaniak.com/1/mail_hostings/42/redirections/r1/send-confirmation-requests' });
  });

  it('a 429 is retryable', async () => {
    const f = vi.fn().mockResolvedValue(json(429, { result: 'error', error: { code: 'rate_limit', description: 'slow down' } }));
    const err = await createInfomaniakClient('t', f).listRedirections('42').catch((e) => e);
    expect(err).toBeInstanceOf(InfomaniakError);
    expect(err).toMatchObject({ status: 429, retryable: true, conflict: false });
  });

  it('a 409 is a conflict, not retryable', async () => {
    const f = vi.fn().mockResolvedValue(json(409, { result: 'error', error: { code: 'conflict', description: 'x' } }));
    const err = await createInfomaniakClient('t', f).listRedirections('42').catch((e) => e);
    expect(err).toMatchObject({ status: 409, conflict: true, retryable: false });
  });

  it('a 422 "already exists" is a conflict', async () => {
    const f = vi.fn().mockResolvedValue(json(422, { result: 'error', error: { code: 'validation_failed', description: 'The redirection already exists' } }));
    const err = await createInfomaniakClient('t', f).createRedirection('42', 'p', ['a@x.ch']).catch((e) => e);
    expect(err).toMatchObject({ status: 422, conflict: true });
  });

  it('an error body on HTTP 200 throws', async () => {
    const f = vi.fn().mockResolvedValue(json(200, { result: 'error', error: { code: 'x', description: 'boom' } }));
    await expect(createInfomaniakClient('t', f).listRedirections('42')).rejects.toBeInstanceOf(InfomaniakError);
  });

  it('a 404 on deleteRedirection resolves', async () => {
    const f = vi.fn().mockResolvedValue(json(404, { result: 'error', error: { code: 'not_found', description: 'gone' } }));
    await expect(createInfomaniakClient('t', f).deleteRedirection('42', 'r1')).resolves.toBeUndefined();
    expect(call(f, 0)).toMatchObject({ method: 'DELETE', url: 'https://api.infomaniak.com/1/mail_hostings/42/redirections/r1' });
  });

  it('listRedirections reads every page', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(200, { result: 'success', data: [redirection('r1', 'a', [{ address: 'a@x.ch', opted_in_at: 1 }])], total: 2, page: 1, pages: 2 }))
      .mockResolvedValueOnce(json(200, { result: 'success', data: [redirection('r2', 'b', [{ address: 'b@x.ch', opted_in_at: 1 }])], total: 2, page: 2, pages: 2 }));
    const list = await createInfomaniakClient('t', f).listRedirections('42');
    expect(list.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(f).toHaveBeenCalledTimes(2);
    expect(call(f, 1).url).toBe('https://api.infomaniak.com/1/mail_hostings/42/redirections?page=2&per_page=100');
  });

  it('a 200 body that is not JSON throws, not retryable', async () => {
    const f = vi.fn().mockResolvedValue(new Response('<html>oops</html>', { status: 200 }));
    await expect(createInfomaniakClient('t', f).listRedirections('42')).rejects.toMatchObject({ retryable: false });
  });

  it('a 200 body without result success throws, not retryable', async () => {
    const f = vi.fn().mockResolvedValue(json(200, { data: [] }));
    await expect(createInfomaniakClient('t', f).listRedirections('42')).rejects.toMatchObject({ retryable: false });
  });

  it('a 5xx is retryable', async () => {
    const f = vi.fn().mockResolvedValue(json(503, { result: 'error' }));
    await expect(createInfomaniakClient('t', f).listRedirections('42')).rejects.toMatchObject({ status: 503, retryable: true });
  });

  it('createRedirection throws when the read-back does not find it', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(201, { result: 'success', data: true }))
      .mockResolvedValueOnce(json(200, { result: 'success', data: [], page: 1, pages: 1 }));
    await expect(createInfomaniakClient('t', f).createRedirection('42', 'praesident', ['a@x.ch'])).rejects.toBeInstanceOf(InfomaniakError);
  });

  it('a read-back that does not find the created redirection has an unknown outcome', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(201, { result: 'success', data: true }))
      .mockResolvedValueOnce(json(200, { result: 'success', data: [], page: 1, pages: 1 }));
    await expect(createInfomaniakClient('t', f).createRedirection('42', 'praesident', ['a@x.ch'])).rejects.toMatchObject({ unknownOutcome: true, retryable: true });
  });

  it('a failed read-back after an accepted create has an unknown outcome', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(201, { result: 'success', data: true }))
      .mockResolvedValueOnce(json(503, { result: 'error' }));
    await expect(createInfomaniakClient('t', f).createRedirection('42', 'praesident', ['a@x.ch'])).rejects.toMatchObject({ unknownOutcome: true, status: 503 });
  });

  it('a 5xx on the create POST has an unknown outcome (it may have been applied)', async () => {
    const f = vi.fn().mockResolvedValueOnce(json(503, { result: 'error' }));
    await expect(createInfomaniakClient('t', f).createRedirection('42', 'praesident', ['a@x.ch'])).rejects.toMatchObject({ unknownOutcome: true, retryable: true, status: 503 });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a network failure or timeout on the create POST has an unknown outcome and carries no provider text', async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed for anna@x.ch'));
    const err = await createInfomaniakClient('t', f).createRedirection('42', 'praesident', ['a@x.ch']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InfomaniakError);
    expect(err).toMatchObject({ unknownOutcome: true, retryable: true });
    expect((err as Error).message).not.toContain('anna@x.ch');
  });

  it('a 4xx on the create POST stays a known outcome, a conflict included', async () => {
    const f1 = vi.fn().mockResolvedValueOnce(json(400, { result: 'error' }));
    await expect(createInfomaniakClient('t', f1).createRedirection('42', 'p', ['a@x.ch'])).rejects.toMatchObject({ unknownOutcome: false });
    const f2 = vi.fn().mockResolvedValueOnce(json(409, { result: 'error' }));
    await expect(createInfomaniakClient('t', f2).createRedirection('42', 'p', ['a@x.ch'])).rejects.toMatchObject({ unknownOutcome: false, conflict: true });
  });

  it('a rate-limited create POST (429) has a known outcome', async () => {
    const f = vi.fn().mockResolvedValueOnce(json(429, { result: 'error' }));
    await expect(createInfomaniakClient('t', f).createRedirection('42', 'praesident', ['a@x.ch'])).rejects.toMatchObject({ unknownOutcome: false, retryable: true });
    expect(f).toHaveBeenCalledTimes(1);
  });
});
