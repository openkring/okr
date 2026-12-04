import { describe, expect, it } from 'vitest';

import type { AddressModel } from '@okr/shared-models';

import { type MergeRow, planAddressMerge } from './address-merge.util';

function row(okey: string, createTimeMs: number, address: Partial<AddressModel>): MergeRow {
  return { okey, createTimeMs, address: { parentKey: 'person.p1', addressChannel: 'email', ...address } };
}
const mail = (okey: string, t: number, tenants: string[], extra: Partial<AddressModel> = {}): MergeRow =>
  row(okey, t, { email: 'a@b.ch', tenants, collectedBy: tenants, ...extra });

describe('planAddressMerge', () => {
  it('merges two email rows onto the older survivor', () => {
    const plan = planAddressMerge([mail('b', 2, ['bka']), mail('a', 1, ['scs', 'bka'])]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].survivorKey).toBe('a');
    expect(plan.groups[0].loserKeys).toEqual(['b']);
    expect(plan.groups[0].patch.tenants).toEqual(['bka', 'scs']);
    expect(plan.groups[0].patch.collectedBy).toEqual(['bka', 'scs']);
  });

  it('merges three phone formats into one group with two losers', () => {
    const p = (okey: string, t: number, phone: string) => row(okey, t, { addressChannel: 'phone', phone, tenants: ['scs'] });
    const plan = planAddressMerge([p('1', 1, '079 123 45 67'), p('2', 2, '+41791234567'), p('3', 3, '0041 79 123 45 67')]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].loserKeys).toEqual(['2', '3']);
  });

  it('ORs flags from losers', () => {
    const plan = planAddressMerge([mail('a', 1, ['scs']), mail('b', 2, ['bka'], { isFavorite: true, isCc: true, isValidated: true })]);
    expect(plan.groups[0].patch.isFavorite).toBe(true);
    expect(plan.groups[0].patch.isCc).toBe(true);
    expect(plan.groups[0].patch.isValidated).toBe(true);
  });

  it('is independent of input order', () => {
    const rows = [mail('a', 1, ['scs']), mail('b', 2, ['bka'], { tags: 'x,y' }), mail('c', 3, ['kring'], { tags: 'y,z' })];
    expect(planAddressMerge([...rows].reverse())).toEqual(planAddressMerge(rows));
  });

  it('skips rows with notes across different tenant sets', () => {
    const plan = planAddressMerge([mail('a', 1, ['a'], { notes: 'hello' }), mail('b', 2, ['b'])]);
    expect(plan.groups).toEqual([]);
    expect(plan.skippedForNotes).toEqual(['a', 'b']);
  });

  it('merges same-tenant-set rows within a group that has notes', () => {
    const plan = planAddressMerge([mail('a', 1, ['a'], { notes: 'n' }), mail('b', 2, ['a']), mail('c', 3, ['b'])]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].survivorKey).toBe('a');
    expect(plan.groups[0].loserKeys).toEqual(['b']);
    expect(plan.skippedForNotes).toEqual(['c']);
  });

  it('ignores postal unless includePostal', () => {
    const p = (okey: string, t: number) => row(okey, t, { addressChannel: 'postal', streetName: 'Hauptstr', streetNumber: '1', zipCode: '8000', countryCode: 'CH', tenants: ['scs'] });
    const rows = [p('a', 1), p('b', 2)];
    expect(planAddressMerge(rows).groups).toEqual([]);
    expect(planAddressMerge(rows, { includePostal: true }).groups).toHaveLength(1);
  });

  it('never groups across parents', () => {
    const plan = planAddressMerge([mail('a', 1, ['scs']), row('b', 2, { email: 'a@b.ch', parentKey: 'person.p2', tenants: ['scs'] })]);
    expect(plan.groups).toEqual([]);
  });

  it('ignores archived rows', () => {
    expect(planAddressMerge([mail('a', 1, ['scs']), mail('b', 2, ['bka'], { isArchived: true })]).groups).toEqual([]);
  });

  it('tolerates rows without tenants/collectedBy', () => {
    const plan = planAddressMerge([mail('a', 1, ['scs']), row('b', 2, { email: 'a@b.ch' })]);
    expect(plan.groups[0].patch.tenants).toEqual(['scs']);
    expect(plan.groups[0].patch.collectedBy).toEqual(['scs']);
  });

  it('lets the lowest okey survive on equal createTimeMs', () => {
    const plan = planAddressMerge([mail('z', 5, ['scs']), mail('m', 5, ['bka'])]);
    expect(plan.groups[0].survivorKey).toBe('m');
  });

  it('takes the first non-empty loser label when the survivor has none', () => {
    const plan = planAddressMerge([mail('a', 1, ['scs'], { addressUsageLabel: '' }), mail('b', 2, ['bka'], { addressUsageLabel: 'Büro' })]);
    expect(plan.groups[0].patch.addressUsageLabel).toBe('Büro');
  });
});
