/**
 * Collects the monthly effort (hours + token cost) per prospect from the Claude Code session logs
 * and writes it to `prospects/{okey}.effortHours` / `.effortCost` (`yyyyMM` → value) in tenant
 * `kring`, plus a hidden total prospect `prospects/effort-total` (all work together). The CRM's
 * Interessenten page draws these as the «Aufwand pro Monat» chart.
 *
 * Run (from the main checkout, all submodules initialised — the estimate reads their git history):
 *   node scripts/effort-collect.mjs                 # dry run: prints the table, writes nothing
 *   node scripts/effort-collect.mjs --write         # writes to Firestore
 *   node scripts/effort-collect.mjs --write --reestimate   # also overwrites the estimated months
 * Requires: gcloud auth application-default login  (or GOOGLE_APPLICATION_CREDENTIALS)
 *
 * Which session belongs to which prospect is configured in `planning/tools/effort-map.json`
 * (private submodule — prospect names and keys stay out of the public core):
 *   [{ "key": "la21staefa", "pattern": "la21(staefa|stafa)?", "prospectKey": "<okey>" }, …]
 * An entry with an empty `prospectKey` is measured and printed but not written.
 *
 * HOURS: per session, the user/assistant messages are joined into intervals; a gap of more than
 * 15 minutes is a break. Overlapping intervals of parallel sessions are counted once (union).
 * COST: tokens × Anthropic API list price of the model (input, output, 5-minute cache write, cache
 * read), in USD — what the work would cost on the API, not what a subscription costs.
 * ASSIGNMENT: a session belongs to an entry when its working directory or git branch matches the
 * entry's pattern, or when the user's prompts mention only that entry (at least twice).
 * ESTIMATE: months before `LOG_START` (2026-01 … 2026-09) have no logs left. Their hours come from
 * git commit times (commits less than 2 h apart form one sitting, + 30 min per sitting), scaled by
 * the ratio measured hours / git hours of the complete logged months; cost = hours × the measured
 * average cost per hour.
 *
 * ACCRUAL: a run never drops a month. A measured month is overwritten only with a non-zero value
 * (so months whose logs were cleaned up keep their stored value); estimated months are written only
 * when absent, unless --reestimate. Keep `cleanupPeriodDays` in ~/.claude/settings.json high (400).
 */
