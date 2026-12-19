import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AUDIT_HEARTBEAT_OBJECT, classifyAuditEntry, isAuditHeartbeat } from '../libs/security/event/util/src/lib/audit-entry.ts';
import {
  ARCHIVE_DAYS, AUDIT_CONFIGS, MAX_FILTER_CHARS, archiveFilter, auditSinkFilter, bucketProblems, exclusionState, hasBinding, mergeAuditConfigs,
  sameFilter, storageReadsExclusion, unchangedBesidesAudit,
} from './security-audit-setup.logic.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'security-audit-setup.sh');
const CLASSIFIER = join(here, '../libs/security/event/util/src/lib/audit-entry.ts');
const PROJECT = 'bkaiser-org';
const CANARY = 'bkaiser-org-decoy';
const SA = '1-compute@developer.gserviceaccount.com';
const CTX = { project: PROJECT, canaryBucket: CANARY, runtimeSa: SA };
const AUDIT = (id) => `projects/${PROJECT}/logs/cloudaudit.googleapis.com%2F${id}`;

// ---- a small evaluator of the Cloud Logging query language: the tests judge the filter TEXT Google gets -----------
// Comparisons ignore case, a regex does not (unless it says so), a missing field matches nothing:
// https://docs.cloud.google.com/logging/docs/view/logging-query-language
const fieldOf = (entry, path) => path.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), entry);
function admits(filter, entry) {
  const tokens = filter.match(/"(?:[^"\\]|\\.)*"|=~|[()=]|[^\s()="~]+/g);
  let i = 0;
  const value = () => JSON.parse(tokens[i].startsWith('"') ? tokens[i++] : `"${tokens[i++]}"`);
  const compare = () => {
    const actual = fieldOf(entry, tokens[i++]);
    const op = tokens[i++];
    assert.ok(op === '=' || op === '=~', `operator ${op}`);
    const want = [];
    if (tokens[i] === '(') { i++; while (tokens[i] !== ')') { if (tokens[i] === 'OR') i++; else want.push(value()); } i++; } else want.push(value());
    if (actual === undefined) return false;
    return want.some((w) => {
      if (op === '=') return String(actual).toLowerCase() === w.toLowerCase();
      return w.startsWith('(?i)') ? new RegExp(w.slice(4), 'i').test(actual) : new RegExp(w).test(actual);
    });
  };
  const unary = () => {
    if (tokens[i] === 'NOT') { i++; return !unary(); }
    if (tokens[i] !== '(') return compare();
    i++;
    const r = or();
    assert.equal(tokens[i++], ')');
    return r;
  };
  const and = () => { let r = unary(); while (tokens[i] === 'AND') { i++; const n = unary(); r = r && n; } return r; };
  const or = () => { let r = and(); while (tokens[i] === 'OR') { i++; const n = and(); r = r || n; } return r; };
  const result = or();
  assert.equal(i, tokens.length, 'the whole filter was read');
  return result;
}

const entry = (methodName, { service = '', principal = 'x@example.com', log = 'activity', bucket = '', request = {}, ...rest } = {}) => ({
  logName: AUDIT(log), insertId: 'i1', resource: { type: 'x', labels: { project_id: PROJECT, ...(bucket ? { bucket_name: bucket } : {}) } },
  protoPayload: { methodName, serviceName: service, authenticationInfo: { principalEmail: principal }, resourceName: '', request }, ...rest,
});

