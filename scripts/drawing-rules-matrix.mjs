// scripts/drawing-rules-matrix.mjs — rules matrix for `drawings`, the whiteboard rights (spec 1.239 §11.2,
// §4.3, §17.1), `instruments` (spec 2.24) and `mindmaps` (spec 1.250), which share the board functions.
//
//   pnpm rules:drawing     # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator (FIRESTORE_EMULATOR_HOST, set by `firebase emulators:exec`); it refuses
// otherwise. Same harness as scripts/marketplace-rules-matrix.mjs: seeds with the owner token (bypasses rules),
// sends every client request over REST with an unsigned emulator ID token, reseeds before each case.
// 200 = allowed, 403 = denied. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('drawing-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:drawing`.');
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
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({
    iss: `https://securetoken.google.com/${P}`, aud: P, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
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
// one atomic commit, the shape of DrawingFileService.commitVersion's transaction
const NAME = `projects/${P}/databases/(default)/documents/`;
const commit = (uid, writes) => req(uid, 'POST', '', { writes }, ':commit');
const wCreate = (path, data) => ({ update: { name: NAME + path, fields: fields(data) }, currentDocument: { exists: false } });
const wPatch = (path, data) => ({ update: { name: NAME + path, fields: fields(data) }, updateMask: { fieldPaths: Object.keys(data) } });
// a folder create needs the key free: the seed has scs-drawings, so drop it first (owner bypasses rules)
const createFolder = async (uid, key, data) => { await del('owner', 'folders/' + key); return create(uid, 'folders/' + key, data); };
const saveVersionAs = (uid, pk) => commit(uid, [
  wCreate('docs/v2', version({ authorKey: pk, priorVersionKey: 'doc1', fullPath: 'tenant/scs/document/dRegEdit-v2.okrdraw.json' })),
  wPatch(D + 'dRegEdit', { documentKey: 'v2', versionCount: 2, updatedAt: '2026-12-22T11:00:00Z', updatedBy: pk }),
  wPatch('docs/doc1', { isArchived: true }),
]);

// ---- seed ----------------------------------------------------------------------------------
const T = ['scs'];
const drawing = (o) => ({
  name: 'Skizze', tenants: T, isArchived: false, index: '', tags: '', notes: '', width: 1600, height: 900,
  documentKey: 'doc1', versionCount: 1, updatedAt: '2026-12-22T10:00:00Z', updatedBy: 'pCA',
  roleNeeded: 'registered', editRoleNeeded: 'contentAdmin', ...o,
});
const board = (o) => ({
  name: 'Brett', tenants: T, isArchived: false, index: '', tags: '', notes: '', description: '', templateKey: '',
  author: { key: 'pAuthor', name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' },
  visibility: '', items: [], ...o,
});
const instrument = (o) => ({
  name: 'SWOT', tenants: T, isArchived: false, index: '', tags: '', notes: '', type: 'swot', description: '',
  author: { key: 'pAuthor', name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' },
  visibility: '', topics: [], ...o,
});
const mindmap = (o) => { const d = { ...instrument({ name: 'Mindmap' }), nodes: [], ...o }; delete d.type; delete d.topics; return d; };
const drawingsFolder = () => ({
  name: 'drawings', title: 'Zeichnungen', tenants: T, isArchived: false, index: '', ownerKey: '', membersMayUpload: true,
});
const version = (o) => ({
  title: 'Skizze', type: 'drawing', tenants: T, isArchived: false, index: '', authorKey: 'pCA', folderKeys: ['scs-drawings'],
  fullPath: 'tenant/scs/document/dRegEdit-v1.okrdraw.json', priorVersionKey: '', ...o,
});
const SEED = {
  'users/uMember': { tenants: T, roles: { registered: true }, personKey: 'pMember' },
  'users/uAuthor': { tenants: T, roles: { registered: true }, personKey: 'pAuthor' },
  'users/uCA': { tenants: T, roles: { registered: true, contentAdmin: true }, personKey: 'pCA' },
  'users/uPriv': { tenants: T, roles: { registered: true, privileged: true }, personKey: 'pPriv' },
  'users/uAdmin': { tenants: T, roles: { admin: true }, personKey: 'pAdmin' },
  'users/uForeign': { tenants: ['kring'], roles: { registered: true, contentAdmin: true }, personKey: 'pF' },
  'users/uMulti': { tenants: ['scs', 'kring'], roles: { registered: true, contentAdmin: true }, personKey: 'pMulti' },
  'drawings/dReg': drawing({}),
  'drawings/dPub': drawing({ roleNeeded: 'public' }),
  'drawings/dNone': drawing({ roleNeeded: 'none' }),
  'drawings/dPriv': drawing({ roleNeeded: 'privileged' }),
  'drawings/dAdminEdit': drawing({ editRoleNeeded: 'admin' }),
  'drawings/dRegEdit': drawing({ editRoleNeeded: 'registered' }),
  'drawings/dPubEdit': drawing({ roleNeeded: 'public', editRoleNeeded: 'registered' }),
  'drawings/dShared': drawing({ tenants: ['scs', 'kring'], editRoleNeeded: 'registered' }),
  'whiteboards/wLegacy': board({}),
  'whiteboards/wVis': board({ visibility: 'registered' }),
  'whiteboards/wRole': board({ roleNeeded: 'registered' }),
  'whiteboards/wRoleEdit': board({ roleNeeded: 'registered', editRoleNeeded: 'registered' }),
  'whiteboards/wAdminEdit': board({ editRoleNeeded: 'admin' }),
  'mindmaps/mOwn': mindmap({}),
  'mindmaps/mVis': mindmap({ visibility: 'registered' }),
  'instruments/iOwn': instrument({}),
  'instruments/iVis': instrument({ visibility: 'registered' }),
  // the shared drawings folder (open folder, ruling R11) with the live version dRegEdit points at
  'folders/scs-drawings': drawingsFolder(),
  'docs/doc1': version({}),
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
const D = 'drawings/';
const W = 'whiteboards/';
const I = 'instruments/';
const M = 'mindmaps/';

// ---- cases: [row, label, expected 'allow'|'deny', fn] --------------------------------------
const C = [
  // drawings — read
  ['D1', 'member reads registered drawing', 'allow', () => get('uMember', D + 'dReg')],
  ['D2', 'signed-out reads registered drawing', 'deny', () => get(null, D + 'dReg')],
  ['D3', 'signed-out reads none drawing', 'allow', () => get(null, D + 'dNone')],
  ['D3b', 'signed-out reads public drawing', 'allow', () => get(null, D + 'dPub')],
  ['D4', 'member reads privileged drawing', 'deny', () => get('uMember', D + 'dPriv')],
  ['D4c', 'privileged reads privileged drawing (control)', 'allow', () => get('uPriv', D + 'dPriv')],
  ['D5', 'foreign-tenant reads registered drawing', 'deny', () => get('uForeign', D + 'dReg')],
  ['D6', 'member reads missing drawing (clean not-found)', 'allow', () => get('uMember', D + 'gone').then((r) => ({ ...r, status: r.status === 404 ? 200 : r.status }))],
  // drawings — create
  ['D7', 'member creates with editRoleNeeded contentAdmin', 'deny', () => create('uMember', D + 'n1', drawing({}))],
  ['D7c', 'contentAdmin creates (control)', 'allow', () => create('uCA', D + 'n1', drawing({}))],
  ['D8', 'member creates with editRoleNeeded registered', 'allow', () => create('uMember', D + 'n1', drawing({ editRoleNeeded: 'registered' }))],
  ['D9', 'contentAdmin creates in foreign tenant', 'deny', () => create('uCA', D + 'n1', drawing({ tenants: ['kring'] }))],
  ['D10', 'signed-out creates with editRoleNeeded public', 'deny', () => create(null, D + 'n1', drawing({ roleNeeded: 'public', editRoleNeeded: 'public' }))],
  // drawings — update
  ['D11', 'contentAdmin lowers editRoleNeeded admin→registered', 'deny', () => set('uCA', D + 'dAdminEdit', { ...S(D + 'dAdminEdit'), editRoleNeeded: 'registered' })],
  ['D11c', 'admin lowers editRoleNeeded admin→registered (control)', 'allow', () => set('uAdmin', D + 'dAdminEdit', { ...S(D + 'dAdminEdit'), editRoleNeeded: 'registered' })],
  ['D12', 'contentAdmin updates name', 'allow', () => set('uCA', D + 'dReg', { ...S(D + 'dReg'), name: 'Neu' })],
  ['D13', 'member updates contentAdmin drawing', 'deny', () => set('uMember', D + 'dReg', { ...S(D + 'dReg'), name: 'Neu' })],
  ['D14', 'member updates registered-edit drawing', 'allow', () => set('uMember', D + 'dRegEdit', { ...S(D + 'dRegEdit'), name: 'Neu' })],
  ['D15', 'member raises editRoleNeeded registered→admin', 'deny', () => set('uMember', D + 'dRegEdit', { ...S(D + 'dRegEdit'), editRoleNeeded: 'admin' })],
  ['D16', 'foreign contentAdmin updates', 'deny', () => set('uForeign', D + 'dReg', { ...S(D + 'dReg'), name: 'Neu' })],
  ['D17', 'contentAdmin moves drawing to foreign tenant', 'deny', () => set('uCA', D + 'dReg', { ...S(D + 'dReg'), tenants: ['kring'] })],
  // drawings — public roleNeeded only by a content manager (ruling R5)
  ['D19', 'member creates with roleNeeded public', 'deny', () => create('uMember', D + 'n1', drawing({ roleNeeded: 'public', editRoleNeeded: 'registered' }))],
  ['D20', 'member updates roleNeeded registered→public', 'deny', () => set('uMember', D + 'dRegEdit', { ...S(D + 'dRegEdit'), roleNeeded: 'public' })],
  ['D20b', 'member updates roleNeeded registered→none', 'deny', () => set('uMember', D + 'dRegEdit', { ...S(D + 'dRegEdit'), roleNeeded: 'none' })],
  ['D21', 'contentAdmin creates with roleNeeded public', 'allow', () => create('uCA', D + 'n1', drawing({ roleNeeded: 'public' }))],
  ['D22', 'contentAdmin updates roleNeeded registered→public', 'allow', () => set('uCA', D + 'dReg', { ...S(D + 'dReg'), roleNeeded: 'public' })],
  ['D23', 'member edits name of an already-public drawing', 'allow', () => set('uMember', D + 'dPubEdit', { ...S(D + 'dPubEdit'), name: 'Neu' })],
  // drawings — no foreign tenant added (final review #1; pattern tenantUpdateNoForeignAdd)
  ['D24', 'contentAdmin creates with an extra foreign tenant', 'deny', () => create('uCA', D + 'n1', drawing({ tenants: ['scs', 'kring'] }))],
  ['D25', 'member creates registered-edit with an extra foreign tenant', 'deny', () => create('uMember', D + 'n1', drawing({ tenants: ['scs', 'kring'], editRoleNeeded: 'registered' }))],
  ['D26', 'contentAdmin adds a foreign tenant on update', 'deny', () => set('uCA', D + 'dReg', { ...S(D + 'dReg'), tenants: ['scs', 'kring'] })],
  ['D27', 'member adds a foreign tenant to a registered-edit drawing', 'deny', () => set('uMember', D + 'dRegEdit', { ...S(D + 'dRegEdit'), tenants: ['scs', 'kring'] })],
  ['D28', 'user of both tenants creates for both (control)', 'allow', () => create('uMulti', D + 'n1', drawing({ tenants: ['scs', 'kring'] }))],
  ['D29', 'member edits a drawing that already has a foreign tenant (control)', 'allow', () => set('uMember', D + 'dShared', { ...S(D + 'dShared'), name: 'Neu' })],
  // drawings — delete
  ['D18', 'member deletes', 'deny', () => del('uMember', D + 'dRegEdit')],
  ['D18c', 'contentAdmin deletes (control)', 'allow', () => del('uCA', D + 'dReg')],
  // drawings folder — the `<tenant>-drawings` key is reserved for content managers (ruling R11); a member
  // saves versions into it because it is an open folder (membersMayUpload)
  ['F1', 'member creates scs-drawings folder (as owner)', 'deny', () => createFolder('uMember', 'scs-drawings', { ...drawingsFolder(), ownerKey: 'pMember' })],
  ['F1c', 'member creates an ordinary own folder (control)', 'allow', () => createFolder('uMember', 'scs-mine', { ...drawingsFolder(), name: 'mine', ownerKey: 'pMember' })],
  ['F2', 'content manager creates scs-drawings folder', 'allow', () => createFolder('uCA', 'scs-drawings', drawingsFolder())],
  ['F3', 'member saves a version into scs-drawings (doc create + pointer + archive prior)', 'allow', () => saveVersionAs('uMember', 'pMember')],
  ['F3b', 'member saves a version authored as someone else', 'deny', () => saveVersionAs('uMember', 'pCA')],
  // whiteboards — today's behaviour (no new fields)
  ['W1', 'author reads legacy board', 'allow', () => get('uAuthor', W + 'wLegacy')],
  ['W2', 'plain member reads legacy board', 'deny', () => get('uMember', W + 'wLegacy')],
  ['W3', 'privileged reads legacy board', 'allow', () => get('uPriv', W + 'wLegacy')],
  ['W4', 'author edits legacy board', 'allow', () => set('uAuthor', W + 'wLegacy', { ...S(W + 'wLegacy'), name: 'Neu' })],
  ['W5', 'plain member edits legacy board', 'deny', () => set('uMember', W + 'wLegacy', { ...S(W + 'wLegacy'), name: 'Neu' })],
  ['W6', 'privileged edits legacy board', 'allow', () => set('uPriv', W + 'wLegacy', { ...S(W + 'wLegacy'), name: 'Neu' })],
  ['W7', 'member reads board with visibility registered', 'allow', () => get('uMember', W + 'wVis')],
  ['W8', 'member edits board with visibility registered', 'deny', () => set('uMember', W + 'wVis', { ...S(W + 'wVis'), name: 'Neu' })],
  // whiteboards — new fields
  ['W9', 'member reads board with roleNeeded registered, empty visibility', 'allow', () => get('uMember', W + 'wRole')],
  ['W10', 'member edits board with only roleNeeded', 'deny', () => set('uMember', W + 'wRole', { ...S(W + 'wRole'), name: 'Neu' })],
  ['W11', 'member edits board with editRoleNeeded registered', 'allow', () => set('uMember', W + 'wRoleEdit', { ...S(W + 'wRoleEdit'), name: 'Neu' })],
  ['W12', 'member raises board editRoleNeeded to admin', 'deny', () => set('uMember', W + 'wRoleEdit', { ...S(W + 'wRoleEdit'), editRoleNeeded: 'admin' })],
  ['W13', 'author edits board with editRoleNeeded admin', 'deny', () => set('uAuthor', W + 'wAdminEdit', { ...S(W + 'wAdminEdit'), name: 'Neu' })],
  ['W13c', 'admin edits board with editRoleNeeded admin (control)', 'allow', () => set('uAdmin', W + 'wAdminEdit', { ...S(W + 'wAdminEdit'), name: 'Neu' })],
  ['W14', 'author strips editRoleNeeded admin to regain edit', 'deny', () => { const d = { ...S(W + 'wAdminEdit') }; delete d.editRoleNeeded; return set('uAuthor', W + 'wAdminEdit', d); }],
  ['W15', 'foreign tenant reads board with roleNeeded registered', 'deny', () => get('uForeign', W + 'wRole')],
  ['W16', 'member creates board as self', 'allow', () => create('uMember', W + 'n1', board({ author: { ...S(W + 'wLegacy').author, key: 'pMember' } }))],
  ['W17', 'member creates board as someone else', 'deny', () => create('uMember', W + 'n1', board({}))],
  // whiteboards — author cannot be forged (fix round 1)
  ['W19', 'member creates board as someone else with editRoleNeeded registered', 'deny', () => create('uMember', W + 'n1', board({ editRoleNeeded: 'registered' }))],
  ['W19c', 'member creates board as self with editRoleNeeded registered (control)', 'allow', () => create('uMember', W + 'n1', board({ editRoleNeeded: 'registered', author: { ...S(W + 'wLegacy').author, key: 'pMember' } }))],
  ['W20', 'member changes author on registered-edit board', 'deny', () => set('uMember', W + 'wRoleEdit', { ...S(W + 'wRoleEdit'), author: { ...S(W + 'wRoleEdit').author, key: 'pMember' } })],
  ['W21', 'legacy author sets editRoleNeeded and hands author over in one write', 'deny', () => set('uAuthor', W + 'wLegacy', { ...S(W + 'wLegacy'), editRoleNeeded: 'registered', author: { ...S(W + 'wLegacy').author, key: 'pMember' } })],
  ['W22', 'content manager creates board for someone else', 'allow', () => create('uCA', W + 'n1', board({}))],
  ['W23', 'content manager reassigns author', 'allow', () => set('uPriv', W + 'wLegacy', { ...S(W + 'wLegacy'), author: { ...S(W + 'wLegacy').author, key: 'pMember' } })],
  // whiteboards — no foreign tenant added (final review #1)
  ['W24', 'member creates board as self with an extra foreign tenant', 'deny', () => create('uMember', W + 'n1', board({ tenants: ['scs', 'kring'], author: { ...S(W + 'wLegacy').author, key: 'pMember' } }))],
  ['W25', 'author adds a foreign tenant to own board', 'deny', () => set('uAuthor', W + 'wLegacy', { ...S(W + 'wLegacy'), tenants: ['scs', 'kring'] })],
  ['W26', 'content manager adds a foreign tenant to a board', 'deny', () => set('uPriv', W + 'wLegacy', { ...S(W + 'wLegacy'), tenants: ['scs', 'kring'] })],
  ['W27', 'user of both tenants creates board for both (control)', 'allow', () => create('uMulti', W + 'n1', board({ tenants: ['scs', 'kring'] }))],
  ['W18', 'member deletes own board', 'deny', () => del('uAuthor', W + 'wLegacy')],
  ['W18c', 'privileged deletes board (control)', 'allow', () => del('uPriv', W + 'wLegacy')],
  // mindmaps (1.250) — the same rule block on a third collection
  ['M1', 'author reads own mindmap', 'allow', () => get('uAuthor', M + 'mOwn')],
  ['M2', 'member reads an unshared mindmap', 'deny', () => get('uMember', M + 'mOwn')],
  ['M3', 'member reads a shared mindmap', 'allow', () => get('uMember', M + 'mVis')],
  ['M4', 'foreign tenant reads a shared mindmap', 'deny', () => get('uForeign', M + 'mVis')],
  ['M5', 'signed out reads a shared mindmap', 'deny', () => get(null, M + 'mVis')],
  ['M6', 'member creates a mindmap as self', 'allow', () => create('uMember', M + 'n1', mindmap({ author: { ...S(M + 'mOwn').author, key: 'pMember' } }))],
  ['M7', 'member creates a mindmap as someone else', 'deny', () => create('uMember', M + 'n1', mindmap({}))],
  ['M8', 'author saves the topics', 'allow', () => commit('uAuthor', [wPatch(M + 'mOwn', { nodes: [], index: '' })])],
  ['M9', 'member saves topics on a shared mindmap', 'deny', () => commit('uMember', [wPatch(M + 'mVis', { nodes: [], index: '' })])],
  ['M10', 'author hard-deletes own mindmap', 'deny', () => del('uAuthor', M + 'mOwn')],
  ['M11', 'content manager hard-deletes a mindmap', 'allow', () => del('uCA', M + 'mOwn')],
  // instruments (2.24) — the board functions on a model with only author + visibility
  ['I1', 'author reads own instrument', 'allow', () => get('uAuthor', I + 'iOwn')],
  ['I2', 'plain member reads it', 'deny', () => get('uMember', I + 'iOwn')],
  ['I3', 'privileged reads it', 'allow', () => get('uPriv', I + 'iOwn')],
  ['I4', 'member reads instrument with visibility registered', 'allow', () => get('uMember', I + 'iVis')],
  ['I5', 'foreign content manager reads it', 'deny', () => get('uForeign', I + 'iVis')],
  ['I6', 'signed-out reads it', 'deny', () => get(null, I + 'iVis')],
  ['I7', 'member reads missing instrument (clean not-found)', 'allow', () => get('uMember', I + 'gone').then((r) => ({ ...r, status: r.status === 404 ? 200 : r.status }))],
  ['I8', 'admin creates instrument as self', 'allow', () => create('uAdmin', I + 'n1', instrument({ author: { ...S(I + 'iOwn').author, key: 'pAdmin' } }))],
  ['I8b', 'admin creates instrument without author (no person found)', 'allow', () => { const d = instrument({}); delete d.author; return create('uAdmin', I + 'n1', d); }],
  ['I9', 'member creates instrument as someone else', 'deny', () => create('uMember', I + 'n1', instrument({}))],
  ['I9c', 'member creates instrument as self (control)', 'allow', () => create('uMember', I + 'n1', instrument({ author: { ...S(I + 'iOwn').author, key: 'pMember' } }))],
  ['I10', 'admin creates in foreign tenant', 'deny', () => create('uAdmin', I + 'n1', instrument({ tenants: ['kring'] }))],
  ['I11', 'author saves topics only (saveTopics)', 'allow', () => commit('uAuthor', [wPatch(I + 'iOwn', { topics: [{ key: 't1', cell: 's', rank: 'a' }], index: 'n:swot' })])],
  ['I12', 'member saves topics on a visible instrument', 'deny', () => commit('uMember', [wPatch(I + 'iVis', { topics: [], index: '' })])],
  ['I13', 'author archives own instrument (the app delete)', 'allow', () => commit('uAuthor', [wPatch(I + 'iOwn', { isArchived: true })])],
  ['I14', 'author adds a foreign tenant', 'deny', () => set('uAuthor', I + 'iOwn', { ...S(I + 'iOwn'), tenants: ['scs', 'kring'] })],
  ['I15', 'author hands the instrument over', 'deny', () => set('uAuthor', I + 'iOwn', { ...S(I + 'iOwn'), author: { ...S(I + 'iOwn').author, key: 'pMember' } })],
  ['I16', 'foreign content manager updates it', 'deny', () => set('uForeign', I + 'iOwn', { ...S(I + 'iOwn'), name: 'Neu' })],
  ['I17', 'author hard-deletes own instrument', 'deny', () => del('uAuthor', I + 'iOwn')],
  ['I17c', 'privileged hard-deletes it (control)', 'allow', () => del('uPriv', I + 'iOwn')],
  ['I18', 'author shares own instrument with the members', 'allow', () => commit('uAuthor', [wPatch(I + 'iOwn', { visibility: 'registered' })])],
  ['I18b', 'author stops sharing it', 'allow', () => commit('uAuthor', [wPatch(I + 'iOwn', { visibility: '' })])],
  ['I18c', 'member changes the visibility of a visible instrument', 'deny', () => commit('uMember', [wPatch(I + 'iVis', { visibility: '' })])],
];

let fail = 0;
for (const [row, label, want, fn] of C) {
  await reseed();
  const r = await fn();
  const got = r.status === 200 ? 'allow' : r.status === 403 ? 'deny' : `HTTP ${r.status}`;
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${row.padEnd(6)} ${want.padEnd(5)} got ${got.padEnd(5)}  ${label}${ok ? '' : '\n      ' + r.text.slice(0, 300).replace(/\s+/g, ' ')}`);
}
console.log(`\nmatrix: ${C.length - fail}/${C.length} passed\n`);

// ---- queries that must stay provable (the shape the list pages send: getSystemQuery) ----------
const sv = (v) => (typeof v === 'boolean' ? { booleanValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(sv) } } : { stringValue: v });
const f = (field, op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value: sv(value) } });
const q = (coll) => ({ structuredQuery: { from: [{ collectionId: coll }], where: { compositeFilter: { op: 'AND', filters: [f('isArchived', 'EQUAL', false), f('tenants', 'ARRAY_CONTAINS_ANY', ['scs', 'system'])] } } } });
async function runQuery(uid, body) {
  const r = await fetch(`${BASE}:runQuery`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: JSON.stringify(body) });
  const t = await r.json();
  return r.ok ? `allow (${t.filter((x) => x.document).length} docs)` : `deny ${r.status}`;
}
// a member's board list (ruling R6): one provable query per boardSeen branch, as boardListQueries builds them
const qb = (extra, coll = 'whiteboards') => { const b = q(coll); b.structuredQuery.where.compositeFilter.filters.push(extra); return b; };
const MEMBER_VALUES = ['registered', 'public', 'none', 'anonymous'];
const cases = [
  ['drawing list, contentAdmin', 'uCA', q('drawings'), 'allow'],
  // a member's drawing list (final review #2): roleNeeded in the held roles + public spellings, as drawingListQueries builds it
  ['drawing list, member, tenant query (not provable)', 'uMember', q('drawings'), 'deny'],
  ['drawing list, member, roleNeeded in held', 'uMember', qb(f('roleNeeded', 'IN', MEMBER_VALUES), 'drawings'), 'allow'],
  ['drawing list, member, roleNeeded in not held', 'uMember', qb(f('roleNeeded', 'IN', ['registered', 'privileged']), 'drawings'), 'deny'],
  ['drawing list, signed-out, roleNeeded in public spellings', null, qb(f('roleNeeded', 'IN', MEMBER_VALUES.slice(1)), 'drawings'), 'allow'],
  ['whiteboard list, privileged', 'uPriv', q('whiteboards'), 'allow'],
  ['whiteboard list, member, tenant query (not provable)', 'uMember', q('whiteboards'), 'deny'],
  ['whiteboard list, member, author.key == me', 'uAuthor', qb(f('author.key', 'EQUAL', 'pAuthor')), 'allow'],
  ['whiteboard list, member, author.key == other', 'uMember', qb(f('author.key', 'EQUAL', 'pAuthor')), 'deny'],
  ['whiteboard list, member, visibility in held', 'uMember', qb(f('visibility', 'IN', MEMBER_VALUES)), 'allow'],
  ['whiteboard list, member, roleNeeded in held', 'uMember', qb(f('roleNeeded', 'IN', MEMBER_VALUES)), 'allow'],
  ['whiteboard list, member, editRoleNeeded in held', 'uMember', qb(f('editRoleNeeded', 'IN', MEMBER_VALUES)), 'allow'],
  ['mindmap list, privileged', 'uPriv', q('mindmaps'), 'allow'],
  ['mindmap list, member, tenant query (not provable)', 'uMember', q('mindmaps'), 'deny'],
  ['mindmap list, member, author.key == me', 'uAuthor', qb(f('author.key', 'EQUAL', 'pAuthor'), 'mindmaps'), 'allow'],
  ['mindmap list, member, visibility in held', 'uMember', qb(f('visibility', 'IN', MEMBER_VALUES), 'mindmaps'), 'allow'],
  ['instrument list, privileged', 'uPriv', q('instruments'), 'allow'],
  ['instrument list, admin', 'uAdmin', q('instruments'), 'allow'],
  ['instrument list, member, tenant query (not provable)', 'uMember', q('instruments'), 'deny'],
  ['instrument list, member, author.key == me', 'uAuthor', qb(f('author.key', 'EQUAL', 'pAuthor'), 'instruments'), 'allow'],
  ['instrument list, member, visibility in held', 'uMember', qb(f('visibility', 'IN', MEMBER_VALUES), 'instruments'), 'allow'],
  ['whiteboard list, member, roleNeeded in not held', 'uMember', qb(f('roleNeeded', 'IN', ['registered', 'privileged'])), 'deny'],
];
await reseed();
let qfail = 0;
for (const [l, u, b, w] of cases) {
  const g = await runQuery(u, b);
  const ok = g.startsWith(w);
  if (!ok) qfail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${w.padEnd(5)} got ${g.padEnd(16)} ${l}`);
}
console.log(`\nqueries: ${cases.length - qfail}/${cases.length} passed`);
process.exit(fail || qfail ? 1 : 0);
