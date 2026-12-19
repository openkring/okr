// The snapshot of who may do what, for the forensic report (spec 1.228 §6.3, context.json). Config and user docs can hold
// tokens and private notes, so only the fields named here are written, never a whole document:
// - users: uid, personKey, tenants, names of the roles that are true, the groups the person administers (okey, name, tenants)
// - tenants: admins (uid, personKey) and from `app-config.security` allowedCountries, alertSeverity and blockForeignSignIn
// - lock: readOnly, since, by, reason, eventKey
// - rulesReleases: name, rulesetName, createTime, updateTime
// - functions: service, revision, and of each deploy record name, commit, updateTime
// Each part fails on its own, also when the time is over: it is then `{ error: <code> }`. A list is cut at its limit. Both are
// named in `gaps`, one German sentence each for the README.
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentSnapshot, Query } from 'firebase-admin/firestore';
import { AppConfigCollection, GroupCollection, SecurityLockCollection, SecurityLockDocId, UserCollection } from '@okr/shared-models';
import { chunk } from '@okr/shared-util-functions';
import { safeErrorCode } from '../_shared/error-code';
import { googleAccessToken } from '../_shared/google-access-token';
import { checkTime, within } from './deadline';

const MAX_TENANTS = 50;
const MAX_ADMINS = 200;
const MAX_GROUPS = 200;
const MAX_RELEASES = 100; // the most the API gives per page
const PARALLEL = 10;
const REST_TIMEOUT_MS = 10_000;
const DEPLOY_STATE_COLLECTION = 'function-deploy-state'; // written by scripts/deploy-functions.mjs

export interface ReportContext {
  /** the content of context.json */
  data: Record<string, unknown>;
  /** login addresses of the users, for the search in the audit logs; not part of `data` */
  emails: string[];
  /** what is missing in `data`, one sentence each */
  gaps: string[];
}

/** The listed fields of `src`, without those it lacks. */
const pick = (src: Record<string, unknown> | undefined, fields: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(fields.filter((f) => src?.[f] !== undefined).map((f) => [f, src?.[f]]));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const nameOf = (v: string): string => `\`${v.replace(/[`\p{Cc}]/gu, "'")}\``;

type Failed = { error: string };

/** The reads of one snapshot, with their common end and the gaps they leave. */
class ContextReader {
  public readonly gaps: string[] = [];
  public readonly emails: string[] = [];
  private readonly db = getFirestore();

  public constructor(private readonly untilMs: number) {}

  /** `what` is the subject of the sentence in the README. */
  public async soft<T>(what: string, work: () => Promise<T>): Promise<T | Failed> {
    try {
      return await within(this.untilMs, work);
    } catch (error) {
      const code = safeErrorCode(error);
      this.gaps.push(`${what}: konnte nicht gelesen werden (Fehler ${code}).`);
      return { error: code };
    }
  }

  /** The first `max` documents; one more is read to see whether there are others. */
  public async firstOf(what: string, query: Query, max: number): Promise<DocumentSnapshot[]> {
    const { docs } = await query.limit(max + 1).get();
    if (docs.length > max) this.gaps.push(`${what}: Es gibt mehr als ${max}, nur ${max} sind enthalten.`);
    return docs.slice(0, max);
  }

