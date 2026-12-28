/* this model is used to read the config data from the database
   the data is then made available to the application via the AppStore
   firebase config as well as API credentials are stored in the environment files, read by set-env.js during build and written into the environment.ts file
   the tenant id is the DOCUMENT ID of this document and is used to query it; it is not stored as a field (see the AppConfig class comment)
*/

import { DEFAULT_EMAIL, DEFAULT_NAME, DEFAULT_TITLE, DEFAULT_URL } from "@okr/shared-constants";
import { DEFAULT_DELIVERY_CHANNELS, DeliveryChannel } from "./enums/delivery-type.enum";
import { AvailableLanguages } from "./enums/language.enum";
import { defaultNotifications, NotificationSettings } from "./notification-settings.model";
import type { ProcessorEntry } from "./processor-entry.model";
import type { FileTransferLimits } from "./file-transfer.model";
import type { SecurityConfig } from "./security-event.model";
import type { RoleName } from "./menu-item.model";

export type PrivacyAccessor = 'admin' | 'privileged' | 'registered' | 'public';

/** Ordered from most permissive (0) to most restrictive (3). */
const ACCESSOR_RANK: Record<PrivacyAccessor, number> = {
  public: 0, registered: 1, privileged: 2, admin: 3,
};

/**
 * Convert a PrivacyUsage numeric enum value (stored on UserModel) to the
 * corresponding PrivacyAccessor string used in PrivacySettings.
 *   Public (0)     → 'public'
 *   Restricted (1) → 'registered'
 *   Protected (2)  → 'privileged'
 */
export function privacyUsageToAccessor(usage: number): PrivacyAccessor {
  switch (usage) {
    case 0:  return 'public';
    case 1:  return 'registered';
    case 2:  return 'privileged';
    default: return 'registered';
  }
}

/**
 * Return the stricter of two PrivacyAccessors (the one that requires a higher role).
 * Used to combine the app-level default with the person's own user preference:
 * the person's data is shown only if BOTH the app policy AND the person's wish allow it.
 */
export function stricterAccessor(a: PrivacyAccessor, b: PrivacyAccessor): PrivacyAccessor {
  return ACCESSOR_RANK[a] >= ACCESSOR_RANK[b] ? a : b;
}

export interface PrivacySettings {
  showName: PrivacyAccessor;
  showDateOfBirth: PrivacyAccessor;
  showDateOfDeath: PrivacyAccessor;
  showEmail: PrivacyAccessor;
  showPhone: PrivacyAccessor;
  showPostalAddress: PrivacyAccessor;
  showIban: PrivacyAccessor;
  showGender: PrivacyAccessor;
  showTaxId: PrivacyAccessor;
  showBexioId: PrivacyAccessor;
  showTags: PrivacyAccessor;
  showNotes: PrivacyAccessor;
  showMemberships: PrivacyAccessor;
  showOwnerships: PrivacyAccessor;
  showComments: PrivacyAccessor;
  showDocuments: PrivacyAccessor;
}
/**
 * ⚠️ THERE IS DELIBERATELY NO `tenantId` FIELD ON THIS CLASS. ⚠️
 *
 * A tenant's identity is the app-config DOCUMENT ID and nothing else. The whole system
 * joins on it: `AppConfigService.read(key)` → `readObject(AppConfigCollection, key)` →
 * `.doc(key)`; `AppStore` passes `store.tenantId()` (= `env.tenantId`, derived in
 * `set-env.js` from the Nx project name) as that key AND as the value for
 * `getSystemQuery(tenantId)`, i.e. `tenants array-contains <same string>`; every Cloud
 * Function does `.doc(tenantId)` too, `apply-feature-selection.ts` included. Nothing
 * anywhere issues `where('tenantId', …)` against `app-config`.
 *
 * A duplicated `tenantId` field was therefore write-only and could — and did — go stale.
 * It misled one migration attempt into keying on it, which would have mapped two config
 * docs onto one tenant. Removed 2026-08-05 by owner instruction, together with the field
 * on the live documents (`scripts/normalize-tenant-ids.mjs`). Do not reintroduce it:
 * `AppConfig` has no identity of its own, only the one its document id gives it.
 */
