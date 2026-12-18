// The real-time audit path (spec 1.228, Plan E): a log sink sends Cloud Audit Log entries to the topic
// `security-audit`; `classifyAuditEntry` turns one into a finding of W1, W4-W6, W9 (type `ransomware`), of C1-C3
// (type `infraChange`) or into a client-side password / email change (recordCredentialChange).
//
// - Never throws and never retries: an unreadable or irrelevant entry is logged (method and code only) and
//   acknowledged. No principal, resource or message text reaches the log; they go into event and activity fields.
// - Once per entry: the activity id `audit_<hash16(insertId)>` is created before anything is raised, so a
//   redelivered message records and raises nothing.
// - Inside a deploy or maintenance window (asked with the time of the act) a C finding is an activity only, and a
//   W finding raises without the automatic lock.
// - Our own service account: SECURITY_RUNTIME_SA, else the identity of this function from the metadata server.
//   While it is unknown our own work cannot be told apart: nothing may lock, and secret and credential findings
//   are only logged.
//
// The settings are plain environment variables, not params: `firebase deploy` prompts for every param without a
// value in a dotenv file, even for one with a default (see auth/login-with-login-id.ts).
// - SECURITY_RUNTIME_SA: overrides the own service account.
// - SECURITY_TRUSTED_EXPORTERS: comma-separated principals that may export Firestore. Empty: every export raises.
// - SECURITY_CANARY_BUCKET: the bucket of the decoy object. Empty: W9 never fires here.
import { isIP } from 'node:net';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { classifyAuditEntry, INFRA_RULE_SCORES, RANSOMWARE_RULE_SCORES } from '@okr/security-event-util';
import type { AuditFinding, InfraRuleId, RansomwareRuleId } from '@okr/security-event-util';
import { SecurityActivityCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { withinBudget } from './activity-check';
import { tenantOf } from './admin-action';
import { hash16 } from './counters';
import { recordCredentialChange } from './credential-change';
import { openWindowAt } from './deploy-window';
import { AUDIT_BUDGET_MS } from './limits';
import { raiseAndNotify } from './raise-and-notify';

const CF_NAME = 'securityAudit';
const METADATA_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email';
const METADATA_MS = 1000;
/** a server path records its own change within seconds of the act */
const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
const DUPLICATE_LIMIT = 20;
const MAX_TEXT = 512;

/** The part of the Pub/Sub event that is read; `json` throws when the data is no JSON. */
export interface AuditMessageEvent { data: { message: { messageId: string; json: unknown } } }

/** What the entry says about the act beyond the finding. */
interface Act { id: string; at: Date; ip: string; userAgent: string }

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const clip = (v: string): string => v.slice(0, MAX_TEXT);
const isServiceAccount = (email: string): boolean => email.toLowerCase().endsWith('gserviceaccount.com');
const isInfraRule = (rule: InfraRuleId | RansomwareRuleId): rule is InfraRuleId => rule in INFRA_RULE_SCORES;

let runtimeAccount: string | undefined;

/** Forgets the cached identity (tests). */
export function resetRuntimeAccount(): void {
  runtimeAccount = undefined;
}

/** Our own service account; '' when unknown (asked again with the next entry). Never throws. */
async function runtimeAccountOf(): Promise<string> {
  const override = (process.env['SECURITY_RUNTIME_SA'] ?? '').trim();
  if (override) return override;
  if (runtimeAccount) return runtimeAccount;
  try {
    const res = await fetch(METADATA_URL, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(METADATA_MS) });
    const email = res.ok ? (await res.text()).trim() : '';
    if (/^[^\s@<>]+@[^\s@<>]+$/.test(email)) runtimeAccount = email;
    else logger.warn(`${CF_NAME}: own service account unknown (${res.status})`);
  } catch (error) {
    logger.warn(`${CF_NAME}: own service account unknown (${safeErrorCode(error)})`);
  }
  return runtimeAccount ?? '';
}

function actOf(entry: Obj, messageId: string): Act {
  const ms = Date.parse(str(entry['timestamp']));
  const meta = obj(obj(entry['protoPayload'])['requestMetadata']);
  const ip = str(meta['callerIp']);
  return {
    id: `audit_${hash16(str(entry['insertId']) || messageId)}`,
    at: Number.isNaN(ms) ? new Date() : new Date(ms),
    ip: isIP(ip) ? ip : '', // also `private` or `gce-internal-ip`
    userAgent: clip(str(meta['callerSuppliedUserAgent'])),
  };
}

/** W and C findings: one activity, and (except a C finding inside a window) one event. */
async function recordFinding(f: AuditFinding, rule: InfraRuleId | RansomwareRuleId, act: Act, ownKnown: boolean): Promise<void> {
  const infra = isInfraRule(rule);
  const type = infra ? 'infraChange' : 'ransomware';
  const window = await openWindowAt(act.at);
  const details: Record<string, string> = {
    signal: rule, ...f.details, method: clip(f.method), principal: clip(f.principal), resource: clip(f.resource), ...(window ? { window } : {}),
  };
  const who = { loginName: clip(f.principal), ip: act.ip, userAgent: act.userAgent };
  const activityKey = await recordActivity(
    { type, tenants: [], at: act.at.toISOString(), functionName: CF_NAME, target: clip(f.resource), ...who, details }, act.id);
  if (!activityKey || (infra && window)) return;
  await raiseAndNotify({
    type,
    tenants: [],
    subject: f.resource || f.principal || f.method, // raiseEvent hashes it: the event has no uid
    rules: [rule],
    score: infra ? INFRA_RULE_SCORES[rule] : RANSOMWARE_RULE_SCORES[rule],
    activityKey,
    at: act.at,
    fields: { ...who, details },
  }, { autoLock: !infra && !window && ownKnown });
}

