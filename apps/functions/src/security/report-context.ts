// The snapshot of who may do what, for the forensic report (spec 1.228 §6.3, context.json). Config and user docs can hold
// tokens and private notes, so only the fields named here are written, never a whole document:
// - users: uid, personKey, tenants, names of the roles that are true, the groups the person administers (okey, name, tenants)
// - tenants: admins (uid, personKey) and from `app-config.security` allowedCountries and alertSeverity
// - lock: readOnly, since, by, reason, eventKey
// - rulesReleases: name, rulesetName, createTime, updateTime
// - functions: service, revision, and of each deploy record name, commit, updateTime
// Each part fails on its own: it is then `{ error: <code> }`.
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { AppConfigCollection, GroupCollection, SecurityLockCollection, SecurityLockDocId, UserCollection } from '@okr/shared-models';
import { chunk } from '@okr/shared-util-functions';
import { safeErrorCode } from '../_shared/error-code';
import { googleAccessToken } from '../_shared/google-access-token';

const MAX_TENANTS = 50;
const MAX_ADMINS = 200;
const MAX_GROUPS = 200;
const PARALLEL = 10;
const REST_TIMEOUT_MS = 10_000;
const DEPLOY_STATE_COLLECTION = 'function-deploy-state'; // written by scripts/deploy-functions.mjs

type Failed = { error: string };
const soft = async <T>(work: () => Promise<T>): Promise<T | Failed> => {
  try {
    return await work();
  } catch (error) {
    return { error: safeErrorCode(error) };
  }
};

/** The listed fields of `src`, without those it lacks. */
const pick = (src: Record<string, unknown> | undefined, fields: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(fields.filter((f) => src?.[f] !== undefined).map((f) => [f, src?.[f]]));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

async function inChunks<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (const part of chunk([...items], PARALLEL)) out.push(...await Promise.all(part.map(work)));
  return out;
}

async function userContext(uid: string, snap: DocumentSnapshot): Promise<Record<string, unknown>> {
  const personKey = String(snap.get('personKey') ?? '');
  const roles = Object.entries((snap.get('roles') ?? {}) as Record<string, unknown>).filter(([, v]) => v === true).map(([k]) => k).sort();
  const groupAdminOf = personKey ? await soft(async () =>
    (await getFirestore().collection(GroupCollection).where('adminKeys', 'array-contains', personKey).limit(MAX_GROUPS).get())
      .docs.map((g) => ({ okey: g.id, ...pick(g.data(), ['name', 'tenants']) }))) : [];
  return { uid, found: snap.exists, personKey, tenants: strings(snap.get('tenants')), roles, groupAdminOf };
}

async function tenantContext(tenantId: string): Promise<Record<string, unknown>> {
  const db = getFirestore();
  const admins = await soft(async () =>
    (await db.collection(UserCollection).where('tenants', 'array-contains', tenantId).where('roles.admin', '==', true).limit(MAX_ADMINS).get())
      .docs.map((u) => ({ uid: u.id, personKey: String(u.get('personKey') ?? '') })));
  const security = await soft(async () =>
    pick((await db.collection(AppConfigCollection).doc(tenantId).get()).get('security') as Record<string, unknown> | undefined, ['allowedCountries', 'alertSeverity']));
  return { tenantId, admins, security };
}

async function rulesReleases(): Promise<Record<string, unknown>[]> {
  const res = await fetch(`https://firebaserules.googleapis.com/v1/projects/${process.env['GCLOUD_PROJECT'] ?? ''}/releases`, {
    headers: { Authorization: `Bearer ${await googleAccessToken()}` }, signal: AbortSignal.timeout(REST_TIMEOUT_MS),
  });
  if (!res.ok) throw Object.assign(new Error('rules releases'), { code: res.status });
  const { releases } = (await res.json()) as { releases?: Record<string, unknown>[] };
  return (releases ?? []).map((r) => pick(r, ['name', 'rulesetName', 'createTime', 'updateTime']));
}

/** `tenants` are those of the events; the tenants of the users are added. Never throws. */
export async function reportContext(uids: readonly string[], tenants: readonly string[]): Promise<Record<string, unknown>> {
  const db = getFirestore();
  const users = await soft(() => inChunks(uids, async (uid) => userContext(uid, await db.collection(UserCollection).doc(uid).get())));
  const userTenants = Array.isArray(users) ? users.flatMap((u) => strings(u['tenants'])) : [];
  const tenantIds = [...new Set([...tenants, ...userTenants])].filter((t) => t && t !== 'system' && !t.includes('/')).slice(0, MAX_TENANTS);
  const [tenantParts, lock, releases, deployed] = await Promise.all([
    soft(() => inChunks(tenantIds, tenantContext)),
    soft(async () => {
      const snap = await db.collection(SecurityLockCollection).doc(SecurityLockDocId).get();
      return snap.exists ? pick(snap.data(), ['readOnly', 'since', 'by', 'reason', 'eventKey']) : null;
    }),
    soft(rulesReleases),
    soft(async () => (await db.collection(DEPLOY_STATE_COLLECTION).get()).docs.map((d) => ({ name: d.id, ...pick(d.data(), ['commit', 'updateTime']) }))),
  ]);
  return {
    users, tenants: tenantParts, lock, rulesReleases: releases,
    functions: { service: process.env['K_SERVICE'] ?? '', revision: process.env['K_REVISION'] ?? '', deployed },
  };
}
