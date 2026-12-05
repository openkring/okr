import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { isMondayInZurich, runUhuDigest } from './digest';

const NOW = new Date('2026-12-07T06:00:00Z'); // Monday 07:00 Zurich

type Doc = Record<string, unknown>;
interface Fixture { library: Record<string, Doc>; follows: Record<string, Doc>; users: Record<string, Doc>; configs: Record<string, Doc> }
const reads: string[] = [];

function fakeDb(f: Fixture) {
  const snap = (rec: Record<string, Doc>) => ({ docs: Object.entries(rec).map(([id, d]) => ({ id, data: () => d })), size: Object.keys(rec).length });
  return {
    collection: (name: string) => {
      reads.push(name);
      if (name === 'uhu-library') {
        const q = { where: () => q, orderBy: () => q, get: async () => snap(f.library) };
        return q;
      }
      if (name === 'uhu-follows') return { get: async () => snap(f.follows) };
      if (name === 'users') {
        return { where: (_f: string, _o: string, personKey: string) => ({ limit: () => ({ get: async () => snap(Object.fromEntries(Object.entries(f.users).filter(([, u]) => u['personKey'] === personKey))) }) }) };
      }
      if (name === 'app-config') return { doc: (id: string) => ({ get: async () => ({ data: () => f.configs[id] }) }) };
      throw new Error(`unexpected ${name}`);
    },
  };
}

const entry = (over: Doc = {}): Doc => ({ tenants: ['uhu'], state: 'published', isArchived: false, topicKeys: ['t1'], authorPersonKey: 'author', title: 'A', publishedAt: '20261203100000', ...over });
let fx: Fixture;
beforeEach(() => {
  reads.length = 0;
  fx = {
    library: { e1: entry() },
    follows: { p1: { tenants: ['uhu'], topicKeys: ['t1'] } },
    users: { u1: { personKey: 'p1', tenants: ['p13'] } },
    configs: { p13: { enabledFeatures: ['uhu'] } },
  };
  vi.mocked(getFirestore).mockReturnValue(fakeDb(fx) as never);
  vi.mocked(pushToPersons).mockReset();
  vi.mocked(pushToPersons).mockResolvedValue({ recipients: 1, sent: 1, failed: 0 });
});

describe('isMondayInZurich', () => {
  it('is true at 07:00 on a Monday in winter and summer, false on Sunday night', () => {
    expect(isMondayInZurich(new Date('2026-12-07T06:00:00Z'))).toBe(true);
    expect(isMondayInZurich(new Date('2026-06-01T05:00:00Z'))).toBe(true);
    expect(isMondayInZurich(new Date('2026-12-06T22:30:00Z'))).toBe(false);
  });
});

describe('runUhuDigest', () => {
  it('sends nothing without new entries', async () => {
    fx.library = {};
    expect(await runUhuDigest(NOW)).toEqual({ followers: 0, pushed: 0 });
    expect(reads).not.toContain('uhu-follows');
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  it('pushes once per follower with the exact message', async () => {
    fx.library = { e1: entry({ title: 'A' }), e2: entry({ title: 'B', publishedAt: '20261204100000' }), e3: entry({ title: 'C' }), e4: entry({ title: 'D' }) };
    expect(await runUhuDigest(NOW)).toEqual({ followers: 1, pushed: 1 });
    expect(pushToPersons).toHaveBeenCalledTimes(1);
    const [keys, payload] = vi.mocked(pushToPersons).mock.calls[0];
    expect(keys).toEqual(['p1']);
    expect(payload).toMatchObject({ type: 'uhu', tenantId: 'p13', title: 'Neu in der UHU-Bibliothek', url: '/private/uhu/library' });
    expect(payload.body).toBe('4 neue Beiträge in Themen, denen du folgst: «B», «A», «C» und weitere');
  });

  it("does not count the follower's own entry", async () => {
    fx.library = { e1: entry({ authorPersonKey: 'p1' }) };
    expect(await runUhuDigest(NOW)).toEqual({ followers: 1, pushed: 0 });
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  it('skips a club with UHU off', async () => {
    fx.configs['p13'] = { enabledFeatures: ['tasks'] };
    expect(await runUhuDigest(NOW)).toMatchObject({ pushed: 0 });
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  it('skips a follower without a home tenant', async () => {
    fx.users = {};
    expect(await runUhuDigest(NOW)).toMatchObject({ pushed: 0 });
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  it('survives malformed topicKeys', async () => {
    fx.follows = {
      bad1: { topicKeys: 'oops' }, bad2: { topicKeys: [1, null, {}] }, bad3: {}, p1: { topicKeys: [7, 't1'] },
    };
    expect(await runUhuDigest(NOW)).toEqual({ followers: 4, pushed: 1 });
    expect(vi.mocked(pushToPersons).mock.calls[0][0]).toEqual(['p1']);
  });

  it('a failed push does not stop the others', async () => {
    fx.follows = { p1: { topicKeys: ['t1'] }, p2: { topicKeys: ['t1'] } };
    fx.users['u2'] = { personKey: 'p2', tenants: ['p13'] };
    vi.mocked(pushToPersons).mockRejectedValueOnce(new Error('fcm down'));
    expect(await runUhuDigest(NOW)).toEqual({ followers: 2, pushed: 1 });
    expect(pushToPersons).toHaveBeenCalledTimes(2);
  });
});
