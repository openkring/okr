import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { severityOf, TRIGGER_RULE_SCORES } from '@okr/security-event-util';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: async () => ({ country: '', asn: 0, asnOrg: '' }),
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

import { massMailingIdOf, recordMassMailing, uniqueRecipientCount } from './mailing-check';
import type { MassMailingInput } from './mailing-check';

const NOW = new Date('2026-12-14T10:15:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
let db: FakeFirestore;

const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * DAY).toISOString();

const mailing = (over: Partial<MassMailingInput> = {}): MassMailingInput => ({
  uid: 'u1', tenantId: 'scs', recipients: 60, channel: 'mailing', ip: '1.2.3.4', userAgent: 'ua', functionName: 'sendMailing',
  key: 'm1', ...over,
});

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', roles: { memberAdmin: true } });
});

describe('uniqueRecipientCount', () => {
  it('counts each address once across to, cc and bcc, trimmed and case-insensitive', () => {
    expect(uniqueRecipientCount(['A@x.ch', ' b@x.ch'], ['a@X.ch'], ['c@x.ch', 'B@x.ch '])).toBe(3);
  });

  it('reads a string, a comma-separated string, a list and personal entries; ignores anything else', () => {
    expect(uniqueRecipientCount('a@x.ch', 'b@x.ch, c@x.ch;d@x.ch', ['e@x.ch,f@x.ch'], [{ to: 'G@x.ch' }, { to: 'g@x.ch' }], 42, undefined, null)).toBe(7);
    expect(uniqueRecipientCount('Club <A@x.ch>', ['a@x.ch'])).toBe(1);
    expect(uniqueRecipientCount('', [' ', ''], [])).toBe(0);
  });
});

describe('recordMassMailing', () => {
  it('49 recipients record nothing', async () => {
    await recordMassMailing(mailing({ recipients: 49 }));
    expect(activities()).toHaveLength(0);
    expect(raised()).toHaveLength(0);
  });

  it('the first mailing to 60 recipients raises firstMassMailing (info), with the count and channel only', async () => {
    await recordMassMailing(mailing());
    const [a] = activities();
    expect(a).toMatchObject({ type: 'massMailing', uid: 'u1', tenants: ['scs'], functionName: 'sendMailing', target: 'm1' });
    expect(a.details).toEqual({ channel: 'mailing', count: '60', key: 'm1' });
    expect(raised()).toHaveLength(1);
    const [e] = raised();
    expect(e).toMatchObject({ type: 'massMailing', subject: 'u1', rules: ['firstMassMailing'], score: TRIGGER_RULE_SCORES.firstMassMailing });
    expect(severityOf(e.score)).toBe('info');
    expect(e.fields?.details).toMatchObject({ channel: 'mailing', count: '60' });
  });

  it('a mailing to 60 after a takeover event raises mailAfterSuspicious', async () => {
    db.seed(`${SecurityEventCollection}/e1`, {
      uid: 'u1', type: 'signInForeign', severity: 'medium', status: 'open', createdAt: zurichStoreDateTime(new Date(NOW.getTime() - 60 * 60 * 1000)),
    });
    db.seed(`${SecurityActivityCollection}/old`, { tenants: ['scs'], uid: 'u1', type: 'massMailing', at: daysAgo(10), details: {} });
    await recordMassMailing(mailing());
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'massMailing', rules: ['mailAfterSuspicious'], score: TRIGGER_RULE_SCORES.mailAfterSuspicious });
  });

  it('a mass mailing within 90 days before: recorded, nothing raised', async () => {
    db.seed(`${SecurityActivityCollection}/old`, { tenants: ['scs'], uid: 'u1', type: 'massMailing', at: daysAgo(30), details: {} });
    await recordMassMailing(mailing());
    expect(activities()).toHaveLength(2);
    expect(raised()).toHaveLength(0);
  });

  it('a mass mailing older than 90 days does not count', async () => {
    db.seed(`${SecurityActivityCollection}/old`, { tenants: ['scs'], uid: 'u1', type: 'massMailing', at: daysAgo(91), details: {} });
    await recordMassMailing(mailing());
    expect(raised()[0]?.rules).toEqual(['firstMassMailing']);
  });

  it('a retried call with the same key records and raises once', async () => {
    await recordMassMailing(mailing());
    await recordMassMailing(mailing());
    expect(db.ids(SecurityActivityCollection)).toEqual([massMailingIdOf('mailing', 'm1')]);
    expect(raised()).toHaveLength(1);
  });

  it('without a uid nothing is recorded', async () => {
    await recordMassMailing(mailing({ uid: '' }));
    expect(activities()).toHaveLength(0);
  });

  it('never throws', async () => {
    dbRef.current = undefined;
    await expect(recordMassMailing(mailing())).resolves.toBeUndefined();
  });
});
