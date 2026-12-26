/**
 * The logic of seed-email-templates.mjs (no env; `runUpdate` gets the database handed in): fills the layout sources,
 * builds the template and version documents, parses the command line. The tenant table is NOT here — it is
 * passed in (the public repo names no tenant).
 */
import { readFileSync } from 'node:fs';

const SOURCES = new URL('./email-templates/', import.meta.url);
const source = (name) => readFileSync(new URL(name, SOURCES), 'utf8');

export const USAGE = 'Usage: node scripts/seed-email-templates.mjs [--tenant <id>] [--shared] [--update <okey>] [--apply]';

/** Document ids of the shared templates (design §7.2). A tenant copy is `<id>_<tenantId>`. */
export const LAYOUT_KEY = 'email-layout';
export const PLAIN_LAYOUT_KEY = 'email-layout-plain';
/** The «Logo-only» layout: a small logo top right, no band, the standard footer. Tenant docs only. */
export const LOGO_LAYOUT_KEY = 'email-layout-logo';
/**
 * The travel-journal layout (banner, the writers' photos, title, mascot footer), one per journal:
 * `email-layout-journal-<journalKey>_<tenant>`, seeded for each entry of the row's `journals` map.
 */
export const JOURNAL_LAYOUT_KEY = 'email-layout-journal';
/**
 * The footer under a travel journal (the mascot and the trip's mail address), one per journal:
 * `footer-journal-<journalKey>_<tenant>`, seeded beside the journal layout.
 */
export const JOURNAL_FOOTER_KEY = 'footer-journal';
export const RESET_TEXT_KEY = 'email-text-password-reset';
export const SYSTEM_TENANT = 'system';
export const SEED_USER = 'seed';

/** Longest first, so `email-layout-plain_x` is not read as the base `email-layout`. */
const BASE_KEYS = [PLAIN_LAYOUT_KEY, RESET_TEXT_KEY, LOGO_LAYOUT_KEY, LAYOUT_KEY];

/** Seed-time placeholder -> field of a tenant row. Handlebars (`{{...}}`) is left to the renderer. */
const PLACEHOLDERS = {
  LOGO_URL: 'logoUrl',
  LOGO_ALT: 'logoAlt',
  LOGO_WIDTH: 'logoWidth',
  HEADER_LINK: 'headerLink',
  FOOTER_NAME: 'footerName',
  BAND_COLOR: 'bandColor',
  MARK_URL: 'markUrl',
  MARK_WIDTH: 'markWidth',
  JOURNAL_TITLE: 'journalTitle',
  JOURNAL_BANNER_URL: 'journalBannerUrl',
  JOURNAL_AVATAR1_URL: 'journalAvatar1Url',
  JOURNAL_AVATAR1_ALT: 'journalAvatar1Alt',
  JOURNAL_AVATAR2_URL: 'journalAvatar2Url',
  JOURNAL_AVATAR2_ALT: 'journalAvatar2Alt',
  JOURNAL_MASCOT_URL: 'journalMascotUrl',
  JOURNAL_EMAIL: 'journalEmail',
};

