// Deploy and maintenance window of the security event detection (spec 1.228, Plan E task 2).
//
// One Firestore doc, `security-counters/deployWindow`:
//   { kind: 'deploy' | 'maintenance', from, until, id?, previous?: [{ kind, from, until, id? }] }   (ISO UTC strings)
// The newest window is the doc itself, the others are in `previous`. `id` names who opened it: a deploy closes only its own.
// While a window is open the functions keep C1-C3 quiet and skip the automatic project lock
// (apps/functions/src/security/deploy-window.ts reads it). This file holds the pure rules and the
// injected-store plumbing; scripts/security-window.mjs adds firebase-admin and the command line.
//
// - A window is at most MAX_MINUTES long; the reader ignores whatever lies beyond `from` + MAX_MINUTES.
// - Closing keeps `from` and sets `until` to the closing moment (audit entries of acts done inside
//   the window can arrive later, and the reader asks with the ENTRY's time); the doc is never deleted.
// - An open window is never dropped, an ended one stays for a day; `close` without a kind and id ends every open one.
// - Writing the window never stops a deploy: tryOpen / tryClose warn and resolve false.

export const MAX_MINUTES = 120;
export const KINDS = ['deploy', 'maintenance'];
export const WINDOW_DOC = 'security-counters/deployWindow';
/** extra minutes on top of the expected duration of a deploy */
export const DEPLOY_MARGIN_MINUTES = 15;
/** a function batch (build + rollout) takes about this long; deliberately generous */
export const MINUTES_PER_BATCH = 6;

/** ended windows are kept this long for audit entries that arrive late */
const KEEP_HOURS = 24;
const MAX_WINDOWS = 20;

const MIN = 60_000;

/** whole minutes in 1..MAX_MINUTES; a non-number or a value below 1 gives null */
export function capMinutes(minutes) {
  const n = Math.ceil(Number(minutes));
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(n, MAX_MINUTES);
}

const timeOf = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : NaN);

/** a stored window `{ kind, from, until, id? }` or null when it is malformed (until must lie after from) */
export function readWindow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { kind, from, until, id } = raw;
  if (!KINDS.includes(kind)) return null;
  const f = timeOf(from);
  const u = timeOf(until);
  if (Number.isNaN(f) || Number.isNaN(u) || u <= f) return null;
  return { kind, from, until, ...(typeof id === 'string' && id ? { id } : {}) };
}

/** the kind of the stored window that covers `atMs`, or null; fail-closed on anything odd */
export function windowKindAt(doc, atMs) {
  if (typeof atMs !== 'number' || Number.isNaN(atMs)) return null;
  for (const w of windowsOf(doc)) {
    const from = Date.parse(w.from);
    const until = Math.min(Date.parse(w.until), from + MAX_MINUTES * MIN);
    if (atMs >= from && atMs <= until) return w.kind;
  }
  return null;
}

const isOpen = (w, nowMs) => Date.parse(w.until) > nowMs;
const idOf = (w) => w.id ?? '';
const isHit = (w, { kind, id }) => (!kind || w.kind === kind) && (!id || idOf(w) === id);

/** Every stored window, the newest first. Malformed ones are dropped. */
export function windowsOf(doc) {
  const previous = doc?.previous;
  return [doc, ...(Array.isArray(previous) ? previous : [previous])].map(readWindow).filter(Boolean);
}

/** The windows still open at `now`, the newest first. */
export const openWindows = (doc, now) => windowsOf(doc).filter((w) => isOpen(w, now.getTime()));

/** Windows → doc. Keeps every open window and the ended ones of the last KEEP_HOURS, at most MAX_WINDOWS. */
function docOf(windows, nowMs) {
  const open = windows.filter((w) => isOpen(w, nowMs));
  const ended = windows.filter((w) => !isOpen(w, nowMs) && nowMs - Date.parse(w.until) < KEEP_HOURS * 60 * MIN);
  const [newest, ...previous] = [...open, ...ended].slice(0, MAX_WINDOWS).sort((a, b) => Date.parse(b.from) - Date.parse(a.from));
  return previous.length ? { ...newest, previous } : newest;
}

/**
 * The doc after opening a window of `minutes` at `now`. Opening again with the same kind and id extends that window (keeping
 * `from`) as long as it stays within MAX_MINUTES; otherwise a new one starts beside it. No other window is touched: a maintenance
 * window stays open through a deploy, and two deploys have one each. Returns null for an unusable kind or duration.
 */
