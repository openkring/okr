// scripts/security-rules-matrix.mjs — rules matrix of the security event detection collections (spec 1.228).
//
//   pnpm rules:security     # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator (FIRESTORE_EMULATOR_HOST, set by `firebase emulators:exec`); it refuses
// otherwise. Seeds with the emulator's owner token (bypasses rules), then sends every client request over
// REST as the actor with an unsigned emulator ID token; each case runs on a freshly reseeded database.
// 200 (or 404 = allowed, nothing there) = allowed, 403 = denied. Control cases (suffix c) must go the other way and prove the denial is the
// rule under test, not a broken fixture. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('security-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:security`.');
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
  if (v.__ts) return { timestampValue: v.__ts };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
}
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const PAST = { __ts: '2020-01-01T00:00:00Z' };

// `extra` adds claims; { impersonatedBy: 'uAdmin' } is what an admin's impersonation session carries.
function token(uid, extra = {}) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({
    iss: `https://securetoken.google.com/${P}`, aud: P, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
    firebase: { sign_in_provider: 'password', identities: {} }, ...extra,
  })}.`;
}
// uid 'imp:<uid>' = that user inside an impersonation session
const auth = (uid) => (uid === 'anon' ? {} : {
  Authorization: `Bearer ${uid === 'owner' ? 'owner' : uid.startsWith('imp:') ? token(uid.slice(4), { impersonatedBy: 'uSupport' }) : token(uid)}`,
});

async function req(uid, method, path, body, query = '') {
  const r = await fetch(`${BASE}/${path}${query}`, {
    method, headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, text: await r.text() };
}
const set = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) });
const create = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) }, '?currentDocument.exists=false');
const get = (uid, path) => req(uid, 'GET', path);
const del = (uid, path) => req(uid, 'DELETE', path);
// a list query, filtered by tenant plus further [field, op, value] clauses; rules check the filters, not each stored doc
async function list(uid, collectionId, tenant, ...clauses) {
  const filters = [['tenants', 'ARRAY_CONTAINS', tenant], ...clauses]
    .map(([f, op, v]) => ({ fieldFilter: { field: { fieldPath: f }, op, value: enc(v) } }));
  const r = await fetch(`${BASE}:runQuery`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(uid) },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId }], where: { compositeFilter: { op: 'AND', filters } } } }),
  });
  return { status: r.status, text: await r.text() };
}
// write with fields set to the server's request time (the only way to satisfy `== request.time`)
async function commitTs(uid, path, data, tsFields, mustNotExist) {
  const write = {
    update: { name: `${DOCS}/${path}`, fields: fields(data) },
    updateTransforms: tsFields.map((f) => ({ fieldPath: f, setToServerValue: 'REQUEST_TIME' })),
    ...(mustNotExist ? { currentDocument: { exists: false } } : {}),
  };
  const r = await fetch(`${BASE}:commit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: JSON.stringify({ writes: [write] }),
  });
  return { status: r.status, text: await r.text() };
}

// several writes in ONE request (a batch): rules see get() before and getAfter() after the whole batch
// w = { path, data, mustNotExist? } | { del: path }
async function commit(uid, writes) {
  const body = {
    writes: writes.map((w) => (w.del
      ? { delete: `${DOCS}/${w.del}` }
      : { update: { name: `${DOCS}/${w.path}`, fields: fields(w.data) }, ...(w.mustNotExist ? { currentDocument: { exists: false } } : {}) })),
  };
  const r = await fetch(`${BASE}:commit`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: JSON.stringify(body) });
  return { status: r.status, text: await r.text() };
}

