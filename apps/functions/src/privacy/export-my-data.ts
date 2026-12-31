// apps/functions/src/privacy/export-my-data.ts
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { privateBucket } from '../_storage/private-bucket';
import { listPersonDocuments, planExportDocuments } from '../_storage/person-documents';
import { impersonatorOf, originOf, recordServerExport } from '../security/server-export';

import { AppConfigCollection, UserCollection } from '@okr/shared-models';
import type { ExportMyDataResponse } from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { getCountryName, getTodayStr, DateFormat } from '@okr/shared-util-core';
import { isSyntheticLoginEmail } from '@okr/user-util';

import { gatherSubjectData } from './gather';
import { renderExportReport, renderReadme } from './report';
import type { SubjectCtx } from './types';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';

/** One export per user per hour (D-P5-1 rate limit). */
const EXPORT_COOLDOWN_MS = 60 * 60 * 1000;
/** Signed URL lifetime — the export ZIP contains AHV, dob and IBAN in plaintext, so this
 * stays short (D-P5-1). */
const SIGNED_URL_TTL_MS = 15 * 60 * 1000;

/** Storage prefix for one user's export artifacts. MUST stay under `tenant/{tenantId}/private/`
 * — `storage.rules` denies read+write on that whole prefix to every client; only a Cloud
 * Function (this one, and the reaper) may touch it, and members are served exclusively via
 * the short-lived signed URL returned below. */
function exportPrefix(tenantId: string, uid: string): string {
  return `tenant/${tenantId}/private/exports/${uid}/`;
}

export type { ExportMyDataResponse } from '@okr/shared-models';

/** `@google-cloud/storage`'s `File`, reached through firebase-admin so we don't take a
 * direct dependency on it just for a type. */
type File = ReturnType<ReturnType<ReturnType<typeof getStorage>['bucket']>['file']>;

/**
 * Pure cooldown predicate: given the newest existing export artifact's creation time
 * (`0`/non-finite if the user has never exported), decide whether that artifact is still
 * inside the one-per-hour window (D-P5-1). Inside the window we do NOT rebuild the export —
 * we re-sign the artifact that is already there (see `findReusableExport`), so the member
 * whose browser blocked the first download simply gets a fresh 15-minute URL for the ZIP
 * that was already prepared. Split out from the Storage call so `export-my-data.spec.ts`
 * can exercise the rule without a Storage emulator.
 */
export function isRateLimited(newestCreatedAtMs: number, nowMs: number, cooldownMs = EXPORT_COOLDOWN_MS): boolean {
  if (!Number.isFinite(newestCreatedAtMs) || newestCreatedAtMs <= 0) return false;
  return nowMs - newestCreatedAtMs < cooldownMs;
}

/**
 * The newest export artifact of this user if it is still inside the cooldown, else
 * `undefined`. Backed by the artifacts already in Storage — no extra Firestore collection.
 *
 * Lists the WHOLE prefix on purpose: object names start with a `yyyyMMddHHmmss` stamp and
 * Storage returns them lexicographically ascending, so a `maxResults` cap would return the
 * OLDEST artifacts and make "newest" wrong. The reaper caps the prefix at 24 hours, so this
 * is a handful of objects.
 */
async function findReusableExport(tenantId: string, uid: string): Promise<File | undefined> {
  const [files] = await privateBucket().getFiles({ prefix: exportPrefix(tenantId, uid) });
  const newest = files
    .map((f) => ({ file: f, createdMs: new Date(f.metadata.timeCreated ?? 0).getTime() }))
    .sort((a, b) => b.createdMs - a.createdMs)[0];
  if (!newest) return undefined;
  return isRateLimited(newest.createdMs, Date.now()) ? newest.file : undefined;
}

/**
 * A signed URL that DOWNLOADS the ZIP instead of navigating to it: without an explicit
 * content disposition the browser is free to render/handle the response, and the client can
 * then only open it in a new tab — which is exactly what a popup blocker kills.
 */
async function signDownloadUrl(file: File, expiresAtMs: number): Promise<string> {
  const filename = file.name.split('/').pop() ?? 'export.zip';
  const [url] = await file.getSignedUrl({
    action: 'read',
    expires: expiresAtMs,
    responseDisposition: `attachment; filename="${filename}"`,
  });
  return url;
}

/**
 * Pure derivation of the export subject's `SubjectCtx` from the CALLER'S OWN `users/{uid}`
 * document data. There is deliberately no parameter anywhere (here or on the callable) that
 * names a different subject — that is what makes `exportMyData` structurally incapable of
 * exporting anyone else's data; adding an on-behalf-of parameter is an explicit non-goal.
 * Exported so `export-my-data.spec.ts` can test the derivation (including the missing
 * personKey/tenantId failure path) without Firestore.
 */
