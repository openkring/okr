// apps/functions/src/email/mailing-letters.ts
//
// The Post delivery of a Versand (spec 1.145 P3): one PDF with one letter per Post recipient, which the
// sender downloads, prints and posts. No external service — Pingen is 2.144.
//
// Each letter is the tenant's letter template (`templates/mailing-letter_<tenantId>`, a PDF template filled
// with the recipient's address and the editor text) when it has a published one, else a built-in A4 layout:
// the club (the tenant's default org) as sender, the recipient's address in the Swiss window position
// (right window, C5/6 envelope), place and date, subject and the editor text. The PDF attachments follow each letter; other file types go only by E-Mail and In-App.
// Every letter is rendered on its own, so a long text never shifts the attachments onto the next
// recipient's pages.
//
// The file holds postal addresses: it lives in the private bucket under `mailing-letters/`, is handed out
// only through `getMailingLetters` (a signed URL for the sender or memberAdmin / privileged), and the
// nightly `mailingLettersReap` deletes the combined file after 7 days (a per-letter PDF of a sending follows its record, 90 days).

import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { PDFDocument } from 'pdf-lib';
import QRCode from 'qrcode';
import { AddressModel, TemplateCollection, TemplateVersionSubcollection, type NoticeAttachment, type TemplateAssetRef } from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { SENDING_FINAL } from '@okr/content-pdf-template-util';
import { isHouseholdRecipient, isOrgRecipient, isProspectRecipient, ORG_RECIPIENT_PREFIX, pickCurrentFavoritePostal, recipientParentKey, zurichStoreDate } from '@okr/shared-util-core';

import { privateBucket } from '../_storage/private-bucket';
import { formatPostalAddress } from '../contract/contract-request.util';
import { getBrowser } from '../pdf/browser-pool';
import { registerHelpers } from '../pdf/handlebars-helpers';
import { resolvePayee } from '../pdf/qr-slip';
import { compileTemplate } from '../pdf/template-cache';
import { embedLetterImages, LetterPictureError } from './letter-images';
import type { HouseholdRecipient } from './household-recipient.logic';
import { isElevated } from './mailing-recipients';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';
export const LETTERS_PREFIX = 'mailing-letters/';
/** How long the letters wait for their download. */
export const LETTERS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How long the PDF of a finished sending (spec 1.150) stays as the proof of what went out. */
export const SENDING_LETTER_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const URL_LIFETIME_MS = 10 * 60 * 1000;

export interface LetterParty {
  name: string;
  street: string;
  zipCity: string;
}

export interface LetterContent {
  sender: LetterParty;
  recipient: LetterParty;
  /** e.g. 'Zürich, 7.11.2026' */
  placeAndDate: string;
  subject: string;
  /** sanitised HTML */
  body: string;
  /** the events block below the text (eventsBlockHtml); '' or absent = none */
  eventsHtml?: string;
}

/** An event of the Versand as a letter shows it below the text. */
export interface LetterEvent {
  name: string;
  /** e.g. '01.12.2026, 19:30' */
  when: string;
  location: string;
}

/** Above the QR codes: what the reader does with them. */
export const LETTER_QR_INTRO = 'Scanne den QR-Code, um zu- oder abzusagen.';

/**
 * The events below the letter text, each led by a QR code of the recipient's answer link (`qrSvg`, one SVG for
 * all: the link is per recipient, its page lists every event). Inline styles only, so it also fits into a
 * tenant's letter template; the block and each row avoid a page break.
 */
export function eventsBlockHtml(events: LetterEvent[], qrSvg: string): string {
  if (events.length === 0 || !qrSvg) return '';
  // the generated SVG has only a viewBox: size it to its box
  const svg = qrSvg.replace(/<svg\b/, '<svg width="100%" height="100%"');
  const avoid = 'break-inside:avoid;page-break-inside:avoid;';
  const rows = events.map((e) => {
    const details = [`<strong>${escapeHtml(e.name)}</strong>`, escapeHtml(e.when), escapeHtml(e.location)].filter(Boolean).join('<br>');
    return `<tr style="${avoid}">`
      + `<td style="width:30mm;padding:2mm 4mm 2mm 0;vertical-align:top;"><div style="width:26mm;height:26mm;">${svg}</div></td>`
      + `<td style="padding:2mm 0;vertical-align:top;font-size:10pt;line-height:1.35;">${details}</td></tr>`;
  }).join('');
  return `<div class="okr-letter-events" style="${avoid}margin-top:8mm;">`
    + `<div style="font-size:9pt;margin-bottom:2mm;">${escapeHtml(LETTER_QR_INTRO)}</div>`
    + `<table style="border-collapse:collapse;width:100%;">${rows}</table></div>`;
}

