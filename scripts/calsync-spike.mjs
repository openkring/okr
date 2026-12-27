// Spike for 1.244 (spec §10.1): can a member answer an event in their own app-created Google calendar?
// Throwaway. TEST Google account only. Tokens stay in memory, nothing is written to disk.
//
//   GOOGLE_SPIKE_CLIENT_ID=… GOOGLE_SPIKE_CLIENT_SECRET=… node scripts/calsync-spike.mjs
//
// The OAuth client is of type «Desktop app».
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';

import { CALENDAR_SCOPE, TIME_ZONE, eventBody, hasCalendarScope, ownAnswer, renamePatch } from './calsync-spike.logic.mjs';

const API = 'https://www.googleapis.com/calendar/v3';
const SCOPE = `${CALENDAR_SCOPE} openid email`;

const clientId = process.env.GOOGLE_SPIKE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_SPIKE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error('Set GOOGLE_SPIKE_CLIENT_ID and GOOGLE_SPIKE_CLIENT_SECRET.');
  process.exit(1);
}

let tokens;
let email = '';
let calendarId = '';
let eventId = '';
let syncToken = '';

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`token ${res.status}: ${body.error_description ?? body.error}`);
  return body;
}

async function signIn() {
  const state = randomBytes(16).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const redirectUri = `http://127.0.0.1:${server.address().port}`;

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  });
  console.log(`Open this address and sign in with the TEST account:\n\n${url}\n`);

  const code = await new Promise((resolve, reject) => {
    server.on('request', (req, res) => {
      const query = new URL(req.url, redirectUri).searchParams;
      if (query.get('state') !== state) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('Done. Back to the terminal.');
      const error = query.get('error');
      if (error) reject(new Error(`sign-in: ${error}`));
      else resolve(query.get('code'));
    });
  });
  server.close();

  tokens = await tokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri });
  email = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url')).email;
  console.log(`Signed in. Granted scopes: ${tokens.scope}`);
}

async function api(method, path, body, retry = true) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  // The manual tests take longer than the access token lives.
  if (res.status === 401 && retry && tokens.refresh_token) {
    const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
    tokens.access_token = fresh.access_token;
    return api(method, path, body, false);
  }
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${method} ${res.status}: ${json.error?.message ?? res.statusText}`);
  return json;
}

const eventsPath = () => `/calendars/${encodeURIComponent(calendarId)}/events`;
const eventPath = () => `${eventsPath()}/${eventId}`;

/** All pages of events.list; keeps the new sync token. */
async function list(token) {
  const items = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ ...(token && { syncToken: token }), ...(pageToken && { pageToken }) });
    const page = await api('GET', `${eventsPath()}?${query}`);
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken ?? '';
    if (page.nextSyncToken) syncToken = page.nextSyncToken;
  } while (pageToken);
  return items;
}

const commands = {
  async create() {
    if (calendarId) return console.log('Already created.');
    const calendar = await api('POST', '/calendars', { summary: 'Kring – Spike', timeZone: TIME_ZONE });
    calendarId = calendar.id;
    const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
    start.setMinutes(0, 0, 0);
    eventId = (await api('POST', `${eventsPath()}?sendUpdates=none`, eventBody(email, start))).id;
    await list();
    console.log(`Created calendar «${calendar.summary}» with one event tomorrow.`);
  },
  async read() {
    const event = await api('GET', eventPath());
    console.log(event.status, ownAnswer(event, email));
  },
  async changes() {
    const items = await list(syncToken);
    console.log(`${items.length} changed item(s)`);
    for (const item of items) console.log(item.status, ownAnswer(item, email));
  },
  async rename() {
    const event = await api('GET', eventPath());
    console.log('before', ownAnswer(event, email));
    const patched = await api('PATCH', `${eventPath()}?sendUpdates=none`, renamePatch(event));
    console.log('after ', ownAnswer(patched, email), patched.summary);
  },
};

async function cleanUp() {
  if (calendarId) {
    await api('DELETE', `/calendars/${encodeURIComponent(calendarId)}`).then(
      () => console.log('Deleted the spike calendar.'),
      error => console.log(`Calendar not deleted, remove «Kring – Spike» by hand: ${error.message}`));
  }
  const res = await fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    body: new URLSearchParams({ token: tokens.refresh_token ?? tokens.access_token }),
  });
  console.log(res.ok ? 'Revoked the access.' : `Revoke failed (${res.status}): remove it in the Google account.`);
}

await signIn();
if (!hasCalendarScope(tokens.scope)) {
  console.log('\nThe calendar permission is missing. Start again and tick the calendar box on Google’s page.');
  await cleanUp(); // revoking makes Google ask for everything again
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
rl.setPrompt('create | read | changes | rename | quit > ');
rl.prompt();
// Ctrl+C and Ctrl+D end the loop too, so the calendar is always removed.
for await (const line of rl) {
  const name = line.trim();
  if (name === 'quit') break;
  try {
    if (!Object.hasOwn(commands, name)) console.log('Unknown command.');
    else if (name !== 'create' && !eventId) console.log('Run create first.');
    else await commands[name]();
  } catch (error) {
    console.log(error.message);
  }
  rl.prompt();
}
rl.close();
await cleanUp();
