// Storage rules matrix for drawing version files (spec 1.239 §6, R26): `tenant/<tid>/document/<drawingKey>-<save
// time>.svg|png|okrdraw.json` may be replaced or removed only by their uploader or a privileged user; every other
// document file keeps today's open-folder behaviour. Runs under `pnpm rules:drawing-storage` (firestore + storage
// emulators; firebase.storage-test.json, because the emulator needs ONE storage target). Same harness idea as scripts/drawing-rules-matrix.mjs: owner token seeds Firestore, clients send
// unsigned emulator ID tokens.
const P = 'demo-okr-rules';
const FS = `http://127.0.0.1:8080/v1/projects/${P}/databases/(default)/documents`;
const BUCKET = 'bkaiser-org.appspot.com';
const ST = `http://127.0.0.1:9199/v0/b/${BUCKET}/o`;

function token(uid) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({
    iss: `https://securetoken.google.com/${P}`, aud: P, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
    firebase: { sign_in_provider: 'password', identities: {} },
  })}.`;
}
const enc = (v) => Array.isArray(v) ? { arrayValue: { values: v.map(enc) } }
  : typeof v === 'boolean' ? { booleanValue: v }
  : typeof v === 'string' ? { stringValue: v }
  : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };

async function seedUser(uid, roles) {
  const r = await fetch(`${FS}/users/${uid}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ fields: { tenants: enc(['t1']), roles: enc(roles) } }),
  });
  if (!r.ok) throw new Error(`seed ${uid}: ${r.status} ${await r.text()}`);
}

/** Uploads (create or replace) as `uid`, recording `uploadedBy` as the app does. */
async function put(uid, name, uploadedBy = uid) {
  const boundary = 'okrboundary';
  const meta = JSON.stringify({ name, contentType: 'image/svg+xml', metadata: { uploadedBy } });
  const body = `--${boundary}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${meta}\r\n`
    + `--${boundary}\r\nContent-Type: image/svg+xml\r\n\r\n<svg xmlns="http://www.w3.org/2000/svg"/>\r\n--${boundary}--`;
  const r = await fetch(`${ST}?name=${encodeURIComponent(name)}`, {
    method: 'POST', body,
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}`, 'X-Goog-Upload-Protocol': 'multipart', Authorization: `Firebase ${token(uid)}` },
  });
  return r.status;
}
async function remove(uid, name) {
  const r = await fetch(`${ST}/${encodeURIComponent(name)}`, { method: 'DELETE', headers: { Authorization: `Firebase ${token(uid)}` } });
  return r.status;
}

const VERSION = 'tenant/t1/document/AbCdEfGhIjKlMnOpQrSt-2026-12-23T10-11-12-345Z';
const cases = [];
const expect = (label, want, got) => cases.push({ label, ok: want === 'allow' ? got < 300 : got === 403, want, got });

await seedUser('memberA', { registered: true });
await seedUser('memberB', { registered: true });
await seedUser('priv', { registered: true, privileged: true });

for (const ext of ['.svg', '.png', '.okrdraw.json']) {
  const name = VERSION + ext;
  expect(`member A uploads version ${ext}`, 'allow', await put('memberA', name));
  expect(`member B replaces A's version ${ext}`, 'deny', await put('memberB', name));
  expect(`member B replaces A's version ${ext}, claiming A as uploader`, 'deny', await put('memberB', name, 'memberA'));
  expect(`member B removes A's version ${ext}`, 'deny', await remove('memberB', name));
  expect(`member A replaces own version ${ext}`, 'allow', await put('memberA', name));
  expect(`privileged replaces A's version ${ext}`, 'allow', await put('priv', name));
  expect(`member A removes a version the privileged user replaced ${ext}`, 'deny', await remove('memberA', name));
  expect(`privileged removes version ${ext}`, 'allow', await remove('priv', name));
  expect(`member A uploads again and removes own ${ext} (failed-save cleanup)`, 'allow',
    (await put('memberA', name)) < 300 ? await remove('memberA', name) : 403);
}
const plain = 'tenant/t1/document/report.svg';
expect('member A uploads a plain document', 'allow', await put('memberA', plain));
expect('member B replaces a plain document (open folder, unchanged)', 'allow', await put('memberB', plain));
expect('member B removes a plain document (unchanged)', 'allow', await remove('memberB', plain));

let failed = 0;
for (const c of cases) {
  if (!c.ok) failed++;
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.want.padEnd(5)} got ${c.got}  ${c.label}`);
}
console.log(`storage matrix: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