export function openedDoc(existing, kind, minutes, now, id = '') {
  const m = capMinutes(minutes);
  if (!KINDS.includes(kind) || m === null) return null;
  const nowMs = now.getTime();
  const end = nowMs + m * MIN;
  const all = windowsOf(existing);
  const mine = all.find((w) => w.kind === kind && idOf(w) === id && isOpen(w, nowMs) && end <= Date.parse(w.from) + MAX_MINUTES * MIN);
  if (mine) return docOf(all.map((w) => (w === mine ? { ...w, until: new Date(Math.max(Date.parse(w.until), end)).toISOString() } : w)), nowMs);
  return docOf([{ kind, from: now.toISOString(), until: new Date(end).toISOString(), ...(id ? { id } : {}) }, ...all], nowMs);
}

/** The doc after ending at `now` every open window, or only those of `kind` and `id` when given. Null when there is none. */
export function closedDoc(existing, now, which = {}) {
  const nowMs = now.getTime();
  const all = windowsOf(existing);
  const hit = (w) => isOpen(w, nowMs) && isHit(w, which);
  if (!all.some(hit)) return null;
  // until stays after from
  return docOf(all.map((w) => (hit(w) ? { ...w, until: new Date(Math.max(nowMs, Date.parse(w.from) + 1)).toISOString() } : w)), nowMs + 1);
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
export async function openWindow(store, kind, minutes, now = new Date(), id = '') {
  if (!KINDS.includes(kind)) throw new Error(`unknown window kind '${kind}' (deploy | maintenance)`);
  if (capMinutes(minutes) === null) throw new Error(`invalid duration '${minutes}' (minutes, 1-${MAX_MINUTES})`);
  return store.update((existing) => openedDoc(existing, kind, minutes, now, id));
}

/** Ends the windows `which` ({ kind, id }, default all) names. Resolves { ended, open }: those it ended and those still open. */
export async function closeWindow(store, now = new Date(), which = {}) {
  let result = { ended: [], open: [] };
  await store.update((existing) => {
    const before = openWindows(existing, now);
    const next = closedDoc(existing, now, which);
    const hit = (w) => isHit(w, which);
    result = { ended: before.filter(hit), open: before.filter((w) => !hit(w)) };
    return next;
  });
  return result;
}

/** What `close` did, in words: a window that stays open is always named with its end. */
export function closeReport({ ended, open }) {
  const line = (w) => `${w.kind} window from ${w.from} until ${w.until}`;
  return [
    ended.length ? `${ended.length} security window(s) closed: ${ended.map((w) => w.kind).join(', ')}` : 'no security window closed',
    ...open.map((w) => `STILL OPEN: ${line(w)}`),
  ];
}

/** openWindow that never throws or hangs: warns and resolves false when the window could not be written */
export async function tryOpen(store, kind, minutes, { now = new Date(), warn = console.warn, timeoutMs = 15_000, id } = {}) {
  try {
    await bounded(timeoutMs, openWindow(store, kind, minutes, now, id));
    return true;
  } catch (e) {
    warn(`  ⚠ Could not open the ${kind} window (${e?.message ?? e}). Continuing: the security alarms may report this work.`);
    return false;
  }
}

/** closeWindow that never throws or hangs: resolves false after a warning */
export async function tryClose(store, { now = new Date(), warn = console.warn, timeoutMs = 15_000, kind, id } = {}) {
  try {
    return await bounded(timeoutMs, closeWindow(store, now, { kind, id }));
  } catch (e) {
    warn(`  ⚠ Could not close the security window (${e?.message ?? e}); it ends by itself at its end time.`);
    return false;
  }
}

/** parses `open <deploy|maintenance> <minutes>` / `close [kind]`, both with an optional `--id <name>`; returns { cmd, kind, minutes, id } or { error } */
export function parseWindowArgs(argv) {
  const at = argv.indexOf('--id');
  const id = at < 0 ? undefined : argv[at + 1];
  if (at >= 0 && !id) return { error: '--id needs a name' };
  const [cmd, a, b] = at < 0 ? argv : argv.toSpliced(at, 2);
  if (cmd === 'close') return a && !KINDS.includes(a) ? { error: `unknown window kind '${a}'` } : { cmd, kind: a, id };
  if (cmd === 'open') {
    if (!KINDS.includes(a)) return { error: 'usage: open <deploy|maintenance> <minutes>' };
    const minutes = Number(b);
    if (!Number.isFinite(minutes) || minutes < 1) return { error: `usage: open ${a} <minutes>  (1-${MAX_MINUTES}; longer is capped)` };
    return { cmd, kind: a, minutes: capMinutes(minutes), capped: minutes > MAX_MINUTES, id };
  }
  return { error: 'usage: security-window.mjs open <deploy|maintenance> <minutes> | close [kind]   [--id <name>]' };
}
