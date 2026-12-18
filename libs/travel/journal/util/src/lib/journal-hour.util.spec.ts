import { describe, expect, it } from 'vitest';
import { foldSpeed, hourEndsAt, hourEstimateMinutes, hourOrder, hourQueue, hourProgress, hourRank, JOURNAL_HOUR_MS } from './journal-hour.util';

describe('journal-hour.util', () => {
  it('hourRank ranks small, large and video', () => {
    expect(hourRank('a-400.jpg')).toBe(0);
    expect(hourRank('a-2048.jpg')).toBe(1);
    expect(hourRank('a-video.mp4')).toBe(2);
  });

  it('hourOrder puts every small photo of all journals first, videos last, stable', () => {
    const files = [
      { journalKey: 'A', file: 'a1-2048.jpg' },
      { journalKey: 'A', file: 'a1-400.jpg' },
      { journalKey: 'A', file: 'a2-video.mp4' },
      { journalKey: 'B', file: 'b1-2048.jpg' },
      { journalKey: 'B', file: 'b1-400.jpg' },
    ];
    expect(hourOrder(files).map((f) => f.file)).toEqual(['a1-400.jpg', 'b1-400.jpg', 'a1-2048.jpg', 'b1-2048.jpg', 'a2-video.mp4']);
  });

  it('hourQueue uses assumed bytes for unknown sizes', () => {
    const q = hourQueue(3, [{ file: 'a-400.jpg' }, { file: 'a-2048.jpg', bytes: 1_000_000 }, { file: 'a-video.mp4' }, { file: 'b-video.mp4', bytes: 5_000_000 }]);
    expect(q.records).toBe(3);
    expect(q.small).toEqual({ count: 1, bytes: 40_000 });
    expect(q.large).toEqual({ count: 1, bytes: 1_000_000 });
    expect(q.videos).toEqual({ count: 2, bytes: 5_000_000 });
    expect(hourQueue(0, [{ file: 'x-2048.jpg' }]).large.bytes).toBe(600_000);
  });

  it('hourEstimateMinutes is undefined without a speed and rounds up', () => {
    const q = hourQueue(0, [{ file: 'a-2048.jpg', bytes: 6_000_000 }]);
    expect(hourEstimateMinutes(q, undefined)).toBeUndefined();
    expect(hourEstimateMinutes(q, 100_000)).toBe(1);
    expect(hourEstimateMinutes(q, 99_000)).toBe(2);
  });

  it('foldSpeed ignores NaN and infinite samples', () => {
    expect(foldSpeed(80_000, NaN, 10_000)).toBe(80_000);
    expect(foldSpeed(80_000, 1_000_000, NaN)).toBe(80_000);
    expect(foldSpeed(undefined, Infinity, 10_000)).toBeUndefined();
  });

  it('hourRank of a non-video file with an unknown suffix is 1', () => {
    expect(hourRank('x.jpg')).toBe(1);
  });

  it('foldSpeed ignores small or short samples and averages with the previous one', () => {
    expect(foldSpeed(undefined, 100_000, 10_000)).toBeUndefined();
    expect(foldSpeed(80_000, 1_000_000, 4_000)).toBe(80_000);
    expect(foldSpeed(undefined, 1_000_000, 10_000)).toBe(100_000);
    expect(foldSpeed(100_000, 1_000_000, 5_000)).toBe(150_000);
  });

  it('hourEndsAt adds an hour or a valid override', () => {
    expect(hourEndsAt(0, undefined)).toBe(JOURNAL_HOUR_MS);
    expect(hourEndsAt(0, '10')).toBe(600_000);
    expect(hourEndsAt(0, 'x')).toBe(JOURNAL_HOUR_MS);
    expect(hourEndsAt(0, '0')).toBe(JOURNAL_HOUR_MS);
  });

  it('hourProgress is true only when items or bytes dropped', () => {
    const a = hourQueue(2, [{ file: 'a-400.jpg', bytes: 1000 }, { file: 'b-2048.jpg', bytes: 5000 }]);
    expect(hourProgress(a, a)).toBe(false);
    expect(hourProgress(a, hourQueue(1, [{ file: 'a-400.jpg', bytes: 1000 }, { file: 'b-2048.jpg', bytes: 5000 }]))).toBe(true);
    expect(hourProgress(a, hourQueue(2, [{ file: 'b-2048.jpg', bytes: 5000 }]))).toBe(true);
    expect(hourProgress(a, hourQueue(2, [{ file: 'a-400.jpg', bytes: 1000 }, { file: 'b-2048.jpg', bytes: 4000 }]))).toBe(true);
    expect(hourProgress(a, hourQueue(3, [{ file: 'a-400.jpg', bytes: 1000 }, { file: 'b-2048.jpg', bytes: 5000 }]))).toBe(false);
  });
});
