import type { InfraRuleId, RansomwareRuleId } from './ransomware-rules';

/**
 * Spec 1.228 plan E: maps one Cloud Audit Log `LogEntry` (as the log sink delivers it) to a finding of rules
 * W1, W4, W5, W6, W9, C1-C3 or to a client-side credential change. Pure and total: it never throws, whatever it gets.
 *
 * Method names carry a service prefix and a version (`google.firestore.admin.v1.FirestoreAdmin.ExportDocuments`)
 * or are bare (`SetIamPolicy`, `storage.buckets.update`), so everything matches on the last dot segment plus the service.
 */

export type AuditRuleId = RansomwareRuleId | InfraRuleId | 'credentialChange';

export interface AuditFinding {
  rule: AuditRuleId;
  method: string; // as logged
  principal: string; // principalEmail, '' when the call carried none (an end user with an API key)
  resource: string; // protoPayload.resourceName
  /** Strings only. May hold a principal email or a uid: store it in event and activity fields, never in a doc id or a log line. */
  details: Record<string, string>;
}

export interface AuditContext {
  /** The functions' runtime service account: its own calls are skipped where they are our own work. */
  runtimeSa: string;
  /** Principals allowed to export Firestore (the weekly backup of §8b), `SECURITY_TRUSTED_EXPORTERS`. */
  trustedExporters: string[];
  /** The separate bucket the setup script created for the decoy; any read there by a non-runtime principal is W9. Empty: the rule never fires. */
  canaryBucket: string;
  projectId: string;
  /** Called with the error when the classifier itself failed (an irrelevant entry reports nothing); it never throws out of `classifyAuditEntry`. */
  onError?: (err: unknown) => void;
}

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

const norm = (s: string) => s.replace(/_/g, '').toLowerCase();
const clip = (s: string) => (s.length > 200 ? s.slice(0, 200) : s);
const sameId = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Every value stored under a key (case and underscore insensitive) anywhere in `v`, depth-limited. */
function findKey(v: unknown, key: string, depth = 0, out: unknown[] = []): unknown[] {
  if (depth > 6) return out;
  const o = obj(v);
  if (o) {
    for (const [k, val] of Object.entries(o)) {
      if (norm(k) === key) out.push(val);
      findKey(val, key, depth + 1, out);
    }
  } else if (Array.isArray(v)) {
    for (const item of v) findKey(item, key, depth + 1, out);
  }
  return out;
}

/** Field mask paths from `updateMask` as `{paths: []}`, a `a,b` string or an array; normalised. */
function maskPaths(...sources: unknown[]): string[] {
  const out: string[] = [];
  for (const src of sources) {
    for (const key of ['updatemask', 'fieldmask', 'fields']) {
      for (const m of findKey(src, key)) {
        const mo = obj(m);
        const raw: unknown[] = mo ? arr(mo['paths']) : Array.isArray(m) ? m : typeof m === 'string' ? m.split(',') : [];
        for (const p of raw) if (typeof p === 'string') out.push(norm(p));
      }
    }
  }
  return out;
}

const maskHas = (mask: string[], name: string) => mask.some((p) => p === name || p.endsWith('.' + name));

interface BindingDelta { action: string; role: string; member: string }

/** IAM policy deltas, from the legacy `serviceData.policyDelta` or from `metadata.policyDelta`. */
function policyDelta(pp: Obj): { bindings: BindingDelta[]; auditConfigs: number; hasDelta: boolean } {
  const bindings: BindingDelta[] = [];
  let auditConfigs = 0;
  let hasDelta = false;
  for (const src of [obj(pp['serviceData']), obj(pp['metadata'])]) {
    const delta = obj(src?.['policyDelta']);
    if (!delta) continue;
    hasDelta = true;
    for (const b of arr(delta['bindingDeltas'])) {
      const bo = obj(b);
      if (bo) bindings.push({ action: str(bo['action']).toUpperCase(), role: str(bo['role']), member: str(bo['member']) });
    }
    auditConfigs += arr(delta['auditConfigDeltas']).length;
  }
  return { bindings, auditConfigs, hasDelta };
}

