import { describe, expect, it } from 'vitest';
import { photoRank, photoUploadOrder } from './journal-photo-order.util';

describe('journal-photo-order.util', () => {
  it('photoRank ranks small, large and video', () => {
    expect(photoRank('a-400.jpg')).toBe(0);
    expect(photoRank('a-2048.jpg')).toBe(1);
    expect(photoRank('a-video.mp4')).toBe(2);
  });

  it('photoRank of a non-video file with an unknown suffix is 1', () => {
    expect(photoRank('x.jpg')).toBe(1);
  });

  it('photoUploadOrder puts every small photo of all journals first, videos last, stable', () => {
    const files = [
      { journalKey: 'A', file: 'a1-2048.jpg' },
      { journalKey: 'A', file: 'a1-400.jpg' },
      { journalKey: 'A', file: 'a2-video.mp4' },
      { journalKey: 'B', file: 'b1-2048.jpg' },
      { journalKey: 'B', file: 'b1-400.jpg' },
    ];
    expect(photoUploadOrder(files).map((f) => f.file)).toEqual(['a1-400.jpg', 'b1-400.jpg', 'a1-2048.jpg', 'b1-2048.jpg', 'a2-video.mp4']);
  });
});
