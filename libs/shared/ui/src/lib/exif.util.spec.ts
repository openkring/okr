import { describe, expect, it } from 'vitest';

import { isVisibleExifTag } from './exif.util';

describe('isVisibleExifTag', () => {
  it('hides the colour profile tags and the maker note, whatever their case', () => {
    for (const tag of ['BlueMatrixColumn', 'BlueTRC', 'GreenMatrixColumn', 'GreenTRC', 'makerNote', 'MakerNote', 'MediaWhitePoint', 'RedMatrixColumn', 'RedTRC']) {
      expect(isVisibleExifTag(tag)).toBe(false);
    }
  });

  it('keeps everything else', () => {
    for (const tag of ['Make', 'Model', 'ISO', 'ColorSpace', 'MediaBlackPoint']) expect(isVisibleExifTag(tag)).toBe(true);
  });
});
