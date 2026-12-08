import { describe, expect, it } from 'vitest';
import { isProspectFilePath, milestoneFileTag, milestoneKindOfTag, prospectFilePath, prospectFilePathPrefix, safeFileName } from './prospect-file.util';

describe('prospect file util', () => {
  it('builds the private bucket path', () => {
    expect(prospectFilePath('kring', 'P1', 'F1', 'Offer.pdf')).toBe('tenant/kring/prospect/P1/files/F1-Offer.pdf');
  });
  it('keeps slashes and control characters out of the name', () => {
    expect(safeFileName('../a/b\\c.pdf')).toBe('_a_b_c.pdf');
    expect(safeFileName('a\nb.txt')).toBe('a_b.txt');
  });
  it('never returns an empty name', () => {
    expect(safeFileName('  ')).toBe('file');
    expect(safeFileName('...')).toBe('file');
  });
  it('maps a milestone kind to a tag and back', () => {
    expect(milestoneFileTag('website')).toBe('milestone:website');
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
