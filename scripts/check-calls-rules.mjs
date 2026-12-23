#!/usr/bin/env node
/**
 * Emulator proof for the `calls` read rule (spec 1.187 §4, plan Task 3 step 4).
 * No dependencies: talks to the Firestore emulator over REST with unsigned emulator tokens.
 *
 * Run from the repo root (loads firestore.rules from firebase.json):
 *   pnpm rules:build && firebase emulators:exec --only firestore --project demo-okr-calls "node scripts/check-calls-rules.mjs"
 *
 * Exits non-zero when any expectation fails.
 */
const HOST = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
const PROJECT = process.env.GCLOUD_PROJECT ?? 'demo-okr-calls';
const BASE = `http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(uid) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid,
    iat: now, exp: now + 3600, auth_time: now, firebase: { sign_in_provider: 'password', identities: {} },
  })}.`;
}
const str = (v) => ({ stringValue: v });
const arr = (vs) => ({ arrayValue: { values: vs.map(str) } });

async function req(method, path, auth, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, text };
}

async function seed() {
  const users = { u1: 'pA', u2: 'pB', u3: 'pX' };
  for (const [uid, personKey] of Object.entries(users)) {
    const r = await req('PATCH', `/users/${uid}`, 'owner', { fields: { personKey: str(personKey), tenants: arr(['scs']) } });
    if (r.status !== 200) throw new Error(`seed users/${uid}: ${r.status} ${r.text}`);
  }
  const call = (state) => ({ fields: {
    tenants: arr(['scs']), callerKey: str('pA'), state: str(state),
    ringingKeys: arr(state === 'ringing' ? ['pB'] : []), participantKeys: arr(['pA', 'pB']),
  } });
  for (const [id, state] of [['c1', 'ringing'], ['c2', 'active'], ['c3', 'ended']]) {
    const r = await req('PATCH', `/calls/${id}`, 'owner', call(state));
    if (r.status !== 200) throw new Error(`seed calls/${id}: ${r.status} ${r.text}`);
  }
}

function listenerQuery(key, withArrayContains = true) {
  const filters = [{ fieldFilter: { field: { fieldPath: 'state' }, op: 'IN', value: arr(['ringing', 'active']) } }];
  if (withArrayContains) filters.unshift({ fieldFilter: { field: { fieldPath: 'participantKeys' }, op: 'ARRAY_CONTAINS', value: str(key) } });
  return { structuredQuery: { from: [{ collectionId: 'calls' }], where: { compositeFilter: { op: 'AND', filters } } } };
}

let failed = 0;
function expect(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${detail}`}`);
  if (!ok) failed++;
}

await seed();

// (a) the ringing listener of a participant is allowed and returns only ringing/active calls
let r = await req('POST', ':runQuery', token('u2'), listenerQuery('pB'));
const ids = r.status === 200 ? JSON.parse(r.text).filter((x) => x.document).map((x) => x.document.name.split('/').pop()).sort() : [];
expect('participant listener query (array-contains me + state in) is allowed', r.status === 200, `${r.status} ${r.text}`);
expect('listener query returns the ringing and the active call only', JSON.stringify(ids) === '["c1","c2"]', JSON.stringify(ids));

// a participant's get is allowed
r = await req('GET', '/calls/c1', token('u1'));
expect('participant get is allowed', r.status === 200, `${r.status} ${r.text}`);

// (b) a non-participant's get is denied
r = await req('GET', '/calls/c1', token('u3'));
expect('non-participant get is denied', r.status === 403, `${r.status} ${r.text}`);

// a non-participant's listener query returns nothing (allowed, empty — the rule holds for every result)
r = await req('POST', ':runQuery', token('u3'), listenerQuery('pX'));
const none = r.status === 200 ? JSON.parse(r.text).filter((x) => x.document).length : -1;
expect('non-participant own listener query is empty', r.status === 200 && none === 0, `${r.status} ${r.text}`);

// rules are not filters: querying someone else's key, or without array-contains, is denied
r = await req('POST', ':runQuery', token('u3'), listenerQuery('pB'));
expect('query for another person\'s key is denied', r.status === 403, `${r.status} ${r.text}`);
r = await req('POST', ':runQuery', token('u2'), listenerQuery('pB', false));
expect('query without array-contains is denied', r.status === 403, `${r.status} ${r.text}`);

// unauthenticated get is denied
r = await fetch(`${BASE}/calls/c1`).then((x) => ({ status: x.status }));
expect('unauthenticated get is denied', r.status === 403, `${r.status}`);

// (c) any client write is denied, participant included
r = await req('PATCH', '/calls/c1', token('u1'), { fields: { state: str('ended'), participantKeys: arr(['pA', 'pB']) } });
expect('participant update is denied', r.status === 403, `${r.status} ${r.text}`);
r = await req('PATCH', '/calls/new1', token('u1'), { fields: { participantKeys: arr(['pA']), state: str('ringing') } });
expect('client create is denied', r.status === 403, `${r.status} ${r.text}`);
r = await req('DELETE', '/calls/c1', token('u1'));
expect('participant delete is denied', r.status === 403, `${r.status} ${r.text}`);

console.log(failed ? `\n${failed} expectation(s) failed` : '\nall expectations passed');
process.exit(failed ? 1 : 0);
