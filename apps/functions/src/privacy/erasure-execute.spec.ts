import { FieldValue } from 'firebase-admin/firestore';
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { SUBJECT_DATA_MAP } from './subject-data-map';
import {
  anonymizePatch, arrayItemsPatch, executeErasure, pseudonymFor,
} from './erasure-execute';
import type { ErasureOps } from './erasure-execute';
import type { ErasurePreview } from './erasure-preview';
import type { SubjectCtx, SubjectDataEntry } from './types';

const SALT = 'test-salt-0123456789';
const ctx: SubjectCtx = { uid: 'u1', personKey: 'p1', parentKey: 'person.p1', tenantId: 'scs', email: 'a@b.ch' };

function mapRow(collection: string): SubjectDataEntry {
  const e = SUBJECT_DATA_MAP.find((x) => x.collection === collection);
  if (!e) throw new Error(`no row for ${collection}`);
  return e;
}

/** A DocumentSnapshot stand-in with dotted `get()` and a mutable `tenants` array. */
function snap(id: string, data: Record<string, unknown>): DocumentSnapshot {
  return {
    id,
    data: () => data,
    get: (path: string) => path.split('.')
      .reduce<unknown>((acc, k) => (acc == null ? undefined : (acc as Record<string, unknown>)[k]), data),
  } as unknown as DocumentSnapshot;
}

