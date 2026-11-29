/**
 * TENANT DOMAIN RUNBOOK AT INFOMANIAK (spec 1.186, Task 9). Operator script, run once per new tenant.
 * Endpoints and open points are pinned in the header of `tenant-domain.logic.mjs`.
 *
 *   node scripts/tenant-domain.mjs check   --tenant <id> --domain <d>
 *   node scripts/tenant-domain.mjs order   --tenant <id> --domain <d> --price <CHF excl. VAT> [--years 1] [--auth-code <c>] [--transfer] [--retry]
 *   node scripts/tenant-domain.mjs zone    --tenant <id> --domain <d> --app-site <hosting-site-id> --hosting-txt <hosting-site=...>
 *                                          [--website-ips 199.36.158.100,...] [--mailtrap] [--dkim-selector <s> --dkim-value <v>] [--dry-run] [--yes]
 *   node scripts/tenant-domain.mjs mailbox --tenant <id> --domain <d> --mail-hosting-id <id> [--yes]   (creates info@<domain>)
 *   node scripts/tenant-domain.mjs config  --tenant <id> --domain <d> --mail-hosting-id <id> --domain-id <id> [--yes]
 *
 * Order of use: check, order, owner validates the contact, create the mail service in the Manager, `zone --dry-run` (DKIM may
 * still be missing, shown as such), `zone` (needs the DKIM key), mailbox, config.
 * `check` is read-only. `order` ALWAYS asks (it spends prepaid money). `zone`, `mailbox` and `config` print what they will
 * change and ask y/N unless `--yes`. `order --retry` skips `check`; add `--transfer` to retry a transfer (default: registration). Secrets INFOMANIAK_API_TOKEN and INFOMANIAK_ACCOUNT_ID are read
 * from Secret Manager (gcloud) and never printed. The owner contact comes from `orgs/{tenant}`, admin/tech/billing from
 * `orgs/bkg` (bkaiser GmbH): their favourite postal, email and phone addresses.
 *
 * Needs: gcloud auth (Secret Manager) and `gcloud auth application-default login` (Firestore), like the other scripts.
 */
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

import { buildZoneRecords, diffRecords, dkimMissing, resolveOrderAction } from './tenant-domain.logic.mjs';

const PROJECT_ID = 'bkaiser-org';
const BASE_URL = 'https://api.infomaniak.com';
const OPERATOR_TENANT = 'bkg';

