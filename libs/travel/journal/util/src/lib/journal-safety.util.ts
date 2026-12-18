import { isVideoFile } from './journal-video.util';
import { JournalState } from './journal-merge.util';
import { sectionClipKeys, sectionImageKeys, sectionTrackKey } from './journal-section.util';
import { photoFileName } from './journal-sync.util';
import { sectionImageKeysIn } from './journal-track.util';
import { FootprintView, ImageView } from './journal-view.util';

/** Where a page is safe: only on this iPad, also on another iPad, or saved on the server (spec 1.232 §5.1). */
export type JournalSafety = 'local' | 'peer' | 'server';

export interface SafetyInput {
  ownPendingSeqs: number[]; // seqs of this device's not-uploaded changes of the page
  peerHeldSeq: number; // the highest own seq any peer has acknowledged for this journal (0 = none)
  photos: { file: string; uploaded: boolean; peerHeld: boolean }[]; // the page's published files, both sizes, videos included
}

const HINT_AFTER_MS = 24 * 3600_000;

/** Waiting videos never make a page local: they follow on Wi-Fi and are not part of the safety promise. */
export function safetyOf(input: SafetyInput): JournalSafety {
  const beyondPeer = input.ownPendingSeqs.some((seq) => seq > input.peerHeldSeq);
  const photos = input.photos.filter((p) => !isVideoFile(p.file) && !p.uploaded);
  if (beyondPeer || photos.some((p) => !p.peerHeld)) return 'local';
  if (input.ownPendingSeqs.length > 0 || photos.length > 0) return 'peer';
  return 'server';
}

const RANK: Record<JournalSafety, number> = { server: 0, peer: 1, local: 2 };

/** The weakest of several states: local, then peer, then server; none = server. */
export function worstSafety(states: JournalSafety[]): JournalSafety {
  return states.reduce<JournalSafety>((worst, s) => (RANK[s] > RANK[worst] ? s : worst), 'server');
}

/**
 * The entity keys a change of this page carries: the footprint, its sections and their images and clips. A track
 * section adds its `track` entity and — with the state — the track's photos (they live in the track, not the section).
 */
export function footprintEntityKeys(fp: FootprintView, state?: JournalState): Set<string> {
  const keys = new Set<string>([fp.key]);
  for (const section of fp.sections) {
    keys.add(section.key);
    const trackKey = section.type === 'track' ? sectionTrackKey(section) : '';
    if (trackKey !== '') keys.add(trackKey);
    const images = state ? sectionImageKeysIn(state, fp.journalKey, section) : sectionImageKeys(section);
    for (const key of [...images, ...sectionClipKeys(section)]) keys.add(key);
  }
  return keys;
}

/** Photo rows of this device: `present` = the file is here, `uploaded` = it is on the server. */
export type PhotoRows = Record<string, { uploaded: boolean; present: boolean }>;

/** What the device knows about one journal's safety, loaded from SQLite (spec 1.232 §5.1). */
export interface JournalSafetyData {
  pending: { entityKey: string; deviceId: string; seq: number }[]; // the journal's records not uploaded from this device
  peerHeldSeq: number;
  peerPhotos: string[];
  photoRows: PhotoRows;
}

/**
 * The files a page holds for the safety promise: both sizes and the clip of each of its images — only for a published
 * page, since a draft's photos never leave the device (`publishedPhotoFiles`).
 */
export function footprintPhotoFiles(publishState: string, keys: Set<string>, images: Map<string, ImageView>): string[] {
  if (publishState !== 'published') return [];
  const files = new Set<string>();
  for (const key of keys) {
    const image = images.get(key);
    if (!image) continue;
    for (const path of [image.path2048, image.path400, image.videoPath ?? '']) {
      const file = photoFileName(path);
      if (file !== '') files.add(file);
    }
  }
  return [...files];
}

/**
 * The state of a set of entities (a page; `undefined` = the whole journal) and files. A waiting record another device
 * wrote is held there: at least `peer`. A file not on this iPad is not counted; one without a row yet counts as local.
 */
export function safetyOfKeys(keys: Set<string> | undefined, files: string[], data: JournalSafetyData, ownDeviceId: string): JournalSafety {
  const pending = keys ? data.pending.filter((p) => keys.has(p.entityKey)) : data.pending;
  const ownPendingSeqs = pending.filter((p) => p.deviceId === ownDeviceId).map((p) => p.seq);
  const foreign = pending.some((p) => p.deviceId !== ownDeviceId);
  const peer = new Set(data.peerPhotos);
  const photos = files.flatMap((file) => {
    const row = data.photoRows[file];
    return row && !row.present ? [] : [{ file, uploaded: row?.uploaded ?? false, peerHeld: peer.has(file) }];
  });
  return worstSafety([safetyOf({ ownPendingSeqs, peerHeldSeq: data.peerHeldSeq, photos }), foreign ? 'peer' : 'server']);
}

/**
 * The state only once this device's data for the journal is loaded: `undefined` (show nothing) before that — never a
 * «Gesichert» that nobody checked.
 */
export function knownSafety(keys: Set<string> | undefined, files: string[], data: JournalSafetyData | undefined, ownDeviceId: string): JournalSafety | undefined {
  return data ? safetyOfKeys(keys, files, data, ownDeviceId) : undefined;
}

/** Whether a clip of these files is on this iPad but not uploaded yet («Video wartet auf schnelles Netz»). */
export function waitingClip(files: string[], rows: PhotoRows): boolean {
  return files.some((file) => isVideoFile(file) && rows[file]?.present === true && !rows[file].uploaded);
}

/** True from 24 h after the page became local-only. */
export function localHintDue(localSinceMs: number | undefined, nowMs: number): boolean {
  return localSinceMs !== undefined && nowMs - localSinceMs >= HINT_AFTER_MS;
}
