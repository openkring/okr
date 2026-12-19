import { displayableFile } from './journal-display-file.util';
import { ImageView } from './journal-view.util';

/** One clip as `okr-journal-video-block` draws it; an empty `src` is drawn as «not here yet». */
export interface ClipView { key: string; poster: string; src: string; videoPath?: string; durationSec?: number }

export interface ClipViewInput {
  native: boolean;
  /** iPad: the files of the active journal that are on this device (`presentFiles` of the store) */
  present: Record<string, true>;
  /** browser: the file is signed but not in the bucket yet (`JournalFileUrlService.isMissing`) */
  isMissing: (path: string | undefined) => boolean;
  /** the url of a journal file; '' without one. On the iPad there is one whether the file is there or not. */
  urlOf: (path: string | undefined) => string;
}

/**
 * The stored clips of a video section (`properties.clips`) with poster and mp4, in the stored order.
 * The story page leaves out a clip whose record has not arrived (or that has no mp4). `everyClip` is for the editor:
 * one view per stored clip, so that the author never takes a clip for lost, and no url of a poster that is not on the iPad.
 */
export function clipViewsOf(stored: unknown, images: Map<string, ImageView>, input: ClipViewInput, everyClip = false): ClipView[] {
  if (!Array.isArray(stored)) return [];
  const shownUrl = (path: string | undefined): string =>
    displayableFile({ native: input.native, path, present: input.present, markedMissing: input.isMissing(path) }) ? input.urlOf(path) : '';
  return (stored as { label: string }[]).flatMap(({ label }): ClipView[] => {
    const image = images.get(label);
    if (image?.videoPath === undefined) return everyClip ? [{ key: label, poster: shownUrl(image?.path2048), src: '' }] : [];
    const poster = everyClip ? shownUrl(image.path2048) : input.urlOf(image.path2048);
    return [{ key: image.key, poster, src: shownUrl(image.videoPath), videoPath: image.videoPath, durationSec: image.durationSec }];
  });
}
