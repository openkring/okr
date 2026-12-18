import { isVideoFile } from './journal-video.util';

/** The one Starlink hour a day. */
export const JOURNAL_HOUR_MS = 60 * 60 * 1000;

const MIN_SAMPLE_BYTES = 200_000;
const MIN_SAMPLE_MS = 5_000;

/** Bytes assumed for a file of unknown size, by rank (videos of unknown size add nothing). */
export const ASSUMED_BYTES: Record<0 | 1 | 2, number> = { 0: 40_000, 1: 600_000, 2: 0 };

/** 0 = small photo (-400.jpg), 1 = other photo, 2 = video. */
export function hourRank(file: string): 0 | 1 | 2 {
  if (isVideoFile(file)) return 2;
  return file.endsWith('-400.jpg') ? 0 : 1;
}

/** All small photos of all journals first, then large ones, then videos; stable within a rank. */
export function hourOrder(files: { journalKey: string; file: string }[]): { journalKey: string; file: string }[] {
  return ([0, 1, 2] as const).flatMap((rank) => files.filter((f) => hourRank(f.file) === rank));
}

export interface HourQueue {
  records: number;
  small: { count: number; bytes: number };
  large: { count: number; bytes: number };
  videos: { count: number; bytes: number };
}

export function hourQueue(records: number, files: { file: string; bytes?: number }[]): HourQueue {
  const queue: HourQueue = { records, small: { count: 0, bytes: 0 }, large: { count: 0, bytes: 0 }, videos: { count: 0, bytes: 0 } };
  for (const f of files) {
    const rank = hourRank(f.file);
    const part = rank === 0 ? queue.small : rank === 1 ? queue.large : queue.videos;
    part.count += 1;
    part.bytes += f.bytes ?? ASSUMED_BYTES[rank];
  }
  return queue;
}

/** Minutes the queue needs at the measured speed; undefined while no speed is known. */
export function hourEstimateMinutes(queue: HourQueue, bytesPerSecond: number | undefined): number | undefined {
  if (!bytesPerSecond || bytesPerSecond <= 0) return undefined;
  const total = queue.small.bytes + queue.large.bytes + queue.videos.bytes;
  return Math.ceil(total / bytesPerSecond / 60);
}

/** Folds a measured upload (bytes in ms) into the running speed; short or small samples are ignored. */
export function foldSpeed(previous: number | undefined, bytes: number, ms: number): number | undefined {
  if (!Number.isFinite(bytes) || !Number.isFinite(ms)) return previous;
  if (bytes < MIN_SAMPLE_BYTES || ms < MIN_SAMPLE_MS) return previous;
  const sample = bytes / (ms / 1000);
  return previous === undefined ? sample : (previous + sample) / 2;
}

/** End of the hour that started at startMs; overrideMinutes (a positive integer string) shortens it for tests. */
export function hourEndsAt(startMs: number, overrideMinutes: string | undefined): number {
  const n = overrideMinutes !== undefined && /^\d+$/.test(overrideMinutes.trim()) ? Number(overrideMinutes) : 0;
  return startMs + (n > 0 ? n * 60_000 : JOURNAL_HOUR_MS);
}

const itemsOf = (q: HourQueue): number => q.records + q.small.count + q.large.count + q.videos.count;
const bytesOf = (q: HourQueue): number => q.small.bytes + q.large.bytes + q.videos.bytes;

/** True when a round got something through: fewer waiting items or fewer waiting bytes than before. */
export function hourProgress(before: HourQueue, after: HourQueue): boolean {
  return itemsOf(after) < itemsOf(before) || bytesOf(after) < bytesOf(before);
}
