// Operator-only website administration (spec 1.223): add a website (incl. its Hosting site), archive/unarchive
// it, and edit its non-server fields. Every callable starts with assertOperator. The logic takes its
// collaborators as arguments so it is unit-tested without Firestore or Hosting.
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { AppConfigCollection, WebsiteCollection, type WebsiteModel } from '@okr/shared-models';
import { assertOperator } from './operator';
import { createSite, HostingSiteExistsError } from './hosting-client';
import { realDeps, runPublish, SAFE_SITE_ID, type PublishWebsiteResult } from './publish-website';

const REGION = 'europe-west6';
const HOSTING_SUFFIX = '-website-54aef';
const LANGUAGES = ['de', 'en', 'fr', 'es', 'it'];
const MAX_TEXT = 200;
const MAX_TAGLINE = 500;

export const WEBSITE_CHECKLIST = [
  "Point the domain's DNS at the new Hosting site (dns skill) and add the domain in the Firebase console.",
  'Scaffold apps/<siteId>-website (templates, website.json) — the website skill.',
  'Add the hosting target to firebase.json and .firebaserc.',
  'Seed or import content, then run pnpm website:deploy <siteId>.',
];

export interface CreateWebsiteResult {
  siteId: string;
  hostingSite: string;
  checklist: string[];
}

export interface CreateWebsiteDeps {
  tenantExists(tenantId: string): Promise<boolean>;
  siteExists(siteId: string): Promise<boolean>;
  createHostingSite(hostingSite: string): Promise<void>;
  writeSite(siteId: string, data: Record<string, unknown>): Promise<void>;
}

function text(value: unknown, field: string, max: number, required: boolean): string {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpsError('invalid-argument', `${field} is required`);
    return '';
  }
  if (typeof value !== 'string' || value.trim().length > max) throw new HttpsError('invalid-argument', `${field} is invalid`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new HttpsError('invalid-argument', `${field} is required`);
  return trimmed;
}

function languagesOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((l) => typeof l === 'string' && LANGUAGES.includes(l))) {
    throw new HttpsError('invalid-argument', 'languages is invalid');
  }
  const unique = [...new Set(value as string[])];
  if (!unique.includes('de')) throw new HttpsError('invalid-argument', 'languages must include de');
  return unique;
}

function siteIdOf(value: unknown): string {
  if (typeof value !== 'string' || !SAFE_SITE_ID.test(value)) throw new HttpsError('invalid-argument', 'siteId is missing or invalid');
  return value;
}

export async function runCreateWebsite(deps: CreateWebsiteDeps, data: Record<string, unknown> | undefined): Promise<CreateWebsiteResult> {
  const siteId = siteIdOf(data?.['siteId']);
  const tenantId = text(data?.['tenantId'], 'tenantId', MAX_TEXT, true);
  const name = text(data?.['name'], 'name', MAX_TEXT, true);
  const domain = text(data?.['domain'], 'domain', MAX_TEXT, false);
  const languages = languagesOf(data?.['languages']);
  if (!(await deps.tenantExists(tenantId))) throw new HttpsError('failed-precondition', `tenant ${tenantId} does not exist`);
  if (await deps.siteExists(siteId)) throw new HttpsError('already-exists', `website ${siteId} already exists`);

  const hostingSite = `${siteId}${HOSTING_SUFFIX}`;
  try {
    await deps.createHostingSite(hostingSite);
  } catch (e) {
    // no doc exists (checked above), so an existing Hosting site is the leftover of an earlier half-failed
    // run: adopt it
    if (!(e instanceof HostingSiteExistsError)) {
      logger.error(`createWebsite: ${siteId} Hosting site not created: ${e instanceof Error ? e.message : String(e)}`);
      throw new HttpsError('internal', 'Die Hosting-Site konnte nicht angelegt werden (Berechtigung firebasehosting.sites.create prüfen).');
    }
  }
  // templateVersion stays unset until the developer deploy sets it; publish is disabled until then
  const fields = { tenants: [tenantId], isArchived: false, name, hostingSite, domain, languages, tagline: '', nav: [], footer: [], homePageKey: '' };
  try {
    await deps.writeSite(siteId, fields);
  } catch (e) {
    logger.error(`createWebsite: ${siteId} doc not written: ${e instanceof Error ? e.message : String(e)}`);
    throw new HttpsError('aborted', 'Die Hosting-Site wurde angelegt, das Website-Dokument aber nicht. Erneut versuchen übernimmt die Site.', { hostingSite });
  }
  return { siteId, hostingSite, checklist: WEBSITE_CHECKLIST };
}

export interface ArchiveDeps {
  loadSite(siteId: string): Promise<WebsiteModel | undefined>;
  setArchived(siteId: string, archived: boolean): Promise<void>;
  publish(site: WebsiteModel, personKey: string): Promise<PublishWebsiteResult>;
}

/** Writes the flag first, then publishes once (banner + noindex on, or off). Goes around authorizeSite on purpose. */
export async function runSetWebsiteArchived(deps: ArchiveDeps, personKey: string, data: Record<string, unknown> | undefined): Promise<PublishWebsiteResult> {
  const siteId = siteIdOf(data?.['siteId']);
  const archived = data?.['archived'];
  if (typeof archived !== 'boolean') throw new HttpsError('invalid-argument', 'archived must be a boolean');
  const site = await deps.loadSite(siteId);
  if (!site) throw new HttpsError('not-found', 'website not found');
  await deps.setArchived(siteId, archived);
  return deps.publish({ ...site, isArchived: archived }, personKey);
}

