// Pure parts of scripts/security-audit-setup.sh (spec 1.228, Plan E task 11): the log filters, the merge of the Data Access
// settings into the project policy, and the checks of what gcloud prints. The shell script calls this file as a command
// (bottom); nothing here talks to Google.
//
// AUDIT_METHODS is the one place that names the methods of the sink filter. The classifier
// (libs/security/event/util/src/lib/audit-entry.ts) decides what an entry means; the filter only has to let through what it
// reacts to. The test runs the classifier over every word of its own source and fails when the filter lacks a method.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

/** Longest filter of a sink: https://docs.cloud.google.com/logging/quotas */
export const MAX_FILTER_CHARS = 20_000;
/** The retention of the archive (spec 1.228 §7.1). */
export const ARCHIVE_DAYS = 365;
export const LOCATION = 'EUROPE-WEST6';

/** Last part of the method name, by service. The case does not matter; the service is for the reader, the filter takes a name from any. */
export const AUDIT_METHODS = {
  any: ['SetIamPolicy', 'SetIamPermissions'],
  firestore: ['ExportDocuments', 'BulkDeleteDocuments', 'DeleteBackup', 'DeleteBackupSchedule', 'DeleteDatabase', 'UpdateDatabase'],
  storage: ['UpdateBucket', 'DeleteBucket', 'LockBucketRetentionPolicy'],
  logging: ['DeleteSink', 'UpdateSink', 'DeleteBucket', 'UpdateBucket', 'UpdateBucketAsync', 'CreateExclusion', 'UpdateExclusion', 'DeleteExclusion', 'UpdateSettings'],
  identitytoolkit: ['SetAccountInfo', 'ResetPassword', 'DeleteAccount', 'BatchDeleteAccounts'],
  secretmanager: ['AccessSecretVersion', 'AddSecretVersion', 'CreateSecret', 'DeleteSecret', 'UpdateSecret', 'EnableSecretVersion', 'DisableSecretVersion', 'DestroySecretVersion'],
  // the way of the audit entries themselves: https://docs.cloud.google.com/pubsub/docs/audit-logging
  pubsub: ['DeleteTopic', 'UpdateTopic', 'DeleteSubscription', 'UpdateSubscription'],
  // https://firebase.google.com/support/guides/cloud-audit-logging/firebase-app-check
  firebaseappcheck: ['UpdateService', 'BatchUpdateServices'],
  firebaserules: ['CreateRelease', 'UpdateRelease', 'DeleteRelease'],
  functions: ['CreateFunction', 'UpdateFunction', 'DeleteFunction'],
  run: ['CreateService', 'UpdateService', 'ReplaceService', 'DeleteService'],
  iam: ['CreateServiceAccountKey', 'UploadServiceAccountKey', 'CreateServiceAccount'],
};
/** Cloud Storage writes short names (`storage.buckets.update`): too general to admit from any service. */
export const STORAGE_BUCKET_METHODS = ['update', 'patch', 'delete', 'lockRetentionPolicy'];
/** Reads of objects: only in the canary bucket, the sweep's heartbeat among them. */
export const STORAGE_READ_METHODS = ['storage[.]objects[.](get|list)', 'google[.]storage[.].*[.](ReadObject|GetObject|ListObjects)'];

/**
 * The Data Access logs to switch on. Identity Platform writes a changed password or address as DATA_WRITE
 * (https://docs.cloud.google.com/identity-platform/docs/audit-logging); its DATA_READ is every look-up of an account and stays off.
 * Firestore stays off: about 61 million reads a month.
 */
export const AUDIT_CONFIGS = [
  { service: 'identitytoolkit.googleapis.com', logType: 'DATA_WRITE' },
  { service: 'secretmanager.googleapis.com', logType: 'DATA_READ' },
  { service: 'storage.googleapis.com', logType: 'DATA_READ' },
];

/** Days after which the archive deletes a file: one more than the retention, which forbids it before. */
const DELETE_AFTER = ARCHIVE_DAYS + 1;
const LIFECYCLE = { rule: [{ action: { type: 'Delete' }, condition: { age: DELETE_AFTER } }] };
/** A log file arrives about every hour; an older newest file means that the sink does not write. */
const FRESH_DAYS = 2;

/** A made-up word that means nothing: the repository is public, so a fixed name would give the bucket or a decoy away. */
export function randomWord(syllables = 3) {
  const one = (from) => from[randomInt(from.length)];
  return Array.from({ length: syllables }, () => one('bdfgklmnprstvw') + one('aeiou')).join('') + one('lnrst');
}