const PUBLIC_MEMBERS = new Set(['allusers', 'allauthenticatedusers']);
const INVOKER_ROLES = new Set(['roles/run.invoker', 'roles/cloudfunctions.invoker']);
/** Google-managed service agents: `service-<number>@gcp-sa-*` and the older robot accounts, `<number>@cloudservices`. */
const GOOGLE_AGENT_DOMAINS = [
  'compute-system', 'serverless-robot-prod', 'gcf-admin-robot', 'container-engine-robot', 'firebase-rules', 'containerregistry',
  'gcp-gae-service', 'gae-api-prod', 'container-analysis', 'cloud-redis', 'cloud-memcache-sa', 'cloud-filer', 'dlp-api',
  'dataflow-service-producer-prod', 'dataproc-accounts', 'cloudcomposer-accounts', 'cloud-ml', 'remotebuildexecution', 'gs-project-accounts',
  'service-networking', 'service-consumer-management', 'cloud-tpu', 'storage-transfer-service', 'security-center-api', 'bigquery-encryption',
  'gcp-ri-aiplatform', 'gcp-ri-contactcenterinsights', 'gcp-ri-identitypool',
];
/**
 * Google-managed service agents. Listed one by one: a project id is attacker-chosen, so a wildcard on the domain would not be safe
 * (`gcp-sa-*` is safe because `gcp-sa-` is reserved by Google).
 */
const GOOGLE_AGENT = new RegExp(
  `^serviceaccount:(?:service-(\\d+)@(?:gcp-sa-[a-z0-9-]+|${GOOGLE_AGENT_DOMAINS.join('|')})\\.iam\\.gserviceaccount\\.com|(\\d+)@(?:cloudservices|cloudbuild)\\.gserviceaccount\\.com)$`, 'i');
/** Predefined roles named `...serviceAgent` (any prefix before it); never a custom role of a project or an organisation, which has no `roles/` start. */
const SERVICE_AGENT_ROLE = /^roles\/[a-z0-9_.-]+serviceagent$/i;
/** Predefined system roles Google grants its own agents; exact matches only. */
const AGENT_SYSTEM_ROLES = new Set(['roles/firebaserules.system', 'roles/cloudbuild.builds.builder', 'roles/config.agent']);

/** Owner, editor, `roles/iam.*` and any role with `owner` or `admin` in its name (`storage.objectAdmin`, `storage.legacyBucketOwner`). */
function privilegedRole(role: string): boolean {
  const r = role.toLowerCase();
  return r === 'roles/editor' || r.startsWith('roles/iam.') || /owner|admin/.test(r);
}

/** Our project number, when the runtime account is a default compute account (`<number>-compute@developer.gserviceaccount.com`). */
const projectNumberOf = (runtimeSa: string): string => /^(\d+)-compute@developer\.gserviceaccount\.com$/i.exec((runtimeSa ?? '').trim())?.[1] ?? '';

/** A Google-managed agent; when our project number is known, an agent of another project is foreign. */
function isGoogleAgent(member: string, projectNumber: string): boolean {
  const m = GOOGLE_AGENT.exec(member);
  if (!m) return false;
  const number = m[1] ?? m[2];
  return !projectNumber || number === projectNumber;
}

const agentRole = (role: string) => !privilegedRole(role) && (SERVICE_AGENT_ROLE.test(role) || AGENT_SYSTEM_ROLES.has(role.toLowerCase()));

/** A service account of this project: its own `iam.gserviceaccount.com` domain, the App Engine default, or the functions' runtime account (the default compute account of this project). */
function isOwnServiceAccount(member: string, projectId: string, runtimeSa: string): boolean {
  const m = member.toLowerCase();
  if (!m.startsWith('serviceaccount:')) return false;
  const p = (projectId ?? '').toLowerCase();
  const runtime = (runtimeSa ?? '').trim().toLowerCase();
  return (!!p && (m.endsWith(`@${p}.iam.gserviceaccount.com`) || m === `serviceaccount:${p}@appspot.gserviceaccount.com`)) ||
    (!!runtime && m === `serviceaccount:${runtime}`);
}

/** A binding added to a single resource (bucket, secret, function, Run service) that is not our own deploy or a Google agent. */
function resourceBindingHit(b: BindingDelta, runOrFunction: boolean, projectId: string, runtimeSa: string): boolean {
  const role = b.role.toLowerCase();
  if (runOrFunction && INVOKER_ROLES.has(role)) return false; // what a normal function deploy grants
  if (privilegedRole(role)) return true;
  const member = b.member.toLowerCase();
  if (PUBLIC_MEMBERS.has(member)) return true;
  const type = member.split(':')[0];
  if (type === 'serviceaccount') return !(isGoogleAgent(b.member, projectNumberOf(runtimeSa)) || isOwnServiceAccount(b.member, projectId, runtimeSa));
  return type !== 'deleted';
}