/** Values that land inside an attribute: anything but the expected shape could close it. */
const PATTERNS = {
  BAND_COLOR: /^#[0-9a-fA-F]{6}$/,
  MARK_WIDTH: /^\d{2,3}$/,
  JOURNAL_MASCOT_URL: /^https:\/\/[^\s"'<>]+$/,
  JOURNAL_EMAIL: /^[^\s"'<>@]+@[^\s"'<>@]+\.[a-z]{2,}$/i,
};

/** What a refused value should have been, for the error message. */
const HINTS = { JOURNAL_MASCOT_URL: ': it must be an https address' };

/**
 * Fills the `%%X%%` placeholders of a layout source from a tenant row. A placeholder whose value is missing,
 * a placeholder this script does not know and a value that would open Handlebars all throw: a half-filled
 * layout must not be written.
 */
export function fillLayout(sourceText, row) {
  return sourceText.replace(/%%([A-Z0-9_]+)%%/g, (_match, name) => {
    const field = PLACEHOLDERS[name];
    if (!field) throw new Error(`fillLayout: unknown placeholder %%${name}%%`);
    const value = row?.[field];
    if (value === undefined || value === null || String(value).trim() === '') {
      throw new Error(`fillLayout: the row has no value for ${field} (%%${name}%%)`);
    }
    const text = String(value);
    if (text.includes('{{')) throw new Error(`fillLayout: ${field} (%%${name}%%) must not contain Handlebars`);
    if (PATTERNS[name] && !PATTERNS[name].test(text)) throw new Error(`fillLayout: ${field} (%%${name}%%) has an invalid value${HINTS[name] ?? ''}`);
    return text;
  });
}

export function nextVersion(doc) {
  return (doc?.currentVersion ?? 0) + 1;
}

/** Same format as `getTemplateIndex` (pdf-template.util.ts): `n:<name> c:<category> l:<language>`. */
function templateIndex({ name, category, language }) {
  return [['n', name], ['c', category], ['l', language]]
    .filter(([, value]) => value && value !== ' ')
    .map(([key, value]) => `${key}:${value}`)
    .join(' ');
}

const todayStoreDate = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
};

const SAMPLE_LAYOUT = JSON.stringify({
  app_name: 'Beispiel-App',
  year: '2026',
  contact_email: 'app@example.org',
  content: '<p>Hallo,</p><p>dies ist ein Beispieltext.</p>',
});
const SAMPLE_RESET = JSON.stringify({
  url: 'https://app.example.org/auth/action?mode=resetPassword&oobCode=abc',
  email: 'anna@example.org',
  app_name: 'Beispiel-App',
  login_id: 'anna',
});

/** The `templates/<okey>` document, with every field TemplateModel has; no `draftVersion`. */
function templateDoc({ okey, name, description, kind, tenants, sampleData, footerKey, now }) {
  const base = { name, category: 'other', language: 'de' };
  return {
    kind,
    ...base,
    description,
    tenants,
    isArchived: false,
    index: templateIndex(base),
    status: 'published',
    currentVersion: 1,
    defaultOutputFormat: kind === 'footer' ? 'html' : 'pdf',
    defaultFormat: 'A4',
    defaultOrientation: 'portrait',
    sampleData,
    payloadSchema: '',
    attachQrSlip: false,
    qrSlipWithAmount: false,
    payeeOrgId: '',
    addressWindow: 'none',
    ...(footerKey ? { footerKey } : {}),
    createdAt: now,
    createdBy: SEED_USER,
    updatedAt: now,
    updatedBy: SEED_USER,
  };
}

/** The `templates/<okey>/versions/<n>` document, published. */
function versionDoc({ version, html, text, subject, changelog, now }) {
  return {
    version,
    html,
    css: '',
    subject,
    text,
    partials: {},
    assets: [],
    status: 'published',
    changelog,
    publishedAt: now,
    publishedBy: SEED_USER,
    createdAt: now,
    createdBy: SEED_USER,
  };
}

function seedDoc({ okey, tenants, name, description, kind, sampleData, html, text, subject = '', footerKey, now, version = 1, changelog = 'Initial seed' }) {
  return {
    okey,
    path: `templates/${okey}`,
    template: templateDoc({ okey, name, description, kind, tenants, sampleData, footerKey, now }),
    versionId: String(version),
    version: versionDoc({ version, html, text, subject, changelog, now }),
  };
}

const LAYOUT_DESCRIPTION = 'Kopf- und Fusszeile für E-Mails. Der Inhalt der Mail steht an der Stelle {{{content}}}.';
const LOGO_DESCRIPTION = 'E-Mail mit kleinem Logo oben rechts, ohne Farbband, mit der Fusszeile des Standards. Der Inhalt der Mail steht an der Stelle {{{content}}}.';
const JOURNAL_DESCRIPTION = 'E-Mail des Reisetagebuchs: Bild mit den Fotos der Schreibenden und dem Titel, Fusszeile mit Pinguin und Adresse. Der Inhalt der Mail steht an der Stelle {{{content}}}.';
const JOURNAL_FOOTER_DESCRIPTION = 'Fusszeile des Reisetagebuchs mit Pinguin und Adresse.';
const PLAIN_DESCRIPTION = 'Schlichte E-Mail ohne Bild und Farben. Der Inhalt der Mail steht an der Stelle {{{content}}}.';
const RESET_DESCRIPTION = 'Text der Mail, mit der ein Passwort zurückgesetzt wird.';

function plainLayout(tenant, now) {
  return seedDoc({
    okey: tenant ? `${PLAIN_LAYOUT_KEY}_${tenant}` : PLAIN_LAYOUT_KEY,
    tenants: [tenant ?? SYSTEM_TENANT],
    name: 'E-Mail schlicht',
    description: PLAIN_DESCRIPTION,
    kind: 'emailLayout',
    sampleData: SAMPLE_LAYOUT,
    html: source('layout-plain.html'),
    text: source('layout-plain.txt'),
    now,
  });
}

function resetText(tenant, now) {
  return seedDoc({
    okey: tenant ? `${RESET_TEXT_KEY}_${tenant}` : RESET_TEXT_KEY,
    tenants: [tenant ?? SYSTEM_TENANT],
    name: 'Passwort zurücksetzen',
    description: RESET_DESCRIPTION,
    kind: 'emailText',
    sampleData: SAMPLE_RESET,
    html: source('text-password-reset.html'),
    text: source('text-password-reset.txt'),
    subject: source('text-password-reset.subject.txt'),
    now,
  });
}

function standardLayout(row, now) {
  if (!row?.tenant) throw new Error('standardLayout: the row has no tenant');
  return seedDoc({
    okey: `${LAYOUT_KEY}_${row.tenant}`,
    tenants: [row.tenant],
    name: 'E-Mail Standard',
    description: LAYOUT_DESCRIPTION,
    kind: 'emailLayout',
    sampleData: SAMPLE_LAYOUT,
    html: fillLayout(source('layout-standard.html'), row),
    text: fillLayout(source('layout-standard.txt'), row),
    now,
  });
}

/** The Logo-only logo of a tenant: `logo-master.png` beside the logo master, unless the row names one (`markUrl`). */
export function markUrlFor(row) {
  return row.markUrl || `https://bkaiser.imgix.net/tenant/${row.tenant}/logo/logo-master.png?w=128`;
}

function logoLayout(row, now) {
  if (!row?.tenant) throw new Error('logoLayout: the row has no tenant');
  const filled = { ...row, markUrl: markUrlFor(row), markWidth: row.markWidth ?? 64 };
  return seedDoc({
    okey: `${LOGO_LAYOUT_KEY}_${row.tenant}`,
    tenants: [row.tenant],
    name: 'Logo-only',
    description: LOGO_DESCRIPTION,
    kind: 'emailLayout',
    sampleData: SAMPLE_LAYOUT,
    html: fillLayout(source('layout-logo.html'), filled),
    text: fillLayout(source('layout-logo.txt'), filled),
    now,
  });
}

/** The row's `journal` block as the flat fields `fillLayout` reads (`title` -> `journalTitle`, ...). */
export function journalFields(journal) {
  const fields = {};
  for (const [key, value] of Object.entries(journal ?? {})) fields[`journal${key[0].toUpperCase()}${key.slice(1)}`] = value;
  return fields;
}

/** A journal key as it may stand in a layout okey: no `_` (it separates the tenant), no path or query characters. */
const JOURNAL_KEY = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

const journalFooterKey = (journalKey, tenant) => `${JOURNAL_FOOTER_KEY}-${journalKey}_${tenant}`;

/** The row with one of its journals' values as flat fields; `caller` names the builder in the errors. */
function journalRow(row, journalKey, caller) {
  if (!row?.tenant) throw new Error(`${caller}: the row has no tenant`);
  if (!JOURNAL_KEY.test(journalKey ?? '')) throw new Error(`${caller}: ${journalKey} is not a usable journal key`);
  const journal = row.journals?.[journalKey];
  if (!journal) throw new Error(`${caller}: the row of ${row.tenant} has no journal ${journalKey}`);
  return { ...row, ...journalFields(journal) };
}

function journalLayout(row, journalKey, now) {
  const filled = journalRow(row, journalKey, 'journalLayout');
  return seedDoc({
    okey: `${JOURNAL_LAYOUT_KEY}-${journalKey}_${row.tenant}`,
    tenants: [row.tenant],
    name: 'Reisetagebuch',
    description: JOURNAL_DESCRIPTION,
    kind: 'emailLayout',
    sampleData: SAMPLE_LAYOUT,
    footerKey: journalFooterKey(journalKey, row.tenant),
    html: fillLayout(source('layout-journal.html'), filled),
    text: fillLayout(source('layout-journal.txt'), filled),
    now,
  });
}

export function journalFooter(row, journalKey, now) {
  const filled = journalRow(row, journalKey, 'journalFooter');
  return seedDoc({
    okey: journalFooterKey(journalKey, row.tenant),
    tenants: [row.tenant],
    name: fillLayout('%%JOURNAL_TITLE%%', filled),
    description: JOURNAL_FOOTER_DESCRIPTION,
    kind: 'footer',
    sampleData: '{}',
    html: fillLayout(source('footer-journal.html'), filled),
    text: fillLayout(source('footer-journal.txt'), filled),
    now,
  });
}

/**
 * True when a member changed or published the document in the app since it was seeded: `--update` must not
 * overwrite it then. `version` is the published one (`versions/<currentVersion>`); a missing one counts as edited.
 */
export function editedInApp(doc, version) {
  return !(doc?.updatedBy === SEED_USER && version?.publishedBy === SEED_USER);
}

/**
 * Why `--update` leaves the document alone, or undefined. A footer chosen in the app counts by itself: saving the
 * settings writes `footerKey` but not `updatedBy`, and discarding the draft leaves the new choice in place.
 */
export function keptReason(doc, version, seededFooterKey) {
  if (editedInApp(doc, version)) return `edited in the app, ${doc?.updatedAt || version?.publishedAt || 'date unknown'}`;
  if (doc.footerKey && doc.footerKey !== seededFooterKey) return `another footer was chosen in the app (${doc.footerKey})`;
  return undefined;
}

/** `--update <okey>`: publishes the current source of one doc as its next version; `db` is a Firestore. Writes only with `apply`. */
export async function runUpdate(db, okey, rows, { apply = false, log = console.log } = {}) {
  const ref = db.doc(`templates/${okey}`);
  const snap = await ref.get();
  if (!snap.exists) throw new Error(`templates/${okey} does not exist. Seed it first (without --update).`);
  const current = snap.data();
  const published = (await ref.collection('versions').doc(String(current.currentVersion)).get()).data();
  const next = nextVersion(current);
  const doc = docForOkey(okey, rows, { version: next, changelog: 'Update from the seed source' });
  const { footerKey } = doc.template;
  const kept = keptReason(current, published, footerKey);
  if (kept) return log(`KEPT    ${okey} — ${kept}`);
  if (current.draftVersion) throw new Error(`templates/${okey} has an open draft (version ${current.draftVersion}); publish or discard it first.`);
  const versionRef = ref.collection('versions').doc(String(next));
  if ((await versionRef.get()).exists) throw new Error(`templates/${okey}/versions/${next} already exists.`);

  if (footerKey) {
    const footerRef = db.doc(`templates/${footerKey}`);
    const footer = (await footerRef.get()).data();
    const footerVersion = footer?.currentVersion ? (await footerRef.collection('versions').doc(String(footer.currentVersion)).get()).data() : undefined;
    const problem = footerProblem(doc, footer, footerVersion);
    if (problem) throw new Error(problem);
  }
  log(`UPDATE  templates/${okey} — version ${current.currentVersion ?? 0} -> ${next} · html ${doc.version.html.length} chars, text ${doc.version.text.length} chars`);
  if (apply) {
    const batch = db.batch();
    batch.create(versionRef, doc.version);
    batch.update(ref, updateFields(doc, next));
    await batch.commit();
    log(`\npublished version ${next}.`);
  }
}

/** The fields `--update` writes on the `templates/<okey>` document. Only a seeded footer is written, never its absence. */
export function updateFields(doc, version) {
  const { footerKey } = doc.template;
  return { currentVersion: version, status: 'published', updatedAt: doc.version.publishedAt, updatedBy: SEED_USER, ...(footerKey ? { footerKey } : {}) };
}

/**
 * Why `--update` must not write this layout: the footer it names would be missing in its mails (same rule as the
 * renderer). `footer` and `version` are the stored footer document and its published version. Undefined = fine.
 */
export function footerProblem(doc, footer, version) {
  const { footerKey, tenants } = doc.template;
  if (!footerKey) return undefined;
  if (!footer) return `templates/${footerKey} does not exist. Seed it first (without --update).`;
  const usable = footer.kind === 'footer' && footer.isArchived !== true && footer.currentVersion >= 1 && version?.status === 'published'
    && footer.tenants?.length === 1 && [tenants[0], SYSTEM_TENANT].includes(footer.tenants[0]);
  return usable ? undefined : `templates/${footerKey} is not a published footer of this tenant; publish it first.`;
}

/**
 * The docs to seed: without a row the shared (`system`) templates, with a tenant row that tenant's standard
 * layout (`email-layout_<tenant>`), its Logo-only layout (`email-layout-logo_<tenant>`) and, per entry of the row's
 * `journals` map, one travel-journal layout (`email-layout-journal-<journalKey>_<tenant>`) and one footer
 * (`footer-journal-<journalKey>_<tenant>`). `now` is a StoreDate and defaults to today.
 */
export function templateDocs(row, { now = todayStoreDate() } = {}) {
  if (!row) return [plainLayout(undefined, now), resetText(undefined, now)];
  const journals = Object.keys(row.journals ?? {}).flatMap((key) => [journalLayout(row, key, now), journalFooter(row, key, now)]);
  return [standardLayout(row, now), logoLayout(row, now), ...journals];
}

/**
 * The current source of one named doc, for `--update`. The okey says which source and which tenant row:
 * `email-layout_<t>` -> the standard layout filled from row `t`; the other bases have a shared doc
 * (`<base>`) and an optional tenant copy (`<base>_<t>`) built from the same source.
 */
export function docForOkey(okey, rows, { now = todayStoreDate(), version, changelog } = {}) {
  const journal = /^(email-layout|footer)-journal-([A-Za-z0-9-]+)_([^_]+)$/.exec(okey);
  if (journal) {
    const [, kind, journalKey, tenant] = journal;
    const row = rows?.[tenant];
    if (!row) throw new Error(`docForOkey: no row for tenant ${tenant} in the seed table`);
    const build = kind === 'footer' ? journalFooter : journalLayout;
    return withVersion(build({ ...row, tenant }, journalKey, now), version, changelog, now);
  }
  const base = BASE_KEYS.find((b) => okey === b || okey.startsWith(`${b}_`));
  if (!base) throw new Error(`docForOkey: ${okey} is not one of ${BASE_KEYS.join(', ')} (or <base>_<tenant>)`);
  const tenant = okey === base ? undefined : okey.slice(base.length + 1);
  if (base === LAYOUT_KEY) {
    if (!tenant) throw new Error(`docForOkey: ${okey} has no shared doc; name a tenant layout (${LAYOUT_KEY}_<tenant>)`);
    const row = rows?.[tenant];
    if (!row) throw new Error(`docForOkey: no row for tenant ${tenant} in the seed table`);
    return withVersion(standardLayout({ ...row, tenant }, now), version, changelog, now);
  }
  if (base === LOGO_LAYOUT_KEY) {
    if (!tenant) throw new Error(`docForOkey: ${okey} has no shared doc; name a tenant layout (${LOGO_LAYOUT_KEY}_<tenant>)`);
    const row = rows?.[tenant];
    if (!row) throw new Error(`docForOkey: no row for tenant ${tenant} in the seed table`);
    return withVersion(logoLayout({ ...row, tenant }, now), version, changelog, now);
  }
  const doc = base === PLAIN_LAYOUT_KEY ? plainLayout(tenant, now) : resetText(tenant, now);
  return withVersion(doc, version, changelog, now);
}

function withVersion(doc, version, changelog, now) {
  if (version === undefined) return doc;
  return { ...doc, versionId: String(version), version: { ...doc.version, version, changelog: changelog ?? doc.version.changelog, publishedAt: now, createdAt: now } };
}

export function parseArgs(argv) {
  const out = { apply: false, tenant: undefined, shared: false, update: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') out.apply = true;
    else if (arg === '--shared') out.shared = true;
    else if (arg === '--tenant' || arg === '--update') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) return { error: `${arg} needs a value. ${USAGE}` };
      out[arg === '--tenant' ? 'tenant' : 'update'] = value;
      i++;
    } else return { error: `Unknown argument ${arg}. ${USAGE}` };
  }
  if (out.update && (out.tenant || out.shared)) return { error: `--update works alone (it names one doc). ${USAGE}` };
  if (!out.update && !out.tenant && !out.shared) return { error: USAGE };
  return out;
}
