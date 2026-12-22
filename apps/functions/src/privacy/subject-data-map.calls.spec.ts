import { describe, expect, it, vi } from 'vitest';
import { CallCollection } from '@okr/shared-models';
import { SUBJECT_DATA_MAP } from './subject-data-map';
import { NON_PERSONAL_COLLECTIONS } from './audit/allowlist';
import { anonymizePatch } from './erasure-execute';

// Video calls (spec 1.187 §12 R6): export by participantKeys, erasure takes the subject out of the call.
vi.mock('firebase-admin/firestore', () => {
  class Q {
    constructor(public name: string, public preds: unknown[][] = []) {}
    where(...a: unknown[]) { return new Q(this.name, [...this.preds, a]); }
    async get() { return { docs: [] }; }
  }
  return {
    getFirestore: () => ({ collection: (n: string) => new Q(n), collectionGroup: (n: string) => new Q(n) }),
    FieldPath: { documentId: () => '__name__' },
    FieldValue: { delete: () => ({ t: 'delete' }) },
    Filter: { where: () => ({}), or: () => ({}), and: () => ({}) },
  };
});

const T = '2026-12-01T10:00:00.000Z';
const ctx = (personKey: string) => ({ uid: 'U', personKey, parentKey: `person.${personKey}`, tenantId: 'scs', email: 'a@b.ch' });
const row = () => {
  const e = SUBJECT_DATA_MAP.find((x) => x.collection === CallCollection);
  if (!e) throw new Error('no calls row');
  return e;
};

/** A caught-up call: A rang B and C, B accepted and rang D, C missed, D still rings. */
function callData(): Record<string, unknown> {
  return {
    tenants: ['scs'],
    callerKey: 'pA',
    callerName: 'Anna Alder',
    state: 'active',
    invitees: {
      pA: { state: 'accepted', name: 'Anna Alder', invitedBy: 'pA', invitedAt: T, answeredAt: T },
      pB: { state: 'accepted', name: 'Beat Brunner', invitedBy: 'pA', invitedAt: T, answeredAt: T },
      pC: { state: 'missed', name: 'Carla Christen', invitedBy: 'pA', invitedAt: T },
      pD: { state: 'ringing', name: 'Dario Dietrich', invitedBy: 'pB', invitedAt: T },
    },
    ringingKeys: ['pD'],
    participantKeys: ['pA', 'pB', 'pC', 'pD', 'pE'],
    createdAt: T,
    endedAt: '',
  };
}
const erase = (personKey: string, data = callData()) => {
  const doc = { id: 'call1', get: (f: string) => data[f], data: () => data } as never;
  return anonymizePatch(row(), doc, ctx(personKey), 'Gelöschtes Mitglied #ab12cd34', '20261222120000');
};

describe('calls row (spec 1.187 R6)', () => {
  it('finds the calls the person took part in, keeps them in the tenant, exports them in full', () => {
    const e = row();
    const q = e.find(ctx('pB')) as unknown as { name: string; preds: unknown[][] };
    expect(q.name).toBe('calls');
    expect(q.preds).toEqual([['participantKeys', 'array-contains', 'pB']]);
    expect(e.tenantScope).toBe('tenantsArray');
    expect(e.onExport).toBe('full');
    expect(e.onErasure).toBe('anonymize');
    expect(NON_PERSONAL_COLLECTIONS.has(CallCollection)).toBe(false);
  });

  it('takes an invitee out of the call and keeps everyone else', () => {
    const patch = erase('pC');
    expect(patch['participantKeys']).toEqual(['pA', 'pB', 'pD', 'pE']);
    expect(patch).not.toHaveProperty('ringingKeys');
    const invitees = patch['invitees'] as Record<string, unknown>;
    expect(Object.keys(invitees)).toEqual(['pA', 'pB', 'pD']);
    expect(invitees['pB']).toEqual((callData()['invitees'] as Record<string, unknown>)['pB']);
    expect(patch).not.toHaveProperty('callerKey');
    expect(patch).not.toHaveProperty('callerName');
  });

  it('clears the subject as inviter of someone else, and takes a ringing subject out of ringingKeys', () => {
    const byB = erase('pB');
    const invitees = byB['invitees'] as Record<string, Record<string, unknown>>;
    expect(invitees['pB']).toBeUndefined();
    expect(invitees['pD']).toEqual({ state: 'ringing', name: 'Dario Dietrich', invitedBy: '', invitedAt: T });
    expect(invitees['pC']['invitedBy']).toBe('pA');

    const ringing = erase('pD');
    expect(ringing['ringingKeys']).toEqual([]);
  });

  it('clears the caller key and name when the subject started the call', () => {
    const patch = erase('pA');
    expect(patch).toMatchObject({ callerKey: '', callerName: '' });
    const invitees = patch['invitees'] as Record<string, Record<string, unknown>>;
    expect(Object.keys(invitees)).toEqual(['pB', 'pC', 'pD']);
    expect(invitees['pB']['invitedBy']).toBe('');
    expect(invitees['pD']['invitedBy']).toBe('pB');
  });

  it('takes a big-chat member without an invitee entry out of participantKeys only', () => {
    const patch = erase('pE');
    expect(patch['participantKeys']).toEqual(['pA', 'pB', 'pC', 'pD']);
    expect(patch).not.toHaveProperty('invitees');
    expect(patch).not.toHaveProperty('callerKey');
  });

  it('writes nothing for a call the subject is not in', () => {
    expect(erase('pZ')).toEqual({ anonymizedAt: '20261222120000' });
  });
});