export function buildSubjectCtx(uid: string, userData: Record<string, unknown> | undefined, favEmail?: string): SubjectCtx {
  const personKey = String(userData?.['personKey'] ?? '');
  const tenants = Array.isArray(userData?.['tenants']) ? (userData['tenants'] as string[]) : [];
  const tenantId = tenants[0] ?? '';
  const loginEmail = String(userData?.['loginEmail'] ?? '').toLowerCase();
  // a Benutzername account's login address is synthetic (spec 1.71 §7): the person's real
  // address is the favourite email from the address-directory, passed in by the caller
  const email = isSyntheticLoginEmail(loginEmail) ? (favEmail ?? '').toLowerCase() : loginEmail;

  if (personKey === '' || tenantId === '') {
    throw new HttpsError('failed-precondition', 'User is not linked to a person or a tenant.');
  }
  const emailFromFavourite = isSyntheticLoginEmail(loginEmail);
  return { uid, personKey, parentKey: `person.${personKey}`, tenantId, email, ...(emailFromFavourite ? { emailFromFavourite } : {}) };
}

/** Favourite email from `address-directory/{tenantId}_person.{personKey}` — only read for a
 * Benutzername account (synthetic login address); everyone else keeps their `loginEmail`. */
export async function loadFavEmailIfSynthetic(userData: Record<string, unknown> | undefined): Promise<string | undefined> {
  if (!isSyntheticLoginEmail(String(userData?.['loginEmail'] ?? ''))) return undefined;
  const personKey = String(userData?.['personKey'] ?? '');
  const tenants = Array.isArray(userData?.['tenants']) ? (userData['tenants'] as string[]) : [];
  if (personKey === '' || !tenants[0]) return undefined;
  const snap = await getFirestore().collection('address-directory').doc(`${tenants[0]}_person.${personKey}`).get();
  return (snap.data()?.['favEmail'] as string | undefined) || undefined;
}