// A value that ends up inside quotes in a filter must not be able to leave them.
const BUCKET = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/;
const ACCOUNT = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+[.]gserviceaccount[.]com$/;
function checked({ project, canaryBucket, runtimeSa }, needsAccount) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? '')) throw new Error(`not a project id: ${project}`);
  if (!BUCKET.test(canaryBucket ?? '')) throw new Error(`the canary bucket is missing or has no valid name: ${canaryBucket}`);
  if (needsAccount && !ACCOUNT.test(runtimeSa ?? '')) throw new Error(`the runtime service account of the functions is missing or not valid: ${runtimeSa}`);
}
const logName = (project, id) => `"projects/${project}/logs/${id.replace(/\//g, '%2F')}"`;
const fit = (filter) => {
  if (filter.length > MAX_FILTER_CHARS) throw new Error(`the filter has ${filter.length} characters, Google allows ${MAX_FILTER_CHARS}`);
  return filter;
};

/** The audit entries the function `securityAudit` gets. Only the two audit logs, so never a log line of our own functions. */
export function auditSinkFilter(ctx) {
  checked(ctx, true);
  const names = [...new Set(Object.values(AUDIT_METHODS).flat())].join('|');
  return fit([
    `logName=(${logName(ctx.project, 'cloudaudit.googleapis.com/activity')} OR ${logName(ctx.project, 'cloudaudit.googleapis.com/data_access')})`,
    'NOT (operation.last=true AND NOT operation.first=true)', // the end of a long operation; the classifier counts its start
    `(protoPayload.methodName=~"(?i)(^|[.])(${names})$"`
      + ` OR protoPayload.methodName=~"(?i)^(storage[.]buckets|google[.]storage[.].*)[.](${STORAGE_BUCKET_METHODS.join('|')})$"`
      + ` OR (protoPayload.methodName=~"(?i)^(${STORAGE_READ_METHODS.join('|')})$" AND resource.labels.bucket_name="${ctx.canaryBucket}"))`,
    `NOT (protoPayload.methodName=~"(?i)[.]AccessSecretVersion$" AND protoPayload.authenticationInfo.principalEmail="${ctx.runtimeSa}")`,
  ].join(' AND '));
}

/** What `_Default` (and the archive) leaves out: the Storage reads of every bucket but the canary bucket. */
export function storageReadsExclusion(ctx) {
  checked(ctx, false);
  return fit(`logName=${logName(ctx.project, 'cloudaudit.googleapis.com/data_access')} AND protoPayload.serviceName="storage.googleapis.com"`
    + ` AND NOT resource.labels.bucket_name="${ctx.canaryBucket}"`);
}

/** The raw evidence kept for a year: audit logs, the sign-in log of Identity Platform, requests and output of the functions. */
export function archiveFilter(ctx) {
  checked(ctx, false);
  const names = (ids) => ids.map((id) => logName(ctx.project, id)).join(' OR ');
  const always = ['activity', 'data_access', 'system_event', 'policy'].map((l) => `cloudaudit.googleapis.com/${l}`).concat('identitytoolkit.googleapis.com/requests');
  const functions = ['requests', 'stdout', 'stderr'].map((l) => `run.googleapis.com/${l}`).concat('cloudfunctions.googleapis.com/cloud-functions');
  return fit(`logName=(${names([...always, ...functions])}) AND NOT (${storageReadsExclusion(ctx)})`);
}

/** Adds the missing log types; keeps every binding, the etag, the version and every audit config that is there. */
export function mergeAuditConfigs(policy, wanted = AUDIT_CONFIGS) {
  if (!policy?.etag) throw new Error('the policy has no etag: without it a parallel change would be overwritten');
  if (!Array.isArray(policy.bindings) || policy.bindings.length === 0) throw new Error('the policy has no bindings: writing it would remove every access');
  const next = structuredClone(policy);
  next.auditConfigs ??= [];
  const added = [];
  for (const { service, logType } of wanted) {
    let config = next.auditConfigs.find((c) => c.service === service);
    if (!config) next.auditConfigs.push(config = { service, auditLogConfigs: [] });
    config.auditLogConfigs ??= [];
    if (config.auditLogConfigs.some((c) => c.logType === logType)) continue;
    config.auditLogConfigs.push({ logType });
    added.push(`${service}: ${logType}`);
  }
  return { policy: next, added };
}

/** Guard before the policy is written: nothing but the audit configs differs. */
export function unchangedBesidesAudit(before, after) {
  const rest = (p) => ({ ...p, auditConfigs: undefined });
  return isDeepStrictEqual(rest(before), rest(after));
}

