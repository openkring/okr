// scripts/marketplace-rules-matrix.mjs — the marketplace rules matrix R1–R45 (spec 1.183 §9,
// planning/reference/marketplace-rules-matrix.md) plus the client queries that must stay provable.
//
//   pnpm rules:marketplace     # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator (FIRESTORE_EMULATOR_HOST, set by `firebase emulators:exec`); it refuses
// otherwise. Seeds with the emulator's owner token (bypasses rules), then sends every client request over
// REST as the actor with an unsigned emulator ID token; each case runs on a freshly reseeded database.
// 200 = allowed, 403 = denied. Control cases (suffix c / ok / m) must go the other way and prove the
// denial is the rule under test, not a broken fixture. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('marketplace-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:marketplace`.');
  process.exit(2);
}
const HOST = `http://${EMU}`;
const P = process.env.GCLOUD_PROJECT || 'demo-okr-rules';
const BASE = `${HOST}/v1/projects/${P}/databases/(default)/documents`;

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
  const text = await r.text();
  return { status: r.status, text };
}
const set = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) });
const create = (uid, path, data) => req(uid, 'PATCH', path, { fields: fields(data) }, '?currentDocument.exists=false');
const get = (uid, path) => req(uid, 'GET', path);
const del = (uid, path) => req(uid, 'DELETE', path);

