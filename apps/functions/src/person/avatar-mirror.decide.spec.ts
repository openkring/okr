import { describe, expect, it } from 'vitest';

import { avatarOverrideIds, avatarTenantsPatch, isPersonAvatarPath, personKeyOfSharedAvatarId } from './avatar-mirror.decide';

describe('avatarTenantsPatch', () => {
  it('returns the person tenants when the portrait differs', () => {
    expect(avatarTenantsPatch(['scs', 'bka'], ['scs'])).toEqual(['scs', 'bka']);
  });

  it('returns undefined for the same set in another order', () => {
    expect(avatarTenantsPatch(['bka', 'scs'], ['scs', 'bka'])).toBeUndefined();
  });

  it('returns undefined when the person has no tenants field', () => {
    expect(avatarTenantsPatch(undefined, ['scs'])).toBeUndefined();
  });

  it('returns undefined for an emptied person (the erasure handles it)', () => {
    expect(avatarTenantsPatch([], ['scs'])).toBeUndefined();
  });

  it('patches an avatar without tenants', () => {
    expect(avatarTenantsPatch(['scs'], undefined)).toEqual(['scs']);
  });

  it('never copies system or an empty tenant onto the portrait', () => {
    expect(avatarTenantsPatch(['scs', 'system'], ['kwa'])).toEqual(['scs']);
    expect(avatarTenantsPatch(['scs', '', 'system'], ['scs'])).toBeUndefined();
  });

  it('returns undefined for a person whose only tenant is system', () => {
    expect(avatarTenantsPatch(['system'], ['scs'])).toBeUndefined();
    expect(avatarTenantsPatch(['', 'system'], undefined)).toBeUndefined();
  });
});

describe('personKeyOfSharedAvatarId', () => {
  it('extracts the person key', () => {
    expect(personKeyOfSharedAvatarId('person.p1')).toBe('p1');
    expect(personKeyOfSharedAvatarId('person.a.b')).toBe('a.b');
  });

  it('rejects overrides and other parents', () => {
    expect(personKeyOfSharedAvatarId('scs.person.p1')).toBeUndefined();
    expect(personKeyOfSharedAvatarId('org.x')).toBeUndefined();
    expect(personKeyOfSharedAvatarId('person.')).toBeUndefined();
  });
});

describe('avatarOverrideIds', () => {
  it('lists the bare id and one override per tenant, skipping system', () => {
    expect(avatarOverrideIds('p1', ['scs', 'system', 'bka'])).toEqual(['person.p1', 'scs.person.p1', 'bka.person.p1']);
  });

  it('copes with missing tenants', () => {
    expect(avatarOverrideIds('p1', undefined)).toEqual(['person.p1']);
  });
});

describe('isPersonAvatarPath', () => {
  const ok = 'tenant/scs/person/p1/avatar/1.png';
  it('accepts the upload path of the person', () => expect(isPersonAvatarPath(ok, 'p1')).toBe(true));
  it('rejects another person', () => expect(isPersonAvatarPath(ok, 'p2')).toBe(false));
  it('rejects a .. segment', () => expect(isPersonAvatarPath('tenant/scs/person/p1/avatar/..', 'p1')).toBe(false));
  it('rejects a nested extra segment', () => expect(isPersonAvatarPath('tenant/scs/person/p1/avatar/a/1.png', 'p1')).toBe(false));
  it('rejects another prefix', () => expect(isPersonAvatarPath('private/scs/person/p1/avatar/1.png', 'p1')).toBe(false));
  it('rejects a dotted or type-named tenant', () => {
    expect(isPersonAvatarPath('tenant/a.b/person/p1/avatar/1.png', 'p1')).toBe(false);
    expect(isPersonAvatarPath('tenant/person/person/p1/avatar/1.png', 'p1')).toBe(false);
  });
});