/** The uid behind a principal email: '' when there is no such login, undefined when the lookup failed. */
async function uidOfPrincipal(principal: string): Promise<string | undefined> {
  if (!principal || isServiceAccount(principal)) return '';
  try {
    return (await getAuth().getUserByEmail(principal)).uid;
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === 'auth/user-not-found') return '';
    logger.warn(`${CF_NAME}: looking up the principal failed (${safeErrorCode(error)})`);
    return undefined;
  }
}

/** The key of a `credentialChange` activity a server path wrote for the same change; '' when there is none or the read fails. */
async function serverRecordOf(uid: string, kinds: readonly string[], at: Date): Promise<string> {
  try {
    const snap = await getFirestore().collection(SecurityActivityCollection)
      .where('uid', '==', uid).where('type', '==', 'credentialChange')
      .where('at', '>=', new Date(at.getTime() - DUPLICATE_WINDOW_MS).toISOString())
      .orderBy('at', 'desc').limit(DUPLICATE_LIMIT).get();
    const until = new Date(at.getTime() + DUPLICATE_WINDOW_MS).toISOString();
    return snap.docs.find((d) => d.get('functionName') !== CF_NAME && str(d.get('at')) <= until
      && kinds.includes(str(obj(d.get('details'))['kind'])))?.id ?? '';
  } catch (error) {
    logger.warn(`${CF_NAME}: looking for a server record failed (${safeErrorCode(error)})`);
    return '';
  }
}

async function recordAccountChange(f: AuditFinding, act: Act): Promise<void> {
  const kinds = (f.details['kind'] ?? '').split(',');
  const kind = kinds.includes('email') ? 'email' : 'password';
  const principalUid = await uidOfPrincipal(f.principal);
  const uid = f.details['uid'] || principalUid || '';
  const base = {
    type: 'credentialChange', at: act.at.toISOString(), functionName: CF_NAME,
    details: { kind, source: 'audit', ...(f.principal ? { principal: clip(f.principal) } : {}) },
  };
  if (!uid) { // nobody to judge it against: evidence only
    await recordActivity({ ...base, tenants: [], ip: act.ip, userAgent: act.userAgent }, act.id);
    return;
  }
  const tenantId = await tenantOf(uid);
  // only a service account acts for a server path; a person's change is never taken for a duplicate
  const duplicateOf = isServiceAccount(f.principal) ? await serverRecordOf(uid, kinds, act.at) : '';
  if (duplicateOf) {
    await recordActivity({ ...base, tenants: tenantId ? [tenantId] : [], uid, details: { ...base.details, duplicateOf } }, act.id);
    return;
  }
  // after an email change the owner's principal is the old address, which no login has any more
  const own = !f.principal || principalUid === uid || (principalUid === '' && kind === 'email' && !isServiceAccount(f.principal));
  await recordCredentialChange({
    uid, tenantId, kind, byUid: own ? uid : principalUid || f.principal, ip: act.ip, userAgent: act.userAgent,
    functionName: CF_NAME, source: 'audit', id: act.id, at: act.at,
  });
}

async function runAudit(event: AuditMessageEvent): Promise<void> {
  const { json, messageId } = event.data.message;
  const entry = obj(json);
  const method = clip(str(obj(entry['protoPayload'])['methodName']));
  if (!method) {
    logger.warn(`${CF_NAME}: unreadable entry (no-method)`);
    return;
  }
  const runtimeSa = await runtimeAccountOf();
  let failed = false;
  const finding = classifyAuditEntry(entry, {
    runtimeSa,
    trustedExporters: (process.env['SECURITY_TRUSTED_EXPORTERS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    canaryBucket: (process.env['SECURITY_CANARY_BUCKET'] ?? '').trim(),
    projectId: process.env['GCLOUD_PROJECT'] ?? '',
    onError: (error) => {
      failed = true;
      logger.error(`${CF_NAME}: classifying ${method} failed (${safeErrorCode(error)})`);
    },
  });
  if (!finding) {
    if (!failed) logger.info(`${CF_NAME}: ${method} ignored`);
    return;
  }
  const { rule } = finding;
  if (!runtimeSa && (rule === 'secretChange' || rule === 'credentialChange')) {
    logger.warn(`${CF_NAME}: ${rule} of ${method} not judged (own-account-unknown)`);
    return;
  }
  const act = actOf(entry, messageId);
  if (rule === 'credentialChange') await recordAccountChange(finding, act);
  else await recordFinding(finding, rule, act, !!runtimeSa);
}

/** Judges one message. Resolves within AUDIT_BUDGET_MS and never throws. */
export async function handleAuditMessage(event: AuditMessageEvent): Promise<void> {
  const work = runAudit(event).then(
    () => true,
    (error: unknown) => { logger.error(`${CF_NAME}: failed (${safeErrorCode(error)})`); return true; },
  );
  if (await withinBudget(work, AUDIT_BUDGET_MS) === undefined) logger.error(`${CF_NAME}: not done within ${AUDIT_BUDGET_MS} ms`);
}

export const securityAudit = onMessagePublished(
  { topic: 'security-audit', region: 'europe-west6', retry: false },
  (event) => handleAuditMessage(event),
);
