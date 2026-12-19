import { describe, expect, it } from 'vitest';

import { ARTICLE_BLOCK_TYPES, MAIL_BLOCK_TYPES } from '@okr/shared-models';

import { ARTICLE_PROFILE, JOURNAL_PROFILE, MAIL_PROFILE, mailProfileOf } from './editor-profile';

describe('editor profiles', () => {
  it('an article keeps the editor of 1.175', () => {
    expect(ARTICLE_PROFILE).toEqual({
      kind: 'article', types: ['text', 'image', 'gallery', 'button', 'columns', 'callout', 'divider', 'space', 'before-after'], columnTypes: ['text', 'image', 'button'],
      devices: ['mobile', 'tablet', 'desktop'], width: { mobile: 390, tablet: 768, desktop: 1100 }, padding: 0,
      tones: ['primary', 'secondary', 'tertiary', 'neutral'], galleryPairs: false, imageAction: 'all', stackReverse: true, placeholders: true, fixedParts: false,
    });
    expect(ARTICLE_PROFILE.types).toBe(ARTICLE_BLOCK_TYPES);
  });

  it('a mail has events, two devices and two tones', () => {
    expect(MAIL_PROFILE).toEqual({
      kind: 'mail', types: MAIL_BLOCK_TYPES, columnTypes: ['text', 'image', 'button'], devices: ['mobile', 'desktop'], width: { mobile: 390, desktop: 500 }, padding: 30,
      tones: ['primary', 'neutral'], galleryPairs: true, imageAction: 'link', stackReverse: false, placeholders: false, fixedParts: false,
    });
  });

  it('a journal article is an article of fixed parts: text and photos only, nothing in columns', () => {
    expect(JOURNAL_PROFILE).toEqual({ ...ARTICLE_PROFILE, kind: 'journal', types: ['text', 'image', 'gallery'], columnTypes: [], fixedParts: true });
  });
});

describe('mailProfileOf', () => {
  it('widens the desktop canvas to the layout, keeps the phone', () => {
    const wide = mailProfileOf(700);
    expect(wide.width).toEqual({ mobile: 390, desktop: 700 });
    expect(wide.padding).toBe(MAIL_PROFILE.padding);
  });

  it('is the mail profile itself for the normal or no width', () => {
    expect(mailProfileOf(500)).toBe(MAIL_PROFILE);
    expect(mailProfileOf(0)).toBe(MAIL_PROFILE);
  });

  it('offers the Anmeldung only when the Versand may ask about events', () => {
    expect(MAIL_PROFILE.types).toContain('registration');
    expect(MAIL_PROFILE.columnTypes).not.toContain('registration');
    const without = mailProfileOf(500, false);
    expect(without.types).toEqual(MAIL_PROFILE.types.filter((type) => type !== 'registration'));
    expect(mailProfileOf(700, false).width).toEqual({ mobile: 390, desktop: 700 });
  });
});