describe('pseudonymFor', () => {
  it('is stable for the same tenant and person', () => {
    expect(pseudonymFor('scs', 'p1', SALT)).toBe(pseudonymFor('scs', 'p1', SALT));
  });

  it('differs across tenants for the same person (no cross-tenant relinking)', () => {
    expect(pseudonymFor('scs', 'p1', SALT)).not.toBe(pseudonymFor('p13', 'p1', SALT));
  });

  it('differs across persons in the same tenant', () => {
    expect(pseudonymFor('scs', 'p1', SALT)).not.toBe(pseudonymFor('scs', 'p2', SALT));
  });

  it('is human-readable in German', () => {
    expect(pseudonymFor('scs', 'p1', SALT)).toMatch(/^Gelöschtes Mitglied #[0-9a-f]{8}$/);
  });

  // Without the salt the person-key space is small enough to enumerate, so the "hash"
  // reverses to a person key in seconds. A silent fallback to '' would produce exactly
  // that while looking like it worked.
  it('mixes the salt in, and refuses to run without one', () => {
    expect(pseudonymFor('scs', 'p1', 'salt-a')).not.toBe(pseudonymFor('scs', 'p1', 'salt-b'));
    expect(() => pseudonymFor('scs', 'p1', '')).toThrow(/ERASURE_SALT/);
  });
});

describe('anonymizePatch — the login of whoever did something', () => {
  const row = { collection: 'x', onErasure: 'anonymize', anonymizeFields: ['signing.startedBy=uid'] } as unknown as SubjectDataEntry;
  const patch = (startedBy: unknown, uid?: string) =>
    anonymizePatch(row, snap('d1', { signing: { esignId: 'e1', startedBy } }), { tenantId: 'scs', personKey: 'p1', uid } as SubjectCtx, 'x', '20260729');
  it('is cleared when it is the one of the subject, and the rest of the group stays', () => {
    expect(patch('u1', 'u1')).toEqual({ 'signing.startedBy': '', anonymizedAt: '20260729' });
  });
  it.each([['u2', 'u1'], ['p1', 'u1'], ['', ''], [undefined, undefined]])('stays otherwise (%s, %s)', (startedBy, uid) => {
    expect(patch(startedBy, uid)).toEqual({ anonymizedAt: '20260729' });
  });
});

describe('anonymizePatch — course rows (spec 1.132)', () => {
  const pseudo = 'Gelöschtes Mitglied #x';
  const avatar = (key: string, name1: string, name2: string) =>
    ({ key, name1, name2, label: `${name1} ${name2}`, type: 'user', subType: 'member', modelType: 'person' });

  it('calevents deletes only the subject entry by field path and never rewrites the map', () => {
    const e = mapRow('calevents');
    const doc = snap('c1', {
      attendance: {
        p1: { person: { key: 'p1' }, presence: 'present', by: 'p2' },
        p2: { person: { key: 'p2' }, presence: 'absent', by: 'p2' },
      },
    });
    const p = anonymizePatch(e, doc, ctx, pseudo, '20260729');
    expect(p['attendance.p1']).toBe(FieldValue.delete());
    expect(p['attendance']).toBeUndefined();
    expect(Object.keys(p).filter((k) => k.startsWith('attendance'))).toEqual(['attendance.p1']);
  });

  it('calevents falls back to the whole map when the subject entry sits under a non-plain key', () => {
    const doc = snap('c1', {
      attendance: {
        'a.b': { person: { key: 'p1' }, presence: 'present' },
        p2: { person: { key: 'p2' }, presence: 'absent', by: 'p2' },
        'x y': { person: { key: 'p3' }, presence: 'present', by: 'p3' },
      },
    });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendance']).toEqual({
      p2: { person: { key: 'p2' }, presence: 'absent', by: 'p2' },
      'x y': { person: { key: 'p3' }, presence: 'present', by: 'p3' },
    });
    // never a mix of the whole map and field paths under it
    expect(Object.keys(p).filter((k) => k.startsWith('attendance.'))).toEqual([]);
  });

  it('calevents clears `by` on another entry under a non-plain key (whole map, other fields kept)', () => {
    const doc = snap('c1', {
      attendance: {
        'q`z': { person: { key: 'p2' }, presence: 'present', by: 'p1' },
        p3: { person: { key: 'p3' }, presence: 'absent', by: 'p9' },
      },
    });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendance']).toEqual({
      'q`z': { person: { key: 'p2' }, presence: 'present', by: '' },
      p3: { person: { key: 'p3' }, presence: 'absent', by: 'p9' },
    });
  });

  it('calevents keeps per-entry patches when only UNTOUCHED entries have odd keys', () => {
    const doc = snap('c1', {
      attendance: { p1: { person: { key: 'p1' } }, 'a.b': { person: { key: 'p4' }, by: 'p4' } },
    });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendance.p1']).toBe(FieldValue.delete());
    expect(p['attendance']).toBeUndefined();
  });

  it('calevents also deletes a legacy entry keyed differently whose person is the subject', () => {
    const doc = snap('c1', { attendance: { legacy: { person: { key: 'p1' } }, p2: { person: { key: 'p2' } } } });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendance.legacy']).toBe(FieldValue.delete());
    expect(p['attendance.p2']).toBeUndefined();
  });

  it('calevents clears `by` on other people\'s entries the subject wrote, by field path', () => {
    const doc = snap('c1', {
      attendance: {
        p2: { person: { key: 'p2' }, presence: 'present', by: 'p1' },
        p3: { person: { key: 'p3' }, presence: 'present', by: 'p9' },
      },
    });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendance.p2.by']).toBe('');
    expect(p['attendance.p3.by']).toBeUndefined();
    expect(p['attendance']).toBeUndefined();
  });

  it('calevents clears EVERY identity field of the subject as confirmer, not only the name', () => {
    const doc = snap('c1', { attendance: {}, attendanceConfirmedBy: avatar('p1', 'Ann', 'Muster') });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendanceConfirmedBy.key']).toBe('');
    expect(p['attendanceConfirmedBy.name1']).toBe('');
    expect(p['attendanceConfirmedBy.name2']).toBe(pseudo);
    expect(p['attendanceConfirmedBy.label']).toBe('');
    expect(p['attendanceConfirmedBy.type']).toBe('');
    expect(p['attendanceConfirmedBy.subType']).toBe('');
  });

  // spec 1.180: the grantee who signed somebody else up under a Vollmacht leaves `actedByKey`
  it('calevents clears the subject\'s actedByKey on other attendees and keeps their entries', () => {
    const doc = snap('c1', {
      attendees: [
        { person: { key: 'p2' }, state: 'accepted', actedByKey: 'p1' },
        { person: { key: 'p3' }, state: 'accepted', actedByKey: 'p9' },
        { person: { key: 'p4' }, state: 'declined' },
      ],
    });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendees']).toEqual([
      { person: { key: 'p2' }, state: 'accepted', actedByKey: '' },
      { person: { key: 'p3' }, state: 'accepted', actedByKey: 'p9' },
      { person: { key: 'p4' }, state: 'declined' },
    ]);
  });

  it('calevents drops the subject\'s own entry AND clears their stamp on another in one patch', () => {
    const doc = snap('c1', {
      attendees: [
        { person: { key: 'p1' }, state: 'accepted' },
        { person: { key: 'p2' }, state: 'accepted', actedByKey: 'p1' },
      ],
    });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendees']).toEqual([{ person: { key: 'p2' }, state: 'accepted', actedByKey: '' }]);
  });

  it('calevents writes no attendees patch when the subject stamped nobody', () => {
    const doc = snap('c1', { attendees: [{ person: { key: 'p2' }, state: 'accepted', actedByKey: 'p9' }] });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(p['attendees']).toBeUndefined();
  });

  it('calevents leaves a confirmer who is somebody else untouched', () => {
    const doc = snap('c1', { attendance: { p1: { person: { key: 'p1' } } }, attendanceConfirmedBy: avatar('p2', 'Bea', 'Probst') });
    const p = anonymizePatch(mapRow('calevents'), doc, ctx, pseudo, '20260729');
    expect(Object.keys(p).some((k) => k.startsWith('attendanceConfirmedBy'))).toBe(false);
  });

  it('courses removes the subject from the arrays and the key mirrors, keeps the others', () => {
    const e = mapRow('courses');
    const doc = snap('k1', {
      trainers: [{ key: 'p1' }, { key: 'p2' }],
      responsiblePersons: [{ key: 'p1' }],
      trainerKeys: ['p1', 'p2'],
      responsibleKeys: ['p1'],
    });
    const p = anonymizePatch(e, doc, ctx, pseudo, '20260729');
    expect(p['trainers']).toEqual([{ key: 'p2' }]);
    expect(p['responsiblePersons']).toEqual([]);
    expect(p['trainerKeys']).toEqual(['p2']);
    expect(p['responsibleKeys']).toEqual([]);
  });

  it('courses rebuilds the search index so the erased trainer name does not survive in it', () => {
    const doc = snap('k1', {
      name: 'Kunstturnen', groupKey: 'g1', startDate: '20260901', endDate: '20261201',
      trainers: [avatar('p1', 'Ann', 'Muster'), avatar('p2', 'Bea', 'Probst')],
      index: 'g:g1 d:20260901-20261201 n:Kunstturnen t:Muster,Probst',
    });
    const p = anonymizePatch(mapRow('courses'), doc, ctx, pseudo, '20260729');
    expect(p['index']).toContain('Probst');
    expect(p['index']).not.toContain('Muster');
  });

  it('courses clears every identity field of the subject as lockedBy', () => {
    const doc = snap('k1', { trainers: [], lockedBy: avatar('p1', 'Ann', 'Muster'), index: 't:' });
    const p = anonymizePatch(mapRow('courses'), doc, ctx, pseudo, '20260729');
    expect(p['lockedBy.key']).toBe('');
    expect(p['lockedBy.name1']).toBe('');
    expect(p['lockedBy.name2']).toBe(pseudo);
    expect(p['lockedBy.label']).toBe('');
    expect(p['lockedBy.type']).toBe('');
    expect(p['lockedBy.subType']).toBe('');
  });

  it('courses/finance keeps the rate and pseudonymises only the subject, requestedBy fully cleared', () => {
    const e = mapRow('courses/finance');
    const doc = snap('settings', {
      eligible: [
        { person: avatar('p1', 'Ann', 'Muster'), rate: { amount: 500 } },
        { person: avatar('p2', 'Bea', 'Probst'), rate: { amount: 700 } },
      ],
      requestedBy: avatar('p1', 'Ann', 'Muster'),
    });
    const p = anonymizePatch(e, doc, ctx, pseudo, '20260729');
    const eligible = p['eligible'] as { person: { key: string; name2: string; label: string }; rate: { amount: number } }[];
    expect(eligible[0].person.key).toBe('');
    expect(eligible[0].person.name2).toBe(pseudo);
    expect(eligible[0].person.label).toBe('');
    expect(eligible[0].rate.amount).toBe(500);
    expect(eligible[1].person.key).toBe('p2');
    expect(p['requestedBy.label']).toBe('');
    expect(p['requestedBy.name2']).toBe(pseudo);
  });
});