// ---- seed ----------------------------------------------------------------------------------
const T = ['scs'];
const listing = (o) => ({
  title: 'Ruderboot', boardKey: 'bOpen', authorKey: 'pAuthor', state: 'open', visibility: 'members', tenants: T,
  commentCount: 0, isArchived: false, openedAt: '20261201', createdAt: '20261130', ...o,
});
const board = (o) => ({
  name: 'Brett', owner: 'group.g1', tenants: T, visibility: 'members', postingRole: 'registered',
  requiresApproval: false, contactMode: 'direct', allowEmailContact: true, isArchived: false, ...o,
});
const SEED = {
  'users/uMember': { tenants: T, roles: { registered: true }, personKey: 'pMember' },
  'users/uAuthor': { tenants: T, roles: { registered: true }, personKey: 'pAuthor' },
  'users/uOther': { tenants: T, roles: { registered: true }, personKey: 'pOther' },
  'users/uGroupAdmin': { tenants: T, roles: { registered: true }, personKey: 'pGA' },
  'users/uTenantAdmin': { tenants: T, roles: { admin: true }, personKey: 'pTA' },
  'users/uMemberAdmin': { tenants: T, roles: { memberAdmin: true }, personKey: 'pMA' },
  'groups/g1': { name: 'Vorstand', tenants: T, adminKeys: ['pGA'] },
  'marketplace-boards/bOpen': board({}),
  'marketplace-boards/bAppr': board({ requiresApproval: true }),
  'marketplace-boards/bNoMail': board({ allowEmailContact: false }),
  'marketplace-boards/bBroker': board({ contactMode: 'broker' }),
  'marketplace-boards/bBoth': board({ directions: ['offer', 'request'] }),
  'marketplace-boards/bOffers': board({ directions: ['offer'] }),
  'marketplace-subscriptions/bOpen_pOther': { personKey: 'pOther', boardKey: 'bOpen', directions: ['offer'], categoryKeys: [], tenants: T, isArchived: false },
  'marketplace-subscriptions/bOpen_pMember': { personKey: 'pMember', boardKey: 'bOpen', directions: ['offer'], categoryKeys: [], tenants: T, isArchived: false },
  'marketplace-listings/lDraft': listing({ state: 'draft' }),
  'marketplace-listings/lOpen': listing({}),
  'marketplace-listings/lReserved': listing({ state: 'reserved' }),
  'marketplace-listings/lClosed': listing({ state: 'closed' }),
  'marketplace-listings/lSubmitted': listing({ state: 'submitted', boardKey: 'bAppr' }),
  'marketplace-listings/lDraftAppr': listing({ state: 'draft', boardKey: 'bAppr' }),
  'marketplace-listings/lArchived': listing({ isArchived: true }),
  'marketplace-listings/lNoMail': listing({ boardKey: 'bNoMail' }),
  'marketplace-listings/lBroker': listing({ boardKey: 'bBroker' }),
  'marketplace-listings/lOther': listing({ authorKey: 'pOther' }),
  'marketplace-listings/lMine': listing({ authorKey: 'pMember', resourceKey: 'lMine' }),
  'marketplace-listings/lFresh': listing({ authorKey: 'pMember', resourceKey: 'lFresh' }),
  'resources/lMine': { name: 'Ruderboot', type: 'marketplace', subType: '', usage: '', brand: 'Empacher', tenants: T, isArchived: false },
  'resources/rBoat': { name: 'Seeclub 1', type: 'rboat', subType: 'b1x', usage: '', tenants: T, isArchived: false },
  'marketplace-listings/lOpen/private/placement': { takerKey: 'pMember', tenants: T },
  'comments/cOther': { parentKey: 'listing.lOpen', authorKey: 'pOther', description: 'Frage', tenants: T, isArchived: false },
  'comments/cMember': { parentKey: 'listing.lOpen', authorKey: 'pMember', description: 'Meine Frage', tenants: T, isArchived: false },
  'comments/cGen': { parentKey: 'calevent.e1', authorKey: 'pMember', description: 'Generisch', tenants: T, isArchived: false },
  'docs/dImg': { name: 'a.jpg', title: 'a', folderKeys: ['listing.lOpen'], authorKey: 'pAuthor', tenants: T, isArchived: false },
  'docs/dGone': { name: 'a.jpg', title: 'a', folderKeys: ['listing.gone'], authorKey: 'pAuthor', tenants: T, isArchived: false },
  'marketplace-inquiries/iq1': {
    senderKey: 'pMember', listingAuthorKey: 'pAuthor', listingKey: 'lOpen', boardKey: 'bOpen', tenants: T,
    channel: 'dm', message: 'Interessiert', state: 'new', isArchived: false,
  },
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
const inquiry = (o) => ({
  senderKey: 'pMember', listingAuthorKey: 'pAuthor', listingKey: 'lOpen', boardKey: 'bOpen', tenants: T,
  channel: 'dm', message: 'Ist das noch zu haben?', state: 'new', isArchived: false, ...o,
});
const sub = (o) => ({ personKey: 'pMember', boardKey: 'bOpen', directions: ['offer'], categoryKeys: [], tenants: T, isArchived: false, ...o });
const item = (o) => ({ name: 'Ruderboot', type: 'marketplace', subType: '', usage: '', brand: 'Empacher', tenants: T, isArchived: false, ...o });
const comment = (o) => ({ parentKey: 'listing.lOpen', authorKey: 'pMember', description: 'Frage', tenants: T, isArchived: false, ...o });

// ---- cases: [row, label, expected 'allow'|'deny', fn] --------------------------------------
const L = 'marketplace-listings/';
const C = [
  ['R1', 'member reads other\'s draft', 'deny', () => get('uMember', L + 'lDraft')],
  ['R1c', 'member reads open listing (control)', 'allow', () => get('uMember', L + 'lOpen')],
  ['R2', 'author reads own draft', 'allow', () => get('uAuthor', L + 'lDraft')],
  ['R3', 'member creates listing as someone else', 'deny', () => create('uMember', L + 'new1', listing({ authorKey: 'pAuthor', state: 'draft' }))],
  ['R3c', 'member creates listing as self (control)', 'allow', () => create('uMember', L + 'new1', listing({ authorKey: 'pMember', state: 'draft' }))],
  ['R4', 'author changes boardKey', 'deny', () => set('uAuthor', L + 'lOpen', { ...S(L + 'lOpen'), boardKey: 'bAppr' })],
  ['R4c', 'author edits title (control)', 'allow', () => set('uAuthor', L + 'lOpen', { ...S(L + 'lOpen'), title: 'Skiff' })],
  ['R5', 'author sets commentCount', 'deny', () => set('uAuthor', L + 'lOpen', { ...S(L + 'lOpen'), commentCount: 5 })],
  ['R6', 'author draft→open on approval board', 'deny', () => set('uAuthor', L + 'lDraftAppr', { ...S(L + 'lDraftAppr'), state: 'open', openedAt: '20261202' })],
  ['R6c', 'author draft→submitted on approval board (control)', 'allow', () => set('uAuthor', L + 'lDraftAppr', { ...S(L + 'lDraftAppr'), state: 'submitted' })],
  ['R7', 'author inquires on own listing', 'deny', () => create('uAuthor', 'marketplace-inquiries/n1', inquiry({ senderKey: 'pAuthor' }))],
  ['R11', 'member inquires on reserved listing', 'deny', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ listingKey: 'lReserved' }))],
  ['R11b', 'member inquires on draft listing', 'deny', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ listingKey: 'lDraft' }))],
  ['R11c', 'member inquires on open listing (control)', 'allow', () => create('uMember', 'marketplace-inquiries/n1', inquiry({}))],
  ['R12', 'memberAdmin-only creates listing on registered board', 'allow', () => create('uMemberAdmin', L + 'new2', listing({ authorKey: 'pMA', state: 'open' }))],
  ['R8', 'group admin approves submitted→open', 'allow', () => set('uGroupAdmin', L + 'lSubmitted', { ...S(L + 'lSubmitted'), state: 'open', openedAt: '20261202' })],
  ['R8c', 'plain member approves submitted→open (control)', 'deny', () => set('uMember', L + 'lSubmitted', { ...S(L + 'lSubmitted'), state: 'open', openedAt: '20261202' })],
  ['R9', 'member reads placement', 'deny', () => get('uMember', L + 'lOpen/private/placement')],
  ['R9c', 'author reads placement (control)', 'allow', () => get('uAuthor', L + 'lOpen/private/placement')],
  ['R10', 'author deletes own open listing', 'deny', () => del('uAuthor', L + 'lOpen')],
  ['R10c', 'author deletes own draft (control)', 'allow', () => del('uAuthor', L + 'lDraft')],
  ['R13a', 'author creates image doc on own listing', 'allow', () => create('uAuthor', 'docs/d1', { name: 'a.jpg', folderKeys: ['listing.lOpen'], authorKey: 'pAuthor', tenants: T })],
  ['R13b', 'author creates image doc on other\'s listing', 'deny', () => create('uAuthor', 'docs/d1', { name: 'a.jpg', folderKeys: ['listing.lOther'], authorKey: 'pAuthor', tenants: T })],
  ['R14', 'author un-archives admin-archived listing', 'deny', () => set('uAuthor', L + 'lArchived', { ...S(L + 'lArchived'), isArchived: false })],
  ['R15', 'author rewrites openedAt without state change', 'deny', () => set('uAuthor', L + 'lOpen', { ...S(L + 'lOpen'), openedAt: '20261231' })],
  ['R15b', 'author rewrites createdAt without state change', 'deny', () => set('uAuthor', L + 'lOpen', { ...S(L + 'lOpen'), createdAt: '20261231' })],
  ['R16', 'author reopens closed→open with fresh openedAt', 'allow', () => set('uAuthor', L + 'lClosed', { ...S(L + 'lClosed'), state: 'open', openedAt: '20261202' })],
  ['R17', 'member comments on open listing', 'allow', () => create('uMember', 'comments/n1', comment({}))],
  ['R18a', 'comment as someone else', 'deny', () => create('uMember', 'comments/n1', comment({ authorKey: 'pOther' }))],
  ['R18b', 'comment with tenants ≠ listing', 'deny', () => create('uMember', 'comments/n1', comment({ tenants: ['scs', 'kring'] }))],
  ...[['title', { title: 'b' }], ['archive', { isArchived: true }]].flatMap(([what, change]) => [
    [`R13d ${what}`, `author changes own listing image (${what})`, 'allow', () => set('uAuthor', 'docs/dImg', { ...S('docs/dImg'), ...change })],
    [`R13e ${what}`, `member changes another's listing image (${what})`, 'deny', () => set('uMember', 'docs/dImg', { ...S('docs/dImg'), ...change })],
    [`R13f ${what}`, `board admin, image of a missing listing (${what})`, 'deny', () => set('uGroupAdmin', 'docs/dGone', { ...S('docs/dGone'), ...change })],
  ]),
  ['R13c', 'board admin renames another author\'s listing image', 'allow', () => set('uGroupAdmin', 'docs/dImg', { ...S('docs/dImg'), title: 'b' })],
  ['R13c archive', 'board admin archives another author\'s listing image', 'allow', () => set('uGroupAdmin', 'docs/dImg', { ...S('docs/dImg'), isArchived: true })],
  ['R13g', 'board admin takes over the authorship of a listing image', 'deny', () => set('uGroupAdmin', 'docs/dImg', { ...S('docs/dImg'), authorKey: 'pGA' })],
  ['R18c', 'comment on closed listing', 'deny', () => create('uMember', 'comments/n1', comment({ parentKey: 'listing.lClosed' }))],
  ['R18d', 'comment on draft listing', 'deny', () => create('uMember', 'comments/n1', comment({ parentKey: 'listing.lDraft' }))],
  ['R18e', 'comment on archived listing', 'deny', () => create('uMember', 'comments/n1', comment({ parentKey: 'listing.lArchived' }))],
  ['R19', 'member overwrites other\'s comment', 'deny', () => set('uMember', 'comments/cOther', { ...S('comments/cOther'), authorKey: 'pOther', description: 'überschrieben' })],
  ['R20a', 'comment author changes parentKey', 'deny', () => set('uMember', 'comments/cMember', { ...S('comments/cMember'), parentKey: 'listing.lOther' })],
  ['R20b', 'comment author changes authorKey', 'deny', () => set('uMember', 'comments/cMember', { ...S('comments/cMember'), authorKey: 'pOther' })],
  ['R20c', 'comment author changes tenants', 'deny', () => set('uMember', 'comments/cMember', { ...S('comments/cMember'), tenants: ['scs', 'kring'] })],
  ['R20d', 'comment author edits description (control)', 'allow', () => set('uMember', 'comments/cMember', { ...S('comments/cMember'), description: 'neu' })],
  ['R21a', 'board admin archives comment (isArchived only)', 'allow', () => set('uGroupAdmin', 'comments/cMember', { ...S('comments/cMember'), isArchived: true })],
  ['R21b', 'board admin archives + edits description', 'deny', () => set('uGroupAdmin', 'comments/cMember', { ...S('comments/cMember'), isArchived: true, description: 'zensiert' })],
  ['R22a', 'member deletes other\'s comment', 'deny', () => del('uMember', 'comments/cOther')],
  ['R22b', 'member deletes own comment', 'allow', () => del('uMember', 'comments/cMember')],
  ['R23', 'generic comment moved onto listing', 'deny', () => set('uMember', 'comments/cGen', { ...S('comments/cGen'), parentKey: 'listing.lOpen' })],
  ['R23c', 'generic comment edited (control)', 'allow', () => set('uMember', 'comments/cGen', { ...S('comments/cGen'), description: 'neu' })],
  ['R24', 'inquiry with tenants ≠ listing', 'deny', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ tenants: ['scs', 'kring'] }))],
  ['R25', 'inquiry message 2001 chars', 'deny', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ message: 'x'.repeat(2001) }))],
  ['R25c', 'inquiry message 2000 chars (control)', 'allow', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ message: 'x'.repeat(2000) }))],
  ...['senderKey', 'listingAuthorKey', 'listingKey', 'boardKey'].map((k) =>
    ['R26' + k, `board admin changes inquiry ${k}`, 'deny', () => set('uGroupAdmin', 'marketplace-inquiries/iq1', { ...S('marketplace-inquiries/iq1'), [k]: k === 'boardKey' ? 'bAppr' : k === 'listingKey' ? 'lOther' : 'pOther' })]),
  ['R26ok', 'board admin changes state/forwardedAt/isArchived', 'allow', () => set('uGroupAdmin', 'marketplace-inquiries/iq1', { ...S('marketplace-inquiries/iq1'), state: 'forwarded', forwardedAt: '20261202', isArchived: true })],
  ['R26m', 'plain member changes inquiry state (control)', 'deny', () => set('uMember', 'marketplace-inquiries/iq1', { ...S('marketplace-inquiries/iq1'), state: 'forwarded' })],
  ['R27a', 'email inquiry on allowEmailContact:false board', 'deny', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ listingKey: 'lNoMail', boardKey: 'bNoMail', channel: 'email' }))],
  ['R27b', 'email inquiry on broker board', 'deny', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ listingKey: 'lBroker', boardKey: 'bBroker', channel: 'email' }))],
  ['R27c', 'dm inquiry on allowEmailContact:false board', 'allow', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ listingKey: 'lNoMail', boardKey: 'bNoMail', channel: 'dm' }))],
  ['R27d', 'email inquiry on open direct board (control)', 'allow', () => create('uMember', 'marketplace-inquiries/n1', inquiry({ channel: 'email' }))],
  // phase B (B1): subscriptions are owner-only; requests only on boards that take them
  ['R28', 'member creates own subscription', 'allow', () => create('uMember', 'marketplace-subscriptions/bBoth_pMember', sub({ boardKey: 'bBoth' }))],
  ['R28b', 'subscription with tenants ≠ board', 'deny', () => create('uMember', 'marketplace-subscriptions/bBoth_pMember', sub({ boardKey: 'bBoth', tenants: ['scs', 'kring'] }))],
  ['R28c', 'own subscription under a random id (a second one)', 'deny', () => create('uMember', 'marketplace-subscriptions/n1', sub({ boardKey: 'bBoth' }))],
  ['R29', 'subscription for another personKey', 'deny', () => create('uMember', 'marketplace-subscriptions/bBoth_pOther', sub({ boardKey: 'bBoth', personKey: 'pOther' }))],
  ['R30', 'member reads other\'s subscription', 'deny', () => get('uMember', 'marketplace-subscriptions/bOpen_pOther')],
  ['R30c', 'member reads own subscription (control)', 'allow', () => get('uMember', 'marketplace-subscriptions/bOpen_pMember')],
  ['R30d', 'member reads own not-yet-existing subscription (readMine first time)', 'allow', async () => { const r = await get('uMember', 'marketplace-subscriptions/bBoth_pMember'); return r.status === 404 ? { ...r, status: 200 } : r; }],  // 404 = allowed, no doc
  ['R30e', 'member probes another member\'s missing subscription id (existence oracle)', 'deny', () => get('uMember', 'marketplace-subscriptions/bBoth_pOther')],
  ['R31', 'owner changes subscription boardKey', 'deny', () => set('uMember', 'marketplace-subscriptions/bOpen_pMember', { ...S('marketplace-subscriptions/bOpen_pMember'), boardKey: 'bBoth' })],
  ['R31c', 'owner changes directions (control)', 'allow', () => set('uMember', 'marketplace-subscriptions/bOpen_pMember', { ...S('marketplace-subscriptions/bOpen_pMember'), directions: ['offer', 'request'] })],
  ['R31d', 'owner deletes own subscription', 'allow', () => del('uMember', 'marketplace-subscriptions/bOpen_pMember')],
  ['R31e', 'member deletes other\'s subscription', 'deny', () => del('uMember', 'marketplace-subscriptions/bOpen_pOther')],
  ['R32', 'request on offers-only board', 'deny', () => create('uMember', L + 'new3', listing({ authorKey: 'pMember', boardKey: 'bOffers', direction: 'request', state: 'draft' }))],
  ['R32b', 'request on board without directions (legacy = offers)', 'deny', () => create('uMember', L + 'new3', listing({ authorKey: 'pMember', direction: 'request', state: 'draft' }))],
  ['R33', 'request on board with both directions', 'allow', () => create('uMember', L + 'new3', listing({ authorKey: 'pMember', boardKey: 'bBoth', direction: 'request', state: 'draft' }))],
  // D11 (spec §6.9): the listing's item is resources/<listing okey>, written by the author or a board admin only
  ['R34', 'author creates own item resources/<listing okey>', 'allow', () => create('uMember', 'resources/lFresh', item({}))],
  ['R35', 'other member creates someone else\'s item', 'deny', () => create('uOther', 'resources/lFresh', item({}))],
  ['R35b', 'other member updates someone else\'s item', 'deny', () => set('uOther', 'resources/lMine', item({ brand: 'Stämpfli' }))],
  ['R35c', 'author updates own item (control)', 'allow', () => set('uMember', 'resources/lMine', item({ brand: 'Stämpfli' }))],
  ['R36', 'marketplace item without a listing', 'deny', () => create('uMember', 'resources/rnd1', item({}))],
  ['R37', 'author turns own item into an rboat', 'deny', () => set('uMember', 'resources/lMine', item({ type: 'rboat' }))],
  ['R37b', 'item with tenants other than the listing\'s', 'deny', () => create('uMember', 'resources/lFresh', item({ tenants: ['scs', 'kring'] }))],
  ['R38', 'other member updates item, type unchanged', 'deny', () => set('uOther', 'resources/lMine', item({ name: 'Anders' }))],
  ['R38b', 'board admin updates the item', 'allow', () => set('uGroupAdmin', 'resources/lMine', item({ brand: 'Filippi' }))],
  ['R39', 'author deletes own item (only the trigger deletes)', 'deny', () => del('uMember', 'resources/lMine')],
  ['R40', 'author links own listing to a club resource', 'deny', () => set('uMember', L + 'lMine', { ...S(L + 'lMine'), resourceKey: 'rBoat' })],
  ['R40b', 'author clears resourceKey (control)', 'allow', () => set('uMember', L + 'lMine', { ...S(L + 'lMine'), resourceKey: '' })],
  ['R41', 'board admin links listing to a club resource', 'allow', () => set('uGroupAdmin', L + 'lMine', { ...S(L + 'lMine'), resourceKey: 'rBoat' })],
  ['R42', 'member creates a generic rboat resource (generic rule unchanged)', 'allow', () => create('uMember', 'resources/rnd2', { name: 'Neu', type: 'rboat', subType: 'b1x', usage: '', tenants: T, isArchived: false })],
  ['R43', 'other member reads the item', 'allow', () => get('uOther', 'resources/lMine')],
  ['R44', 'member creates listing with resourceKey = own id', 'allow', () => create('uMember', L + 'L2', listing({ authorKey: 'pMember', state: 'draft', resourceKey: 'L2' }))],
  ['R45', 'member creates listing linked to a club resource', 'deny', () => create('uMember', L + 'L3', listing({ authorKey: 'pMember', state: 'draft', resourceKey: 'rBoat' }))],
  ['R45b', 'board admin creates listing linked to a club resource', 'allow', () => create('uGroupAdmin', L + 'L3', listing({ authorKey: 'pGA', state: 'draft', resourceKey: 'rBoat' }))],
];

