import { describe, expect, it } from 'vitest';
import { SecurityEventHistoryEntry } from '@okr/shared-models';
import { canonicalHistoryEntry } from './security-history';

type Unhashed = Omit<SecurityEventHistoryEntry, 'hash'>;
const entry: Unhashed = {
  at: '2026-12-14T12:00:00.000Z',
  by: 'uid1',
  kind: 'note',
  text: 'hallo',
  details: { b: '2', a: '1' },
  prevHash: 'abc',
};

describe('canonicalHistoryEntry', () => {
  it('is independent of key order', () => {
    const reordered = { prevHash: 'abc', details: { a: '1', b: '2' }, text: 'hallo', kind: 'note', by: 'uid1', at: entry.at } as Unhashed;
    expect(canonicalHistoryEntry(reordered)).toBe(canonicalHistoryEntry(entry));
  });
  it('changes when prevHash changes', () => {
    expect(canonicalHistoryEntry({ ...entry, prevHash: 'abd' })).not.toBe(canonicalHistoryEntry(entry));
  });
  it('ignores a stray hash field', () => {
    expect(canonicalHistoryEntry({ ...entry, hash: 'zzz' } as Unhashed)).toBe(canonicalHistoryEntry(entry));
  });
});
