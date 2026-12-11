import { describe, expect, it } from 'vitest';

import { isPersonAvatarPath } from './person-avatar-path';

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
  it('rejects an empty or traversing person key', () => {
    expect(isPersonAvatarPath('tenant/scs/person//avatar/1.png', '')).toBe(false);
    expect(isPersonAvatarPath('tenant/scs/person/../avatar/1.png', '..')).toBe(false);
  });
});