/** Above the unsubscribe link of a newsletter letter. */
export const LETTER_UNSUBSCRIBE_INTRO = 'Newsletter abbestellen: Scanne den QR-Code oder öffne diesen Link.';

/**
 * The newsletter footer of one letter (spec 1.169 §5.4): the recipient's unsubscribe link as text and as a QR code
 * (`qrSvg`). Inline styles only, like the events block, and kept on one page.
 */
export function unsubscribeLetterBlockHtml(url: string, qrSvg: string): string {
  if (!url || !qrSvg) return '';
  const svg = qrSvg.replace(/<svg\b/, '<svg width="100%" height="100%"');
  const avoid = 'break-inside:avoid;page-break-inside:avoid;';
  return `<div class="okr-letter-unsubscribe" style="${avoid}margin-top:8mm;">`
    + `<table style="border-collapse:collapse;width:100%;"><tr style="${avoid}">`
    + `<td style="width:24mm;padding:0 4mm 0 0;vertical-align:top;"><div style="width:20mm;height:20mm;">${svg}</div></td>`
    + `<td style="vertical-align:top;font-size:8pt;line-height:1.35;">${escapeHtml(LETTER_UNSUBSCRIBE_INTRO)}<br>`
    + `<span style="word-break:break-all;">${escapeHtml(url)}</span></td></tr></table></div>`;
}

/** Puts the events block at the end of a letter page: before its last </body>, else at the very end. */
export function withEventsBlock(html: string, block: string): string {
  if (!block) return html;
  const at = html.toLowerCase().lastIndexOf('</body>');
  return at < 0 ? html + block : html.slice(0, at) + block + html.slice(at);
}

