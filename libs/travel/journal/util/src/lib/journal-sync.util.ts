import { JournalChange } from '@okr/shared-models';

import { withCheckedBases } from './journal-change.util';
import type { JournalState } from './journal-merge.util';
import { sectionClipKeys, sectionImageKeys } from './journal-section.util';
import { acceptRecord } from './journal-server.util';
import { sectionImageKeysIn } from './journal-track.util';
import { isVideoFile } from './journal-video.util';
import { FootprintView, ImageView } from './journal-view.util';

/**
 * The rules of the Firebase sync (spec 1.113 §5.3, plan 4), kept pure so they are tested here and the
 * JournalSyncService only moves data.
 */
export const UPLOAD_PAGE = 200;
export const DOWNLOAD_PAGE = 500;
/** Downloads start this far before the cursor: a record committed a moment earlier may become visible later. */
export const CURSOR_OVERLAP_MS = 60_000;

/**
 * How photo files move through Firebase: 'all' = up and down; 'uploadOnly' = publish own photos, never
 * download (on board: the other iPad's photos come over the local network, plan 5); 'paused' = neither.
 * Text records always sync.
 */
export type JournalPhotoMode = 'all' | 'uploadOnly' | 'paused';
export const JOURNAL_PHOTO_MODES: JournalPhotoMode[] = ['all', 'uploadOnly', 'paused'];

/** The stored mode; a device from before the three modes kept only `photosPaused = '1'`. */
export function parsePhotoMode(stored: string | undefined, legacyPaused: string | undefined): JournalPhotoMode {
  if (stored === 'all' || stored === 'uploadOnly' || stored === 'paused') return stored;
  return legacyPaused === '1' ? 'paused' : 'all';
}

export function pagesOf<T>(items: T[], size: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size));
  return pages;
}

/**
 * At most one `run` at a time: requests that come during a run lead to exactly one more run after it, so the last run
 * always starts after the last request. The promise ends with the last of these runs; a run that fails ends like any other.
 */
export function coalesced(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  const loop = async (): Promise<void> => {
    do {
      again = false;
      await run().catch(() => undefined);
    } while (again);
    running = undefined; // in the same step as the last look at `again`: no request falls between the two
  };
  return () => {
    if (running) again = true;
    else running = loop();
    return running;
  };
}

export function downloadStart(cursorMs: number | undefined): number {
  return cursorMs === undefined ? 0 : Math.max(0, cursorMs - CURSOR_OVERLAP_MS);
}

/** The cursor moves only past records that are stored, and never back. */
export function advanceCursor(cursorMs: number | undefined, storedUploadTimes: number[]): number | undefined {
  const max = storedUploadTimes.reduce((m, t) => Math.max(m, t), cursorMs ?? 0);
  return max === 0 ? cursorMs : max;
}

/**
 * What a failed record upload means. A record is only ever created, so `permission-denied` on a record
 * that already exists is a retry after a lost response: it counts as uploaded. Denied on a missing record
 * means «not (yet) allowed»: while the journal doc is missing too, the journal is not materialised yet —
 * stop this journal for this round (the caller retries once); when the journal exists, only this record is
 * refused — skip it for this round, it stays pending. `journalOnServer` is false whenever the caller cannot read the journal doc (not an author), so that case stays `stop`. Anything else (offline, quota) is retried in the next round.
 */
export type UploadOutcome = 'uploaded' | 'stop' | 'skip' | 'retry';

export function classifyUploadError(code: string | undefined, existsOnServer: boolean, journalOnServer: boolean): UploadOutcome {
  if (existsOnServer) return 'uploaded';
  if (code !== 'permission-denied') return 'retry';
  return journalOnServer ? 'skip' : 'stop';
}

/** The records still to upload this round: not in a stopped journal and not skipped (refused) this round. */
export function nextPending(pending: JournalChange[], stopped: Set<string>, skipped: Set<string>): JournalChange[] {
  return pending.filter((c) => !stopped.has(c.journalKey) && !skipped.has(c.id));
}

/** The file name of a device path (`journals/<jk>/<uuid>-400.jpg` → `<uuid>-400.jpg`). */
export function photoFileName(path: string): string {
  return path.split('/').pop() ?? '';
}

/**
 * Photo files that go to Firebase (spec §5.3): both sizes of every image shown in a published
 * footprint. Drafts and originals stay on the device. With the journal `state`, a track section's photos (held by its
 * `track` entity, spec 1.154 §6) count too.
 */
