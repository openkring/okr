import { beforeEach, describe, expect, it } from 'vitest';
import { AvatarInfo } from '@okr/shared-models';
import { DEFAULT_JASS_CONFIG } from './jass.config';
import { addHand, createGame, totals } from './jass.engine';
import { JASS_ARCHIVE_KEY, JASS_ARCHIVE_MAX, jassUserKey, parsePending, parseStoredGame, prependToJassArchive, readStored } from './jass.storage';

const p = (n: number) => ({ avatar: { key: 'k' + n, name1: '', name2: 'P' + n, label: '', modelType: 'person' } as AvatarInfo });
const game = addHand(
  createGame('schieber', [p(0), p(1), p(2), p(3)], DEFAULT_JASS_CONFIG, { id: 'g', now: 't' }),
  { trumpMakerIdx: 0, trump: 'eicheln', cardPoints: { a: 100, b: 57 }, weis: {} },
);
const clone = () => JSON.parse(JSON.stringify(game));

describe('parseStoredGame', () => {
  it('accepts a game written by the store', () => {
    const g = parseStoredGame(clone());
    expect(g).not.toBeNull();
    expect(totals(g!)).toEqual({ a: 100, b: 57 });
  });

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['an unknown variant', { ...clone(), variant: 'molotow' }],
    ['a null hand', { ...clone(), hands: [null] }],
    ['a hand without weis', { ...clone(), hands: [{ trumpMakerIdx: 0, trump: 'eicheln', cardPoints: {} }] }],
    ['a hand without cardPoints', { ...clone(), hands: [{ trumpMakerIdx: 0, trump: 'eicheln', weis: {} }] }],
    ['a side without playerIdx', { ...clone(), sides: [{ id: 'a' }, { id: 'b', playerIdx: [1, 3] }] }],
    ['a side pointing past the players', { ...clone(), sides: [{ id: 'a', playerIdx: [0, 7] }, { id: 'b', playerIdx: [1, 3] }] }],
    ['a player without avatar', { ...clone(), players: [{}, p(1), p(2), p(3)] }],
  ])('rejects %s instead of crashing later', (_label, raw) => {
    expect(parseStoredGame(raw)).toBeNull();
  });

  it('keeps valid tapped strokes and drops damaged ones', () => {
    const chalks = [
      { sideId: 'a', unit: 50, afterHand: 1 }, { sideId: 'x', unit: 50, afterHand: 1 },
      { sideId: 'b', unit: 30, afterHand: 0 }, { sideId: 'b', unit: 20, afterHand: 9 }, null,
    ];
    expect(parseStoredGame({ ...clone(), chalks })!.chalks).toEqual([{ sideId: 'a', unit: 50, afterHand: 1 }]);
    expect(parseStoredGame({ ...clone(), chalks: 'junk' })!.chalks).toEqual([]);
  });

  it('repairs a broken config inside an otherwise valid game', () => {
    expect(parseStoredGame({ ...clone(), config: 'junk' })!.config).toEqual(DEFAULT_JASS_CONFIG);
  });
});

describe('parsePending', () => {
  const diff = createGame('differenzler', [p(0), p(1), p(2)], DEFAULT_JASS_CONFIG, { id: 'd', now: 't' });
  it('keeps announcements that fit the running Differenzler', () => {
    expect(parsePending([50, 50, 57], diff)).toEqual([50, 50, 57]);
  });
  it('drops announcements of the wrong length, variant or range', () => {
    expect(parsePending([50, 50], diff)).toBeNull();
    expect(parsePending([50, 50, 200], diff)).toBeNull();
    expect(parsePending([50, 50, 57], game)).toBeNull();
    expect(parsePending([50, 50, 57], null)).toBeNull();
    expect(parsePending('x', diff)).toBeNull();
  });
});

describe('prependToJassArchive', () => {
  const uid = 'u1';
  const key = jassUserKey(JASS_ARCHIVE_KEY, uid);
  const avatar = (n: string): AvatarInfo => ({ key: n, name1: n, name2: '', modelType: 'person', type: '', subType: '', label: n }) as AvatarInfo;
  const game = (id: string) => ({ ...createGame('schieber', ['a', 'b', 'c', 'd'].map(n => ({ avatar: avatar(n) })), DEFAULT_JASS_CONFIG, { id, now: '20261211120000' }), finishedAt: '20261211130000' });
  const stored = () => JSON.parse(localStorage.getItem(key) ?? 'null') as { id: string }[];

  beforeEach(() => localStorage.clear());

  it('adds a game once, newest first', () => {
    expect(prependToJassArchive(uid, game('g1'))).toBe(true);
    prependToJassArchive(uid, game('g2'));
    prependToJassArchive(uid, game('g1'));
    expect(stored().map(g => g.id)).toEqual(['g1', 'g2']);
  });

  it('keeps at most 20 games', () => {
    for (let i = 0; i < 25; i++) prependToJassArchive(uid, game('g' + i));
    expect(stored()).toHaveLength(JASS_ARCHIVE_MAX);
    expect(stored()[0].id).toBe('g24');
  });

  it('treats a corrupt archive as empty', () => {
    localStorage.setItem(key, '{"not":"an array"}');
    prependToJassArchive(uid, game('g1'));
    expect(stored().map(g => g.id)).toEqual(['g1']);
  });
});

describe('readStored', () => {
  beforeEach(() => localStorage.clear());

  it('treats a value that does not parse as missing, without flagging storage as broken', () => {
    localStorage.setItem('k', '{broken');
    const flag = { ok: true };
    expect(readStored('k', flag)).toBeNull();
    expect(flag.ok).toBe(true);
  });
});
