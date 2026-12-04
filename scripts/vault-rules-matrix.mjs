// scripts/vault-rules-matrix.mjs — the vault rules matrix (spec 1.196 §9.2,
// planning/reference/vault-rules-matrix.md).
//
//   pnpm rules:vault     # starts a throwaway Firestore emulator with firestore.rules and runs this
//
// Runs ONLY against an emulator (FIRESTORE_EMULATOR_HOST, set by `firebase emulators:exec`); it refuses
// otherwise. Seeds with the emulator's owner token (bypasses rules), then sends every client request over
// REST as the actor with an unsigned emulator ID token; each case runs on a freshly reseeded database.
// 200 (or 404 = allowed, nothing there) = allowed, 403 = denied. Control cases (suffix c) must go the other way and prove the denial is the
// rule under test, not a broken fixture. Exits 1 on any mismatch.
const EMU = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMU) {
  console.error('vault-rules-matrix: FIRESTORE_EMULATOR_HOST is not set — run it via `pnpm rules:vault`.');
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
const auth = (uid) => ({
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

// ---- seed ----------------------------------------------------------------------------------
const T = ['scs'];
const K = ['kring'];
const user = (pk, roles = { registered: true }, tenants = T) => ({ tenants, roles, personKey: pk });
const vault = (o) => ({
  ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', icon: 'key', color: '', memberPersonKeys: ['pM', 'pM2'],
  keyEpoch: 1, needsRotation: false, hasRecoveryShare: true, createdBy: 'pAd', createdAt: '20261201', updatedAt: '20261201',
  tenants: T, isArchived: false, ...o,
});
const share = (o) => ({ wrapped: { epk: {}, iv: 'aXY=', ct: 'Y3Q=' }, keyEpoch: 1, grantedBy: 'pAd', signature: 'c2ln', tenants: T, isArchived: false, ...o });
const item = (o) => ({ ciphertext: 'Y3Q=', iv: 'aXY=', keyEpoch: 1, createdAt: '20261201', updatedAt: '20261201', updatedBy: 'pM', tenants: T, isArchived: false, ...o });
const keys = (o) => ({
  identityPublicKey: {}, signingPublicKey: {}, keyset: { iv: 'aXY=', ct: 'Y3Q=' }, aukWraps: {},
  createdAt: PAST, tenants: T, isArchived: false, ...o,
});
const recovery = (o) => ({
  vaultKey: 'v1', targetPersonKey: 'pM', requestedBy: 'pT1', approvals: [], state: 'open',
  expiresAt: '20261211', createdAt: '20261204', tenants: T, isArchived: false, ...o,
});
const SEED = {
  'users/uMember': user('pM'), 'users/uMember2': user('pM2'), 'users/uOther': user('pO'), 'users/uLeaver': user('pL'),
  'users/uHolder': user('pH'), 'users/uTrustee': user('pT1'), 'users/uTrustee2': user('pT2'),
  'users/uAdmin': user('pAd', { admin: true }), 'users/uAdminK': user('pAdK', { admin: true }, K),
  'users/uKringer': user('pKr', { registered: true }, K),
  'responsibilities/r1': { name: 'Kassier', tenants: T, responsibleAvatar: { key: 'pH', modelType: 'person' } },
  'vaults/v1': vault({}),
  'vaults/vP': vault({ ownerKind: 'person', ownerKey: 'pM', memberPersonKeys: ['pM'], createdBy: 'pM' }),
  'vaults/v1/shares/pM': share({}), 'vaults/v1/shares/pM2': share({}), 'vaults/v1/shares/_recovery': share({ backupKeyId: 'b1' }),
  'vaults/v1/items/i1': item({}),
  'userKeys/pM': keys({ keysReplacedAt: '20261101' }), 'userKeys/pM2': keys({}),
  'vaultBackupKeys/scs': {
    backupKeyId: 'b1', publicKey: {}, threshold: 2, trusteePersonKeys: ['pT1', 'pT2'], dealerPersonKey: 'pAd',
    createdAt: '20261201', updatedAt: '20261201', tenants: T, isArchived: false,
  },
  'vaultBackupKeys/scs/trusteeShares/pT1': share({ backupKeyId: 'b1' }),
  'vaultBackupKeys/scs/trusteeShares/pT2': share({ backupKeyId: 'b1' }),
  'vaultRecoveries/rec1': recovery({}),
  'vaultRecoveries/rec2': recovery({ approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }] }),
  'vaultRecoveries/recDone': recovery({ state: 'done' }),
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
const I = 'vaults/v1/items/';
const SH = 'vaults/v1/shares/';
const newVault = (o) => vault({ memberPersonKeys: [], hasRecoveryShare: false, ...o });
const C = [
  // items: members only, never admin, never in an impersonation session
  ['V1c', 'member reads item (control)', 'allow', () => get('uMember', I + 'i1')],
  ['V1', 'non-member reads item', 'deny', () => get('uOther', I + 'i1')],
  ['V2', 'admin (not a member) reads item', 'deny', () => get('uAdmin', I + 'i1')],
  ['V3', 'member in an impersonation session reads item', 'deny', () => get('imp:uMember', I + 'i1')],
  ['V4', 'leaver (share deleted, no longer in memberPersonKeys) reads item', 'deny', () => get('uLeaver', I + 'i1')],
  ['V5c', 'member writes item (control)', 'allow', () => set('uMember', I + 'i1', { ...S(I + 'i1'), ciphertext: 'bmV3' })],
  ['V5', 'non-member writes item', 'deny', () => set('uOther', I + 'i1', { ...S(I + 'i1'), ciphertext: 'bmV3' })],
  ['V6', 'member in an impersonation session writes item', 'deny', () => set('imp:uMember', I + 'i1', { ...S(I + 'i1'), ciphertext: 'bmV3' })],
  ['V7c', 'member creates item (control)', 'allow', () => create('uMember', I + 'n1', item({}))],
  ['V7', 'member creates item with foreign tenants', 'deny', () => create('uMember', I + 'n1', item({ tenants: ['scs', 'kring'] }))],
  ['V8', 'admin reads vault document', 'deny', () => get('uAdmin', 'vaults/v1')],
  ['V8c', 'member reads vault document (control)', 'allow', () => get('uMember', 'vaults/v1')],
  ['V8t', 'trustee reads vault document', 'allow', () => get('uTrustee', 'vaults/v1')],
  ['V8x', 'member in an impersonation session reads vault document', 'deny', () => get('imp:uMember', 'vaults/v1')],
  ['V8m', 'read of a missing vault (null resource) does not error', 'allow', () => get('uMember', 'vaults/missing')],
  // shares
  ['S1c', 'share read by its own person (control)', 'allow', () => get('uMember', SH + 'pM')],
  ['S1', 'share read by another member', 'deny', () => get('uMember2', SH + 'pM')],
  ['S1a', 'share read by admin', 'deny', () => get('uAdmin', SH + 'pM')],
  ['S1i', 'own share read in an impersonation session', 'deny', () => get('imp:uMember', SH + 'pM')],
  ['S2c', 'recovery share read by member (control)', 'allow', () => get('uMember', SH + '_recovery')],
  ['S2t', 'recovery share read by trustee', 'allow', () => get('uTrustee', SH + '_recovery')],
  ['S2', 'recovery share read by outsider', 'deny', () => get('uOther', SH + '_recovery')],
  ['S2a', 'recovery share read by admin (not a member)', 'deny', () => get('uAdmin', SH + '_recovery')],
  ['S3c', 'member creates share for a person in memberPersonKeys', 'allow', () => set('owner', 'vaults/v1', vault({ memberPersonKeys: ['pM', 'pM2', 'pH'] })).then(() => create('uMember', SH + 'pH', share({ grantedBy: 'pM' })))],
  ['S3', 'member creates share for an outsider', 'deny', () => create('uMember', SH + 'pO', share({ grantedBy: 'pM' }))],
  ['S3i', 'member in an impersonation session creates share', 'deny', () => set('owner', 'vaults/v1', vault({ memberPersonKeys: ['pM', 'pM2', 'pH'] })).then(() => create('imp:uMember', SH + 'pH', share({ grantedBy: 'pM' })))],
  ['S3n', 'outsider creates share for a member', 'deny', () => set('uOther', SH + 'pM2', share({ keyEpoch: 2 }))],
  ['S4c', 'vault creator (admin, not a member) writes holder share at epoch 1', 'allow', () => del('owner', SH + 'pM').then(() => create('uAdmin', SH + 'pM', share({ keyEpoch: 1 })))],
  ['S4r', 'vault creator (admin) writes the recovery share', 'allow', () => del('owner', SH + '_recovery').then(() => create('uAdmin', SH + '_recovery', share({ backupKeyId: 'b1' })))],
  ['S4', 'vault creator writes a share for an outsider', 'deny', () => create('uAdmin', SH + 'pO', share({}))],
  ['S5', 'share with foreign tenants', 'deny', () => set('uMember', SH + 'pM2', share({ keyEpoch: 2, tenants: ['scs', 'kring'] }))],
  ['S5c', 'member re-wraps another member share at the new epoch (control)', 'allow', () => set('uMember', SH + 'pM2', share({ keyEpoch: 2, grantedBy: 'pM' }))],
  ['S7', 'trustee (not a member) rewrites a member share directly (goes through the recoveryShare op)', 'deny', () => set('uTrustee', SH + 'pM2', share({ grantedBy: 'pT1', keyEpoch: 2 }))],
  ['S7r', 'trustee writes the _recovery share directly', 'deny', () => set('uTrustee', SH + '_recovery', share({ backupKeyId: 'b1', keyEpoch: 2 }))],
  ['S8c', 'member re-wraps the _recovery share to the current backup key (control)', 'allow', () => set('uMember', SH + '_recovery', share({ backupKeyId: 'b1', keyEpoch: 2, grantedBy: 'pM' }))],
  ['S8', 'member writes the _recovery share for a replaced (stale) backup key', 'deny', () => set('uMember', SH + '_recovery', share({ backupKeyId: 'b0', keyEpoch: 2, grantedBy: 'pM' }))],
  ['S8n', 'member writes the _recovery share without a backupKeyId', 'deny', () => set('uMember', SH + '_recovery', share({ keyEpoch: 2, grantedBy: 'pM' }))],
  ['S8r', 'vault creator (admin) writes the recovery share for a stale backup key', 'deny', () => del('owner', SH + '_recovery').then(() => create('uAdmin', SH + '_recovery', share({ backupKeyId: 'b0' })))],
  ['S6', 'member deletes a share', 'deny', () => del('uMember', SH + 'pM2')],
  // vaults: server-only fields and creation
  ['V9', 'member writes memberPersonKeys', 'deny', () => set('uMember', 'vaults/v1', { ...S('vaults/v1'), memberPersonKeys: ['pM', 'pM2', 'pO'] })],
  ['V9h', 'member writes handoverFrom', 'deny', () => set('uMember', 'vaults/v1', { ...S('vaults/v1'), handoverFrom: 'pM' })],
  ['V9u', 'member writes handoverUntil', 'deny', () => set('uMember', 'vaults/v1', { ...S('vaults/v1'), handoverUntil: '20261218' })],
  ['V9c', 'member renames the vault (control)', 'allow', () => set('uMember', 'vaults/v1', { ...S('vaults/v1'), name: 'Kasse neu' })],
  ['V9r', 'member bumps keyEpoch and needsRotation (rotation, control)', 'allow', () => set('uMember', 'vaults/v1', { ...S('vaults/v1'), keyEpoch: 2, needsRotation: false })],
  ['V9o', 'member changes ownerKey', 'deny', () => set('uMember', 'vaults/v1', { ...S('vaults/v1'), ownerKey: 'r2' })],
  ['V9n', 'non-member renames the vault', 'deny', () => set('uOther', 'vaults/v1', { ...S('vaults/v1'), name: 'x' })],
  ['V10', 'holder creates own office vault', 'allow', () => create('uHolder', 'vaults/office_r1', newVault({ createdBy: 'pH' }))],
  ['V10i', 'holder creates own office vault in an impersonation session', 'deny', () => create('imp:uHolder', 'vaults/office_r1', newVault({ createdBy: 'pH' }))],
  ['V10x', 'holder creates office vault with memberPersonKeys', 'deny', () => create('uHolder', 'vaults/office_r1', newVault({ createdBy: 'pH', memberPersonKeys: ['pH'] }))],
  ['V10y', 'non-holder creates office vault', 'deny', () => create('uOther', 'vaults/office_r1', newVault({ createdBy: 'pO' }))],
  ['V10z', 'holder creates vault with createdBy of someone else', 'deny', () => create('uHolder', 'vaults/office_r1', newVault({ createdBy: 'pAd' }))],
  ['V11', 'admin creates office vault without backup key (kring)', 'deny', () => create('uAdminK', 'vaults/office_r1', newVault({ createdBy: 'pAdK', tenants: K }))],
  ['V11c', 'admin creates office vault with backup key (scs)', 'allow', () => create('uAdmin', 'vaults/office_r1', newVault({ createdBy: 'pAd' }))],
  ['V11t', 'admin creates office vault for a foreign tenant', 'deny', () => create('uAdmin', 'vaults/office_r1', newVault({ createdBy: 'pAd', tenants: K }))],
  // R32: one office vault per responsibility — the id is bound to office_<ownerKey>, so a second create is an update
  ['V14w', 'holder creates office vault under a random id (not office_<ownerKey>)', 'deny', () => create('uHolder', 'vaults/new1', newVault({ createdBy: 'pH' }))],
  ['V14a', 'admin creates office vault under another responsibility\'s id', 'deny', () => create('uAdmin', 'vaults/office_r2', newVault({ createdBy: 'pAd' }))],
  ['V14', 'non-member admin creates the office vault a second time (set over the existing one)', 'deny', () => set('owner', 'vaults/office_r1', vault({ createdBy: 'pH' })).then(() => set('uAdmin', 'vaults/office_r1', newVault({ createdBy: 'pAd' })))],
  ['V14h', 'holder (not a member) creates the office vault a second time', 'deny', () => set('owner', 'vaults/office_r1', vault({ createdBy: 'pAd' })).then(() => set('uHolder', 'vaults/office_r1', newVault({ createdBy: 'pH' })))],
  ['V12c', 'person creates own personal vault', 'allow', () => create('uOther', 'vaults/new1', newVault({ ownerKind: 'person', ownerKey: 'pO', memberPersonKeys: ['pO'], createdBy: 'pO' }))],
  ['V12', 'person creates a personal vault for someone else', 'deny', () => create('uOther', 'vaults/new1', newVault({ ownerKind: 'person', ownerKey: 'pM', memberPersonKeys: ['pO'], createdBy: 'pO' }))],
  ['V12m', 'person creates personal vault with extra members', 'deny', () => create('uOther', 'vaults/new1', newVault({ ownerKind: 'person', ownerKey: 'pO', memberPersonKeys: ['pO', 'pM'], createdBy: 'pO' }))],
  ['V13', 'member deletes the vault', 'deny', () => del('uMember', 'vaults/v1')],
  // userKeys
  ['K1c', 'own create with request.time', 'allow', () => commitTs('uOther', 'userKeys/pO', keys({}), ['createdAt'], true)],
  ['K1', 'own create with a past createdAt', 'deny', () => create('uOther', 'userKeys/pO', keys({ createdAt: PAST }))],
  ['K1s', 'own create with createdAt as a string', 'deny', () => create('uOther', 'userKeys/pO', keys({ createdAt: '20261204' }))],
  ['K2', 'create keys of someone else', 'deny', () => commitTs('uOther', 'userKeys/pM2', keys({}), ['createdAt'], true)],
  ['K3', 'own create setting keysReplacedAt', 'deny', () => commitTs('uOther', 'userKeys/pO', keys({ keysReplacedAt: PAST }), ['createdAt'], true)],
  ['K3i', 'own create in an impersonation session', 'deny', () => commitTs('imp:uOther', 'userKeys/pO', keys({}), ['createdAt'], true)],
  ['K4c', 'replace own existing keys (lost keys), keysReplacedAt untouched', 'allow', () => commitTs('uMember', 'userKeys/pM', keys({ keysReplacedAt: '20261101' }), ['createdAt'], false)],
  ['K4', 'replace own existing keys changing keysReplacedAt', 'deny', () => commitTs('uMember', 'userKeys/pM', keys({ keysReplacedAt: '20261204' }), ['createdAt'], false)],
  ['K4d', 'replace own keys dropping keysReplacedAt', 'deny', () => commitTs('uMember', 'userKeys/pM', keys({}), ['createdAt'], false)],
  ['K4o', 'replace someone else\'s keys', 'deny', () => commitTs('uMember', 'userKeys/pM2', keys({}), ['createdAt'], false)],
  ['K5c', 'tenant member reads another person\'s userKeys', 'allow', () => get('uMember2', 'userKeys/pM')],
  ['K5', 'foreign tenant reads userKeys', 'deny', () => get('uKringer', 'userKeys/pM')],
  ['K6', 'delete own userKeys', 'deny', () => del('uMember', 'userKeys/pM')],
  // backup keys and trustee shares
  ['B1c', 'admin creates the backup key when none exists', 'allow', () => del('owner', 'vaultBackupKeys/scs').then(() => create('uAdmin', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), dealerPersonKey: 'pAd' }))],
  ['B1d', 'admin creates the backup key with another dealerPersonKey', 'deny', () => del('owner', 'vaultBackupKeys/scs').then(() => create('uAdmin', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), dealerPersonKey: 'pT1' }))],
  ['B1u', 'admin updates trusteePersonKeys', 'deny', () => set('uAdmin', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), trusteePersonKeys: ['pAd'] })],
  ['B1p', 'admin updates publicKey', 'deny', () => set('uAdmin', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), publicKey: { kty: 'EC' } })],
  ['B1x', 'admin deletes the backup key', 'deny', () => del('uAdmin', 'vaultBackupKeys/scs')],
  ['B1y', 'trustee updates the backup key', 'deny', () => set('uTrustee', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), threshold: 1 })],
  ['B1', 'non-admin updates the backup key', 'deny', () => set('uMember', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), threshold: 3 })],
  ['B1i', 'admin creates the backup key in an impersonation session', 'deny', () => del('owner', 'vaultBackupKeys/scs').then(() => create('imp:uAdmin', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), dealerPersonKey: 'pAd' }))],
  ['B1t', 'admin of another tenant creates the scs backup key', 'deny', () => del('owner', 'vaultBackupKeys/scs').then(() => create('uAdminK', 'vaultBackupKeys/scs', { ...S('vaultBackupKeys/scs'), dealerPersonKey: 'pAdK' }))],
  ['B2c', 'tenant member reads the backup key', 'allow', () => get('uMember', 'vaultBackupKeys/scs')],
  ['B2', 'foreign tenant reads the backup key', 'deny', () => get('uKringer', 'vaultBackupKeys/scs')],
  ['B3c', 'trustee reads own trustee share', 'allow', () => get('uTrustee', 'vaultBackupKeys/scs/trusteeShares/pT1')],
  ['B3', 'trustee reads another trustee share', 'deny', () => get('uTrustee', 'vaultBackupKeys/scs/trusteeShares/pT2')],
  ['B3a', 'admin reads a trustee share', 'deny', () => get('uAdmin', 'vaultBackupKeys/scs/trusteeShares/pT1')],
  ['B3i', 'trustee reads own trustee share in an impersonation session', 'deny', () => get('imp:uTrustee', 'vaultBackupKeys/scs/trusteeShares/pT1')],
  ['B4c', 'admin writes a trustee share', 'allow', () => set('uAdmin', 'vaultBackupKeys/scs/trusteeShares/pT1', share({ backupKeyId: 'b2' }))],
  ['B4', 'trustee writes own trustee share', 'deny', () => set('uTrustee', 'vaultBackupKeys/scs/trusteeShares/pT1', share({ backupKeyId: 'b2' }))],
  // recoveries
  ['R1c', 'trustee creates a recovery', 'allow', () => create('uTrustee', 'vaultRecoveries/new1', recovery({}))],
  ['R1', 'non-trustee creates a recovery', 'deny', () => create('uMember', 'vaultRecoveries/new1', recovery({ requestedBy: 'pM' }))],
  ['R1i', 'trustee creates a recovery in an impersonation session', 'deny', () => create('imp:uTrustee', 'vaultRecoveries/new1', recovery({}))],
  ['R1r', 'trustee creates a recovery as someone else', 'deny', () => create('uTrustee', 'vaultRecoveries/new1', recovery({ requestedBy: 'pT2' }))],
  ['R1s', 'trustee creates a recovery that is already done', 'deny', () => create('uTrustee', 'vaultRecoveries/new1', recovery({ state: 'done' }))],
  ['R2c', 'trustee reads a recovery', 'allow', () => get('uTrustee2', 'vaultRecoveries/rec1')],
  ['R2m', 'vault member reads a recovery', 'allow', () => get('uMember', 'vaultRecoveries/rec1')],
  ['R2', 'outsider reads a recovery', 'deny', () => get('uOther', 'vaultRecoveries/rec1')],
  ['R1a', 'create with non-empty approvals', 'deny', () => create('uTrustee', 'vaultRecoveries/new1', recovery({ approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }] }))],
  ['R1t', 'create with a target who is not a member', 'deny', () => create('uTrustee', 'vaultRecoveries/new1', recovery({ targetPersonKey: 'pO' }))],
  ['R3c', 'trustee appends one own approval to an open request', 'allow', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }] })],
  ['R3d', 'trustee approves and sets state done', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), state: 'done', approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }] })],
  ['R3s', 'trustee sets state done without approval', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), state: 'done' })],
  ['R3q', 'requester approves own request', 'deny', () => set('uTrustee', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), approvals: [{ trusteePersonKey: 'pT1', at: '20261205' }] })],
  ['R3o', 'trustee adds an approval in the name of another trustee', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), approvals: [{ trusteePersonKey: 'pT1', at: '20261205' }] })],
  ['R3w', 'trustee rewrites existing approvals', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec2', { ...S('vaultRecoveries/rec2'), approvals: [{ trusteePersonKey: 'pT2', at: '20270101' }] })],
  ['R3x', 'trustee appends two approvals at once', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }, { trusteePersonKey: 'pT2', at: '20261206' }] })],
  ['R3t', 'trustee approves a second time on a request that already has their approval', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec2', { ...S('vaultRecoveries/rec2'), approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }, { trusteePersonKey: 'pT2', at: '20261206' }] })],
  ['R3u', 'a different trustee (not the requester) appends to a request with an existing approval', 'allow', () => set('owner', 'vaultRecoveries/rec2', { ...S('vaultRecoveries/rec2'), requestedBy: 'pM' }).then(() => set('uTrustee', 'vaultRecoveries/rec2', { ...S('vaultRecoveries/rec2'), requestedBy: 'pM', approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }, { trusteePersonKey: 'pT1', at: '20261206' }] }))],
  ['R3z', 'approval on a closed (done) request', 'deny', () => set('uTrustee2', 'vaultRecoveries/recDone', { ...S('vaultRecoveries/recDone'), approvals: [{ trusteePersonKey: 'pT2', at: '20261205' }] })],
  ['R3k', 'requester cancels an open request', 'allow', () => set('uTrustee', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), state: 'cancelled' })],
  ['R3l', 'requester reopens a done request', 'deny', () => set('uTrustee', 'vaultRecoveries/recDone', { ...S('vaultRecoveries/recDone'), state: 'open' })],
  ['R3e', 'another trustee cancels the request', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), state: 'cancelled' })],
  ['R3', 'trustee changes targetPersonKey', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), targetPersonKey: 'pO' })],
  ['R3v', 'trustee changes vaultKey', 'deny', () => set('uTrustee2', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), vaultKey: 'vP' })],
  ['R3n', 'non-trustee updates a recovery', 'deny', () => set('uMember', 'vaultRecoveries/rec1', { ...S('vaultRecoveries/rec1'), state: 'cancelled' })],
  ['R4', 'trustee deletes a recovery', 'deny', () => del('uTrustee', 'vaultRecoveries/rec1')],
];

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

