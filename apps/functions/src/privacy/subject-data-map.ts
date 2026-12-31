import { FieldPath, Filter, getFirestore } from 'firebase-admin/firestore';
import type { DocumentSnapshot, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { ADDRESS_REGISTER_TENANT } from '@okr/shared-constants';
import { AbsenceCollection, CalendarSyncCollection, CallCollection, ContractModel, CourseFinanceSubcollection, CourseModel, ProspectFilesSubcollection, HouseholdCollection, MandateCollection, MemberFeeCollection, PROSPECT_PARENT_PREFIX, TripModel } from '@okr/shared-models';
import type { AvatarInfo, GeneratedInfo, SigningInfo } from '@okr/shared-models';
import { getContractIndex } from '@okr/business-contract-util';
import { getCourseIndex } from '@okr/calendar-course-util';
import { getTripIndex } from '@okr/trip-util';
import { householdRecipientKey } from '@okr/shared-util-core';
import { householdAfterErasure } from '../household/household.logic';
import { callAfterErasure } from '../video/video-call.logic';
import type { ArrayItemAnonymization, Blocker, SubjectCtx, SubjectDataEntry } from './types';

/**
 * D-P5-3 — the single enumeration of every collection that holds personal data.
 *
 * Four features read this table and nothing else: the data export, the erasure
 * preview, the erasure executor and the retention audit. If any of them ever
 * enumerates collections on its own they drift apart within a release; that drift is
 * the entire reason this file exists.
 *
 * ## Reading a row
 * **Call `resolveDocs(entry, ctx)`** — it is the only supported access path and runs
 * `find` → `tenantScope` → `matches` in the pinned order. `find` alone over-fetches on
 * every row that carries a `matches`.
 *
 * - `find`        mostly mirrors the query helpers in `@okr/shared-util-functions` so
 *                 that few new composite indexes are needed.
 * - `tenantScope` how the consumer keeps the result inside `ctx.tenantId`. Required on
 *                 every row because the mechanism differs per collection (`tenants[]`
 *                 array, singular `tenantId`, path segment, or already pinned by
 *                 `find`).
 * - `matches`     present where the subject link is not queryable — the subject sits
 *                 inside an array of embedded `AvatarInfo` maps, or is identified only
 *                 by e-mail inside free text. `find` is then a scan and the consumer
 *                 MUST apply `matches`.
 * - `tier`        the row's legal basis (T1 contract · T2 consent · T3 accounting ·
 *                 T4 legitimate interest). It is the STRICTEST tier any document in the
 *                 row can carry, because the erasure preview offers a whole T2 row for
 *                 immediate deletion. See `DataTier` for why `addresses` is T1.
 * - `onTenantExit` what the lifecycle pipeline does when the subject leaves this tenant.
 *                 No consumer in this slice — declared so the classification is done
 *                 once, next to the row it describes.
 * - `onErasure`   `'anonymize'` is reserved for records under a legal retention duty
 *                 (GebüV / OR Art. 958f) and for club records whose substance belongs
 *                 to the association: amounts, dates and document references stay,
 *                 only the name fields and the person key are overwritten. Everything
 *                 freely deletable is `'delete'`.
 *
 * The pipeline order (query → tenant filter → `matches` → `blocksErasure`) is
 * normative and is specified on `SubjectDataEntry`.
 *
 * ## Key shapes (see `SubjectCtx`)
 * `ctx.personKey` is the raw `persons` doc id and is what `memberKey`, `ownerKey`,
 * `subjectKey`, `authorKey`, `personKey` and every `AvatarInfo.key` store.
 * `ctx.parentKey` is the prefixed `person.<okey>` form and is used ONLY by
 * `addresses.parentKey`, `address-directory.parentKey` and the `avatars` doc id.
 * `ctx.uid` is the Firebase Auth uid = the `users` doc id.
 * `ctx.email` is the login e-mail and is the ONLY handle on `applications`,
 * `esignList.signees[]` and the `logAuth` activities.
 *
 * The bottom of this file lists every Firestore collection deliberately left out and
 * why. Do not remove those comments — the privacy audit grades this file against the
 * live collection list, so an unexplained omission becomes a permanent false finding.
 */

const db = () => getFirestore();

const RETAIN_10Y = { months: 120, legalBasis: 'GebüV / OR Art. 958f — 10 Jahre Aufbewahrungspflicht' } as const;
const KEEP_WHILE_MEMBER = { months: 'indefinite', legalBasis: 'Vertragserfüllung (Mitgliedschaft)' } as const;
/** A video call (spec 1.187): deleted by the Firestore TTL policy on `expireAt` 30 days after it started. */
const CALL_TTL = { months: 1, legalBasis: 'Anrufliste — wird 30 Tage nach dem Anruf automatisch gelöscht' } as const;
const CLUB_RECORD = { months: 'indefinite', legalBasis: 'Vereinsdokumentation (berechtigtes Interesse)' } as const;
const APPLICATION_RECORD = { months: 24, legalBasis: 'Nachweis über das Aufnahmeverfahren — 2 Jahre' } as const;
const SIGNUP_PENDING = { months: 1, legalBasis: 'Bestätigung der Newsletter-Anmeldung — unbestätigte Anmeldungen verfallen nach kurzer Frist' } as const;
/** A newsletter subscription (spec 1.169) rests on double-opt-in consent, not on a membership. */
const CONSENT_UNTIL_WITHDRAWN = {
  months: 'indefinite',
  legalBasis: 'Einwilligung (Newsletter), bis zum Widerruf; danach als Nachweis der Einwilligung aufbewahrt',
} as const;
const LOG_12M = { months: 12, legalBasis: 'Betriebssicherheit und Missbrauchserkennung — 12 Monate' } as const;
const LOG_30D = { months: 1, legalBasis: 'Zustellprotokoll des E-Mail-Anbieters — 30 Tage (TTL)' } as const;
const LOG_24M = { months: 24, legalBasis: 'Nachvollziehbarkeit von Datenänderungen — 24 Monate' } as const;
/**
 * The two high-volume logs (database audit 2026-12-14): sessions (one per app start, scs 11k a month)
 * and the activity log. Kept only as long as they help find a fault or a misuse; `logRetention`
 * deletes older entries every night.
 */
const LOG_3M = { months: 3, legalBasis: 'Betriebssicherheit und Missbrauchserkennung — 3 Monate' } as const;
const LOG_6M = { months: 6, legalBasis: 'Nachvollziehbarkeit von Datenänderungen — 6 Monate' } as const;
/**
 * Device push tokens (spec 1.127, `pruneStalePushTokens`): deleted 60 days after the last refresh
 * (every app start refreshes it) — 2 months, rounded up from 60 days.
 */
const PUSH_TOKEN_60D = {
  months: 2,
  legalBasis: 'Zustellung von Push-Mitteilungen — 60 Tage nach der letzten Nutzung der App gelöscht',
} as const;
/**
 * Passkeys (spec 1.120): kept until the member removes one in their profile, an admin revokes it
 * (lost device), or the login is deleted.
 */
/** Contacts mirror (spec 1.159): an app password lives until it is revoked or replaced. */
const CARDDAV_UNTIL_REVOKED = {
  months: 'indefinite',
  legalBasis: 'Adressbuch auf Mac und iPhone — bis du das Passwort widerrufst oder ein neues erstellst',
} as const;
/** Contacts mirror (spec 1.159): a card is rewritten or removed at every rebuild (weekly by default). */
const CARDDAV_BOOK = {
  months: 'indefinite',
  legalBasis: 'Anruferkennung im Adressbuch des Kontoinhabers — solange der Kontakt in der App geführt wird',
} as const;

/** Tresor (spec 1.196): the person's own keys and vault, kept while they use it. */
const VAULT_WHILE_USED = {
  months: 'indefinite',
  legalBasis: 'Tresor — bis du ihn nicht mehr nutzt, den Verein verlässt oder dein Konto gelöscht wird',
} as const;
/** Calendar sync (spec 1.244): the Google connection the member switched on themselves. */
const CALENDAR_SYNC_UNTIL_DISCONNECTED = {
  months: 'indefinite',
  legalBasis: 'Kalender synchronisieren — bis du die Verbindung trennst, den Verein verlässt oder dein Konto gelöscht wird',
} as const;
const PASSKEY_UNTIL_REMOVED = {
  months: 'indefinite',
  legalBasis: 'Anmeldung mit Passkey — bis du den Passkey entfernst oder dein Konto gelöscht wird',
} as const;

/**
 * Reads a (possibly dotted) `AvatarInfo[]` field and tells whether the subject is in it.
 *
 * A missing `modelType` is read as `'person'`. This is defensive, not required by any
 * current writer: `AVATAR_INFO_SHAPE.modelType` defaults to `'person'`, the section
 * people-list writer sets it explicitly on both branches
 * (`model-select.service.ts:67,78`), and `group.util.ts:51` ignores `modelType`
 * altogether. Treating an absent value as a non-person would silently drop such a
 * document from both export and erasure, which is the wrong way to be wrong.
 */
function avatarArrayHolds(doc: DocumentSnapshot, field: string, personKey: string): boolean {
  if (!personKey) return false;
  const list = doc.get(field) as AvatarInfo[] | undefined;
  return Array.isArray(list) && list.some((a) => a?.key === personKey && (a?.modelType ?? 'person') === 'person');
}

/**
 * The same question for an array of WRAPPERS around an `AvatarInfo` — `attendees[].person`,
 * `agenda[].owner`. `avatarArrayHolds` cannot answer it: the element is not the avatar, it
 * is a record that carries one alongside its own fields (an attendance state, an agenda item).
 */
function nestedAvatarArrayHolds(doc: DocumentSnapshot, field: string, prop: string, personKey: string): boolean {
  if (!personKey) return false;
  const list = doc.get(field) as Record<string, AvatarInfo | undefined>[] | undefined;
  return Array.isArray(list) && list.some((el) => {
    const avatar = el?.[prop];
    return avatar?.key === personKey && (avatar?.modelType ?? 'person') === 'person';
  });
}

/**
 * Every identity field of a SINGLE embedded `AvatarInfo` (`requestedBy`, `lockedBy`,
 * `attendanceConfirmedBy`) as dotted anonymize paths: `key`, both names, `label` (often the display
 * name) and the type tags — the same set `pseudonymiseElementAvatars` clears for array elements.
 * `name2` takes the pseudonym; the executor only touches the group when its `.key` is the subject's.
 */
function avatarPaths(field: string): string[] {
  return ['key', 'name1', 'name2', 'label', 'type', 'subType'].map((p) => `${field}.${p}`);
}

/**
 * The entries `<name>` of a map that name the subject: their key is in the entry `<name><suffix>`
 * (the picked records in the answers of a form, `coach` + `coachKey`).
 */
export function namesOfKey(map: unknown, suffix: string, personKey: string): string[] {
  if (!personKey || map === null || typeof map !== 'object') return [];
  const entries = map as Record<string, unknown>;
  return Object.keys(entries).filter((name) => typeof entries[name] === 'string' && entries[`${name}${suffix}`] === personKey);
}

/** What a generated contract file (spec 1.246) says about the subject; undefined = nothing. */
function generatedAbout(generated: Partial<GeneratedInfo> | undefined, personKey: string): Partial<GeneratedInfo> | undefined {
  if (!generated || !personKey) return undefined;
  const isSubject = (avatar: AvatarInfo | undefined) => avatar?.key === personKey && (avatar.modelType ?? 'person') === 'person';
  const { recipient, contact, sender } = generated;
  const signers = (generated.signers ?? []).filter((signer) => isSubject(signer?.person));
  const answers = namesOfKey(generated.answers, 'Key', personKey)
    .flatMap((name) => [name, `${name}Key`]).map((key) => [key, generated.answers?.[key]]);
  const about: Partial<GeneratedInfo> = {
    ...(isSubject(recipient) && { recipient }),
    ...(isSubject(contact) && { contact }),
    ...(isSubject(sender) && { sender }),
    ...(signers.length > 0 && { signers }),
    ...(answers.length > 0 && { answers: Object.fromEntries(answers) }),
  };
  return Object.keys(about).length > 0 ? about : undefined;
}

const isContractParty = (partyPersonKeys: unknown, personKey: string) =>
  !!personKey && Array.isArray(partyPersonKeys) && partyPersonKeys.includes(personKey);

/** A party gets the whole record. Anybody else named in the file gets only what it says about them. */
function contractDocumentExport(doc: Record<string, unknown>, { personKey, uid }: SubjectCtx): Record<string, unknown> {
  const signing = doc['signing'] as SigningInfo | undefined;
  const isOwnStart = !!uid && signing?.startedBy === uid;
  if (isContractParty(doc['partyPersonKeys'], personKey)) {
    if (!signing || isOwnStart) return doc;
    // who sent it is another person
    const { startedBy: _startedBy, ...others } = signing;
    return { ...doc, signing: others };
  }
  const { okey, title, version, dateOfDocCreation } = doc;
  const generated = generatedAbout(doc['generated'] as GeneratedInfo | undefined, personKey);
  return {
    okey, title, version, dateOfDocCreation, ...(generated && { generated }),
    ...(isOwnStart && { signing: { startedAt: signing.startedAt, startedBy: signing.startedBy } }),
  };
}

/**
 * Whether the subject has an entry in `CalEventModel.attendance`, a map keyed by personKey whose
 * values carry the `AvatarInfo` in `person`. The key is the contract; the embedded avatar is checked
 * as well so a differently keyed legacy entry is not missed. An entry the subject merely WROTE
 * (`by` = their personKey, on somebody else's entry) counts too: it is their identifier.
 */
function attendanceHolds(doc: DocumentSnapshot, personKey: string): boolean {
  if (!personKey) return false;
  const map = doc.get('attendance') as Record<string, { person?: AvatarInfo } | undefined> | undefined;
  if (map === null || typeof map !== 'object') return false;
  return map[personKey] !== undefined
    || Object.values(map).some((e) => (e?.person?.key === personKey && (e.person.modelType ?? 'person') === 'person')
      // the writer of somebody else's entry (`AttendanceEntry.by`, a raw personKey)
      || (e as { by?: string } | undefined)?.by === personKey);
}

/**
 * `blocksTiers: ['T1', 'T3']` — an unpaid record needs the debtor reachable (contract
 * tier) and the accounting record intact (retention tier). It says nothing about the
 * member's avatar or their voluntarily shared birthday, which stay erasable on demand.
 */
function blockOpenInvoice(count: number, detail: string): Blocker | undefined {
  return count === 0 ? undefined : { code: 'openInvoice', count, detail, blocksTiers: ['T1', 'T3'] };
}

/** e-mail-shaped runs of text; `:` and whitespace terminate a token. */
const EMAIL_TOKEN = /[^\s:,;<>()"']+@[^\s:,;<>()"']+/g;

/**
 * Whether a free-text activity payload names exactly this e-mail.
 *
 * Must not be a substring test: the payload formats are
 * `${loginEmail}: SUCCESS` / `${loginEmail}: ERROR: …` (auth.service.ts:68,72) and
 * `'on url: ' + email` / `'on menu: ' + email` (logout.page.ts:32, menu.store.ts:278),
 * so the e-mail is sometimes a prefix and sometimes a suffix. A plain `includes` would
 * make `johans@scs.ch` match a request for `hans@scs.ch`.
 */
function payloadNamesEmail(payload: string, email: string): boolean {
  if (!email) return false;
  // Lowercased here rather than trusting ctx.email: SubjectCtx documents the invariant
  // but nothing enforces it, and a mixed-case ctx would silently match nothing.
  const wanted = email.toLowerCase();
  const tokens = payload.toLowerCase().match(EMAIL_TOKEN) ?? [];
  return tokens.some((t) => t.replace(/[.,;]+$/, '') === wanted);
}

/**
 * Whether an expense still has an open accounting entry.
 *
 * Settled == booked (`bookingKey`) or terminal ('done' | 'cancelled'). Accepting the status
 * too means an expense settled before `bookingKey` existed clears instead of blocking forever,
 * which is the same never-satisfiable-predicate shape C1 was about. A failed OCR (`ocrError`)
 * clears too: it is a dead end the member cannot influence.
 */
function expenseIsOpen(bookingKey: string, status: string, ocrError = ''): boolean {
  return !bookingKey && status !== 'done' && status !== 'cancelled' && !ocrError;
}

// ─────────────────────────── prospects: the two-hop resolver (C5 §4) ────────────────────────────
// A prospect is a natural person who signed up on kring.ch. They have no uid and no personKey, so
// like `applications` they are reachable by e-mail alone — except that a prospect's e-mail is
// deliberately NOT a field on the prospect: it is an `addresses` document with
// `parentKey = 'prospect.<okey>'`, in the same PII vault, under the same rules, as every other
// contact datum (C5 §5). One `where('email','==',ctx.email)` therefore cannot reach the prospect,
// and no `matches` post-filter can rescue it — the hop addresses → parentKey → prospects has to
// happen before the prospects query exists at all. That is what `SubjectDataEntry.resolve` is for.

/** Firestore caps a disjunctive `in` at 30 values. Prospect key sets are tiny; chunk rather than truncate. */
const IN_CHUNK = 30;

/**
 * Someone else's file transfer as the subject's data export lists it (spec 1.115 §7.1): exactly
 * what the recipient's transfer page shows them, plus their own recipient entry. Built field by
 * field on purpose — never spread the document: `recipients[]` holds the other recipients' names
 * and outside addresses, `tokenHashes`/`passwordHash` are credentials, `files[].path` a bucket path.
 */
export function receivedFileTransfer(doc: Record<string, unknown>, ctx: SubjectCtx): Record<string, unknown> {
  const recipients = Array.isArray(doc['recipients']) ? doc['recipients'] as Record<string, unknown>[] : [];
  const own = recipients.find((r) => r !== null && typeof r === 'object' && r['personKey'] === ctx.personKey);
  const files = Array.isArray(doc['files']) ? doc['files'] as Record<string, unknown>[] : [];
  return {
    okey: String(doc['okey'] ?? ''),
    senderName: String(doc['senderName'] ?? ''),
    message: String(doc['message'] ?? ''),
    files: files.map((f) => ({ name: String(f?.['name'] ?? ''), size: Number(f?.['size'] ?? 0), contentType: String(f?.['contentType'] ?? '') })),
    createdAt: String(doc['createdAt'] ?? ''),
    expiresAt: String(doc['expiresAt'] ?? ''),
    state: String(doc['state'] ?? ''),
    recipientName: String(own?.['name'] ?? ''),
    viaGroupKeys: Array.isArray(own?.['viaGroupKeys']) ? own['viaGroupKeys'] as string[] : [],
  };
}

function chunk<T>(items: T[], size = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Hop 1 — every `addresses.parentKey` of the form `prospect.<okey>` that carries this e-mail.
 *
 * An equality query is correct here, unlike on `applications`: `submitProspect` lowercases the
 * address before writing it (`business/index.ts`) and `SubjectCtx.email` is lowercased by contract,
 * so the two forms cannot disagree. If a second writer of prospect addresses ever appears, it must
 * normalize too — or this becomes a scan, as `applications` already is.
 */
/**
 * The subject's e-mail when it may link records that hold nothing but an e-mail (delivery events,
 * prospects, the legacy address log) — the login address only; '' for a self-edited favourite
 * (see `SubjectCtx.emailFromFavourite`).
 */
export function linkingEmail(ctx: SubjectCtx): string {
  return ctx.emailFromFavourite ? '' : ctx.email;
}

async function prospectParentKeys(ctx: SubjectCtx): Promise<string[]> {
  if (!linkingEmail(ctx)) return [];
  const snap = await db().collection('addresses')
    .where('addressChannel', '==', 'email')
    .where('email', '==', ctx.email)
    // this tenant's prospects only: an erasure or export here must not link another tenant's lead
    .where('tenants', 'array-contains', ctx.tenantId)
    .get();
  const prefix = `${PROSPECT_PARENT_PREFIX}.`;
  return [...new Set(snap.docs
    .map((d) => (d.get('parentKey') as string | undefined) ?? '')
    .filter((k) => k.startsWith(prefix)))];
}

/** The `activities.scope` values that log something ABOUT a prospect (`AddressService`, marketing agent). */
const PROSPECT_ACTIVITY_SCOPES = ['address', 'marketing-agent'] as const;

/** The prospect keys `activities.resolve` found for a subject, read back by its `matches` (same ctx object). */
const PROSPECT_KEYS_BY_CTX = new WeakMap<SubjectCtx, string[]>();

/**
 * Whether an activity payload is about one of these prospects: `prospect.<okey>` followed by nothing or
 * `:` (the address log), or the bare okey as the whole payload (the marketing agent's audit row). An exact
 * comparison, never `includes` — a longer okey must not match a shorter one.
 */
export function payloadNamesProspect(payload: string, prospectKeys: readonly string[]): boolean {
  const prefix = `${PROSPECT_PARENT_PREFIX}.`;
  return prospectKeys.some((key) => payload === key || payload === key.slice(prefix.length) || payload.startsWith(`${key}:`));
}

/**
 * Whether a legacy address-log payload names this e-mail as its value. The phase-1 / old-client formats of
 * `AddressService` are `<okey>: <channel>/<value>` (create, delete) and `<okey>: <channel> = <value>` (update);
 * EMAIL_TOKEN would read `email/anna@x.ch` as one token, so the value is cut out and compared whole,
 * case-insensitively — exact, never a substring test (final review 1.192 I1).
 */
export function addressPayloadNamesEmail(payload: string, email: string): boolean {
  if (!email) return false;
  const value = /^[^:]*: [a-z]+(?:\/| = )(.*)$/i.exec(payload)?.[1];
  return !!value && value.trim().toLowerCase() === email.toLowerCase();
}

/** The `household.<okey>` recipient keys of these household okeys, each once (spec 1.168). */
export function householdRecipientKeysOf(okeys: string[]): string[] {
  return [...new Set(okeys.filter((okey) => okey !== ''))].map(householdRecipientKey);
}

/** The documents, each id once, in first-seen order. */
export function dedupeById<T extends { id: string }>(docs: T[]): T[] {
  const seen = new Set<string>();
  return docs.filter((doc) => (seen.has(doc.id) ? false : (seen.add(doc.id), true)));
}

async function docsByIds(collection: string, ids: string[]): Promise<QueryDocumentSnapshot[]> {
  const snaps = await Promise.all(chunk(ids).map((ids) =>
    db().collection(collection).where(FieldPath.documentId(), 'in', ids).get()));
  return snaps.flatMap((s) => s.docs);
}

async function docsByParentKeys(parentKeys: string[]): Promise<QueryDocumentSnapshot[]> {
  const snaps = await Promise.all(chunk(parentKeys).map((keys) =>
    db().collection('addresses').where('parentKey', 'in', keys).get()));
  return snaps.flatMap((s) => s.docs);
}

/**
 * Every spelling of the subject's e-mail as it may be stored on a provider event: `ctx.email` (lowercase by
 * contract) plus the raw `email` of their own and their prospects' e-mail address docs (events keep the address as
 * sent). Distinct, at most what `in` allows per query (chunked by the caller).
 */
async function emailSpellings(ctx: SubjectCtx): Promise<string[]> {
  if (!linkingEmail(ctx)) return [];
  const own = await db().collection('addresses')
    .where('parentKey', '==', ctx.parentKey)
    .where('addressChannel', '==', 'email')
    .get();
  const prospectKeys = await prospectParentKeys(ctx);
  const prospect = prospectKeys.length === 0 ? [] : (await docsByParentKeys(prospectKeys))
    .filter((d) => d.get('addressChannel') === 'email');
  const raw = [...own.docs, ...prospect]
    .map((d) => String(d.get('email') ?? '').trim())
    .filter((e) => e !== '' && e.toLowerCase() === ctx.email.toLowerCase());
  return [...new Set([ctx.email, ...raw])];
}

export const SUBJECT_DATA_MAP: readonly SubjectDataEntry[] = [
  // ─────────────────────────────── identity & consent ───────────────────────────────
  {
    collection: 'persons',
    dataClass: 'identity',
    tier: 'T1',
    onTenantExit: 'detach',   // D-L2: shared across tenancies — strip the tenant, hard-delete only when tenants[] empties
    // `okey` is the document id and is stripped before every write — it is NOT a field,
    // so this must be a documentId() query, not `where('okey', '==', …)`.
    find: (c: SubjectCtx) => db().collection('persons').where(FieldPath.documentId(), '==', c.personKey),
    tenantScope: 'tenantsArray',
    // `externalIds` (spec 1.132 §5.4/§13: the J+S-Personennummer `js`, scoped Fremdsystem-Kennungen
    // like `bexio_<accountingTenantId>`) is a plain field of this document, so the row already
    // covers it: `onExport: 'full'` hands the member their own identifiers verbatim and
    // `onErasure: 'delete'` removes them with the document. There is deliberately no second row —
    // the identifiers are not replicated anywhere else (the AWK export carries the number only
    // transiently, never stored).
    onExport: 'full',
    onErasure: 'delete',          // only reached when tenants[] empties — see erasure executor
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'users',
    // Classified as `consent` because this doc is the only place the consent evidence
    // lives (policyAcceptedVersion/At, plus the usage* privacy flags).
    // It also carries loginEmail, names, roles and UI preferences, all exported in full.
    dataClass: 'consent',
    tier: 'T1',
    onTenantExit: 'detach',   // D-L2: shared across tenancies — strip the tenant, hard-delete only when tenants[] empties
    find: (c: SubjectCtx) => db().collection('users').where(FieldPath.documentId(), '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'users/fcmTokens',
    dataClass: 'log',
    tier: 'T1',
    onTenantExit: 'retain',   // no tenant dimension of its own; the tokens die with the users doc
    // Deleting `users/{uid}` does NOT cascade to its subcollections, so the device push
    // tokens would outlive the account without this row (firestore.rules:201).
    find: (c: SubjectCtx) => db().collection('users').doc(c.uid).collection('fcmTokens'),
    tenantScope: 'none',          // path is already pinned to the subject's uid
    onExport: 'none',             // a push token is a device credential, not useful to the member
    onErasure: 'delete',
    retention: PUSH_TOKEN_60D,
  },
  {
    // `SeenCollection`: the subcollection `users/{uid}/seen/{parentKey}` (SeenModel) — "I have
    // opened this event", a count per parent key. Same shape and fate as fcmTokens: pinned to
    // the uid, no tenant dimension, and it would outlive a deleted users doc without this row.
    collection: 'seen',
    dataClass: 'log',
    tier: 'T1',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('users').doc(c.uid).collection('seen'),
    tenantScope: 'none',
    onExport: 'none',             // which events a member opened is a UI convenience, not a record
    onErasure: 'delete',
    retention: LOG_12M,
  },
  {
    // `BadgeCollection`: the subcollection `users/{uid}/badge/counts` (BadgeCountsModel, spec
    // 1.127 §3.7) — derived badge counts. Same shape and fate as `seen`: pinned to the uid, no
    // tenant dimension, and it would outlive a deleted users doc without this row.
    collection: 'badge',
    dataClass: 'log',
    tier: 'T1',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('users').doc(c.uid).collection('badge'),
    tenantScope: 'none',
    onExport: 'none',             // derived counters, not a record about the member
    onErasure: 'delete',
    retention: LOG_12M,
  },
  {
    // `PasskeyCollection` (spec 1.120): one WebAuthn credential per device — uid, rpId, the PUBLIC
    // key, counter, aaguid, a device label, created/last-used. No biometrics ever reach us.
    // Server-only (rules deny all client access); the `passkey` callable writes `tenants: [tenantId]`
    // of the app the passkey was made in, and its rpId is that app's host, so it is useless outside
    // that tenancy.
    collection: 'passkeys',
    dataClass: 'identity',
    tier: 'T1',
    onTenantExit: 'delete',   // bound to the tenant app's host — no other tenancy can use it
    find: (c: SubjectCtx) => db().collection('passkeys').where('uid', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // public key + label + timestamps: nothing secret, and the member's own record
    onErasure: 'delete',
    retention: PASSKEY_UNTIL_REMOVED,
  },
  {
    collection: 'avatars',
    dataClass: 'identity',
    tier: 'T2',   // a picture is voluntary (spec §3) — erasable while the membership runs
    onTenantExit: 'detach',   // D-L2: shared across tenancies — strip the tenant, hard-delete only when tenants[] empties; D-L3 is satisfied by the detach
    // the avatar doc id is the PREFIXED key, either bare (`person.<okey>`, the shared
    // default) or tenant-scoped (`<tenant>.person.<okey>`, this tenant's own picture) —
    // see avatar.util.avatarDocId. Both belong to the subject.
    find: (c: SubjectCtx) => db().collection('avatars')
      .where(FieldPath.documentId(), 'in', [c.parentKey, `${c.tenantId}.${c.parentKey}`]),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },

  // ────────────────────────────────── the PII vault ─────────────────────────────────
  {
    collection: 'addresses',
    dataClass: 'contact',
    tier: 'T1',   // strictest tier wins: the favorite contact address is contract data, the dob address is not
    onTenantExit: 'detach',   // D-L2: shared across tenancies — strip the tenant, hard-delete only when tenants[] empties
    find: (c: SubjectCtx) => db().collection('addresses').where('parentKey', '==', c.parentKey),
    // The subject's own vault, PLUS the vault of any prospect record they created before they had
    // an account (C5 §5 — a lead's e-mail is an address, not a field). Without the second half a
    // prospect address outlives the prospect row that `onErasure: 'delete'` removes: contact data
    // surviving an erasure, orphaned, which is precisely what D-P5-3 exists to prevent.
    resolve: async (c: SubjectCtx) => {
      const own = await db().collection('addresses').where('parentKey', '==', c.parentKey).get();
      const prospectKeys = await prospectParentKeys(c);
      if (prospectKeys.length === 0) return own.docs;
      const fromProspects = await docsByParentKeys(prospectKeys);
      return [...own.docs, ...fromProspects];
    },
    tenantScope: 'tenantsArray',
    onExport: 'full',             // D-P5-1: the sanctioned vault egress
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'address-directory',
    dataClass: 'contact',
    tier: 'T1',
    onTenantExit: 'delete',   // one projection doc per tenant — this tenant's copy goes
    // derived projection of `addresses` — never exported (it would duplicate the vault
    // rows) but it MUST be erased, otherwise contact data survives the deletion.
    find: (c: SubjectCtx) => db().collection('address-directory').where('parentKey', '==', c.parentKey),
    tenantScope: 'tenantsArray',
    onExport: 'none',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },

  {
    // Spec 1.164: a postal address of a person is a register location (`tenants: ['address-register']`,
    // keyed by EGAID, coordinates). It is a HOME address, reachable only through the subject's own
    // vault rows (`addresses.locationKey`). Club venues (any other `tenants`) are not personal data
    // and are filtered out by `matches`. The document is shared by every household at that address
    // and carries no name, so erasure retains it: the person-to-place link is the vault row, which
    // the `addresses` row erases. An orphaned register location is public geographic data.
    collection: 'locations',
    dataClass: 'contact',
    tier: 'T1',
    onTenantExit: 'retain',   // shared register document; the link (vault row) is detached/erased by the addresses row
    find: (c: SubjectCtx) => db().collection('locations').where('tenants', 'array-contains', ADDRESS_REGISTER_TENANT),   // over-fetches: use resolve
    resolve: async (c: SubjectCtx) => {
      const own = await db().collection('addresses').where('parentKey', '==', c.parentKey).get();
      const keys = [...new Set(own.docs
        .filter((d) => d.get('addressChannel') === 'postal')
        .map((d) => (d.get('locationKey') as string | undefined) ?? '')
        .filter((k) => k !== ''))];
      return keys.length === 0 ? [] : docsByIds('locations', keys);
    },
    tenantScope: 'none',
    matches: (d: DocumentSnapshot) => ((d.get('tenants') as string[] | undefined) ?? []).includes(ADDRESS_REGISTER_TENANT),
    onExport: 'full',
    onErasure: 'retain',
    retention: KEEP_WHILE_MEMBER,
  },

  // ───────────────────────────── memberships & relations ────────────────────────────
  {
    collection: 'memberships',
    dataClass: 'membership',
    tier: 'T1',
    onTenantExit: 'anonymize',   // spec §10: the membership record stays as club history, the member fields go
    // memberKey holds the RAW person okey; memberModelType disambiguates the
    // person/org/group key collision (see getAllMembershipsOfMember).
    find: (c: SubjectCtx) => db().collection('memberships')
      .where('memberKey', '==', c.personKey)
      .where('memberModelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    // Declared for `onTenantExit: 'anonymize'`, NOT for `onErasure` (which deletes the
    // row outright when the member asks). The lifecycle pipeline keeps the membership as
    // club history and overwrites exactly these fields — every one of them is a copy of
    // person data (spec §10 lists them). `memberIsDeceased` is deliberately absent: it is
    // a boolean, overwriting it would corrupt the deceased-list filter, and a flag with
    // no name and no key beside it identifies nobody.
    anonymizeFields: [
      'memberKey', 'memberName1', 'memberName2', 'memberNickName', 'memberAbbreviation',
      'memberBirthYear', 'memberDeathYear', 'memberZipCode', 'memberBexioId', 'memberId',
    ],
    retention: KEEP_WHILE_MEMBER,
    blocksErasure: (docs) => {
      const active = docs.filter((d) => (d.get('dateOfExit') ?? '') === '');
      return active.length === 0 ? undefined : {
        code: 'activeMembership', count: active.length,
        detail: 'Du hast eine laufende Mitgliedschaft. Solange sie besteht, brauchen wir deine Daten, um sie zu führen. Bitte tritt zuerst aus, dann können wir deine Daten löschen.',
        // Art. 17 I/III GDPR makes erasure conditional, not all-or-nothing: the contract
        // tier is refusable, the consent tier is not. Without this the preview tells the
        // member "no" about their avatar too — data they are entitled to have erased
        // while the membership runs.
        blocksTiers: ['T1'],
      };
    },
  },
  {
    collection: 'ownerships',
    dataClass: 'membership',
    tier: 'T1',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('ownerships')
      .where('ownerKey', '==', c.personKey)
      .where('ownerModelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'workrels',
    dataClass: 'membership',
    tier: 'T1',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('workrels')
      .where('subjectKey', '==', c.personKey)
      .where('subjectModelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'personal-rels',
    dataClass: 'membership',
    tier: 'T1',
    onTenantExit: 'delete',
    // a person appears on either side of the relation
    find: (c: SubjectCtx) => db().collection('personal-rels').where(Filter.or(
      Filter.where('subjectKey', '==', c.personKey),
      Filter.where('objectKey', '==', c.personKey),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'invitations',
    dataClass: 'membership',
    tier: 'T1',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('invitations').where(Filter.or(
      Filter.where('inviteeKey', '==', c.personKey),
      Filter.where('inviterKey', '==', c.personKey),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    // The subject as the GRANTEE who answered someone else's invitation under a Vollmacht (spec
    // 1.180): `actedByKey` is their stamp on the invitee's record. That invitation is the invitee's
    // and is never deleted with the grantee; only the stamp is cleared. An invitation the subject
    // also sent or received is deleted in step 1 first, so step 2b no longer finds it. Open: the
    // data export does not list these invitations (as for file-transfer recipients).
    anonymizeArrayItems: {
      find: (c: SubjectCtx) => db().collection('invitations').where('actedByKey', '==', c.personKey),
      arrayField: '',
      keyProp: 'actedByKey',
      clearProps: ['actedByKey'],
    },
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'responsibilities',
    dataClass: 'membership',
    tier: 'T4',   // the function history is the association's record
    onTenantExit: 'anonymize',
    // responsibleAvatar / delegateAvatar are documented as "Person or Group", so the
    // polymorphic key needs the modelType predicate — without it a group whose key
    // collides with the person key gets its name anonymized.
    find: (c: SubjectCtx) => db().collection('responsibilities').where(Filter.or(
      Filter.and(
        Filter.where('responsibleAvatar.key', '==', c.personKey),
        Filter.where('responsibleAvatar.modelType', '==', 'person'),
      ),
      Filter.and(
        Filter.where('delegateAvatar.key', '==', c.personKey),
        Filter.where('delegateAvatar.modelType', '==', 'person'),
      ),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    // the function/role history belongs to the association; only the name goes
    onErasure: 'anonymize',
    anonymizeFields: [
      'responsibleAvatar.key', 'responsibleAvatar.name1', 'responsibleAvatar.name2',
      'delegateAvatar.key', 'delegateAvatar.name1', 'delegateAvatar.name2',
    ],
    retention: CLUB_RECORD,
  },
  {
    collection: 'groups',
    dataClass: 'membership',
    tier: 'T1',   // administering a group is an organizational role, never voluntary
    onTenantExit: 'anonymize',   // remove the subject from admins[]; the group stays
    // `admins` is an array of embedded AvatarInfo maps — not queryable, hence the scan
    find: (c: SubjectCtx) => db().collection('groups').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => avatarArrayHolds(doc, 'admins', c.personKey),
    onExport: 'none',             // group membership is already covered by `memberships`
    onErasure: 'anonymize',
    anonymizeFields: ['admins'],  // remove the matching array element, keep the group
    retention: CLUB_RECORD,
    // Correct ONLY because blocksErasure runs after `matches` (contract step 4): every
    // doc reaching it is a group the subject actually administers, so <= 1 admin means
    // they are the last one. On the raw scan this would fire on every admin-less group
    // in the tenant and block erasure for everybody, forever.
    blocksErasure: (docs) => {
      const orphaned = docs.filter((d) => ((d.get('admins') as unknown[] | undefined) ?? []).length <= 1);
      return orphaned.length === 0 ? undefined : {
        code: 'soleAdmin', count: orphaned.length,
        detail: 'Du bist die einzige Person, die eine deiner Gruppen verwalten kann. Bitte gib diese Aufgabe zuerst an jemanden ab, sonst bleibt die Gruppe ohne Verwaltung zurück.',
        blocksTiers: ['T1'],   // the role has to be handed over; the avatar is unrelated
      };
    },
  },
  {
    // A training course (spec 1.132). The persons are the trainers and the responsible persons:
    // embedded `AvatarInfo` arrays (not queryable) plus the server-maintained key mirrors
    // `trainerKeys` (trainers + responsibles) and `responsibleKeys`. The mirrors are queryable with
    // `array-contains`, but they lag until `onCourseDocWritten` has run and are empty on a legacy doc,
    // so the row scans the tenant and matches on the arrays — the source of truth — like `groups`.
    // Classified like `groups`, not like `calevents`: a trainer is an organizational role assigned by
    // the club, never voluntary (T1), and the course itself (name, dates, group) is the club's record,
    // so erasure removes the person and keeps the course.
    collection: 'courses',
    dataClass: 'membership',
    tier: 'T1',
    onTenantExit: 'anonymize',   // remove the subject from trainers[] / responsiblePersons[]; the course stays
    find: (c: SubjectCtx) => db().collection('courses').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => avatarArrayHolds(doc, 'trainers', c.personKey)
      || avatarArrayHolds(doc, 'responsiblePersons', c.personKey)
      || (!!c.personKey && doc.get('lockedBy.key') === c.personKey),   // who froze the course
    // 'index', not 'full' (cf. `calevents`): the document names the other trainers as well.
    onExport: 'index',
    indexFields: { title: 'name', date: 'startDate', route: '/course/table' },   // + '/<okey>' = the course table page
    onErasure: 'anonymize',
    // The mirrors are cleared in the same write, so the rules stop honouring the subject at once
    // instead of waiting for the trigger. Plain string arrays: the element is dropped when it equals the key.
    anonymizeFields: ['trainers', 'responsiblePersons', 'trainerKeys', 'responsibleKeys', ...avatarPaths('lockedBy')],
    // `index` ('… t:<trainer name2,…>') copies the trainers' family names: rebuilt from the
    // remaining trainers with the builder the client uses on save, so the erased name does not survive in it.
    recomputeDerived: (d) => ({ index: getCourseIndex({ ...new CourseModel(''), ...d } as CourseModel) }),
    retention: CLUB_RECORD,
  },
  {
    // `courses/{key}/finance/settings` (CourseFinanceModel): `eligible[].person` with an optional own
    // compensation rate — personal data with wage character (spec §13), readable only by the course's
    // responsible persons. Reached through the tenant's courses (a subcollection does not cascade and
    // carries no `tenants` of its own); `matches` finds a person who is ONLY in `eligible` or only
    // `requestedBy`. The document also lists everybody else's rate, so it is never exported verbatim
    // (`onExport: 'none'`): the subject's own compensation is exported through the `bookings` row
    // (counterparty), which is where it is paid and retained.
    // Tier T3 / `anonymize`: the amounts feed bookings under the 10-year duty (OR Art. 958f), and the
    // settings are the audit trail for them, so the document is kept; only the person is cut loose —
    // the element and its rate stay, the avatar is pseudonymised (see `ELEMENT_AVATAR_PATH`), the
    // same fate as `bookings.counterparty`.
    collection: 'courses/finance',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    // `find` is only the narrow, tenant-bounded shape (cf. `prospects`); `resolve` is the access path.
    find: (c: SubjectCtx) => db().collection('courses').where('tenants', 'array-contains', c.tenantId),
    resolve: async (c: SubjectCtx) => {
      const courses = await db().collection('courses').where('tenants', 'array-contains', c.tenantId).get();
      const finance = await Promise.all(courses.docs.map((d) => d.ref.collection(CourseFinanceSubcollection).get()));
      return finance.flatMap((q) => q.docs);
    },
    tenantScope: 'none',          // the tenant filter is the courses query in `resolve`
    matches: (doc, c) => nestedAvatarArrayHolds(doc, 'eligible', 'person', c.personKey)
      || doc.get('requestedBy.key') === c.personKey,
    onExport: 'none',
    onErasure: 'anonymize',
    anonymizeFields: ['eligible[].person', ...avatarPaths('requestedBy')],
    retention: RETAIN_10Y,
  },
  {
    collection: 'competition-levels',
    dataClass: 'identity',
    tier: 'T1',
    onTenantExit: 'delete',
    // holds a plain-text dateOfBirth replica (inventory §5, sensitivity high)
    find: (c: SubjectCtx) => db().collection('competition-levels').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'applications',
    dataClass: 'identity',
    tier: 'T1',   // pre-contractual (Art. 6 I b covers the admission procedure)
    onTenantExit: 'delete',   // the admission record's purpose ends with the membership it led to
    // Self-submitted membership application: ssnId + dateOfBirth + parent contact — the
    // most sensitive record in the inventory. `personKey` is only filled once the
    // application is converted into a person, so a pending or rejected application is
    // reachable by e-mail ALONE, and those are exactly the people whose data is most
    // sensitive and who never became members.
    //
    // It is a tenant scan rather than `where('email','==',ctx.email)` because
    // ApplicationModel.email is stored AS TYPED — nothing normalizes it on write, and
    // getApplicationIndex does not include it either. An equality query with the
    // contractually lowercased ctx.email silently misses `Hans.Muster@example.ch`, and
    // no post-filter can rescue a document the query never fetched. Applications are
    // low-cardinality (membership applications for one club), so the scan is cheap; the
    // real fix is to normalize on write and add an `emailLower` field, after which this
    // collapses to an equality.
    find: (c: SubjectCtx) => db().collection('applications').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    // Guards the empty-string case: DEFAULT_KEY is '' and an empty ctx.personKey would
    // otherwise match every unconverted application in the tenant.
    matches: (doc, c) => (!!c.personKey && doc.get('personKey') === c.personKey)
      || (!!c.email && String(doc.get('email') ?? '').toLowerCase() === c.email.toLowerCase()),
    onExport: 'full',
    onErasure: 'delete',
    retention: APPLICATION_RECORD,
  },
  {
    collection: 'newsletterSubscriptions',
    dataClass: 'identity',
    tier: 'T2',   // consent (double opt-in) is the legal basis — withdrawable at any time (spec 1.169)
    onTenantExit: 'delete',
    // personName / groupName are denormalised copies; confirmedAt / importOptinAt are the consent evidence.
    find: (c: SubjectCtx) => db().collection('newsletterSubscriptions').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: CONSENT_UNTIL_WITHDRAWN,
  },
  {
    collection: 'newsletterSignups',
    dataClass: 'identity',
    tier: 'T2',   // an unconfirmed sign-up: consent not yet given, so nothing justifies keeping it
    onTenantExit: 'delete',
    // A pending sign-up has no person yet — like `applications` it is reachable by e-mail ALONE.
    // `NewsletterSignupDoc.email` is stored lowercased, but a tenant scan keeps this robust if a
    // second writer ever forgets to; the collection is tiny (entries expire).
    find: (c: SubjectCtx) => db().collection('newsletterSignups').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => !!c.email && String(doc.get('email') ?? '').toLowerCase() === c.email.toLowerCase(),
    onExport: 'full',
    onErasure: 'delete',
    retention: SIGNUP_PENDING,
  },
  {
    collection: 'prospects',
    dataClass: 'identity',
    // T2, not T1: consent is the legal basis (Vertragswerk Teil III.2) and consent is
    // withdrawable at any time, so nothing may block this row — which is the same statement
    // C5 §7 makes as "a revocation beats an active claim, immediately". A claim is a promise
    // bkaiser made to a partner; it is not a ground to keep processing.
    tier: 'T2',
    // `delete`, not `retain`: a T2 row may never survive an exit, because consent is
    // withdrawable at any time and leaving is not weaker than asking. The record lives in
    // `kring` for its whole life (C5 §2), so in practice this fires only for someone who both
    // signed up as a lead and held a `kring` account.
    onTenantExit: 'delete',
    // Not the access path: `find` cannot express the addresses → parentKey → prospects hop, so
    // this row carries a `resolve` (see the block above `prospectParentKeys`). Kept, and kept
    // narrow, because the shape tests read it and because a `find` that returned the whole
    // collection would be a live foot-gun for anyone who ignored the contract.
    find: (c: SubjectCtx) => db().collection('prospects').where('tenants', 'array-contains', c.tenantId),
    resolve: async (c: SubjectCtx) => {
      const parentKeys = await prospectParentKeys(c);
      if (parentKeys.length === 0) return [];
      const prefix = `${PROSPECT_PARENT_PREFIX}.`;
      const prospects = await docsByIds('prospects', parentKeys.map((k) => k.slice(prefix.length)));
      // Spec 1.192 §9 — the CRM timeline (comments on `parentKey = 'prospect.<okey>'`) is part of the
      // lead's record: exported with it, deleted with it. The `comments` row finds comments by AUTHOR
      // and never reaches these (system entries have an empty `authorKey`), and the map allows one row
      // per collection, so they ride along on this row. Executors act on `doc.ref`, not the row name.
      const comments = await Promise.all(chunk(parentKeys).map((keys) =>
        db().collection('comments').where('parentKey', 'in', keys).get()));
      // Spec 1.209 §4.6 — the private files (`prospects/{okey}/files/{id}`: name, size, `storagePath`) are
      // the lead's record too. A subcollection does not cascade, so each prospect's files ride along here.
      // The bytes sit under `tenant/<tid>/prospect/<okey>/files/` in the private bucket (storage-private.rules);
      // the metadata carries their `storagePath`: the erasure executor deletes those objects from the private
      // bucket before it deletes the documents (`prospectFileObject`). Export stays metadata-only (names, sizes).
      const files = await Promise.all(prospects.map((p) => p.ref.collection(ProspectFilesSubcollection).get()));
      return [...prospects, ...comments.flatMap((s) => s.docs), ...files.flatMap((s) => s.docs)];
    },
    tenantScope: 'tenantsArray',
    // The lead's own record — name of the Verein, segment, source, and who holds the claim. It
    // is exactly the disclosure-to-a-third-party the signup notice announced, so the person is
    // entitled to see it in full.
    onExport: 'full',
    onErasure: 'delete',
    retention: APPLICATION_RECORD,   // 24 months from last contact (C5 §7) — the existing tier, reused
  },

  // ─────────────────── financial records under the 10-year retention ────────────────
  {
    collection: 'bookings',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('bookings')
      .where('counterparty.key', '==', c.personKey)
      .where('counterparty.modelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['counterparty.key', 'counterparty.name1', 'counterparty.name2'],
    retention: RETAIN_10Y,
  },
  {
    collection: 'invoices',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('invoices')
      .where('receiver.key', '==', c.personKey)
      .where('receiver.modelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['receiver.key', 'receiver.name1', 'receiver.name2'],
    retention: RETAIN_10Y,
    blocksErasure: (docs) => blockOpenInvoice(
      docs.filter((d) => (d.get('paymentDate') ?? '') === '' && d.get('state') !== 'cancelled').length,
      'Auf deinen Namen sind noch Rechnungen offen. Sobald sie bezahlt oder storniert sind, können wir deine Daten löschen.',
    ),
  },
  {
    collection: 'contracts',
    dataClass: 'financial',
    tier: 'T3',   // loan contracts are bookkeeping records (GeBüV) — spec 1.5 §5.2
    onTenantExit: 'anonymize',
    // Two subject links, both queryable, so no `matches`: `partyPersonKeys` is the derived
    // copy of `parties[].avatar.key` (person parties only); `responsible` is the internal
    // person looking after the dossier — polymorphic AvatarInfo, hence the modelType
    // predicate, as on `responsibilities`.
    find: (c: SubjectCtx) => db().collection('contracts').where(Filter.or(
      Filter.where('partyPersonKeys', 'array-contains', c.personKey),
      Filter.and(
        Filter.where('responsible.key', '==', c.personKey),
        Filter.where('responsible.modelType', '==', 'person'),
      ),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    // The subject's party slot stays (with its role) and only its avatar is pseudonymised;
    // their key leaves the derived key list. The counterparty/internal org parties, the
    // amounts and the terms are untouched — spec 1.5 §5.2 "party name pseudonymised,
    // amounts kept".
    // `responsible.*` is a dotted group, so it is only touched when it is the subject's.
    anonymizeFields: [
      'parties[].avatar', 'partyPersonKeys',
      'responsible.key', 'responsible.name1', 'responsible.name2',
    ],
    // `index` ('n:… p:<name1> <name2> …') copies the party names: rebuilt from the
    // pseudonymised parties, with the same builder the client uses on save.
    recomputeDerived: (d) => ({ index: getContractIndex({ ...new ContractModel(''), ...d } as ContractModel) }),
    retention: RETAIN_10Y,
    // Only contracts the subject is a PARTY to block — being the `responsible` person is
    // a staff function, never a reason to keep someone's data. Hence the ctx argument.
    // Open = anything not 'ended' and not archived. 'active'/'noticeGiven' are the running
    // contract; 'draft'/'negotiating' are the pre-contractual steps Art. 6(1)(b) GDPR puts in
    // the same contract tier. An unknown state counts as open (fail-safe, and the shared
    // blocker fixture relies on it). An archived draft was abandoned and blocks nothing.
    // Like `memberships`, only the contract tier is blocked — consent data stays erasable.
    blocksErasure: (docs, c) => {
      const open = docs.filter((d) => !!c.personKey
        && ((d.get('partyPersonKeys') as unknown[] | undefined) ?? []).includes(c.personKey)
        && d.get('isArchived') !== true && String(d.get('state') ?? '') !== 'ended');
      return open.length === 0 ? undefined : {
        code: 'activeContract', count: open.length,
        detail: 'Du bist Partei eines Vertrags, der noch nicht beendet ist. Solange er besteht, brauchen wir deine Daten, um ihn zu führen.',
        blocksTiers: ['T1'],
      };
    },
  },
  {
    collection: 'contract-documents',
    dataClass: 'financial',
    tier: 'T3',
    // 'anonymize' like `contracts`: party read access follows `partyPersonKeys`, so a
    // departing member's key must leave it at tenant exit too.
    onTenantExit: 'anonymize',
    // A scan of the tenant: a contact, a signer or a person picked in an answer of a generated file
    // (spec 1.246) is not in `partyPersonKeys` unless they are a party too. An answer does not store
    // whether a person, an organisation or a resource was picked; the key alone identifies the person.
    find: (c: SubjectCtx) => db().collection('contract-documents').where('tenants', 'array-contains', c.tenantId),
    matches: (doc, c) => isContractParty(doc.get('partyPersonKeys'), c.personKey)
      || generatedAbout(doc.get('generated') as GeneratedInfo | undefined, c.personKey) !== undefined
      // who sent it for signature
      || (!!c.uid && doc.get('signing.startedBy') === c.uid),
    tenantScope: 'tenantsArray',
    // 'full', not 'index': a financial row is a full record (map invariant), the subject
    // is a party and may read these metadata records anyway (canReadContractData), and an
    // index route would link `/contract/<docKey>` — the wrong id. File bytes never travel.
    // Somebody who is no party may not read the record: see `contractDocumentExport`.
    onExport: 'full',
    projectExport: contractDocumentExport,
    // The signed files and their metadata are the contract's evidence and stay with the
    // dossier; the subject's key leaves the derived key list (string-array branch), and their
    // entries in `generated` are pseudonymised. A name that somebody typed into the title or into
    // a text answer stays, like the name printed in the file itself.
    onErasure: 'anonymize',
    anonymizeFields: [
      'partyPersonKeys', ...avatarPaths('generated.recipient'), ...avatarPaths('generated.contact'), ...avatarPaths('generated.sender'),
      'generated.signers[].person', 'generated.answers{*Key}', 'signing.startedBy=uid',
    ],
    retention: RETAIN_10Y,
  },
  {
    collection: 'invoice-positions',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('invoice-positions').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['personKey', 'firstName', 'lastName'],
    retention: RETAIN_10Y,
  },
  {
    collection: MemberFeeCollection,
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection(MemberFeeCollection)
      .where('member.key', '==', c.personKey)
      .where('member.modelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    // memberBexioId / invoiceBexioId are stable join keys into bexio, where the name
    // still lives; memberBirthYear + category is a quasi-identifier in a club this size.
    // Clearing the name alone would leave the record trivially re-identifiable.
    anonymizeFields: [
      'member.key', 'member.name1', 'member.name2',
      'memberBexioId', 'invoiceBexioId', 'memberBirthYear',
    ],
    retention: RETAIN_10Y,
    // No blocksErasure: a memberfee row is the *preparation* record for the yearly
    // invoice, not a debt. Its `state` only ever advances to 'uploaded' (the store
    // write in member-fee.store.ts) — nothing writes 'paid' back from Bexio, so
    // gating on it blocked every member who was ever invoiced, forever. The debt is
    // the invoice it produced, and the `invoices` entry above already gates on that
    // (paymentDate, synced from Bexio).
  },
  {
    collection: 'bills',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    // creditor invoices — `vendor` is usually an org, but a private person can bill too
    find: (c: SubjectCtx) => db().collection('bills')
      .where('vendor.key', '==', c.personKey)
      .where('vendor.modelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['vendor.key', 'vendor.name1', 'vendor.name2'],
    retention: RETAIN_10Y,
  },
  // ───────────── Trainer-Abrechnung (spec 1.167 §10) ─────────────
  // The executor has no "archive" action (only delete / anonymize / retain), and an anonymize
  // patch writes '' into a flat field, which cannot set `isArchived: true`. So agreements and work
  // entries are cut loose from the person (key + names cleared) and kept as the books' record,
  // like `bills`; the invoice facts (amounts, dates, document reference) stay.
  {
    collection: 'trainer-agreements',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    // `personKey` mirrors `person.key`; queryable by equality, tenant post-filtered.
    find: (c: SubjectCtx) => db().collection('trainer-agreements').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    // `index` is the search string built from the trainer's name; `payablesNote` is free text
    anonymizeFields: ['person.key', 'person.name1', 'person.name2', 'personKey', 'index', 'payablesNote'],
    retention: RETAIN_10Y,
  },
  {
    // Doc id = personKey, one profile per person for ALL the clubs he bills (`tenants[]`). Holds
    // no amounts (letterhead data and a counter), so it is classified as identity, not as an
    // accounting row: a tenant exit only strips this tenant (detach), and the document is hard
    // deleted when `tenants[]` empties, like `persons`. The other clubs' invoices keep their
    // letterhead until then. `executeErasure` step 1b performs the detach for rows like this one.
    collection: 'trainer-profiles',
    dataClass: 'identity',
    tier: 'T1',
    onTenantExit: 'detach',
    find: (c: SubjectCtx) => db().collection('trainer-profiles').where(FieldPath.documentId(), '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'work-entries',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('work-entries').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['personKey', 'label'],   // the entry underlies a retained invoice line; `label` is free text
    retention: RETAIN_10Y,
  },
  {
    // Kept for retention like `bills`; only the person is cut loose.
    collection: 'trainer-invoices',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('trainer-invoices').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    // `rejectedBy` is the treasurer, not the trainer: the rejector is covered by the next row.
    anonymizeFields: ['personKey'],
    retention: RETAIN_10Y,
  },
  {
    // The subject as the REJECTOR (treasurer) of somebody else's trainer invoice: the invoice is
    // another person's record, so only `rejectedBy` is cut loose. Label-only collection name (cf.
    // `courses/finance`); the documents live in `trainer-invoices`. Equality on one field is
    // auto-indexed. Not exported: the invoice is the trainer's record.
    collection: 'trainer-invoices/rejectedBy',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('trainer-invoices')
      .where('rejectedBy.key', '==', c.personKey)
      .where('rejectedBy.modelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'none',
    onErasure: 'anonymize',
    anonymizeFields: ['rejectedBy.key', 'rejectedBy.name1', 'rejectedBy.name2'],
    retention: RETAIN_10Y,
  },
  {
    collection: 'expenses',
    dataClass: 'financial',
    tier: 'T3',
    onTenantExit: 'anonymize',
    // linked by the Firebase Auth uid, not the personKey (createExpense CF)
    find: (c: SubjectCtx) => db().collection('expenses').where('userId', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    // Three identities on this document, all re-identifying in a `tenantRead()` collection:
    // the Auth uid, the `personKey` FK into `persons` (added 2026-09-02), and the stamped
    // `userName`. `userName` ends in `name`-ish, so it takes the pseudonym (see
    // isDisplayNameField); the two keys and the IBAN are cleared. The IBAN is the payout
    // account, not a booking fact — GebüV needs the amount, not where it was paid.
    anonymizeFields: ['userId', 'personKey', 'userName', 'iban'],
    retention: RETAIN_10Y,
    // Settled == the expense carries a bookingKey. That is what the CODE writes, not
    // what ExpenseStatus declares. Expenses are CF-write-only (firestore.rules), so the
    // complete set of status writes is enumerable — and every one of them either sets
    // bookingKey in the same write or leaves the expense unsettled:
    //   'processing'  createExpense; redoExpenseOcr (ocr/index.ts). A failed OCR stays
    //                 'processing' and sets `ocrError` (reportExpenseOcrFailure)
    //   'done'        reviewBooking on APPROVE (with bookingKey); the `expense` handler of `onTaskDocWritten` when
    //                 the linked task completes
    //   'cancelled'   reviewBooking on REJECT
    //   hand-set      updateExpense, restricted to processing | done | cancelled
    // 'draft' is declared in ExpenseStatus but never written to an expense. The external-
    // backend path emits `expense.pendingExport` and leaves the expense at 'processing'.
    // bookingKey is also the field redoOcr itself guards on ("already booked"), which makes it
    // the honest terminal signal. See expenseIsOpen for the exact rule.
    blocksErasure: (docs) => blockOpenInvoice(
      docs.filter((d) => expenseIsOpen(
        String(d.get('bookingKey') ?? ''), String(d.get('status') ?? ''), String(d.get('ocrError') ?? ''),
      )).length,
      'Du hast noch eine Spesenabrechnung offen. Sobald sie verbucht ist, können wir deine Daten löschen.',
    ),
  },

  // ───────────────────────────── club content & activity ────────────────────────────
  {
    collection: 'tasks',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('tasks').where(Filter.or(
      Filter.where('author.key', '==', c.personKey),
      Filter.where('assignee.key', '==', c.personKey),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'name', date: 'dueDate', route: '/task' },
    onErasure: 'anonymize',       // the task stays, the name does not
    anonymizeFields: ['author.key', 'author.name1', 'author.name2', 'assignee.key', 'assignee.name1', 'assignee.name2'],
    retention: CLUB_RECORD,
  },
  {
    // spec 1.195: one entry of a list section; its only person links are the two flat avatars.
    collection: 'listItems',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('listItems').where(Filter.or(
      Filter.where('createdBy.key', '==', c.personKey),
      Filter.where('completedBy.key', '==', c.personKey),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'name', date: 'completedAt', route: '/section' },   // a list lives in a section on a page; no own route
    onErasure: 'anonymize',       // the entry stays, who wrote or ticked it does not
    anonymizeFields: ['createdBy.key', 'createdBy.name1', 'createdBy.name2', 'completedBy.key', 'completedBy.name1', 'completedBy.name2'],
    retention: CLUB_RECORD,
  },
  {
    // spec 3.14: a project groups tasks; its only person link is the flat `projectManager` avatar.
    collection: 'projects',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('projects').where('projectManager.key', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'name', date: 'startDate', route: '/projects' },
    onErasure: 'anonymize',       // the project stays, the manager's name does not
    anonymizeFields: ['projectManager.key', 'projectManager.name1', 'projectManager.name2'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'meetings',
    dataClass: 'content',
    tier: 'T4',            // Vereinsdokumentation — the minutes are the association's record
    onTenantExit: 'retain',   // the protocol stays with the association, unchanged
    // Every subject link is an embedded avatar and none of them is queryable:
    // `attendees[].person` and `agenda[].owner` sit inside arrays, `chair`/`secretary`
    // inside maps. Hence the tenant scan plus `matches`, as on `groups`.
    find: (c: SubjectCtx) => db().collection('meetings').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => nestedAvatarArrayHolds(doc, 'attendees', 'person', c.personKey)
      || nestedAvatarArrayHolds(doc, 'agenda', 'owner', c.personKey)
      || doc.get('chair.key') === c.personKey
      || doc.get('secretary.key') === c.personKey,
    onExport: 'index',
    indexFields: { title: 'name', date: 'meetingDate', route: '/meeting' },
    // A genuine 'retain', not a convenience one: minutes are the association's record of
    // what a body decided and who was in the room when it did. Editing a past protocol —
    // whether by dropping an attendee or by replacing their name with a pseudonym —
    // changes the account of a meeting that already happened, and the quorum, the
    // Ausstandsregeln and every decision rest on exactly that account. So the erasure
    // leaves meetings untouched and the export tells the member so.
    onErasure: 'retain',
    retention: CLUB_RECORD,
  },
  {
    collection: 'approvals',
    dataClass: 'content',
    tier: 'T4',            // the internal control trail of who decided what — legitimate interest
    onTenantExit: 'anonymize',
    // Both parties are flat embedded avatars, so the OR query is exact — same shape as `tasks`.
    find: (c: SubjectCtx) => db().collection('approvals').where(Filter.or(
      Filter.where('approver.key', '==', c.personKey),
      Filter.where('requestedBy.key', '==', c.personKey),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'subjectName', date: 'decisionDate', route: '/approval' },
    onErasure: 'anonymize',   // the decision stays and stays attributable to *someone*
    anonymizeFields: [
      'approver.key', 'approver.name1', 'approver.name2',
      'requestedBy.key', 'requestedBy.name1', 'requestedBy.name2',
    ],
    // Deliberately no blocker for a pending approval assigned to the subject. It stalls the
    // workflow, but that is an operational problem with a documented remedy (withdraw and
    // re-request, approval.model.ts), not a legal reason to refuse an erasure.
    retention: CLUB_RECORD,
  },
  {
    collection: 'comments',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'anonymize',
    // `authorKey` holds TWO different key shapes and both must be found:
    //  - user-written comments store the personKey (CommentService.create)
    //  - the auto-generated audit comments written on every create/update store
    //    currentUser.okey = the users doc id = the uid (FirestoreService.createModel /
    //    updateModel). Those are the bulk of the collection and carry `authorName` in
    //    plaintext, so querying the personKey alone misses most of the subject's data.
    find: (c: SubjectCtx) => db().collection('comments').where(Filter.or(
      Filter.where('authorKey', '==', c.personKey),
      Filter.where('authorKey', '==', c.uid),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'description', date: 'creationDateTime', route: '/comment' },
    onErasure: 'anonymize',
    anonymizeFields: ['authorKey', 'authorName'],
    retention: CLUB_RECORD,
  },
  {
    // Mitteilungen (spec 1.145 §10): the In-App delivery of a Versand. The subject is a recipient;
    // read access follows `recipients`, so their key must leave it at tenant exit and on erasure.
    // The sender (`senderKey`/`senderName`) acts for the club, like a comment's author on a club
    // record, and is not looked up here: a Versand is the association's communication.
    collection: 'notices',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('notices').where('recipients', 'array-contains', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'subject', date: 'sentAt', route: '/notice' },
    onErasure: 'anonymize',
    anonymizeFields: ['recipients'],
    retention: CLUB_RECORD,
  },
  {
    // Versand (spec 1.145): the mailing is the association's own communication and is never exported or erased
    // with a member. What IS touched is the subject's own `deliveries[]` element: `arrayItemsPatch` matches the
    // element whose `personKey` is the subject's person key (a member: name and contact fields blanked on erasure,
    // the delivery row itself stays for the Versandprotokoll) and, via `extraKeys`, every element of the subject's
    // prospect keys (`personKey 'prospect.<okey>'`, spec 1.192 F1; kept with its address already blanked, F2).
    // `find`/`matches` therefore reach no document of their own (nothing exported, nothing deleted); only
    // `anonymizeArrayItems` acts. Firestore cannot
    // query an element of an array of maps, so it reads the tenant's mailings and the patch picks the elements.
    collection: 'mailings',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('mailings').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'tenantsArray',
    matches: () => false,
    onExport: 'none',
    onErasure: 'retain',
    anonymizeArrayItems: {
      find: (c: SubjectCtx) => db().collection('mailings').where('tenants', 'array-contains', c.tenantId),
      arrayField: 'deliveries',
      keyProp: 'personKey',
      extraKeys: (c: SubjectCtx) => prospectParentKeys(c),
      clearProps: ['name', 'email', 'address', 'to', 'street', 'zip', 'city', 'phone'],
    },
    retention: CLUB_RECORD,
  },
  {
    // ORDER MATTERS: this row must stay ABOVE the households row. The executors run the anonymize rows in map
    // order and `resolve` reads live; once the households row has removed the subject from `memberKeys`, the
    // household lookup below finds nothing and the household letters would be left untouched
    // (erasure-execute.spec.ts guards this order).
    // Postversand (spec 1.150): one record per letter sent by post. The subject is the recipient
    // (`recipientKey` = `person.<okey>` or `org.<okey>`; only a person is found here); the record holds the key
    // and name and points at a letter PDF with the postal address in the private bucket. The provider cost
    // sits in `private/cost` (bkaiser's, no personal data).
    // `storagePath` is cleared too: erasure then leaves no record that points at the PDF, so the nightly
    // `mailingLettersReap` finds no `sendings` owner for the file and applies its 7-day rule (the PDF goes
    // within 7 days of its creation, at once when older). `history[].detail` only holds the provider's error
    // code and title, no personal data.
    collection: 'sendings',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('sendings').where('recipientKey', '==', c.parentKey),
    // Spec 1.168 §6.3: a household letter (`recipientKey` = `household.<okey>`) goes to the contact's postal
    // address, so the subject's own records AND those of every household (current or archived) that still
    // lists them in `memberKeys` are theirs to export and erase. Known limit: a household the subject has
    // already left (removed from `memberKeys`) is not found; its letters stay under the household's key.
    resolve: async (c: SubjectCtx) => {
      const own = await db().collection('sendings').where('recipientKey', '==', c.parentKey).get();
      const households = await db().collection(HouseholdCollection).where('memberKeys', 'array-contains', c.personKey).get();
      const keys = householdRecipientKeysOf(households.docs.map((d) => d.id));
      if (keys.length === 0) return own.docs;
      const snaps = await Promise.all(chunk(keys).map((part) => db().collection('sendings').where('recipientKey', 'in', part).get()));
      return dedupeById([...own.docs, ...snaps.flatMap((snap) => snap.docs)]);
    },
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'recipientName', date: 'updatedAt', route: '/sending' },
    onErasure: 'anonymize',
    anonymizeFields: ['recipientKey', 'recipientName', 'storagePath'],
    retention: CLUB_RECORD,
  },
  {
    // Haushalt (spec 1.168): the subject is one of `memberKeys`. The household stays with the tenant; on erasure
    // or tenant exit only the subject's key leaves `memberKeys` (an array of plain keys, so the plain
    // `anonymizeFields` array form removes exactly that element, like `notices.recipients`). The household's
    // `name` ('Familie Muster') is the club's label and stays. `payerKey`/`contactKey` are not cleared here:
    // `saveHousehold` re-points them when a member leaves; a household left with fewer than 2 members is
    // archived by the same callable.
    collection: HouseholdCollection,
    dataClass: 'membership',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection(HouseholdCollection).where('memberKeys', 'array-contains', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['memberKeys'],
    // payer/contact still naming the erased key would make the household unsaveable: re-point them, archive below 2 members (spec §8)
    recomputeDerived: (d) => householdAfterErasure(d),
    retention: CLUB_RECORD,
  },
  {
    // Vollmacht (spec 1.180): the subject is grantor or grantee. Both sides are theirs to export; an erased
    // person's mandates go with them (a mandate names two people, but is meaningless once either is gone).
    collection: MandateCollection,
    dataClass: 'membership',
    tier: 'T2',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection(MandateCollection).where('granteeKey', '==', c.personKey),
    resolve: async (c: SubjectCtx) => {
      const [asGrantee, asGrantor] = await Promise.all([
        db().collection(MandateCollection).where('granteeKey', '==', c.personKey).get(),
        db().collection(MandateCollection).where('grantorKey', '==', c.personKey).get(),
      ]);
      return dedupeById([...asGrantee.docs, ...asGrantor.docs]);
    },
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },
  {
    // Abwesenheit (spec 1.254): belongs to the person who is away. No `isArchived` filter: deleting in the app only archives
    // and keeps the reason, so an erasure must reach archived ones too. `createdByKey` only names who typed it.
    collection: AbsenceCollection,
    dataClass: 'membership',
    tier: 'T2',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection(AbsenceCollection).where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },
  {
    collection: 'docs',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('docs').where('authorKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'title', date: 'dateOfDocCreation', route: '/document' },
    onErasure: 'anonymize',
    anonymizeFields: ['authorKey', 'authorName'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'calevents',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    // responsiblePersons[] and attendees[].person are embedded arrays — not queryable.
    // Course attendance (spec 1.132 §13) is a MAP keyed by personKey (`attendance[<key>].person`) and
    // `attendanceConfirmedBy` is the trainer who confirmed it; a person who appears only there is
    // matched too, and so is the writer of somebody else's entry (`attendance[*].by`). A training is a
    // club record (T4): erasure deletes the person's attendance entry and clears their `by` on others'
    // entries (`attendance{}`, field-path updates, see erasure-execute) and clears a confirmer's
    // identity; the event stays. Likewise the grantee who signed somebody else up under a Vollmacht
    // (`attendees[*].actedByKey`, spec 1.180) is matched — their export lists the event — and on
    // erasure only that stamp is cleared; the attendee's entry stays (`attendees[].actedByKey=`).
    find: (c: SubjectCtx) => db().collection('calevents').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => avatarArrayHolds(doc, 'responsiblePersons', c.personKey)
      || (!!c.personKey && ((doc.get('attendees') as { person?: AvatarInfo; actedByKey?: string }[] | undefined) ?? [])
        .some((a) => a?.person?.key === c.personKey || a?.actedByKey === c.personKey))
      || attendanceHolds(doc, c.personKey)
      || (!!c.personKey && doc.get('attendanceConfirmedBy.key') === c.personKey),
    onExport: 'index',
    indexFields: { title: 'name', date: 'startDate', route: '/calevent' },
    onErasure: 'anonymize',
    anonymizeFields: ['responsiblePersons', 'attendees', 'attendees[].actedByKey=', 'attendance{}', ...avatarPaths('attendanceConfirmedBy')],
    retention: CLUB_RECORD,
  },
  {
    collection: 'trips',
    dataClass: 'content',
    tier: 'T4',   // the logbook is the club's record, not the rower's
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('trips').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => avatarArrayHolds(doc, 'participants', c.personKey)
      || (!!c.personKey && doc.get('cox.key') === c.personKey),   // the cox of an 8x (TripModel.cox)
    onExport: 'index',
    indexFields: { title: 'name', date: 'startDate', route: '/trip' },
    onErasure: 'anonymize',       // the logbook entry (boat, distance, date) stays
    anonymizeFields: ['participants', ...avatarPaths('cox')],
    // `index` ('… p:<crew names>') copies the names of the crew and the cox: rebuilt with the
    // builder the client uses on save, so the erased name does not survive in it.
    recomputeDerived: (d) => ({ index: getTripIndex({ ...new TripModel(''), ...d } as TripModel) }),
    retention: CLUB_RECORD,
  },
  {
    // Tracker trips (spec 1.121) and crew copies (spec 1.123 §6): `trips` docs of type 'tracker'
    // owned by ONE person via `track.personKey` (the raw person okey) — the person's own GPS
    // recordings and the clipped copies of a crew recording made for them. They share the
    // `trips` collection with the Logbuch, but the Logbuch row above matches `participants`,
    // which is always [] on these docs, so without this row export and erasure never see them.
    // A separate row (named after the collection + type, like `users/fcmTokens`) because the
    // fate differs: the Logbuch is the club's record (anonymize), a recording is the person's own.
    collection: 'trips/tracker',
    dataClass: 'content',
    tier: 'T2',               // voluntary recording (location data) — nothing may block its erasure
    onTenantExit: 'delete',   // not a club record: the recordings leave with their owner
    // Shape only; `resolve` is the access path (the points subcollection needs the parent hop).
    find: (c: SubjectCtx) => db().collection('trips').where('track.personKey', '==', c.personKey),
    // The trip docs PLUS their `track-points/{n}` docs (the encoded GPS points): deleting a trip
    // does not cascade to its subcollection, so the points would outlive the erasure. Every
    // points doc carries the trip's `tenants`, so the tenant post-filter applies to both.
    resolve: async (c: SubjectCtx) => {
      if (!c.personKey) return [];
      const trips = await db().collection('trips').where('track.personKey', '==', c.personKey).get();
      const points = await Promise.all(trips.docs.map((d) => d.ref.collection('track-points').get()));
      return [...points.flatMap((q) => q.docs), ...trips.docs];
    },
    tenantScope: 'tenantsArray',
    onExport: 'full',         // the substance IS the route; an index would not answer Art. 25 DSG
    onErasure: 'delete',      // NOTE: the photo thumbnails in the private bucket are not reached here
    retention: { months: 'indefinite', legalBasis: 'Persönliche Aufzeichnung — bleibt, bis die Person sie löscht' },
  },
  {
    collection: 'diaries',
    dataClass: 'content',
    tier: 'T2',              // a private diary is voluntary — and nothing may block a T2 erasure
    onTenantExit: 'delete',  // not a club record: the entries leave with their author
    // The subject is the AUTHOR, and only the author. `authorKey` holds the Firebase Auth
    // uid — NOT the personKey the header describes for the other `authorKey` rows (see
    // `DiaryModel.authorKey`) — because it is what the collection's rule compares against:
    // `authorKey == request.auth.uid`, for read and for write alike.
    find: (c: SubjectCtx) => db().collection('diaries').where('authorKey', '==', c.uid),
    tenantScope: 'tenantsArray',
    // NO `matches` on `people[]`, deliberately — the one judgement call in this row.
    // An entry names other people (`people[]` carries their personKey or, for a free-text
    // person, the name; the prose carries names too), so on the `trips` pattern above a mentioned person would
    // be a subject here too. They are not, for two reasons that have to hold together:
    //  - DSG Art. 2 Abs. 2 lit. a (and GDPR Art. 2(2)(c)): data a natural person processes
    //    exclusively for personal use falls outside the law's scope. A diary that nobody
    //    but its author can read is that case.
    //  - Matching them would BREAK privacy rather than serve it: `exportMyData` would hand
    //    a third party the author's private prose about them, and `eraseMyData` would
    //    rewrite someone else's diary.
    // If diary entries ever become shareable, the personal-use exemption lapses and this
    // decision must be revisited — the sharing feature is what would end it.
    onExport: 'full',        // the substance IS the text; an index would not answer Art. 25 DSG
    onErasure: 'delete',
    retention: { months: 'indefinite', legalBasis: 'Persönliche Aufzeichnung — bleibt, bis der Autor sie löscht' },
  },
  {
    collection: 'diaryAlbums',
    dataClass: 'content',
    tier: 'T2',              // voluntary, like the `diaries` it indexes — nothing may block a T2 erasure
    onTenantExit: 'delete',  // a personal index over the author's own entries: leaves with its author
    // The subject is the AUTHOR only, via the Firebase Auth uid on `authorKey` — same shape and
    // same rule comparison as `diaries`. NO `matches` on `ref` (the person an album is built
    // around): that person is mentioned in the author's private diary, which is data processed
    // exclusively for personal use (DSG Art. 2 Abs. 2 lit. a), and matching would let
    // `eraseMyData` / `exportMyData` reach into someone else's album. Revisit together with the
    // `diaries` row if diary entries ever become shareable.
    find: (c: SubjectCtx) => db().collection('diaryAlbums').where('authorKey', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',        // titles and notes the author wrote — part of Art. 25 DSG access
    onErasure: 'delete',
    retention: { months: 'indefinite', legalBasis: 'Persönliche Aufzeichnung — bleibt, bis der Autor sie löscht' },
  },
  {
    collection: 'diarySources',
    dataClass: 'content',
    tier: 'T2',              // voluntary, like the `diaries` it feeds — nothing may block a T2 erasure
    onTenantExit: 'delete',  // what one owner's diary collects from their other apps: leaves with its owner
    // Spec 1.77 §12.3, one doc per diary owner. The subject is the OWNER, via the Firebase Auth uid on `authorKey`,
    // same shape and rule comparison as `diaries`. It names source apps and an optional period, nothing about others.
    find: (c: SubjectCtx) => db().collection('diarySources').where('authorKey', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',        // the owner's own settings — part of Art. 25 DSG access
    onErasure: 'delete',
    retention: { months: 'indefinite', legalBasis: 'Persönliche Einstellung — bleibt, bis der Autor sie löscht' },
  },
  {
    collection: 'diaryImports',
    dataClass: 'log',
    tier: 'T2',               // voluntary, like the `diaries` row it mirrors — nothing may block its erasure
    onTenantExit: 'delete',   // an operational run record, not a club artifact — leaves with its author
    // Same subject shape as `diaries`: the AUTHOR who started the run, via the Firebase Auth uid.
    find: (c: SubjectCtx) => db().collection('diaryImports').where('authorKey', '==', c.uid),
    tenantScope: 'tenantsArray',
    // NO `matches` on `unresolvedPeople` / `unresolvedLocations`, for the same two reasons as the
    // `diaries` row above, and they have to hold together the same way:
    //  - DSG Art. 2 Abs. 2 lit. a: a mention inside the author's own private diary, surfaced here
    //    only as a frequency-keyed slug for the author's own alias maintenance, is data processed
    //    exclusively for personal use — not a subject link to the person the slug names.
    //  - Matching would BREAK privacy rather than serve it: it would hand a third party (whoever
    //    the slug happens to resolve to) visibility into the run's aggregate, and `eraseMyData`
    //    would rewrite another person's diary-derived alias list out from under the diary's author.
    onExport: 'none',   // operational artifact; the substance already exported via the `diaries` row
    onErasure: 'delete',
    retention: { months: 'indefinite', legalBasis: 'Persönliche Aufzeichnung — bleibt, bis der Autor sie löscht' },
  },
  {
    collection: 'hearingQuizResults',
    dataClass: 'content',
    tier: 'T2',               // voluntary training — nothing may block its erasure
    onTenantExit: 'delete',   // not a club record: the results leave with their user
    // Hörtraining results (spec 2026-09-28-hearing-quiz-spec.md §10) are HEALTH DATA (revDSG
    // Art. 5 lit. c): that someone trains their hearing at all is the sensitive fact. The subject
    // is the one user, by Firebase Auth uid on `userKey` — the same field the collection's rule
    // compares against (`userKey == request.auth.uid`, admin included), like `diaries`.
    find: (c: SubjectCtx) => db().collection('hearingQuizResults').where('userKey', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: { months: 'indefinite', legalBasis: 'Freiwilliges Training — bleibt, bis die Person es löscht' },
  },
  {
    collection: 'chatReminders',
    dataClass: 'content',
    tier: 'T2',              // a voluntary «remind me» — nothing may block its erasure
    onTenantExit: 'delete',  // a personal note, not a club record: it leaves with its owner
    // Spec 1.104 §5.1: one pending reminder on a chat bookmark. The subject is the owner, by
    // `personKey` (the field the collection's rule compares against). The doc holds pointers
    // (notes room, bookmark entry, source room/event ids), a due time and a short title — never
    // the message text, which stays in Matrix.
    find: (c: SubjectCtx) => db().collection('chatReminders').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    // 'full', not 'index': a hard-deleted row must hand over its substance before it goes (the
    // map's invariant). The substance is small — title, dueAt, state and the Matrix pointers.
    onExport: 'full',
    onErasure: 'delete',     // Admin SDK; the client rules forbid deletes, the erasure does not need them
    retention: { months: 'indefinite', legalBasis: 'Persönliche Aufzeichnung — bleibt, bis die Person sie löscht' },
  },
  {
    collection: 'ratings',
    dataClass: 'content',
    tier: 'T2',              // a voluntary star rating of a learning document
    onTenantExit: 'delete',  // personal feedback, not a club record
    // Spec 1.115 §6: ratings/{docKey}__{personKey}, one per person and document. The subject is the
    // author, by `personKey`; the rules let only the author read it.
    find: (c: SubjectCtx) => db().collection('ratings').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',     // onRatingWritten then recomputes docs.ratingCount/ratingSum without it
    retention: { months: 'indefinite', legalBasis: 'Freiwillige Bewertung — bleibt, bis die Person sie löscht' },
  },
  {
    collection: 'stats_members',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'delete',   // derived from trips and rebuildable — nothing to preserve
    // stats_members/{personKey}/years/{year} — per-year km + trip count, derived from
    // `trips` by the onTripWrite CF and readable by any signed-in user
    // (firestore.rules:409-411). The whole subcollection is keyed by the subject's
    // personKey, so it is deleted outright; the aggregate is rebuilt from the
    // (anonymized) trips if it is ever needed again.
    find: (c: SubjectCtx) => db().collection('stats_members').doc(c.personKey).collection('years'),
    tenantScope: 'none',          // path is already pinned to the subject's personKey
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },
  {
    collection: 'reservations',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('reservations')
      .where('reserver.key', '==', c.personKey)
      .where('reserver.modelType', '==', 'person'),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'name', date: 'startDate', route: '/reservation' },
    onErasure: 'anonymize',
    anonymizeFields: ['reserver.key', 'reserver.name1', 'reserver.name2'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'transfers',
    dataClass: 'membership',
    tier: 'T4',
    onTenantExit: 'anonymize',
    // subjects[]/objects[] are embedded arrays — not queryable
    find: (c: SubjectCtx) => db().collection('transfers').where('tenants', 'array-contains', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => avatarArrayHolds(doc, 'subjects', c.personKey) || avatarArrayHolds(doc, 'objects', c.personKey),
    onExport: 'full',
    onErasure: 'anonymize',       // the resource handover history stays with the club
    anonymizeFields: ['subjects', 'objects'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'sections',
    dataClass: 'content',
    tier: 'T4',   // a published people list can be a board roster the club must publish — not voluntary as a row
    onTenantExit: 'anonymize',   // remove the entry, keep the section
    // A `people` section pins an explicit list of members onto a CMS page. For that
    // section type the field path is fixed — `properties.persons: AvatarInfo[]`
    // (PeopleConfig) — which is structurally the same problem as groups.admins and
    // trips.participants, so the same scan + matches applies. No other section type
    // carries a person list.
    //
    // Bounded by section type rather than by tenant: `type == 'people'` is low
    // cardinality and needs only the default single-field index, and `tenantScope`
    // trims the cross-tenant remainder in resolveDocs.
    find: () => db().collection('sections').where('type', '==', 'people'),
    tenantScope: 'tenantsArray',
    matches: (doc, c) => avatarArrayHolds(doc, 'properties.persons', c.personKey),
    onExport: 'none',             // published page content, not the member's own record
    onErasure: 'anonymize',       // remove the matching entry, keep the section
    anonymizeFields: ['properties.persons'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'whiteboards',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('whiteboards').where('author.key', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // authored content falls squarely under the right of access
    onErasure: 'anonymize',
    anonymizeFields: ['author.key', 'author.name1', 'author.name2'],
    retention: CLUB_RECORD,
  },
  {
    // A celebration card belongs to its recipient once it is delivered (spec 1.251).
    collection: 'congrats',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('congrats').where('recipientKey', '==', c.personKey),
    // A card that still waits for its date is a surprise: the export must not name it. The delivery job deletes it
    // on its date when the recipient no longer exists.
    matches: (doc) => doc.get('delivered') === true,
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',            // the files go with it (onCongratsDeleted)
    // The subject as the author of a card that belongs to somebody else: only their name goes.
    anonymizeArrayItems: {
      find: (c: SubjectCtx) => db().collection('congrats').where('authorKey', '==', c.personKey),
      arrayField: '',
      keyProp: 'authorKey',
      clearProps: ['authorKey', 'authorUid', 'authorName'],
    },
    retention: KEEP_WHILE_MEMBER,
  },
  {
    collection: 'mindmaps',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('mindmaps').where('author.key', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // authored content falls squarely under the right of access
    onErasure: 'anonymize',
    anonymizeFields: ['author.key', 'author.name1', 'author.name2'],
    retention: CLUB_RECORD,
  },
  {
    // drawings (spec 1.239): a club drawing — name, size, roles and the current version's key. The only person link
    // is `updatedBy`, the personKey of the last editor (written by DrawingFileService.saveVersion). Attribution only:
    // the drawing belongs to the club, and its versions are ordinary `docs` (authorKey, own row above), so erasure
    // and exit blank the key and the drawing stays.
    collection: 'drawings',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('drawings').where('updatedBy', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'none',             // the club's drawing, not the member's record; his versions are exported via `docs`
    onErasure: 'anonymize',
    anonymizeFields: ['updatedBy'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'presentations',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('presentations').where('author.key', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // authored content falls squarely under the right of access
    onErasure: 'anonymize',
    anonymizeFields: ['author.key', 'author.name1', 'author.name2'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'instruments',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('instruments').where('author.key', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // authored content falls squarely under the right of access
    onErasure: 'anonymize',
    anonymizeFields: ['author.key', 'author.name1', 'author.name2'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'folders',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'anonymize',
    // ownerKey is the personKey of the creator (enforced in firestore.rules)
    find: (c: SubjectCtx) => db().collection('folders').where('ownerKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'none',
    onErasure: 'anonymize',
    anonymizeFields: ['ownerKey'],
    retention: CLUB_RECORD,
  },
  {
    collection: 'assets',
    dataClass: 'membership',
    tier: 'T3',   // part of the Anlagebuchhaltung
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('assets').where('responsiblePersonKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'none',             // the asset register is club property, not member data
    onErasure: 'anonymize',
    anonymizeFields: ['responsiblePersonKey'],
    retention: RETAIN_10Y,        // part of the accounting records (Anlagebuchhaltung)
  },
  {
    collection: 'aliases',
    dataClass: 'content',
    tier: 'T4',   // Vereinsdokumentation — the short link belongs to the club, not the subject
    // The tenancy ends, the printed poster does not. Strip the identity, keep the alias.
    onTenantExit: 'anonymize',
    // TWO subject links, and BOTH carry the PREFIXED `person.<okey>` form — so this row uses
    // ctx.parentKey, not ctx.personKey. Getting that wrong is the trap documented on SubjectCtx:
    //   createdBy  — who minted the alias
    //   targetKey  — an alias pointing AT the subject (the diary case, 'Barbara' → person.<okey>)
    find: (c: SubjectCtx) => db().collection('aliases').where(Filter.or(
      Filter.where('createdBy', '==', c.parentKey),
      Filter.where('targetKey', '==', c.parentKey),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'index',
    indexFields: { title: 'alias', date: 'createdAt', route: '/alias' },
    // NEVER 'delete'. The alias may be printed on a poster, a boat marker or a membership
    // card; deleting the document turns a physical object into a dead link, and the club's
    // record of which code was issued disappears with it. Anonymizing empties the identity
    // instead: `createdBy` and `original` (which can hold the subject's name in a lookup
    // space) go, and `targetKey` goes too — an alias that resolved to this person must stop
    // resolving to them. buildTargetUrl then returns '' and the resolver answers 404, which
    // is the honest outcome for a target that no longer exists.
    onErasure: 'anonymize',
    anonymizeFields: ['createdBy', 'targetKey', 'original'],
    retention: CLUB_RECORD,
  },

  // ────────────────────────────────────── logs ──────────────────────────────────────
  {
    collection: 'sessions',
    dataClass: 'log',
    tier: 'T4',   // operational log (Betriebssicherheit) — legitimate interest, same basis as T4
    onTenantExit: 'delete',
    // userKey is the users doc id = the Firebase Auth uid; the doc also holds userEmail
    find: (c: SubjectCtx) => db().collection('sessions').where('userKey', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: LOG_3M,
  },
  {
    collection: 'aliasEvents',
    dataClass: 'log',
    tier: 'T4',   // Betriebs-/Wirkungsmessung eines Kurzlinks — berechtigtes Interesse
    onTenantExit: 'delete',
    // `uid` ist die Firebase-Auth-uid, also ctx.uid und NICHT der personKey. Der zweite
    // Personenbezug des Dokuments, `ipHash`, ist per Konstruktion nicht rückrechenbar und
    // deshalb kein Suchschlüssel — ein Ereignis eines nicht angemeldeten Aufrufs ist über
    // keinen Weg einer Person zuzuordnen und bleibt hier zu Recht unerreichbar.
    find: (c: SubjectCtx) => db().collection('aliasEvents').where('uid', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    // Löschen, nicht anonymisieren: anders als beim Alias selbst steckt in einer Klickzeile
    // kein Vereinswert, den es zu erhalten gälte. Die Zeile IST der Personenbezug.
    onErasure: 'delete',
    // Die eigentliche Frist steht auf dem Space (`retentionDays`) und wird von einer nativen
    // Firestore-TTL-Policy auf `expiresAt` durchgesetzt; hier steht die Obergrenze, die das
    // Verzeichnis nennt. `detailed` ist ohne Frist gar nicht konfigurierbar.
    retention: LOG_12M,
  },
  {
    collection: 'activities',
    dataClass: 'log',
    tier: 'T4',
    onTenantExit: 'delete',
    // Two shapes again. ActivityService.log sets author.key = personKey, but logAuth
    // (login/logout) writes author = { key: '', modelType: 'user' } and puts the login
    // e-mail into the free-text `payload` — inventory §5 flags exactly this field.
    // There is no queryable handle for the latter, so the row also pulls `scope ==
    // 'auth'` and matches on the payload.
    //
    // The `tenants` leg is REQUIRED, not decorative: tenantScope is a post-filter, so
    // without it this query reads every auth activity of every tenant off the server.
    // It sits outside the Filter.or so the query still has a single array-contains;
    // both disjuncts need a composite index (tenants + author.key, tenants + scope),
    // which is why firestore.indexes.json gained two entries alongside this change.
    find: (c: SubjectCtx) => db().collection('activities')
      .where('tenants', 'array-contains', c.tenantId)
      .where(Filter.or(
        Filter.where('author.key', '==', c.personKey),
        Filter.where('scope', '==', 'auth'),
      )),
    // Spec 1.192 F1: a third leg, the traces ABOUT a prospect of the subject's e-mail. They are written
    // by an admin (author = the admin, so no author leg reaches them): the address log (scope 'address',
    // payload `prospect.<okey>: <channel>`) and the marketing agent's audit row (scope 'marketing-agent',
    // payload = the bare prospect okey). The union is read here; `matches` below keeps the subject's own
    // legs exact and, for the extra scopes, asks `prospectKeysOf(ctx)` (set by this resolver for the same
    // ctx object). Both extra queries use the existing tenants + scope index and pin the tenant.
    resolve: async (c: SubjectCtx) => {
      const own = (await db().collection('activities')
        .where('tenants', 'array-contains', c.tenantId)
        .where(Filter.or(
          Filter.where('author.key', '==', c.personKey),
          Filter.where('scope', '==', 'auth'),
        )).get()).docs;
      const prospectKeys = await prospectParentKeys(c);
      PROSPECT_KEYS_BY_CTX.set(c, prospectKeys);
      // The address leg is read for every subject with an e-mail, not only for a known prospect: the
      // phase-1 / old-client address log (`<addressOkey>: email/<value>`, final review I1) names the e-mail
      // in clear, and its address doc may already be gone, so no prospect key leads to it.
      const scopes = PROSPECT_ACTIVITY_SCOPES.filter((scope) => prospectKeys.length > 0 || (scope === 'address' && !!linkingEmail(c)));
      if (scopes.length === 0) return own;
      const legs = await Promise.all(scopes.map((scope) => db().collection('activities')
        .where('tenants', 'array-contains', c.tenantId)
        .where('scope', '==', scope)
        .get()));
      return dedupeById([...own, ...legs.flatMap((s) => s.docs)]);
    },
    tenantScope: 'inQuery',
    // payloadNamesEmail, not `includes`: the payload is free text and a substring test
    // makes 'johans@scs.ch' match 'hans@scs.ch' — on a row that exports in full and
    // then deletes, that is one member's login history handed to another and erased.
    matches: (doc, c) => (!!c.personKey && doc.get('author.key') === c.personKey)
      || (doc.get('scope') === 'auth' && payloadNamesEmail(String(doc.get('payload') ?? ''), c.email))
      || (PROSPECT_ACTIVITY_SCOPES.some((scope) => scope === doc.get('scope'))
        && payloadNamesProspect(String(doc.get('payload') ?? ''), PROSPECT_KEYS_BY_CTX.get(c) ?? []))
      // the legacy address log `<addressOkey>: email/<value>` (phase 1, old clients): anchored e-mail match
      || (doc.get('scope') === 'address' && addressPayloadNamesEmail(String(doc.get('payload') ?? ''), linkingEmail(c))),
    onExport: 'full',
    onErasure: 'delete',
    retention: LOG_6M,
  },
  {
    // The provider's delivery events (Mailtrap webhook → `emailEvents`, spec 1.142): one flat row per event,
    // the recipient in `email`, no tenant and no person key — so the e-mail address is the only handle, which
    // is also how a prospect (identified by e-mail alone, spec 1.192 F1) is reached. A 30-day TTL on `expiresAt`
    // is the upper bound; erasure does not wait for it. The mail provider's events are sent for every tenant
    // under one provider account, hence `tenantScope: 'none'`: the address is the subject's wherever it was used.
    collection: 'emailEvents',
    dataClass: 'contact',
    tier: 'T4',
    onTenantExit: 'retain',   // no tenant dimension; the 30-day TTL ends it
    find: (c: SubjectCtx) => db().collection('emailEvents').where('email', '==', linkingEmail(c) || '\u0000'),
    // The events store the address as sent (mixed case possible): `in` over its distinct spellings.
    resolve: async (c: SubjectCtx) => {
      const spellings = await emailSpellings(c);
      const snaps = await Promise.all(chunk(spellings).map((part) =>
        db().collection('emailEvents').where('email', 'in', part).get()));
      return dedupeById(snaps.flatMap((s) => s.docs));
    },
    tenantScope: 'none',
    onExport: 'full',
    onErasure: 'delete',
    retention: LOG_30D,
  },
  {
    collection: 'docGenerations',
    dataClass: 'log',
    tier: 'T4',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('docGenerations').where('userId', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'none',             // metadata only; the generated file itself is in Storage
    onErasure: 'delete',
    retention: LOG_12M,
  },
  {
    collection: 'payment-orders',
    // Classified as `log`, not `financial`: the only subject link is createdBy /
    // approvedBy, i.e. "this user issued/approved a payment run". The personal data
    // INSIDE pain001Xml belongs to third-party recipients, which is exactly why this
    // row must never be exported to the requesting member.
    dataClass: 'log',
    tier: 'T3',
    onTenantExit: 'retain',   // four-eyes evidence for a booked payment run
    find: (c: SubjectCtx) => db().collection('payment-orders').where(Filter.or(
      Filter.where('createdBy', '==', c.uid),
      Filter.where('approvedBy', '==', c.uid),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'none',
    onErasure: 'retain',          // four-eyes evidence for a booked payment run
    retention: RETAIN_10Y,
  },
  {
    // Quick file transfers (spec 1.115). `find` is keyed on the SENDER only: a recipient-side OR
    // query would make the flat `senderName` write below wipe the sender's name on someone else's
    // transfer. The subject's element in recipients[] of OTHER members' transfers is reached
    // separately through `anonymizeArrayItems` below (name/email cleared, keys kept), which also
    // exports them, reduced, as `file-transfers/received`.
    collection: 'file-transfers',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('file-transfers').where('senderKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    // The log is kept permanently; on erasure the name goes, keys and timestamps stay
    // (senderKey is the join key of the events and stays, hence not listed).
    onErasure: 'anonymize',
    anonymizeFields: ['senderName'],
    // The subject as a RECIPIENT of someone else's transfer: that member's log stays intact,
    // only the subject's snapshot name goes (id / personKey / tokenHash stay — the sender's
    // monitor and the events still join on them). Person recipients store email '' (the
    // oracle rule in recipientsForSend); clearing it covers legacy docs. `recipientPersonKeys`
    // holds RAW person okeys (sendFileTransfer keeps only keys that resolved via
    // persons.doc(key)), hence `c.personKey`, never `c.parentKey` — pinned in find.spec.
    anonymizeArrayItems: {
      find: (c: SubjectCtx) => db().collection('file-transfers').where('recipientPersonKeys', 'array-contains', c.personKey),
      arrayField: 'recipients',
      keyProp: 'personKey',
      clearProps: ['name', 'email'],
      // The export of someone else's transfer: what the recipient's own transfer page shows
      // (sender, message, file names/sizes/types, dates) plus their own recipient entry — never
      // the other recipients (names, outside addresses), token/password hashes or bucket paths.
      exportAs: { section: 'file-transfers/received', project: receivedFileTransfer },
    },
    retention: CLUB_RECORD,
  },
  {
    // The audit log of those transfers: keys, event type and timestamps only — no member name
    // or member e-mail (a member recipient is `recipientId: 'p:<personKey>'`; only an OUTSIDE
    // recipient's id carries their address, `'e:<email>'`, which the spec keeps on purpose) —
    // so nothing to anonymise; kept permanently. Found as the SENDER of the transfer and as the
    // ACTOR of an event on someone else's (their own opens/downloads as a recipient, a transfer they
    // ended as admin): an actor event carries the actor's own recipient id or '' — never an address.
    collection: 'file-transfer-events',
    dataClass: 'log',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('file-transfer-events').where(Filter.or(
      Filter.where('senderKey', '==', c.personKey),
      Filter.where('actorKey', '==', c.personKey),
    )),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'retain',
    retention: CLUB_RECORD,
  },
  {
    collection: 'esignList',
    dataClass: 'content',
    tier: 'T3',
    onTenantExit: 'retain',   // a signature loses its evidentiary value if the record is altered
    // esign records carry a SINGULAR `tenantId`, not a `tenants[]` array
    // (esign.model.ts:32, firestore.rules:414-415) — hence the tenant-scoped scan and
    // tenantScope 'inQuery'. The scan is also what reaches documents the subject only
    // SIGNED: signees[] carries their e-mail and name but no uid, so
    // `ownerUserId == uid` alone would miss every document owned by someone else.
    find: (c: SubjectCtx) => db().collection('esignList').where('tenantId', '==', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => doc.get('ownerUserId') === c.uid
      || (!!c.email && ((doc.get('signees') as { email?: string }[] | undefined) ?? [])
        .some((s) => String(s?.email ?? '').toLowerCase() === c.email.toLowerCase())),
    onExport: 'index',
    indexFields: { title: 'documentName', date: 'createdAt', route: '/esign' },
    // A qualified electronic signature loses its evidentiary value if the record is
    // altered, so this is a genuine 'retain', not a convenience one.
    onErasure: 'retain',
    retention: RETAIN_10Y,
    // EsignDocumentStatus = uploading | draft | in-progress | signed | withdrawn |
    // rejected | error. Only 'in-progress' means the document is actually out for
    // signature and waiting on a human. 'signed' / 'withdrawn' / 'rejected' are
    // terminal, and 'uploading' / 'draft' / 'error' are the owner's or an admin's to
    // clean up (esignDelete). Blocking on anything wider — in particular on 'signed' —
    // would block a completed document forever.
    blocksErasure: (docs) => {
      const pending = docs.filter((d) => String(d.get('documentStatus') ?? '') === 'in-progress');
      return pending.length === 0 ? undefined : {
        code: 'pendingSignature', count: pending.length,
        detail: 'Ein Dokument wartet noch auf deine Unterschrift. Bitte unterschreibe es oder brich den Vorgang ab, danach können wir deine Daten löschen.',
        blocksTiers: ['T1'],   // the signature flow needs the signee reachable
      };
    },
  },
  {
    collection: 'esignAudit',
    dataClass: 'log',
    tier: 'T3',
    onTenantExit: 'retain',   // tamper evidence — altering it defeats its only purpose
    // subcollection `esignAudit/{tenantId}/deletions/{esignId}`; holds the uid of the
    // admin who deleted a signature record — tamper evidence, never exported. The
    // collection-group query crosses tenants and the document has NO tenant field: the
    // tenant is the grandparent path segment, i.e. `doc.ref.parent.parent.id`.
    find: (c: SubjectCtx) => db().collectionGroup('deletions').where('deletedBy', '==', c.uid),
    tenantScope: 'docPath',
    onExport: 'none',
    onErasure: 'retain',
    retention: RETAIN_10Y,
  },
  {
    // Tenant-scoped audit trail written by `applyFeatureSelection` (feature building
    // blocks, task 8): one doc per enable/disable transition, `by` holding the acting
    // admin's uid. It is the CLUB's usage/billing trail (FeatureEvent's own docstring in
    // @okr/shared-models calls it "the usage trail billing needs"), naming an actor —
    // structurally the same shape as `responsibilities`/`tasks`/`comments`/`calevents`/
    // `sections` above (a tenant record that names a person), not the "subject's own
    // activity log" shape of `sessions`/`activities`/`docGenerations` below. Anonymize,
    // don't delete: erasing the acting admin must not erase the tenant's own record of
    // which features were switched on and when.
    collection: 'featureEvents',
    dataClass: 'log',
    tier: 'T4',
    onTenantExit: 'anonymize',   // the transition record is the tenant's, only the actor goes
    // `by == c.uid` alone is NOT tenant-exact: a uid's CURRENT tenant (`UserModel.tenants`,
    // always exactly one — `setTenant` in user.model.ts:56 overwrites it wholesale on a
    // tenant move) is not the tenant an event was written in. An admin who moves from
    // tenant A to tenant B still has `by == uid` events under A; without the `tenantId`
    // post-filter, a `find` run with `ctx.tenantId == B` would return A's events too, and
    // `resolveDocs` would then export/anonymize/delete another tenant's audit trail for an
    // action performed in B. `tenantScope: 'inQuery'` + `matches` below closes that.
    find: (c: SubjectCtx) => db().collection('featureEvents').where('by', '==', c.uid),
    tenantScope: 'inQuery',
    matches: (doc, c) => doc.get('tenantId') === c.tenantId,
    onExport: 'full',
    onErasure: 'anonymize',       // the transition record stays as the tenant's usage trail
    anonymizeFields: ['by'],
    retention: LOG_24M,
  },
  {
    // websites (spec 1.153): the public-site config of a tenant (nav tree, hosting target).
    // The only person link is `lastPublishedBy` — the personKey of the contentAdmin who last
    // published (written by publishWebsite, part 2). Attribution only; rollback needs
    // `lastPublishedVersion`, not the person, so erasure blanks the key.
    collection: 'websites',
    dataClass: 'log',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('websites').where('lastPublishedBy', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'none', // tenant site configuration, not the member's own record
    onErasure: 'anonymize',
    anonymizeFields: ['lastPublishedBy'],
    retention: LOG_24M,
  },
  {
    // websites/{siteId}/publishes (spec 1.153 §7.2): the publish lock and log, one doc per publish,
    // dry run or rollback, written only by publishWebsite/rollbackWebsite. `startedBy` is the
    // personKey of the contentAdmin who started it; `tenants` is copied from the site. Attribution
    // only (version, file count, problems are the site's history), so erasure blanks the key.
    // Collection-group query: firestore.indexes.json carries the COLLECTION_GROUP override for
    // publishes.startedBy; `matches` keeps it to websites' subcollection.
    collection: 'websites/publishes',
    dataClass: 'log',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collectionGroup('publishes').where('startedBy', '==', c.personKey),
    tenantScope: 'tenantsArray',
    matches: (doc) => doc.ref.parent.parent?.parent.id === 'websites',
    onExport: 'none', // tenant site history, not the member's own record
    onErasure: 'anonymize',
    anonymizeFields: ['startedBy'],
    retention: LOG_24M,
  },
  {
    // `feature-rollout` is the operator/platform-staff kill-switch table (task 7) —
    // GLOBAL, one doc per catalogue block id, not owned by any tenant. `updatedBy` is
    // the uid of whichever operator last changed a block's rollout stage. No write path
    // exists yet (rules deny all client writes; Task 7 only reads it), so the field is
    // never populated today — declared now so the collection is classified before a
    // future operator console starts writing it.
    collection: 'feature-rollout',
    dataClass: 'log',
    tier: 'T4',
    // Not tenant data at all — a member leaving one tenant has no bearing on a global,
    // cross-tenant rollout record, so there is nothing for tenant-exit to do here.
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('feature-rollout').where('updatedBy', '==', c.uid),
    // No tenant dimension whatsoever (see onTenantExit above) — `find` already returns
    // exactly this subject's rows, nothing to post-filter.
    tenantScope: 'none',
    // Cross-tenant catalogue administration, not this member's own tenant data — out of
    // scope for a tenant-scoped "my data" export (same reasoning as `payment-orders`).
    onExport: 'none',
    // Kill-switch history is operational integrity data akin to `esignAudit`/
    // `payment-orders`: erasing it would let a past operator decision vanish from the
    // platform's own audit trail.
    onErasure: 'retain',
    retention: { months: 'indefinite', legalBasis: 'Plattform-Betriebssicherheit — Nachvollziehbarkeit von Feature-Rollout-Entscheidungen' },
  },
  {
    /**
     * C4 — one 3LS escalation from a partner, in tenant `kring`.
     *
     * **A row, not a `not personal data:` line.** The diagnostic format (§6.1) is genuinely
     * hostile to member data — `refs[]` carries okey ids never contents, there is no log-paste
     * field, `description` passes through `redactSensitive` server-side before it is written, and
     * an attachment path may only be added once the partner sets `redactionConfirmed`. That is
     * what keeps the *partner's customers* out of this collection, and it is why the WIP
     * classification looked right. It is not what decides this row.
     *
     * What decides it is `classifiedBy`: a Firebase Auth uid of a bkaiser staff member. This file
     * classifies a uid-bearing collection as a row every other time it appears — `featureEvents.by`,
     * `feature-rollout.updatedBy`, `esignAudit.deletedBy`, `payment-orders.createdBy` — and
     * `erasure-log` earns its `not personal data:` line by explicitly carrying no uid at all. So
     * "diagnostics, not member data" answers the wrong question: the subject here is the classifier,
     * not the reporter.
     *
     * There is no reporter to reach. A submission arrives on the partner's **service identity**
     * (`PartnerModel.serviceUid`), so `partnerKey` names a company, and the comment thread reuses
     * the `comments` collection, which is already a row of its own. A natural person at the
     * partner's END CUSTOMER can still surface inside `description` despite the redaction — that is
     * the same shape as the `meteringRecords` gap below and it is unreachable for the same reason:
     * bkaiser is that person's independent controller and their request arrives directly, never
     * through `eraseMyData`.
     */
    collection: 'tickets',
    dataClass: 'log',
    tier: 'T4',
    // Not the classifier's own tenant data at all — the ticket belongs to the escalation queue, and
    // a staff member moving out of `kring` must not take the queue's audit trail with them.
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('tickets').where('classifiedBy', '==', c.uid),
    tenantScope: 'tenantsArray',
    // Cross-tenant channel administration, not this member's own tenant data — same reasoning as
    // `payment-orders` and `feature-rollout`.
    onExport: 'none',
    // `retain`, not `anonymize`. The classification decides whether an escalation is free or
    // chargeable (C4 §4), and `TicketModel` states outright that *who set it and when are part of
    // the record*. Blanking `classifiedBy` would erase the only evidence behind an invoice —
    // structurally the same call `payment-orders` makes for four-eyes evidence.
    onErasure: 'retain',
    retention: LOG_24M,   // §6.1 fixes this tier explicitly; attachments inherit it (see `attachmentPaths`)
  },
  {
    collection: 'tenant-allocation-log',
    dataClass: 'log',
    // T4: the evidence that a transfer happened is a legitimate-interest record — it is what
    // makes the disclosure provable afterwards. It must not block an erasure (only T1 may),
    // and it is deleted with the subject rather than kept, because the counts alone carry no
    // further evidentiary value once the subject is gone.
    tier: 'T4',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('tenant-allocation-log').where('subjectKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: LOG_24M,
  },
  {
    // NewsCenter (design 2026-11-08 §6): the member's own subscriptions, doc id = uid. Preferences
    // only (which channels), no content of others.
    collection: 'news-subscriptions',
    dataClass: 'content',
    tier: 'T2',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('news-subscriptions').where(FieldPath.documentId(), '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },
  {
    // A member's request for a new channel, with their snapshot name. The decision record stays for
    // the club; on erasure the identity goes, the request text and status stay.
    collection: 'news-channel-requests',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('news-channel-requests').where('requesterUid', '==', c.uid),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    // One row only: the map forbids two rows per collection (spec test), so «delete open, anonymize decided»
    // (design §9) is not expressible. `note` is the member's free text; clearing it, the uid and the name
    // leaves an inert open request in the queue instead of personal data.
    anonymizeFields: ['requesterUid', 'requesterName', 'note'],
    retention: CLUB_RECORD,
  },
  {
    // Marktplatz (spec 1.183 §10): a member's listings. Deleted outright on erasure: a listing is the
    // member's own publication (title, description, location, zip, price), so anonymising only
    // `authorKey`/`authorName` would leave that content published. The map has one erasure action per
    // row, so the spec's gentler path for non-draft listings («closed, archived, ehemaliges Mitglied»)
    // is not expressed; deletion is the safe superset. Images: see the `gap: listing-images` line below.
    collection: 'marketplace-listings',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'delete',   // a listing carries exactly one tenant
    find: (c: SubjectCtx) => db().collection('marketplace-listings').where('authorKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },
  {
    // Marktplatz inquiry: the sender's name and free-text message to the lister.
    collection: 'marketplace-inquiries',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection('marketplace-inquiries').where('senderKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['senderKey', 'senderName', 'message'],
    // The subject as the RECEIVER (`listingAuthorKey`, the lister the inquiry is addressed to). The
    // inquiry is the sender's: `find` stays senderKey-only because an OR-find would run
    // `anonymizeFields` over it and wipe the third-party sender's name and message. Only the
    // subject's own key is cleared (step 2b, as the invitations row does for `actedByKey`).
    // Open: the data export does not list received inquiries (a `find` OR would over-erase).
    anonymizeArrayItems: {
      find: (c: SubjectCtx) => db().collection('marketplace-inquiries').where('listingAuthorKey', '==', c.personKey),
      arrayField: '',
      keyProp: 'listingAuthorKey',
      clearProps: ['listingAuthorKey'],
    },
    retention: CLUB_RECORD,
  },
  {
    // Marktplatz «neue Inserate» (1.183 phase B): which boards, directions and categories the member wants to hear
    // about. Preferences only, like news-subscriptions; deleted outright.
    collection: 'marketplace-subscriptions',
    dataClass: 'content',
    tier: 'T2',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('marketplace-subscriptions').where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',
    onErasure: 'delete',
    retention: KEEP_WHILE_MEMBER,
  },

  // ─────────────────────────── Users help users (spec 1.188 §13/§14) ───────────────────────────
  {
    // A helper profile: the member's own offer (display name, intro, topics, availability). Deleted outright.
    // Document id = `<personKey>` (1LS, tenants ['uhu']) or `<tenantId>.<personKey>` (2LS), so `tenants` never
    // names the subject's club for a 1LS profile: `find` is the personKey equality and `matches` keeps the
    // shared `uhu` scope plus this tenant's own 2LS profile.
    collection: 'uhu-helpers',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'retain',   // the 1LS profile is the member's own, not the club's; erasure deletes it
    find: (c: SubjectCtx) => db().collection('uhu-helpers').where('personKey', '==', c.personKey),
    tenantScope: 'none',
    matches: (doc, c) => ((doc.get('tenants') as string[] | undefined) ?? []).some((t) => t === 'uhu' || t === c.tenantId),
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },
  {
    // A help request, the subject as REQUESTER (name, tenant and free-text description cleared; the title stays,
    // it is part of the helper's record of what was asked). The subject as HELPER is the next row,
    // `uhu-requests/helper`. The name becomes the erasure pseudonym, not the spec's «ehemaliges Mitglied».
    // The private/contact sub-document has its own row, `uhu-requests/contact`.
    collection: 'uhu-requests',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-requests').where('requesterPersonKey', '==', c.personKey),
    tenantScope: 'none',
    matches: (doc, c) => ((doc.get('tenants') as string[] | undefined) ?? []).some((t) => t === 'uhu' || t === c.tenantId),
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['requesterPersonKey', 'requesterName', 'requesterTenant', 'description'],
    retention: CLUB_RECORD,
  },
  {
    // A help request, the subject as HELPER (label-only collection name, cf. `trainer-invoices/rejectedBy`; the
    // documents live in `uhu-requests`). Exported in full: the request is the helper's record of the help they
    // gave, and they could read all of it already. On erasure only the helper's own key and name go, so the
    // requester's data is not touched.
    collection: 'uhu-requests/helper',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-requests').where('helperPersonKey', '==', c.personKey),
    tenantScope: 'none',
    matches: (doc, c) => ((doc.get('tenants') as string[] | undefined) ?? []).some((t) => t === 'uhu' || t === c.tenantId),
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['helperPersonKey', 'helperName'],
    retention: CLUB_RECORD,
  },
  {
    // A report the subject filed. The reported target stays for the moderator; the reporter's key is cleared.
    collection: 'uhu-reports',
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-reports').where('reporterPersonKey', '==', c.personKey),
    tenantScope: 'none',
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['reporterPersonKey'],
    retention: CLUB_RECORD,
  },
  {
    // The contact sub-document `uhu-requests/{id}/private/contact` (`helperContact`: the helper's e-mail or phone,
    // given to the requester). Reached through the requests the subject is in, as requester OR helper, because the
    // contact carries no person key of its own. Deleted on either party's erasure: onUhuRequestWritten only deletes
    // it when a request ends, so an open or accepted request would otherwise keep an erased helper's address
    // readable. The request's tenants decide the scope (the shared `uhu` scope or the caller's tenant).
    collection: 'uhu-requests/contact',
    dataClass: 'contact',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-requests').where('requesterPersonKey', '==', c.personKey),   // the requests; `resolve` reaches their contacts
    resolve: async (c: SubjectCtx) => {
      const requests = db().collection('uhu-requests');
      const [asRequester, asHelper] = await Promise.all([
        requests.where('requesterPersonKey', '==', c.personKey).get(),
        requests.where('helperPersonKey', '==', c.personKey).get(),
      ]);
      const own = new Map<string, QueryDocumentSnapshot>();
      for (const doc of [...asRequester.docs, ...asHelper.docs]) {
        const tenants = (doc.get('tenants') as string[] | undefined) ?? [];
        if (tenants.some((t) => t === 'uhu' || t === c.tenantId)) own.set(doc.id, doc);
      }
      const contacts = await Promise.all([...own.values()].map((doc) => doc.ref.collection('private').doc('contact').get()));
      return contacts.filter((snap) => snap.exists) as unknown as QueryDocumentSnapshot[];
    },
    tenantScope: 'none',
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },
  {
    // Ratings are ABOUT the helper (`helperKey` = the helper document id: `<personKey>` for the 1LS profile,
    // `<tenantId>.<personKey>` for the 2LS one, see helperDocId). The text is the helper's own reputation data;
    // on the helper's erasure the published ratings and anything still queued are deleted, and exported in full.
    // Nothing here names the rater: the queue carries no request key and no requester (rate.ts), so the
    // requester's side has nothing to erase.
    collection: 'uhu-ratings',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-ratings').where('helperKey', 'in', [c.personKey, `${c.tenantId}.${c.personKey}`]),
    tenantScope: 'none',
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },
  {
    // Functions-only queue of ratings not yet published; same helper link and same handling as `uhu-ratings`.
    collection: 'uhu-rating-queue',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-rating-queue').where('helperKey', 'in', [c.personKey, `${c.tenantId}.${c.personKey}`]),
    tenantScope: 'none',
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },

  {
    // A library entry (video or guide, phase B of spec 1.188 §10) the subject wrote: `authorPersonKey` /
    // `authorName` name the author. Exported in full (it is the author's own work). On erasure the entry is
    // archived (out of every list), `authorName` becomes the erasure pseudonym and `authorPersonKey` is cleared —
    // the readers' thanks and ratings stay with the archived entry, they name nobody. Entries are 1LS
    // (tenants exactly ['uhu']); `matches` keeps the shared scope like the other UHU rows.
    collection: 'uhu-library',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'retain',   // the author's own contribution to the shared library, not the club's
    find: (c: SubjectCtx) => db().collection('uhu-library').where('authorPersonKey', '==', c.personKey),
    tenantScope: 'none',
    matches: (doc, c) => ((doc.get('tenants') as string[] | undefined) ?? []).some((t) => t === 'uhu' || t === c.tenantId),
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['authorPersonKey', 'authorName'],
    // the uploaded video goes too: onUhuLibraryWritten deletes the file once the path is cleared
    recomputeDerived: () => ({ isArchived: true, videoDocumentKey: '' }),
    retention: CLUB_RECORD,
  },
  {
    // The readers' ratings OF the subject's library entries (`entryKey` = the entry's id; `helperKey` stays empty),
    // published and still queued. They are about the author's work, so the export carries them with the entries.
    // They name nobody (no rater, no request): on erasure they stay with the archived, pseudonymised entry, as the
    // `uhu-library` row says. Reached through the author's entries, in the same scope as that row.
    collection: 'uhu-library/ratings',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-library').where('authorPersonKey', '==', c.personKey),   // the entries; `resolve` reaches their ratings
    resolve: async (c: SubjectCtx) => {
      const entries = await db().collection('uhu-library').where('authorPersonKey', '==', c.personKey).get();
      const keys = entries.docs
        .filter((doc) => ((doc.get('tenants') as string[] | undefined) ?? []).some((t) => t === 'uhu' || t === c.tenantId))
        .map((doc) => doc.id);
      if (keys.length === 0) return [];
      const snaps = await Promise.all(['uhu-ratings', 'uhu-rating-queue'].flatMap((name) =>
        chunk(keys).map((part) => db().collection(name).where('entryKey', 'in', part).get())));
      return snaps.flatMap((snap) => snap.docs);
    },
    tenantScope: 'none',
    onExport: 'full',
    onErasure: 'retain',
    retention: CLUB_RECORD,
  },

  {
    // The topics a member follows for the weekly digest (spec 1.188 B5). Document id = `<personKey>`, so `find` is
    // the id equality; `tenants` is always ['uhu']. Exported in full, deleted on erasure; the member's own, not the club's.
    collection: 'uhu-follows',
    dataClass: 'content',
    tier: 'T4',
    onTenantExit: 'retain',
    find: (c: SubjectCtx) => db().collection('uhu-follows').where(FieldPath.documentId(), '==', c.personKey),
    tenantScope: 'none',
    matches: (doc) => ((doc.get('tenants') as string[] | undefined) ?? []).includes('uhu'),
    onExport: 'full',
    onErasure: 'delete',
    retention: CLUB_RECORD,
  },

  // ─────────────────────────── contacts mirror (spec 1.159) ───────────────────────────
  {
    // the admin's app password for the CardDAV book: doc id = sha256(token), never the token
    collection: 'carddavTokens',
    dataClass: 'identity',
    tier: 'T2',   // a convenience the admin switched on; revocable at any time
    onTenantExit: 'delete',   // opens only this tenant's book
    find: (c: SubjectCtx) => db().collection('carddavTokens').where('uid', '==', c.uid).where('tenantId', '==', c.tenantId),
    tenantScope: 'inQuery',
    matches: (doc, c) => doc.get('uid') === c.uid && doc.get('tenantId') === c.tenantId,
    onExport: 'full',         // uid, tenant and dates — the doc id is a hash, the password itself is never stored
    onErasure: 'delete',
    retention: CARDDAV_UNTIL_REVOKED,
  },
  {
    // the subject's rendered lookup card (name, nickname, employer, phones, emails) in the tenant's
    // book: `contactsDavBooks/{tenantId}/cards/person-<okey>`; the root's `index` holds only the uid
    collection: 'contactsDavBooks/cards',
    dataClass: 'contact',
    tier: 'T4',   // the account holder's caller lookup — a copy of contact data the tenant keeps
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('contactsDavBooks').doc(c.tenantId).collection('cards')
      .where(FieldPath.documentId(), '==', `person-${c.personKey}`),
    tenantScope: 'none',      // path is already pinned to the tenant and the subject's personKey
    onExport: 'full',
    onErasure: 'delete',      // the next rebuild would drop it anyway once the person is gone
    retention: CARDDAV_BOOK,
  },

  // ─────────────────────────── Tresor / vault (spec 1.196 §12) ───────────────────────────
  // Everything here except the vault name is ciphertext or a public key: the server cannot read an entry.
  {
    // `UserKeysCollection`: userKeys/{personKey} — the identity and signing PUBLIC keys and the sealed private
    // keyset (ciphertext). One per person, not per tenant, so a tenant exit only strips the tenant.
    collection: 'userKeys',
    dataClass: 'identity',
    tier: 'T2',   // the person sets up the vault voluntarily
    onTenantExit: 'detach',
    find: (c: SubjectCtx) => db().collection('userKeys').where(FieldPath.documentId(), '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // public keys and ciphertext: nothing secret, the member's own record
    onErasure: 'delete',
    retention: VAULT_WHILE_USED,
  },
  {
    // `VaultCollection`: the subject's PERSONAL vault (ownerKind 'person', ownerKey = RAW personKey). An office
    // vault belongs to the office, not to its holder; the holder's access to it is the `vaults/shares` row.
    // Deleting the vault doc lets `onVaultWritten` remove its entries, shares and the encrypted files in the
    // private bucket (tenant/{t}/vault/{vaultKey}/).
    collection: 'vaults',
    dataClass: 'content',
    tier: 'T2',   // the person's own, voluntary safe
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('vaults').where('ownerKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    matches: (doc, c) => doc.get('ownerKind') === 'person' && doc.get('ownerKey') === c.personKey,
    onExport: 'full',             // name, icon, colour and dates; the entries are ciphertext and stay in the app
    onErasure: 'delete',
    retention: VAULT_WHILE_USED,
  },
  {
    // vaults/{vaultKey}/shares/{personKey}: the subject's key to an OFFICE vault (wrapped vault key, ciphertext).
    // Reached through the vaults that list the subject as a member. Deleting it ends the access; the next
    // responsibility change or nightly run removes the person from memberPersonKeys and asks for a rotation.
    collection: 'vaults/shares',
    dataClass: 'identity',
    tier: 'T4',   // access to the office's (the club's) vault
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('vaults').where('memberPersonKeys', 'array-contains', c.personKey),
    resolve: async (c: SubjectCtx) => {
      const vaults = await db().collection('vaults').where('memberPersonKeys', 'array-contains', c.personKey).get();
      const shares = await Promise.all(vaults.docs.map((v) => v.ref.collection('shares').doc(c.personKey).get()));
      return shares.filter((s) => s.exists) as QueryDocumentSnapshot[];
    },
    tenantScope: 'tenantsArray',
    onExport: 'none',             // a wrapped key is useless outside the app
    onErasure: 'delete',
    retention: VAULT_WHILE_USED,
  },
  {
    // vaultBackupKeys/{tenantId}/trusteeShares/{personKey}: the subject's Shamir share of the tenant's backup
    // key, encrypted to them (spec §7.1). Useless alone. Trustee removal flag: deleting it does NOT take the
    // person off `vaultBackupKeys.trusteePersonKeys` (see the `gap: vaultBackupKeys` line) — an admin must run
    // «Treuhänder ändern» (§7.3) so the remaining trustees still reach the threshold.
    collection: 'vaultBackupKeys/trusteeShares',
    dataClass: 'identity',
    tier: 'T4',
    onTenantExit: 'delete',
    find: (c: SubjectCtx) => db().collection('vaultBackupKeys').doc(c.tenantId).collection('trusteeShares')
      .where(FieldPath.documentId(), '==', c.personKey),
    tenantScope: 'none',      // path is already pinned to the tenant and the subject's personKey
    onExport: 'none',         // ciphertext only
    onErasure: 'delete',
    retention: VAULT_WHILE_USED,
  },
  {
    // `VaultRecoveryCollection`: a recovery request whose TARGET is the subject (the log entry «who, when, which
    // vault, which target», §7.2 step 5). The requester and the approving trustees: see the gap line below.
    collection: 'vaultRecoveries',
    dataClass: 'log',
    tier: 'T4',
    onTenantExit: 'retain',   // the club's log of who restored access to its vault
    find: (c: SubjectCtx) => db().collection('vaultRecoveries').where('targetPersonKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // keys, dates and the state; the approvals are ciphertext
    onErasure: 'delete',
    retention: LOG_24M,
  },
  {
    // Video-Anruf (spec 1.187 §4, owner decision R6 of 2026-12-22): callerKey, callerName, the invitee map
    // (personKey → state, name, invitedBy, invitedAt, answeredAt), ringingKeys, participantKeys and the call times —
    // who called whom. `participantKeys` lists everyone ever invited, caller included, so it is the exact link. The
    // call is shared: erasure takes the subject out (their key leaves both key arrays here; `callAfterErasure`
    // drops their invitee entry, clears `invitedBy` where they rang someone and, if they started the call,
    // `callerKey`/`callerName`) and keeps the other participants' data. The export lists the whole call: the
    // others' names and states are what the subject saw in the call's status strip. A Firestore TTL policy on
    // `expireAt` deletes every call 30 days after `createdAt`.
    collection: CallCollection,
    dataClass: 'communication',
    tier: 'T4',
    onTenantExit: 'anonymize',
    find: (c: SubjectCtx) => db().collection(CallCollection).where('participantKeys', 'array-contains', c.personKey),
    tenantScope: 'tenantsArray',  // a UHU call (1.188) lists both clubs; any other call exactly one
    onExport: 'full',
    onErasure: 'anonymize',
    anonymizeFields: ['participantKeys', 'ringingKeys'],
    recomputeDerived: (d) => callAfterErasure(d),
    retention: CALL_TTL,
  },

  // ─────────────────────────── calendar sync (spec 1.244) ───────────────────────────
  {
    // `CalendarSyncCollection`: doc id `<uid>_<tenantId>` — the connected Google account e-mail, state and last
    // sync; no token. Deleting the doc is enough: the trigger onCalendarSyncDeleted then removes the Google
    // calendar (if it can), revokes the grant and deletes token and server-only sync state (`_calendarSyncState`).
    collection: CalendarSyncCollection,
    dataClass: 'identity',
    tier: 'T2',   // the member connects their Google account voluntarily
    onTenantExit: 'delete',   // writes only this tenant's calendar
    find: (c: SubjectCtx) => db().collection(CalendarSyncCollection).where('personKey', '==', c.personKey),
    tenantScope: 'tenantsArray',
    onExport: 'full',             // accountEmail, state, syncedAt and the keys; nothing secret
    onErasure: 'delete',
    retention: CALENDAR_SYNC_UNTIL_DISCONNECTED,
  },
];

export function entriesFor(mode: 'full' | 'index'): readonly SubjectDataEntry[] {
  return SUBJECT_DATA_MAP.filter((e) => e.onExport === mode);
}

/** Applies a row's `tenantScope`. Exported for tests; call `resolveDocs` instead. */
export function inTenant(entry: SubjectDataEntry, doc: QueryDocumentSnapshot, ctx: SubjectCtx): boolean {
  switch (entry.tenantScope) {
    case 'tenantsArray':
      return ((doc.get('tenants') as string[] | undefined) ?? []).includes(ctx.tenantId);
    case 'docPath':
      // e.g. esignAudit/{tenantId}/deletions/{esignId} — the tenant is the grandparent
      return doc.ref.parent.parent?.id === ctx.tenantId;
    case 'inQuery':
    case 'none':
      return true;
  }
}

/**
 * **The only supported way to read a row.** Runs the contract pipeline in the
 * normative order: `find` → `tenantScope` → `matches`.
 *
 * Do not call `entry.find(ctx).get()` yourself. It compiles, it looks right, and on
 * the 8 rows that carry a `matches` it returns other members' documents — which the
 * export would then hand to the requester and the erasure executor would anonymise or
 * delete. `find` is exported only so the tests can assert its query shape.
 *
 * The result is also what `blocksErasure` must be fed (contract step 4).
 */
export async function resolveDocs(entry: SubjectDataEntry, ctx: SubjectCtx): Promise<QueryDocumentSnapshot[]> {
  const docs = entry.resolve ? await entry.resolve(ctx) : (await entry.find(ctx).get()).docs;
  return docs.filter((doc) => inTenant(entry, doc, ctx) && (entry.matches?.(doc, ctx) ?? true));
}

/**
 * The documents a row's `anonymizeArrayItems` reaches, after the row's `tenantScope`.
 * Empty for a row without one. The element-level subject check happens in the patch
 * (`arrayItemsPatch`), so no `matches` step is needed here.
 */
export async function resolveArrayItemDocs(entry: SubjectDataEntry, ctx: SubjectCtx): Promise<QueryDocumentSnapshot[]> {
  if (!entry.anonymizeArrayItems) return [];
  const spec = entry.anonymizeArrayItems;
  const keys = new Set([ctx.personKey, ...((await spec.extraKeys?.(ctx)) ?? [])].filter((k) => k !== ''));
  const docs = (await spec.find(ctx).get()).docs;
  // keep only the documents that really hold the subject: a scan `find` (mailings) over-fetches, and the
  // erasure preview counts exactly what this returns
  return docs.filter((doc) => inTenant(entry, doc, ctx) && holdsSubject(spec, doc, keys));
}

function holdsSubject(spec: ArrayItemAnonymization, doc: QueryDocumentSnapshot, keys: Set<string>): boolean {
  if (spec.arrayField === '') return keys.has(String(doc.get(spec.keyProp) ?? ''));
  const value = doc.get(spec.arrayField) as unknown;
  return Array.isArray(value) && value.some((el) => el !== null && typeof el === 'object'
    && keys.has(String((el as Record<string, unknown>)[spec.keyProp] ?? '')));
}

// ──────────────────────────────────────────────────────────────────────────────────
// Collections deliberately WITHOUT a row. Keep this list in sync with
// `libs/shared/models/src/lib/**` — the privacy audit grades this file against the
// live collection list and an unexplained omission becomes a permanent finding.
// The completeness test derives the constant list from `@okr/shared-models` and parses
// the comments below, so a newly added collection fails the test until it is a row,
// a `not personal data:` line, or a `gap:` line.
// ──────────────────────────────────────────────────────────────────────────────────
// gap: vaultBackupKeys — vaultBackupKeys/{tenantId}.trusteePersonKeys / dealerPersonKey hold RAW personKeys of the
//   tenant's vault trustees (spec 1.196 §7.1). Keyed by tenant, so no subject row; neither erasure nor exit
//   removes a trustee from the list — only the «Treuhänder ändern» ceremony (§7.3, `vault` op replaceBackupKey)
//   does. Also open: vaultRecoveries.requestedBy and approvals[].trusteePersonKey of a trustee subject are not
//   reached (the row finds the target only).
// gap: vaultTrusteeChanges — vaultTrusteeChanges/{key}.proposedBy / newTrusteePersonKeys / approvals[].trusteePersonKey
//   hold RAW personKeys of current and proposed vault trustees (spec 1.196 §15.2). Tenant-scoped, short-lived
//   ceremony record (open at most 7 days, then done / expired / cancelled); no subject row, so neither erasure nor
//   exit removes a trustee from a past change — same open point as `vaultBackupKeys`.
// gap: provider-connections — a person's Google Drive connection (external office integration, phase 1):
//   ownerPersonKey / ownerUid and the Google account e-mail. No subject row yet: a faithful erasure must also revoke the
//   Google grant and delete `provider-tokens`, which the generic delete executor cannot do. Until then the owner
//   disconnects in the app (revokes at Google, deletes the token, status `revoked`; the connection doc with the e-mail
//   stays); exit / erasure do not.
// gap: provider-tokens — server-only sealed refresh tokens and short-lived parked OAuth grants, doc id = the connection
//   okey (the grant's connectionKey) / grant key. Not exportable (a credential); removed only by «Trennen» of the owner
//   (or the sync's expiry sweep for grants) — see `provider-connections`.
// gap: external-docs — a linked Drive file: ownerPersonKey, title and the Drive link. No subject row yet; the snapshot
//   documents it imported are ordinary `documents` and are covered by their own row. «Trennen» stops the channels but keeps the links.
// not personal data: partners — the partner COMPANY's operational record (C3 §5): contract
//   dates, status, heartbeat, the reporting identity's uid. Its people live on the partner's
//   Org in `bkg` (orgKey), which the orgs row already covers.
// not personal data: contract-kinds — tenant configuration for a requestable contract kind (1.87):
//   template/group/org keys, signer roles + responsibility keys, terms. No natural person's data.
// not personal data: mailAliases — sync state of a managed role/group mail alias (1.186): the public
//   address, a provider id, a hash of the targets and a state. No target address and no person key
//   (sourceKey is `responsibility.<okey>` / `group.<okey>`).
// not personal data: cost-centers — a Kostenstelle (1.65): Ressort name/number, a tree link
//   (parentKey) and a `responsibilityKey` reference. No natural person's data is stored on it.
// not personal data: budget-versions — a budget version (1.65 phase 2): name, fiscalYear, status
//   and the approval reference. No natural person's data.
// not personal data: budget-lines — one budget cell (1.65 phase 2): costCenterKey, accountKey and
//   an amount under a version. No natural person's data.
// gap: security-activity — the raw security activity log (spec 1.228 §3.4): uid, personKey, loginName, ip, userAgent
//   of the acting user. Server-only, operator-readable, retention clears ip/userAgent after 90 days and deletes
//   after 1 year (legal hold exempt). No erasure/export row yet; the retention job is the only cleanup. The types
//   `ransomware`, `infraChange` and `credentialChange` of securityAudit (plan E) also carry the principal email of the
//   cloud console or API caller (loginName, details.principal, details.by): operators mostly, deleted after 1 year.
//   `accountOff` (operator-accounts.ts) carries the uid of an operator whose login was switched off or deleted.
//   `ransomware` of the write counters (wipe-check.ts) carries the writer (uid, or loginName and details.writer) and a
//   count, never a document's content; its event does too. The types `stepUp`, `stepUpFailed` and `blockedSignIn` (plan F)
//   carry the same fields of the acting user.
// gap: security-events — a security finding (spec 1.228): uid, personKey, loginName, ip, userAgent. Same retention
//   as security-activity (1 year, legal hold exempt), the principal email of `ransomware` and `infraChange` events
//   included; no erasure/export row yet.
// gap: history — the append-only hash-chained case history under security-events/{id}/history (spec 1.228): operator
//   uids and free text. Deleted with its event by the retention job; exempt from deletion requests (tamper
//   evidence, decision 10 of 2026-12-17).
// gap: security — the single project write-lock doc `security/lock` (plan E of spec 1.228): by (an operator uid or
//   `auto:<rule>`), reason, since and the linked eventKey. Server-only, operator-readable. It exists only while the
//   project is locked; its case history (the `history` collection above) stays. No erasure/export row.
// gap: known-networks — per uid the countries and ASNs a user signed in from (spec 1.228); server-only, entries
//   older than 90 days are dropped by the retention job. Also `permits[]` (country, until): countries the operator allowed
//   for 24 hours («Einmal erlauben»); expired ones are dropped at the next write. No erasure/export row yet.
// gap: security-counters — server-only (spec 1.228). Holds the attempt counters of Plan B (failed logins and reset
//   requests, per account and per IP and hour): the doc carries the uid or the typed login name (an unknown name is
//   cut to 100 characters, kept as `tenant:name`) or email, or the IP (IPv6: its /64 only), plus a minute histogram; the document id is a sha256
//   prefix only. They expire by a Firestore TTL policy on `expireAt` 7 days after the attempt, the sweep's claims
//   `raised_<hash>` the same way; nothing outlives that, so there is no erasure or export row (same reason as
//   `webauthn-challenges`). Also holds, per uid and UTC hour, logActivity's call cap `activity_<hash16(uid)>_<hour>`
//   (a call count), the export rows counter `exportRows_<hash16(uid)>_<hour>` (pii rows exported) and the mail
//   recipients counter `mailRecipients_<hash16(uid)>_<hour>` (recipients mailed, no address); all three carry
//   a sha256-prefix id and counts only and expire by the same 7-day TTL. Also holds the denied-call counters
//   `callDenied_<uid|ip>_<hash16(subject)>_<hour>` (spec 1.228 §4.8): per signed-in uid, or per IP (IPv6: its /64)
//   for an anonymous caller, the counts of refused calls per answer and function, the uid or IP in the body and
//   `imp` for an impersonation session; a sha256-prefix id and the same 7-day TTL, so no erasure or export row. Also holds the
//   write counters of the ransomware rules `wipe_<hash16(writer)>_<10 minutes>` (counts of deletes, overwrites and
//   encrypted-looking updates) and their claims `wipeClaim_<rule>_<hash16(writer)>_<10 minutes>_<step>`: a sha256-prefix
//   id, no uid or email in the body, the same 7-day TTL, so no erasure or export row. Also holds the retention watermarks `retention_<collection>` (a cutoff, no personal
//   data), the push claims `push_<hash>` (sha256 prefix of subject|type; lastPushAt and the event type) and the
//   health doc `health` (ISO times and error codes of the sweep, the push and the watchdog; no personal data). Also holds
//   the writer notes `roleWriter_<random id>` (plan F): the uid of the admin who changed roles, hash16 of the target uid
//   and a hash of the roles; 24 hours, then the TTL. And the switch `stepUp` (enforce, at; no personal data).
// not personal data: cost-allocations — an Umlage rule (1.65 D24): fiscalYear, side, from/to Kostenstelle keys,
//   title, a fixed amount or a percentage. Club structure, no person.
// not personal data: commissionEntries — a ledger line (C3 §7): partnerKey, tenantId, band,
//   amounts. No natural person appears on it; the contact-of-record stays on the metering
//   record it was derived from.
// gap: listing-images — documents with folderKeys `listing.<okey>` (the pictures of a listing, spec 1.183) are
//   not cleaned up when the listing is erased (phase A): no row reaches them, they stay in the album and storage.
// not personal data: uhu-rated — functions-only «already rated» markers: an empty document under
//   sha256(requestKey + secret). No time, no key, no person: nobody without the secret can tell which request it marks.
// gap: marketplace-placement — the private/placement sub-document of a listing (phase C, `takerName`) has no row
//   yet; phase A writes none. Add one (anonymise `takerName`) with phase C.
// not personal data: marketplace-boards — a board's name, kinds and settings (1.183); no author or subject field.
// not personal data: news-channels — a club-curated feed/stream channel (NewsCenter): title, segment, feedUrl,
//   order, viaRelay. Curated by admins, no natural person's data.
// not personal data: formStats — response counters per form / form×section (1.125 B), no answers
//   and no person: a count and the form/section id only.
// gap: subscriptions — how a tenant pays bkaiser (Stripe billing): doc id = tenantId, `billingEmail` (the
//   tenant's billing contact, a natural person's e-mail, like the metering contact below), the Stripe
//   customer id and a saved payment method's display data (brand, last4, PayPal payer e-mail). Keyed by
//   TENANT, not by person, so no subject lookup exists. Not yet a row: export/erasure of the billing
//   contact is still to be decided; erasure must also detach the Stripe payment method.
// gap: credit-accounts — a tenant's prepaid credit balance (doc id = tenantId); its `entries`
//   sub-collection ledger lines carry `createdBy` (the uid of the admin who booked a correction). A
//   financial record of the org (OR Art. 958f retention applies), but the uid links a line to a natural
//   person, so it is not «not personal data». Not yet a row.
// gap: payment-attempts — one Stripe collection attempt of a tenant (state, amount in Rappen, Stripe ids,
//   booking keys, error text) that carries `createdBy` (the uid of the admin or treasurer who opened it). Not yet a row.
// not personal data: platform-config — platform-wide configuration (doc 'billing': operator tenant and
//   accounting tenant ids). No natural person's data. Doc 'billing-private' holds `excludedUids` (uids of the
//   operator's internal test accounts, never counted as billable users): operator configuration, never
//   client-readable (rules: no access), not a data subject's record.
// gap: external-reports — marks that a case (e.g. a membership change) was reported to an external
//   organisation (spec 1.133): externalOrg, caseKey/caseType, externalRef, reportedAt and `subjectKey`
//   ('person.<okey>'). No name or contact detail is stored, but `subjectKey` links the marker to a
//   natural person, so it is not classified as «not personal data». Not yet a row: erasure/export of
//   these markers is still to be decided.
// gap: meteringRecords — carries ONE business-role contact per reported tenant (C2 §7:
//   `contact.name/role/email`, never member data). It is personal data of a natural person and
//   bkaiser is its INDEPENDENT CONTROLLER, not a processor — so it is deliberately not reachable
//   from a tenant member's own erasure: the contact is a person at the partner's END CUSTOMER,
//   who is not a subject of any bkaiser-hosted tenant and whose erasure request reaches bkaiser
//   directly, never through `eraseMyData`. Turning it into a row would require SubjectCtx to
//   carry an identity that does not exist in this system. Retention and the direct-request path
//   are C3 §9's open item.
// gap: schieber-tables — a live Schieber table (spec 1.215 «Mode 2»): hostPersonKey, guestPersonKey,
//   hostName, guestName, the invitation status and the game state. It records who played with whom, so it is
//   personal data. Deleted by a Firestore TTL policy on `expiresAt` (an invitation after 5 minutes, a running
//   table 10 minutes after the host's last write). Not yet a row: the TTL bounds the exposure to minutes, so
//   export and erasure are left open.
// gap: hands — schieber-tables/{id}/hands/{guestPersonKey}: the guest's cards of the current hand, keyed by the
//   guest's personKey. Same TTL policy on `expiresAt` as its parent table; same reason for no row.
// gap: kringdog-tables — a live KringDog table (spec 1.227 «Live play»): hostPersonKey, hostName, the seats
//   (guest personKeys and names), guestPersonKeys, the invitation status, the heartbeat per personKey and the game
//   state. It records who played with whom, so it is personal data. Deleted by a Firestore TTL policy on `expiresAt`
//   (an invitation after 5 minutes, a running table 10 minutes after the host's last write). Not yet a row: the TTL
//   bounds the exposure to minutes, so export and erasure are left open. Its hands/{guestPersonKey} are covered
//   by the `hands` gap above (same collection group, same TTL).
// gap: actions — kringdog-tables/{id}/actions/{guestPersonKey}: a guest's pending move, keyed by the guest's
//   personKey; deleted by the host on use and by the same TTL policy on `expiresAt`. Same reason for no row.
// gap: webauthn-challenges — a single-use WebAuthn challenge (spec 1.120): purpose, challenge,
//   rpId, origin, tenantId and, for a registration, the uid. Deleted on first use and by a
//   Firestore TTL policy on `expireAt` within 5 minutes otherwise; never exported (nothing about
//   the person outlives the sign-in attempt).
// not personal data: aliasSpaces — alias namespace CONFIGURATION (charset, length, tracking
//   default, roleNeeded). No person field, no createdBy; the aliases minted inside it are the
//   personal-data side and have their own row.
// not personal data: aliasStats — per-alias DAILY AGGREGATES (count, referrer host, device
//   class, country). Deliberately no IP and no uid: that is precisely why `counter` is the
//   recommended default tracking level. If a person were identifiable here, the default
//   would be the wrong one. Written by the resolver from Teilprojekt 4.
// NOTE (Teilprojekt 4): `aliasEvents` — one row per click WITH a hashed IP and the uid — is
//   personal data and will need a real row here, not a line in this block. It has no model
//   constant yet, so the completeness test does not demand it today. Do not let it ship
//   unregistered: `uid` is in SUBJECT_LINK_FIELDS, so audit check 11 fires on its first write.
// not personal data: weather — meteorological measurements and forecasts, one document per
//   LOCATION and day. Keyed by locationKey, never by a person: no subject link field, no
//   createdBy, and nothing a data subject could be identified from. That a member happens to
//   have looked at a forecast leaves no trace here — the documents are written by the
//   scheduler for the tenant's locations, whether anybody reads them or not.
// not personal data: weather-radar — the MeteoSwiss precipitation radar's frame list (spec 1.110):
//   one shared document of image paths and timestamps for the whole country. Written by the
//   scheduler, tied to no person, location of a member or tenant.
// not personal data: energy-figures — public municipal aggregates and tariffs, one document per BFS number.
// not personal data: hearingQuizNodes — the Hörtraining CONTENT tree (folders, questions, clips)
//   authored by content admins. `parentKey` is the parent FOLDER's okey, never a person; nothing
//   in a node records who wrote it or who answered it — answers live in `hearingQuizResults`.
// not personal data: crosswordTopics — the Kreuzworträtsel CONTENT (answer/clue pairs and the
//   generated grid) authored by content admins. No person field and no createdBy; a player's
//   solve progress lives only in browser localStorage, never written to this collection.
// not personal data: accounts — chart of accounts (account numbers, names, hierarchy)
// not personal data: accounting-configs — per-tenant accounting settings
// not personal data: app-config — tenant configuration; opEmail/dpoEmail are operator
//   role addresses published on purpose, never a data subject's contact details
// not personal data: asset-categories — depreciation categories
// not personal data: asset-movements — asset postings, reference assets and accounts only
// not personal data: bank-profiles — the tenant's own bank account (IBAN + ledger account
//   and CSV format), organisation config, no subject
// not personal data: bank-rules — statement-text → title/account mapping rules authored
//   by the treasurer
// not personal data: boat-targets — one document per tenant (id = tenantId) holding the
//   Bootseinteilung grid: target counts per year/usage/type, per-season budgets, and slot
//   labels. No person field and no createdBy. `labels[].text` is free text, but it is a
//   planning note about a boat slot ("Ersatz für Gig-Doppel"), not about a person.
// not personal data: booking-lines — debit/credit lines, reference accounts and amounts
// not personal data: calendars — calendar definitions (name, colour, visibility)
// not personal data: categories — enum/value lists used by dropdowns
// not personal data: erasure-log — CF-written evidence that an erasure ran: counts per
//   collection and a salted, per-tenant pseudonym. Never a name, e-mail, personKey or
//   uid, and never a statement about whether the person record survived (D-P5-2).
// not personal data: cost-entries — platform cost amounts per subscription contract and month (spec 1.198); no person data
// not personal data: exchange-rates — currency rates
// not personal data: formDefinitions — form templates (field definitions, no submissions)
// not personal data: i18nDefault — translation keys and default texts
// not personal data: i18nTenantOverride — per-tenant translation overrides
// not personal data: ledger-balances — sums per books, month, account, Kostenstelle and project (spec 1.177)
// not personal data: icons — icon catalogue
// not personal data: menuItems — navigation configuration
// not personal data: ocr-rules — vendor→account mapping rules
// not personal data: orgs — legal entities, not natural persons. A sole proprietorship
//   can blur that line; the operator handles such a request manually (see report).
// not personal data: pages — CMS page structure (ordered section keys)
// not personal data: periods — fiscal periods
// not personal data: resources — boats, rooms and other club resources
// not personal data: swissCities — public postal-code reference data
// not personal data: tags — tag catalogue
// not personal data: templates — PDF/document templates
// not personal data: vat-codes — VAT rate definitions
// not personal data: websiteContent — public marketing content; retired 2026-11-16, docs archived
// not personal data: workflow-rules — tenant policy ("on this event, notify whoever is
//   responsible"). References a responsibility role, never a person; the tasks it opens
//   are the personal-data side and are covered by the `tasks` row.
//
// ── KNOWN GAPS: these DO hold personal data but carry no usable subject link. They
//    are not rows because a `find` would be a guess; each needs a schema change first.
//    Do not silently drop them from a later audit.
// gap: payments — recipientName / recipientIban / recipientAddress are free text copied
//   from the bill; PaymentModel has no person or org FK. A transitive route does exist
//   (payments.billKey → the bills row), so a payment made against a bill the subject
//   issued IS reachable; what stays unreachable is a payment whose recipient never had
//   a bill in okr. A recipientKey + recipientModelType pair would turn this into a row.
// gap: ocr-results — vendor/amount extracted from a receipt, linked only via
//   correlationKey → expenses. Reachable transitively once the expense row is erased.
// gap: expense-documents — OCR metadata for an expense receipt, linked only by
//   expenseKey. Same transitive path as ocr-results.
// gap: finance-documents — vouchers, invoice/reminder PDFs migrated from bexio (spec 1.68);
//   the files sit in the private bucket. No person FK: reachable only transitively through
//   the record that names them (bookings.documentKeys, invoices.documentKey/reminders,
//   bills.attachments), whose rows already cover the subject. Treasurer-only read.
// gap: finance-comments — the Verlauf of invoices and bills: bexio comments (spec 1.68), events
//   written by the invoice/bill Cloud Functions (may list email recipients) and treasurer notes,
//   linked by parentKey 'invoice.<okey>' / 'bill.<okey>' only; free text may name a person.
//   Reachable through the invoices/bills row. Treasurer-only read.
// gap: bank-import-rows — counterparty name extracted from a bank statement line (payee,
//   rawText), no subject link (no personKey); the same name lands on the posted booking's
//   counterparty, so erasure/anonymisation follows the bookings row (spec 1.60)
// gap: app-status — the single global chat-maintenance doc `app-status/chat` (spec 1.107, no
//   tenants[]). It holds a few admins' and testers' personKeys PLUS display names: blockedBy /
//   updatedBy (personKey) and exempt[] ({personKey, name}). Array-of-object elements cannot be
//   queried by personKey alone, and the doc is global, so it is not a row. An access request
//   would miss it and an erasure would leave the person's name in exempt[] (and the key in
//   blockedBy/updatedBy) until an admin removes the tester; the admin's free-text `message`
//   may also name someone. Only a handful of operators are affected, never ordinary members.
// gap: journals — a travel journal (spec 1.113): authorKeys[]/authors[] and guests[] name persons;
//   title and dates are the authors' own. Export and erasure rows come with the guest plan (plan 6),
//   which also decides what an author's erasure does to a co-authored journal. Authors only today.
// gap: journal-changes — the append-only change log of a travel journal: authorKey plus the
//   authors' own text, photo metadata (GPS, time) and device ids. Never updated or deleted by
//   design (spec 1.113 §3.5); export/erasure with plan 6.
// gap: footprints — journals/{jk}/footprints and journals/{jk}/sections (the blocks, authorKey + text), materialised from journal-changes by
//   applyJournalChange; place, date, GPS of the authors' trip. Follows the journal-changes row.
// gap: images — journals/{jk}/images, materialised photo metadata (authorKey, GPS, time, private-bucket
//   paths); the files live in the private bucket under tenant/<t>/journal/<jk>/. Follows journal-changes.
// gap: tracks — journals/{jk}/tracks/{trk__<jk>__<tripKey>} (spec 1.154 phase 5): an author's recorded tracker trip as a
//   derived copy — simplified GPS points with time and height, distance, duration, transport modes, photo positions,
//   authorKey. Allow-listed: no heart rate, steps, strokes or crew. Materialised from journal-changes by
//   applyJournalChange; guests see the copy of a track section on a published footprint. Follows journal-changes.
//   Sensitivity: time-stamped positions form a movement profile (where the author was when, to the second); guests
//   see point times and heights of a published track (ruling R2). An archived journal keeps the trace — in the
//   track doc and in the never-deleted change log — until an erasure removes it (plan 6).
// gap: private — journals/{jk}/private/{peer,guestLinks}: the P2P secret and the guests' link codes
//   (personKey per link). Function-only access; erasure of a guest's link with plan 6.
// gap: guest-visits — journals/{jk}/guest-visits: per visit of a guest the personKey, IP address, device id,
//   system and browser, approximate place and the footprints opened; deleted after 90 days (`expireAt`) and when
//   the guest is removed. Function-only access; export/erasure with plan 6.
// gap: guest-stats — journals/{jk}/guest-stats/{personKey}: visit totals of a guest (first/last visit, count,
//   visits per footprint), and for the new/changed badges (1.243) a content mark per footprint as last shown and at
//   the previous visit (`seen`, `baseline`) with the time of the last activity (`seenAt`); no IP address or place.
//   Deleted when the guest is removed; export/erasure with plan 6.
// gap: reactions — likes on a travel-journal footprint (spec 1.113 §3.4, plan 7), at
//   journals/{jk}/reactions: personKey in the doc id and field, materialised from journal-changes. The
//   journal's comments live at journals/{jk}/comments (CommentModel shape, authorKey + authorName + text of
//   authors AND guests) — NOT reached by the top-level `comments` row. Guests are persons without an
//   account: export/erasure of their comments and likes needs a journal-scoped row that reads the
//   change log by authorKey; recorded as a gap until then (guests can ask the authors to delete).
// gap: journal-locks — ephemeral edit locks of a travel journal (spec 1.126 §6.2): personKey and display name
//   of the author who is editing a block right now, expiring after two minutes. Authors only; nothing to
//   export, erase on journal erasure (plan 6).
// gap: webhook-events — inbound provider webhooks (spec 1.142): the stored payload holds recipient
//   addresses and member names as the provider sent them. Expires after 30 days through the TTL policy
//   on `expiresAt`, and is Admin-SDK only (rules deny every client read and write).
// not personal data: post-orders — the Postversand lock per Pingen quote token (spec 1.150): tenantId, a
//   pending/done/failed state and two timestamps; no recipient, name or address. Admin-SDK only.
// not personal data: congratsTemplates — the birthday card of an app: texts with placeholders and drawings (spec 1.251 §9)
// not personal data: gemini-usage — token counts per tenant
// not personal data: gemini-control — budget and block, no name
// not personal data: gemini-index-queue — storage paths waiting to be indexed
// gap: journal-books — the travel book of a journal (spec 1.113 phase 2 §6), one doc per journal: updatedBy
//   (person key), the chosen guest commentKeys, export paths. The exported PDFs (exportJournalBook) in the
//   private bucket under tenant/<t>/journal/<jk>/book/ print the authors' names and, when picked, guest
//   comments with display names (design §9). Authors only; follows the journals row (plan 6).
// gap: mailPages — a Versand mail page draft (spec 1.172), with its `sections` subcollection: the mail's
//   content, which may name people, and `senderUid` (the Auth uid, not the personKey) of the sender. A
//   draft that never sent is reaped by `mailPageDraftReap` 30 days after its last edit (`changedAt`, else
//   `createdAt`; 7 days before spec 1.176); a sent one keeps only the
//   `mailingKey` link. The sender link is a uid on a subcollection-owning doc, so a `find` here would be
//   a guess; follows the mailings content until an erasure row reads by senderUid.
// gap: mailingWeb — the server-only snapshot of a sent Versand (spec 1.172), keyed by `mailingKey`. Built
//   without personal values (no name greeting, no answer or unsubscribe links), but it holds the mail's free
//   text, which may name people. No subject link of its own; follows the mailings content, as does
//   `mailings/{key}/content/sent` (spec 1.176: `letterBody` and `noticeBlocks`, the block content of a sent
//   mail, server-only, free text that may name people). `notices.blocks` (the In-App copy) is covered by the
//   `notices` row: that row finds a notice by `recipients`, exports it as an index line (subject, date) only and
//   erasure anonymizes `recipients` alone, so the block text is neither exported nor erased — like the mail's
//   content it is the association's communication, not the subject's record.