// ---- seed ----------------------------------------------------------------------------------
const user = (roles, tenants) => ({ tenants, roles, personKey: 'p' });
const session = (o) => ({ isActive: true, userKey: '', tenants: ['scs'], startedAt: '20261214', lastSeenAt: '20261214', ...o });
const vault = (t) => ({
  ownerKind: 'person', ownerKey: 'p', name: 'Kasse', icon: 'key', color: '', memberPersonKeys: ['p'], keyEpoch: 1, needsRotation: false,
  hasRecoveryShare: true, createdBy: 'p', createdAt: '20261201', updatedAt: '20261201', tenants: [t], isArchived: false,
});
const vaultItem = (t) => ({ ciphertext: 'Y3Q=', iv: 'aXY=', keyEpoch: 1, createdAt: '20261201', updatedAt: '20261201', updatedBy: 'p', tenants: [t], isArchived: false });
const activity = (t, o = {}) => ({
  tenants: [t], isArchived: false, timestamp: '20261229120000', scope: 'person', action: 'create', roleNeeded: 'registered',
  payload: 'p: A B', author: { key: 'p' }, ...o,
});
const SEED = {
  'users/uOp': user({ admin: true }, ['bka']),
  'users/uAdmin': user({ admin: true }, ['scs']),
  'users/uMember': user({ registered: true }, ['scs']),
  'security-events/e1': { status: 'open', severity: 'high', uid: 'uMember', createdAt: '20261214' },
  'security-events/e1/history/h1': { kind: 'created', at: '20261214' },
  'security/lock/history/000001': { kind: 'action', at: '2026-12-18T10:00:00.000Z' },
  'security-activity/a1': { uid: 'uMember', ip: '203.0.113.1', at: '20261214' },
  'known-networks/uMember': { asns: [] },
  'security-counters/c1': { n: 1 },
  'sessions/s1': session({}),
  'activities/scs': activity('scs'),
  'activities/bka': activity('bka'),
  'users/uPriv': user({ registered: true, privileged: true }, ['scs']),
  'app-config/scs': { tenantId: 'scs', appName: 'SCS' },
  // what the lock cases write to: the member's in scs, the operator's in bka
  ...Object.fromEntries([['scs', 'uMember'], ['bka', 'uOp']].flatMap(([t, uid]) => [
    [`tags/${t}`, { tenants: [t], isArchived: false, name: 'a' }],
    [`vaults/${t}`, vault(t)],
    [`vaults/${t}/shares/p`, { wrapped: { epk: {}, iv: 'aXY=', ct: 'Y3Q=' }, keyEpoch: 1, grantedBy: 'p', signature: 'c2ln', tenants: [t], isArchived: false }],
    [`vaults/${t}/items/i1`, vaultItem(t)],
    [`users/${uid}/badge/counts`, { chat: 1 }],
    [`users/${uid}/fcmTokens/t1`, { token: 't' }],
    [`users/${uid}/seen/calevent.1`, { count: 1 }],
  ])),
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
// not seeded: the existence of the doc is the project lock
const LOCK = { readOnly: true, since: '2026-12-18T10:00:00.000Z', by: 'uOp', reason: 'r', eventKey: '' };
const setLock = async (doc) => { const r = await (doc ? set('owner', 'security/lock', doc) : del('owner', 'security/lock')); if (r.status !== 200) throw new Error(`lock: ${r.status}`); };
const whileLocked = (fn) => async () => { await setLock(LOCK); return fn(); };
const PATHS = ['security-events/e1', 'security-events/e1/history/h1', 'security-activity/a1', 'known-networks/uMember', 'security-counters/c1', 'security/lock', 'security/lock/history/000001'];

// ---- cases: [row, label, expected 'allow'|'deny', fn] --------------------------------------
const C = [
  ['R1c', 'operator reads security-events (control)', 'allow', () => get('uOp', 'security-events/e1')],
  ['R1', 'tenant admin cannot read security-events', 'deny', () => get('uAdmin', 'security-events/e1')],
  ['R1m', 'member cannot read security-events', 'deny', () => get('uMember', 'security-events/e1')],
  ['R2', 'operator reads event history', 'allow', () => get('uOp', 'security-events/e1/history/h1')],
  ['R2c', 'tenant admin cannot read event history', 'deny', () => get('uAdmin', 'security-events/e1/history/h1')],
  ['R3', 'operator reads security-activity', 'allow', () => get('uOp', 'security-activity/a1')],
  ['R3c', 'tenant admin cannot read security-activity', 'deny', () => get('uAdmin', 'security-activity/a1')],
  ['L1c', 'operator reads the lock (control)', 'allow', whileLocked(() => get('uOp', 'security/lock'))],
  ['L1', 'tenant admin cannot read the lock', 'deny', whileLocked(() => get('uAdmin', 'security/lock'))],
  ['L1m', 'member cannot read the lock', 'deny', whileLocked(() => get('uMember', 'security/lock'))],
  ['L2', 'operator reads the lock history', 'allow', () => get('uOp', 'security/lock/history/000001')],
  ['L2c', 'tenant admin cannot read the lock history', 'deny', () => get('uAdmin', 'security/lock/history/000001')],
  ['L3', 'operator cannot create another doc next to the lock', 'deny', () => create('uOp', 'security/other', { x: 1 })],
  ...PATHS.flatMap((p, i) => [
    ['W' + i, `operator cannot write ${p}`, 'deny', () => set('uOp', p, { x: 1 })],
    ['W' + i + 'a', `tenant admin cannot write ${p}`, 'deny', () => set('uAdmin', p, { x: 1 })],
    ['W' + i + 'd', `operator cannot delete ${p}`, 'deny', () => del('uOp', p)],
  ]),
  ['L4', 'operator cannot delete the existing lock', 'deny', whileLocked(() => del('uOp', 'security/lock'))],
  ['L4a', 'operator cannot change the existing lock', 'deny', whileLocked(() => set('uOp', 'security/lock', { ...LOCK, readOnly: false }))],
  ['L4b', 'tenant admin cannot delete the existing lock', 'deny', whileLocked(() => del('uAdmin', 'security/lock'))],
  ['K1', 'operator cannot read known-networks', 'deny', () => get('uOp', 'known-networks/uMember')],
  ['K2', 'owner of the baseline cannot read known-networks', 'deny', () => get('uMember', 'known-networks/uMember')],
  ['K3', 'operator cannot read security-counters', 'deny', () => get('uOp', 'security-counters/c1')],
  // app-config.security sets the alert threshold and the allowed countries: operator-only
  ['A1', 'tenant admin cannot set app-config security', 'deny', () => set('uAdmin', 'app-config/scs', { ...S('app-config/scs'), security: { alertSeverity: 'high' } })],
  ['A1c', 'tenant admin edits another app-config field (control)', 'allow', () => set('uAdmin', 'app-config/scs', { ...S('app-config/scs'), appName: 'X' })],
  ['A2', 'operator sets app-config security', 'allow', () => set('uOp', 'app-config/scs', { ...S('app-config/scs'), security: { alertSeverity: 'high' } })],
  // sessions: country/asn are server-owned since spec 1.228
  ['S1c', 'client fallback create without country/asn still works (control)', 'allow', () => create('uMember', 'sessions/n1', session({}))],
  ['S1d', 'current client fallback create with country empty and asn 0 is allowed', 'allow', () => create('uMember', 'sessions/n1', session({ country: '', asn: 0 }))],
  ['S1', 'create with country CH is denied', 'deny', () => create('uMember', 'sessions/n1', session({ country: 'CH' }))],
  ['S1b', 'create with asn 3303 is denied', 'deny', () => create('uMember', 'sessions/n1', session({ asn: 3303 }))],
  ['S2c', 'client heartbeat update without country/asn works (control)', 'allow', () => set('uMember', 'sessions/s1', { ...S('sessions/s1'), lastSeenAt: '20261215' })],
  ['S2m', 'merge-style heartbeat (updateMask, lastSeenAt only) is allowed', 'allow', () => req('uMember', 'PATCH', 'sessions/s1', { fields: fields({ lastSeenAt: '20261216' }) }, '?updateMask.fieldPaths=lastSeenAt')],
  ['S2u', 'merge update re-sending the stored country empty and asn 0 unchanged is allowed', 'allow', async () => { await set('owner', 'sessions/s1', session({ country: '', asn: 0 })); return req('uMember', 'PATCH', 'sessions/s1', { fields: fields({ lastSeenAt: '20261216', country: '', asn: 0 }) }, '?updateMask.fieldPaths=lastSeenAt&updateMask.fieldPaths=country&updateMask.fieldPaths=asn'); }],
  ['S3', 'create with endedBy forceLogout is denied', 'deny', () => create('uMember', 'sessions/n1', session({ endedBy: 'forceLogout' }))],
  ['S3c', 'create with endedBy empty is allowed (control)', 'allow', () => create('uMember', 'sessions/n1', session({ endedBy: '' }))],
  ['S4', 'client cannot set endedBy on an existing session', 'deny', () => set('uMember', 'sessions/s1', { ...S('sessions/s1'), endedBy: 'forceLogout' })],
  ['S5', 'client cannot revive a force-ended session', 'deny', async () => { await set('owner', 'sessions/s1', session({ isActive: false, endedBy: 'forceLogout' })); return req('uMember', 'PATCH', 'sessions/s1', { fields: fields({ isActive: true }) }, '?updateMask.fieldPaths=isActive'); }],
  ['S5c', 'client can update an ended session without endedBy (control)', 'allow', async () => { await set('owner', 'sessions/s1', session({ isActive: false })); return req('uMember', 'PATCH', 'sessions/s1', { fields: fields({ isActive: true }) }, '?updateMask.fieldPaths=isActive'); }],
  ['S2', 'client cannot set country on an existing session', 'deny', () => set('uMember', 'sessions/s1', { ...S('sessions/s1'), country: 'CH' })],
  ['S2b', 'client cannot set asn on an existing session', 'deny', () => set('uMember', 'sessions/s1', { ...S('sessions/s1'), asn: 3303 })],
  // activities (the audit log): read by same-tenant admins only, whatever `roleNeeded` says; members still write
  ['AC1c', 'admin reads an activity of the own tenant (control)', 'allow', () => get('uAdmin', 'activities/scs')],
  ['AC1', 'member cannot read an activity', 'deny', () => get('uMember', 'activities/scs')],
  ['AC1p', 'privileged user cannot read an activity', 'deny', () => get('uPriv', 'activities/scs')],
  ['AC2', 'admin cannot read an activity of another tenant', 'deny', () => get('uAdmin', 'activities/bka')],
  ['AC3', 'the query of the activity list, as admin', 'allow', () => list('uAdmin', 'activities', 'scs', ['isArchived', 'EQUAL', false], ['timestamp', 'GREATER_THAN_OR_EQUAL', '20261201000000'])],
  ['AC3m', 'the same query as member', 'deny', () => list('uMember', 'activities', 'scs', ['isArchived', 'EQUAL', false], ['timestamp', 'GREATER_THAN_OR_EQUAL', '20261201000000'])],
  ['AC3t', 'the same query as admin for another tenant', 'deny', () => list('uAdmin', 'activities', 'bka', ['isArchived', 'EQUAL', false])],
  ['AC4', 'the last-run query of the AOC hub, as admin', 'allow', () => list('uAdmin', 'activities', 'scs', ['scope', 'EQUAL', 'aoc'])],
  ['AC7c', 'admin archives an activity (control)', 'allow', () => set('uAdmin', 'activities/scs', activity('scs', { isArchived: true }))],
  ['AC7', 'member cannot archive an activity', 'deny', () => set('uMember', 'activities/scs', activity('scs', { isArchived: true }))],
  ['AC7p', 'privileged user cannot archive an activity', 'deny', () => set('uPriv', 'activities/scs', activity('scs', { isArchived: true }))],
  ['AC7t', 'admin cannot archive an activity of another tenant', 'deny', () => set('uAdmin', 'activities/bka', activity('bka', { isArchived: true }))],
  ['AC8', 'member cannot change the payload', 'deny', () => set('uMember', 'activities/scs', activity('scs', { payload: 'x' }))],
  ['AC9', 'member cannot delete an activity', 'deny', () => del('uMember', 'activities/scs')],
  ['AC5', 'member still logs an activity', 'allow', () => create('uMember', 'activities/n1', activity('scs'))],
  ['AC6', 'a sign-in without a user is still logged', 'allow', () => create('anon', 'activities/n1', activity('scs', { scope: 'auth', author: { key: '' } }))],
];

// ---- the project write lock (spec 1.228 §4.9): the same writes and reads under every state of security/lock ----
const LOCK_STATES = [
  ['locked', LOCK, false],
  ['no lock doc', null, true],
  // the doc is the lock, whatever it holds: a damaged one locks (fail closed)
  ['empty lock doc', {}, false],
  ['readOnly false', { readOnly: false }, false],
  ['readOnly missing', { reason: 'r' }, false],
];
const lockWrites = (uid, t) => [
  ['creates a tag', () => create(uid, 'tags/new', { tenants: [t], isArchived: false, name: 'n' })],
  ['updates a tag', () => set(uid, `tags/${t}`, { ...S(`tags/${t}`), name: 'b' })],
  ['deletes a tag', () => del(uid, `tags/${t}`)],
  ['creates a vault item', () => create(uid, `vaults/${t}/items/new`, vaultItem(t))],
  ['updates a vault item', () => set(uid, `vaults/${t}/items/i1`, { ...vaultItem(t), updatedAt: '20261202' })],
  ['writes the badge', () => set(uid, `users/${uid}/badge/counts`, { chat: 2 })],
  ['deletes the badge', () => del(uid, `users/${uid}/badge/counts`)],
  ['writes a push token (split allow)', () => set(uid, `users/${uid}/fcmTokens/t2`, { token: 'x' })],
  ['writes a seen marker (split allow)', () => set(uid, `users/${uid}/seen/calevent.1`, { count: 2 })],
  ['writes three docs in one batch', () => commit(uid, ['a', 'b', 'c'].map((k) => ({ path: `tags/${k}`, data: { tenants: [t], isArchived: false, name: k } })))],
];
const lockReads = (uid, t) => [`tags/${t}`, `vaults/${t}`, `vaults/${t}/items/i1`, `users/${uid}`, `users/${uid}/badge/counts`, `users/${uid}/fcmTokens/t1`, `users/${uid}/seen/calevent.1`];
const anonymousSession = () => fetch(`${BASE}/sessions?documentId=anon`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fields(session({})) }),
}).then(async (r) => ({ status: r.status, text: await r.text() }));
for (const [i, [state, doc, isOpen]] of LOCK_STATES.entries()) {
  const under = (row, label, want, fn) => C.push([`X${i}${row}`, `${state}: ${label}`, want, async () => { await setLock(doc); return fn(); }]);
  lockWrites('uMember', 'scs').forEach(([label, fn], k) => under(`m${k}`, `member ${label}`, isOpen ? 'allow' : 'deny', fn));
  lockWrites('uOp', 'bka').forEach(([label, fn], k) => under(`o${k}`, `operator ${label}`, 'allow', fn));
  under('a', 'tenant admin edits the app-config', isOpen ? 'allow' : 'deny', () => set('uAdmin', 'app-config/scs', { ...S('app-config/scs'), appName: 'X' }));
  under('s', 'anonymous session create', isOpen ? 'allow' : 'deny', anonymousSession);
  lockReads('uMember', 'scs').forEach((path, k) => under(`r${k}`, `member reads ${path}`, 'allow', () => get('uMember', path)));
  under('rf', 'member cannot read a foreign tag', 'deny', () => get('uMember', 'tags/bka'));
  under('rt', "another user's push token stays unreadable", 'deny', () => get('uAdmin', 'users/uMember/fcmTokens/t1'));
}

