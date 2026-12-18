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
  /** The bucket that holds the canary object. */
  canaryBucket: string;
  projectId: string;
  /** Object names of the canaries; when given, only a read of one of them is W9. */
  canaryObjects?: string[];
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
function policyDelta(pp: Obj): { bindings: BindingDelta[]; auditConfigs: number } {
  const bindings: BindingDelta[] = [];
  let auditConfigs = 0;
  for (const src of [obj(pp['serviceData']), obj(pp['metadata'])]) {
    const delta = obj(src?.['policyDelta']);
    if (!delta) continue;
    for (const b of arr(delta['bindingDeltas'])) {
      const bo = obj(b);
      if (bo) bindings.push({ action: str(bo['action']).toUpperCase(), role: str(bo['role']), member: str(bo['member']) });
    }
    auditConfigs += arr(delta['auditConfigDeltas']).length;
  }
  return { bindings, auditConfigs };
}

const PUBLIC_MEMBERS = new Set(['allusers', 'allauthenticatedusers']);
const INVOKER_ROLES = new Set(['roles/run.invoker', 'roles/cloudfunctions.invoker']);

/** Owner, editor, any `*.admin` or `*.owner` role and the IAM roles; a viewer, invoker or accessor role is not. */
function privilegedRole(role: string): boolean {
  const r = role.toLowerCase();
  return r === 'roles/owner' || r === 'roles/editor' || /\.(admin|owner)$/.test(r) || r.startsWith('roles/iam.');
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

function classifyIam(pp: Obj, method: string, resource: string, svc: string): { rule: 'iamChange' | 'recoveryTampering'; details: Record<string, string> } | null {
  const delta = policyDelta(pp);
  const added = delta.bindings.filter((b) => b.action === 'ADD');
  if (delta.auditConfigs > 0) {
    const d: Record<string, string> = { kind: 'auditConfig', changes: String(delta.auditConfigs) };
    if (added.length > 0) d['alsoIamChange'] = 'true';
    return { rule: 'recoveryTampering', details: d };
  }
  const projectLevel = svc.startsWith('cloudresourcemanager') || /^projects\/[^/]+$/.test(resource);
  const accountLevel = svc.startsWith('iam.googleapis') || /\/serviceaccounts\//i.test(resource);
  if (projectLevel || accountLevel) {
    const scope = projectLevel ? 'project' : 'serviceAccount';
    if (delta.bindings.length === 0) return { rule: 'iamChange', details: { kind: 'binding', scope, delta: 'unknown' } };
    const hit = added.find((b) => privilegedRole(b.role)) ?? added[0];
    return hit ? { rule: 'iamChange', details: { kind: 'binding', scope, role: clip(hit.role), member: clip(hit.member) } } : null;
  }
  // A policy on a single resource (a Cloud Run service, a function, a bucket, a secret): a normal deploy grants the invoker role
  // there, usually to allUsers, so only a privileged role or any non-invoker role for the public counts.
  const hit = added.find((b) => privilegedRole(b.role) || (PUBLIC_MEMBERS.has(b.member.split(':')[0].toLowerCase()) && !INVOKER_ROLES.has(b.role.toLowerCase())));
  return hit ? { rule: 'iamChange', details: { kind: 'binding', scope: 'resource', role: clip(hit.role), member: clip(hit.member) } } : null;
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

/** Retention, soft delete, versioning and lifecycle are the bucket settings that protect the data from a wipe. */
function bucketWeakened(pp: Obj): { weakened: boolean; detail: string } {
  const sources = [pp['request'], pp['metadata'], pp['serviceData']];
  const mask = maskPaths(...sources);
  const found = (name: string) => sources.flatMap((s) => findKey(s, name));
  const maskedOnly = (name: string, vals: unknown[]) => maskHas(mask, name) && vals.length === 0;
  const versioning = found('versioning');
  if (versioning.some((v) => obj(v)?.['enabled'] === false) || maskedOnly('versioning', versioning)) return { weakened: true, detail: 'versioning' };
  const soft = found('softdeletepolicy');
  const zero = soft.some((v) => {
    const s = obj(v)?.['retentionDurationSeconds'];
    return s === 0 || s === '0' || s === undefined || s === null;
  });
  if (soft.length > 0 ? zero : maskedOnly('softdeletepolicy', soft)) return { weakened: true, detail: 'softDelete' };
  if (found('retentionpolicy').length > 0 || maskHas(mask, 'retentionpolicy')) return { weakened: true, detail: 'retention' };
  if (found('lifecycle').length > 0 || maskHas(mask, 'lifecycle')) return { weakened: true, detail: 'lifecycle' };
  // the log shows nothing of what changed (Cloud Storage often omits the request body): judge conservatively
  const req = obj(pp['request']);
  const keys = Object.keys(req ?? {}).filter((k) => !['@type', 'bucket', 'name', 'updatemask', 'predefinedacl'].includes(norm(k)));
  return keys.length === 0 && mask.length === 0 ? { weakened: true, detail: 'unknown' } : { weakened: false, detail: '' };
}

function sinkDisabled(pp: Obj): boolean {
  const req = obj(pp['request']);
  const sink = obj(req?.['sink']);
  const mask = maskPaths(req);
  if (sink?.['disabled'] === true) return true;
  if (maskHas(mask, 'disabled') && sink?.['disabled'] !== false) return true;
  return maskHas(mask, 'destination');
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
  } catch {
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
    const object = /\/objects\/(.+)$/.exec(resource)?.[1] ?? '';
    if (ctx.canaryObjects?.length && !ctx.canaryObjects.includes(object)) return null;
    return make('canary', { signal: 'canary', bucket });
  }

  if (failed) return null;

  if (short === 'setiampolicy' || short === 'setiampermissions') {
    const r = classifyIam(pp, method, resource, svc);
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

  if (lower.startsWith('storage.buckets.')) {
    if (short === 'delete') return make('recoveryTampering', { kind: 'bucketDelete' });
    if (short === 'update' || short === 'patch') {
      const w = bucketWeakened(pp);
      return w.weakened ? make('recoveryTampering', { kind: 'bucket', setting: w.detail }) : null;
    }
    return null;
  }

  if (inSvc('logging')) {
    if (short === 'deletesink' || short === 'deletebucket') return make('recoveryTampering', { kind: short });
    if (short === 'updatesink') return sinkDisabled(pp) ? make('recoveryTampering', { kind: 'sinkDisabled' }) : null;
    return null;
  }

  if (inSvc('identitytoolkit')) {
    if (short !== 'setaccountinfo' || isRuntime) return null;
    const req = pp['request'];
    const has = (k: string) => findKey(req, k).some((v) => v !== undefined && v !== null);
    const kinds = [has('password') ? 'password' : '', has('email') ? 'email' : ''].filter(Boolean);
    if (kinds.length === 0) return null;
    const details: Record<string, string> = { kind: kinds.join(',') };
    const localId = str(findKey(req, 'localid')[0]);
    if (localId) details['uid'] = localId;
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