const [cmd, ...rest] = process.argv.slice(2);
const flags = {};
for (let i = 0; i < rest.length; i++) {
  if (!rest[i].startsWith('--')) fail(`Unexpected argument ${rest[i]}`);
  const k = rest[i].slice(2);
  flags[k] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
const need = (name) => (typeof flags[name] === 'string' ? flags[name] : fail(`Missing --${name}`));

const HELP = `Usage: node scripts/tenant-domain.mjs <check|order|zone|mailbox|config> --tenant <id> --domain <d> [options]
  check    availability: register / transfer / unavailable (read-only)
  order    register or transfer (prepaid, always asks): --price <CHF excl. VAT> [--years 1] [--auth-code <c>]
           [--retry [--transfer]]  (retry skips the check; default action register)
  zone     write the DNS zone: --app-site <site> --hosting-txt <hosting-site=...> [--website-ips a,b] [--mailtrap]
           [--dkim-selector <s> --dkim-value <v>] [--dry-run] [--yes]   (a real write needs the DKIM flags)
  mailbox  create info@<domain>: --mail-hosting-id <id> [--yes]
  config   write app-config/<tenant>: --mail-hosting-id <id> --domain-id <id> [--yes]`;
if (!cmd || cmd === '--help' || cmd === 'help') {
  console.log(HELP);
  process.exit(0);
}
if (!['check', 'order', 'zone', 'mailbox', 'config'].includes(cmd)) fail(`Unknown command ${cmd}\n${HELP}`);

const tenant = need('tenant');
const domain = need('domain').toLowerCase();

const secret = (name) => execFileSync('gcloud', ['secrets', 'versions', 'access', 'latest', `--secret=${name}`, `--project=${PROJECT_ID}`], { encoding: 'utf8' }).trim();

let credentials;
const creds = () => (credentials ??= { token: secret('INFOMANIAK_API_TOKEN'), account: secret('INFOMANIAK_ACCOUNT_ID') });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
/** One request; 60 requests/minute means at least ~1s between calls. Errors carry status and description only. */
async function api(method, path, body) {
  const wait = lastCall + 1100 - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${creds().token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let json;
  try {
    json = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || json?.result === 'error') {
    fail(`Infomaniak ${method} ${path.split('?')[0].replace(encodeURIComponent(creds().account), '{account}')} -> ${res.status} ${json?.error?.code ?? ''} ${json?.error?.description ?? res.statusText}`);
  }
  return json;
}

async function confirm(question, skip = false) {
  if (skip) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  rl.close();
  return a === 'y' || a === 'yes';
}

let dbPromise;
async function firestore() {
  dbPromise ??= (async () => {
    const { getApps, initializeApp } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');
    if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
    return getFirestore();
  })();
  return dbPromise;
}

/** Contact data of an org: its name plus the favourite (else first) postal, email and phone address. */
async function orgContact(orgId) {
  const db = await firestore();
  const org = await db.collection('orgs').doc(orgId).get();
  if (!org.exists) fail(`orgs/${orgId} not found`);
  const addrs = (await db.collection('addresses').where('parentKey', '==', `org.${orgId}`).get()).docs
    .map((d) => d.data())
    .filter((a) => !a.isArchived);
  const pick = (channel) => addrs.filter((a) => a.addressChannel === channel).sort((a, b) => Number(!!b.isFavorite) - Number(!!a.isFavorite))[0];
  const postal = pick('postal');
  const email = pick('email');
  const phone = pick('phone');
  const missing = [!postal && 'postal address', !email && 'email address', !phone && 'phone'].filter(Boolean);
  if (missing.length) fail(`orgs/${orgId} lacks: ${missing.join(', ')} (a domain contact needs all three)`);
  const name = String(org.data().name);
  return {
    type: 'Organization',
    company: name.slice(0, 64),
    first_name: 'Kontakt',
    last_name: name.slice(0, 64),
    street1: `${postal.streetName} ${postal.streetNumber}`.trim().slice(0, 128),
    postal_code: String(postal.zipCode),
    city: String(postal.city).slice(0, 64),
    country_code: String(postal.countryCode || 'CH').toUpperCase(),
    email: String(email.email),
    phone: String(phone.phone).replace(/\s+/g, ''),
    language: 'de',
  };
}

const accountPath = () => `/2/domains/accounts/${encodeURIComponent(creds().account)}`;

async function checkRaw() {
  const res = await api('POST', `${accountPath()}/check`, { domain });
  console.log(`${domain}: status=${res.data.status} available=${res.data.is_available} need_transfer=${res.data.need_transfer} premium=${res.data.is_premium}`);
  console.log(`=> ${resolveOrderAction({}, res.data)}`);
  return res.data;
}
const check = async () => void (await checkRaw());

async function order() {
  const price = Number(need('price'));
  if (!Number.isFinite(price) || price <= 0) fail('--price must be a positive number');
  const years = Number(typeof flags.years === 'string' ? flags.years : 1);
  if (!Number.isInteger(years) || years < 1) fail('--years must be a positive integer');
  const action = flags.retry ? resolveOrderAction(flags, undefined) : resolveOrderAction(flags, await checkRaw());
  if (action === 'unavailable') fail('The domain is neither available nor transferable. Nothing ordered.');
  if (action === 'transfer' && typeof flags['auth-code'] !== 'string') fail('The domain is registered elsewhere: pass --auth-code <code> (transfer).');
  const owner = await orgContact(tenant);
  const operator = await orgContact(OPERATOR_TENANT);
  console.log(`\nOrder: ${action} ${domain}, ${action === 'register' ? `${years} year(s), ` : ''}CHF ${price} excl. VAT, paid from the prepaid balance.`);
  console.log(`Owner: ${owner.company}, ${owner.street1}, ${owner.postal_code} ${owner.city}, ${owner.email}`);
  console.log(`Admin/tech/billing: ${operator.company}, ${operator.email}`);
  if (!(await confirm('Place this order now?'))) fail('Aborted, nothing ordered.');
  if (flags.retry) {
    const body = action === 'transfer' ? { additional_fields: { auth_code: need('auth-code') } } : {};
    const retryPath = `${accountPath()}/${action === 'transfer' ? 'transfer' : 'create'}/${encodeURIComponent(domain)}`;
    console.log(JSON.stringify((await api('POST', retryPath, body)).data?.id ?? 'retried'));
    return;
  }
  const mk = async (c) => (await api('POST', `${accountPath()}/contacts`, c)).data.id;
  const ownerId = await mk(owner);
  const opId = await mk(operator);
  const contacts = { owner: ownerId, admin: opId, tech: opId, billing: opId };
  const res =
    action === 'register'
      ? await api('POST', `${accountPath()}/create`, { domain, registration_period: years, amount_total_excl_tax: price, contacts })
      : await api('POST', `${accountPath()}/transfer`, {
          domain,
          amount_total_excl_tax: price,
          contacts,
          additional_fields: { auth_code: need('auth-code') },
          nameserver_choice: 'infomaniak',
        });
  console.log(`Ordered. Domain id (--domain-id for \`config\`): ${res.data?.id}`);
  console.log('Next: the owner must validate the contact by email, then run `zone`.');
}

async function listRecords() {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const res = await api('GET', `/2/zones/${encodeURIComponent(domain)}/records?page=${page}`);
    all.push(...(res.data ?? []));
    if (!Number.isFinite(res.pages) || page >= res.pages) return all;
  }
  return fail('Zone has more than 50 pages of records');
}

async function zone() {
  const noDkim = dkimMissing(flags);
  if (noDkim && !flags['dry-run']) {
    fail('Refusing to write the zone: the DKIM key is not set. Pass --dkim-selector and --dkim-value (from the mail hosting in the Infomaniak Manager).');
  }
  const hostingTxt = need('hosting-txt');
  if (!/^hosting-site=/.test(hostingTxt)) fail('--hosting-txt must be the verification TXT value, starting with "hosting-site="');
  const wanted = buildZoneRecords({
    domain,
    websiteIps: (typeof flags['website-ips'] === 'string' ? flags['website-ips'] : '199.36.158.100').split(',').map((s) => s.trim()),
    appTarget: `${need('app-site')}.web.app`,
    hostingTxt,
    mailtrap: !!flags.mailtrap,
    ...(noDkim ? {} : { dkim: { selector: flags['dkim-selector'], value: flags['dkim-value'] } }),
  });
  if (noDkim) console.log('DKIM: missing (dry run only; the real write refuses until it is set)');
  const diff = diffRecords(await listRecords(), wanted);
  const fmt = (r) => `${r.type.padEnd(5)} ${(r.source || '@').padEnd(24)} ${r.target}`;
  diff.add.forEach((r) => console.log(`+ ${fmt(r)}`));
  diff.update.forEach((u) => console.log(`~ #${u.id} -> ${u.target}`));
  diff.remove.forEach((r) => console.log(`- #${r.id} ${fmt(r)}`));
  if (!diff.add.length && !diff.update.length && !diff.remove.length) return console.log('Zone is up to date.');
  if (flags['dry-run']) return console.log('Dry run, nothing written.');
  if (!(await confirm(`Apply ${diff.add.length} add, ${diff.update.length} update, ${diff.remove.length} remove to ${domain}?`, !!flags.yes))) fail('Aborted.');
  const z = `/2/zones/${encodeURIComponent(domain)}/records`;
  for (const r of diff.remove) await api('DELETE', `${z}/${r.id}`);
  for (const u of diff.update) await api('PUT', `${z}/${u.id}`, { target: u.target, ttl: u.ttl });
  for (const r of diff.add) await api('POST', z, { type: r.type, ...(r.source ? { source: r.source } : {}), target: r.target, ttl: r.ttl });
  console.log('Zone written.');
}

async function mailbox() {
  const hosting = need('mail-hosting-id');
  if (!(await confirm(`Create mailbox info@${domain} in mail hosting ${hosting}?`, !!flags.yes))) fail('Aborted.');
  await api('POST', `/1/mail_hostings/${encodeURIComponent(hosting)}/mailboxes`, { mailbox_name: 'info', target: 'current_user' });
  console.log('Created.');
}

async function config() {
  const patch = { appDomain: `app.${domain}`, emailDomain: domain, mailHostingId: need('mail-hosting-id'), domainProviderId: need('domain-id') };
  const db = await firestore();
  const ref = db.collection('app-config').doc(tenant);
  const snap = await ref.get();
  if (!snap.exists) fail(`app-config/${tenant} not found`);
  const cur = snap.data();
  const changes = Object.entries(patch).filter(([k, v]) => cur[k] !== v);
  if (!changes.length) return console.log('app-config is up to date.');
  changes.forEach(([k, v]) => console.log(`${k}: ${JSON.stringify(cur[k] ?? '')} -> ${JSON.stringify(v)}`));
  if (changes.some(([k]) => k === 'emailDomain')) {
    console.log(`WARNING: emailDomain is also the Mailtrap sender domain (password-reset mail). ${domain} must be verified in Mailtrap first (the plan allows 5 domains, see the mailtrap skill), or the tenant's mail stops being delivered.`);
  }
  if (!(await confirm(`Write these to app-config/${tenant}? (emailDomain is also the Mailtrap sender domain: verify ${domain} in Mailtrap first)`, !!flags.yes))) fail('Aborted.');
  await ref.update(Object.fromEntries(changes));
  console.log('app-config written. Next: add `app.' + domain + '` as an Auth authorized domain and connect the hosting domains by hand.');
}

await { check, order, zone, mailbox, config }[cmd]();
