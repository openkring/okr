import { describe, expect, it } from 'vitest';
import { activityTypeOfTags, commentTags, hasMilestoneTag, isProspectFilePath, milestoneTag, milestoneKindOfTag, prospectFilePath, prospectFilePathPrefix, safeFileName } from './prospect-file.util';

describe('prospect file util', () => {
  it('builds the private bucket path', () => {
    expect(prospectFilePath('kring', 'P1', 'F1', 'Offer.pdf')).toBe('tenant/kring/prospect/P1/files/F1-Offer.pdf');
  });
  it('keeps slashes and control characters out of the name', () => {
    expect(safeFileName('../a/b\\c.pdf')).toBe('a-b-c.pdf');
    expect(safeFileName('a\nb.txt')).toBe('a-b.txt');
  });
  it('keeps special characters out of the name', () => {
    expect(safeFileName('Offerte #3 (neu)?.pdf')).toBe('Offerte-3-neu-.pdf');
  });
  it('never returns an empty name', () => {
    expect(safeFileName('  ')).toBe('file');
    expect(safeFileName('...')).toBe('file');
  });
  it('maps a milestone kind to a tag and back', () => {
    expect(milestoneTag('website')).toBe('milestone:website');
    expect(milestoneKindOfTag('milestone:website')).toBe('website');
    expect(milestoneKindOfTag('')).toBe('');
  });

  describe('isProspectFilePath', () => {
    const ok = prospectFilePath('kring', 'P1', 'F1', 'Offer.pdf');
    it('accepts the path the builder produces', () => {
      expect(isProspectFilePath(ok, ['kring'], 'P1', 'F1')).toBe(true);
      expect(prospectFilePathPrefix('kring', 'P1', 'F1')).toBe('tenant/kring/prospect/P1/files/F1-');
    });
    it('binds the tenant to the prospect\'s tenants', () => {
      expect(isProspectFilePath(ok, ['bka'], 'P1', 'F1')).toBe(false);
      expect(isProspectFilePath(ok, ['bka', 'kring'], 'P1', 'F1')).toBe(true);
    });
    it('rejects another prospect, another file, a bare prefix, and a name with a slash', () => {
      expect(isProspectFilePath(ok, ['kring'], 'P2', 'F1')).toBe(false);
      expect(isProspectFilePath(ok, ['kring'], 'P1', 'F2')).toBe(false);
      expect(isProspectFilePath('tenant/kring/prospect/P1/files/F1-', ['kring'], 'P1', 'F1')).toBe(false);
      expect(isProspectFilePath('tenant/kring/prospect/P1/files/F1-../../x', ['kring'], 'P1', 'F1')).toBe(false);
      expect(isProspectFilePath('tenant/kring/avatar/person.p1.jpg', ['kring'], 'P1', 'F1')).toBe(false);
    });
  });
});

describe('comment tags with a milestone', () => {
  it('stores the type and the milestone comma-separated, the type alone without one', () => {
    expect(commentTags('call', 'website')).toBe('call,milestone:website');
    expect(commentTags('note')).toBe('note');
  });

  it('finds a milestone inside the tags, and no other', () => {
    expect(hasMilestoneTag('call,milestone:website', 'website')).toBe(true);
    expect(hasMilestoneTag('milestone:website', 'website')).toBe(true);
    expect(hasMilestoneTag('call,milestone:website', 'live')).toBe(false);
    expect(hasMilestoneTag('call', 'website')).toBe(false);
    expect(hasMilestoneTag(undefined, 'website')).toBe(false);
  });

  it('reads the activity type back', () => {
    expect(activityTypeOfTags('call,milestone:website')).toBe('call');
    expect(activityTypeOfTags('note')).toBe('note');
    expect(activityTypeOfTags('milestone:live')).toBe('');
    expect(activityTypeOfTags(undefined)).toBe('');
  });
});