/** The QR code of one link as an SVG string, without a quiet zone (the block's padding gives it room). */
export async function qrSvgOf(url: string): Promise<string> {
  return QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function lettersPath(tenantId: string, mailingKey: string): string {
  return `${LETTERS_PREFIX}${tenantId}/${mailingKey}.pdf`;
}

/** Only PDF files can be appended to a letter. */
export function isPdfAttachment(a: Pick<NoticeAttachment, 'filename' | 'contentType'>): boolean {
  return a.contentType === 'application/pdf' || a.filename.toLowerCase().endsWith('.pdf');
}

/** 'Zürich, 7.11.2026' — the sender's city (without the zip) and the day of the send. */
export function placeAndDate(senderZipCity: string, now: Date): string {
  const city = senderZipCity.replace(/^\d{4,5}\s+/, '').trim();
  const date = `${now.getDate()}.${now.getMonth() + 1}.${now.getFullYear()}`;
  return city ? `${city}, ${date}` : date;
}

/**
 * One letter as HTML, A4, every position in mm. The address sits inside Pingen's Adressbereich for a Swiss
 * right-window letter (x 118–203.5 mm, y 60–85.5 mm; here 2 mm inside it). No return line: the rest of the
 * Frankierbereich (x 116–205.5 mm, y 40–87.5 mm) must stay empty, or Pingen holds the letter. The bottom page
 * margin keeps the 5 mm edge zone and page 1's DMC (15×15 mm, bottom left) clear.
 */
export function buildLetterHtml(c: LetterContent): string {
  const lines = (p: LetterParty) => [p.name, p.street, p.zipCity].filter(Boolean).map(escapeHtml).join('<br>');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 15mm 0 18mm 0; }
    /* page 1 keeps its top at the paper edge: the window positions below are measured from it */
    @page :first { margin: 0 0 18mm 0; }
    html, body { margin: 0; font-family: Helvetica, Arial, sans-serif; font-size: 11pt; color: #000; }
    .sender { position: absolute; left: 20mm; top: 15mm; font-size: 9pt; line-height: 1.35; }
    .window { position: absolute; left: 120mm; top: 62mm; width: 81mm; max-height: 21.5mm; overflow: hidden; }
    .address { line-height: 1.3; }
    .content { margin: 105mm 20mm 20mm 20mm; }
    .date { margin-bottom: 10mm; }
    .subject { font-weight: bold; margin-bottom: 6mm; }
    .body p { margin: 0 0 3mm; }
  </style></head><body>
    <div class="sender">${lines(c.sender)}</div>
    <div class="window"><div class="address">${lines(c.recipient)}</div></div>
    <div class="content">
      <div class="date">${escapeHtml(c.placeAndDate)}</div>
      <div class="subject">${escapeHtml(c.subject)}</div>
      <div class="body">${c.body}</div>
      ${c.eventsHtml ?? ''}
    </div>
  </body></html>`;
}

/** A postal address formatted for the letter, plus its single fields for a letter template. */
export interface PostalFields {
  street: string;
  zipCity: string;
  streetName: string;
  streetNumber: string;
  zipCode: string;
  city: string;
  countryCode: string;
}

/** The favourite (else the first) postal address of a parent (`person.<okey>` / `org.<okey>`) in the tenant. */
export async function postalOf(db: Firestore, parentKey: string, tenantId: string): Promise<PostalFields | undefined> {
  const snap = await db.collection('addresses').where('parentKey', '==', parentKey).where('addressChannel', '==', 'postal').get();
  // the CURRENT favorite only — never a past or future residence (spec 1.164 §7.3)
  const postal = snap.docs.map((d) => ({ ...d.data(), okey: d.id }) as AddressModel)
    .filter((a) => (a.tenants ?? []).includes(tenantId));
  const chosen = pickCurrentFavoritePostal(postal, zurichStoreDate()) as unknown as FirebaseFirestore.DocumentData | undefined;
  const formatted = formatPostalAddress(chosen);
  if (!formatted || !chosen) return undefined;
  const field = (name: string): string => String(chosen[name] ?? '').trim();
  return {
    ...formatted,
    streetName: field('streetName'), streetNumber: field('streetNumber'),
    zipCode: field('zipCode'), city: field('city'), countryCode: field('countryCode') || 'CH',
  };
}

// ---- letter template (spec 1.145 follow-up) ----------------------------------------------------------
//
// A tenant may own a PDF template under the fixed id `mailing-letter_<tenantId>`: each letter is then that
// template, filled with the recipient's address and the editor text (`{{{body}}}`), instead of the built-in
// layout above. Without a usable, published template the built-in layout stays.

export const LETTER_TEMPLATE_KEY = 'mailing-letter';

export function letterTemplateKey(tenantId: string): string {
  return `${LETTER_TEMPLATE_KEY}_${tenantId}`;
}

interface StoredLetterTemplate {
  kind?: string;
  tenants?: string[];
  isArchived?: boolean;
  currentVersion?: number;
}

interface StoredLetterVersion {
  status?: string;
  html?: string;
  css?: string;
  partials?: Record<string, string>;
  assets?: TemplateAssetRef[];
}

export interface LetterTemplate {
  key: string;
  version: number;
  html: string;
  css: string;
}

/**
 * Only the tenant's own (tenants exactly [tenantId]), live PDF template with a published current version, and
 * without partials or assets (those would be per-template state on the shared Handlebars instance).
 */
export function isUsableLetterTemplate(doc: StoredLetterTemplate | undefined, version: StoredLetterVersion | undefined, tenantId: string): boolean {
  if (!doc || !version) return false;
  const tenants = doc.tenants ?? [];
  return (doc.kind ?? 'pdf') === 'pdf' && !doc.isArchived && tenants.length === 1 && tenants[0] === tenantId
    && (doc.currentVersion ?? 0) >= 1 && version.status === 'published' && !!version.html
    && Object.keys(version.partials ?? {}).length === 0 && (version.assets ?? []).length === 0;
}

export async function readLetterTemplate(db: Firestore, tenantId: string): Promise<LetterTemplate | undefined> {
  const key = letterTemplateKey(tenantId);
  const ref = db.collection(TemplateCollection).doc(key);
  const snap = await ref.get();
  if (!snap.exists) return undefined;
  const doc = snap.data() as StoredLetterTemplate;
  const versionNo = doc.currentVersion ?? 0;
  if (versionNo < 1) return undefined;
  const versionSnap = await ref.collection(TemplateVersionSubcollection).doc(String(versionNo)).get();
  const version = versionSnap.exists ? (versionSnap.data() as StoredLetterVersion) : undefined;
  if (!isUsableLetterTemplate(doc, version, tenantId) || !version) {
    logger.warn(`mailing letters: ${key} is not usable (unpublished, archived, foreign, or with partials/assets); using the built-in layout`);
    return undefined;
  }
  return { key, version: versionNo, html: version.html ?? '', css: version.css ?? '' };
}

export interface LetterRecipient extends PostalFields {
  name: string;
  firstName: string;
  lastName: string;
}

/**
 * What a letter template sees (besides `payee.*`, added at render time): the recipient's address as whole
 * lines and as single fields, the sender, the date, the subject and the sanitised editor text as `body`
 * (render it with `{{{body}}}`).
 */
export function letterPayload(args: { recipient: LetterRecipient; sender: LetterParty; date: string; placeAndDate: string; subject: string; body: string }): Record<string, unknown> {
  const { recipient: r } = args;
  return {
    name: r.name, firstName: r.firstName, lastName: r.lastName,
    street: r.street, zipCity: r.zipCity,
    streetName: r.streetName, streetNumber: r.streetNumber, zipCode: r.zipCode, city: r.city, countryCode: r.countryCode,
    sender: args.sender,
    date: args.date,
    placeAndDate: args.placeAndDate,
    subject: args.subject,
    body: args.body,
  };
}

/** 'DD.MM.YYYY' of a day. */
export function letterDate(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()}`;
}

/**
 * The only origin a template letter may load from: our image CDN (the tenant logos). Fixed, never read from
 * the template, because the template is tenant-editable and the page holds the recipient's address.
 */
export const LETTER_TEMPLATE_ORIGINS: ReadonlySet<string> = new Set(['https://bkaiser.imgix.net']);

/** True for a request the letter page may make: data: URIs, and https URLs of an allowed origin. */
export function isAllowedLetterRequest(url: string, origins: ReadonlySet<string>): boolean {
  if (url.startsWith('data:')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && origins.has(parsed.origin);
  } catch {
    return false;
  }
}

let helpersRegistered = false;

/**
 * Compiles the template once per Versand. Only the static helpers of `generateDocument` (formatIban, …) are
 * global; partials and `assetUrl` would be per-template state on the shared Handlebars instance, which a
 * parallel run for another tenant could overwrite, so a letter template carries neither (see readLetterTemplate).
 */
async function compileLetter(t: LetterTemplate, payee: unknown): Promise<(payload: Record<string, unknown>) => string> {
  if (!helpersRegistered) {
    await registerHelpers();
    helpersRegistered = true;
  }
  const compiled = await compileTemplate(`${t.key}@${t.version}`, t.html, t.css);
  return (payload) => compiled({ ...payload, payee });
}

async function renderOne(html: string, origins: ReadonlySet<string> = new Set()): Promise<Uint8Array> {
  const page = await (await getBrowser()).newPage();
  try {
    // The body is user HTML and the template tenant-editable: no script, only data: URIs and, for a template
    // letter, the fixed image CDN.
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (req) => { if (isAllowedLetterRequest(req.url(), origins)) void req.continue(); else void req.abort(); });
    // 'load' waits for the images, the template's logo included
    await page.setContent(html, { waitUntil: 'load' });
    return await page.pdf({ format: 'A4', printBackground: true, margin: { top: '0', bottom: '0', left: '0', right: '0' } });
  } finally {
    await page.close();
  }
}