let fail = 0;
for (const [row, label, want, fn] of C) {
  await reseed();
  const r = await fn();
  const got = r.status === 200 ? 'allow' : r.status === 403 ? 'deny' : `HTTP ${r.status}`;
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${row.padEnd(18)} ${want.padEnd(5)} got ${got.padEnd(5)}  ${label}${ok ? '' : '\n      ' + r.text.slice(0, 300).replace(/\s+/g, ' ')}`);
}
console.log(`\nmatrix: ${C.length - fail}/${C.length} passed\n`);

// ---- queries that must stay provable (the exact shape ListingService / InquiryService send) ----
const sv=v=>typeof v==='boolean'?{booleanValue:v}:Array.isArray(v)?{arrayValue:{values:v.map(sv)}}:{stringValue:v};
const f=(field,op,value)=>({fieldFilter:{field:{fieldPath:field},op,value:sv(value)}});
const SCOPE=[f('isArchived','EQUAL',false),f('tenants','ARRAY_CONTAINS','scs')];
const q=(coll,filters0,order)=>{const filters=coll==='marketplace-boards'?filters0:[...SCOPE,...filters0];return {structuredQuery:{from:[{collectionId:coll}],where:filters.length===1?filters[0]:{compositeFilter:{op:'AND',filters}},...(order?{orderBy:[{field:{fieldPath:order[0]},direction:order[1]}]}:{})}}};
async function runQuery(uid,body){const r=await fetch(`${BASE}:runQuery`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token(uid)}`},body:JSON.stringify(body)});const t=await r.json();return r.ok?`allow (${t.filter(x=>x.document).length} docs)`:`deny ${r.status}`}
const cases=[
 ['listings open/reserved by board','uMember',q('marketplace-listings',[f('boardKey','EQUAL','bOpen'),f('state','IN',['open','reserved'])],['openedAt','DESCENDING']),'allow'],
 ['listings incl. closed, board admin','uGroupAdmin',q('marketplace-listings',[f('boardKey','EQUAL','bOpen'),f('state','IN',['open','reserved','closed'])],['openedAt','DESCENDING']),'allow'],
 ['listings incl. closed, plain member (control)','uMember',q('marketplace-listings',[f('boardKey','EQUAL','bOpen'),f('state','IN',['open','reserved','closed'])],['openedAt','DESCENDING']),'deny'],
 ['my listings (author)','uAuthor',q('marketplace-listings',[f('authorKey','EQUAL','pAuthor')],['createdAt','DESCENDING']),'allow'],
 ['submitted by board, board admin','uGroupAdmin',q('marketplace-listings',[f('boardKey','EQUAL','bAppr'),f('state','EQUAL','submitted')],['createdAt','ASCENDING']),'allow'],
 ['inquiries for listing, author','uAuthor',q('marketplace-inquiries',[f('listingKey','EQUAL','lOpen'),f('listingAuthorKey','EQUAL','pAuthor')]),'allow'],
 ['inquiries for listing, tenant admin','uTenantAdmin',q('marketplace-inquiries',[f('listingKey','EQUAL','lOpen'),f('listingAuthorKey','EQUAL','pAuthor')]),'allow'],
 ['boards (system query, tenants)','uMember',q('marketplace-boards',[f('tenants','ARRAY_CONTAINS_ANY',['scs','system'])],['name','ASCENDING']),'allow'],
 ['my subscription on board (readMine)','uMember',{structuredQuery:{from:[{collectionId:'marketplace-subscriptions'}],where:{compositeFilter:{op:'AND',filters:[f('tenants','ARRAY_CONTAINS','scs'),f('personKey','EQUAL','pMember'),f('boardKey','EQUAL','bOpen')]}}}},'allow'],
 ['all subscriptions on board, member (control)','uMember',{structuredQuery:{from:[{collectionId:'marketplace-subscriptions'}],where:{compositeFilter:{op:'AND',filters:[f('tenants','ARRAY_CONTAINS','scs'),f('boardKey','EQUAL','bOpen')]}}}},'deny'],
 ['resources by tenant (item included)','uOther',q('resources',[]),'allow'],
 ['comments on listing','uMember',q('comments',[f('parentKey','EQUAL','listing.lOpen')]),'allow'],
];
await reseed();
let qfail=0;for(const [l,u,b,w] of cases){const g=await runQuery(u,b);const ok=g.startsWith(w);if(!ok)qfail++;console.log(`${ok?'PASS':'FAIL'}  ${w.padEnd(5)} got ${g.padEnd(16)} ${l}`)}
console.log(`\nqueries: ${cases.length-qfail}/${cases.length} passed`);
process.exit(fail || qfail ? 1 : 0);
