// scripts/check-avatar-rules.mjs
//
// Checks the firestore.rules of /avatars/{id} (planning/specs/2026-12-11-avatar-tenancy-spec.md §5) against
// the Firestore emulator: every row of the rules table — bare `person.<okey>` portraits, the `system`
// org/location defaults, `<t>.<type>.<okey>` overrides, malformed ids and reads — with callers of the own
// tenant, another tenant, the subject person and the operator. Each case reseeds the emulator, then tries
// one write or read as one caller and compares allow/deny with the expectation. Prints a markdown table and
// exits non-zero when a case differs.
//
// Emulator only (demo project, nothing is written anywhere else). Run from the repo root:
//
//   pnpm rules:build && firebase emulators:exec --only firestore --project demo-avatars "node scripts/check-avatar-rules.mjs"
//
// VERBOSE=1 prints the rules error of every denied case.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, setDoc, updateDoc, deleteDoc, getDoc, terminate, setLogLevel } = require('firebase/firestore');
setLogLevel('silent');

const PROJECT = 'demo-avatars';
const [HOST, PORT] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
const BASE = `http://${HOST}:${PORT}/v1/projects/${PROJECT}/databases/(default)/documents`;

const USERS = {
  scsMember: { tenants: ['scs'], roles: { registered: true }, personKey: 'm1' },
  scsMemberAdmin: { tenants: ['scs'], roles: { registered: true, memberAdmin: true }, personKey: 'ma1' },
  scsPriv: { tenants: ['scs'], roles: { registered: true, privileged: true }, personKey: 'pr1' },
  selfP1: { tenants: ['scs'], roles: { registered: true }, personKey: 'p1' },
  selfP4: { tenants: ['scs'], roles: { registered: true }, personKey: 'p4' },
  kwaMember: { tenants: ['kwa'], roles: { registered: true }, personKey: 'k1' },
  kwaMemberAdmin: { tenants: ['kwa'], roles: { registered: true, memberAdmin: true }, personKey: 'k2' },
  zzzMemberAdmin: { tenants: ['zzz'], roles: { registered: true, memberAdmin: true }, personKey: 'z1' },
  zzzPriv: { tenants: ['zzz'], roles: { registered: true, privileged: true }, personKey: 'z2' },
  operator: { tenants: ['bka'], roles: { registered: true, admin: true }, personKey: 'op' },
};
const PERSONS = {
  p1: ['scs', 'kwa'], p2: ['scs'], p4: ['scs'], 'a.b': ['scs'], p5: ['bka'], m1: ['scs'], p6: ['scs', 'bka'],
};
const SP = 'tenant/scs/person/p1/avatar/1.jpg';
const AVATARS = {
  'person.p1': ['scs', 'kwa'],
  'person.p6': ['scs', 'bka'],
  'org.o1': ['system'],
  'scs.person.p2': ['scs'],
  'scs.org.o1': ['scs'],
  'scs.group.g1': ['scs'],
  'scs.person.p3': ['scs', 'bka'],
  'kwa.person.p1': ['kwa'],
};