/** One recipient's finished letter. */
export interface RenderedLetter {
  /** the delivery key exactly as passed in `personKeys`: a bare person okey, `org.<okey>` or `household.<okey>` (callers convert it) */
  recipientKey: string;
  recipientName: string;
  /** ISO country of the postal address; the address model stores '' for Switzerland, read here as 'CH' */
  countryCode: string;
  /** the complete letter of this one recipient, its PDF attachments appended */
  pdf: Buffer;
  /** the page count of `pdf` */
  pages: number;
}

/** What every letter of one Versand shares: sender, date, the compiled template and the PDF attachments. */
interface LetterRenderContext {
  sender: LetterParty;
  now: Date;
  placeAndDate: string;
  template?: (payload: Record<string, unknown>) => string;
  appendix: PDFDocument[];
  subject: string;
  body: string;
}

async function prepareLetterContext(
  db: Firestore,
  tenantId: string,
  args: { subject: string; body: string; embedImages?: boolean; attachments: NoticeAttachment[]; attachmentBytes?: { filename: string; contentType: string; content: Buffer }[] },
): Promise<LetterRenderContext> {
  const orgSnap = await db.collection('orgs').doc(tenantId).get();
  const senderAddress = await postalOf(db, `org.${tenantId}`, tenantId);
  const sender: LetterParty = { name: String(orgSnap.data()?.['name'] ?? ''), street: senderAddress?.street ?? '', zipCity: senderAddress?.zipCity ?? '' };
  const now = new Date();
  const template = await readLetterTemplate(db, tenantId);
  const compiled = template ? await compileLetter(template, await resolvePayee(db, tenantId)) : undefined;
  const appendix: PDFDocument[] = [];
  const pdfAttachments = args.attachments.filter(isPdfAttachment);
  // attachments already in memory (a draft's page count): only the PDFs go into a letter, as from the bucket
  for (const a of (args.attachmentBytes ?? []).filter(isPdfAttachment)) {
    try {
      appendix.push(await PDFDocument.load(a.content, { ignoreEncryption: true }));
    } catch {
      throw new HttpsError('invalid-argument', `The attachment ${a.filename} is not a readable PDF.`);
    }
  }
  if (pdfAttachments.length > 0) {
    const bucket = privateBucket();
    for (const a of pdfAttachments) {
      const [bytes] = await bucket.file(a.storagePath).download();
      appendix.push(await PDFDocument.load(bytes, { ignoreEncryption: true }));
    }
  }
  // once for all letters of the Versand: the page with the recipient's address loads nothing for the body
  const body = args.embedImages ? await embedLetterImages(args.body) : args.body;
  return { sender, now, placeAndDate: placeAndDate(sender.zipCity, now), template: compiled, appendix, subject: args.subject, body };
}

