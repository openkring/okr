import { beforeEach, describe, expect, it, vi } from 'vitest';

// The trigger around the bridge (spec 1.241 §7, §9): what it writes, and that its own write ends there.

type Doc = Record<string, unknown>;

const fx = vi.hoisted(() => ({
  current: undefined as Record<string, unknown> | undefined,
  transactions: 0,
  failTransaction: false,
  updates: [] as unknown[][],
  setBadgePart: vi.fn(),
  setBadgePartForPerson: vi.fn(),
  countOpenTasks: vi.fn(),
  countOpenInvitations: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: fx.warn, error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_options: unknown, handler: unknown) => handler }));
vi.mock('firebase-admin/firestore', () => {
  class FieldPath {
    public readonly names: string[];
    public constructor(...names: string[]) { this.names = names; }
  }
  return {
    FieldPath,
    getFirestore: () => ({
      doc: (path: string) => ({ path, get: async () => ({ data: () => fx.current }) }),
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        fx.transactions += 1;
        if (fx.failTransaction) throw new Error('unavailable');
        return fn({
          get: async () => ({ exists: fx.current !== undefined, data: () => fx.current }),
          update: (_ref: unknown, ...args: unknown[]) => {
            fx.updates.push(args);
            const next = { ...fx.current } as Record<string, unknown>;
            for (let i = 0; i < args.length; i += 2) {
              const [field, source] = (args[i] as FieldPath).names;
              next[field] = source ? { ...(next[field] as object), [source]: args[i + 1] } : args[i + 1];
            }
            fx.current = next;
          },
        });
      },
    }),
  };
});
vi.mock('../badge/ledger', () => ({ setBadgePart: fx.setBadgePart }));
vi.mock('../badge/person-part', () => ({ setBadgePartForPerson: fx.setBadgePartForPerson }));
vi.mock('../task/open-task-count', () => ({ countOpenTasks: fx.countOpenTasks }));
vi.mock('../calendar/invitation-count', () => ({ countOpenInvitations: fx.countOpenInvitations }));

import { legacyNotifications } from '@okr/shared-util-core';
import { onUserNotificationsWritten } from './on-user-notifications-written';

const base: Doc = {
  tenants: ['scs', 'kring'], personKey: 'p1', newsDelivery: ['email', 'chat'], invoiceDelivery: ['email', 'chat'],
  notifications: legacyNotifications({}),
};
const choose = (over: Doc): Doc => ({ ...base, notifications: { ...(base['notifications'] as object), ...over } });
const snap = (data: Doc | undefined) => ({ exists: data !== undefined, data: () => data });

async function written(before: Doc | undefined, after: Doc | undefined): Promise<void> {
  const handler = onUserNotificationsWritten as unknown as (event: unknown) => Promise<void>;
  await handler({ params: { uid: 'u1' }, data: { before: snap(before), after: snap(after) } });
}

beforeEach(() => {
  fx.current = undefined;
  fx.transactions = 0;
  fx.failTransaction = false;
  fx.updates.length = 0;
  fx.warn.mockReset();
  for (const mock of [fx.setBadgePart, fx.setBadgePartForPerson]) mock.mockReset().mockResolvedValue(undefined);
});

describe('onUserNotificationsWritten', () => {
  it('does nothing on create, delete and unrelated changes', async () => {
    fx.current = base;
    await written(undefined, base);
    await written(base, undefined);
    await written(base, { ...base, showHelpers: false });
    expect(fx.transactions).toBe(0);
    expect(fx.setBadgePartForPerson).not.toHaveBeenCalled();
    expect(fx.setBadgePart).not.toHaveBeenCalled();
  });

  it('bridges an old app, and its own write ends there with one badge recompute', async () => {
    const after = { ...base, newsDelivery: ['email'] };
    fx.current = after;
    await written(base, after);
    expect(fx.updates).toHaveLength(1);
    expect(fx.current?.['notifications']).toMatchObject({ news: ['email'], invitation: ['email'], chat: ['email', 'chat'], task: ['chat'] });
    // the map still said in-app when the old field changed: the switch moves with the bridge's write
    expect(fx.setBadgePartForPerson).not.toHaveBeenCalled();

    await written(after, fx.current);
    expect(fx.transactions).toBe(1);
    expect(fx.updates).toHaveLength(1);
    expect(fx.setBadgePartForPerson.mock.calls.map((c) => c.slice(0, 3))).toEqual([['p1', 'scs', 'invitations']]);
  });

  it('copies a new choice to the old field only', async () => {
    const after = choose({ news: ['email'] });
    fx.current = after;
    await written(base, after);
    expect(fx.current).toEqual({ ...after, newsDelivery: ['email'] });
  });

  it('does not bring back a deleted account', async () => {
    await written(base, choose({ news: ['email'] }));
    expect(fx.updates).toEqual([]);
    expect(fx.warn).not.toHaveBeenCalled();
  });

  it('recomputes tasks with the count of the first tenant', async () => {
    await written(base, choose({ task: [] }));
    expect(fx.transactions).toBe(0);
    const [person, tenant, part, count] = fx.setBadgePartForPerson.mock.calls[0];
    expect([person, tenant, part]).toEqual(['p1', 'scs', 'tasks']);
    await (count as () => Promise<number>)();
    expect(fx.countOpenTasks).toHaveBeenCalledWith('scs', 'p1');
  });

  it('chat off empties the chat part, chat on leaves it to the app', async () => {
    fx.current = choose({ chat: [] });
    await written(base, fx.current);
    expect(fx.setBadgePart.mock.calls).toEqual([['u1', 'chat', 0]]);
    await written(choose({ chat: [] }), base);
    expect(fx.setBadgePart).toHaveBeenCalledTimes(1);
  });

  it('keeps the chat part when chat is on again or the account is gone', async () => {
    fx.current = base;
    await written(base, choose({ chat: [] }));
    fx.current = undefined;
    await written(base, choose({ chat: [] }));
    expect(fx.setBadgePart).not.toHaveBeenCalled();
    expect(fx.warn).not.toHaveBeenCalled();
  });

  it('one failing step does not stop the others', async () => {
    fx.failTransaction = true;
    fx.setBadgePartForPerson.mockRejectedValue(new Error('unavailable'));
    fx.current = choose({ news: ['email'], task: [], invitation: [], chat: [] });
    await written(base, fx.current);
    expect(fx.setBadgePartForPerson).toHaveBeenCalledTimes(2);
    expect(fx.setBadgePart).toHaveBeenCalledWith('u1', 'chat', 0);
    expect(fx.warn).toHaveBeenCalledTimes(3);
  });
});
