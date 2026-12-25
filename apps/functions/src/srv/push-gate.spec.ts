import { beforeEach, describe, expect, it, vi } from 'vitest';

// The one gate of 1.241: pushToPersons drops the accounts whose in-app channel is off for the payload's
// source. Own file: the Firestore and Messaging mocks would leak into push.spec.ts.

const fx = vi.hoisted(() => ({
  users: {} as Record<string, Record<string, unknown>>,
  sendEach: vi.fn(),
}));

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../badge/ledger', () => ({ readBadgeSums: async () => new Map<string, number | undefined>() }));
vi.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ sendEach: fx.sendEach }) }));
vi.mock('firebase-admin/firestore', () => {
  const db = {
    collection: (name: string) => ({
      where: (_field: string, _op: string, personKey: string) => ({
        get: async () => {
          if (personKey === 'unreadable') throw new Error('unavailable');
          return { docs: Object.entries(fx.users).filter(([, u]) => u['personKey'] === personKey).map(([id, u]) => ({ id, data: () => u })) };
        },
      }),
      doc: (id: string) => ({
        get: async () => ({ data: () => (name === 'app-config' ? { appName: 'SCS' } : undefined) }),
        collection: () => ({
          get: async () => ({ docs: [{ id: `d-${id}`, data: () => ({ token: `tok-${id}`, platform: 'web' }) }] }),
        }),
      }),
    }),
  };
  return { getFirestore: () => db };
});

import { logger } from 'firebase-functions/v2';
import { collectTokens, pushToPersons } from './push';

const user = (personKey: string, fields: Record<string, unknown> = {}) => ({ personKey, tenants: ['scs'], ...fields });
const tokensOf = () => fx.sendEach.mock.calls.flatMap((c) => (c[0] as { token: string }[]).map((m) => m.token)).sort();

describe('pushToPersons gate', () => {
  beforeEach(() => {
    vi.mocked(logger.warn).mockClear();
    fx.sendEach.mockReset().mockImplementation(async (messages: unknown[]) => ({
      successCount: messages.length, failureCount: 0, responses: messages.map(() => ({ success: true })),
    }));
  });

  it('sends only to the accounts that take the source', async () => {
    fx.users = {
      off: user('p1', { notifications: { task: [] } }),
      odd: user('p2', { notifications: { task: 'odd' } }),
      none: user('p3'),
    };

    await pushToPersons(['p1', 'p2', 'p3'], { source: 'task', type: 'task', tenantId: 'scs', title: 'T', body: 'B', url: '/x' }, 'test');

    expect(tokensOf()).toEqual(['tok-none', 'tok-odd']);
  });

  it('reads the old newsDelivery field while there are no settings', async () => {
    fx.users = { a: user('p1', { newsDelivery: ['email'] }) };
    expect(await collectTokens(['p1'], 'scs', 'event')).toEqual([]);
    expect(await collectTokens(['p1'], 'scs', 'security')).toHaveLength(1);
  });

  it('loses only the person whose accounts cannot be read, not the whole send', async () => {
    fx.users = { a: user('p1') };
    await pushToPersons(['unreadable', 'p1'], { source: 'task', type: 'task', tenantId: 'scs', title: 'T', body: 'B', url: '/x' }, 'test');
    expect(tokensOf()).toEqual(['tok-a']);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('judges each account of one person by its own settings', async () => {
    fx.users = { a: user('p1', { notifications: { task: [] } }), b: user('p1') };
    expect((await collectTokens(['p1'], 'scs', 'task')).map((e) => e.uid)).toEqual(['b']);
  });
});