/**
 * The one render path of a letter: the template (else the built-in layout) filled for one recipient, with the
 * optional events block, then the PDF attachments appended. Used by the Versand and by the page count of a draft.
 */
async function renderLetter(
  ctx: LetterRenderContext,
  who: { name: string; firstName: string; lastName: string; address: PostalFields; eventsHtml: string },
): Promise<{ pdf: Buffer; pages: number }> {
  const { address, eventsHtml } = who;
  const bytes = ctx.template
    ? await renderOne(withEventsBlock(ctx.template(letterPayload({
      recipient: { name: who.name, firstName: who.firstName, lastName: who.lastName, ...address },
      sender: ctx.sender, date: letterDate(ctx.now), placeAndDate: ctx.placeAndDate, subject: ctx.subject, body: ctx.body,
    })), eventsHtml), LETTER_TEMPLATE_ORIGINS)
    : await renderOne(buildLetterHtml({
      sender: ctx.sender, recipient: { name: who.name, street: address.street, zipCity: address.zipCity },
      placeAndDate: ctx.placeAndDate, subject: ctx.subject, body: ctx.body, eventsHtml,
    }));
  const letter = await PDFDocument.load(bytes);
  if (ctx.appendix.length === 0) return { pdf: Buffer.from(bytes), pages: letter.getPageCount() };
  const whole = await PDFDocument.create();
  for (const doc of [letter, ...ctx.appendix]) {
    const pages = await whole.copyPages(doc, doc.getPageIndices());
    pages.forEach((page) => whole.addPage(page));
  }
  return { pdf: Buffer.from(await whole.save()), pages: whole.getPageCount() };
}

/**
 * Builds the letters of one Versand and returns how many there are. A recipient without a postal address
 * (removed since the send) is skipped and counted in `missing`.
 *
 * Every letter is rendered on its own and handed to `onLetter` (ALL of them, whatever `only` says; the caller
 * decides what to do with each, e.g. store the Swiss ones). The combined PDF in the private bucket holds the
 * letters `only` accepts (all, when it is absent); `letters` counts those.
 */
