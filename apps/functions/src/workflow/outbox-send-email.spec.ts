// The sender of a queued mail: the tenant's own unless the payload names one of the tenant's mail domain.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn(async (_provider: string, _options: Record<string, unknown>) => undefined));
vi.mock('../auth/email-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth/email-transport')>()), sendEmailViaProvider: send,
}));
vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { serverTimestamp: () => 'ts' },
  getFirestore: () => ({
    collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ appName: 'Firma', appDomain: 'app.a.com', emailDomain: 'a.com' }) }) }) }),
  }),
}));

import { dispatch } from './outbox';

const mail = (extra: Record<string, string> = {}) => dispatch({
  tenants: ['t'], kind: 'sendEmail', ruleKey: 'journal:j1', day: '20261231',
  payload: { to: 'guest@b.ch', subject: 's', body: 'b', template: '', ...extra },
});
const sent = () => send.mock.calls[0][1];

beforeEach(() => send.mockClear());

describe('dispatch sendEmail: the sender', () => {
  it('is the tenant\'s own, without a reply address, when the payload names none', async () => {
    await mail();
    expect(sent()['from']).toBe('"Firma" <app@a.com>');
    expect(sent()).not.toHaveProperty('replyTo');
  });

  it('is the payload\'s when it is of the tenant\'s mail domain; replies may go anywhere', async () => {
    await mail({ from: '"Antarktis 2027" <pinguin@a.com>', replyTo: 'pinguin@a.ch' });
    expect(sent()).toMatchObject({ from: '"Antarktis 2027" <pinguin@a.com>', replyTo: 'pinguin@a.ch' });
  });

  it('falls back for a foreign domain, and drops a reply address that is not one plain address', async () => {
    await mail({ from: '"X" <x@evil.org>', replyTo: 'a@a.ch, b@b.ch' });
    expect(sent()['from']).toBe('"Firma" <app@a.com>');
    expect(sent()).not.toHaveProperty('replyTo');
  });
});
