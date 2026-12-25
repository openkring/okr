import { isVideoFile } from './journal-video.util';

/** 0 = small photo (-400.jpg), 1 = other photo, 2 = video. */
export function photoRank(file: string): 0 | 1 | 2 {
  if (isVideoFile(file)) return 2;
  return file.endsWith('-400.jpg') ? 0 : 1;
}

/**
 * The upload order of every sync round (spec 1.232 §5.3): all small photos of all journals first, then large ones,
 * then videos; stable within a rank — guests see every page with a small image first, even on a slow link.
 */
export function photoUploadOrder(files: { journalKey: string; file: string }[]): { journalKey: string; file: string }[] {
  return ([0, 1, 2] as const).flatMap((rank) => files.filter((f) => photoRank(f.file) === rank));
}