function fsValue(v) {
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fsValue) } };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsValue(x)])) } };
  throw new Error('unsupported ' + v);
}
async function adminPut(path, data) {
  const r = await fetch(`${BASE}/${path}`, {
    method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }),
  });
  if (!r.ok) throw new Error(`seed ${path}: ${r.status} ${await r.text()}`);
}
async function reseed() {
  const r = await fetch(`http://${HOST}:${PORT}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!r.ok) throw new Error('clear failed ' + r.status);
  for (const [uid, u] of Object.entries(USERS)) await adminPut(`users/${uid}`, u);
  for (const [k, t] of Object.entries(PERSONS)) await adminPut(`persons/${k}`, { tenants: t });
  for (const [k, t] of Object.entries(AVATARS)) await adminPut(`avatars/${k}`, { tenants: t, storagePath: SP, isArchived: false });
}

const dbs = {};
function db(uid) {
  if (!dbs[uid]) {
    const app = initializeApp({ projectId: PROJECT, apiKey: 'x' }, uid);
    const d = getFirestore(app);
    connectFirestoreEmulator(d, HOST, Number(PORT), { mockUserToken: { sub: uid, user_id: uid } });
    dbs[uid] = { app, d };
  }
  return dbs[uid].d;
}
const av = (tenants, storagePath = 'tenant/scs/person/x/avatar/2.jpg') => ({ tenants, storagePath, isArchived: false });
const NEWSP = { storagePath: 'tenant/scs/person/p1/avatar/9.jpg' };

// [row, caller, op, id, data, expected]
const CASES = [
  ['person.<okey> create', 'selfP4', 'set', 'person.p4', av(['scs']), true],
  ['person.<okey> create', 'scsMember', 'set', 'person.p2', av(['scs']), false],
  ['person.<okey> create', 'scsMemberAdmin', 'set', 'person.p2', av(['scs']), true],
  ['person.<okey> create', 'scsPriv', 'set', 'person.p2', av(['scs']), true],
  ['person.<okey> create', 'kwaMemberAdmin', 'set', 'person.p2', av(['kwa']), false],
  ['person.<okey> create', 'scsMemberAdmin', 'set', 'person.p2', av(['system']), false],
  ['person.<okey> create', 'scsMemberAdmin', 'set', 'person.p2', av(['scs', 'kwa']), false],
  ['person.<okey> create', 'scsMemberAdmin', 'set', 'person.p2', av(['kwa']), false],
  ['person.<okey> create', 'scsMemberAdmin', 'set', 'person.nope', av(['scs']), false],
  ['person.<okey> create (dotted okey)', 'scsMemberAdmin', 'set', 'person.a.b', av(['scs']), true],
  ['person.<okey> create', 'operator', 'set', 'person.p5', av(['bka']), true],
  // F5: a caller who is neither the subject nor the operator replaces a portrait only when every non-operator
  // tenant on it is one of the caller's tenants (the client's onlyThisTenant)
  ['person.<okey> update (portrait of [scs,kwa])', 'scsMemberAdmin', 'update', 'person.p1', NEWSP, false],
  ['person.<okey> update (portrait of [scs,kwa])', 'kwaMemberAdmin', 'update', 'person.p1', NEWSP, false],
  ['person.<okey> update (portrait of [scs,kwa])', 'scsPriv', 'update', 'person.p1', { isArchived: true }, false],
  ['person.<okey> update (portrait of [scs,bka])', 'scsMemberAdmin', 'update', 'person.p6', NEWSP, true],
  ['person.<okey> update (portrait of [scs,bka])', 'scsPriv', 'update', 'person.p6', { isArchived: true }, true],
  ['person.<okey> update (self, [scs,kwa])', 'selfP1', 'update', 'person.p1', NEWSP, true],
  ['person.<okey> update (operator, [scs,bka])', 'operator', 'update', 'person.p6', NEWSP, true],
  ['person.<okey> update', 'scsMember', 'update', 'person.p6', NEWSP, false],
  ['person.<okey> update', 'zzzMemberAdmin', 'update', 'person.p1', NEWSP, false],
  ['person.<okey> update', 'zzzMemberAdmin', 'update', 'person.p6', NEWSP, false],
  ['person.<okey> update', 'scsMemberAdmin', 'update', 'person.p6', { tenants: ['scs'] }, false],
  ['person.<okey> update (setDoc over existing)', 'scsMemberAdmin', 'set', 'person.p6', av(['scs']), false],
  ['person.<okey> update (setDoc, same tenants)', 'scsMemberAdmin', 'set', 'person.p6', av(['scs', 'bka']), true],
  ['person.<okey> update (setDoc, same tenants, [scs,kwa])', 'scsMemberAdmin', 'set', 'person.p1', av(['scs', 'kwa']), false],
  ['person.<okey> update', 'scsMemberAdmin', 'update', 'person.p6', { foo: 'x' }, false],
  ['person.<okey> delete', 'scsMemberAdmin', 'delete', 'person.p1', null, false],
  ['person.<okey> delete', 'scsPriv', 'delete', 'person.p1', null, true],
  ['person.<okey> delete', 'zzzPriv', 'delete', 'person.p1', null, false],
  ['org.<okey> create', 'scsPriv', 'set', 'org.o2', av(['system']), true],
  ['org.<okey> create', 'scsMemberAdmin', 'set', 'org.o2', av(['system']), false],
  ['org.<okey> create', 'scsPriv', 'set', 'org.o2', av(['scs']), false],
  ['location.<okey> create', 'scsPriv', 'set', 'location.l1', av(['system']), true],
  ['org.<okey> update (setDoc over existing)', 'scsPriv', 'set', 'org.o1', av(['system']), false],
  ['org.<okey> update', 'scsPriv', 'update', 'org.o1', NEWSP, false],
  ['org.<okey> update', 'operator', 'update', 'org.o1', NEWSP, true],
  ['org.<okey> delete', 'scsPriv', 'delete', 'org.o1', null, false],
  ['org.<okey> delete', 'operator', 'delete', 'org.o1', null, true],
  ['group.<okey> bare create', 'scsPriv', 'set', 'group.g1', av(['scs']), false],
  ['group.<okey> bare create', 'scsPriv', 'set', 'group.g1', av(['system']), false],
  ['<t>.person.<okey> create (old client, own)', 'scsMember', 'set', 'scs.person.m1', av(['scs']), true],
  ['<t>.person.<okey> create', 'scsMemberAdmin', 'set', 'scs.person.p1', av(['scs']), true],
  ['<t>.person.<okey> create', 'scsMember', 'set', 'scs.person.p1', av(['scs']), false],
  ['<t>.person.<okey> create', 'kwaMemberAdmin', 'set', 'scs.person.x', av(['scs']), false],
  ['<t>.person.<okey> create', 'kwaMemberAdmin', 'set', 'scs.person.x', av(['kwa']), false],
  ['<t>.person.<okey> create', 'scsMemberAdmin', 'set', 'scs.person.p1', av(['system']), false],
  ['<t>.person.<okey> create', 'scsMemberAdmin', 'set', 'scs.person.p1', av(['scs', 'kwa']), false],
  ['<t>.person.<okey> update (setDoc)', 'scsMemberAdmin', 'set', 'scs.person.p2', av(['scs']), true],
  ['<t>.person.<okey> update', 'scsMember', 'update', 'scs.person.p2', NEWSP, false],
  ['<t>.person.<okey> update (legacy [scs,bka])', 'scsMemberAdmin', 'update', 'scs.person.p3', NEWSP, true],
  ['<t>.person.<okey> update (legacy normalise)', 'scsMemberAdmin', 'set', 'scs.person.p3', av(['scs']), true],
  ['<t>.person.<okey> update (legacy widen)', 'scsMemberAdmin', 'update', 'scs.person.p3', { tenants: ['scs', 'bka', 'kwa'] }, false],
  ['<t>.person.<okey> delete', 'scsMemberAdmin', 'delete', 'scs.person.p2', null, true],
  ['<t>.person.<okey> delete', 'kwaMemberAdmin', 'delete', 'scs.person.p2', null, false],
  ['<t>.person.<okey> delete', 'scsMember', 'delete', 'scs.person.p2', null, false],
  ['<t>.org.<okey> update (setDoc)', 'scsMember', 'set', 'scs.org.o1', av(['scs']), true],
  ['<t>.org.<okey> update', 'kwaMember', 'set', 'scs.org.o1', av(['kwa']), false],
  ['<t>.org.<okey> delete', 'scsMember', 'delete', 'scs.org.o1', null, true],
  ['<t>.group.<okey> create', 'scsMember', 'set', 'scs.group.g2', av(['scs']), true],
  ['<t>.group.<okey> update', 'kwaMember', 'set', 'scs.group.g1', av(['scs']), false],
  ['<t>.resource.<okey> create', 'scsMember', 'set', 'scs.resource.r1', av(['scs']), true],
  ['<t>.responsibility.<okey> create', 'scsMember', 'set', 'scs.responsibility.r1', av(['scs']), false],
  ['<t>.responsibility.<okey> create', 'scsPriv', 'set', 'scs.responsibility.r1', av(['scs']), true],
  ['<t>.<unknown>.<okey> create', 'scsMember', 'set', 'scs.section.s1', av(['scs']), true],
  ['malformed <t>.<okey>', 'scsPriv', 'set', 'scs.x', av(['scs']), false],
  ['malformed no dot', 'scsPriv', 'set', 'nodots', av(['scs']), false],
  ['read foreign override', 'scsMember', 'get', 'kwa.person.p1', null, true],
  ['read shared', 'kwaMember', 'get', 'person.p1', null, true],
];

const rows = [];
let fails = 0;
for (const [row, caller, op, id, data, expected] of CASES) {
  await reseed();
  const ref = doc(db(caller), 'avatars', id);
  let actual = true, err = '';
  try {
    if (op === 'set') await setDoc(ref, data);
    else if (op === 'update') await updateDoc(ref, data);
    else if (op === 'delete') await deleteDoc(ref);
    else await getDoc(ref);
  } catch (e) { actual = false; err = e.code ?? String(e); if (process.env.VERBOSE) console.error(`## ${row} | ${caller} | ${op} ${id}\n${e.message}`); }
  const ok = actual === expected;
  if (!ok) fails++;
  rows.push(`| ${row} | ${caller} | ${op} \`${id}\`${data ? ' ' + JSON.stringify(data.tenants ?? Object.keys(data)) : ''} | ${expected ? 'allow' : 'deny'} | ${actual ? 'allow' : 'deny'}${err && err !== 'permission-denied' ? ' (' + err + ')' : ''} | ${ok ? 'ok' : 'FAIL'} |`);
}
console.log('| Row | Caller | Op | Expected | Actual | |\n|---|---|---|---|---|---|');
console.log(rows.join('\n'));
console.log(`\n${CASES.length - fails}/${CASES.length} as expected`);
for (const { app, d } of Object.values(dbs)) { await terminate(d); await deleteApp(app); }
process.exit(fails ? 1 : 0);
