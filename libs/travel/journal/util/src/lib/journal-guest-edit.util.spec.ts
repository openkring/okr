import { describe, expect, it } from 'vitest';
import { editGuestPages, footerSelectOptions, guestPageLabels } from './journal-guest-edit.util';
import { GUEST_PAGES_MAX } from './journal-guest-link.util';

const ORIGINS = ['https://app.example.ch'];
const A = '/private/a/c-contentpage';
const B = '/private/b/c-contentpage';

describe('editGuestPages', () => {
  const edit = (current: string[], emitted: string[]) => editGuestPages(current, emitted, ORIGINS);

  it('stores the path of a pasted address', () => {
    expect(edit([A], [A, 'https://app.example.ch/private/b'])).toEqual({ paths: [A, B], problem: '' });
  });

  it('refuses an address that is no page of this app', () => {
    expect(edit([A], [A, 'https://other.ch/private/b'])).toEqual({ paths: [A], problem: 'invalid' });
  });

  it('does not add a page a second time', () => {
    expect(edit([A], [A, `https://app.example.ch${A}`])).toEqual({ paths: [A], problem: '' });
    expect(edit([A], [A, '/private/a/other'])).toEqual({ paths: [A], problem: '' });
  });

  it('keeps a removal and a new order', () => {
    expect(edit([A, B], [B, A])).toEqual({ paths: [B, A], problem: '' });
    expect(edit([A, B], [B])).toEqual({ paths: [B], problem: '' });
  });

  it('refuses a page beyond the limit', () => {
    const full = Array.from({ length: GUEST_PAGES_MAX }, (_, i) => `/private/p${i}/c-contentpage`);
    expect(edit(full, [...full, B])).toEqual({ paths: full, problem: 'max' });
  });

  it('returns a new list, so a refused entry is taken out of the control again', () => {
    const current = [A];
    expect(edit(current, [A, 'nonsense']).paths).not.toBe(current);
  });
});

describe('guestPageLabels', () => {
  it('shows the title, and the path with the hint when guests see no page', () => {
    expect(guestPageLabels([{ url: A, title: 'Antarctica' }, { url: B, title: '' }], 'hidden')).toEqual({
      [A]: { title: 'Antarctica' },
      [B]: { title: B, subTitle: 'hidden' },
    });
  });
});

describe('footerSelectOptions', () => {
  const footers = [{ key: 'footer-1', name: 'Reise' }];

  it('puts «none» first', () => {
    expect(footerSelectOptions(footers, '', 'None', 'Unknown')).toEqual({ keys: ['', 'footer-1'], labels: ['None', 'Reise'] });
    expect(footerSelectOptions(footers, 'footer-1', 'None', 'Unknown').keys).toEqual(['', 'footer-1']);
  });

  it('keeps a stored footer that is not in the list', () => {
    expect(footerSelectOptions([], 'footer-9', 'None', 'Unknown')).toEqual({ keys: ['', 'footer-9'], labels: ['None', 'Unknown'] });
  });
});
