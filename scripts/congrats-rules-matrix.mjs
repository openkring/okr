// scripts/congrats-rules-matrix.mjs — rules matrix for `congrats` (spec 1.251): private to the author until the
// server delivers the card, then owned by the recipient.
//
//   pnpm rules:congrats     # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator; same harness as scripts/drawing-rules-matrix.mjs. Reseeds before each case.
// 200 = allowed, 403 = denied. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('congrats-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:congrats`.');
  process.exit(2);
}
const HOST = `http://${EMU}`;
const P = process.env.GCLOUD_PROJECT || 'demo-okr-rules';
const BASE = `${HOST}/v1/projects/${P}/databases/(default)/documents`;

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
  const [sub, imp] = uid.split('#'); // 'uid#admin' = an impersonation session opened by 'admin'
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({
    iss: `https://securetoken.google.com/${P}`, aud: P, sub, user_id: sub, ...(imp ? { impersonatedBy: imp } : {}), iat: now, exp: now + 3600, auth_time: now,
    firebase: { sign_in_provider: 'password', identities: {} },
  })}.`;
}
// uid null = signed out (no Authorization header)
const auth = (uid) => (uid === null ? {} : { Authorization: `Bearer ${uid === 'owner' ? 'owner' : token(uid)}` });

async function req(uid, method, path, body, query = '') {
  const r = await fetch(path === '' ? `${BASE}${query}` : `${BASE}/${path}${query}`, {
    method, headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, text: await r.text() };
}
const set = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) });
const create = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) }, '?currentDocument.exists=false');
const get = (uid, path) => req(uid, 'GET', path);
const del = (uid, path) => req(uid, 'DELETE', path);

// ---- seed ----
const user = (personKey, roles, tenants = ['t1']) => ({ personKey, tenants, roles: { registered: true, ...roles } });
const card = (o) => ({
  tenants: ['t1'], isArchived: false, authorUid: 'uAuthor', authorKey: 'pAuthor', authorName: 'A', recipientKey: 'pRec', recipientName: 'R',
  date: '20270102', createdAt: '20261229120000', title: 'T', text: '', design: 'confetti', sound: 'none', linkUrl: '', linkLabel: '',
  filePath: '', fileName: '', fileType: '', delivered: false, shownAt: '', sharedWith: [], sharedTenant: '', ...o,
});
const template = (o) => ({
  tenants: ['t1'], isArchived: false, occasion: 'birthday', isActive: false, senderName: 'Club', title: 'T', text: '', design: 'confetti',
  sound: 'none', linkUrl: '', linkLabel: '', files: {}, lastRun: '', ...o,
});
const SEED = {
  'users/uAuthor': user('pAuthor', { contentAdmin: true }),
  'users/uEx': user('pEx', {}),                                 // wrote a card, lost the role since
  'users/uCA': user('pCA', { contentAdmin: true }),
  'users/uAdmin': user('pAdmin', { admin: true }),
  'users/uRec': user('pRec', {}),
  'users/uRec2': user('pRec', {}, ['t2']),                      // the same person in another app
  'users/uFriend': user('pFriend', {}),
  'users/uOther': user('pOther', {}, ['t2']),
  'users/uNoPerson': user('', {}),
  'congrats/secret': card({}),
  'congrats/exCard': card({ authorUid: 'uEx' }),
  'congrats/mine': card({ delivered: true }),
  'congrats/friend': card({ delivered: true, sharedWith: ['pFriend'] }),
  'congrats/team': card({ delivered: true, sharedTenant: 't1' }),
  'congrats/noRecipient': card({ delivered: true, recipientKey: '' }),
  'congrats/birthday': card({ authorUid: '', authorKey: '', delivered: true, templateKey: 't1_birthday', showUntil: '20270109' }),
  'congratsTemplates/t1_birthday': template({}),
};
const seed = async () => {
  await del('owner', 'congrats/new');
  await del('owner', 'congratsTemplates/t2_birthday');
  await del('owner', 'congratsTemplates/t1_other');
  for (const [path, data] of Object.entries(SEED)) {
    const r = await set('owner', path, data);
    if (r.status !== 200) throw new Error(`seed ${path}: ${r.status} ${r.text}`);
  }
};
const patch = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) }, '?' + Object.keys(data).map((k) => `updateMask.fieldPaths=${k}`).join('&'));
const eq = (f, v) => ({ fieldFilter: { field: { fieldPath: f }, op: 'EQUAL', value: enc(v) } });
const has = (f, v) => ({ fieldFilter: { field: { fieldPath: f }, op: 'ARRAY_CONTAINS', value: enc(v) } });
const list = (uid, ...filters) => req(uid, 'POST', '', {
  structuredQuery: { from: [{ collectionId: 'congrats' }], where: { compositeFilter: { op: 'AND', filters } } },
}, ':runQuery');

const S = 'congrats/secret';
const M = 'congrats/mine';
const T = 'congratsTemplates/t1_birthday';
const fresh = async (uid, o, path = T) => { await del('owner', T); return create(uid, path, template(o)); };
const CASES = [
  // before delivery
  ['author reads', 200, () => get('uAuthor', S)],
  ...['uCA', 'uAdmin', 'uRec', 'uFriend', 'uNoPerson', null].map((u) => [`${u ?? 'signed out'} does not read a waiting card`, 403, () => get(u, S)]),
  ['impersonated author does not read', 403, () => get('uAuthor#uAdmin', S)],
  ['author lists own', 200, () => list('uAuthor', eq('authorUid', 'uAuthor'))],
  ['content admin does not list the tenant', 403, () => list('uCA', has('tenants', 't1'))],
  ['recipient does not list waiting cards', 403, () => list('uRec', eq('recipientKey', 'pRec'))],
  ['content admin creates', 200, () => create('uAuthor', 'congrats/new', card({}))],
  ['member does not create', 403, () => create('uFriend', 'congrats/new', card({ authorUid: 'uFriend' }))],
  ['no card in the name of another', 403, () => create('uCA', 'congrats/new', card({}))],
  ['no card with the person of another', 403, () => create('uAuthor', 'congrats/new', card({ authorKey: 'pCA' }))],
  ['author does not change the person', 403, () => patch('uAuthor', S, { authorKey: 'pCA' })],
  ['no card for another app', 403, () => create('uAuthor', 'congrats/new', card({ tenants: ['t2'] }))],
  ['no delivered card', 403, () => create('uAuthor', 'congrats/new', card({ delivered: true }))],
  ['no file path from a client', 403, () => create('uAuthor', 'congrats/new', card({ filePath: 'tenant/t1/export/x' }))],
  ['no shared card', 403, () => create('uAuthor', 'congrats/new', card({ sharedTenant: 't1' }))],
  ['author changes the text', 200, () => patch('uAuthor', S, { text: 'x' })],
  ['author without the role does not change', 403, () => patch('uEx', 'congrats/exCard', { text: 'x' })],
  ['author does not deliver', 403, () => patch('uAuthor', S, { delivered: true })],
  ['author does not set the file path', 403, () => patch('uAuthor', S, { filePath: 'x' })],
  ['author does not share', 403, () => patch('uAuthor', S, { sharedWith: ['pFriend'] })],
  ['content admin does not change', 403, () => patch('uCA', S, { text: 'x' })],
  ['recipient does not share a waiting card', 403, () => patch('uRec', S, { sharedWith: ['pFriend'] })],
  ['author deletes', 200, () => del('uAuthor', S)],
  ['admin does not delete', 403, () => del('uAdmin', S)],
  // after delivery
  ['recipient reads', 200, () => get('uRec', M)],
  ['recipient reads in the other app', 200, () => get('uRec2', M)],
  ['recipient lists', 200, () => list('uRec', eq('recipientKey', 'pRec'), eq('delivered', true))],
  ['impersonated recipient does not read', 403, () => get('uRec#uAdmin', M)],
  ['author still reads', 200, () => get('uAuthor', M)],
  ['admin does not read', 403, () => get('uAdmin', M)],
  ['author no longer changes', 403, () => patch('uAuthor', M, { text: 'x' })],
  ['author no longer deletes', 403, () => del('uAuthor', M)],
  ['recipient shares with a person', 200, () => patch('uRec', M, { sharedWith: ['pFriend'] })],
  ['recipient shares with the app', 200, () => patch('uRec', M, { sharedTenant: 't1' })],
  ['recipient does not share with a foreign app', 403, () => patch('uRec', M, { sharedTenant: 't2' })],
  ['recipient does not change the text', 403, () => patch('uRec', M, { text: 'x' })],
  ['recipient deletes', 200, () => del('uRec', M)],
  ['stranger does not read', 403, () => get('uFriend', M)],
  // shared
  ['friend reads', 200, () => get('uFriend', 'congrats/friend')],
  ['friend lists', 200, () => list('uFriend', has('sharedWith', 'pFriend'))],
  ['friend does not pass it on', 403, () => patch('uFriend', 'congrats/friend', { sharedTenant: 't1' })],
  ['friend does not delete', 403, () => del('uFriend', 'congrats/friend')],
  ['others do not read it', 403, () => get('uCA', 'congrats/friend')],
  ['member reads a card shared with the app', 200, () => get('uFriend', 'congrats/team')],
  ['member lists cards shared with the app', 200, () => list('uFriend', eq('sharedTenant', 't1'))],
  ['other app does not', 403, () => get('uOther', 'congrats/team')],
  ['an empty person key matches nothing', 403, () => get('uNoPerson', 'congrats/noRecipient')],
  // fields only the birthday job writes
  ['no card with a template from a client', 403, () => create('uAuthor', 'congrats/new', card({ templateKey: 'x' }))],
  ['no card with a last day from a client', 403, () => create('uAuthor', 'congrats/new', card({ showUntil: '20270109' }))],
  ['a card with both fields empty is created', 200, () => create('uAuthor', 'congrats/new', card({ templateKey: '', showUntil: '' }))],
  ['author does not set the template', 403, () => patch('uAuthor', S, { templateKey: 'x' })],
  ['author does not set the last day', 403, () => patch('uAuthor', S, { showUntil: '20270109' })],
  ['recipient reads the birthday card', 200, () => get('uRec', 'congrats/birthday')],
  ['recipient shares the birthday card', 200, () => patch('uRec', 'congrats/birthday', { sharedWith: ['pFriend'] })],
  ['content admin does not read the birthday card', 403, () => get('uCA', 'congrats/birthday')],
  // the template
  ['content admin reads the template', 200, () => get('uCA', T)],
  ['admin reads the template', 200, () => get('uAdmin', T)],
  ['content admin reads the free id', 404, async () => { await del('owner', T); return get('uCA', T); }],
  ...['uRec', 'uOther', null, 'uCA#uAdmin'].map((u) => [`${u ?? 'signed out'} does not read the template`, 403, () => get(u, T)]),
  ['content admin creates the template', 200, () => fresh('uCA', {})],
  ['member does not create the template', 403, () => fresh('uRec', {})],
  ['no template of another app', 403, () => fresh('uCA', { tenants: ['t2'] }, 'congratsTemplates/t2_birthday')],
  ['no template of two apps', 403, () => fresh('uCA', { tenants: ['t1', 't2'] })],
  ['no template with another id', 403, () => fresh('uCA', {}, 'congratsTemplates/t1_other')],
  ['no template with files from a client', 403, () => fresh('uCA', { files: { default: { filePath: 'x' } } })],
  ['no template with a last run from a client', 403, () => fresh('uCA', { lastRun: '20270101' })],
  ['content admin changes the template', 200, () => patch('uCA', T, { text: 'x', isActive: true })],
  ['member does not change the template', 403, () => patch('uRec', T, { text: 'x' })],
  ['files stay with the server', 403, () => patch('uCA', T, { files: { default: { filePath: 'x' } } })],
  ['last run stays with the server', 403, () => patch('uCA', T, { lastRun: '20270101' })],
  ['the app of a template stays', 403, () => patch('uCA', T, { tenants: ['t2'] })],
  ['the occasion of a template stays', 403, () => patch('uCA', T, { occasion: 'x' })],
  ['nobody deletes the template', 403, () => del('uAdmin', T)],
];
let bad = 0;
for (const [name, want, run] of CASES) {
  await seed();
  const { status, text } = await run();
  if (status !== want) { bad++; console.error(`FAIL ${name}: ${status}, expected ${want} ${text.slice(0, 300)}`); }
}
console.log(`${CASES.length - bad}/${CASES.length} passed`);
process.exit(bad ? 1 : 0);