/**
 * What «Konto löschen» does in this tenant (spec 1.179 §9.1, approved 2026-12-13). Every mode concerns this
 * tenant only. `none`: the login goes, person and membership stay. `request`: the same, and the tenant is told
 * to end the membership. `delete`: the self-service erasure (`eraseMyData`); where it is blocked (an active
 * membership, …) the login still goes.
 */
export type AccountDeletionMode = 'none' | 'request' | 'delete';
export const ACCOUNT_DELETION_MODES: readonly AccountDeletionMode[] = ['none', 'request', 'delete'];

export class AppConfig {
  public isArchived = false;
  public description = '';

  // application information
  public appName = DEFAULT_NAME; // name of the application
  public appTitle = DEFAULT_TITLE; // title of the application on Welcome Screen
  public appSubtitle = DEFAULT_TITLE; // subtitle of the application on Welcome Screen
  public appDomain = ''; // domain of the application, e.g. example.com

  /**
   * Domain the mail provider has verified as a sender, e.g. `seeclub.org` while the app itself is
   * served from `app.seeclub.org`. Empty ⇒ fall back to `appDomain`. Read server-side by
   * `getAppEmailConfig` (apps/functions/src/auth/email-templates.ts) — declared here so the field
   * is visible to the client too (the email composer warns when a sender leaves this domain).
   */
  public emailDomain = '';
  /** id of this tenant's mail hosting at the mail provider (spec 1.186); `''` ⇒ no managed aliases */
  public mailHostingId = '';
  /** id of this tenant's domain at the domain provider (spec 1.186); `''` ⇒ none */
  public domainProviderId = '';

  /**
   * Default sender/recipient the email composer prefills, e.g. `kommunikation@seeclub.org`.
   * Empty ⇒ the composer falls back to `app@<emailDomain || appDomain>`.
   */
  public mailFrom = '';

  /**
   * Mail provider this tenant sends through: one of `mailgun_smtp`, `mailtrap_api`,
   * `netzone_smtp`, `mailtrap_test` (`VALID_PROVIDERS` in
   * apps/functions/src/auth/email-transport.ts is the authority). Empty ⇒ every sending function
   * falls back to `DEFAULT_EMAIL_PROVIDER` from that same file — never to a literal at the call
   * site, which is how the erasure notification once ended up on another provider than the rest.
   */
  public emailProvider = '';

  /**
   * UUID of this tenant's Mailtrap password-reset template (Mailtrap Dashboard → Email Templates).
   * A template UUID identifies a template, it is not a credential — it is useless without
   * `MAILTRAP_APIKEY` — so it lives here rather than in Secret Manager, which means a new tenant
   * needs one Firestore field instead of a new secret plus a functions redeploy.
   * Empty ⇒ `sendEmail` composes a plain tenant-branded HTML mail instead (see
   * apps/functions/src/auth/index.ts). Only used when `emailProvider` is `mailtrap_api`.
   */
  public mailtrapPasswordResetTemplate = '';

  /** Postversand via Pingen (spec 1.150): the tenant's default letter options, see `PostOptions`. */
  public postDeliveryProduct: 'fast' | 'cheap' | 'bulk' = 'cheap';
  public postPrintSpectrum: 'color' | 'grayscale' = 'grayscale';
  public postPrintMode: 'simplex' | 'duplex' = 'simplex';
  public rootUrl = '/public/welcome';
  public logoUrl = DEFAULT_URL;
  /**
   * The tenant's brand colour as '#rrggbb' — the Ionic `--ion-color-primary` of the tenant app.
   * Server-rendered pages and mails cannot read the app's theme, so the calendar mails and the
   * invitation answer page take their banner colour from here (apps/functions/src/calendar/mail.ts).
   * Empty ⇒ a neutral blue. The banner logo needs no field: it is the `logo-maskable.png` that
   * `pnpm logo:gen` writes beside `logoUrl`.
   */
  public brandColor = '';
  public welcomeBannerUrl = DEFAULT_URL;
  public notfoundBannerUrl = DEFAULT_URL;
  public osiLogoUrl = 'logo/general/osi.svg';

  // authentication URLs
  public loginUrl = '/auth/login';
  public passwordResetUrl = '/auth/pwdreset';

