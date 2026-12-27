import { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';

import { PageCollection, SectionCollection } from '@okr/shared-models';
import { GUEST_PAGES_MAX, guestPageKey, guestPagePaths } from '@okr/travel-journal-util';

import { safeErrorCode } from '../_shared/error-code';
import { tenantLinks } from '../calendar/deliver';
import { renderFooter } from '../email/render-footer';
import {
  albumPageKeys, GuestHtmlCleaner, guestImageUrl, guestLink, guestPageImage, GuestPageSection, guestPageSections, guestSectionOutline, isGuestPage, sectionKeysOf,
} from './guest-page.logic';

/*
 * Spec 1.243 — footer, internal pages and album setting of a travel journal for its guests, who have no account. The
 * stored settings are untrusted: a bad value means no footer or no page, never an error for the guest.
 */

type Data = Record<string, unknown>;

export interface GuestPageView { key: string; title: string; subTitle: string; sections: GuestPageSection[] }
/** A page in the list of the guest view; without `image` it has no picture. */
export interface GuestPageCard { key: string; title: string; image?: string }

/** A stored key that may become a document id: no slash, not dots only, not reserved, not too long. */
const isDocId = (key: unknown): key is string => typeof key === 'string' && key.length <= 200 && /^(?!\.+$)(?!__.*__$)[^/]+$/.test(key);

/**
 * The cleaner for page html. The guest page draws it with Angular's sanitiser, as it does the text of a footprint; this
 * one goes further (no styles, classes, ids or forms) and also sorts out links and images that a guest may not get.
 */
async function htmlCleaner(appUrl: string): Promise<GuestHtmlCleaner> {
  const sanitize = (await import('sanitize-html')).default;
  const only = (name: string, value: string | undefined, attribs: Record<string, string>) => {
    const rest = Object.fromEntries(Object.entries(attribs).filter(([key]) => key !== name));
    return value === undefined ? rest : { [name]: value, ...rest };
  };
  return (html, imageTenants) => sanitize(html, {
    allowedTags: [
      'p', 'div', 'span', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code', 'strong', 'b', 'em', 'i', 'u', 's', 'small', 'sub', 'sup', 'mark',
      'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'a', 'img', 'figure', 'figcaption',
    ],
    allowedAttributes: { a: ['href', 'title'], img: ['src', 'alt', 'title', 'width', 'height'], ol: ['start'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
    allowedSchemes: ['https', 'http', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['https', 'data'] },
    allowProtocolRelative: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'title', 'iframe'],
    transformTags: {
      a: (tagName: string, attribs: Record<string, string>) => ({ tagName, attribs: only('href', guestLink(attribs['href'], appUrl), attribs) }),
      img: (tagName: string, attribs: Record<string, string>) => ({ tagName, attribs: only('src', guestImageUrl(attribs['src'], imageTenants), attribs) }),
    },
    exclusiveFilter: (frame: { tag: string; attribs: Record<string, string> }) => frame.tag === 'img' && !frame.attribs['src'],
  });
}

const read = (db: Firestore, collection: string, keys: string[]) => db.getAll(...keys.map((key) => db.collection(collection).doc(key)));

/** The pages of `keys` that are open to guests of the tenant; whether they have a section for them is not checked yet. */
async function readPages(db: Firestore, tenantId: string, keys: string[]): Promise<{ key: string; data: Data; sectionKeys: string[] }[]> {
  const wanted = keys.filter(isDocId);
  if (wanted.length === 0) return [];
  return (await read(db, PageCollection, wanted)).flatMap((snap) => {
    const data = snap.data() as Data | undefined;
    return data && isGuestPage(data, tenantId) ? [{ key: snap.id, data, sectionKeys: sectionKeysOf(data).filter(isDocId) }] : [];
  });
}

const word = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
/** The key as the last resort: an empty title means «cannot be shown» to the authors. */
const titleOf = (key: string, page: Data) => word(page['title']) || word(page['name']) || key;

/**
 * Without the check whether the page is listed; the caller does that. undefined = cannot be shown: not published, or
 * without a section for guests. `appUrl` is the address of the app, '' = not known.
 */
export async function readGuestPage(db: Firestore, tenantId: string, pageKey: string, appUrl = ''): Promise<GuestPageView | undefined> {
  const [page] = await readPages(db, tenantId, [pageKey]);
  if (!page || page.sectionKeys.length === 0) return undefined;
  const [snaps, clean] = await Promise.all([read(db, SectionCollection, page.sectionKeys), htmlCleaner(appUrl)]);
  const stored = snaps.filter((s) => s.exists).map((s) => ({ id: s.id, data: s.data() as Data }));
  const sections = guestPageSections(page.data, stored, tenantId, clean, appUrl);
  return sections.length > 0 ? { key: page.key, title: titleOf(page.key, page.data), subTitle: word(page.data['subTitle']), sections } : undefined;
}

/**
 * Key, title and picture of the pages that can be shown, in the order of `paths`. One visible section is enough to know that, so
 * two rounds read one section of each page that has none yet (mostly the first is the only one); a third reads the rest
 * of the pages that are still open, all at once. The picture is the page's banner or comes from the sections read here.
 */
export async function readGuestPageTitles(db: Firestore, tenantId: string, paths: string[]): Promise<GuestPageCard[]> {
  const pages = await readPages(db, tenantId, guestPagePaths(paths).flatMap((path) => guestPageKey(path) ?? []));
  const visible = new Map<string, GuestPageSection | undefined>(); // section key → what a guest sees of it
  const isShown = (page: { sectionKeys: string[] }) => page.sectionKeys.some((key) => visible.get(key));
  for (const perPage of [1, 1, Infinity]) {
    const open = pages.filter((page) => !isShown(page));
    const next = [...new Set(open.flatMap((page) => page.sectionKeys.filter((key) => !visible.has(key)).slice(0, perPage)))];
    if (next.length === 0) break;
    for (const snap of await read(db, SectionCollection, next)) visible.set(snap.id, snap.exists ? guestSectionOutline(snap.data() as Data, tenantId) : undefined);
  }
  return pages.filter(isShown).map(({ key, data, sectionKeys }) => {
    const image = guestPageImage(data, sectionKeys.flatMap((k) => visible.get(k) ?? []));
    return { key, title: titleOf(key, data), ...(image ? { image } : {}) };
  });
}

/**
 * The pages behind the pictures of the albums on the listed pages: whoever lists an album also opens the pages it leads to. One step
 * only: an album on such a page opens nothing more. Whether they can be shown is not checked.
 */
async function readAlbumPageKeys(db: Firestore, tenantId: string, paths: string[], appUrl: string): Promise<string[]> {
  const pages = await readPages(db, tenantId, paths.flatMap((path) => guestPageKey(path) ?? []));
  const keys = [...new Set(pages.flatMap((page) => page.sectionKeys))];
  if (keys.length === 0) return [];
  return albumPageKeys((await read(db, SectionCollection, keys)).flatMap((snap) => (snap.exists ? guestSectionOutline(snap.data() as Data, tenantId, appUrl) ?? [] : [])));
}

/** A failed read: not a refusal, and only the code of the error is logged. */
function notRead(message: string, journalKey: string, error: unknown): HttpsError {
  logger.error(message, { journalKey, error: safeErrorCode(error) });
  return new HttpsError('unavailable', 'page');
}

/**
 * The answer to `page`: a page of the journal's list, or one that an album on a listed page leads to. Every reason to refuse
 * gives the same answer. `pageKeys` = the pages of the second kind, for the links of the page.
 */
export async function openGuestPage(db: Firestore, journalKey: string, journal: Data, tenantId: string, pageKey: string): Promise<GuestPageView & { pageKeys: string[] }> {
  const paths = guestPagePaths(journal['guestPageUrls']);
  if (paths.length === 0) throw new HttpsError('permission-denied', 'page');
  // without it the page still opens; full addresses into the app then stay as they are stored
  const appUrl = await tenantLinks(tenantId).then((links) => links.appUrl).catch((error: unknown) => {
    logger.error('journalGuest: app address not read', { journalKey, error: safeErrorCode(error) });
    return '';
  });
  try {
    const listed = paths.some((path) => guestPageKey(path) === pageKey);
    const [pageKeys, own] = await Promise.all([readAlbumPageKeys(db, tenantId, paths, appUrl), listed ? readGuestPage(db, tenantId, pageKey, appUrl) : undefined]);
    // a page that is not open to guests is not read
    const page = own ?? (!listed && pageKeys.includes(pageKey) ? await readGuestPage(db, tenantId, pageKey, appUrl) : undefined);
    if (page) return { ...page, pageKeys };
  } catch (error: unknown) {
    throw notRead('journalGuest: page not read', journalKey, error);
  }
  throw new HttpsError('permission-denied', 'page');
}

/** What the journal's settings add to `view`. Never rejects; what is not set or cannot be shown is left out. */
export async function guestExtras(db: Firestore, journalKey: string, journal: Data, tenantId: string): Promise<{ footer?: string; pages?: GuestPageCard[]; album?: true }> {
  const footerKey = journal['footerKey'];
  if (footerKey !== undefined && footerKey !== null && footerKey !== '' && !isDocId(footerKey)) logger.error('journalGuest: footer key not valid', { journalKey });
  const [footer, pages] = await Promise.all([
    isDocId(footerKey) ? renderFooter(tenantId, footerKey) : undefined,
    readGuestPageTitles(db, tenantId, guestPagePaths(journal['guestPageUrls'])).catch((error: unknown) => {
      logger.error('journalGuest: pages not read', { journalKey, error: safeErrorCode(error) });
      return [];
    }),
  ]);
  return { ...(footer ? { footer: footer.html } : {}), ...(pages.length > 0 ? { pages } : {}), ...(journal['showAlbum'] === true ? { album: true as const } : {}) };
}

/** The answer to `checkPages`: every address as it came, with the title guests see; '' = they do not see the page. */
export async function checkGuestPages(db: Firestore, journalKey: string, tenantId: string, urls: unknown): Promise<{ url: string; title: string }[]> {
  const asked = (Array.isArray(urls) ? urls : []).filter((url): url is string => typeof url === 'string').slice(0, GUEST_PAGES_MAX);
  const shown = await readGuestPageTitles(db, tenantId, asked).catch((error: unknown) => {
    throw notRead('manageJournalGuest: pages not read', journalKey, error);
  });
  const titles = new Map(shown.map(({ key, title }) => [key, title]));
  return asked.map((url) => ({ url, title: titles.get(guestPageKey(url) ?? '') ?? '' }));
}