export function publishedPhotoFiles(footprints: FootprintView[], images: Map<string, ImageView>, state?: JournalState): string[] {
  return photoFilesOf(footprints.filter((f) => f.publishState === 'published'), images, state);
}

/**
 * Whether a draft holds a photo that is not known to be uploaded: it waits until the footprint is published, so the sync
 * has nothing to do for it and would otherwise only say «synchronised». `rows` = the photo rows of this device; a photo
 * that is not on this device counts too (it waits on another one). Clips have their own line.
 */
export function hasWaitingDraftPhotos(footprints: FootprintView[], images: Map<string, ImageView>, rows: Record<string, { uploaded: boolean }>, state?: JournalState): boolean {
  const published = new Set(publishedPhotoFiles(footprints, images, state));
  return photoFilesOf(footprints.filter((f) => f.publishState !== 'published'), images, state)
    .some((file) => !isVideoFile(file) && !published.has(file) && !rows[file]?.uploaded);
}

function photoFilesOf(footprints: FootprintView[], images: Map<string, ImageView>, state?: JournalState): string[] {
  const files = new Set<string>();
  for (const footprint of footprints) {
    for (const section of footprint.sections) {
      for (const key of [...(state ? sectionImageKeysIn(state, footprint.journalKey, section) : sectionImageKeys(section)), ...sectionClipKeys(section)]) {
        const image = images.get(key);
        if (!image) continue;
        for (const path of [image.path2048, image.path400, image.videoPath ?? '']) {
          const file = photoFileName(path);
          if (file !== '') files.add(file);
        }
      }
    }
  }
  return [...files];
}

/** Every photo file the journal's images name — what a device should hold to show the whole journal. */
export function allPhotoFiles(images: Map<string, ImageView>): string[] {
  const files = new Set<string>();
  for (const image of images.values()) {
    for (const path of [image.path2048, image.path400, image.videoPath ?? '']) {
      const file = photoFileName(path);
      if (file !== '') files.add(file);
    }
  }
  return [...files];
}

/**
 * Calls `fn` up to `tries` times; after the n-th failure it waits `baseMs` × 2^(n-1) (2 s, 4 s …) before the next try.
 * The last failure is thrown. `sleep` is replaceable for tests.
 */
export async function retryWithBackoff<T>(fn: () => Promise<T>, tries: number, baseMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= tries) throw error;
      await sleep(baseMs * 2 ** (attempt - 1));
    }
  }
}

/**
 * Whether a journal doc counts as one this person writes in from this app: not archived, `personKey` among its
 * `authorKeys` and this app's tenant among its `tenants`. The journal callables (peer secret, photos) check the
 * same and refuse the rest (spec 1.228 §5, D2): a person shared by two tenants' logins sees the other tenant's
 * journals in the author query, and its calls there were refused every sync round.
 */
export function isAuthoredJournal(data: Record<string, unknown> | undefined, personKey: string, tenantId: string): boolean {
  if (!data || data['isArchived'] === true || personKey === '' || tenantId === '') return false;
  const authors = data['authorKeys'];
  const tenants = data['tenants'];
  return Array.isArray(authors) && authors.includes(personKey) && Array.isArray(tenants) && tenants.includes(tenantId);
}

/** How long a device trusts its last peer-secret fetch for one journal (spec 1.154 §9). */
export const PEER_SECRET_REFRESH_MS = 10 * 60 * 1000;

/** Whether the peer secret must be fetched now: always without a cached secret, else at most once per `PEER_SECRET_REFRESH_MS`. */
export function shouldRefreshPeerSecret(cached: string | undefined, lastRefreshMs: number | undefined, nowMs: number): boolean {
  if (!cached) return true;
  return lastRefreshMs === undefined || nowMs - lastRefreshMs >= PEER_SECRET_REFRESH_MS || nowMs < lastRefreshMs;
}

/**
 * A `journal-changes` document as the browser reads it (web view, plan 8): the server's `uploadedAt` and
 * `tenants` are dropped, and a record the device merge would refuse (`acceptRecord`: bad hlc, or a clock more
 * than a day after its upload) is `undefined`. `uploadedAtMs` undefined = not stamped yet, judged against now.
 * A malformed `bases` is dropped (the record counts as legacy).
 */
export function remoteChangeOf(data: Record<string, unknown>, uploadedAtMs: number | undefined): JournalChange | undefined {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { uploadedAt, tenants, ...rest } = data;
  const change = withCheckedBases(rest) as unknown as JournalChange;
  return acceptRecord(change, uploadedAtMs ?? Date.now()) ? change : undefined;
}