  public async inChunks<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    for (const part of chunk([...items], PARALLEL)) {
      checkTime(this.untilMs); // also ends the work nobody waits for any more
      out.push(...await Promise.all(part.map(work)));
    }
    return out;
  }

  public async user(uid: string): Promise<Record<string, unknown>> {
    const snap = await this.db.collection(UserCollection).doc(uid).get();
    const personKey = String(snap.get('personKey') ?? '');
    const email = snap.get('loginEmail');
    if (typeof email === 'string' && email) this.emails.push(email);
    const roles = Object.entries((snap.get('roles') ?? {}) as Record<string, unknown>).filter(([, v]) => v === true).map(([k]) => k).sort();
    const what = `Gruppenleitungen des Kontos ${nameOf(uid)}`;
    const groupAdminOf = personKey ? await this.soft(what, async () =>
      (await this.firstOf(what, this.db.collection(GroupCollection).where('adminKeys', 'array-contains', personKey), MAX_GROUPS))
        .map((g) => ({ okey: g.id, ...pick(g.data(), ['name', 'tenants']) }))) : [];
    return { uid, found: snap.exists, personKey, tenants: strings(snap.get('tenants')), roles, groupAdminOf };
  }

  public async tenant(tenantId: string): Promise<Record<string, unknown>> {
    const what = `Administratoren des Mandanten ${nameOf(tenantId)}`;
    const admins = await this.soft(what, async () =>
      (await this.firstOf(what, this.db.collection(UserCollection).where('tenants', 'array-contains', tenantId).where('roles.admin', '==', true), MAX_ADMINS))
        .map((u) => ({ uid: u.id, personKey: String(u.get('personKey') ?? '') })));
    const security = await this.soft(`Sicherheitseinstellungen des Mandanten ${nameOf(tenantId)}`, async () =>
      pick((await this.db.collection(AppConfigCollection).doc(tenantId).get()).get('security') as Record<string, unknown> | undefined, ['allowedCountries', 'alertSeverity', 'blockForeignSignIn']));
    return { tenantId, admins, security };
  }

  public async lock(): Promise<Record<string, unknown> | null> {
    const snap = await this.db.collection(SecurityLockCollection).doc(SecurityLockDocId).get();
    return snap.exists ? pick(snap.data(), ['readOnly', 'since', 'by', 'reason', 'eventKey']) : null;
  }

  public async rulesReleases(): Promise<Record<string, unknown>[]> {
    const res = await fetch(`https://firebaserules.googleapis.com/v1/projects/${process.env['GCLOUD_PROJECT'] ?? ''}/releases?pageSize=${MAX_RELEASES}`, {
      headers: { Authorization: `Bearer ${await googleAccessToken()}` }, signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    });
    if (!res.ok) throw Object.assign(new Error('rules releases'), { code: res.status });
    const { releases, nextPageToken } = (await res.json()) as { releases?: Record<string, unknown>[]; nextPageToken?: string };
    if (nextPageToken) this.gaps.push('Stand der Regeln: Es gibt weitere Einträge, die fehlen.');
    return (releases ?? []).map((r) => pick(r, ['name', 'rulesetName', 'createTime', 'updateTime']));
  }

  public async deployed(): Promise<Record<string, unknown>[]> {
    return (await this.db.collection(DEPLOY_STATE_COLLECTION).get()).docs.map((d) => ({ name: d.id, ...pick(d.data(), ['commit', 'updateTime']) }));
  }
}

/** `tenants` are those of the events; the tenants of the users are added. Never throws, and gives up at `untilMs`. */
export async function reportContext(uids: readonly string[], tenants: readonly string[], untilMs: number): Promise<ReportContext> {
  const r = new ContextReader(untilMs);
  const users = await r.soft('Konten', () => r.inChunks(uids, (uid) => r.user(uid)));
  if (!Array.isArray(users) && uids.length) r.gaps.push('Mandanten: Nur jene der Vorfälle sind enthalten, weil die Konten fehlen. Auch die Suche nach Änderungen an der Infrastruktur kennt deshalb nicht alle Anmeldeadressen.');
  const userTenants = Array.isArray(users) ? users.flatMap((u) => strings(u['tenants'])) : [];
  const all = [...new Set([...tenants, ...userTenants])].filter((t) => t && t !== 'system' && !t.includes('/'));
  if (all.length > MAX_TENANTS) r.gaps.push(`Mandanten: Es gibt mehr als ${MAX_TENANTS}, nur ${MAX_TENANTS} sind enthalten.`);
  const [tenantParts, lock, rulesReleases, deployed] = await Promise.all([
    r.soft('Mandanten', () => r.inChunks(all.slice(0, MAX_TENANTS), (t) => r.tenant(t))),
    r.soft('Schreibsperre', () => r.lock()),
    r.soft('Stand der Regeln', () => r.rulesReleases()),
    r.soft('Stand der Funktionen', () => r.deployed()),
  ]);
  return {
    data: {
      users, tenants: tenantParts, lock, rulesReleases,
      functions: { service: process.env['K_SERVICE'] ?? '', revision: process.env['K_REVISION'] ?? '', deployed },
    },
    emails: [...new Set(r.emails)],
    gaps: [...new Set(r.gaps)],
  };
}
