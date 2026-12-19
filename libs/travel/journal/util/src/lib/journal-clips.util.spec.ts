import { describe, expect, it } from 'vitest';

import { ClipViewInput, clipViewsOf } from './journal-clips.util';
import { ImageView } from './journal-view.util';

const clip = (key: string): ImageView =>
  ({ key, path2048: `j/${key}-2048.jpg`, path400: `j/${key}-400.jpg`, videoPath: `j/${key}-video.mp4`, durationSec: 7 }) as ImageView;
const photo = { key: 'p', path2048: 'j/p-2048.jpg', path400: 'j/p-400.jpg' } as ImageView;
const ref = (label: string) => ({ label, url: '' });
const files = (...names: string[]): Record<string, true> => Object.fromEntries(names.map((n) => [n, true as const]));
const full = (key: string) => ({ key, poster: `u:j/${key}-2048.jpg`, src: `u:j/${key}-video.mp4`, videoPath: `j/${key}-video.mp4`, durationSec: 7 });

const iPad = (present: Record<string, true>): ClipViewInput => ({ native: true, present, isMissing: () => false, urlOf: (p) => (p ? `u:${p}` : '') });
/** the url service of the browser has no url for a file that is not uploaded yet */
const browser = (...missing: string[]): ClipViewInput =>
  ({ native: false, present: {}, isMissing: (p) => missing.includes(p ?? ''), urlOf: (p) => (p && !missing.includes(p) ? `u:${p}` : '') });

const images = new Map([['a', clip('a')], ['b', clip('b')], ['p', photo]]);
const allFiles = files('a-2048.jpg', 'a-video.mp4', 'b-2048.jpg', 'b-video.mp4');

describe('clipViewsOf', () => {
  it.each([false, true])('all here: poster and mp4 of every clip in the stored order (everyClip %s)', (everyClip) => {
    expect(clipViewsOf([ref('b'), ref('a')], images, iPad(allFiles), everyClip)).toEqual([full('b'), full('a')]);
    expect(clipViewsOf([ref('b'), ref('a')], images, browser(), everyClip)).toEqual([full('b'), full('a')]);
  });

  it('record missing: left out by the story page', () =>
    expect(clipViewsOf([ref('b'), ref('x'), ref('a')], images, iPad(allFiles))).toEqual([full('b'), full('a')]));
  it('record missing: kept at its place without poster and mp4 in the editor', () =>
    expect(clipViewsOf([ref('b'), ref('x'), ref('a')], images, iPad(allFiles), true)).toEqual([full('b'), { key: 'x', poster: '', src: '' }, full('a')]));
  it('all records missing: the editor still has one view per clip', () =>
    expect(clipViewsOf([ref('x'), ref('y')], new Map(), browser(), true).map((c) => c.key)).toEqual(['x', 'y']));
  it('a record without an mp4 is no clip: left out by the story page, kept with its poster in the editor', () => {
    expect(clipViewsOf([ref('p')], images, browser())).toEqual([]);
    expect(clipViewsOf([ref('p')], images, browser(), true)).toEqual([{ key: 'p', poster: 'u:j/p-2048.jpg', src: '' }]);
  });

  it.each([false, true])('mp4 missing: poster without mp4 (everyClip %s)', (everyClip) => {
    expect(clipViewsOf([ref('a')], images, iPad(files('a-2048.jpg')), everyClip)).toEqual([{ ...full('a'), src: '' }]);
    expect(clipViewsOf([ref('a')], images, browser('j/a-video.mp4'), everyClip)).toEqual([{ ...full('a'), src: '' }]);
  });

  it('poster missing on the iPad: the editor has no poster, the story page keeps its url as before', () => {
    const input = iPad(files('a-video.mp4'));
    expect(clipViewsOf([ref('a')], images, input, true)).toEqual([{ ...full('a'), poster: '' }]);
    expect(clipViewsOf([ref('a')], images, input)).toEqual([full('a')]);
  });
  it.each([false, true])('poster missing in the browser: no poster (everyClip %s)', (everyClip) =>
    expect(clipViewsOf([ref('a')], images, browser('j/a-2048.jpg'), everyClip)).toEqual([{ ...full('a'), poster: '' }]));

  it('no stored list: nothing', () => {
    expect(clipViewsOf(undefined, images, browser(), true)).toEqual([]);
    expect(clipViewsOf('x', images, browser(), true)).toEqual([]);
  });
});
