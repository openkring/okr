import { parsePhoneNumberFromString } from '@okr/shared-util-core';
import type { ExtractedAddress } from '@okr/web-extract-util';

import type { PageContent } from './page-content.util';

/**
 * What can be read from a page without a language model: e-mail and phone links, links to social media, schema.org data and
 * preview images. Everything here is foreign input; nothing throws and no pattern backtracks on long text.
 */

/** validateExtraction cuts the raw list at 20 before it checks it; four channels of five keep every channel in. */
const MAX_PER_CHANNEL = 5;
const MAX_OBJECTS = 100;
const MAX_VALUES = 20;
const MAX_URL = 500;

export interface SiteFacts { name: string; city: string; email: string; phone: string; description: string }

type Raw = Record<string, unknown>;
interface Postal { streetName: string; streetNumber: string; zipCode: string; city: string; countryCode: string }

const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
/** `constructor`, `__proto__` and the like of a parsed object are not data. */
const own = (record: Raw, key: string): unknown => (Object.hasOwn(record, key) ? record[key] : undefined);
const many = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]).slice(0, MAX_VALUES);
const fold = (value: string): string => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function clean(value: unknown, max = 100): string {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  return typeof raw === 'string' ? raw.slice(0, max * 4).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max) : '';
}

/** At most `MAX_PER_CHANNEL` values, in the order they come, each once. */
class Bucket<T> {
  public readonly items: T[] = [];
  private readonly seen = new Set<string>();
  public add(item: T, key: string): void {
    if (this.items.length >= MAX_PER_CHANNEL || this.seen.has(key)) return;
    this.seen.add(key);
    this.items.push(item);
  }
}

/* ---------------------------------------------------------------- single values */

const EMAIL = /^[^\s@<>"',;]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function toEmail(value: unknown): string | undefined {
  const email = clean(value, 254).replace(/^mailto:/i, '').toLowerCase();
  return EMAIL.test(email) ? email : undefined;
}

function toPhone(value: unknown): string | undefined {
  try {
    const phone = parsePhoneNumberFromString(clean(value, 40).replace(/^tel:/i, ''), 'CH');
    return phone?.isValid() ? phone.formatInternational() : undefined;
  } catch {
    return undefined;
  }
}

const SOCIAL_HOSTS = ['linkedin.com', 'facebook.com', 'instagram.com', 'youtube.com', 'x.com', 'tiktok.com'];
/** First path segments of share, login and single-content links (lower case). */
const NOT_A_PROFILE = new Set([
  'share', 'share.php', 'sharer', 'sharer.php', 'sharearticle', 'sharing', 'dialog', 'plugins', 'intent', 'login', 'login.php', 'signin', 'signup', 'uas',
  'authwall', 'tr', 'watch', 'shorts', 'embed', 'playlist', 'results', 'redirect', 'feed', 'posts', 'p', 'reel', 'reels', 'tv', 'stories', 'explore',
  'home', 'search', 'hashtag', 'i', 'compose', 'discover', 'tag', 'music', 'accounts', 'direct', 'permalink.php', 'story.php', 'photo.php',
]);
/** `/page/posts/12` is one post; `/page/posts` is the list of them. */
const CONTENT_SEGMENTS = new Set(['posts', 'status', 'video', 'videos', 'photo', 'photos', 'reel', 'reels']);

function toSocial(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_URL) return undefined;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return undefined; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const host = url.hostname.toLowerCase();
  if (!SOCIAL_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))) return undefined;
  const segments = url.pathname.split('/').filter(Boolean).map((segment) => clean(segment, 100).toLowerCase());
  if (segments.length === 0 || NOT_A_PROFILE.has(segments[0] ?? '')) return undefined;
  if (segments.some((segment, i) => i > 0 && i < segments.length - 1 && CONTENT_SEGMENTS.has(segment))) return undefined;
  url.hash = '';
  return url.href;
}

const webKey = (href: string): string => {
  const { hostname, pathname, search } = new URL(href);
  return `${hostname.replace(/^www\./i, '')}${pathname.replace(/\/$/, '')}${search}`.toLowerCase();
};

