import { describe, expect, it } from 'vitest';
import { milestoneFileTag, milestoneKindOfTag, prospectFilePath, safeFileName } from './prospect-file.util';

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
});