  // i18n settings
  public locale = 'de-ch'; // default locale for the application
  // Subset of AvailableLanguages this tenant exposes in the language switcher.
  // Empty/undefined ⇒ all supported languages (see AppStore.enabledLanguageCodes).
  public enabledLanguages: string[] = [...AvailableLanguages];

  /**
   * Feature blocks this tenant has switched on, by stable catalogue block id.
   *
   * ⚠️ Deliberately left WITHOUT an initializer. `AppStore.appConfig()`
   * (`libs/shared/feature/src/lib/app.store.ts`) hydrates the raw Firestore read via
   * `Object.assign(new AppConfig(tenantId), loaded ?? {})` — `Object.assign` only copies
   * keys that are actually PRESENT on `loaded`, so a legacy config doc with no
   * `enabledFeatures` key leaves whatever this class sets as its own field untouched. Giving
   * this field a `= []` default would therefore resurrect an empty array through that
   * hydration path and read as "nothing enabled" for every pre-existing tenant, not as
   * "every non-internal block" — the opposite of the intended semantics (D-BB-10). Anyone
   * adding a new field here that must distinguish "legacy doc, no opinion" from "explicitly
   * set to empty" needs the same treatment: no initializer, or `AppStore.appConfig()`'s
   * `Object.assign` will silently paper over the distinction. Always coalesce through
   * `effectiveFeatures()`, never with `?? []` at the call site.
   */
  public enabledFeatures?: string[];

  /** Quick file-transfer limits (spec 1.115). Undefined on legacy docs — always coalesce. */
  public fileTransferLimits?: FileTransferLimits;

  /**
   * Who may open the file browser's root «Alle Dateien» (spec 1.189), i.e. every file of the tenant at once.
   * Absent ⇒ `contentAdmin` (`DEFAULT_DOCUMENT_ROOT_ROLE`); elab sets `registered`, its members browse all files.
   * Only the root view: a folder or a saved view keeps its own rules, and reading stays `tenantRead()` in the rules.
   */
  public documentRootRole?: RoleName;

  /**
   * Catalogue menu keys this tenant suppresses even though the owning block is ENABLED —
   * the per-row opt-out, and the fourth visibility gate next to `tenants[]`, feature block
   * and role (see `MenuStore.isVisible`).
   *
   * WHY IT LIVES HERE AND NOT ON THE MENU DOCUMENT. Every data-level way of suppressing a
   * single row is undone by the next picker save of the owning block, because `planMenuOps`
   * is additive: removing the tenant from the row's `tenants[]` is re-added by
   * `needsTenant`, trimming the name out of the parent's `menuItems[]` is re-appended by
   * `missingChildren`, and archiving the document is reverted by its `isArchived` branch.
   * None of that needs `replayStructure`. Worse, the first of the three does not even
   * suppress the row in the meantime — the parent still names the child, so `<okr-menu>`
   * renders the yellow «Missing:» placeholder instead of hiding it, which is exactly the
   * 67 dangling references found fleet-wide on 2026-09-16.
   *
   * A key held HERE is immune to all of that: the seeder never writes `app-config`, so it
   * cannot revert the opt-out, and the gate is evaluated at render time. The document is
   * still seeded and still carries this tenant — only the rendering is suppressed — so
   * un-hiding is a one-field write with nothing to re-seed.
   *
   * Absent on every existing document, and `undefined` is read as "nothing hidden", so this
   * changes no behaviour until a tenant sets it. Unlike `enabledFeatures` above, `[]` and
   * `undefined` mean the same thing here, so the no-initializer rule is followed for
   * consistency rather than to preserve a distinction.
   *
   * See `planning/specs/2026-09-16-menu-tenant-sentinel-design.md` §7.1 and §9.5.
   */
  public hiddenMenuKeys?: string[];

  /**
   * Per tenant, which optional model fields are hidden in forms: `{ [modelKey]: { [field]: visible } }`,
   * e.g. `{ person: { nickname: false } }`. Only values that differ from the catalogue default
   * (`MODEL_FIELDS` in `@okr/shared-util-core`) are stored, and model keys contain dots, so it is
   * always written as one whole field, never by field path. Typed inline because this lib must not
   * import `shared-util-core`.
   *
   * No initializer, for the same reason as `hiddenMenuKeys`: absent on existing documents and read as
   * "catalogue defaults". Values come from Firestore — read them through `hiddenFieldsOf`, which
   * tolerates null, unknown keys and non-boolean values.
   */
  public modelFields?: Record<string, Record<string, boolean>>;

