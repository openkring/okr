import { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';

import { PageCollection, SectionCollection } from '@okr/shared-models';
import { GUEST_PAGES_MAX, guestPageKey, guestPagePaths } from '@okr/travel-journal-util';

import { safeErrorCode } from '../_shared/error-code';
import { renderFooter } from '../email/render-footer';
import { GuestHtmlCleaner, guestImageUrl, guestLink, GuestPageSection, guestPageSections, isGuestPage } from './guest-page.logic';

/*
 * Spec 1.243 — footer, internal pages and album setting of a travel journal for its guests, who have no account. The
 * stored settings are untrusted: a bad value means no footer or no page, never an error for the guest.
 */

type Data = Record<string, unknown>;

export interface GuestPageView { key: string; title: string; subTitle: string; sections: GuestPageSection[] }

/** A stored key that may become a document id: no slash, not dots only, not reserved, not too long. */
const isDocId = (key: unknown): key is string => typeof key === 'string' && key.length <= 200 && /^(?!\.+$)(?!__.*__$)[^/]+$/.test(key);

/**
 * The cleaner for page html. The guest page draws it with Angular's sanitiser, as it does the text of a footprint; this
 * one goes further (no styles, classes, ids or forms) and also sorts out links and images that a guest may not get.
 */
async function htmlCleaner(): Promise<GuestHtmlCleaner> {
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
    allowedSchemes: ['https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['https', 'data'] },
    allowProtocolRelative: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'title', 'iframe'],
    transformTags: {
      a: (tagName: string, attribs: Record<string, string>) => ({ tagName, attribs: only('href', guestLink(attribs['href']), attribs) }),
      img: (tagName: string, attribs: Record<string, string>) => ({ tagName, attribs: only('src', guestImageUrl(attribs['src'], imageTenants), attribs) }),
    },
    exclusiveFilter: (frame: { tag: string; attribs: Record<string, string> }) => frame.tag === 'img' && !frame.attribs['src'],
  });
}

/** The pages of `keys` that can be shown to guests of the tenant: published, with at least one section for them. */
async function readPages(db: Firestore, tenantId: string, keys: string[]): Promise<GuestPageView[]> {
  const wanted = keys.filter(isDocId);
  if (wanted.length === 0) return [];
  const snaps = await db.getAll(...wanted.map((key) => db.collection(PageCollection).doc(key)));
  const pages = snaps.map((snap) => ({ key: snap.id, data: snap.data() as Data | undefined })).filter((p): p is { key: string; data: Data } => isGuestPage(p.data, tenantId));
  const sectionKeys = [...new Set(pages.flatMap(({ data }) => (Array.isArray(data['sections']) ? data['sections'] : [])).filter(isDocId))];
  if (sectionKeys.length === 0) return [];
  const [sectionSnaps, clean] = await Promise.all([db.getAll(...sectionKeys.map((key) => db.collection(SectionCollection).doc(key))), htmlCleaner()]);
  const sections = sectionSnaps.filter((s) => s.exists).map((s) => ({ id: s.id, data: s.data() as Data }));
  const word = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return pages
    // the key as the last resort: an empty title means «cannot be shown» to the authors
    .map(({ key, data }) => ({ key, title: word(data['title']) || word(data['name']) || key, subTitle: word(data['subTitle']), sections: guestPageSections(data, sections, tenantId, clean) }))
    .filter((page) => page.sections.length > 0);
}

/** Without the check whether the page is listed; the caller does that. undefined = cannot be shown. */
export async function readGuestPage(db: Firestore, tenantId: string, pageKey: string): Promise<GuestPageView | undefined> {
  return (await readPages(db, tenantId, [pageKey]))[0];
}

/** Key and title of the pages that can be shown, in the order of `paths`. */
export async function readGuestPageTitles(db: Firestore, tenantId: string, paths: string[]): Promise<{ key: string; title: string }[]> {
  const keys = guestPagePaths(paths).flatMap((path) => guestPageKey(path) ?? []);
  return (await readPages(db, tenantId, keys)).map(({ key, title }) => ({ key, title }));
}

/** The answer to `page`: a page of the journal's list. Every reason to refuse gives the same answer. */
export async function listedGuestPage(db: Firestore, journalKey: string, journal: Data, tenantId: string, pageKey: string): Promise<GuestPageView> {
  const listed = guestPagePaths(journal['guestPageUrls']).some((path) => guestPageKey(path) === pageKey);
  let page: GuestPageView | undefined;
  try {
    page = listed ? await readGuestPage(db, tenantId, pageKey) : undefined;
  } catch (error) {
    logger.error('journalGuest: page not read', { journalKey, error: safeErrorCode(error) });
    throw new HttpsError('unavailable', 'page');
  }
  if (!page) throw new HttpsError('permission-denied', 'page');
  return page;
}

/** What the journal's settings add to `view`. Never rejects; what is not set or cannot be shown is left out. */
export async function guestExtras(db: Firestore, journalKey: string, journal: Data, tenantId: string): Promise<{ footer?: string; pages?: { key: string; title: string }[]; album?: true }> {
  const footerKey = journal['footerKey'];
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
export async function checkGuestPages(db: Firestore, tenantId: string, urls: unknown): Promise<{ url: string; title: string }[]> {
  const asked = (Array.isArray(urls) ? urls : []).filter((url): url is string => typeof url === 'string').slice(0, GUEST_PAGES_MAX);
  const titles = new Map((await readGuestPageTitles(db, tenantId, asked)).map(({ key, title }) => [key, title]));
  return asked.map((url) => ({ url, title: titles.get(guestPageKey(url) ?? '') ?? '' }));
}