import { createReadStream, existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process, { argv, exit } from 'node:process';

const PROJECT_ID = 'bkaiser-org';
const TENANT = 'kring';
/** same values as EFFORT_TOTAL_KEY / EFFORT_LOG_START in libs/business/prospect/util */
const TOTAL_KEY = 'effort-total';
const LOG_START = '202610';
const YEAR_START = '202601';
const GAP_S = 15 * 60;
const GIT_GAP_S = 2 * 3600;
const GIT_SITTING_EXTRA_S = 30 * 60;
const WRITE = argv.includes('--write');
const REESTIMATE = argv.includes('--reestimate');
const LOG_ROOT = join(homedir(), '.claude', 'projects');
const MAP_FILE = process.env.EFFORT_MAP ?? 'planning/tools/effort-map.json';

/** USD per million tokens: input, output, cache write (5 min), cache read */
const PRICE = {
  'claude-fable-5-2': [8, 40, 10, 0.2],
  'claude-fable-5-1': [10, 50, 12.5, 1],
  'claude-fable-5': [10, 50, 12.5, 1],
  'claude-opus-5-6': [4, 20, 5, 0.2],
  'claude-opus-5-5': [4, 20, 5, 0.2],
  'claude-opus-5': [5, 25, 6.25, 0.5],
  'claude-opus-4-8': [5, 25, 6.25, 0.5],
  'claude-opus-4-7': [5, 25, 6.25, 0.5],
  'claude-opus-4-6': [5, 25, 6.25, 0.5],
  'claude-sonnet-5-6': [2, 10, 2.5, 0.1],
  'claude-sonnet-5-5': [2, 10, 2.5, 0.1],
  'claude-sonnet-5': [2, 10, 2.5, 0.2],
  'claude-sonnet-4-6': [3, 15, 3.75, 0.3],
  'claude-haiku-5-5': [0.1, 0.5, 0.125, 0.01],
  'claude-haiku-4-5': [1, 5, 1.25, 0.1],
};
/** models without their own PRICE entry → { usedKey: the older entry charged instead ('' = not counted), messages } */
const unpriced = new Map();
function priceOf(model) {
  // a dated id (claude-haiku-4-5-20251001) is the same model as its undated entry
  const exact = PRICE[model] ?? PRICE[model?.replace(/-\d{8}$/, '')];
  if (exact || !model || model === '<synthetic>') return exact;
  const usedKey = Object.keys(PRICE).find((k) => model.startsWith(k)) ?? '';
  const entry = unpriced.get(model) ?? { usedKey, messages: 0 };
  entry.messages++;
  unpriced.set(model, entry);
  return PRICE[usedKey];
}

const monthOf = (sec) => { const d = new Date(sec * 1000); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`; };
const currentMonth = monthOf(Date.now() / 1000);
const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

// ---------------------------------------------------------------------------------------------- map
if (!existsSync(MAP_FILE)) {
  console.error(`Missing ${MAP_FILE} — run from the main checkout with the planning submodule initialised.`);
  exit(1);
}
const ENTRIES = JSON.parse(readFileSync(MAP_FILE, 'utf8')).map((e) => ({ ...e, re: new RegExp(`\\b(${e.pattern})\\b`, 'i') }));

// ---------------------------------------------------------------------------------------------- logs
function jsonlFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...jsonlFiles(p));
    else if (name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

/** One session file → { times[], costByMonth, cwd/branch text, prompt mentions per entry } */
async function readSession(file, seen) {
  const s = { times: [], cost: {}, where: new Set(), hits: {} };
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"timestamp"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d.timestamp?.startsWith('20')) continue;
    const t = Date.parse(d.timestamp) / 1000;
    if (d.cwd) s.where.add(d.cwd);
    if (d.gitBranch) s.where.add(d.gitBranch);
    if (d.type === 'user' || d.type === 'assistant') s.times.push(t);
    const m = d.message;
    if (d.type === 'user' && !d.isSidechain && typeof m?.content === 'string') {
      for (const e of ENTRIES) {
        const n = (m.content.match(new RegExp(e.re.source, 'gi')) ?? []).length;
        if (n) s.hits[e.key] = (s.hits[e.key] ?? 0) + n;
      }
    }
    const u = m?.usage;
    if (u) {
      const id = `${m.id}|${d.requestId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const p = priceOf(m.model);
      if (!p) continue;
      const usd = ((u.input_tokens ?? 0) * p[0] + (u.output_tokens ?? 0) * p[1]
        + (u.cache_creation_input_tokens ?? 0) * p[2] + (u.cache_read_input_tokens ?? 0) * p[3]) / 1e6;
      const mo = monthOf(t);
      s.cost[mo] = (s.cost[mo] ?? 0) + usd;
    }
  }
  return s;
}

function classify(s) {
  const where = [...s.where].join(' ').replace(/[-_/.]/g, ' ');
  for (const e of ENTRIES) if (e.re.test(where)) return e.key;
  const hits = Object.entries(s.hits);
  if (hits.length === 1 && hits[0][1] >= 2) return hits[0][0];
  return '';
}

function intervals(times, gap) {
  const ts = [...times].sort((a, b) => a - b);
  const out = [];
  let a = ts[0], b = ts[0];
  for (const t of ts.slice(1)) {
    if (t - b <= gap) b = t;
    else { out.push([a, b]); a = b = t; }
  }
  if (ts.length) out.push([a, b]);
  return out;
}

/** Union of intervals → hours per month (each merged interval counts in the month it starts). */
function hoursByMonth(ivs, minLen = 60) {
  const sorted = ivs.map(([a, b]) => [a, Math.max(b, a + minLen)]).sort((x, y) => x[0] - y[0]);
  const out = {};
  let cur;
  const flush = () => { if (cur) { const mo = monthOf(cur[0]); out[mo] = (out[mo] ?? 0) + (cur[1] - cur[0]) / 3600; } };
  for (const [a, b] of sorted) {
    if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
    else { flush(); cur = [a, b]; }
  }
  flush();
  return out;
}

