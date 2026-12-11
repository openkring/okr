// scripts/newsletter-rules-matrix.mjs — the newsletter rules matrix (spec 1.213 §5.10,
// planning/specs/2026-12-11-newsletter-scopes-spec.md).
//
//   pnpm rules:newsletter     # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator (FIRESTORE_EMULATOR_HOST, set by `firebase emulators:exec`); it refuses
// otherwise. Seeds with the emulator's owner token (bypasses rules), then sends every client request over
// REST as the actor with an unsigned emulator ID token; each case runs on a freshly reseeded database.
// 200 (or 404 = allowed, nothing there) = allowed, 403 = denied. Control cases (suffix c) go the other way
// and prove a denial is the rule under test, not a broken fixture. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('newsletter-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:newsletter`.');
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
const group = (o) => ({ name: 'Ruderer', kind: 'group', adminKeys: [], memberKeys: [], tenants: T, isArchived: false, ...o });
const newsletter = (o) => group({
  name: 'Infos', kind: 'newsletter', newsletterScope: 'tenant', parentModelType: 'org', parentKey: 'scs', ...o,
});
const sub = (o) => ({ groupKey: 'nlG', personKey: 'pS', state: 'confirmed', tenants: T, isArchived: false, ...o });
const SEED = {
  'users/uContent': user('pC', { registered: true, contentAdmin: true }),
  'users/uPriv': user('pPr', { registered: true, privileged: true }),
  'users/uMemberAdmin': user('pMA', { registered: true, memberAdmin: true }),
  'users/uParentAdmin': user('pPA'),
  'users/uNlAdmin': user('pNA'),
  'users/uMember': user('pM'),
  'users/uSub': user('pS'),
  'users/uKringAdmin': user('pPA2', { registered: true }, K),
  // the club group g1 (admin pPA) and its group newsletter nlG
  'groups/g1': group({ adminKeys: ['pPA'], memberKeys: ['pPA', 'pM'] }),
  'groups/nlG': newsletter({ newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1', adminKeys: ['pNA'] }),
  // the group's own newsletter as the server trigger creates it: `<groupKey>-newsletter`, WITHOUT the group's admins
  // (not copied since 1.213), so the group admin's access below goes through the live parent check only
  'groups/g1-newsletter': newsletter({ newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1', adminKeys: [] }),
  'newsletterSubscriptions/sG1': sub({ groupKey: 'g1-newsletter' }),
  // a tenant newsletter (owner = the tenant org)
  'groups/nlOrg': newsletter({ newsletterScope: 'public' }),
  // a pre-migration newsletter: no newsletterScope, no parent fields
  'groups/nlOld': { name: 'Alt', kind: 'newsletter', adminKeys: [], memberKeys: [], tenants: T, isArchived: false },
  // a group of another tenant whose admin key equals g1's admin: a group newsletter pointing at it must not
  // make pPA2 (kring) a manager of a scs newsletter, nor pPA a manager through a foreign parent
  'groups/gK': group({ adminKeys: ['pPA2'], tenants: K }),
  'groups/nlK': newsletter({ newsletterScope: 'group', parentModelType: 'group', parentKey: 'gK' }),
  // a group shared by two tenants (selfDetach must keep working)
  'groups/gShared': group({ tenants: ['scs', 'kring'] }),
  'newsletterSubscriptions/sG': sub({}),
  'newsletterSubscriptions/sOrg': sub({ groupKey: 'nlOrg' }),
  'newsletterSubscriptions/sK': sub({ groupKey: 'nlK' }),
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

// ---- cases: [row, label, expected 'allow'|'deny', fn] --------------------------------------
const NS = 'newsletterSubscriptions/';
const C = [
  // subscriptions: single-document reads
  ['N1', 'contentAdmin reads a subscription', 'allow', () => get('uContent', NS + 'sG')],
  ['N2', 'parent-group admin reads a subscription of the group newsletter', 'allow', () => get('uParentAdmin', NS + 'sG')],
  ['N2c', 'parent-group admin reads a subscription of a tenant newsletter', 'deny', () => get('uParentAdmin', NS + 'sOrg')],
  ['N3', 'plain member reads a subscription', 'deny', () => get('uMember', NS + 'sG')],
  ['N4', 'newsletter doc admin reads a subscription (as today)', 'allow', () => get('uNlAdmin', NS + 'sG')],
  ['N5', 'subscriber reads own subscription', 'allow', () => get('uSub', NS + 'sG')],
  ['N6', 'privileged reads a subscription', 'allow', () => get('uPriv', NS + 'sG')],
  ['N7', 'memberAdmin reads a subscription', 'allow', () => get('uMemberAdmin', NS + 'sG')],
  ['N8', 'foreign-tenant admin of the parent group reads (tenant gate)', 'deny', () => get('uKringAdmin', NS + 'sK')],
  ['N9', 'client writes a subscription', 'deny', () => set('uContent', NS + 'sG', { ...S(NS + 'sG'), state: 'unsubscribed' })],
  // newsletter docs (groups, kind 'newsletter'): created by the saveNewsletter callable only
  ['G1', 'privileged creates a newsletter doc', 'deny', () => create('uPriv', 'groups/nlNew', newsletter({ adminKeys: [] }))],
  ['G1m', 'memberAdmin creates a newsletter doc', 'deny', () => create('uMemberAdmin', 'groups/nlNew', newsletter({}))],
  ['G1c', 'privileged creates a plain group (control)', 'allow', () => create('uPriv', 'groups/gNew', group({}))],
  ['G2', 'privileged changes newsletterScope', 'deny', () => merge('uPriv', 'groups/nlOrg', { newsletterScope: 'tenant' })],
  ['G2s', 'privileged sets newsletterScope on a pre-migration doc', 'deny', () => merge('uPriv', 'groups/nlOld', { newsletterScope: 'public' })],
  ['G3', 'privileged changes parentKey', 'deny', () => merge('uPriv', 'groups/nlG', { parentKey: 'g2' })],
  ['G3m', 'privileged changes parentModelType', 'deny', () => merge('uPriv', 'groups/nlG', { parentModelType: 'org' })],
  ['G3k', 'privileged turns a newsletter into a group', 'deny', () => merge('uPriv', 'groups/nlOrg', { kind: 'group' })],
  ['G3g', 'privileged turns a group into a newsletter', 'deny', () => merge('uPriv', 'groups/g1', { kind: 'newsletter' })],
  ['G3t', 'privileged removes a tenant of a newsletter (detach)', 'deny', () => set('owner', 'groups/nlOrg', newsletter({ newsletterScope: 'public', tenants: ['scs', 'kring'] })).then(() => merge('uPriv', 'groups/nlOrg', { tenants: ['kring'] }))],
  ['G4', 'privileged renames a newsletter (old app, merge)', 'allow', () => merge('uPriv', 'groups/nlOrg', { name: 'Neu' })],
  ['G4f', 'privileged renames a newsletter (full write, fields kept)', 'allow', () => set('uPriv', 'groups/nlG', { ...S('groups/nlG'), name: 'Neu' })],
  ['G4o', 'privileged renames a pre-migration newsletter without newsletterScope', 'allow', () => set('uPriv', 'groups/nlOld', { ...S('groups/nlOld'), name: 'Neu' })],
  ['G4m', 'memberAdmin archives a newsletter', 'allow', () => merge('uMemberAdmin', 'groups/nlOrg', { isArchived: true })],
  ['G4x', 'plain member renames a newsletter', 'deny', () => merge('uMember', 'groups/nlOrg', { name: 'Neu' })],
  // groups: no foreign tenant added by a client (security review, tenantUpdateNoForeignAdd)
  ['G5', 'privileged adds a foreign tenant to a group', 'deny', () => merge('uPriv', 'groups/g1', { tenants: ['scs', 'kring'] })],
  ['G5a', 'group admin adds a foreign tenant to its group', 'deny', () => merge('uParentAdmin', 'groups/g1', { tenants: ['scs', 'kring'] })],
  ['G5c', 'group admin renames its group (control)', 'allow', () => merge('uParentAdmin', 'groups/g1', { name: 'Skuller' })],
  ['G5d', 'privileged detaches its tenant from a shared group', 'allow', () => merge('uPriv', 'groups/gShared', { tenants: ['kring'] })],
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

// ---- list queries in the shape the newsletter services send (groupKey == + tenant) -----------
const sv = (v) => (Array.isArray(v) ? { arrayValue: { values: v.map(sv) } } : { stringValue: v });
const f = (field, op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value: sv(value) } });
async function runQuery(uid, coll, filters) {
  const body = { structuredQuery: { from: [{ collectionId: coll }], where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } } } };
  const r = await fetch(`${BASE}:runQuery`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: JSON.stringify(body) });
  const t = await r.json();
  return r.ok ? `allow (${t.filter((x) => x.document).length} docs)` : `deny ${r.status}`;
}
const byGroup = (g) => [f('groupKey', 'EQUAL', g), f('tenants', 'ARRAY_CONTAINS', 'scs')];
const Q = [
  ['contentAdmin lists the subscriptions of a newsletter', 'uContent', byGroup('nlG'), 'allow (1 docs)'],
  ['parent-group admin lists the subscriptions of the group newsletter', 'uParentAdmin', byGroup('nlG'), 'allow (1 docs)'],
  ['parent-group admin lists a tenant newsletter (control)', 'uParentAdmin', byGroup('nlOrg'), 'deny'],
  ['plain member lists the subscriptions of a newsletter (control)', 'uMember', byGroup('nlG'), 'deny'],
  ['newsletter doc admin lists its subscriptions', 'uNlAdmin', byGroup('nlG'), 'allow (1 docs)'],
  ['memberAdmin lists the subscriptions of a newsletter', 'uMemberAdmin', byGroup('nlOrg'), 'allow (1 docs)'],
  ['group admin WITHOUT a manager role lists the subscriptions of `<g>-newsletter` (listByGroup)', 'uParentAdmin', byGroup('g1-newsletter'), 'allow (1 docs)'],
  ['plain group member lists the subscriptions of `<g>-newsletter` (control)', 'uMember', byGroup('g1-newsletter'), 'deny'],
  ['subscriber lists own subscriptions', 'uSub', [f('personKey', 'EQUAL', 'pS'), f('tenants', 'ARRAY_CONTAINS', 'scs')], 'allow (4 docs)'],
  ['member lists all subscriptions of the tenant (control)', 'uMember', [f('tenants', 'ARRAY_CONTAINS', 'scs')], 'deny'],
];
await reseed();
let qfail = 0;
for (const [l, u, filters, w] of Q) {
  const g = await runQuery(u, 'newsletterSubscriptions', filters);
  const ok = g.startsWith(w);
  if (!ok) qfail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${w.padEnd(14)} got ${g.padEnd(16)} ${l}`);
}
console.log(`\nqueries: ${Q.length - qfail}/${Q.length} passed`);
process.exit(fail || qfail ? 1 : 0);
