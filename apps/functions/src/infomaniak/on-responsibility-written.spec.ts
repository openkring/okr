import { describe, expect, it } from 'vitest';
import { ResponsibilityModel, type AvatarInfo } from '@okr/shared-models';
import { aliasRelevantChange } from './on-responsibility-written';

const avatar = (key: string): AvatarInfo => ({ key, name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' });
const role = (patch: Partial<ResponsibilityModel> = {}): ResponsibilityModel =>
  Object.assign(new ResponsibilityModel('t'), { okey: 'r1', email: 'praesident@club.ch', hasManagedAlias: true, responsibleAvatar: avatar('anna') }, patch);

describe('aliasRelevantChange', () => {
  it('is true when the delegate changes', () => {
    expect(aliasRelevantChange(role(), role({ delegateAvatar: avatar('ben') }))).toBe(true);
  });
  it.each([
    { email: 'chef@club.ch' }, { hasManagedAlias: false }, { responsibleAvatar: avatar('carl') }, { delegateValidFrom: '20261201' },
    { delegateValidTo: '20261231' }, { validFrom: '20260101' }, { validTo: '20271231' }, { isArchived: true },
  ])('is true for %j', (patch) => {
    expect(aliasRelevantChange(role(), role(patch))).toBe(true);
  });
  it('is false for a notes-only change', () => {
    expect(aliasRelevantChange(role(), role({ notes: 'new text' }))).toBe(false);
  });
  it('is true when a managed responsibility is deleted, false for an unmanaged one', () => {
    expect(aliasRelevantChange(role(), undefined)).toBe(true);
    expect(aliasRelevantChange(role({ hasManagedAlias: false }), undefined)).toBe(false);
  });
  it('follows hasManagedAlias on creation', () => {
    expect(aliasRelevantChange(undefined, role())).toBe(true);
    expect(aliasRelevantChange(undefined, role({ hasManagedAlias: false }))).toBe(false);
  });
});