// the roles that only the server op setUserRoles writes (spec 1.228, Plan F); the other roles stay with the admin
const withRoles = (uid, roles) => ({ ...S(`users/${uid}`), roles });
for (const role of ['admin', 'privileged', 'treasurer', 'auditor']) {
  C.push([`U-${role}+`, `an admin grants ${role}`, 'deny', () => set('uAdmin', 'users/uMember', withRoles('uMember', { registered: true, [role]: true }))]);
  C.push([`U-${role}-`, `an admin takes ${role} away`, 'deny', async () => {
    await set('owner', 'users/uMember', withRoles('uMember', { registered: true, [role]: true }));
    return set('uAdmin', 'users/uMember', withRoles('uMember', { registered: true }));
  }]);
  C.push([`U-${role}c`, `an admin creates a user with ${role}`, 'deny', () => create('uAdmin', 'users/uNew', user({ registered: true, [role]: true }, ['scs']))]);
}
C.push(
  ['U1', 'an admin grants memberAdmin', 'allow', () => set('uAdmin', 'users/uMember', withRoles('uMember', { registered: true, memberAdmin: true }))],
  ['U2', 'an admin saves a user with unchanged sensitive roles', 'allow', async () => {
    const doc = withRoles('uMember', { registered: true, privileged: true, treasurer: true });
    await set('owner', 'users/uMember', doc);
    return set('uAdmin', 'users/uMember', { ...doc, roles: { ...doc.roles, memberAdmin: true }, firstName: 'A' });
  }],
  ['U3', 'an admin creates a user without a sensitive role', 'allow', () => create('uAdmin', 'users/uNew', user({ registered: true }, ['scs']))],
  ['U4', 'a user edits the own name', 'allow', () => set('uMember', 'users/uMember', { ...S('users/uMember'), firstName: 'A' })],
  ['U5', 'an admin edits the own name', 'allow', () => set('uAdmin', 'users/uAdmin', { ...S('users/uAdmin'), firstName: 'A' })],
  ['U6', 'a user changes the own roles', 'deny', () => set('uMember', 'users/uMember', withRoles('uMember', { registered: true, memberAdmin: true }))],
  ['U7', 'the operator grants admin as a client', 'deny', () => set('uOp', 'users/uOp', withRoles('uOp', { admin: true, treasurer: true }))],
  ['U8', 'uhuModerator stays locked', 'deny', () => set('uAdmin', 'users/uMember', withRoles('uMember', { registered: true, uhuModerator: true }))],
);

let fail = 0;
for (const [row, label, want, fn] of C) {
  await reseed();
  const r = await fn();
  const got = r.status === 200 || r.status === 404 ? 'allow' : r.status === 403 ? 'deny' : `HTTP ${r.status}`;
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${row.padEnd(6)} ${want.padEnd(5)} got ${got.padEnd(5)}  ${label}${ok ? '' : '\n      ' + (r.text || '').slice(0, 300).replace(/\s+/g, ' ')}`);
}
console.log(`\nmatrix: ${C.length - fail}/${C.length} passed\n`);
process.exit(fail ? 1 : 0);