/** One text (or number) value of the raw `app-config` document on one line; '' for anything else. */
function configText(config: Record<string, unknown>, field: string): string {
  const raw = config[field];
  const value = typeof raw === 'number' ? String(raw) : raw;
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/** A web address as stored, only when it is http(s); '' otherwise. */
function webUrl(value: string): string {
  return /^https?:\/\//i.test(value) && URL.canParse(value) ? value : '';
}

/**
 * Plain-text imprint/contact block for `renderReadme`'s "who is responsible" section, built from the tenant's
 * `app-config` operator fields (no dedicated "controller" field exists on `AppConfig`): name, street, zip and city,
 * country (German name, or the stored value when it is no known code), e-mail, web, data protection contact. Empty
 * values are left out. Falls back to the tenant name when name, street, city and e-mail are all empty: the other
 * lines alone do not say who is responsible.
 */
export function buildController(config: Record<string, unknown> | undefined, tenantName: string): string {
  if (!config) return tenantName;
  const text = (field: string): string => configText(config, field);
  const join = (parts: string[], separator: string): string => parts.filter((p) => p !== '').join(separator);

  const name = text('opName');
  const street = text('opStreet');
  const city = join([text('opZipCode'), text('opCity')], ' ');
  const country = text('opCountryCode');
  const email = text('opEmail');
  const web = webUrl(text('opWebUrl'));
  const contact = join([text('dpoName'), text('dpoEmail')], ', ');

  const isNamed = [name, street, city, email].some((p) => p !== '');
  return join([
    isNamed ? name : tenantName,
    street,
    city,
    country !== '' ? getCountryName(country, 'de') || country : '',
    email !== '' ? `E-Mail: ${email}` : '',
    web !== '' ? `Web: ${web}` : '',
    contact !== '' ? `Datenschutz: ${contact}` : '',
  ], '\n');
}

/** Best-effort: the ZIP still ships without an avatar if Storage read fails (e.g. the
 * member never uploaded one, or the file was already reaped). Never fails the export. */
async function fetchAvatarBuffer(storagePath: string): Promise<Buffer | undefined> {
  try {
    const [buf] = await getStorage().bucket().file(storagePath).download();
    return buf;
  } catch (err) {
    logger.warn(`exportMyData: could not download avatar at ${storagePath}: ${String(err)}`);
    return undefined;
  }
}

function avatarStoragePath(bundleFull: Record<string, unknown[]>): string | undefined {
  const entries = bundleFull['avatars'] as Array<Record<string, unknown>> | undefined;
  const storagePath = entries?.[0]?.['storagePath'];
  return typeof storagePath === 'string' && storagePath !== '' ? storagePath : undefined;
}

/**
 * The member's own documents, under `documents/`. Unlike the avatar a failed read fails the export: a ZIP that
 * silently lacks a certificate would look complete. What does not fit is named in a text file.
 */
async function addPersonDocuments(zip: JSZip, ctx: SubjectCtx): Promise<void> {
  const files = await listPersonDocuments(ctx.tenantId, ctx.personKey);
  const byId = new Map(files.map((f) => [f.name.split('/').pop() ?? '', f]));
  const { included, skipped } = planExportDocuments([...byId].map(([id, f]) => ({
    id, name: String(f.metadata.metadata?.['name'] ?? '') || id, size: Number(f.metadata.size ?? 0),
  })));
  for (const { id, entry } of included) {
    const [buf] = await byId.get(id)!.download();
    zip.file(entry, buf);
  }
  if (skipped.length > 0) {
    zip.file('documents/NICHT-ENTHALTEN.txt',
      `Diese Dokumente waren zu gross für den Export. Du kannst sie in deinem Profil unter «Dokumente» einzeln herunterladen:\n\n${skipped.join('\n')}\n`);
  }
}

/**
 * D-P5-1 export delivery: gathers the caller's own subject-access export (via
 * `gatherSubjectData`, B1), renders it (via `renderExportReport`/`renderReadme`, B2), zips
 * it, uploads it to a Cloud-Function-only Storage prefix, and returns a 15-minute signed
 * URL. No role check and no on-behalf-of parameter — see `buildSubjectCtx` above.
 */
export const exportMyData = onSecureCall<void, Promise<ExportMyDataResponse>>('exportMyData',
  { region: REGION, enforceAppCheck: true, memory: '512MiB', timeoutSeconds: 300 },
  async (request) => {
    checkAppCheckToken(request, 'exportMyData');
    checkAuthentication(request, 'exportMyData');

    const uid = request.auth!.uid;
    const db = getFirestore();

    const userSnap = await db.collection(UserCollection).doc(uid).get();
    if (!userSnap.exists) {
      throw new HttpsError('permission-denied', 'No user document for the caller.');
    }
    const userData = userSnap.data();
    const ctx = buildSubjectCtx(uid, userData, await loadFavEmailIfSynthetic(userData));
    // spec 1.228 §4.4: both answers (a fresh or a reused artifact) hand out the caller's whole record
    const logExport = (): Promise<void> => recordServerExport({
      uid, tenantId: ctx.tenantId, kind: 'pdf', feature: 'ownData', pii: true, rows: 1,
      ...originOf(request.rawRequest), impersonatedBy: impersonatorOf(request.auth?.token), functionName: 'exportMyData',
    });

    // One export per hour (D-P5-1) — but the cooldown must not cost the member the export
    // they already paid for: if the artifact from the last hour is still there, hand back a
    // fresh signed URL for it instead of an error. That is what makes a retry (blocked
    // popup, closed tab, expired URL) work.
    const reusable = await findReusableExport(ctx.tenantId, uid);
    if (reusable) {
      const expiresAtMs = Date.now() + SIGNED_URL_TTL_MS;
      const downloadUrl = await signDownloadUrl(reusable, expiresAtMs);
      const sizeBytes = Number(reusable.metadata.size ?? 0);
      logger.info(`exportMyData: uid=${uid} tenant=${ctx.tenantId} reused existing artifact`);
      await logExport();
      return { downloadUrl, expiresAt: new Date(expiresAtMs).toISOString(), sizeBytes };
    }

    const configSnap = await db.collection(AppConfigCollection).doc(ctx.tenantId).get();
    const config = configSnap.exists ? configSnap.data() : undefined;
    const tenantName = String(config?.['appName'] ?? ctx.tenantId);
    const controller = buildController(config, tenantName);

    const bundle = await gatherSubjectData(ctx);

    const zip = new JSZip();
    zip.file('data.json', JSON.stringify(bundle, null, 2));
    zip.file('report.html', renderExportReport(bundle, tenantName));
    zip.file('README.txt', renderReadme(tenantName, controller));

    const storagePath = avatarStoragePath(bundle.full);
    if (storagePath) {
      const avatarBuffer = await fetchAvatarBuffer(storagePath);
      if (avatarBuffer) {
        const dot = storagePath.lastIndexOf('.');
        const ext = dot >= 0 ? storagePath.slice(dot + 1) : 'bin';
        zip.file(`avatar.${ext}`, avatarBuffer);
      }
    }

    await addPersonDocuments(zip, ctx);

    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

    const token = randomUUID();
    const stamp = getTodayStr(DateFormat.StoreDateTime);
    const path = `${exportPrefix(ctx.tenantId, uid)}${stamp}-${token}.zip`;
    // the ZIP carries AHV, dob and IBAN in plaintext: private bucket, never the imgix-readable default one
    const file = privateBucket().file(path);
    await file.save(buf, { contentType: 'application/zip', resumable: false });

    const expiresAtMs = Date.now() + SIGNED_URL_TTL_MS;
    const downloadUrl = await signDownloadUrl(file, expiresAtMs);

    // no PII in logs — uid, tenant and byte count only
    logger.info(`exportMyData: uid=${uid} tenant=${ctx.tenantId} bytes=${buf.length}`);
    await logExport();

    return {
      downloadUrl,
      expiresAt: new Date(expiresAtMs).toISOString(),
      sizeBytes: buf.length,
    };
  },
);
