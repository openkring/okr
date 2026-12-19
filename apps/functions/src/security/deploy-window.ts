// The deploy / maintenance window (spec 1.228, Plan E): while one of our own scripts deploys or
// migrates, the infrastructure rules C1-C3 only record an activity and the automatic project lock
// stays off. The scripts (scripts/security-window.mjs) write `security-counters/deployWindow`:
//   { kind, from, until, id?, previous?: [{ kind, from, until, id? }] }   ISO UTC strings, the newest window is the doc itself.
//
// - Ask with the TIME OF THE ACT (the audit entry's timestamp), not the processing time: an entry
//   can arrive minutes after the act, and closing a window only moves `until` to the close moment.
// - Fail-closed: a missing, unreadable, malformed or expired doc, or a slow read, means no window
//   (`windowStateAt` tells «no window» from «not known»).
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

interface StoredWindow { kind: WindowKind; from: number; until: number }

/** A stored window with its times in ms (`until` capped at MAX_WINDOW_MINUTES), or null when it is malformed. */
function readWindow(window: unknown): StoredWindow | null {
  if (!window || typeof window !== 'object') return null;
  const { kind, from, until } = window as Record<string, unknown>;
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return null;
  const f = timeOf(from);
  const u = timeOf(until);
  if (Number.isNaN(f) || Number.isNaN(u) || u <= f) return null;
  return { kind: kind as WindowKind, from: f, until: Math.min(u, f + MAX_WINDOW_MINUTES * 60_000) };
}

/** Every window of the doc, null for each malformed one. */
function windowsOf(data: unknown): (StoredWindow | null)[] {
  const previous = (data as { previous?: unknown } | null | undefined)?.previous;
  return [data, ...(Array.isArray(previous) ? previous as unknown[] : previous === undefined || previous === null ? [] : [previous])].map(readWindow);
}

/** The kind of the window that covers `data` at `atMs`; a malformed window never covers anything. Pure. */
export function windowKindAt(data: unknown, atMs: number): WindowKind | null {
  return windowsOf(data).find((w) => w && atMs >= w.from && atMs <= w.until)?.kind ?? null;
}

/**
 * `none`: there is no doc, or its windows are valid and none covers the time. `unknown`: the read failed or took too
 * long, the time is invalid, or no window covers it but one is malformed.
 */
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
        .then((snap): WindowState => {
          if (!snap.exists) return 'none';
          const data = snap.data();
          return windowKindAt(data, atMs) ?? (windowsOf(data).includes(null) ? 'unknown' : 'none');
        });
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