const PATCH_KEYS = ['name', 'languages', 'tagline', 'taglineI18n'];

export interface UpdateDeps {
  loadSite(siteId: string): Promise<WebsiteModel | undefined>;
  update(siteId: string, fields: Record<string, unknown>): Promise<void>;
  now(): Date;
}

export async function runUpdateWebsiteOperator(deps: UpdateDeps, data: Record<string, unknown> | undefined): Promise<void> {
  const siteId = siteIdOf(data?.['siteId']);
  const patch = data?.['patch'];
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new HttpsError('invalid-argument', 'patch is invalid');
  const input = patch as Record<string, unknown>;
  const unknown = Object.keys(input).filter((k) => !PATCH_KEYS.includes(k));
  if (unknown.length > 0) throw new HttpsError('invalid-argument', `patch key not allowed: ${unknown.join(', ')}`);
  const fields: Record<string, unknown> = {};
  if ('name' in input) fields['name'] = text(input['name'], 'name', MAX_TEXT, true);
  if ('tagline' in input) fields['tagline'] = text(input['tagline'], 'tagline', MAX_TAGLINE, false);
  if ('taglineI18n' in input) {
    const t = input['taglineI18n'];
    const entries = typeof t === 'object' && t !== null && !Array.isArray(t) ? Object.entries(t) : undefined;
    if (!entries || !entries.every(([k, v]) => LANGUAGES.includes(k) && typeof v === 'string' && v.length <= MAX_TAGLINE)) {
      throw new HttpsError('invalid-argument', 'taglineI18n is invalid');
    }
    fields['taglineI18n'] = Object.fromEntries(entries);
  }
  const languages = 'languages' in input ? languagesOf(input['languages']) : undefined;
  if (Object.keys(fields).length === 0 && !languages) throw new HttpsError('invalid-argument', 'patch is empty');
  const site = await deps.loadSite(siteId);
  if (!site) throw new HttpsError('not-found', 'website not found');
  if (languages) {
    // existing pages may use a language: only gaining entries is allowed
    const missing = (site.languages ?? []).filter((l) => !languages.includes(l));
    if (missing.length > 0) throw new HttpsError('invalid-argument', `languages cannot be removed: ${missing.join(', ')}`);
    fields['languages'] = languages;
  }
  fields['draftChangedAt'] = deps.now().toISOString();
  await deps.update(siteId, fields);
}

// ─── Callables ────────────────────────────────────────────────────────────────────────────────────

const OPTIONS = { region: REGION, enforceAppCheck: true, cors: true } as const;

function loadSiteFrom(db: Firestore): (siteId: string) => Promise<WebsiteModel | undefined> {
  return async (siteId) => {
    const snap = await db.collection(WebsiteCollection).doc(siteId).get();
    const data = snap.data();
    return data ? ({ ...data, okey: snap.id } as unknown as WebsiteModel) : undefined;
  };
}

export const createWebsite = onCall(OPTIONS, async (request: CallableRequest<Record<string, unknown>>): Promise<CreateWebsiteResult> => {
  const CF_NAME = 'createWebsite';
  const db = getFirestore();
  await assertOperator(db, request, CF_NAME);
  const result = await runCreateWebsite(
    {
      tenantExists: async (tenantId) => (await db.collection(AppConfigCollection).doc(tenantId).get()).exists,
      siteExists: async (siteId) => (await db.collection(WebsiteCollection).doc(siteId).get()).exists,
      createHostingSite: createSite,
      writeSite: async (siteId, fields) => {
        await db.collection(WebsiteCollection).doc(siteId).create(fields);
      },
    },
    request.data,
  );
  logger.info(`${CF_NAME}: ${result.siteId} (${result.hostingSite})`);
  return result;
});

export const setWebsiteArchived = onCall(
  { ...OPTIONS, memory: '1GiB', timeoutSeconds: 300 },
  async (request: CallableRequest<Record<string, unknown>>): Promise<PublishWebsiteResult> => {
    const CF_NAME = 'setWebsiteArchived';
    const db = getFirestore();
    const { personKey } = await assertOperator(db, request, CF_NAME);
    const result = await runSetWebsiteArchived(
      {
        loadSite: loadSiteFrom(db),
        setArchived: async (siteId, archived) => {
          await db.collection(WebsiteCollection).doc(siteId).update({ isArchived: archived });
        },
        publish: (site, key) => runPublish(realDeps(db), { site, dryRun: false, personKey: key }),
      },
      personKey,
      request.data,
    );
    logger.info(`${CF_NAME}: ${String(request.data?.['siteId'])} archived=${String(request.data?.['archived'])} (${result.problems.length} problems)`);
    return result;
  },
);

export const updateWebsiteOperator = onCall(OPTIONS, async (request: CallableRequest<Record<string, unknown>>): Promise<void> => {
  const CF_NAME = 'updateWebsiteOperator';
  const db = getFirestore();
  await assertOperator(db, request, CF_NAME);
  await runUpdateWebsiteOperator(
    {
      loadSite: loadSiteFrom(db),
      update: async (siteId, fields) => {
        await db.collection(WebsiteCollection).doc(siteId).update(fields);
      },
      now: () => new Date(),
    },
    request.data,
  );
});
