import { describe, expect, it } from 'vitest';
import { avatarRef, iconRef, isImageRef, parseImageRef } from './image-ref.util';

describe('image-ref.util', () => {
  describe('parseImageRef', () => {
    it('parses an avatar person reference', () => {
      expect(parseImageRef('avatar:person.4fK2')).toEqual({ kind: 'avatar', key: 'person.4fK2' });
    });

    it('parses an avatar org reference', () => {
      expect(parseImageRef('avatar:org.scs')).toEqual({ kind: 'avatar', key: 'org.scs' });
    });

    it('parses an icon reference with a qualified name', () => {
      expect(parseImageRef('icon:filetypes:pdf')).toEqual({ kind: 'icon', key: 'filetypes:pdf' });
    });

    it('parses a plain icon reference', () => {
      expect(parseImageRef('icon:sailing')).toEqual({ kind: 'icon', key: 'sailing' });
    });

    it.each(['https://x/y.jpg', 'http://x/y.jpg'])('classifies %s as http', (url) => {
      expect(parseImageRef(url)).toEqual({ kind: 'http', key: url });
    });

    it('classifies a storage path as path with the input as key', () => {
      expect(parseImageRef('tenant/scs/a.jpg')).toEqual({ kind: 'path', key: 'tenant/scs/a.jpg' });
    });

    it.each(['', undefined])('classifies %j as empty', (url) => {
      expect(parseImageRef(url)).toEqual({ kind: 'empty', key: '' });
    });

    it.each(['avatar:', 'icon:'])('classifies the key-less %s as empty', (url) => {
      expect(parseImageRef(url)).toEqual({ kind: 'empty', key: '' });
    });
  });

  describe('avatarRef', () => {
    it('builds an avatar reference for a person', () => {
      expect(avatarRef('person', 'k')).toBe('avatar:person.k');
    });

    it('builds an avatar reference for an org', () => {
      expect(avatarRef('org', 'scs')).toBe('avatar:org.scs');
    });

    it('round-trips through parseImageRef', () => {
      expect(parseImageRef(avatarRef('person', 'k'))).toEqual({ kind: 'avatar', key: 'person.k' });
    });
  });

  describe('iconRef', () => {
    it('builds an icon reference', () => {
      expect(iconRef('filetypes:pdf')).toBe('icon:filetypes:pdf');
    });

    it('round-trips through parseImageRef', () => {
      expect(parseImageRef(iconRef('sailing'))).toEqual({ kind: 'icon', key: 'sailing' });
    });
  });

  describe('isImageRef', () => {
    it.each(['avatar:person.k', 'icon:sailing'])('is true for %s', (url) => {
      expect(isImageRef(url)).toBe(true);
    });

    it.each(['https://x/y.jpg', 'tenant/scs/a.jpg', '', undefined, 'avatar:', 'icon:'])('is false for %j', (url) => {
      expect(isImageRef(url)).toBe(false);
    });
  });
});
