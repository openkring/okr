// scripts/calevent-rules-matrix.mjs — who may change the organisers of a calevent (spec 1.226,
// planning/specs/2026-12-13-calevent-organiser-design.md), and the read-only imported events and calendar source
// fields of an external calendar subscription (spec 1.240 §7, rows X* and K*).
//
//   pnpm rules:calevent      # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator (FIRESTORE_EMULATOR_HOST, set by `firebase emulators:exec`); it refuses
// otherwise. Seeds with the emulator's owner token (bypasses rules), then sends every client request over
// REST as the actor with an unsigned emulator ID token; each case runs on a freshly reseeded database.
// 200 (or 404 = allowed, nothing there) = allowed, 403 = denied. Control cases (suffix c) go the other way
// and prove a denial is the rule under test, not a broken fixture. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('calevent-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:calevent`.');
  process.exit(2);
}
const HOST = `http://${EMU}`;
const P = process.env.GCLOUD_PROJECT || 'demo-okr-rules';
const DOCS = `projects/${P}/databases/(default)/documents`;
const BASE = `${HOST}/v1/${DOCS}`;

// ---- value encoding ------------------------------------------------------------------------
function enc(v) {
  if (v === null) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
}
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));

function token(uid) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({
    iss: `https://securetoken.google.com/${P}`, aud: P, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
    firebase: { sign_in_provider: 'password', identities: {} },
  })}.`;
}
const auth = (uid) => ({ Authorization: `Bearer ${uid === 'owner' ? 'owner' : token(uid)}` });

async function req(uid, method, path, body, query = '') {
  const r = await fetch(`${BASE}/${path}${query}`, {
    method, headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, text: await r.text() };
}
// full overwrite
const set = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) });
const create = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) }, '?currentDocument.exists=false');
// merge of the given fields only (what FirestoreService.updateModel / updateDoc send)
const merge = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) },
  '?' + Object.keys(data).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&') + '&currentDocument.exists=true');
const get = (uid, path) => req(uid, 'GET', path);

// ---- seed ----------------------------------------------------------------------------------
const T = ['scs'];
const K = ['kring'];
const user = (pk, roles = { registered: true }, tenants = T) => ({ tenants, roles, personKey: pk });
const av = (key) => ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: '' });
const ev = (o) => ({ name: 'Dienst', tenants: T, calendars: ['cal1'], responsiblePersons: [av('pO')], attendees: [], courseKey: '', isArchived: false, state: 'definitive', ...o });
const SEED = {
  'users/uEA': user('pEA', { registered: true, eventAdmin: true }),
  'users/uAdmin': user('pAd', { registered: true, admin: true }),
  'users/uPriv': user('pPr', { registered: true, privileged: true }),
  'users/uOrg': user('pO'),
  'users/uGA': user('pGA'),
  'users/uMember': user('pM'),
  'users/uKringGA': user('pGA2', { registered: true }, K),
  'groups/g1': { name: 'Ruderer', adminKeys: ['pGA'], memberKeys: [], tenants: T, isArchived: false },
  'groups/gK': { name: 'Fremd', adminKeys: ['pGA2'], memberKeys: [], tenants: K, isArchived: false },
  'calendars/cal1': { name: 'cal1', owner: 'group.g1', tenants: T },
  'calendars/cal2': { name: 'cal2', owner: 'org.scs', tenants: T },
  'calendars/cal3': { name: 'cal3', owner: 'group.g2', tenants: T },
  'groups/g2': { name: 'Junioren', adminKeys: ['pG2'], memberKeys: [], tenants: T, isArchived: false },
  'courses/c1': { tenants: T, groupKey: 'g1', trainerKeys: [], responsibleKeys: [], isLocked: false },
  'courses/c2': { tenants: T, groupKey: 'g3', trainerKeys: [], responsibleKeys: [], isLocked: false },
  'groups/g3': { name: 'Kurs', adminKeys: ['pGA'], memberKeys: [], tenants: T, isArchived: false },
  'calevents/e1': ev({}),
  // several calendars and a course that no longer exists: the most document reads an organiser change needs
  'calevents/eGoneA': ev({ calendars: ['cal1', 'g2'], courseKey: 'gone' }),
  'calevents/eGoneB': ev({ calendars: ['cal1', 'cal3', 'cal2'], courseKey: 'gone' }),
  'calevents/eTwo': ev({ calendars: ['cal1', 'cal3'] }),
  'calevents/eGoneCal': ev({ calendars: ['nocal', 'cal1'] }),
  'calevents/eCourse': ev({ calendars: ['cal2'], courseKey: 'c1' }),
  // a legacy event: no responsiblePersons at all
  'calevents/eLegacy': (() => { const e = ev({ calendars: ['cal2'] }); delete e.responsiblePersons; return e; })(),
  // a group calendar listed second
  'calevents/e2': ev({ calendars: ['cal2', 'cal1'] }),
  // the group view: calendars[] holds the group key, no calendars/g1 doc (legacy), listed third
  'calevents/eGroup': ev({ calendars: ['cal2', 'x', 'g1'] }),
  // stamped by a previous hand-over
  'calevents/eStamped': ev({ organiserChangedBy: 'pO' }),
  // a group key of another tenant as calendar entry
  'calevents/eForeign': ev({ calendars: ['gK'] }),
  // spec 1.240: a subscribed calendar and one of its imported events
  'calendars/calExt': { name: 'Regatten', owner: 'org.scs', tenants: T, isArchived: false, isPublic: true, sourceUrl: 'https://example.org/r.ics',
    sourceSyncedAt: '20261224031500', sourceState: 'ok', sourceError: '', sourceFailingSince: '' },
  '_calendarSources/calExt': { url: 'https://example.org/private/token/r.ics', tenants: T },
  'calevents/eExt': ev({ calendars: ['calExt'], externalUid: 'u1', responsiblePersons: [] }),
  // a Kring event that carries the new field empty
  'calevents/eNorm': ev({ externalUid: '' }),
};
async function reseed() {
  const r = await fetch(`${HOST}/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
  if (!r.ok) throw new Error('reset failed ' + r.status);
  for (const [p, d] of Object.entries(SEED)) {
    const x = await set('owner', p, d);
    if (x.status !== 200) throw new Error(`seed ${p}: ${x.status} ${x.text}`);
  }
}
const S = (p) => SEED[p];
const withOrg = (p, keys) => ({ ...S(p), responsiblePersons: keys.map(av) });