/** Every lowercase word of the classifier source is tried as a method, under every service the classifier knows. */
function classifiedMethods() {
  const words = [...new Set(readFileSync(CLASSIFIER, 'utf8').match(/\b[a-z]{3,}\b/g))];
  const shapes = [
    ['', ''], ['google.firestore.admin.v1.FirestoreAdmin.', 'firestore.googleapis.com'], ['storage.buckets.', 'storage.googleapis.com'],
    ['storage.objects.', 'storage.googleapis.com'], ['storage.', 'storage.googleapis.com'], ['google.storage.v2.Storage.', 'storage.googleapis.com'],
    ['google.logging.v2.ConfigServiceV2.', 'logging.googleapis.com'], ['google.cloud.identitytoolkit.v1.AccountManagementService.', 'identitytoolkit.googleapis.com'],
    ['google.cloud.secretmanager.v1.SecretManagerService.', 'secretmanager.googleapis.com'], ['google.firebase.rules.v1.FirebaseRulesService.', 'firebaserules.googleapis.com'],
    ['google.cloud.functions.v2.FunctionService.', 'cloudfunctions.googleapis.com'], ['google.cloud.run.v1.Services.', 'run.googleapis.com'],
    ['google.iam.admin.v1.', 'iam.googleapis.com'], ['', 'cloudresourcemanager.googleapis.com'],
    ['google.pubsub.v1.Subscriber.', 'pubsub.googleapis.com'], ['google.firebase.appcheck.v1beta.ConfigService.', 'firebaseappcheck.googleapis.com'],
  ];
  const requests = [{}, { localId: 'u1', disableUser: true }, { password: 'REDACTED', database: { pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED' } }];
  const ctx = { runtimeSa: SA, trustedExporters: [], canaryBucket: CANARY, projectId: PROJECT };
  const out = [];
  for (const [prefix, service] of shapes) for (const w of words) for (const request of requests) {
    const e = entry(prefix + w, { service, bucket: CANARY, request });
    const f = classifyAuditEntry(e, ctx);
    if (f) out.push({ e, rule: f.rule, short: w });
  }
  return out;
}

test('the sink filter admits every method the classifier reacts to', () => {
  const found = classifiedMethods();
  const shorts = new Set(found.map((f) => f.short));
  // the search itself works: one method of every branch, the async one included
  for (const m of ['setiampolicy', 'setiampermissions', 'exportdocuments', 'bulkdeletedocuments', 'updatedatabase', 'lockretentionpolicy', 'updatebucketasync', 'updatesettings',
    'setaccountinfo', 'resetpassword', 'accesssecretversion', 'destroysecretversion', 'updaterelease', 'updatefunction', 'replaceservice', 'uploadserviceaccountkey', 'createserviceaccount',
    'listobjects', 'get', 'patch', 'deletetopic', 'updatetopic', 'deletesubscription', 'updatesubscription', 'updateservice', 'batchupdateservices', 'deleteaccount',
    'batchdeleteaccounts']) assert.ok(shorts.has(m), `the classifier reacts to ${m}`);
  const filter = auditSinkFilter(CTX);
  const missed = found.filter((f) => !admits(filter, f.e)).map((f) => `${f.rule}: ${f.e.protoPayload.methodName}`);
  assert.deepEqual([...new Set(missed)], []);
});

test('the sink filter admits the methods as Google writes them', () => {
  const filter = auditSinkFilter(CTX);
  for (const m of ['google.iam.admin.v1.SetIAMPolicy', 'SetIamPolicy', 'storage.setIamPermissions', 'google.logging.v2.ConfigServiceV2.UpdateBucketAsync',
    'google.cloud.functions.v2.FunctionService.UpdateFunction', 'google.firebase.rules.v1.FirebaseRulesService.UpdateRelease', 'storage.buckets.update']) {
    assert.ok(admits(filter, entry(m)), m);
  }
});

test('the heartbeat object is the one the classifier knows, and the filter lets its read by our own account through', () => {
  assert.match(readFileSync(SCRIPT, 'utf8'), new RegExp(`^HEARTBEAT='${AUDIT_HEARTBEAT_OBJECT}'`, 'm'));
  const e = entry('storage.objects.get', { service: 'storage.googleapis.com', principal: SA, bucket: CANARY, log: 'data_access' });
  e.protoPayload.resourceName = `projects/_/buckets/${CANARY}/objects/${AUDIT_HEARTBEAT_OBJECT}`;
  assert.equal(isAuditHeartbeat(e, { runtimeSa: SA, canaryBucket: CANARY, projectId: PROJECT }), true);
  assert.equal(admits(auditSinkFilter(CTX), e), true);
  assert.equal(admits(storageReadsExclusion(CTX), e), false);
});

test('the sink filter admits nothing but audit logs, so never a log of our own functions', () => {
  const filter = auditSinkFilter(CTX);
  for (const log of ['run.googleapis.com%2Fstdout', 'run.googleapis.com%2Fstderr', 'run.googleapis.com%2Frequests', 'cloudfunctions.googleapis.com%2Fcloud-functions',
    'identitytoolkit.googleapis.com%2Frequests', 'cloudaudit.googleapis.com%2Fsystem_event']) {
    const e = entry('google.firestore.admin.v1.FirestoreAdmin.ExportDocuments');
    e.logName = `projects/${PROJECT}/logs/${log}`;
    assert.equal(admits(filter, e), false, log);
  }
  assert.deepEqual([...new Set(filter.match(/projects\/[^"]+/g))], [AUDIT('activity'), AUDIT('data_access')]);
});

test('the sink filter drops noise: own secret reads, reads of other buckets, the end of a long operation, other methods', () => {
  const filter = auditSinkFilter(CTX);
  const secret = (principal) => entry('google.cloud.secretmanager.v1.SecretManagerService.AccessSecretVersion', { principal, log: 'data_access' });
  assert.equal(admits(filter, secret(SA)), false);
  assert.equal(admits(filter, secret('thief@example.com')), true);
  assert.equal(admits(filter, entry('storage.objects.get', { bucket: CANARY, log: 'data_access' })), true);
  assert.equal(admits(filter, entry('storage.objects.get', { bucket: 'bkaiser-org.appspot.com', log: 'data_access' })), false);
  assert.equal(admits(filter, entry('storage.objects.list', { log: 'data_access' })), false);
  const exp = 'google.firestore.admin.v1.FirestoreAdmin.ExportDocuments';
  assert.equal(admits(filter, entry(exp, { operation: { id: 'o', first: true } })), true);
  assert.equal(admits(filter, entry(exp, { operation: { id: 'o', last: true } })), false);
  assert.equal(admits(filter, entry(exp, { operation: { id: 'o', first: true, last: true } })), true);
  for (const m of ['google.cloud.serverless.internal.InternalServices.ReplaceInternalService', 'iam.serviceAccounts.actAs', 'google.cloud.identitytoolkit.v1.AccountManagementService.GetAccountInfo',
    'google.firestore.v1.Firestore.Commit', 'storage.objects.update', 'storage.objects.delete']) assert.equal(admits(filter, entry(m)), false, m);
});

test('every filter is one line without a comma and far below the length limit', () => {
  for (const f of [auditSinkFilter(CTX), storageReadsExclusion(CTX), archiveFilter(CTX)]) {
    assert.ok(f.length < MAX_FILTER_CHARS / 4, `${f.length} characters`);
    assert.doesNotMatch(f, /[\n,]/); // gcloud splits --add-exclusion at commas
  }
  assert.equal(MAX_FILTER_CHARS, 20_000);
  assert.throws(() => auditSinkFilter({ ...CTX, canaryBucket: '' }), /canary bucket/);
  assert.throws(() => auditSinkFilter({ ...CTX, canaryBucket: 'a" OR x="' }), /canary bucket/);
  assert.throws(() => auditSinkFilter({ ...CTX, runtimeSa: 'nobody' }), /runtime/);
});

test('the _Default exclusion drops Storage reads of every bucket but the canary bucket, and nothing else', () => {
  const x = storageReadsExclusion(CTX);
  const read = (o) => entry('storage.objects.get', { service: 'storage.googleapis.com', log: 'data_access', ...o });
  assert.equal(admits(x, read({ bucket: 'bkaiser-org-private' })), true);
  assert.equal(admits(x, read({})), true);
  assert.equal(admits(x, read({ bucket: CANARY })), false);
  assert.equal(admits(x, entry('storage.buckets.delete', { service: 'storage.googleapis.com', bucket: 'b' })), false);
  assert.equal(admits(x, entry('x.AccessSecretVersion', { service: 'secretmanager.googleapis.com', log: 'data_access' })), false);
});

test('the archive takes function, sign-in and audit logs, without the Storage reads', () => {
  const f = archiveFilter(CTX);
  const log = (id, type) => ({ logName: `projects/${PROJECT}/logs/${id}`, resource: { type, labels: {} }, protoPayload: {} });
  assert.equal(admits(f, log('run.googleapis.com%2Frequests', 'cloud_run_revision')), true);
  assert.equal(admits(f, log('run.googleapis.com%2Fstderr', 'cloud_run_revision')), true);
  assert.equal(admits(f, log('identitytoolkit.googleapis.com%2Frequests', 'audited_resource')), true);
  assert.equal(admits(f, log('firebasehosting.googleapis.com%2Fwebrequests', 'firebase_domain')), false);
  assert.equal(admits(f, entry('storage.buckets.delete')), true);
  assert.equal(admits(f, entry('storage.objects.get', { service: 'storage.googleapis.com', log: 'data_access', bucket: 'other' })), false);
  assert.equal(admits(f, entry('storage.objects.get', { service: 'storage.googleapis.com', log: 'data_access', bucket: CANARY })), true);
});

// ---- the project policy ---------------------------------------------------------------------------------------------
const POLICY = {
  version: 3, etag: 'abc=',
  bindings: [
    { role: 'roles/editor', members: [`serviceAccount:${SA}`] },
    { role: 'roles/secretmanager.admin', members: ['serviceAccount:c@x'], condition: { title: 't', expression: 'true' } },
  ],
  auditConfigs: [
    { service: 'bigquery.googleapis.com', auditLogConfigs: [{ logType: 'DATA_READ' }] },
    { service: 'storage.googleapis.com', auditLogConfigs: [{ logType: 'DATA_WRITE', exemptedMembers: ['user:a@x'] }] },
  ],
};

test('merging the Data Access logs adds only what is missing', () => {
  const before = structuredClone(POLICY);
  const { policy, added } = mergeAuditConfigs(POLICY);
  assert.deepEqual(POLICY, before, 'the input is not changed');
  assert.deepEqual(added, ['identitytoolkit.googleapis.com: DATA_WRITE', 'secretmanager.googleapis.com: DATA_READ', 'storage.googleapis.com: DATA_READ']);
  assert.equal(policy.etag, 'abc=');
  assert.equal(policy.version, 3);
  assert.deepEqual(policy.bindings, POLICY.bindings);
  assert.deepEqual(policy.auditConfigs[0], POLICY.auditConfigs[0]);
  assert.deepEqual(policy.auditConfigs[1].auditLogConfigs, [{ logType: 'DATA_WRITE', exemptedMembers: ['user:a@x'] }, { logType: 'DATA_READ' }]);
  assert.equal(unchangedBesidesAudit(POLICY, policy), true);
  assert.deepEqual(mergeAuditConfigs(policy).added, [], 'a second run changes nothing');
});

test('Firestore Data Access logs stay off and an unusable policy is refused', () => {
  assert.equal(AUDIT_CONFIGS.some((c) => /firestore|datastore|allServices/.test(c.service)), false);
  assert.throws(() => mergeAuditConfigs({ bindings: POLICY.bindings }), /etag/);
  assert.throws(() => mergeAuditConfigs({ etag: 'a', bindings: [] }), /bindings/);
  assert.equal(unchangedBesidesAudit(POLICY, { ...POLICY, bindings: POLICY.bindings.slice(1) }), false);
  assert.equal(unchangedBesidesAudit(POLICY, { ...POLICY, etag: 'x' }), false);
});

test('bindings, exclusions and bucket settings are read from what gcloud prints', () => {
  assert.equal(hasBinding(POLICY, 'roles/editor', `serviceAccount:${SA}`), true);
  assert.equal(hasBinding(POLICY, 'roles/secretmanager.admin', 'serviceAccount:c@x'), false, 'a conditional binding is not enough');
  assert.equal(hasBinding({}, 'roles/editor', 'x'), false);
  assert.equal(exclusionState({}, 'n', 'f'), 'absent');
  assert.equal(exclusionState({ exclusions: [{ name: 'n', filter: ' f ' }] }, 'n', 'f'), 'same');
  assert.equal(exclusionState({ exclusions: [{ name: 'n', filter: 'g' }] }, 'n', 'f'), 'differs');
  assert.equal(exclusionState({ exclusions: [{ name: 'n', filter: 'f', disabled: true }] }, 'n', 'f'), 'differs');
  assert.equal(sameFilter('a  AND b', 'a AND b'), true);
  const canary = { location: 'EUROPE-WEST6', public_access_prevention: 'enforced', uniform_bucket_level_access: true };
  assert.deepEqual(bucketProblems(canary, 'canary'), []);
  assert.equal(bucketProblems({ location: 'US' }, 'canary').length, 3);
  const archive = { ...canary, default_storage_class: 'ARCHIVE', retention_policy: { retentionPeriod: String(ARCHIVE_DAYS * 86400) }, lifecycle_config: LIFECYCLE };
  assert.deepEqual(bucketProblems(archive, 'archive'), []);
  assert.equal(bucketProblems({ ...archive, retention_policy: { retentionPeriod: '60' } }, 'archive').length, 1);
  assert.equal(bucketProblems(canary, 'archive').length, 3);
  for (const lifecycle_config of [undefined, { rule: [] }, { rule: [{ action: { type: 'Delete' }, condition: { age: 30 } }] },
    { rule: [{ action: { type: 'Delete' }, condition: { age: 366, matchesPrefix: ['x'] } }] }, { rule: [...LIFECYCLE.rule, { action: { type: 'SetStorageClass', storageClass: 'STANDARD' }, condition: { age: 1 } }] }]) {
    const problems = bucketProblems({ ...archive, lifecycle_config }, 'archive');
    assert.equal(problems.length, 1, JSON.stringify(lifecycle_config));
    assert.match(problems[0], /366 days/);
  }
  assert.deepEqual(bucketProblems({ ...canary, lifecycle_config: { rule: [] } }, 'canary'), []);
});

// ---- the script with a fake gcloud ----------------------------------------------------------------------------------
// The fake answers reads from a state and writes every other call to a file. In `readonly` mode a changing call fails.
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
const dir = process.env.FAKE_DIR;
const s = JSON.parse(fs.readFileSync(dir + '/state.json', 'utf8'));
const call = a.join(' ');
fs.appendFileSync(dir + '/all.log', JSON.stringify(a) + '\\n');
const out = (v) => { if (v === undefined) { console.error('ERROR: NOT_FOUND: does not exist'); process.exit(1); } console.log(typeof v === 'string' ? v : JSON.stringify(v)); process.exit(0); };
if (s.broken && call.startsWith(s.broken)) { console.error('ERROR: PERMISSION_DENIED'); process.exit(1); }
if (call.startsWith('config get-value account')) out('me@example.com');
if (call.startsWith('functions describe')) out('${SA}');
if (call.startsWith('projects get-iam-policy')) out(s.policy);
if (call.startsWith('pubsub topics describe')) out(s.topic);
if (call.startsWith('pubsub topics get-iam-policy')) out(s.topicPolicy || {});
if (call.startsWith('logging sinks describe')) out(s.sinks[a[3]]);
if (call.startsWith('storage buckets describe')) out(s.buckets[a[3]]);
if (call.startsWith('storage objects list')) out((s.objects || {})[a[3]] || []);
if (call.startsWith('storage buckets get-iam-policy')) out((s.bucketPolicies || {})[a[3]] || {});
fs.appendFileSync(dir + '/changed.log', JSON.stringify(a) + '\\n');
fs.appendFileSync(dir + '/order.log', '"change"\\n');
if (process.env.FAKE_MODE !== 'writable') { console.error('CHANGING CALL: ' + call); process.exit(99); }
if (call.startsWith('logging sinks create')) { s.sinks[a[3]] = { name: a[3], destination: a[4], writerIdentity: 'serviceAccount:w@gcp-sa-logging.iam.gserviceaccount.com', filter: a.find((x) => x.startsWith('--log-filter=')).slice(13) }; }
if (call.includes('--lock-retention-period')) {
  if (s.declined) { console.error('ERROR: Abort locking retention policy'); process.exit(0); }
  if (s.lockFails) { console.error('ERROR: 503'); process.exit(1); }
  s.buckets[a[3]].retention_policy.isLocked = true;
}
if (call.startsWith('projects set-iam-policy')) s.applied = JSON.parse(fs.readFileSync(a[3], 'utf8'));
fs.writeFileSync(dir + '/state.json', JSON.stringify(s));
`;
const EMPTY = { policy: { ...POLICY, auditConfigs: undefined }, sinks: { _Default: { name: '_Default', filter: 'x' } }, buckets: {} };

// A node that fails for one command of the logic file, like a crash of that check.
const FAKE_NODE = `#!/bin/bash
case "$1" in *security-window.mjs) echo "\\"$2 $3\\"" >> "$FAKE_DIR/windows.log"; echo "\\"${'$'}{*: -1}\\"" >> "$FAKE_DIR/ids.log"
  echo "\\"window $2\\"" >> "$FAKE_DIR/order.log"; [ "$FAIL_WINDOW" = "$2" ] && exit 1; exit 0 ;; esac
[ -n "$FAIL_LOGIC" ] && [ "$2" = "$FAIL_LOGIC" ] && { echo "boom" >&2; exit 1; }
exec "${process.execPath}" "$@"
`;

function runScript(args, { state = EMPTY, mode = 'readonly', input = '', failLogic = '', failWindow = '', script = SCRIPT, envFileGiven = true, locale = 'en_US.UTF-8', env = `SECURITY_CANARY_BUCKET=${CANARY}\nSECURITY_TRUSTED_EXPORTERS=b@x\n` } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-setup-'));
  try {
    writeFileSync(join(dir, 'gcloud'), FAKE);
    chmodSync(join(dir, 'gcloud'), 0o755);
    writeFileSync(join(dir, 'node'), FAKE_NODE);
    chmodSync(join(dir, 'node'), 0o755);
    writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
    const envFile = join(dir, 'env.security');
    if (env !== null) writeFileSync(envFile, env);
    const r = spawnSync('/bin/bash', [script, ...args], {
      input, encoding: 'utf8', env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, LC_ALL: locale, FAKE_DIR: dir, FAKE_MODE: mode, FAIL_LOGIC: failLogic, FAIL_WINDOW: failWindow, ...(envFileGiven ? { SECURITY_ENV_FILE: envFile } : {}) },
    });
    const lines = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
    return {
      code: r.status, text: r.stdout + r.stderr, changed: lines('changed.log'), all: lines('all.log'), windows: lines('windows.log'), ids: lines('ids.log'), order: lines('order.log'), state: JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')),
      envText: existsSync(envFile) ? readFileSync(envFile, 'utf8') : null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const yes = 'y\n'.repeat(30);
const ARCHIVE = `${PROJECT}-security-archive`;
const isLock = (a) => a.some((x) => x.startsWith('--lock-retention'));
const LIFECYCLE = { rule: [{ action: { type: 'Delete' }, condition: { age: ARCHIVE_DAYS + 1 } }] };
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString().replace(/\.\d+Z$/, '+0000'); // as gcloud prints it
const files = (...hours) => ({ [`gs://${ARCHIVE}/**`]: hours.map((h) => ({ name: `f${h}`, creation_time: hoursAgo(h) })) });
const archiveBucket = (extra = {}) => ({ lifecycle_config: LIFECYCLE, location: 'EUROPE-WEST6', public_access_prevention: 'enforced', uniform_bucket_level_access: true, default_storage_class: 'ARCHIVE', retention_policy: { retentionPeriod: '31536000', ...extra } });

test('--dry-run of every step calls gcloud only to read, and prints every change', () => {
  for (const step of ['all', 'values', 'roles', 'canary-bucket', 'audit-sink', 'data-access', 'archive', 'lock-archive']) {
    const state = step === 'lock-archive' ? { ...EMPTY, buckets: { [`gs://${ARCHIVE}`]: archiveBucket() }, objects: files(3) } : EMPTY;
    const r = runScript(['--dry-run', step], { state, input: yes });
    assert.equal(r.code, 0, `${step}: ${r.text}`);
    assert.deepEqual(r.changed, [], step);
    assert.deepEqual(r.windows, [], `${step} opens no window`);
  }
  const { text } = runScript(['--dry-run', 'all']);
  for (const cmd of ['pubsub topics create security-audit', 'logging sinks create security-audit-sink', 'roles/pubsub.publisher', '--add-exclusion', 'projects set-iam-policy', 'roles/logging.privateLogViewer',
    'roles/firebaserules.viewer', `storage buckets create gs://${CANARY}`, `storage buckets create gs://${ARCHIVE}`, 'logging sinks create security-archive-sink', 'roles/storage.objectCreator',
    `gs://${CANARY}/heartbeat`, 'roles/storage.legacyObjectReader']) {
    assert.ok(text.includes(cmd), `prints ${cmd}`);
  }
  assert.match(text, /CHF|USD/);
});

// bash 3.2 of macOS takes the first byte of «»» as part of a variable name, but only in a UTF-8 locale, as in a terminal.
test('no variable without braces stands before a non-ASCII character, and every step runs in both locales', () => {
  assert.deepEqual(readFileSync(SCRIPT, 'utf8').match(/\$[A-Za-z_]\w*[^\x00-\x7f]/g), null);
  for (const locale of ['C', 'en_US.UTF-8']) {
    const r = runScript(['all'], { mode: 'writable', input: yes, locale });
    assert.equal(r.code, 0, `${locale}: ${r.text}`);
    assert.doesNotMatch(r.text, /unbound variable/);
  }
});

test('a script that stops on an unbound variable does not report success', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-setup-crash-'));
  try {
    const script = join(dir, 'crash.sh');
    const source = readFileSync(SCRIPT, 'utf8');
    const broken = source.replace("\nSTEP=''\n", "\nSTEP=''\necho \"$NOT_SET_ANYWHERE\"\n");
    assert.notEqual(broken, source);
    writeFileSync(script, broken);
    const r = runScript(['--dry-run', 'all'], { script });
    assert.match(r.text, /unbound variable/);
    assert.notEqual(r.code, 0);
    assert.match(r.text, /stopped before its end/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a dry run without the values file writes no file either', () => {
  const r = runScript(['--dry-run', 'all'], { env: null });
  assert.equal(r.code, 0, r.text);
  assert.equal(r.envText, null);
  assert.deepEqual(r.changed, []);
});

test('the values step writes the file after a yes and keeps what is there', () => {
  const r = runScript(['values'], { env: 'SECURITY_TRUSTED_EXPORTERS=keep@x\n', input: yes });
  assert.equal(r.code, 0, r.text);
  assert.match(r.envText, /^SECURITY_TRUSTED_EXPORTERS=keep@x$/m);
  assert.match(r.envText, /^SECURITY_CANARY_BUCKET=bkaiser-org-[a-z0-9-]+$/m);
  assert.doesNotMatch(r.envText, /canary-|decoy|koeder/i);
  const other = runScript(['values'], { env: null, input: yes });
  assert.notEqual(other.envText, r.envText, 'another run, another name');
  assert.doesNotMatch(r.envText, /exports-/, 'no fixed word: the repository is public');
});

test('nothing changes without a yes, and the script stops there', () => {
  for (const input of ['', 'n\n', 'all\n']) {
    const r = runScript(['all'], { mode: 'writable', input });
    assert.notEqual(r.code, 0);
    assert.deepEqual(r.changed, [], JSON.stringify(input));
  }
});

test('all applies every step but never the retention lock', () => {
  const r = runScript(['all'], { mode: 'writable', input: yes + `${ARCHIVE}\n` });
  assert.equal(r.code, 0, r.text);
  assert.equal(r.changed.some(isLock), false);
  assert.match(r.text, /lock-archive/);
  const at = (needle) => r.changed.findIndex((a) => a.join(' ').includes(needle));
  assert.ok(at('--add-exclusion') >= 0 && at('--add-exclusion') < at('projects set-iam-policy'), 'the exclusion comes before the logs it filters');
  assert.deepEqual(r.state.applied.bindings, POLICY.bindings);
  assert.equal(r.state.applied.etag, POLICY.etag);
  assert.equal(r.state.sinks['security-audit-sink'].filter, auditSinkFilter(CTX));
  for (const a of r.changed.filter((x) => x.join(' ').startsWith('projects add-iam-policy-binding'))) assert.ok(a.includes('--condition=None'));
});

test('a second run finds everything done', () => {
  const writer = 'serviceAccount:w@gcp-sa-logging.iam.gserviceaccount.com';
  const merged = mergeAuditConfigs(EMPTY.policy).policy;
  merged.bindings = [...merged.bindings, ...['roles/logging.privateLogViewer', 'roles/firebaserules.viewer'].map((role) => ({ role, members: [`serviceAccount:${SA}`] }))];
  const state = {
    policy: merged, topic: { name: 't' }, topicPolicy: { bindings: [{ role: 'roles/pubsub.publisher', members: [writer] }] },
    sinks: {
      _Default: { exclusions: [{ name: 'security-storage-reads', filter: storageReadsExclusion(CTX) }] },
      'security-audit-sink': { destination: `pubsub.googleapis.com/projects/${PROJECT}/topics/security-audit`, filter: auditSinkFilter(CTX), writerIdentity: writer },
      'security-archive-sink': { destination: `storage.googleapis.com/${ARCHIVE}`, filter: archiveFilter(CTX), writerIdentity: writer },
    },
    buckets: { [`gs://${CANARY}`]: archiveBucket(), [`gs://${ARCHIVE}`]: archiveBucket() },
    bucketPolicies: { [`gs://${CANARY}`]: { bindings: [{ role: 'roles/storage.legacyObjectReader', members: [`serviceAccount:${SA}`] }] }, [`gs://${ARCHIVE}`]: { bindings: [{ role: 'roles/storage.objectCreator', members: [writer] }] } },
  };
  const r = runScript(['all'], { state, mode: 'writable' });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.changed, []);
  assert.deepEqual(r.windows, [], 'no change, no window');
  assert.equal(r.all.some((a) => a.join(' ').startsWith('storage objects')), false, 'a look into the canary bucket would raise W9');
});

test('a switched-off or changed exclusion is corrected; gcloud reads every value after «disabled=» as true, so it stays empty', () => {
  for (const x of [{ filter: storageReadsExclusion(CTX), disabled: true }, { filter: 'old' }]) {
    const state = { ...EMPTY, sinks: { _Default: { exclusions: [{ name: 'security-storage-reads', ...x }] } } };
    const r = runScript(['data-access'], { state, mode: 'writable', input: yes });
    assert.equal(r.code, 0, r.text);
    const arg = r.changed[0].find((a) => a.startsWith('--update-exclusion='));
    assert.match(arg, /^--update-exclusion=name=security-storage-reads,filter=.*,disabled=$/);
  }
});

test('a read that fails for another reason than "not found" stops the script', () => {
  const r = runScript(['audit-sink'], { state: { ...EMPTY, broken: 'pubsub topics describe' }, mode: 'writable', input: yes });
  assert.notEqual(r.code, 0);
  assert.deepEqual(r.changed, []);
  assert.match(r.text, /PERMISSION_DENIED/);
});

test('a failing change stops the script', () => {
  const r = runScript(['all'], { mode: 'readonly', input: yes });
  assert.notEqual(r.code, 0);
  assert.equal(r.changed.length, 1);
  assert.deepEqual(r.windows, ['open maintenance', 'close maintenance'], 'the window is closed after an error too');
});

test('every change runs inside the maintenance window of this script, which it closes at the end', () => {
  const r = runScript(['all'], { mode: 'writable', input: yes });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.changed.length > 8);
  assert.deepEqual(r.order, [...r.changed.flatMap(() => ['window open', 'change']), 'window close']);
  assert.equal(new Set(r.ids).size, 1, 'opened and closed under one id of its own');
  assert.match(r.ids[0], /^setup-\d+-\d+$/);
});

test('without a window nothing is changed; a no opens none; the retention lock has one too', () => {
  const refused = runScript(['roles'], { mode: 'writable', input: yes, failWindow: 'open' });
  assert.notEqual(refused.code, 0);
  assert.deepEqual(refused.changed, []);
  assert.deepEqual(runScript(['roles'], { mode: 'writable', input: 'n\n' }).windows, []);
  const notClosed = runScript(['roles'], { mode: 'writable', input: yes, failWindow: 'close' });
  assert.equal(notClosed.code, 0);
  assert.match(notClosed.text, /could not be closed/);
  const state = { ...EMPTY, buckets: { [`gs://${ARCHIVE}`]: archiveBucket() }, objects: files(3) };
  assert.deepEqual(runScript(['lock-archive'], { state, mode: 'writable', input: `${ARCHIVE}\n` }).order, ['window open', 'change', 'window close']);
});

test('the heartbeat object is made before the right to read it, and only that right is given', () => {
  const r = runScript(['canary-bucket'], { mode: 'writable', input: yes });
  assert.equal(r.code, 0, r.text);
  const calls = r.changed.map((a) => a.join(' '));
  assert.equal(calls.length, 3);
  assert.match(calls[1], new RegExp(`^storage cp \\S+/heartbeat gs://${CANARY}/heartbeat `));
  assert.match(calls[2], new RegExp(`^storage buckets add-iam-policy-binding gs://${CANARY} --member=serviceAccount:${SA} --role=roles/storage.legacyObjectReader `));
  const there = runScript(['canary-bucket'], { state: { ...EMPTY, buckets: { [`gs://${CANARY}`]: archiveBucket() } }, mode: 'writable', input: yes });
  assert.equal(there.changed.length, 2, 'a bucket from an earlier run gets the object too');
});

test('a failing git stops the script instead of choosing the folder of the worktree', () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-git-'));
  try {
    mkdirSync(join(dir, 'scripts'));
    for (const f of ['security-audit-setup.sh', 'security-audit-setup.logic.mjs']) copyFileSync(join(here, f), join(dir, 'scripts', f));
    const r = runScript(['values'], { script: join(dir, 'scripts/security-audit-setup.sh'), envFileGiven: false, input: yes });
    assert.notEqual(r.code, 0);
    assert.match(r.text, /Could not find out where/);
    assert.equal(existsSync(join(dir, 'apps')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the retention lock needs the typed bucket name; a yes or a flag never does it', () => {
  const state = { ...EMPTY, buckets: { [`gs://${ARCHIVE}`]: archiveBucket() }, objects: files(3) };
  for (const input of ['', 'y\n', 'yes\n', 'security-archive\n', `gs://${ARCHIVE}\n`, `y\n${ARCHIVE}\n`]) {
    const r = runScript(['lock-archive'], { state, mode: 'writable', input });
    assert.notEqual(r.code, 0, JSON.stringify(input));
    assert.deepEqual(r.changed, [], JSON.stringify(input));
  }
  for (const flag of ['--yes', '-y', '--force', '--quiet']) {
    const r = runScript([flag, 'lock-archive'], { state, mode: 'writable', input: `${ARCHIVE}\n` });
    assert.notEqual(r.code, 0);
    assert.deepEqual(r.changed, [], flag);
  }
  const r = runScript(['lock-archive'], { state, mode: 'writable', input: `${ARCHIVE}\n` });
  assert.equal(r.code, 0, r.text);
  assert.equal(r.changed.length, 1);
  assert.ok(isLock(r.changed[0]));
});

test('the lock is refused for a bucket with a wrong period or without one, and skipped when locked', () => {
  const run = (b) => runScript(['lock-archive'], { state: { ...EMPTY, buckets: b ? { [`gs://${ARCHIVE}`]: b } : {}, objects: files(3) }, mode: 'writable', input: `${ARCHIVE}\n` });
  for (const b of [null, archiveBucket({ retentionPeriod: '315360000' }), { ...archiveBucket(), retention_policy: undefined }]) {
    const r = run(b);
    assert.notEqual(r.code, 0);
    assert.deepEqual(r.changed, []);
  }
  const locked = run(archiveBucket({ isLocked: true }));
  assert.equal(locked.code, 0, locked.text);
  assert.deepEqual(locked.changed, []);
});

test('several steps, an unknown step or no step change nothing', () => {
  for (const args of [[], ['nope'], ['all', 'lock-archive'], ['--help']]) assert.deepEqual(runScript(args, { mode: 'writable', input: yes }).changed, [], args.join(' '));
});

// bash ignores «set -e» inside `if` and before `||`: a crashed check must not read as «fine»
test('a check that crashes stops the script before any change', () => {
  const writer = 'serviceAccount:w@gcp-sa-logging.iam.gserviceaccount.com';
  const there = {
    ...EMPTY, topic: { name: 't' }, objects: files(3),
    sinks: {
      _Default: { exclusions: [] },
      'security-audit-sink': { destination: 'x', filter: 'x', writerIdentity: writer }, 'security-archive-sink': { destination: 'x', filter: 'x', writerIdentity: writer },
    },
    buckets: { [`gs://${CANARY}`]: { location: 'US' }, [`gs://${ARCHIVE}`]: archiveBucket() },
  };
  const good = structuredClone(there);
  good.sinks['security-audit-sink'] = { destination: `pubsub.googleapis.com/projects/${PROJECT}/topics/security-audit`, filter: auditSinkFilter(CTX), writerIdentity: writer };
  for (const [step, command, state] of [
    ['canary-bucket', 'bucket-problems', there], ['archive', 'bucket-problems', there], ['lock-archive', 'bucket-problems', there],
    ['lock-archive', 'bucket-locked', there], ['lock-archive', 'archive-freshness', there], ['roles', 'has-binding', there],
    ['audit-sink', 'audit-filter', there], ['audit-sink', 'sink-state', there], ['audit-sink', 'field', good], ['audit-sink', 'has-binding', good],
    ['archive', 'archive-filter', there], ['archive', 'sink-state', there], ['archive', 'lifecycle', EMPTY],
    ['data-access', 'exclusion-filter', there], ['data-access', 'exclusion-state', there], ['data-access', 'merge-policy', { ...there, sinks: { _Default: { exclusions: [{ name: 'security-storage-reads', filter: storageReadsExclusion(CTX) }] } } }],
  ]) {
    const r = runScript([step], { state, mode: 'writable', input: step === 'lock-archive' ? `${ARCHIVE}\n` : yes, failLogic: command });
    const what = `${step} with a crash of ${command}`;
    assert.notEqual(r.code, 0, what);
    assert.deepEqual(r.changed, [], what);
    assert.match(r.text, new RegExp(`check «${command}» failed`), what);
  }
  const r = runScript(['values'], { env: '', input: yes, failLogic: 'suggest-bucket' });
  assert.notEqual(r.code, 0);
  assert.equal(r.envText, '');
});

test('the lock is refused while the archive is empty or its newest file is older than 2 days', () => {
  const run = (objects) => runScript(['lock-archive'], { state: { ...EMPTY, buckets: { [`gs://${ARCHIVE}`]: archiveBucket() }, objects }, mode: 'writable', input: `${ARCHIVE}\n` });
  for (const [objects, why] of [[{}, /empty/], [files(49, 200), /older than 2 days/], [{ [`gs://${ARCHIVE}/**`]: [{ name: 'f' }] }, /./]]) {
    const r = run(objects);
    assert.notEqual(r.code, 0, r.text);
    assert.deepEqual(r.changed, []);
    assert.match(r.text, why);
  }
  assert.equal(run(files(200, 47)).code, 0);
});

test("after a no to gcloud's own question the script says that nothing was locked", () => {
  const base = { ...EMPTY, buckets: { [`gs://${ARCHIVE}`]: archiveBucket() }, objects: files(3) };
  for (const extra of [{ declined: true }, { lockFails: true }]) { // gcloud exits 0 after a no
    const r = runScript(['lock-archive'], { state: { ...base, ...extra }, mode: 'writable', input: `${ARCHIVE}\n` });
    assert.notEqual(r.code, 0);
    assert.match(r.text, /Nothing was locked/);
    assert.doesNotMatch(r.text, /the retention is locked/);
  }
  const done = runScript(['lock-archive'], { state: base, mode: 'writable', input: `${ARCHIVE}\n` });
  assert.match(done.text, /the retention is locked/);
});
