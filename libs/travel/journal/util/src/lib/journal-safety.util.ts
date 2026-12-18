import { isVideoFile } from './journal-video.util';
import { sectionClipKeys, sectionImageKeys } from './journal-section.util';
import { FootprintView } from './journal-view.util';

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

/** The entity keys a change of this page carries: the footprint, its sections and their images and clips. */
export function footprintEntityKeys(fp: FootprintView): Set<string> {
  const keys = new Set<string>([fp.key]);
  for (const section of fp.sections) {
    keys.add(section.key);
    for (const key of [...sectionImageKeys(section), ...sectionClipKeys(section)]) keys.add(key);
  }
  return keys;
}

/** True from 24 h after the page became local-only. */
export function localHintDue(localSinceMs: number | undefined, nowMs: number): boolean {
  return localSinceMs !== undefined && nowMs - localSinceMs >= HINT_AFTER_MS;
}
