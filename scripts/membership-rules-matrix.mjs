// scripts/membership-rules-matrix.mjs — rules matrix of the memberships collection (1.195, 2.120).
//
//   pnpm rules:membership   # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator (FIRESTORE_EMULATOR_HOST, set by `firebase emulators:exec`); it refuses
// otherwise. Seeds with the emulator's owner token (bypasses rules), then sends every client request over
// REST as the actor with an unsigned emulator ID token; each case runs on a freshly reseeded database.
// 200 = allowed, 403 = denied. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('membership-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:membership`.');
  process.exit(2);
}
const HOST = `http://${EMU}`;
const P = process.env.GCLOUD_PROJECT || 'demo-okr-rules';
const BASE = `${HOST}/v1/projects/${P}/databases/(default)/documents`;

function enc(v) {
  if (v === null) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return { integerValue: String(v) };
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
async function req(uid, method, path, body, query = '') {
  const r = await fetch(`${BASE}/${path}${query}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${uid === 'owner' ? 'owner' : token(uid)}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, text: await r.text() };
}
const set = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) });
const create = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) }, '?currentDocument.exists=false');
const del = (uid, path) => req(uid, 'DELETE', path);

// ---- seed ----------------------------------------------------------------------------------
const user = (roles, personKey, tenants = ['scs']) => ({ tenants, roles, personKey });
const ms = (o) => ({ tenants: ['scs'], memberKey: 'x', memberModelType: 'person', orgKey: 'scs', orgModelType: 'org', dateOfExit: '99991231', ...o });
const SEED = {
  'users/uAdmin': user({ admin: true }, 'pa'),
  'users/uPriv': user({ privileged: true }, 'pp'),
  'users/uMA': user({ memberAdmin: true }, 'pm'),
  'users/uTreas': user({ treasurer: true }, 'pt'),
  'users/uContent': user({ contentAdmin: true }, 'pc'),
  'users/uMember': user({ registered: true }, 'px'),
  'users/uGA': user({ registered: true }, 'ga'),
  'users/uMAx': user({ memberAdmin: true }, 'pz', ['xyz']),
  'groups/g1': { tenants: ['scs'], name: 'Crew', adminKeys: ['ga'] },
  'memberships/mOrg': ms({}),
  'memberships/mLegacy': (({ orgModelType, ...rest }) => rest)(ms({})),
  'memberships/mGrp': ms({ orgKey: 'g1', orgModelType: 'group' }),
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
const edit = (path, o) => ({ ...S(path), ...o });

// ---- cases: [row, label, expected 'allow'|'deny', fn] --------------------------------------
const C = [];
// club (org) memberships: create
for (const [uid, want] of [['uAdmin', 'allow'], ['uPriv', 'allow'], ['uMA', 'allow'], ['uTreas', 'deny'], ['uContent', 'deny'], ['uMember', 'deny'], ['uGA', 'deny'], ['uMAx', 'deny']]) {
  C.push([`OC-${uid}`, `${uid} creates a club membership`, want, () => create(uid, 'memberships/new', ms({}))]);
}
// club memberships: update (typed and legacy without orgModelType)
for (const [uid, want] of [['uAdmin', 'allow'], ['uMA', 'allow'], ['uTreas', 'allow'], ['uContent', 'deny'], ['uMember', 'deny'], ['uGA', 'deny'], ['uMAx', 'deny']]) {
  C.push([`OU-${uid}`, `${uid} ends a club membership`, want, () => set(uid, 'memberships/mOrg', edit('memberships/mOrg', { dateOfExit: '20261231' }))]);
  C.push([`OL-${uid}`, `${uid} ends a legacy club membership (no orgModelType)`, want, () => set(uid, 'memberships/mLegacy', edit('memberships/mLegacy', { dateOfExit: '20261231' }))]);
}
// club memberships: delete
for (const [uid, want] of [['uAdmin', 'allow'], ['uMA', 'allow'], ['uTreas', 'deny'], ['uMember', 'deny'], ['uGA', 'deny']]) {
  C.push([`OD-${uid}`, `${uid} deletes a club membership`, want, () => del(uid, 'memberships/mOrg')]);
}
// group memberships: create, update, delete
for (const [uid, want] of [['uAdmin', 'allow'], ['uMA', 'allow'], ['uGA', 'allow'], ['uTreas', 'deny'], ['uMember', 'deny']]) {
  C.push([`GC-${uid}`, `${uid} creates a group membership`, want, () => create(uid, 'memberships/new', ms({ orgKey: 'g1', orgModelType: 'group' }))]);
  C.push([`GU-${uid}`, `${uid} changes a group membership`, want, () => set(uid, 'memberships/mGrp', edit('memberships/mGrp', { sortOrder: 2 }))]);
  C.push([`GD-${uid}`, `${uid} deletes a group membership`, want, () => del(uid, 'memberships/mGrp')]);
}
// switching the type
C.push(
  ['X1', 'treasurer turns a club membership into a group one', 'deny', () => set('uTreas', 'memberships/mOrg', edit('memberships/mOrg', { orgKey: 'g1', orgModelType: 'group' }))],
  ['X2', 'group admin turns a group membership into a club one', 'deny', () => set('uGA', 'memberships/mGrp', edit('memberships/mGrp', { orgKey: 'scs', orgModelType: 'org' }))],
  ['X3', 'group admin turns a club membership into a group one', 'deny', () => set('uGA', 'memberships/mOrg', edit('memberships/mOrg', { orgKey: 'g1', orgModelType: 'group' }))],
  ['X4', 'memberAdmin moves a membership from club to group', 'allow', () => set('uMA', 'memberships/mOrg', edit('memberships/mOrg', { orgKey: 'g1', orgModelType: 'group' }))],
);

let fail = 0;
for (const [row, label, want, fn] of C) {
  await reseed();
  const r = await fn();
  const got = r.status === 200 ? 'allow' : r.status === 403 ? 'deny' : `HTTP ${r.status}`;
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${row.padEnd(12)} ${want.padEnd(5)} got ${got.padEnd(5)}  ${label}${ok ? '' : '\n      ' + (r.text || '').slice(0, 300).replace(/\s+/g, ' ')}`);
}
console.log(`\nmatrix: ${C.length - fail}/${C.length} passed\n`);
process.exit(fail ? 1 : 0);