const HOUSE_NUMBER = /^\d+[a-zA-Z]?(?:[-/]\d+[a-zA-Z]?)?$/;

/** «Seestrasse 12a» → name and number; «5, rue de Lausanne» too. No pattern over the whole line. */
function splitStreet(value: unknown): { streetName: string; streetNumber: string } {
  const words = clean(value, 150).split(' ').filter(Boolean);
  const last = words.at(-1) ?? '';
  const first = (words[0] ?? '').replace(/,$/, '');
  if (words.length > 1 && HOUSE_NUMBER.test(last)) return { streetName: words.slice(0, -1).join(' ').replace(/,$/, ''), streetNumber: last };
  if (words.length > 1 && HOUSE_NUMBER.test(first)) return { streetName: words.slice(1).join(' '), streetNumber: first };
  return { streetName: words.join(' '), streetNumber: '' };
}

/* ---------------------------------------------------------------- structured data */

const ORG_TYPES = new Set(['ngo', 'school', 'collegeoruniversity', 'store', 'restaurant', 'hotel', 'museum', 'library', 'professionalservice', 'sportsteam',
  'performinggroup', 'musicgroup', 'theatergroup', 'dancegroup', 'airline', 'consortium', 'project']);

/** `https://schema.org/Person`, `schema:Person` and `Person` are the same type. */
function typesOf(record: Raw): string[] {
  return many(own(record, '@type')).flatMap((type) => (typeof type === 'string' ? [clean(type, 100).split(/[/:]/).pop()?.toLowerCase() ?? ''] : []));
}

const isPostalAddress = (value: unknown): boolean => isRecord(value) && typesOf(value).includes('postaladdress');

function isOrganisation(record: Raw): boolean {
  const types = typesOf(record);
  if (types.includes('person')) return false;
  return types.some((type) => /(organi[sz]ation|business|club|corporation)$/.test(type) || ORG_TYPES.has(type)) || many(own(record, 'address')).some(isPostalAddress);
}

/** The top-level objects of every block, and the objects of a top-level `@graph`; nothing nested deeper. */
function topObjects(block: string): Raw[] {
  let parsed: unknown;
  try { parsed = JSON.parse(block); } catch { return []; }
  const roots = (Array.isArray(parsed) ? parsed : [parsed]).slice(0, MAX_OBJECTS).filter(isRecord);
  return roots.flatMap((root) => [root, ...many(own(root, '@graph')).filter(isRecord)]).slice(0, MAX_OBJECTS);
}

function readPostals(value: unknown): Postal[] {
  return many(value).filter(isRecord).flatMap((address) => {
    const zipCode = clean(own(address, 'postalCode'), 12);
    const city = clean(own(address, 'addressLocality'), 60);
    if (!zipCode || !city) return [];
    const country = many(own(address, 'addressCountry'))[0];
    const code = clean(isRecord(country) ? own(country, 'name') : country, 10).toUpperCase();
    return [{ ...splitStreet(own(address, 'streetAddress')), zipCode, city, countryCode: /^[A-Z]{2}$/.test(code) ? code : '' }];
  });
}

/* ---------------------------------------------------------------- one pass over the pages */

interface Found { emails: string[]; phones: string[]; postals: Postal[]; webs: string[]; imageUrls: string[]; orgNames: string[] }