// ---- queries that must stay provable (the shape the vault services send) --------------------
const sv = (v) => (Array.isArray(v) ? { arrayValue: { values: v.map(sv) } } : { stringValue: v });
const f = (field, op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value: sv(value) } });
async function runQuery(uid, parent, coll, filters) {
  const body = { structuredQuery: { from: [{ collectionId: coll }], where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } } } };
  const r = await fetch(`${BASE}${parent}:runQuery`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(uid) }, body: JSON.stringify(body) });
  const t = await r.json();
  return r.ok ? `allow (${t.filter((x) => x.document).length} docs)` : `deny ${r.status}`;
}
const Q = [
  ['my vaults (array-contains personKey)', 'uMember', '', 'vaults', [f('memberPersonKeys', 'ARRAY_CONTAINS', 'pM')], 'allow (2 docs)'],
  ['vaults of another person (control)', 'uOther', '', 'vaults', [f('memberPersonKeys', 'ARRAY_CONTAINS', 'pM')], 'deny'],
  ['all vaults, no filter (control)', 'uMember', '', 'vaults', [f('tenants', 'ARRAY_CONTAINS', 'scs')], 'deny'],
  ['items of a vault, member', 'uMember', '/vaults/v1', 'items', [f('tenants', 'ARRAY_CONTAINS', 'scs')], 'allow (1 docs)'],
  ['items of a vault, admin (control)', 'uAdmin', '/vaults/v1', 'items', [f('tenants', 'ARRAY_CONTAINS', 'scs')], 'deny'],
  ['recoveries of a vault, member (vaultKey + tenant)', 'uMember', '', 'vaultRecoveries', [f('vaultKey', 'EQUAL', 'v1'), f('tenants', 'ARRAY_CONTAINS', 'scs')], 'allow (3 docs)'],
  ['recoveries of a vault, outsider (control)', 'uOther', '', 'vaultRecoveries', [f('vaultKey', 'EQUAL', 'v1'), f('tenants', 'ARRAY_CONTAINS', 'scs')], 'deny'],
  ['tenant vaults, trustee', 'uTrustee', '', 'vaults', [f('tenants', 'ARRAY_CONTAINS', 'scs')], 'allow (2 docs)'],
  ['tenant vaults, non-trustee non-member (control)', 'uOther', '', 'vaults', [f('tenants', 'ARRAY_CONTAINS', 'scs')], 'deny'],
  ['recoveries of a vault, trustee', 'uTrustee', '', 'vaultRecoveries', [f('tenants', 'ARRAY_CONTAINS', 'scs')], 'allow (3 docs)'],
];
await reseed();
let qfail = 0;
for (const [l, u, parent, coll, filters, w] of Q) {
  const g = await runQuery(u, parent, coll, filters);
  const ok = g.startsWith(w);
  if (!ok) qfail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${w.padEnd(14)} got ${g.padEnd(16)} ${l}`);
}
console.log(`\nqueries: ${Q.length - qfail}/${Q.length} passed`);
process.exit(fail || qfail ? 1 : 0);