  /**
   * Dashboard widgets the tenant has switched off, by widget key. Absent = nothing hidden;
   * no initializer, as for `hiddenMenuKeys`.
   */
  public hiddenWidgets?: string[];

  /** Security event detection settings (spec 1.228). Absent = defaults; no initializer. */
  public security?: SecurityConfig;

  /**
   * Hours between two weather fetches per location (default 4). The scheduled function runs
   * hourly and skips any location whose `fetchedAt` is younger than this, so the interval is
   * changeable without a functions deploy — a cron expression would not be.
   */
  public weatherIntervalHours = 4;

  // spec 1.72 §8.2 — days after completion until a task is archived automatically; 0 = never
  public taskArchiveDays = 30;
  /** Vollmacht (spec 1.180): how many proxies one holder may hold for the same meeting. 0 = no proxies in this tenant; checked only when a proxy is created. */
  public maxProxiesPerHolder = 1;

  // git repository information
  public gitRepo = DEFAULT_NAME; //  git repository name
  public gitOrg = DEFAULT_NAME; // git organization name
  public issueUrl = DEFAULT_URL; // URL for issues in the git repository

  // operator information
  public opName = DEFAULT_NAME; // name of operator
  public opEmail = DEFAULT_EMAIL; // email address of operator
  public opZipCode = ''; // zip code of operator
  public opCity = ''; // city of operator
  public opStreet = ''; // street of operator
  public opCountryCode = ''; // country of operator
  public opWebUrl = DEFAULT_URL; // website URL of operator

  // owner and default models
  public ownerUserId = ''; // user ID of the owner of the application
  public ownerOrgId = ''; // the tenant's default org (AppStore.defaultOrg); may name a group: new members join that one (AppStore.defaultGroup)
  // The app's DEFAULT BOOKS: the accountingTenantId (legal entity) the catalogued finance menus open via the
  // '@BOOKS@' token. NOT the app tenant — tenant 'scs' keeps the books 'scs' and 'gss'. '' = no books: rows that
  // need them are hidden. No fallback to the tenant id, ever.
  public defaultAccountingTenantId = '';
  public ownerLocationId = ''; // location ID of the owner of the application
  public defaultResourceId = ''; // default resource ID for the application

  // privacy settings
  public dpoEmail = DEFAULT_EMAIL; // email address for DPO contact
  public dpoName = DEFAULT_NAME; // name of the DPO
  public privacyPolicyVersion = ''; // e.g. '2026-07'; '' = tenant declares none
  public privacyPolicyPageKey = ''; // CMS page key of the Datenschutzerklärung

  /**
   * Cookie notice (plan 2026-11-18-remove-google-analytics). The app itself stores only what it
   * needs to work, so the banner is the tenant's own choice — off by default, switched on and
   * worded by the tenant admin in AOC «Datenschutz». Lives here, not in `i18nTenantOverride`,
   * because the banner shows before login and only `app-config` is readable then.
   * Legacy docs lack both fields — coalesce on read.
   */
  public cookieBannerEnabled = false;
  /** Banner text per language code (de/en/fr/es/it); missing or '' = the shipped default text. */
  public cookieBannerText: Record<string, string> = {};

  /**
   * Which third-party integrations actually receive this tenant's data, keyed by the
   * `ProcessorEntry.key` of the matching PROCESSOR_CATALOGUE entry ('bexio', 'deepsign',
   * 'matrix', …). Absent or `false` means the integration is off and the processor is
   * NOT listed in the Bearbeitungsverzeichnis, NOT drawn on the processing map, and NOT
   * claimed to hold a copy in the erasure report.
   *
   * A `true` key with no catalogue entry is register drift and is reported as an error by
   * privacy-audit check 6 — that check is what replaces the dropped repo scanner (D-P5-5),
   * so enabling an integration here without adding its catalogue entry fails the audit
   * rather than passing silently.
   *
   * Legacy config docs have no `integrations` at all — always coalesce on read.
   */
  public integrations: Record<string, boolean> = {};

  /**
   * Tenant-added external parties that are not part of the shipped catalogue — the club's
   * accountant, a mail recipient. A handful per tenant, hence a field and not a
   * collection (D-P5-5). Legacy config docs lack it — coalesce to `[]` on read.
   */
  public additionalProcessors: ProcessorEntry[] = [];

