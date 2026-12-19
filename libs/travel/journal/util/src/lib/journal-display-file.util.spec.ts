import { describe, expect, it } from 'vitest';

import { displayableFile, filesToCheckOnDevice } from './journal-display-file.util';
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
  it('lists the 2048 px files and the clips, not the thumbnails', () => {
    const images = new Map([['a', image('a')], ['v', image('v', 'journals/j/v-video.mp4')]]);
    expect(filesToCheckOnDevice(images).sort()).toEqual(['a-2048.jpg', 'v-2048.jpg', 'v-video.mp4']);
  });
});