function collect(pages: PageContent[]): Found {
  const emails = new Bucket<string>();
  const phones = new Bucket<string>();
  const postals = new Bucket<Postal>();
  const webs = new Bucket<string>();
  const orgNames: string[] = [];
  const email = (value: unknown): void => { const found = toEmail(value); if (found) emails.add(found, found); };
  const phone = (value: unknown): void => { const found = toPhone(value); if (found) phones.add(found, found); };

  for (const page of pages) {
    // structured data first: it speaks for the organisation, while a link may belong to anybody on the page
    for (const block of page.jsonLd) {
      for (const record of topObjects(block)) {
        many(own(record, 'email')).forEach(email);
        many(own(record, 'telephone')).forEach(phone);
        for (const point of many(own(record, 'contactPoint')).filter(isRecord)) {
          many(own(point, 'email')).forEach(email);
          many(own(point, 'telephone')).forEach(phone);
        }
        for (const postal of readPostals(own(record, 'address'))) postals.add(postal, fold(`${postal.zipCode}|${postal.city}|${postal.streetName}|${postal.streetNumber}`));
        for (const link of many(own(record, 'sameAs'))) { const web = toSocial(link); if (web) webs.add(web, webKey(web)); }
        const name = clean(many(own(record, 'name')).find((n) => typeof n === 'string'));
        if (name && isOrganisation(record)) orgNames.push(name);
      }
    }
    for (const [, scheme, rest] of page.text.matchAll(/\[(mailto|tel):([^\]\n]{0,300})\]/gi)) {
      if (scheme?.toLowerCase() === 'mailto') (rest ?? '').split(/[,;]/).forEach(email);
      else phone(rest);
    }
    for (const link of page.links) { const web = toSocial(link.url); if (web) webs.add(web, webKey(web)); }
  }

  const all = pages.flatMap((page) => page.images);
  const isLogo = (image: { url: string; alt: string }): boolean => /logo/i.test(image.url) || /logo/i.test(image.alt);
  const isPreview = (image: { alt: string }): boolean => image.alt === 'og:image' || image.alt === 'site icon';
  const imageUrls = [...new Set([...all.filter(isLogo), ...all.filter((image) => !isLogo(image) && isPreview(image))].map((image) => image.url))];
  return { emails: emails.items, phones: phones.items, postals: postals.items, webs: webs.items, imageUrls, orgNames };
}

/** The answer of the model, as far as it can be read from links and structured data. Same shape as RESPONSE_SCHEMA. */
export function ruleAnswer(pages: PageContent[]): Record<string, unknown> {
  const found = collect(pages);
  const empty = { streetName: '', streetNumber: '', zipCode: '', city: '', countryCode: '' };
  const addresses: ExtractedAddress[] = [
    ...found.postals.map((postal): ExtractedAddress => ({ channel: 'postal', value: '', ...postal })),
    ...found.emails.map((value): ExtractedAddress => ({ channel: 'email', value, ...empty })),
    ...found.phones.map((value): ExtractedAddress => ({ channel: 'phone', value, ...empty })),
    ...found.webs.map((value): ExtractedAddress => ({ channel: 'web', value, ...empty })),
  ];
  return { date: '', addresses, summary: '', imageUrls: found.imageUrls, work: [], memberships: [], relatives: [], persons: [] };
}

/* ---------------------------------------------------------------- site facts */

const GENERIC_TITLES = new Set(['startseite', 'home', 'homepage', 'start', 'hauptseite', 'index', 'willkommen', 'herzlich willkommen', 'welcome',
  'accueil', 'bienvenue', 'benvenuti', 'benvenuto', 'home page', 'bienvenido', 'inicio', 'pagina iniziale', 'page d accueil']);

/** The first part of «Startseite | Ruderclub Muster» that is not a generic word. Titles come with single spaces, cut at 300. */
function nameFromTitle(title: string): string {
  const parts = clean(title, 300).split(/ [|–·-] /);
  return parts.map((part) => part.trim()).find((part) => part && !GENERIC_TITLES.has(fold(part))) ?? '';
}

/** What the pages say about the site itself; '' = unknown. The first page that knows a value wins, the start page first. */
export function siteFacts(pages: PageContent[]): SiteFacts {
  const found = collect(pages);
  return {
    name: found.orgNames[0] ?? pages.map((page) => nameFromTitle(page.title)).find(Boolean) ?? '',
    city: found.postals[0]?.city ?? '',
    email: found.emails[0] ?? '',
    phone: found.phones[0] ?? '',
    description: pages.map((page) => clean(page.description, 500)).find(Boolean) ?? '',
  };
}