export async function buildMailingLetters(args: {
  tenantId: string;
  mailingKey: string;
  personKeys: string[];
  subject: string;
  body: string;
  /** the body comes from blocks (spec 1.176 §9.4): its pictures are put into the letters; one that cannot be fetched throws */
  embedImages?: boolean;
  attachments: NoticeAttachment[];
  /**
   * The resolved households (loadHouseholdRecipients) of the `household.<okey>` keys in `personKeys`: the letter
   * names the household and goes to the contact's address (spec 1.168 §6.3). A household key missing here gets no letter.
   */
  households?: Map<string, HouseholdRecipient>;
  /** «QR-Code für Link anzeigen»: the events below each person's letter, with a QR code of `answerUrl(personKey)` */
  answerEvents?: LetterEvent[];
  answerUrl?: (personKey: string) => string;
  /** a newsletter send: each person's letter ends with their unsubscribe link as text and QR code */
  unsubscribeUrl?: (personKey: string) => string;
  /** called with every rendered letter, before it is merged into the combined PDF */
  onLetter?: (l: RenderedLetter) => Promise<void>;
  /** which letters go into the combined PDF; absent = all */
  only?: (l: RenderedLetter) => boolean;
}): Promise<{ storagePath: string; letters: number; missing: number } | undefined> {
  const { tenantId, mailingKey, personKeys } = args;
  if (personKeys.length === 0) return undefined;
  const db = getFirestore();
  const ctx = await prepareLetterContext(db, tenantId, args);

  const out = await PDFDocument.create();
  let letters = 0;
  let missing = 0;
  // a recipient key is a bare person okey, `org.<okey>` (the comm center reaches both) or `household.<okey>`
  for (const personKey of personKeys) {
    let name: string;
    let firstName = '';
    let lastName = '';
    let address: PostalFields | undefined;
    // who answers the events of this letter: the person, a household's contact; an org cannot answer
    let answerKey: string | undefined;
    // a prospect gets no letter (spec 1.192, E-Mail only): its address is never read
    if (isProspectRecipient(personKey)) { missing++; continue; }
    if (isHouseholdRecipient(personKey)) {
      const household = args.households?.get(personKey);
      if (!household) { missing++; continue; }
      // the household name above the contact's favourite postal address; a template's {{lastName}} names it too
      address = await postalOf(db, `person.${household.contactKey}`, tenantId);
      name = household.name;
      lastName = household.name;
      answerKey = household.contactKey;
    } else {
      const isOrg = isOrgRecipient(personKey);
      const subjectRef = isOrg
        ? db.collection('orgs').doc(personKey.slice(ORG_RECIPIENT_PREFIX.length))
        : db.collection('persons').doc(personKey);
      const [subjectSnap, postal] = await Promise.all([subjectRef.get(), postalOf(db, recipientParentKey(personKey), tenantId)]);
      address = postal;
      const p = subjectSnap.data() ?? {};
      firstName = isOrg ? '' : String(p['firstName'] ?? '').trim();
      lastName = isOrg ? '' : String(p['lastName'] ?? '').trim();
      name = isOrg ? String(p['name'] ?? '').trim() : `${firstName} ${lastName}`.trim();
      answerKey = isOrg ? undefined : personKey;
    }
    if (!address) { missing++; continue; }
    // an org cannot answer (an answer records a person's attendance): its letter has no events block
    const answerHtml = answerKey && args.answerUrl && args.answerEvents?.length
      ? eventsBlockHtml(args.answerEvents, await qrSvgOf(args.answerUrl(answerKey)))
      : '';
    // a person's own unsubscribe link; a newsletter send combines no household (spec 1.169 §6.4), an org has none
    const unsubscribeUrl = !isHouseholdRecipient(personKey) && !isOrgRecipient(personKey) ? args.unsubscribeUrl?.(personKey) : undefined;
    const unsubscribeHtml = unsubscribeUrl ? unsubscribeLetterBlockHtml(unsubscribeUrl, await qrSvgOf(unsubscribeUrl)) : '';
    const eventsHtml = answerHtml + unsubscribeHtml;
    const { pdf, pages } = await renderLetter(ctx, { name, firstName, lastName, address, eventsHtml });
    const rendered: RenderedLetter = { recipientKey: personKey, recipientName: name, countryCode: address.countryCode, pdf, pages };
    if (args.onLetter) await args.onLetter(rendered);
    if (args.only && !args.only(rendered)) continue;
    const letter = await PDFDocument.load(pdf);
    const copied = await out.copyPages(letter, letter.getPageIndices());
    copied.forEach((page) => out.addPage(page));
    letters++;
  }
  if (letters === 0) return { storagePath: '', letters, missing };
  const storagePath = lettersPath(tenantId, mailingKey);
  await privateBucket().file(storagePath).save(Buffer.from(await out.save()), { contentType: 'application/pdf', resumable: false });
  return { storagePath, letters, missing };
}

