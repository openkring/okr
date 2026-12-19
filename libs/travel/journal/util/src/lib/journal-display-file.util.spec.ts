import { describe, expect, it } from 'vitest';

import { displayableFile, filesOnDevice, filesToCheckOnDevice } from './journal-display-file.util';
import { ImageView } from './journal-view.util';

const present = { 'a-2048.jpg': true as const };

describe('displayableFile', () => {
  it('iPad, file present: yes', () =>
    expect(displayableFile({ native: true, path: 'journals/j/a-2048.jpg', present, markedMissing: false })).toBe(true));
  it('iPad, file absent: no, whatever the browser marker says', () =>
    expect(displayableFile({ native: true, path: 'journals/j/b-2048.jpg', present, markedMissing: false })).toBe(false));
  it('browser, signed but not uploaded yet: no', () =>
    expect(displayableFile({ native: false, path: 'journals/j/b-2048.jpg', present: {}, markedMissing: true })).toBe(false));
  it('browser, not known yet to be missing: yes (the url service decides)', () =>
    expect(displayableFile({ native: false, path: 'journals/j/b-2048.jpg', present: {}, markedMissing: false })).toBe(true));
  it('no path: no', () => {
    expect(displayableFile({ native: true, path: undefined, present, markedMissing: false })).toBe(false);
    expect(displayableFile({ native: false, path: '', present, markedMissing: false })).toBe(false);
  });
});

describe('filesToCheckOnDevice', () => {
  const image = (key: string, videoPath?: string): ImageView =>
    ({ key, path2048: `journals/j/${key}-2048.jpg`, path400: `journals/j/${key}-400.jpg`, ...(videoPath ? { videoPath } : {}) }) as ImageView;
  const images = new Map([['a', image('a')], ['v', image('v', 'journals/j/v-video.mp4')]]);
  it('with the photos: the 2048 px files and the clips, not the thumbnails', () =>
    expect(filesToCheckOnDevice(images, true).sort()).toEqual(['a-2048.jpg', 'v-2048.jpg', 'v-video.mp4']));
  it('without the photos: the clips only', () => expect(filesToCheckOnDevice(images, false)).toEqual(['v-video.mp4']));
});

describe('filesOnDevice', () => {
  const here = (...files: string[]) => async (chunk: string[]): Promise<string[]> => chunk.filter((file) => files.includes(file));

  it('collects the answers of all chunks', async () =>
    expect(await filesOnDevice([['a', 'b'], ['c']], {}, here('a', 'c'))).toEqual({ a: true, c: true }));
  it('a file that is gone is no longer in the set', async () =>
    expect(await filesOnDevice([['a']], { a: true }, here())).toEqual({}));
  it('a failed chunk keeps what was known of its files, and the answers of the others', async () => {
    const ask = async (chunk: string[]): Promise<string[]> => {
      if (chunk.includes('b')) throw new Error('disk');
      return chunk;
    };
    expect(await filesOnDevice([['a'], ['b', 'c'], ['d']], { b: true, x: true }, ask)).toEqual({ a: true, b: true, d: true });
  });
});