/** An unconditional binding of the role to the member. */
export const hasBinding = (policy, role, member) =>
  (policy?.bindings ?? []).some((b) => b.role === role && !b.condition && (b.members ?? []).includes(member));

export const sameFilter = (a, b) => (a ?? '').replace(/\s+/g, ' ').trim() === (b ?? '').replace(/\s+/g, ' ').trim();

export function exclusionState(sink, name, filter) {
  const x = (sink?.exclusions ?? []).find((e) => e.name === name);
  if (!x) return 'absent';
  return sameFilter(x.filter, filter) && x.disabled !== true ? 'same' : 'differs';
}

/** What is wrong with an existing bucket; the script reports it and stops, it never changes a bucket that is there. */
export function bucketProblems(bucket, kind) {
  const out = [];
  if ((bucket.location ?? '').toUpperCase() !== LOCATION) out.push(`it is in ${bucket.location}, not in ${LOCATION}`);
  if (bucket.public_access_prevention !== 'enforced') out.push('public access is not prevented');
  if (bucket.uniform_bucket_level_access !== true) out.push('uniform bucket-level access is off');
  if (kind === 'archive') {
    if (bucket.default_storage_class !== 'ARCHIVE') out.push(`its storage class is ${bucket.default_storage_class}, not ARCHIVE`);
    const seconds = Number(bucket.retention_policy?.retentionPeriod ?? 0);
    if (seconds !== ARCHIVE_DAYS * 86_400) out.push(`its retention period is ${seconds / 86_400} days, not ${ARCHIVE_DAYS}`);
    if (!isDeepStrictEqual(bucket.lifecycle_config?.rule, LIFECYCLE.rule)) out.push(`it does not have exactly one lifecycle rule that deletes files after ${DELETE_AFTER} days`);
  }
  return out;
}

/** Why the archive is not proven to work yet, or ''. `files` as `gcloud storage objects list` prints them. */
export function archiveFreshness(files, now = Date.now()) {
  if (files.length === 0) return 'the bucket is empty: the log sink has not written a file yet';
  const newest = Math.max(...files.map((f) => Date.parse(f.creation_time)));
  if (Number.isNaN(newest)) throw new Error('a file in the bucket has no readable creation time');
  return now - newest > FRESH_DAYS * 86_400_000 ? `the newest file is older than ${FRESH_DAYS} days: the log sink does not write any more` : '';
}

// ---- called by the shell script ------------------------------------------------------------------------------------
function main([cmd, ...args]) {
  const json = (f) => JSON.parse(readFileSync(f, 'utf8') || '{}');
  const ctx = { project: process.env.PROJECT, canaryBucket: process.env.CANARY_BUCKET, runtimeSa: process.env.RUNTIME_SA };
  switch (cmd) {
    case 'audit-filter': return console.log(auditSinkFilter(ctx));
    case 'exclusion-filter': return console.log(storageReadsExclusion(ctx));
    case 'archive-filter': return console.log(archiveFilter(ctx));
    case 'suggest-bucket': return console.log(`${ctx.project}-${randomWord()}`);
    case 'exclusion-state': return console.log(exclusionState(json(args[0]), args[1], storageReadsExclusion(ctx)));
    case 'sink-state': { // <sink.json> <destination> <audit|archive>
      const sink = json(args[0]);
      const filter = args[2] === 'audit' ? auditSinkFilter(ctx) : archiveFilter(ctx);
      if (sink.destination !== args[1]) return console.log('foreign');
      return console.log(sameFilter(sink.filter, filter) && sink.disabled !== true ? 'same' : 'differs');
    }
    case 'has-binding': return console.log(hasBinding(json(args[0]), args[1], args[2]) ? 'yes' : 'no');
    case 'field': return console.log(json(args[0])[args[1]] ?? '');
    case 'bucket-problems': return bucketProblems(json(args[0]), args[1]).forEach((p) => console.log(p));
    case 'bucket-locked': return console.log(json(args[0]).retention_policy?.isLocked === true ? 'yes' : 'no');
    case 'archive-freshness': return console.log(archiveFreshness(json(args[0])));
    case 'lifecycle': return writeFileSync(args[0], JSON.stringify(LIFECYCLE));
    case 'merge-policy': { // <in.json> <out.json>: writes the new policy and prints one line per addition
      const before = json(args[0]);
      const { policy, added } = mergeAuditConfigs(before);
      if (!unchangedBesidesAudit(before, policy)) throw new Error('the merge changed more than the audit configs');
      writeFileSync(args[1], JSON.stringify(policy, null, 2));
      return added.forEach((a) => console.log(a));
    }
    default: throw new Error(`unknown command: ${cmd}`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(`✖ ${e.message}`); process.exit(1); }
}
