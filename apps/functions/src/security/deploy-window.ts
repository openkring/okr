// The deploy / maintenance window (spec 1.228, Plan E): while one of our own scripts deploys or
// migrates, the infrastructure rules C1-C3 only record an activity and the automatic project lock
// stays off. The scripts (scripts/security-window.mjs) write `security-counters/deployWindow`:
//   { kind, from, until, previous? }   ISO UTC strings, `previous` has the same shape.
//
// - Ask with the TIME OF THE ACT (the audit entry's timestamp), not the processing time: an entry
//   can arrive minutes after the act, and closing a window only moves `until` to the close moment.
// - Fail-closed: a missing, unreadable, malformed or expired doc, or a slow read, means no window.
// - A window counts for at most MAX_WINDOW_MINUTES after `from`, whatever `until` says.
import { getFirestore } from 'firebase-admin/firestore';
import { SecurityCountersCollection } from '@okr/shared-models';

export type WindowKind = 'deploy' | 'maintenance';

export const DEPLOY_WINDOW_DOC = 'deployWindow';
export const MAX_WINDOW_MINUTES = 120;
/** the read of the window doc gives up after this long and counts as no window */
export const WINDOW_READ_MS = 2000;

const KINDS: readonly string[] = ['deploy', 'maintenance'];

const timeOf = (v: unknown): number =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : Number.NaN;

/** the kind of `window` when it covers `atMs`, else null; a malformed window never covers anything */
function kindAt(window: unknown, atMs: number): WindowKind | null {
  if (!window || typeof window !== 'object') return null;
  const { kind, from, until } = window as Record<string, unknown>;
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return null;
  const f = timeOf(from);
  const u = timeOf(until);
  if (Number.isNaN(f) || Number.isNaN(u) || u <= f) return null;
  const end = Math.min(u, f + MAX_WINDOW_MINUTES * 60_000);
  return atMs >= f && atMs <= end ? (kind as WindowKind) : null;
}

/** The kind of window (current or previous) that covers `data` at `atMs`; pure. */
export function windowKindAt(data: unknown, atMs: number): WindowKind | null {
  if (!data || typeof data !== 'object' || Number.isNaN(atMs)) return null;
  return kindAt(data, atMs) ?? kindAt((data as { previous?: unknown }).previous, atMs);
}

/** `none`: read, and no window covers the time. `unknown`: the read failed or took too long, or the time is invalid. */
export type WindowState = WindowKind | 'none' | 'unknown';

/**
 * The window at `now` (the audit entry's time), telling «no window» from «not known»: whoever acts on there being
 * no window (the automatic lock) needs a positive `none`. Never throws, never waits longer than `timeoutMs`.
 */
export async function windowStateAt(now: Date | string | number, timeoutMs = WINDOW_READ_MS): Promise<WindowState> {
  try {
    const atMs = now instanceof Date ? now.getTime() : typeof now === 'string' ? Date.parse(now) : now;
    if (typeof atMs !== 'number' || Number.isNaN(atMs)) return 'unknown';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'unknown'>((resolve) => { timer = setTimeout(() => resolve('unknown'), timeoutMs); });
    try {
      const read = getFirestore().collection(SecurityCountersCollection).doc(DEPLOY_WINDOW_DOC).get()
        .then((snap): WindowState => (snap.exists ? windowKindAt(snap.data(), atMs) : null) ?? 'none');
      return await Promise.race([read, timeout]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return 'unknown';
  }
}

/** The kind of the window open at `now`, or null (none, or unknown). Never throws, never waits longer than WINDOW_READ_MS. */
export async function openWindowAt(now: Date | string | number): Promise<WindowKind | null> {
  const state = await windowStateAt(now);
  return state === 'none' || state === 'unknown' ? null : state;
}