  // can be overwritten in profile
  public showImages: PrivacyAccessor = 'public';
  public showDateOfBirth: PrivacyAccessor = 'registered';
  public showPostalAddress: PrivacyAccessor = 'registered';
  public showEmail: PrivacyAccessor = 'registered';
  public showPhone: PrivacyAccessor = 'registered';
  public showName: PrivacyAccessor = 'public';

  // fix
  public showDateOfDeath: PrivacyAccessor = 'privileged';
  public showIban: PrivacyAccessor = 'privileged';
  public showGender: PrivacyAccessor = 'privileged';
  public showTaxId: PrivacyAccessor = 'privileged';
  public showBexioId: PrivacyAccessor = 'privileged';
  public showTags: PrivacyAccessor = 'privileged';
  public showNotes: PrivacyAccessor = 'admin';
  public showMemberships: PrivacyAccessor = 'privileged';
  public showOwnerships: PrivacyAccessor = 'privileged';
  public showComments: PrivacyAccessor = 'privileged';
  public showDocuments: PrivacyAccessor = 'privileged';

  // settings defaults
  public avatarUsage = 3;
  public invoiceDelivery: DeliveryChannel[] = [...DEFAULT_DELIVERY_CHANNELS];
  public maxYear = 2050; // maximum year for date inputs
  public minYear = 1850; // minimum year for date inputs
  public nameDisplay = 0; // name display format, e.g. 0 for full name, 1 for first name only
  public newsDelivery: DeliveryChannel[] = [...DEFAULT_DELIVERY_CHANNELS];
  // spec 1.241 — the tenant default for new accounts; legacy docs lack it
  public notifications: NotificationSettings = defaultNotifications();
  public personLookupEnabled = false; // enables the search.ch person address lookup in person-new (requires app-secrets/{tenantId}.searchChApiKey)
  /**
   * The tenant appears in the iOS portal's list «Weitere Apps» for people without its link (spec 1.179,
   * approved 2026-11-26). Legacy docs lack it — read with `?? false`.
   */
  public listedInPortal = false;
  /** What «Konto löschen» does (spec 1.179 §9.1). Legacy docs lack it — read with `?? 'none'`. */
  public accountDeletion: AccountDeletionMode = 'none';
  public personSortCriteria = 1; // sorting criteria for persons, e.g. 0 for name, 1 for date of birth
  public showArchivedData = false; // whether to show archived data
  public showDebugInfo = false; // whether to show debug information
  /**
   * Shows a search field at the top of the main menu (sidebar and static layout). Matches the menu's
   * `index` (name, nickName) and its translated label. Legacy config docs lack it — coalesce to false.
   */
  public useMenuSearch = false;

  /**
   * `tenantId` is a CONSTRUCTOR PARAMETER only — it seeds the per-tenant default paths
   * below. It is deliberately not retained as a field; see the class doc comment.
   */
  constructor(tenantId: string) {
    // The tenant's ONE hand-authored icon master: square, full-bleed, opaque. `pnpm logo:gen`
    // reads this path and derives logo-master / logo-round / logo-maskable next to it, so the
    // filename is free — but a NEW tenant must not default to the retired round badge: a round
    // master inside the OS's own circular mask renders as a circle in a circle. See
    // .claude/skills/logo.
    this.logoUrl = `tenant/${tenantId}/logo/${tenantId}-logo.svg`;
    this.welcomeBannerUrl = `tenant/${tenantId}/app/welcome.jpg`;
    this.notfoundBannerUrl = `tenant/${tenantId}/app/not-found.jpg`;
    this.ownerUserId = `owner_${tenantId}`;
    this.ownerOrgId = tenantId;
    this.ownerLocationId = `${tenantId}`;
    this.defaultResourceId = `${tenantId}_default`;
    this.issueUrl = `https://github.com/${this.gitOrg}/${this.gitRepo}/issues/new`;
  }
}

export const AppConfigCollection = 'app-config';

/** The role the file browser's root needs when `AppConfig.documentRootRole` is absent (spec 1.189). */
export const DEFAULT_DOCUMENT_ROOT_ROLE: RoleName = 'contentAdmin';
