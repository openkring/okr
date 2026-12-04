import '@angular/compiler'; // @okr/shared-util-core's barrel still loads Angular code
import { describe, expect, it } from 'vitest';
import { AvatarInfo, ResponsibilityModel } from '@okr/shared-models';

import { officeVaultAction, officeVaultKey, officeVaultOffered, personalVaultKey } from './office-vault';

const TODAY = '20261204';
const avatar = (key: string, modelType: 'person' | 'group' = 'person'): AvatarInfo =>
  ({ key, name1: '', name2: '', modelType, type: '', subType: '', label: '' });

function resp(holder: string, opts: { delegate?: string; group?: boolean; validTo?: string } = {}): ResponsibilityModel {
  const r = new ResponsibilityModel('scs');
  r.okey = 'kasse';
  r.responsibleAvatar = avatar(holder, opts.group ? 'group' : 'person');
  if (opts.delegate) r.delegateAvatar = avatar(opts.delegate);
  Object.assign(r, { validFrom: '', validTo: opts.validTo ?? '', delegateValidFrom: '', delegateValidTo: '' });
  return r;
}

describe('officeVaultOffered — who sees «Tresor» on an office', () => {
  it('the responsible holder and an active delegate', () => {
    const r = resp('p1', { delegate: 'p2' });
    expect(officeVaultOffered(r, 'p1', false, TODAY)).toBe(true);
    expect(officeVaultOffered(r, 'p2', false, TODAY)).toBe(true);
  });

  it('an admin who holds nothing (may create the vault once a backup key exists)', () => {
    expect(officeVaultOffered(resp('p1'), 'p9', true, TODAY)).toBe(true);
  });

  it('nobody else, nobody when signed out, and nobody for a group holder (phase 1: persons only)', () => {
    expect(officeVaultOffered(resp('p1'), 'p9', false, TODAY)).toBe(false);
    expect(officeVaultOffered(resp('p1'), '', true, TODAY)).toBe(false);
    expect(officeVaultOffered(resp('g1', { group: true }), 'g1', true, TODAY)).toBe(false);
  });

  it('a holder of an office that has ended is no member any more', () => {
    expect(officeVaultOffered(resp('p1', { validTo: '20260101' }), 'p1', false, TODAY)).toBe(false);
  });
});

describe('officeVaultAction — what «Tresor» does', () => {
  it('opens the vault when it exists (only members can see it)', () => {
    expect(officeVaultAction(resp('p1'), 'p2', false, true)).toBe('open');
  });

  it('offers creation to the responsible holder and to an admin, as the rules allow', () => {
    expect(officeVaultAction(resp('p1'), 'p1', false, false)).toBe('create');
    expect(officeVaultAction(resp('p1'), 'p9', true, false)).toBe('create');
  });

  it('a delegate cannot create it (the rules check the responsible holder only)', () => {
    expect(officeVaultAction(resp('p1', { delegate: 'p2' }), 'p2', false, false)).toBe('none');
  });

  it('never for a group holder or without a person', () => {
    expect(officeVaultAction(resp('g1', { group: true }), 'p9', true, false)).toBe('none');
    expect(officeVaultAction(resp('p1'), '', true, false)).toBe('none');
  });
});

describe('officeVaultKey (R32)', () => {
  it('is office_<responsibilityKey>, the same every time', () => {
    expect(officeVaultKey('praesident')).toBe('office_praesident');
    expect(officeVaultKey('praesident')).toBe(officeVaultKey('praesident'));
  });
  it('refuses a key that cannot be a doc id or part of the AAD', () => {
    for (const k of ['', '.', '..', 'a/b', 'a|b', 'x'.repeat(201)]) expect(officeVaultKey(k)).toBe('');
  });
});

describe('personalVaultKey (I3)', () => {
  it('is person_<personKey>, never an office id', () => {
    expect(personalVaultKey('p1')).toBe('person_p1');
    expect(personalVaultKey('p1').startsWith('office_')).toBe(false);
  });
  it('refuses a key that cannot be a doc id or part of the AAD', () => {
    for (const k of ['', '.', '..', 'a/b', 'a|b', 'x'.repeat(201)]) expect(personalVaultKey(k)).toBe('');
  });
});