/**
 * The recipient a draft's page count is measured with: an address of about the longest a postal address gets
 * (the window holds three lines, so a longer one wraps rather than grows the letter), so the count is not
 * an underestimate for any real recipient. The `countryCode` is Swiss: the count prices a Swiss letter.
 */
export const SAMPLE_LETTER_RECIPIENT: LetterRecipient = {
  name: 'Maximilian Alexander Muster-Hochstrasser',
  firstName: 'Maximilian Alexander', lastName: 'Muster-Hochstrasser',
  street: 'Sehr-Lange-Strassenbezeichnung-Weg 123a, Postfach 4567',
  zipCity: '8000 Zürich-Oerlikon-Seebach',
  streetName: 'Sehr-Lange-Strassenbezeichnung-Weg', streetNumber: '123a, Postfach 4567', zipCode: '8000', city: 'Zürich-Oerlikon-Seebach', countryCode: 'CH',
};

/**
 * Pages of one letter of this draft: one sample letter (see SAMPLE_LETTER_RECIPIENT) rendered through the same
 * path as the real letters, plus the PDF attachment pages. With `unsubscribeUrl` it ends with the newsletter's
 * unsubscribe block. With `withQrBlock` the letter carries the events block
 * with its QR code (answer link of a placeholder length). A picture that cannot be fetched is `unavailable` with
 * `letter-picture`: for the quote and for the send that counts again.
 */
export async function countLetterPages(args: {
  tenantId: string;
  subject: string;
  body: string;
  /** as for `buildMailingLetters` */
  embedImages?: boolean;
  attachments?: NoticeAttachment[];
  /** PDF attachments as bytes (not stored yet); other types are ignored */
  attachmentBytes?: { filename: string; contentType: string; content: Buffer }[];
  withQrBlock: boolean;
  answerEvents?: LetterEvent[];
  /** a newsletter send: the letter ends with this unsubscribe link and its QR code, as each real letter does */
  unsubscribeUrl?: string;
}): Promise<number> {
  let ctx: LetterRenderContext;
  try {
    ctx = await prepareLetterContext(getFirestore(), args.tenantId, { ...args, attachments: args.attachments ?? [] });
  } catch (error) {
    if (!(error instanceof LetterPictureError)) throw error;
    logger.warn(`letter pages not counted (tenant ${args.tenantId}): ${error.message}`);
    throw new HttpsError('unavailable', 'letter-picture');
  }
  const answerHtml = args.withQrBlock && args.answerEvents?.length
    ? eventsBlockHtml(args.answerEvents, await qrSvgOf(`https://app.example.org/answer/${'x'.repeat(60)}`))
    : '';
  // the same blocks in the same order as buildMailingLetters
  const unsubscribeHtml = args.unsubscribeUrl ? unsubscribeLetterBlockHtml(args.unsubscribeUrl, await qrSvgOf(args.unsubscribeUrl)) : '';
  const eventsHtml = answerHtml + unsubscribeHtml;
  const r = SAMPLE_LETTER_RECIPIENT;
  const { pages } = await renderLetter(ctx, { name: r.name, firstName: r.firstName, lastName: r.lastName, address: r, eventsHtml });
  return pages;
}

interface MailingLettersDoc {
  tenants?: string[];
  senderUid?: string;
  letters?: { state?: 'pending' | 'ready' | 'failed'; storagePath?: string; count?: number; missing?: number; error?: string };
}

/** Who may download the letters: the sender, or memberAdmin / privileged of the tenant. */
export function mayGetLetters(mailing: MailingLettersDoc, uid: string, caller: { tenants?: string[]; roles?: unknown }): boolean {
  const tenant = mailing.tenants?.[0] ?? '';
  return (!!uid && mailing.senderUid === uid)
    || (!!tenant && (caller.tenants ?? []).includes(tenant) && isElevated(caller.roles));
}

/**
 * The state of a Versand's letters, and while they are ready a 10-minute download URL. The composer
 * asks again until the state is no longer `pending`.
 */
