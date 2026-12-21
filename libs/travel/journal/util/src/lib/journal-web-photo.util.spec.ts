import { describe, expect, it } from 'vitest';
import { ANIM_FILE, exifPosition, exifTakenAt, keepsAnimation, printSize, scaledSize, shownPhotoPath, WEB_PHOTO_ACCEPT, WEB_PHOTO_MAX_BYTES, webPhotoFiles } from './journal-web-photo.util';

describe('scaledSize', () => {
  it('limits the longest edge', () => {
    expect(scaledSize({ width: 4032, height: 3024 }, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(scaledSize({ width: 3024, height: 4032 }, 400)).toEqual({ width: 300, height: 400 });
  });
  it('never enlarges', () => {
    expect(scaledSize({ width: 800, height: 600 }, 2048)).toEqual({ width: 800, height: 600 });
  });
});

describe('printSize', () => {
  it('is the smallest size that fills a bleed page', () => {
    expect(printSize({ width: 6000, height: 4000 })).toEqual({ width: 3827, height: 2551 });
  });
  it('never enlarges', () => {
    expect(printSize({ width: 2000, height: 1500 })).toEqual({ width: 2000, height: 1500 });
  });
});

describe('exifTakenAt', () => {
  it('parses the raw EXIF date', () => {
    expect(exifTakenAt('2026:10:30 14:22:05')).toBe('2026-10-30T14:22:05');
  });
  it('rejects anything else', () => {
    expect(exifTakenAt(undefined)).toBeUndefined();
    expect(exifTakenAt('')).toBeUndefined();
    expect(exifTakenAt('garbage')).toBeUndefined();
  });
});

describe('exifPosition', () => {
  it('rejects 0/0 and out of range', () => {
    expect(exifPosition(0, 0)).toBeUndefined();
    expect(exifPosition(91, 10)).toBeUndefined();
  });
  it('returns a valid pair', () => {
    expect(exifPosition(-64.8, -62.9)).toEqual({ latitude: -64.8, longitude: -62.9 });
  });
});

describe('webPhotoFiles', () => {
  it('names the three files and the GIF original', () => {
    expect(webPhotoFiles('k')).toEqual({ file400: 'k-400.jpg', file2048: 'k-2048.jpg', filePrint: 'k-print.jpg', fileAnim: 'k-anim.gif' });
    expect(ANIM_FILE.test(webPhotoFiles('a1-b2').fileAnim)).toBe(true);
  });
});

describe('animated GIFs', () => {
  it('the picker offers GIFs', () => {
    expect(WEB_PHOTO_ACCEPT.split(',')).toContain('image/gif');
  });

  it('keeps the original of a GIF within the size limit', () => {
    expect(keepsAnimation({ type: 'image/gif', name: 'a.gif', size: 1000 })).toBe(true);
    expect(keepsAnimation({ type: '', name: 'A.GIF', size: 1000 })).toBe(true);
    expect(keepsAnimation({ type: 'image/gif', name: 'a.gif', size: WEB_PHOTO_MAX_BYTES + 1 })).toBe(false);
    expect(keepsAnimation({ type: 'image/gif', name: 'a.gif', size: 0 })).toBe(false);
    expect(keepsAnimation({ type: 'image/jpeg', name: 'a.gif', size: 1000 })).toBe(false);
    expect(keepsAnimation({ type: 'image/png', name: 'a.png', size: 1000 })).toBe(false);
  });

  it('ANIM_FILE takes a plain -anim.gif name only', () => {
    expect(ANIM_FILE.test('ab-anim.gif')).toBe(true);
    expect(ANIM_FILE.test('ab.gif')).toBe(false);
    expect(ANIM_FILE.test('../ab-anim.gif')).toBe(false);
  });

  it('shows the GIF in the browser, the JPEG on the iPad or while the GIF is missing', () => {
    const gif = { path2048: 'journals/j/k-2048.jpg', animPath: 'journals/j/k-anim.gif' };
    const never = () => false;
    expect(shownPhotoPath(gif, false, never)).toBe('journals/j/k-anim.gif');
    expect(shownPhotoPath(gif, true, never)).toBe('journals/j/k-2048.jpg');
    expect(shownPhotoPath(gif, false, (p) => p === gif.animPath)).toBe('journals/j/k-2048.jpg');
    expect(shownPhotoPath({ path2048: 'journals/j/p-2048.jpg' }, false, never)).toBe('journals/j/p-2048.jpg');
    expect(shownPhotoPath(undefined, false, never)).toBeUndefined();
  });
});