const addInto = (acc, src) => { for (const [k, v] of Object.entries(src)) acc[k] = (acc[k] ?? 0) + v; return acc; };

console.log(`Reading session logs in ${LOG_ROOT} …`);
const seen = new Set();
const ivsBy = { [TOTAL_KEY]: [] };
const costBy = { [TOTAL_KEY]: {} };
for (const file of jsonlFiles(LOG_ROOT)) {
  const s = await readSession(file, seen);
  if (!s.times.length && !Object.keys(s.cost).length) continue;
  const key = classify(s);
  const ivs = intervals(s.times, GAP_S);
  ivsBy[TOTAL_KEY].push(...ivs);
  addInto(costBy[TOTAL_KEY], s.cost);
  if (key) {
    (ivsBy[key] ??= []).push(...ivs);
    addInto(costBy[key] ??= {}, s.cost);
  }
}
const measured = {};
for (const key of [TOTAL_KEY, ...ENTRIES.map((e) => e.key)]) {
  const h = hoursByMonth(ivsBy[key] ?? []);
  const c = costBy[key] ?? {};
  const pick = (o) => Object.fromEntries(Object.entries(o).filter(([m]) => m >= LOG_START && m <= currentMonth));
  measured[key] = { hours: pick(h), cost: pick(c) };
}

// ---------------------------------------------------------------------------------------------- git
const AUTOMATED = /^(Merge |chore\((release|submodules)\)|chore: bump|.*ngsw stamp)/i;

function commitTimes(repo) {
  if (!existsSync(join(repo, '.git'))) return [];
  try {
    return execFileSync('git', ['-C', repo, 'log', '--all', '--since=2025-12-01', '--format=%at\t%s'], { encoding: 'utf8', maxBuffer: 64 << 20 })
      .split('\n').filter(Boolean).map((l) => l.split('\t'))
      .filter(([, subj]) => !AUTOMATED.test(subj ?? '')).map(([at, subj]) => ({ t: Number(at), subj: subj ?? '' }));
  } catch { return []; }
}

function gitHours(commits) {
  const ivs = intervals(commits.map((c) => c.t), GIT_GAP_S).map(([a, b]) => [a - GIT_SITTING_EXTRA_S, b]);
  return hoursByMonth(ivs);
}

const rootCommits = commitTimes('.');
const allCommits = [...rootCommits, ...commitTimes('planning')];
const appDirs = existsSync('apps') ? readdirSync('apps') : [];
for (const dir of appDirs) allCommits.push(...commitTimes(join('apps', dir)));
const gitBy = { [TOTAL_KEY]: gitHours(allCommits) };
for (const e of ENTRIES) {
  const own = appDirs.filter((d) => e.re.test(d.replace(/-/g, ' '))).flatMap((d) => commitTimes(join('apps', d)));
  gitBy[e.key] = gitHours([...own, ...rootCommits.filter((c) => e.re.test(c.subj))]);
}

// calibration over the complete logged months (from LOG_START up to, not including, the current month)
const calMonths = Object.keys(measured[TOTAL_KEY].hours).filter((m) => m < currentMonth);
const sum = (o, ms) => ms.reduce((a, m) => a + (o[m] ?? 0), 0);
const logH = sum(measured[TOTAL_KEY].hours, calMonths);
const gitH = sum(gitBy[TOTAL_KEY], calMonths);
const ratio = gitH > 0 ? logH / gitH : 1;
const costPerHour = logH > 0 ? sum(measured[TOTAL_KEY].cost, calMonths) / logH : 0;
console.log(`Calibration over ${calMonths.join(', ') || '—'}: ${logH.toFixed(0)} h measured / ${gitH.toFixed(0)} h from git → ×${ratio.toFixed(2)}, $${costPerHour.toFixed(2)}/h`);

const estimated = {};
for (const key of Object.keys(gitBy)) {
  const hours = {}, cost = {};
  for (const [m, h] of Object.entries(gitBy[key])) {
    if (m < YEAR_START || m >= LOG_START) continue;
    hours[m] = h * ratio;
    cost[m] = h * ratio * costPerHour;
  }
  estimated[key] = { hours, cost };
}

