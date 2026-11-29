import { describe, expect, it } from 'vitest';
import { isReservedLocalPart, isValidLocalPart, slugLocalPart, splitAddress } from './mail-alias.util';

describe('slugLocalPart', () => {
  it.each([
    ['Präsident', 'praesident'],
    ['Chef Material', 'chef-material'],
    ['Rudern & Training', 'rudern-training'],
    ['Größe', 'groesse'],
    ['Régate', 'regate'],
    ['  --J+S Coach--  ', 'j-s-coach'],
    ['🚣', ''],
  ])('%s -> %s', (input, expected) => {
    expect(slugLocalPart(input)).toBe(expected);
  });

  it('handles decomposed umlauts', () => {
    expect(slugLocalPart('Pra\u0308sident')).toBe('praesident');
    expect(slugLocalPart('Pr\u00e4sident')).toBe('praesident');
  });

  it('cuts to 64 characters', () => {
    expect(slugLocalPart('a'.repeat(100))).toHaveLength(64);
  });
});

describe('isValidLocalPart', () => {
  it('accepts a slug', () => expect(isValidLocalPart('chef-material')).toBe(true));
  it.each(['', '-a', 'a..b', 'a@b', 'Ä'])('rejects %j', (v) => {
    expect(isValidLocalPart(v)).toBe(false);
  });
});

describe('isReservedLocalPart', () => {
  it('flags info', () => expect(isReservedLocalPart('info')).toBe(true));
  it('passes praesident', () => expect(isReservedLocalPart('praesident')).toBe(false));
  it.each(['admin', 'Administrator', 'no.reply', 'mailerdaemon', 'ssl-admin', 'support'])('reserves %s', (v) => {
    expect(isReservedLocalPart(v)).toBe(true);
  });
  it('does not reserve administration', () => expect(isReservedLocalPart('administration')).toBe(false));
});

describe('splitAddress', () => {
  it('splits', () => {
    expect(splitAddress('praesident@seeclub.ch')).toEqual({ localPart: 'praesident', domain: 'seeclub.ch' });
  });
});