function baseDetails(entry: Obj, pp: Obj): Record<string, string> {
  const d: Record<string, string> = {};
  const insertId = str(entry['insertId']);
  if (insertId) d['insertId'] = insertId;
  const opId = str(obj(entry['operation'])?.['id']);
  if (opId) d['operationId'] = opId;
  const svc = str(pp['serviceName']);
  if (svc) d['service'] = svc;
  return d;
}

function classifyIam(pp: Obj, resource: string, svc: string, method: string, projectId: string, runtimeSa: string): { rule: 'iamChange' | 'recoveryTampering'; details: Record<string, string> } | null {
  const delta = policyDelta(pp);
  const added = delta.bindings.filter((b) => b.action === 'ADD');
  const projectLevel = svc.startsWith('cloudresourcemanager') || /^projects\/[^/]+$/.test(resource);
  const accountLevel = svc.startsWith('iam.googleapis') || /\/serviceaccounts\//i.test(resource);
  const binding = (b: BindingDelta, scope: string) => ({ kind: 'binding', scope, role: clip(b.role), member: clip(b.member) });

  let found: Record<string, string> | null = null;
  if (projectLevel || accountLevel) {
    const scope = projectLevel ? 'project' : 'serviceAccount';
    if (!delta.hasDelta) found = { kind: 'binding', scope, delta: 'unknown' };
    else {
      // a Google service agent with a serviceAgent role is what enabling an API grants
      const hits = added.filter((b) => !(agentRole(b.role) && isGoogleAgent(b.member, projectNumberOf(runtimeSa))));
      const hit = hits.find((b) => privilegedRole(b.role)) ?? hits[0];
      if (hit) found = binding(hit, scope);
    }
  } else {
    const runOrFunction = /^(run|cloudfunctions)\.googleapis/.test(svc) || /\.(run|functions)\./i.test(method);
    const hits = added.filter((b) => resourceBindingHit(b, runOrFunction, projectId, runtimeSa));
    const hit = hits.find((b) => privilegedRole(b.role)) ?? hits[0];
    if (hit) found = binding(hit, 'resource');
    else if (!delta.hasDelta && (svc.startsWith('storage.googleapis') || svc.startsWith('secretmanager') || /\/(buckets|secrets)\//.test(resource + '/'))) {
      found = { kind: 'binding', scope: 'resource', delta: 'unknown' };
    }
  }
  if (delta.auditConfigs > 0) {
    // only W5 can lock the project: a call that adds a binding and edits the audit config is W5
    return found
      ? { rule: 'iamChange', details: { ...found, alsoAuditConfig: 'true' } }
      : { rule: 'recoveryTampering', details: { kind: 'auditConfig', changes: String(delta.auditConfigs) } };
  }
  return found ? { rule: 'iamChange', details: found } : null;
}

function firestoreDatabaseWeakened(pp: Obj): boolean {
  const req = obj(pp['request']);
  const db = obj(req?.['database']) ?? req;
  const mask = maskPaths(req);
  const pitr = str(findKey(db, 'pointintimerecoveryenablement')[0]).toUpperCase();
  const prot = str(findKey(db, 'deleteprotectionstate')[0]).toUpperCase();
  if (pitr.includes('DISABLED') || prot.includes('DISABLED')) return true;
  return (maskHas(mask, 'pointintimerecoveryenablement') && !pitr) || (maskHas(mask, 'deleteprotectionstate') && !prot);
}

/** The request fields that say what changed, ignoring identifiers; empty when the log shows nothing. */
function requestBodyKeys(pp: Obj): string[] {
  const req = obj(pp['request']);
  const body = obj(req?.['bucket']) ?? obj(req?.['sink']) ?? req;
  return Object.keys(body ?? {}).filter((k) => !['@type', 'bucket', 'sink', 'name', 'id', 'bucketid', 'updatemask', 'predefinedacl', 'parent', 'sinkname', 'uniquewriteridentity'].includes(norm(k)));
}

/**
 * Retention, soft delete, versioning and lifecycle are the bucket settings that protect the data from a wipe. A soft-delete or
 * retention value that is set or changed counts: the audit entry carries no previous value, so a longer one cannot be proven.
 */
function bucketWeakened(pp: Obj): { weakened: boolean; detail: string } {
  const sources = [pp['request'], pp['metadata'], pp['serviceData']];
  const mask = maskPaths(...sources);
  const found = (name: string) => sources.flatMap((s) => findKey(s, name));
  const touched = (name: string) => found(name).length > 0 || maskHas(mask, name);
  const versioning = found('versioning');
  if (versioning.some((v) => obj(v)?.['enabled'] === false) || (maskHas(mask, 'versioning') && versioning.length === 0)) return { weakened: true, detail: 'versioning' };
  if (touched('softdeletepolicy')) return { weakened: true, detail: 'softDelete' };
  if (touched('retentionpolicy')) return { weakened: true, detail: 'retention' };
  if (touched('lifecycle')) return { weakened: true, detail: 'lifecycle' };
  // the log shows nothing of what changed (Cloud Storage often omits the request body): judge conservatively
  return requestBodyKeys(pp).length === 0 && mask.length === 0 ? { weakened: true, detail: 'unknown' } : { weakened: false, detail: '' };
}

/** A sink that is disabled, or whose filter, exclusions, scope or destination changed, or whose change is not readable. */
function sinkChanged(pp: Obj): boolean {
  const req = obj(pp['request']);
  const sink = obj(req?.['sink']);
  const mask = maskPaths(req);
  if (sink?.['disabled'] === true) return true;
  if (maskHas(mask, 'disabled') && sink?.['disabled'] !== false) return true;
  if (['filter', 'exclusions', 'includechildren', 'destination'].some((k) => findKey(req, k).length > 0 || maskHas(mask, k))) return true;
  return requestBodyKeys(pp).length === 0 && mask.length === 0;
}

/** A Cloud Logging bucket whose retention was touched or whose change is not readable. */
function logBucketWeakened(pp: Obj): boolean {
  const req = obj(pp['request']);
  const mask = maskPaths(req);
  return findKey(req, 'retentiondays').length > 0 || maskHas(mask, 'retentiondays') || (requestBodyKeys(pp).length === 0 && mask.length === 0);
}

function bucketOf(resource: string, entry: Obj): string {
  const m = /(?:^|\/)buckets\/([^/]+)/.exec(resource);
  return m ? m[1] : str(obj(obj(entry['resource'])?.['labels'])?.['bucket_name']);
}

function projectOf(entry: Obj): string {
  const m = /^projects\/([^/]+)\/logs\//.exec(str(entry['logName']));
  return m ? m[1] : str(obj(obj(entry['resource'])?.['labels'])?.['project_id']);
}

export function classifyAuditEntry(e: unknown, ctx: AuditContext): AuditFinding | null {
  try {
    return classify(e, ctx);
  } catch (err) {
    try {
      ctx.onError?.(err);
    } catch {
      // the callback must never break the caller either
    }
    return null;
  }
}

function classify(e: unknown, ctx: AuditContext): AuditFinding | null {
  const entry = obj(e);
  const pp = obj(entry?.['protoPayload']);
  if (!entry || !pp) return null;
  const method = str(pp['methodName']);
  if (!method) return null;
  const project = projectOf(entry);
  if (project && ctx.projectId && project !== ctx.projectId) return null;

  // a long-running operation logs its start and its end: count the start only
  const op = obj(entry['operation']);
  if (op?.['last'] === true && op['first'] !== true) return null;

  const principal = str(obj(pp['authenticationInfo'])?.['principalEmail']);
  const resource = str(pp['resourceName']);
  const isRuntime = !!ctx.runtimeSa && sameId(principal, ctx.runtimeSa);
  const status = obj(pp['status']);
  const failed = typeof status?.['code'] === 'number' && status['code'] !== 0;
  const svc = str(pp['serviceName']).toLowerCase();
  const short = (method.split('.').pop() ?? '').toLowerCase();
  const lower = method.toLowerCase();
  const inSvc = (name: string) => svc.includes(name) || lower.includes(name);

  const make = (rule: AuditRuleId, details: Record<string, string>): AuditFinding => ({
    rule, method, principal, resource, details: { ...baseDetails(entry, pp), ...details },
  });

  // W9 first: a denied read of a decoy is still a probe
  if ((lower.startsWith('storage.objects.') && (short === 'get' || short === 'list')) ||
      (lower.startsWith('google.storage.') && ['readobject', 'getobject', 'listobjects'].includes(short))) {
    const bucket = bucketOf(resource, entry);
    if (!ctx.canaryBucket || bucket !== ctx.canaryBucket || isRuntime) return null;
    return make('canary', { signal: 'canary', bucket });
  }

  if (failed) return null;

  if (short === 'setiampolicy' || short === 'setiampermissions') {
    const r = classifyIam(pp, resource, svc, method, ctx.projectId, ctx.runtimeSa);
    return r ? make(r.rule, r.details) : null;
  }

  if (inSvc('firestore')) {
    if (short === 'exportdocuments') {
      if (ctx.trustedExporters.some((t) => sameId(t, principal))) return null;
      return make('exfiltration', { signal: 'export' });
    }
    if (short === 'deletebackup' || short === 'deletebackupschedule' || short === 'deletedatabase') return make('recoveryTampering', { kind: short });
    if (short === 'updatedatabase') return firestoreDatabaseWeakened(pp) ? make('recoveryTampering', { kind: 'database' }) : null;
    if (short === 'bulkdeletedocuments') return isRuntime ? null : make('massWipe', { signal: 'bulkDelete' });
    return null;
  }

  if (lower.startsWith('storage.buckets.') || lower.startsWith('google.storage.')) {
    const op = ({ updatebucket: 'update', deletebucket: 'delete', lockbucketretentionpolicy: 'lockretentionpolicy' } as Record<string, string>)[short] ?? short;
    if (op === 'delete') return make('recoveryTampering', { kind: 'bucketDelete' });
    if (op === 'lockretentionpolicy') return make('recoveryTampering', { kind: 'lockRetention' });
    if (op === 'update' || op === 'patch') {
      const w = bucketWeakened(pp);
      return w.weakened ? make('recoveryTampering', { kind: 'bucket', setting: w.detail }) : null;
    }
    return null;
  }

  if (inSvc('logging')) {
    if (short === 'deletesink' || short === 'deletebucket') return make('recoveryTampering', { kind: short });
    if (short === 'updatesink') return sinkChanged(pp) ? make('recoveryTampering', { kind: 'sinkChanged' }) : null;
    if (['createexclusion', 'updateexclusion', 'deleteexclusion', 'updatesettings'].includes(short)) return make('recoveryTampering', { kind: short });
    if (short === 'updatebucket' || short === 'updatebucketasync') return logBucketWeakened(pp) ? make('recoveryTampering', { kind: 'logBucketRetention' }) : null;
    return null;
  }

  if (inSvc('identitytoolkit')) {
    if ((short !== 'setaccountinfo' && short !== 'resetpassword') || isRuntime) return null;
    const req = pp['request'];
    const has = (k: string) => findKey(req, k).some((v) => v !== undefined && v !== null);
    const kinds = short === 'resetpassword' ? ['password'] : [has('password') ? 'password' : '', has('email') ? 'email' : ''].filter(Boolean);
    if (kinds.length === 0) return null;
    const details: Record<string, string> = { kind: kinds.join(',') };
    details['uid'] = [req, pp['response'], pp['metadata']].map((src) => str(findKey(src, 'localid')[0])).find(Boolean) ?? '';
    return make('credentialChange', details);
  }

  if (inSvc('secretmanager')) {
    if (short === 'accesssecretversion') return isRuntime ? null : make('secretChange', { kind: 'read' });
    const writes = ['addsecretversion', 'createsecret', 'deletesecret', 'updatesecret', 'enablesecretversion', 'disablesecretversion', 'destroysecretversion'];
    return writes.includes(short) ? make('secretChange', { kind: short }) : null;
  }

  if (svc.includes('firebaserules') || lower.includes('firebaserules')) {
    return ['createrelease', 'updaterelease', 'deleterelease'].includes(short) ? make('rulesRelease', { kind: short }) : null;
  }

  const isIam = svc.startsWith('iam.googleapis') || lower.includes('.iam.');
  if (inSvc('functions') && ['createfunction', 'updatefunction', 'deletefunction'].includes(short)) return make('functionDeploy', { kind: short });
  if (inSvc('.run.') || svc.startsWith('run.googleapis')) {
    return ['createservice', 'updateservice', 'replaceservice', 'deleteservice'].includes(short) ? make('functionDeploy', { kind: short }) : null;
  }

  if (isIam && ['createserviceaccountkey', 'uploadserviceaccountkey'].includes(short)) return make('iamChange', { kind: 'serviceAccountKey' });
  if (isIam && short === 'createserviceaccount') return make('iamChange', { kind: 'serviceAccount' });

  return null;
}