// ---------------------------------------------------------------------------------------------- report
const months = [];
for (let m = YEAR_START; m <= currentMonth;) {
  months.push(m);
  const y = Number(m.slice(0, 4)), mo = Number(m.slice(4));
  m = mo === 12 ? `${y + 1}01` : `${y}${String(mo + 1).padStart(2, '0')}`;
}
for (const key of [TOTAL_KEY, ...ENTRIES.map((e) => e.key)]) {
  const row = months.map((m) => {
    const est = m < LOG_START;
    const src = est ? estimated[key] : measured[key];
    const h = src?.hours[m] ?? 0, c = src?.cost[m] ?? 0;
    return h || c ? `${m.slice(4)}${est ? '~' : ' '}${h.toFixed(0)}h/$${c.toFixed(0)}` : '';
  }).filter(Boolean);
  const totH = months.reduce((a, m) => a + ((m < LOG_START ? estimated : measured)[key]?.hours[m] ?? 0), 0);
  const totC = months.reduce((a, m) => a + ((m < LOG_START ? estimated : measured)[key]?.cost[m] ?? 0), 0);
  console.log(`${key.padEnd(14)} ${totH.toFixed(0).padStart(5)} h  $${totC.toFixed(0).padStart(6)}   ${row.join('  ')}`);
}
console.log('(~ = estimated from git)');
for (const [model, { usedKey, messages }] of unpriced) {
  console.warn(`WARNING: no price for ${model} (${messages} messages) — ${usedKey ? `charged at the ${usedKey} rate` : 'its cost is NOT counted'}. Add it to PRICE in scripts/effort-collect.mjs.`);
}

if (!WRITE) {
  console.log('\nDry run — nothing written. Re-run with --write.');
  exit(0);
}

// ---------------------------------------------------------------------------------------------- write
const { initializeApp, getApps } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
const db = getFirestore();

/** Merges new values into the stored maps without ever dropping a month (see ACCRUAL above). */
function merge(stored = {}, meas = {}, est = {}, digits) {
  const out = { ...stored };
  for (const [m, v] of Object.entries(meas)) if (v > 0) out[m] = round(v, digits);
  for (const [m, v] of Object.entries(est)) if (v > 0 && (REESTIMATE || out[m] === undefined)) out[m] = round(v, digits);
  return out;
}

const targets = [{ key: TOTAL_KEY, prospectKey: TOTAL_KEY }, ...ENTRIES.filter((e) => e.prospectKey)];
for (const { key, prospectKey } of targets) {
  const ref = db.collection('prospects').doc(prospectKey);
  const snap = await ref.get();
  if (!snap.exists && prospectKey !== TOTAL_KEY) { console.warn(`prospects/${prospectKey} (${key}) does not exist — skipped`); continue; }
  const data = snap.data() ?? {};
  if (snap.exists && !(data.tenants ?? []).includes(TENANT)) { console.warn(`prospects/${prospectKey} (${key}) is not in tenant ${TENANT} — skipped`); continue; }
  const effortHours = merge(data.effortHours, measured[key]?.hours, estimated[key]?.hours, 1);
  const effortCost = merge(data.effortCost, measured[key]?.cost, estimated[key]?.cost, 2);
  if (!snap.exists) {
    // the hidden total: a full prospect shape (so every reader can rely on the fields), filtered
    // out of list, board and counts by `isHiddenProspect`; `converted` keeps it out of the pool
    await ref.set({
      tenants: [TENANT], isArchived: false, name: 'Aufwand Total', index: 'name:aufwand total', tags: '', notes: '',
      segment: 'kmu', contactName: '', source: 'manual', status: 'converted', claimedByPartnerKey: '', claimedAt: '',
      claimExpiresAt: '', convertedTenantId: '', convertedAt: '', consentAt: '', revokedAt: '', stage: 'customer',
      lostReason: '', nextStep: '', nextStepDate: '', website: '', city: '', orgSize: '', enrichedAt: '', summary: '',
      summaryAt: '', personKey: '', locationKey: '', milestones: [], effortHours, effortCost,
    });
    console.log(`created prospects/${prospectKey}`);
  } else {
    await ref.update({ effortHours, effortCost });
    console.log(`updated prospects/${prospectKey} (${key}): ${Object.keys(effortHours).length} months`);
  }
}