describe('anonymizePatch', () => {
  const pseudonym = 'Gelöschtes Mitglied #abc12345';
  const entry = (over: Partial<SubjectDataEntry>): SubjectDataEntry => ({
    collection: 'x', dataClass: 'financial', tier: 'T3', onTenantExit: 'anonymize',
    tenantScope: 'tenantsArray', onExport: 'full', onErasure: 'anonymize',
    retention: { months: 120, legalBasis: 'GebüV' }, find: () => null as never, ...over,
  });

  it('puts the pseudonym in the display name and clears every other identity field', () => {
    const e = entry({ anonymizeFields: ['personKey', 'firstName', 'lastName'] });
    const p = anonymizePatch(e, snap('i1', { personKey: 'p1', firstName: 'Ann', lastName: 'Müller' }), ctx, pseudonym, '20260729');
    expect(p['lastName']).toBe(pseudonym);
    expect(p['firstName']).toBe('');
    expect(p['personKey']).toBe('');
  });

  it('nulls the key rather than pseudonymizing it — the link must break', () => {
    const e = entry({ anonymizeFields: ['counterparty.key', 'counterparty.name1', 'counterparty.name2'] });
    const doc = snap('b1', { counterparty: { key: 'p1', name1: 'Ann', name2: 'Müller' } });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['counterparty.key']).toBe('');
    expect(p['counterparty.name2']).toBe(pseudonym);
  });

  it('stamps anonymizedAt', () => {
    const e = entry({ anonymizeFields: ['personKey'] });
    expect(anonymizePatch(e, snap('i1', { personKey: 'p1' }), ctx, pseudonym, '20260729')['anonymizedAt'])
      .toBe('20260729');
  });

  it('touches nothing else — amounts and dates survive (D-P5-6)', () => {
    const e = entry({ anonymizeFields: ['personKey', 'firstName', 'lastName'] });
    const doc = snap('i1', { personKey: 'p1', firstName: 'Ann', lastName: 'Müller', amount: 120.5, date: '20260101' });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(Object.keys(p).sort()).toEqual(['anonymizedAt', 'firstName', 'lastName', 'personKey']);
  });

  // types.ts contract step 5: a document can carry a SECOND party. Overwriting the whole
  // row would anonymise a stranger who happens to share the document.
  it('leaves a second party on the same document alone', () => {
    const e = mapRow('tasks');   // author + assignee
    const doc = snap('t1', {
      author: { key: 'p1', name1: 'Ann', name2: 'Müller' },
      assignee: { key: 'p9', name1: 'Beat', name2: 'Zünd' },
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['author.key']).toBe('');
    expect(p['author.name2']).toBe(pseudonym);
    expect(Object.keys(p)).not.toContain('assignee.key');
    expect(Object.keys(p)).not.toContain('assignee.name2');
  });

  it('removes only the subject from an array field, keeping the others', () => {
    const e = mapRow('groups');
    const doc = snap('g1', { admins: [{ key: 'p1', name2: 'Müller' }, { key: 'p9', name2: 'Zünd' }] });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['admins']).toEqual([{ key: 'p9', name2: 'Zünd' }]);
  });

  it('removes the subject from an array of embedded objects', () => {
    const e = mapRow('calevents');
    const doc = snap('c1', {
      responsiblePersons: [{ key: 'p9' }],
      attendees: [{ person: { key: 'p1' }, state: 'yes' }, { person: { key: 'p9' }, state: 'no' }],
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['attendees']).toEqual([{ person: { key: 'p9' }, state: 'no' }]);
    // the subject is not among the responsible persons — that array must not be rewritten
    expect(Object.keys(p)).not.toContain('responsiblePersons');
  });

  it('writes no patch entry for a field the subject does not appear in', () => {
    const e = mapRow('groups');
    const doc = snap('g1', { admins: [{ key: 'p9' }] });
    expect(Object.keys(anonymizePatch(e, doc, ctx, pseudonym, '20260729'))).toEqual(['anonymizedAt']);
  });

  it('handles a dotted array path', () => {
    const e = mapRow('sections');   // properties.persons
    const doc = snap('s1', { type: 'people', properties: { persons: [{ key: 'p1' }, { key: 'p9' }] } });
    expect(anonymizePatch(e, doc, ctx, pseudonym, '20260729')['properties.persons']).toEqual([{ key: 'p9' }]);
  });

  // Drives the REAL contracts row (spec 1.5 §5.2): the subject's party slot survives with
  // a pseudonymised avatar, their key leaves the derived key list, and the counterparty org,
  // the amounts and the terms are untouched.
  it('pseudonymises the subject\'s contract party in place and keeps the other parties and amounts', () => {
    const e = mapRow('contracts');
    const org = { key: 'o1', name1: '', name2: 'Seeclub', modelType: 'org', type: '', subType: '', label: 'SCS' };
    const doc = snap('k1', {
      parties: [
        { role: 'internal', avatar: org },
        { role: 'counterparty', avatar: { key: 'p1', name1: 'Ann', name2: 'Müller', modelType: 'person', type: '', subType: '', label: 'AM' } },
      ],
      partyPersonKeys: ['p1', 'p9'],
      principal: { amount: 500000, currency: 'CHF' },
      state: 'ended',
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['parties']).toEqual([
      { role: 'internal', avatar: org },
      { role: 'counterparty', avatar: { key: '', name1: '', name2: pseudonym, modelType: 'person', type: '', subType: '', label: '' } },
    ]);
    expect(p['partyPersonKeys']).toEqual(['p9']);
    expect(Object.keys(p).sort()).toEqual(['anonymizedAt', 'index', 'parties', 'partyPersonKeys']);
  });

  it('rebuilds the contract search index from the pseudonymised parties (no erased name survives)', () => {
    const e = mapRow('contracts');
    const doc = snap('k7', {
      name: 'Darlehen Müller', contractType: 'loan', contractNumber: 'D-1',
      parties: [
        { role: 'internal', avatar: { key: 'o1', name1: '', name2: 'Seeclub', modelType: 'org' } },
        { role: 'counterparty', avatar: { key: 'p1', name1: 'Ann', name2: 'Müller', modelType: 'person' } },
      ],
      partyPersonKeys: ['p1'],
      index: 'n:Darlehen Müller t:loan nr:D-1 p:Seeclub Ann Müller',
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['index']).toBe(`n:Darlehen Müller t:loan nr:D-1 p:Seeclub ${pseudonym}`);
    expect(String(p['index'])).not.toContain('Ann');
  });

  it('rebuilds the index when only the responsible person is erased, and not at all when untouched', () => {
    const e = mapRow('contracts');
    const doc = snap('k8', {
      name: 'Miete', contractType: 'lease', contractNumber: '',
      parties: [{ role: 'counterparty', avatar: { key: 'p9', name1: '', name2: 'Zünd', modelType: 'person' } }],
      partyPersonKeys: ['p9'],
      responsible: { key: 'p1', name1: 'Ann', name2: 'Müller', modelType: 'person' },
    });
    expect(anonymizePatch(e, doc, ctx, pseudonym, '20260729')['index']).toBe('n:Miete t:lease nr: p:Zünd');
    const untouched = snap('k9', { name: 'X', parties: [], partyPersonKeys: ['p9'] });
    expect(Object.keys(anonymizePatch(e, untouched, ctx, pseudonym, '20260729'))).toEqual(['anonymizedAt']);
  });

  it('leaves a contract untouched when the subject is not a party', () => {
    const e = mapRow('contracts');
    const doc = snap('k2', {
      parties: [{ role: 'counterparty', avatar: { key: 'p9', name2: 'Zünd', modelType: 'person' } }],
      partyPersonKeys: ['p9'],
    });
    expect(Object.keys(anonymizePatch(e, doc, ctx, pseudonym, '20260729'))).toEqual(['anonymizedAt']);
  });

  it('does not pseudonymise an org party that happens to share the subject\'s key', () => {
    const e = mapRow('contracts');
    const doc = snap('k3', { parties: [{ role: 'internal', avatar: { key: 'p1', name2: 'Org', modelType: 'org' } }], partyPersonKeys: [] });
    expect(Object.keys(anonymizePatch(e, doc, ctx, pseudonym, '20260729'))).toEqual(['anonymizedAt']);
  });

  it('pseudonymises the responsible person of a contract they are not a party to', () => {
    const e = mapRow('contracts');
    const doc = snap('k4', {
      parties: [{ role: 'counterparty', avatar: { key: 'p9', name2: 'Zünd', modelType: 'person' } }],
      partyPersonKeys: ['p9'],
      responsible: { key: 'p1', name1: 'Ann', name2: 'Müller', modelType: 'person' },
      principal: { amount: 500000, currency: 'CHF' },
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['responsible.key']).toBe('');
    expect(p['responsible.name1']).toBe('');
    expect(p['responsible.name2']).toBe(pseudonym);
    expect(Object.keys(p).sort()).toEqual(['anonymizedAt', 'index', 'responsible.key', 'responsible.name1', 'responsible.name2']);
  });

  it('leaves the responsible fields alone when the subject is only a party', () => {
    const e = mapRow('contracts');
    const doc = snap('k5', {
      parties: [{ role: 'counterparty', avatar: { key: 'p1', name2: 'Müller', modelType: 'person' } }],
      partyPersonKeys: ['p1'],
      responsible: { key: 'p7', name1: 'Bea', name2: 'Kassier', modelType: 'person' },
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(Object.keys(p).filter((k) => k.startsWith('responsible'))).toEqual([]);
  });

  it('passes a null party or one without an avatar through unchanged', () => {
    const e = mapRow('contracts');
    const doc = snap('k6', {
      parties: [null, { role: 'guarantor' }, { role: 'counterparty', avatar: { key: 'p1', name2: 'Müller', modelType: 'person' } }],
      partyPersonKeys: ['p1'],
    });
    let p: Record<string, unknown> = {};
    expect(() => { p = anonymizePatch(e, doc, ctx, pseudonym, '20260729'); }).not.toThrow();
    const parties = p['parties'] as unknown[];
    expect(parties[0]).toBeNull();
    expect(parties[1]).toEqual({ role: 'guarantor' });
    expect((parties[2] as { avatar: { name2: string } }).avatar.name2).toBe(pseudonym);
  });

  it('strips only the subject\'s key from a contract document, keeping its metadata', () => {
    const e = mapRow('contract-documents');
    const doc = snap('d1', {
      partyPersonKeys: ['p1', 'p9'], title: 'Darlehensvertrag', contractKey: 'k1', sha256: 'ab12',
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['partyPersonKeys']).toEqual(['p9']);
    expect(Object.keys(p).sort()).toEqual(['anonymizedAt', 'partyPersonKeys']);
  });

  // Drives the REAL rows: catches a field name in the map that no longer exists on the
  // model, and a quasi-identifier that would survive as a pseudonym instead of being
  // cleared.
  it('clears the quasi-identifiers on a member fee, not just the name', () => {
    const e = mapRow('member-fees');
    const doc = snap('f1', {
      member: { key: 'p1', name1: 'Ann', name2: 'Müller' },
      memberBexioId: '4711', invoiceBexioId: '99', memberBirthYear: '1963', amount: 250,
    });
    const p = anonymizePatch(e, doc, ctx, pseudonym, '20260729');
    expect(p['member.name2']).toBe(pseudonym);
    expect(p['member.key']).toBe('');
    expect(p['memberBexioId']).toBe('');
    expect(p['invoiceBexioId']).toBe('');
    expect(p['memberBirthYear']).toBe('');
    expect(Object.keys(p)).not.toContain('amount');
  });
});

// The subject as a RECIPIENT of another member's file transfer (spec 1.115 §7): the sender's
// log survives, only the subject's snapshot name goes.
describe('arrayItemsPatch (file-transfers recipients)', () => {
  const transfers = mapRow('file-transfers');
  const transfer = () => snap('t1', {
    senderKey: 'p9', senderName: 'Bea Sender',
    recipients: [
      { id: 'p:p1', kind: 'person', personKey: 'p1', email: '', name: 'Ann Müller', tokenHash: 'h1', viaGroupKeys: ['g1'] },
      { id: 'p:p2', kind: 'person', personKey: 'p2', email: '', name: 'Carl Other', tokenHash: 'h2', viaGroupKeys: [] },
      { id: 'e:x@y.ch', kind: 'email', personKey: '', email: 'x@y.ch', name: 'x@y.ch', tokenHash: 'h3', viaGroupKeys: [] },
    ],
  });

  it('is declared on the file-transfers row', () => {
    expect(transfers.anonymizeArrayItems).toMatchObject({ arrayField: 'recipients', keyProp: 'personKey' });
    expect(transfers.anonymizeArrayItems?.clearProps).toContain('name');
  });

  it("blanks only the subject's element name and keeps its keys", () => {
    const p = arrayItemsPatch(transfers, transfer(), ctx);
    const recipients = p?.['recipients'] as Record<string, unknown>[];
    expect(recipients[0]).toEqual({
      id: 'p:p1', kind: 'person', personKey: 'p1', email: '', name: '', tokenHash: 'h1', viaGroupKeys: ['g1'],
    });
    expect(recipients[1]['name']).toBe('Carl Other');
    expect(recipients[2]['name']).toBe('x@y.ch');
  });

  // the document is the sender's record: no senderName, no document-level anonymizedAt
  it("touches only the recipients array on someone else's transfer", () => {
    const p = arrayItemsPatch(transfers, transfer(), ctx) ?? {};
    expect(Object.keys(p)).toEqual(['recipients']);
  });

  it('returns undefined when the subject is not a recipient or is already blank (idempotent)', () => {
    expect(arrayItemsPatch(transfers, transfer(), { ...ctx, personKey: 'p7' })).toBeUndefined();
    const once = arrayItemsPatch(transfers, transfer(), ctx) ?? {};
    expect(arrayItemsPatch(transfers, snap('t1', { recipients: once['recipients'] }), ctx)).toBeUndefined();
    expect(arrayItemsPatch(transfers, snap('t1', {}), ctx)).toBeUndefined();
  });

  it('does nothing for a row without the spec', () => {
    expect(arrayItemsPatch(mapRow('file-transfer-events'), transfer(), ctx)).toBeUndefined();
  });
});

// The subject as the GRANTEE who answered someone else's invitation under a Vollmacht (spec 1.180):
// the invitation is the invitee's and stays; only the `actedByKey` stamp goes.
describe('arrayItemsPatch (invitations actedByKey)', () => {
  const invitations = mapRow('invitations');

  it('is declared on the invitations row as a top-level stamp, while the row still deletes its own', () => {
    expect(invitations.onErasure).toBe('delete');
    expect(invitations.anonymizeArrayItems).toMatchObject({ arrayField: '', keyProp: 'actedByKey', clearProps: ['actedByKey'] });
  });

  it('clears only actedByKey on the invitee\'s invitation', () => {
    const doc = snap('i1', { inviteeKey: 'p2', inviterKey: 'p9', state: 'accepted', actedByKey: 'p1' });
    expect(arrayItemsPatch(invitations, doc, ctx)).toEqual({ actedByKey: '' });
  });

  it('returns undefined for another actor, a missing stamp or an already cleared one (idempotent)', () => {
    expect(arrayItemsPatch(invitations, snap('i1', { inviteeKey: 'p2', actedByKey: 'p9' }), ctx)).toBeUndefined();
    expect(arrayItemsPatch(invitations, snap('i1', { inviteeKey: 'p2' }), ctx)).toBeUndefined();
    expect(arrayItemsPatch(invitations, snap('i1', { inviteeKey: 'p2', actedByKey: '' }), ctx)).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────────────────────────────────
// The executor. Every side effect goes through `ErasureOps`, so the ORDER and the
// DECISIONS are testable without an emulator — which is where the D-P5-2 and D-L2
// properties actually live.
// ────────────────────────────────────────────────────────────────────────────────────
interface Recorded { readonly op: string; readonly detail?: unknown }

function fakeOps(over: Partial<ErasureOps> & { addresses?: DocumentSnapshot[]; personTenants?: string[] } = {}) {
  const calls: Recorded[] = [];
  const deleted: string[] = [];
  const patched: { id: string; patch: Record<string, unknown> }[] = [];
  const detached: string[] = [];
  const addresses = over.addresses ?? [];
  let personTenants = over.personTenants ?? ['scs'];

  const ops: ErasureOps = {
    resolve: async (entry) => (entry.collection === 'addresses' ? addresses : [snap(`${entry.collection}-1`, {})]),
    resolveArrayItems: async () => [],
    deleteAll: async (docs) => {
      calls.push({ op: 'deleteAll', detail: docs.map((d) => d.id) });
      deleted.push(...docs.map((d) => d.id));
      return docs.length;
    },
    patchAll: async (patches) => {
      calls.push({ op: 'patchAll', detail: patches.map((p) => p.doc.id) });
      patched.push(...patches.map((p) => ({ id: p.doc.id, patch: p.patch })));
      return patches.length;
    },
    detachTenant: async (docs, tenantId) => {
      calls.push({ op: 'detachTenant', detail: docs.map((d) => d.id) });
      let removed = 0;
      let gone = 0;
      for (const d of docs) {
        const tenants = ((d.get('tenants') as string[] | undefined) ?? []).filter((t) => t !== tenantId);
        detached.push(d.id);
        removed++;
        if (tenants.length === 0) {
          gone++;
          deleted.push(d.id);
        }
        (d.data() as Record<string, unknown>)['tenants'] = tenants;
      }
      if (docs.some((d) => d.id === 'person')) personTenants = personTenants.filter((t) => t !== tenantId);
      return { detached: removed, deleted: gone };
    },
    loadAddresses: async () => addresses,
    loadAvatars: async () => [snap('avatar', { tenants: ['scs'], storagePath: 'tenant/scs/person/p1/avatar/1.jpg' })],
    deleteAvatarFile: async (storagePath) => { calls.push({ op: 'deleteAvatarFile', detail: storagePath }); },
    deletePrivateFile: async (storagePath) => { calls.push({ op: 'deletePrivateFile', detail: storagePath }); },
    deletePersonDocuments: async () => 0,
    loadPerson: async () => snap('person', { tenants: personTenants }),
    loadUser: async () => snap('u1', { tenants: ['scs'] }),
    personTenantsAfterDetach: async () => personTenants,
    deleteAuthUser: async (uid) => { calls.push({ op: 'deleteAuthUser', detail: uid }); },
    rebuildAddressDirectory: async (parentKey) => { calls.push({ op: 'rebuildAddressDirectory', detail: parentKey }); },
    writeErasureLog: async (entry) => { calls.push({ op: 'writeErasureLog', detail: entry }); },
    ...over,
  };
  return { ops, calls, deleted, patched, detached, order: () => calls.map((c) => c.op) };
}

const cleanPreview: ErasurePreview = {
  blockers: [], willDelete: [], willAnonymize: [], willRetain: [], canDeleteNow: [],
  outOfReach: [], previewToken: 'tok',
};

const row = (collection: string, over: Partial<SubjectDataEntry> = {}): SubjectDataEntry => ({
  collection, dataClass: 'content', tier: 'T4', onTenantExit: 'delete', tenantScope: 'tenantsArray',
  onExport: 'none', onErasure: 'delete', retention: { months: 12, legalBasis: 'test' },
  find: () => null as never, ...over,
});

/** A document at `prospects/<prospect>/files/<id>`, with the parent chain `ref.parent.parent.parent` the executor reads. */
function fileSnap(prospect: string, id: string, data: Record<string, unknown>): DocumentSnapshot {
  const base = snap(id, data) as unknown as Record<string, unknown>;
  const col = (name: string, parent: unknown) => ({ id: name, parent });
  const prospects = col('prospects', null);
  const prospectDoc = { id: prospect, parent: prospects };
  const files = col('files', prospectDoc);
  return { ...base, ref: { path: `prospects/${prospect}/files/${id}`, parent: files } } as unknown as DocumentSnapshot;
}

describe('executeErasure', () => {
  it('refuses to run while the preview reports a blocker', async () => {
    const { ops } = fakeOps();
    const blocked = {
      ...cleanPreview,
      blockers: [{ code: 'activeMembership' as const, count: 1, detail: 'laufend', blocksTiers: ['T1' as const] }],
    };
    await expect(executeErasure(ctx, blocked, [], ops, { salt: SALT })).rejects.toThrow();
  });

  it('runs deletes, then anonymizations, then the detach, then the projection and the log', async () => {
    const entries = [
      row('sessions'),
      row('bookings', { onErasure: 'anonymize', anonymizeFields: ['personKey'] }),
    ];
    const { ops, order } = fakeOps();
    await executeErasure(ctx, cleanPreview, entries, ops, { salt: SALT });
    const seq = order();
    expect(seq.indexOf('deleteAll')).toBeLessThan(seq.indexOf('patchAll'));
    expect(seq.indexOf('patchAll')).toBeLessThan(seq.indexOf('detachTenant'));
    expect(seq.lastIndexOf('detachTenant')).toBeLessThan(seq.indexOf('rebuildAddressDirectory'));
    expect(seq.indexOf('rebuildAddressDirectory')).toBeLessThan(seq.indexOf('writeErasureLog'));
  });

  // D-P5-2: these four are shared across tenancies. Hard-deleting them in step 1 would
  // damage another tenancy — and disclose that it exists.
  it('never hard-deletes a tenant-shared row in the delete pass', async () => {
    const entries = [row('persons', { onTenantExit: 'detach' }), row('sessions')];
    const { ops, deleted } = fakeOps({ personTenants: ['scs', 'p13'] });
    await executeErasure(ctx, cleanPreview, entries, ops, { salt: SALT });
    expect(deleted).toContain('sessions-1');
    expect(deleted).not.toContain('persons-1');
  });

  it("patches the subject's recipient element in another member's transfer, after the own-row pass", async () => {
    const transfers = mapRow('file-transfers');
    const theirs = snap('theirs', {
      senderKey: 'p9', senderName: 'Bea Sender', tenants: ['scs'],
      recipients: [{ id: 'p:p1', kind: 'person', personKey: 'p1', email: '', name: 'Ann Müller', tokenHash: 'h1' }],
    });
    const { ops, patched } = fakeOps({
      resolve: async () => [],
      resolveArrayItems: async (entry) => (entry.collection === 'file-transfers' ? [theirs] : []),
    });
    const result = await executeErasure(ctx, cleanPreview, [transfers], ops, { salt: SALT });
    expect(patched).toHaveLength(1);
    expect(patched[0].id).toBe('theirs');
    expect(Object.keys(patched[0].patch)).toEqual(['recipients']);
    expect((patched[0].patch['recipients'] as Record<string, unknown>[])[0]['name']).toBe('');
    expect(result.counts['file-transfers']).toBe(1);
  });

  // Spec 1.168: a household letter (`recipientKey` household.<okey>) is found through the households that still list
  // the subject. The households row removes the subject from `memberKeys`, and `resolve` reads live, so the sendings
  // row must run first. Uses the real map rows in map order: a reshuffle of SUBJECT_DATA_MAP fails this test.
  it('anonymizes the household letter of an erased member before the household drops them', async () => {
    const household = snap('h1', { memberKeys: ['p1', 'p2'], contactKey: 'p1', payerKey: 'p1', tenants: ['scs'] });
    const ownLetter = snap('m1_person.p1', { recipientKey: 'person.p1', recipientName: 'Ann Müller', storagePath: 'a.pdf', tenants: ['scs'] });
    const householdLetter = snap('m2_household.h1', { recipientKey: 'household.h1', recipientName: 'Familie Muster', storagePath: 'b.pdf', tenants: ['scs'] });
    const lists = (h: DocumentSnapshot) => ((h.get('memberKeys') as string[]) ?? []).includes(ctx.personKey);
    const entries = SUBJECT_DATA_MAP.filter((e) => e.collection === 'households' || e.collection === 'sendings');
    const { ops, patched } = fakeOps({
      resolve: async (entry) => {
        if (entry.collection === 'households') return lists(household) ? [household] : [];
        if (entry.collection === 'sendings') return lists(household) ? [ownLetter, householdLetter] : [ownLetter];
        return [];
      },
    });
    const patchAll = ops.patchAll;
    ops.patchAll = async (patches) => {
      // the live effect of the households patch: the subject leaves memberKeys
      for (const p of patches) {
        if (p.doc.id === 'h1') (p.doc.data() as Record<string, unknown>)['memberKeys'] = ['p2'];
      }
      return patchAll(patches);
    };
    await executeErasure(ctx, cleanPreview, entries, ops, { salt: SALT });
    const ids = patched.map((p) => p.id);
    expect(ids).toContain('m2_household.h1');
    expect(ids).toContain('m1_person.p1');
    expect(ids.indexOf('m2_household.h1')).toBeLessThan(ids.indexOf('h1'));
    const letterPatch = patched.find((p) => p.id === 'm2_household.h1')?.patch ?? {};
    expect(Object.keys(letterPatch)).toEqual(expect.arrayContaining(['recipientKey', 'recipientName', 'storagePath']));
  });

  describe('D-L2 — the detach reaches the address documents', () => {
    const addresses = () => [
      snap('addr-shared', { parentKey: 'person.p1', tenants: ['scs', 'p13'], addressChannel: 'ssn' }),
      snap('addr-only-scs', { parentKey: 'person.p1', tenants: ['scs'], addressChannel: 'dob' }),
      snap('addr-other', { parentKey: 'person.p1', tenants: ['p13'], addressChannel: 'email' }),
    ];

    it('strips the tenant from a shared address and keeps the document', async () => {
      const addrs = addresses();
      const { ops } = fakeOps({ addresses: addrs, personTenants: ['scs', 'p13'] });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(addrs[0].get('tenants')).toEqual(['p13']);
    });

    it('deletes an address that existed only for this tenant', async () => {
      const addrs = addresses();
      const { ops, deleted } = fakeOps({ addresses: addrs, personTenants: ['scs', 'p13'] });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(deleted).toContain('addr-only-scs');
    });

    it('leaves an address of another tenant untouched', async () => {
      const addrs = addresses();
      const { ops, detached } = fakeOps({ addresses: addrs, personTenants: ['scs', 'p13'] });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(detached).not.toContain('addr-other');
      expect(addrs[2].get('tenants')).toEqual(['p13']);
    });

    // The whole point of D-L2: without it the departing tenant's privileged users keep
    // raw read access to ssn, dob and iban forever, because canReadVault tests the
    // ADDRESS document's tenants[], not the parent's.
    it('leaves no surviving address carrying the departing tenant', async () => {
      const addrs = addresses();
      const { ops, deleted } = fakeOps({ addresses: addrs, personTenants: ['scs', 'p13'] });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      const surviving = addrs.filter((a) => !deleted.includes(a.id));
      for (const a of surviving) {
        expect((a.get('tenants') as string[]) ?? [], `${a.id} still carries the tenant`).not.toContain('scs');
      }
    });

    it('detaches the avatar the same way', async () => {
      const { ops, detached } = fakeOps({ personTenants: ['scs', 'p13'] });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(detached).toContain('avatar');
    });

    // §10: the image is a copy of person data and storage.rules does not hide it, so a
    // file that outlives its document is a residual copy nobody can find again.
    it('deletes the avatar file when the avatar document dies with the last tenancy', async () => {
      const { ops, calls } = fakeOps({ personTenants: ['scs'] });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      const reaped = calls.filter((c) => c.op === 'deleteAvatarFile');
      expect(reaped.length).toBeGreaterThan(0);
      expect(reaped[0].detail).toBe('tenant/scs/person/p1/avatar/1.jpg');
    });

    it('keeps the avatar file while another tenancy still holds the document', async () => {
      const { ops, calls } = fakeOps({
        personTenants: ['scs', 'p13'],
        loadAvatars: async () => [snap('avatar', { tenants: ['scs', 'p13'], storagePath: 'tenant/scs/person/p1/avatar/1.jpg' })],
      });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(calls.some((c) => c.op === 'deleteAvatarFile')).toBe(false);
    });

    // 2026-08-07: avatar doc ids became tenant-scoped (`scs.person.p1`) while the bare id
    // stayed as the shared default. Both belong to the subject, and the tenant-scoped one is
    // exactly the picture this tenant's erasure has to take with it — reaping only the bare
    // id would leave a live, unsigned imgix URL behind an erasure (spec 5.6 §5).
    it('reaps the tenant-scoped avatar file as well as the shared default', async () => {
      const { ops, calls } = fakeOps({
        personTenants: ['scs'],
        loadAvatars: async () => [
          snap('avatar', { tenants: ['scs'], storagePath: 'tenant/scs/person/p1/avatar/1.jpg' }),
          snap('scs.avatar', { tenants: ['scs'], storagePath: 'tenant/scs/person/p1/avatar/2.jpg' }),
        ],
      });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      const reaped = calls.filter((c) => c.op === 'deleteAvatarFile').map((c) => c.detail);
      expect(reaped).toContain('tenant/scs/person/p1/avatar/1.jpg');
      expect(reaped).toContain('tenant/scs/person/p1/avatar/2.jpg');
    });

    // storagePath is client-writable: the admin delete follows only this person's upload path.
    it.each([
      ['another person', 'tenant/scs/person/p2/avatar/1.jpg'],
      ['a .. segment', 'tenant/scs/person/p1/avatar/../../../p2/avatar/1.jpg'],
      ['another prefix', 'private/scs/person/p1/avatar/1.jpg'],
      ['another object in the bucket', 'tenant/scs/documents/statutes.pdf'],
    ])('never deletes a storagePath of %s', async (_label, storagePath) => {
      const { ops, calls } = fakeOps({
        personTenants: ['scs'],
        loadAvatars: async () => [snap('avatar', { tenants: ['scs'], storagePath })],
      });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(calls.some((c) => c.op === 'deleteAvatarFile')).toBe(false);
    });

    it('does not call Storage for an avatar document without a storagePath', async () => {
      const { ops, calls } = fakeOps({
        personTenants: ['scs'],
        loadAvatars: async () => [snap('avatar', { tenants: ['scs'] })],
      });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(calls.some((c) => c.op === 'deleteAvatarFile')).toBe(false);
    });
  });

  describe('the hard delete happens only when the last tenancy goes', () => {
    it('keeps the person and the login when another tenancy remains (D-P5-2)', async () => {
      const { ops, order, deleted } = fakeOps({ personTenants: ['scs', 'p13'] });
      const result = await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(order()).not.toContain('deleteAuthUser');
      expect(deleted).not.toContain('person');
      expect(result.personDeleted).toBe(false);
    });

    it('deletes person, remaining vault and login when the last tenancy goes', async () => {
      const { ops, order, deleted } = fakeOps({ personTenants: ['scs'] });
      const result = await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(order()).toContain('deleteAuthUser');
      expect(deleted).toContain('person');
      expect(result.personDeleted).toBe(true);
    });

    // The preview is a snapshot; the decision to destroy an identity must be taken on a
    // fresh read, or a concurrent join in another tenant loses its person record.
    it('re-reads the tenancies instead of trusting the preview', async () => {
      let asked = 0;
      const { ops } = fakeOps({
        personTenantsAfterDetach: async () => { asked++; return ['p13']; },
      });
      const result = await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      expect(asked).toBe(1);
      expect(result.personDeleted).toBe(false);
    });
  });

  describe('the erasure-log entry', () => {
    it('records counts, tenant and pseudonym', async () => {
      const entries = [row('sessions'), row('bookings', { onErasure: 'anonymize', anonymizeFields: ['personKey'] })];
      const { ops, calls } = fakeOps();
      await executeErasure(ctx, cleanPreview, entries, ops, { salt: SALT });
      const logged = calls.find((c) => c.op === 'writeErasureLog')?.detail as Record<string, unknown>;
      expect(logged['tenantId']).toBe('scs');
      expect(logged['trigger']).toBe('self');
      expect(logged['pseudonym']).toBe(pseudonymFor('scs', 'p1', SALT));
      expect((logged['counts'] as Record<string, number>)['sessions']).toBe(1);
      expect((logged['counts'] as Record<string, number>)['bookings']).toBe(1);
    });

    // The log is admin-readable evidence that an erasure happened. Putting the erased
    // identity back into it would defeat the erasure it documents.
    it('carries no name, no e-mail, no personKey and no uid', async () => {
      const { ops, calls } = fakeOps();
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      const logged = JSON.stringify(calls.find((c) => c.op === 'writeErasureLog')?.detail);
      expect(logged).not.toContain('p1');
      expect(logged).not.toContain('u1');
      expect(logged).not.toContain('a@b.ch');
    });

    // D-P5-2, the subtle half: a `personDeleted: false` in a tenant-readable log tells
    // that tenant's admin the member still belongs somewhere else. The log has to read
    // identically whether or not another tenancy exists.
    it('says nothing about whether the person record survived', async () => {
      const { ops, calls } = fakeOps({ personTenants: ['scs', 'p13'] });
      await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
      const logged = calls.find((c) => c.op === 'writeErasureLog')?.detail as Record<string, unknown>;
      expect(Object.keys(logged).sort())
        .toEqual(['counts', 'executedAt', 'okey', 'pseudonym', 'tenantId', 'tenants', 'trigger']);
    });

    it('reads identically whether or not another tenancy remains', async () => {
      const strip = (d: unknown) => JSON.stringify(d).replace(/"okey":"[^"]*"/, '').replace(/"executedAt":"[^"]*"/, '');
      const only = fakeOps({ personTenants: ['scs'] });
      const shared = fakeOps({ personTenants: ['scs', 'p13'] });
      await executeErasure(ctx, cleanPreview, [], only.ops, { salt: SALT, now: '20260729' });
      await executeErasure(ctx, cleanPreview, [], shared.ops, { salt: SALT, now: '20260729' });
      expect(strip(only.calls.find((c) => c.op === 'writeErasureLog')?.detail))
        .toBe(strip(shared.calls.find((c) => c.op === 'writeErasureLog')?.detail));
    });
  });

  it('rebuilds the address projection explicitly — a delete may not fire the parent trigger', async () => {
    const { ops, calls } = fakeOps();
    await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
    expect(calls.find((c) => c.op === 'rebuildAddressDirectory')?.detail).toBe('person.p1');
  });
});

describe('anonymizePatch — trainer billing rows (spec 1.167)', () => {
  const pseudonym = 'Gelöschtes Mitglied #abc12345';

  it('clears the identity, index and free text of a trainer agreement', () => {
    const doc = snap('a1', {
      personKey: 'p1', person: { key: 'p1', modelType: 'person', name1: 'Anna', name2: 'Muster' },
      index: 'p:Muster Anna', payablesNote: 'Anna Muster, Konto bei X', services: [{ key: 'training' }],
    });
    const p = anonymizePatch(mapRow('trainer-agreements'), doc, ctx, pseudonym, '20260729');
    expect(p['personKey']).toBe('');
    expect(p['person.key']).toBe('');
    expect(p['person.name1']).toBe('');
    expect(p['person.name2']).toBe(pseudonym);
    expect(p['index']).toBe('');
    expect(p['payablesNote']).toBe('');
    expect(p['services']).toBeUndefined();
  });

  it('clears the rejector of somebody else\'s trainer invoice and leaves the invoice', () => {
    const doc = snap('i1', {
      personKey: 'trainer9', total: 12000, rejectedReason: 'falsch',
      rejectedBy: { key: 'p1', modelType: 'person', name1: 'Tina', name2: 'Kassier' },
    });
    const p = anonymizePatch(mapRow('trainer-invoices/rejectedBy'), doc, ctx, pseudonym, '20260729');
    expect(p['rejectedBy.key']).toBe('');
    expect(p['rejectedBy.name1']).toBe('');
    expect(p['rejectedBy.name2']).toBe(pseudonym);
    expect(p['personKey']).toBeUndefined();
    expect(p['total']).toBeUndefined();
  });

  it('detaches the tenant from a trainer profile instead of anonymizing or deleting it outright (detachTenant deletes only when tenants[] empties)', async () => {
    const shared = snap('p1', { tenants: ['scs', 'other'], companyName: 'Muster GmbH' });
    const only = snap('p1', { tenants: ['scs'], companyName: 'Muster GmbH' });
    for (const doc of [shared, only]) {
      const { ops, calls } = fakeOps({ resolve: async (e: SubjectDataEntry) => (e.collection === 'trainer-profiles' ? [doc] : []) });
      await executeErasure(ctx, cleanPreview, [mapRow('trainer-profiles')], ops, { salt: SALT });
      expect(calls.filter((c) => c.op === 'detachTenant' && JSON.stringify(c.detail) === '["p1"]').length).toBe(1);
    }
  });
});

describe('executeErasure — personal documents', () => {
  it('deletes the files of this tenant and person and counts them', async () => {
    const asked: string[][] = [];
    const { ops } = fakeOps({ deletePersonDocuments: async (...args) => { asked.push(args); return 2; } });
    const result = await executeErasure(ctx, cleanPreview, [], ops, { salt: SALT });
    expect(asked).toEqual([[ctx.tenantId, ctx.personKey]]);
    expect(result.counts['person-documents']).toBe(2);
  });

  it('stops before the person is detached when a file cannot be deleted', async () => {
    const { ops, detached } = fakeOps({ deletePersonDocuments: async () => { throw new Error('storage down'); } });
    await expect(executeErasure(ctx, cleanPreview, [], ops, { salt: SALT })).rejects.toThrow('storage down');
    expect(detached).toEqual([]);
  });
});

describe('executeErasure — private prospect files (spec 1.209 §4.6)', () => {
  const prospects = row('prospects');

  it('deletes the objects BEFORE their metadata documents', async () => {
    const f = fileSnap('P1', 'F1', { tenants: ['kring'], storagePath: 'tenant/kring/prospect/P1/files/F1-offer.pdf' });
    const { ops, calls } = fakeOps({ resolve: async (entry) => (entry.collection === 'prospects' ? [f] : []) });
    await executeErasure(ctx, cleanPreview, [prospects], ops, { salt: SALT });
    const seq = calls.map((c) => c.op);
    expect(calls.find((c) => c.op === 'deletePrivateFile')?.detail).toBe('tenant/kring/prospect/P1/files/F1-offer.pdf');
    expect(seq.indexOf('deletePrivateFile')).toBeLessThan(seq.indexOf('deleteAll'));
  });

  it('stops before the documents when an object cannot be deleted (retry finds both again)', async () => {
    const f = fileSnap('P1', 'F1', { tenants: ['kring'], storagePath: 'tenant/kring/prospect/P1/files/F1-offer.pdf' });
    const { ops, deleted } = fakeOps({
      resolve: async () => [f],
      deletePrivateFile: async () => { throw new Error('storage down'); },
    });
    await expect(executeErasure(ctx, cleanPreview, [prospects], ops, { salt: SALT })).rejects.toThrow('storage down');
    expect(deleted).not.toContain('F1');
  });

  it('never deletes a forged path: another tenant, another prospect, another file, or a plain document', async () => {
    const docs = [
      fileSnap('P1', 'F1', { tenants: ['kring'], storagePath: 'tenant/other/prospect/P1/files/F1-a.pdf' }),
      fileSnap('P1', 'F2', { tenants: ['kring'], storagePath: 'tenant/kring/prospect/P9/files/F2-a.pdf' }),
      fileSnap('P1', 'F3', { tenants: ['kring'], storagePath: 'tenant/kring/prospect/P1/files/F4-a.pdf' }),
      fileSnap('P1', 'F5', { tenants: ['kring'], storagePath: 'tenant/kring/avatar/person.p1.jpg' }),
      snap('P1', { tenants: ['kring'], storagePath: 'tenant/kring/prospect/P1/files/P1-a.pdf' }),
    ];
    const { ops, calls } = fakeOps({ resolve: async () => docs });
    await executeErasure(ctx, cleanPreview, [prospects], ops, { salt: SALT });
    expect(calls.some((c) => c.op === 'deletePrivateFile')).toBe(false);
  });
});

