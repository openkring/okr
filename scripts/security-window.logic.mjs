// Deploy and maintenance window of the security event detection (spec 1.228, Plan E task 2).
//
// One Firestore doc, `security-counters/deployWindow`:
//   { kind: 'deploy' | 'maintenance', from, until, previous?: { kind, from, until } }   (ISO UTC strings)
// While a window is open the functions keep C1-C3 quiet and skip the automatic project lock
// (apps/functions/src/security/deploy-window.ts reads it). This file holds the pure rules and the
// injected-store plumbing; scripts/security-window.mjs adds firebase-admin and the command line.
//
// - A window is at most MAX_MINUTES long; the reader ignores whatever lies beyond `from` + MAX_MINUTES.
// - Closing keeps `from` and sets `until` to the closing moment (audit entries of acts done inside
//   the window can arrive later, and the reader asks with the ENTRY's time); the doc is never deleted.
// - The window before the current one stays in `previous`, so two windows in a row lose neither.
// - Writing the window never stops a deploy: tryOpen / tryClose warn and resolve false.

export const MAX_MINUTES = 120;
export const KINDS = ['deploy', 'maintenance'];
export const WINDOW_DOC = 'security-counters/deployWindow';
/** extra minutes on top of the expected duration of a deploy */
export const DEPLOY_MARGIN_MINUTES = 15;
/** a function batch (build + rollout) takes about this long; deliberately generous */
export const MINUTES_PER_BATCH = 6;

const MIN = 60_000;

/** whole minutes in 1..MAX_MINUTES; a non-number or a value below 1 gives null */
export function capMinutes(minutes) {
  const n = Math.ceil(Number(minutes));
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(n, MAX_MINUTES);
}

const timeOf = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : NaN);

/** a stored window `{ kind, from, until }` or null when it is malformed (until must lie after from) */
export function readWindow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { kind, from, until } = raw;
  if (!KINDS.includes(kind)) return null;
  const f = timeOf(from);
  const u = timeOf(until);
  if (Number.isNaN(f) || Number.isNaN(u) || u <= f) return null;
  return { kind, from, until };
}

/** the kind of the stored window that covers `atMs`, or null; fail-closed on anything odd */
export function windowKindAt(doc, atMs) {
  if (typeof atMs !== 'number' || Number.isNaN(atMs)) return null;
  for (const candidate of [doc, doc?.previous]) {
    const w = readWindow(candidate);
    if (!w) continue;
    const from = Date.parse(w.from);
    const until = Math.min(Date.parse(w.until), from + MAX_MINUTES * MIN);
    if (atMs >= from && atMs <= until) return w.kind;
  }
  return null;
}

/**
 * The doc after opening a window of `minutes` at `now`. Refreshing a still open window of the same
 * kind extends it (keeping `from`) as long as it stays within MAX_MINUTES; otherwise the old window
 * moves to `previous` and a new one starts. Returns null for an unusable kind or duration.
 */
export function openedDoc(existing, kind, minutes, now) {
  const m = capMinutes(minutes);
  if (!KINDS.includes(kind) || m === null) return null;
  const nowMs = now.getTime();
  const until = new Date(nowMs + m * MIN).toISOString();
  const cur = readWindow(existing);
  if (cur && cur.kind === kind) {
    const from = Date.parse(cur.from);
    const curUntil = Date.parse(cur.until);
    if (curUntil >= nowMs && nowMs + m * MIN <= from + MAX_MINUTES * MIN) {
      const doc = { kind, from: cur.from, until: new Date(Math.max(curUntil, nowMs + m * MIN)).toISOString() };
      const prev = readWindow(existing.previous);
      return prev ? { ...doc, previous: prev } : doc;
    }
  }
  const previous = cur ?? readWindow(existing?.previous);
  const doc = { kind, from: now.toISOString(), until };
  return previous ? { ...doc, previous } : doc;
}

/**
 * The doc after closing at `now`: `until` becomes `now` when the current window is still open (and
 * of `kind`, when given). Returns null when there is nothing to change.
 */
export function closedDoc(existing, now, kind) {
  const cur = readWindow(existing);
  if (!cur || (kind && cur.kind !== kind)) return null;
  if (Date.parse(cur.until) <= now.getTime()) return null;
  const until = new Date(Math.max(now.getTime(), Date.parse(cur.from) + 1)).toISOString();   // until stays after from
  const doc = { kind: cur.kind, from: cur.from, until };
  const prev = readWindow(existing.previous);
  return prev ? { ...doc, previous: prev } : doc;
}

/** the window length for a functions deploy of `count` functions, capped at MAX_MINUTES */
export function deployMinutes(count, batchSize, pauseSeconds) {
  const batches = Math.max(1, Math.ceil(count / Math.max(1, batchSize)));
  const minutes = batches * MINUTES_PER_BATCH + ((batches - 1) * pauseSeconds) / 60 + DEPLOY_MARGIN_MINUTES;
  return capMinutes(minutes) ?? MAX_MINUTES;
}

const bounded = (ms, work) => {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
};

/**
 * `store.update(fn)` reads the doc, calls `fn(existing | null)` and writes the returned doc (null = no write).
 * Resolves the written doc, null when nothing was written; throws what the store throws.
 */
export async function openWindow(store, kind, minutes, now = new Date()) {
  if (!KINDS.includes(kind)) throw new Error(`unknown window kind '${kind}' (deploy | maintenance)`);
  if (capMinutes(minutes) === null) throw new Error(`invalid duration '${minutes}' (minutes, 1-${MAX_MINUTES})`);
  return store.update((existing) => openedDoc(existing, kind, minutes, now));
}

export const closeWindow = (store, now = new Date(), kind) => store.update((existing) => closedDoc(existing, now, kind));

/** openWindow that never throws or hangs: warns and resolves false when the window could not be written */
export async function tryOpen(store, kind, minutes, { now = new Date(), warn = console.warn, timeoutMs = 15_000 } = {}) {
  try {
    await bounded(timeoutMs, openWindow(store, kind, minutes, now));
    return true;
  } catch (e) {
    warn(`  ⚠ Could not open the ${kind} window (${e?.message ?? e}). Continuing: the security alarms may report this work.`);
    return false;
  }
}

/** closeWindow that never throws or hangs */
export async function tryClose(store, { now = new Date(), warn = console.warn, timeoutMs = 15_000, kind } = {}) {
  try {
    await bounded(timeoutMs, closeWindow(store, now, kind));
    return true;
  } catch (e) {
    warn(`  ⚠ Could not close the security window (${e?.message ?? e}); it ends by itself at its end time.`);
    return false;
  }
}

/** parses `open <deploy|maintenance> <minutes>` / `close [kind]`; returns { cmd, kind, minutes } or { error } */
export function parseWindowArgs(argv) {
  const [cmd, a, b] = argv;
  if (cmd === 'close') return a && !KINDS.includes(a) ? { error: `unknown window kind '${a}'` } : { cmd, kind: a };
  if (cmd === 'open') {
    if (!KINDS.includes(a)) return { error: 'usage: open <deploy|maintenance> <minutes>' };
    const minutes = Number(b);
    if (!Number.isFinite(minutes) || minutes < 1) return { error: `usage: open ${a} <minutes>  (1-${MAX_MINUTES}; longer is capped)` };
    return { cmd, kind: a, minutes: capMinutes(minutes), capped: minutes > MAX_MINUTES };
  }
  return { error: 'usage: security-window.mjs open <deploy|maintenance> <minutes> | close [kind]' };
}