// ---- cases: [row, label, expected 'allow'|'deny', fn] --------------------------------------
const C = [
  ['O1', 'plain member makes themselves organiser', 'deny', () => set('uMember', 'calevents/e1', withOrg('calevents/e1', ['pM']))],
  ['O1c', 'plain member changes the name only (whole-model write)', 'allow', () => set('uMember', 'calevents/e1', { ...S('calevents/e1'), name: 'Neu' })],
  ['O2', 'plain member adds a victim via merge', 'deny', () => merge('uMember', 'calevents/e1', { responsiblePersons: [av('pO'), av('pV')] })],
  ['O3', 'eventAdmin changes the organiser', 'allow', () => set('uEA', 'calevents/e1', withOrg('calevents/e1', ['pX']))],
  ['O4', 'privileged changes the organiser', 'allow', () => merge('uPriv', 'calevents/e1', { responsiblePersons: [av('pX')] })],
  ['O5', 'stored organiser hands the duty on', 'allow', () => merge('uOrg', 'calevents/e1', { responsiblePersons: [av('pX')] })],
  ['O6', 'admin of the calendar owner group', 'allow', () => merge('uGA', 'calevents/e1', { responsiblePersons: [av('pX')] })],
  ['O6b', 'group admin, group calendar listed second', 'allow', () => merge('uGA', 'calevents/e2', { responsiblePersons: [av('pX')] })],
  ['O6c', 'group admin, group key as calendar (no calendar doc), third entry', 'allow', () => merge('uGA', 'calevents/eGroup', { responsiblePersons: [av('pX')] })],
  ['O6d', 'plain member on the group-key event', 'deny', () => merge('uMember', 'calevents/eGroup', { responsiblePersons: [av('pM')] })],
  ['O6e', 'admin of a foreign-tenant group named as calendar', 'deny', () => merge('uKringGA', 'calevents/eForeign', { responsiblePersons: [av('pGA2')] })],
  ['O6f', 'plain member on an event naming a foreign group key', 'deny', () => merge('uMember', 'calevents/eForeign', { responsiblePersons: [av('pM')] })],
  ...[['eGoneA', 'own calendar, foreign group key, missing course'], ['eGoneB', 'three calendars, missing course'], ['eTwo', 'own calendar, then a foreign one'],
    ['eGoneCal', 'missing first calendar, own second'], ['eCourse', 'course group admin']].flatMap(([id, label], i) => [
    [`O11${i}`, `group admin: ${label}`, 'allow', () => merge('uGA', `calevents/${id}`, { responsiblePersons: [av('pX')] })],
    [`O11${i}m`, `plain member: ${label}`, 'deny', () => merge('uMember', `calevents/${id}`, { responsiblePersons: [av('pM')] })],
  ]),
  ['O12', 'course move between two admined groups', 'allow', () => merge('uGA', 'calevents/eCourse', { courseKey: 'c2' })],
  ['O12m', 'plain member moves the course', 'deny', () => merge('uMember', 'calevents/eCourse', { courseKey: 'c2' })],
  ['O12g', 'course move to a missing course', 'deny', () => merge('uGA', 'calevents/eCourse', { courseKey: 'gone' })],
  ['O13', 'user without a users doc edits an event', 'deny', () => merge('uNobody', 'calevents/e1', { name: 'x' })],
  ['O14', 'member of another tenant edits an event', 'deny', () => merge('uKringGA', 'calevents/e1', { name: 'x' })],
  ['S1', 'stored organiser hands over and stamps own key', 'allow', () => merge('uOrg', 'calevents/e1', { responsiblePersons: [av('pX')], organiserChangedBy: 'pO' })],
  ['S2', 'stamping someone else\'s key', 'deny', () => merge('uOrg', 'calevents/e1', { responsiblePersons: [av('pX')], organiserChangedBy: 'pEA' })],
  ['S3', 'member stamps own key without changing organisers', 'deny', () => merge('uMember', 'calevents/e1', { organiserChangedBy: 'pM' })],
  ['S3c', 'member whole-model write keeps the stored stamp', 'allow', () => set('uMember', 'calevents/eStamped', { ...S('calevents/eStamped'), name: 'Neu' })],
  ['S4', 'member clears the stored stamp', 'deny', () => set('uMember', 'calevents/eStamped', { ...S('calevents/eStamped'), organiserChangedBy: '' })],
  ['S5', 'eventAdmin changes organisers without stamp (older app)', 'allow', () => merge('uEA', 'calevents/eStamped', { responsiblePersons: [av('pX')] })],
  ['O7', 'group admin on an event whose calendar the group does not own', 'deny', () => merge('uGA', 'calevents/eLegacy', { responsiblePersons: [av('pGA')] })],
  ['O8', 'legacy event: whole-model write adds responsiblePersons []', 'allow', () => set('uMember', 'calevents/eLegacy', { ...S('calevents/eLegacy'), responsiblePersons: [], name: 'Neu' })],
  ['O8b', 'legacy event: member adds themselves', 'deny', () => set('uMember', 'calevents/eLegacy', { ...S('calevents/eLegacy'), responsiblePersons: [av('pM')] })],
  ['O9', 'plain member changes the reminder days only', 'allow', () => merge('uMember', 'calevents/e1', { organiserReminderDays: 3, organiserReminderDate: '20261210' })],
  ['O10', 'plain member creates an event naming themselves', 'allow', () => create('uMember', 'calevents/eNew', ev({ responsiblePersons: [av('pM')] }))],
  // ── spec 1.240: imported events are read-only for every client ──
  ['X1', 'admin edits an imported event', 'deny', () => merge('uAdmin', 'calevents/eExt', { name: 'x' })],
  ['X1b', 'eventAdmin edits an imported event (whole-model write)', 'deny', () => set('uEA', 'calevents/eExt', { ...S('calevents/eExt'), name: 'x' })],
  ['X1c', 'admin edits a Kring event carrying externalUid \'\'', 'allow', () => merge('uAdmin', 'calevents/eNorm', { name: 'x' })],
  ['X2', 'member creates an event with externalUid', 'deny', () => create('uMember', 'calevents/eNew', ev({ externalUid: 'u1' }))],
  ['X2c', 'member creates an event with externalUid \'\'', 'allow', () => create('uMember', 'calevents/eNew', ev({ externalUid: '' }))],
  ['X3', 'admin clears externalUid to take an imported event over', 'deny', () => merge('uAdmin', 'calevents/eExt', { externalUid: '' })],
  ['X3b', 'admin stamps externalUid on a Kring event', 'deny', () => merge('uAdmin', 'calevents/eNorm', { externalUid: 'u1' })],
  ['X4', 'normal event whole-model write unchanged (legacy, no externalUid)', 'allow', () => set('uMember', 'calevents/e1', { ...S('calevents/e1'), externalUid: '' })],
  ['X5', 'admin deletes an imported event', 'deny', () => req('uAdmin', 'DELETE', 'calevents/eExt')],
  ['X5c', 'admin deletes a Kring event', 'allow', () => req('uAdmin', 'DELETE', 'calevents/eNorm')],
  // ── spec 1.240: calendar source fields are function-only; tenants only the caller's own ──
  ['K1', 'privileged changes sourceUrl of a subscribed calendar', 'deny', () => merge('uPriv', 'calendars/calExt', { sourceUrl: 'https://evil.example/x.ics' })],
  ['K1b', 'admin resets sourceState', 'deny', () => merge('uAdmin', 'calendars/calExt', { sourceState: '' })],
  ['K1c', 'admin clears sourceUrl (turns it into a Kring calendar)', 'deny', () => merge('uAdmin', 'calendars/calExt', { sourceUrl: '' })],
  ['K1d', 'admin sets sourceUrl on a Kring calendar', 'deny', () => merge('uAdmin', 'calendars/cal2', { sourceUrl: 'https://example.org/x.ics' })],
  ['K2', 'privileged renames a subscribed calendar', 'allow', () => merge('uPriv', 'calendars/calExt', { name: 'Regatten 2027' })],
  ['K2b', 'privileged whole-model write of a subscribed calendar, source unchanged', 'allow', () => set('uPriv', 'calendars/calExt', { ...S('calendars/calExt'), isPublic: false })],
  ['K2c', 'whole-model write of a legacy calendar adds empty source fields', 'allow', () => set('uMember', 'calendars/cal2', { ...S('calendars/cal2'), name: 'x',
    sourceUrl: '', sourceSyncedAt: '', sourceState: '', sourceError: '', sourceFailingSince: '' })],
  ['K3', 'member creates a calendar with a foreign tenant', 'deny', () => create('uMember', 'calendars/calNew', { name: 'n', owner: 'org.scs', tenants: ['scs', 'kring'] })],
  ['K3b', 'member creates a calendar of a foreign tenant only', 'deny', () => create('uMember', 'calendars/calNew', { name: 'n', owner: 'org.kring', tenants: K })],
  ['K3c', 'member creates a calendar of the own tenant (today\'s behaviour)', 'allow', () => create('uMember', 'calendars/calNew', { name: 'n', owner: 'org.scs', tenants: T,
    sourceUrl: '', sourceSyncedAt: '', sourceState: '', sourceError: '', sourceFailingSince: '' })],
  ['K4', 'admin adds a foreign tenant to a calendar', 'deny', () => merge('uAdmin', 'calendars/cal2', { tenants: ['scs', 'kring'] })],
  ['K5', 'admin creates a calendar with a sourceUrl', 'deny', () => create('uAdmin', 'calendars/calNew', { name: 'n', owner: 'org.scs', tenants: T, sourceUrl: 'https://example.org/x.ics' })],
  // ── fix round 1 (Ruling 18, S2, S3) ──
  ['K6', 'admin reads the full feed address', 'deny', () => get('uAdmin', '_calendarSources/calExt')],
  ['K6b', 'admin overwrites the full feed address', 'deny', () => set('uAdmin', '_calendarSources/calExt', { url: 'https://evil.example/x.ics', tenants: T })],
  ['K6c', 'admin creates a feed address doc', 'deny', () => create('uAdmin', '_calendarSources/calNew', { url: 'https://evil.example/x.ics', tenants: T })],
  ['K7', 'admin changes the owner of a subscribed calendar', 'deny', () => merge('uAdmin', 'calendars/calExt', { owner: 'group.g1' })],
  ['K7c', 'admin changes the owner of a Kring calendar', 'allow', () => merge('uAdmin', 'calendars/cal2', { owner: 'group.g1' })],
  ['K8', 'admin archives a subscribed calendar', 'deny', () => merge('uAdmin', 'calendars/calExt', { isArchived: true })],
  ['K8c', 'admin archives a Kring calendar', 'allow', () => merge('uAdmin', 'calendars/cal2', { isArchived: true })],
  ['K9', 'admin deletes a subscribed calendar', 'deny', () => req('uAdmin', 'DELETE', 'calendars/calExt')],
  ['K9c', 'admin deletes a Kring calendar', 'allow', () => req('uAdmin', 'DELETE', 'calendars/cal2')],
  ['K5b', 'admin creates a calendar with sourceState ok', 'deny', () => create('uAdmin', 'calendars/calNew', { name: 'n', owner: 'org.scs', tenants: T, sourceState: 'ok' })],
];

let fail = 0;
for (const [row, label, want, fn] of C) {
  await reseed();
  const r = await fn();
  const got = r.status === 200 || r.status === 404 ? 'allow' : r.status === 403 ? 'deny' : `HTTP ${r.status}`;
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${row.padEnd(5)} ${want.padEnd(5)} got ${got.padEnd(5)}  ${label}${ok ? '' : '\n      ' + (r.text || '').slice(0, 300).replace(/\s+/g, ' ')}`);
}
console.log(`\nmatrix: ${C.length - fail}/${C.length} passed\n`);
process.exit(fail ? 1 : 0);