export const getMailingLetters = onSecureCall('getMailingLetters',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<{ mailingKey: string }>): Promise<{ state: string; url?: string; count?: number; missing?: number }> => {
    const CF_NAME = 'getMailingLetters';
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    const mailingKey = request.data?.mailingKey;
    if (typeof mailingKey !== 'string' || !mailingKey) throw new HttpsError('invalid-argument', 'mailingKey is required.');
    const db = getFirestore();
    const uid = request.auth?.uid ?? '';
    const [mailingSnap, callerSnap] = await Promise.all([db.collection('mailings').doc(mailingKey).get(), db.collection('users').doc(uid).get()]);
    const mailing = mailingSnap.data() as MailingLettersDoc | undefined;
    if (!mailing || !mayGetLetters(mailing, uid, (callerSnap.data() ?? {}) as { tenants?: string[]; roles?: unknown })) {
      throw new HttpsError('permission-denied', 'These letters are not available.');
    }
    const letters = mailing.letters;
    if (!letters) return { state: 'none' };
    if (letters.state !== 'ready' || !letters.storagePath) return { state: letters.state ?? 'pending', count: letters.count, missing: letters.missing };
    const file = privateBucket().file(letters.storagePath);
    const [exists] = await file.exists();
    if (!exists) return { state: 'expired' };
    const [url] = await file.getSignedUrl({
      version: 'v4', action: 'read', expires: Date.now() + URL_LIFETIME_MS,
      responseDisposition: 'attachment; filename="Briefe.pdf"',
    });
    return { state: 'ready', url, count: letters.count, missing: letters.missing };
  },
);

/** Whether a Storage object is a letters file older than 7 days. Nothing outside `mailing-letters/` ever is. */
export function isReapableLetters(name: string, timeCreated: string | undefined, nowMs: number, maxAgeMs = LETTERS_MAX_AGE_MS): boolean {
  if (!name.startsWith(LETTERS_PREFIX)) return false;
  const createdMs = new Date(timeCreated ?? 0).getTime();
  if (!Number.isFinite(createdMs) || createdMs <= 0) return false;
  return nowMs - createdMs > maxAgeMs;
}

/**
 * Whether the PDF of one sending (`sendings` record found by its `storagePath`) may go: only once the record is
 * final (sent / delivered / failed / undeliverable) and has not changed for 90 days. A queued or submitted record
 * keeps its PDF, and so does one without a readable `updatedAt`.
 */
export function isReapableSendingLetter(
  name: string,
  nowMs: number,
  sending: { state?: string; updatedAt?: string },
  maxAgeMs = SENDING_LETTER_MAX_AGE_MS,
): boolean {
  if (!name.startsWith(LETTERS_PREFIX)) return false;
  if (!(SENDING_FINAL as string[]).includes(sending.state ?? '')) return false;
  const updatedMs = new Date(sending.updatedAt ?? 0).getTime();
  if (!Number.isFinite(updatedMs) || updatedMs <= 0) return false;
  return nowMs - updatedMs > maxAgeMs;
}

/**
 * Nightly: deletes letters files — they hold postal addresses. A file that a `sendings` record points to (the
 * per-letter PDF, `mailing-letters/<tenantId>/<mailingKey>/<recipientParentKey>.pdf`) follows that record: 90 days after it
 * became final, never while it is open. Every other file (the combined download PDF) goes after 7 days.
 * The combined path is one level shallower (`mailing-letters/<tenantId>/<mailingKey>.pdf`); the record lookup by `storagePath` is what tells them apart.
 */
export async function runMailingLettersReap(): Promise<void> {
  const [files] = await privateBucket().getFiles({ prefix: LETTERS_PREFIX });
  const db = getFirestore();
  const now = Date.now();
  let deleted = 0;
  for (const f of files) {
    // nothing younger than 7 days can be reaped by either rule, so skip the lookup
    if (!isReapableLetters(f.name, f.metadata.timeCreated, now)) continue;
    const owner = await db.collection('sendings').where('storagePath', '==', f.name).limit(1).get();
    const reap = owner.empty
      ? true
      : isReapableSendingLetter(f.name, now, owner.docs[0].data() as { state?: string; updatedAt?: string });
    if (reap) {
      await f.delete();
      deleted++;
    }
  }
  logger.info(`mailingLettersReap: deleted ${deleted} letters file(s)`);
}
