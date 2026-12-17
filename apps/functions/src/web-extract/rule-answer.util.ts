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
// validateExtraction reads a web value up to 300 characters
const MAX_URL = 300;

export interface SiteFacts { name: string; city: string; email: string; phone: string; description: string }

type Raw = Record<string, unknown>;
interface Postal { streetName: string; streetNumber: string; zipCode: string; city: string; countryCode: string }

const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
/** `constructor`, `__proto__` and the like of a parsed object are not data. */
const own = (record: Raw, key: string): unknown => (Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined);
const many = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]).slice(0, MAX_VALUES);
const fold = (value: string): string => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function clean(value: unknown, max = 100): string {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  return typeof raw === 'string' ? raw.slice(0, max * 4).replace(/\p{Cf}+/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, max) : '';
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
  const raw = clean(value, 254).replace(/^mailto:/i, '');
  const email = (raw.includes('?') ? raw.slice(0, raw.indexOf('?')) : raw).toLowerCase();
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

type Platform = 'linkedin' | 'facebook' | 'instagram' | 'youtube' | 'x' | 'tiktok';
const PLATFORMS: [string, Platform][] = [['linkedin.com', 'linkedin'], ['facebook.com', 'facebook'], ['instagram.com', 'instagram'],
  ['youtube.com', 'youtube'], ['x.com', 'x'], ['tiktok.com', 'tiktok']];
/** Only the bare host, www, m and language subdomains: help., developers., business. and the like are no profiles. */
const SUBDOMAIN = /^(?:www|m|[a-z]{2}(?:-[a-z]{2})?)$/;

const FACEBOOK_RESERVED = new Set(['photo', 'photo.php', 'photos', 'events', 'watch', 'groups', 'pages', 'people', 'media', 'policy', 'policy.php', 'policies',
  'login', 'login.php', 'sharer', 'sharer.php', 'share', 'share.php', 'dialog', 'plugins', 'tr', 'about', 'help', 'privacy', 'legal', 'marketplace', 'gaming',
  'reel', 'reels', 'stories', 'hashtag', 'public', 'permalink.php', 'story.php', 'home.php', 'settings', 'checkpoint', 'ads', 'business', 'friends',
  'messages', 'notifications', 'search', 'l.php', 'recover', 'r.php', 'careers', 'terms', 'terms.php', 'connect', 'video', 'videos', 'video.php', 'notes',
  'offers', 'fundraisers', 'live', 'saved', 'bookmarks', 'directory', 'docs', 'profile.php', 'p', 'v']);
const INSTAGRAM_RESERVED = new Set(['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'direct', 'about', 'legal', 'oauth', 'challenge', 'web',
  'developer', 'privacy', 'directory', 'emailsignup', 'login', 'share', 'api', 'press', 'terms', 'locations']);
const X_RESERVED = new Set(['i', 'intent', 'share', 'home', 'login', 'signup', 'search', 'explore', 'hashtag', 'compose', 'settings', 'messages',
  'notifications', 'tos', 'privacy', 'about', 'download', 'account']);
const LINKEDIN_TABS = new Set(['about', 'posts', 'jobs', 'people', 'life', 'events', 'videos', 'products', 'mycompany']);
const YOUTUBE_TABS = new Set(['videos', 'shorts', 'streams', 'live', 'playlists', 'community', 'about', 'featured', 'channels', 'releases', 'podcasts', 'store']);
const FACEBOOK_TABS = new Set(['about', 'photos', 'videos', 'events', 'posts', 'reviews', 'community', 'mentions', 'reels', 'friends', 'followers', 'following', 'likes',
  'services', 'shop', 'offers', 'jobs']);
const FACEBOOK_GROUP_TABS = new Set(['members', 'about', 'events', 'media', 'files', 'discussion', 'photos', 'videos']);
const INSTAGRAM_TABS = new Set(['reels', 'tagged', 'guides', 'followers', 'following', 'saved']);
const X_TABS = new Set(['media', 'with_replies', 'likes', 'highlights', 'followers', 'following', 'articles', 'lists', 'verified_followers']);
const TIKTOK_TABS = new Set(['live', 'followers', 'following']);

function platformOf(host: string): Platform | undefined {
  for (const [domain, platform] of PLATFORMS) {
    if (host === domain) return platform;
    if (host.endsWith(`.${domain}`) && SUBDOMAIN.test(host.slice(0, -(domain.length + 1)))) return platform;
  }
  return undefined;
}

/** One tab of a profile after its handle; a tab followed by an id is content, not a profile. */
const oneTab = (rest: string[], tabs: Set<string>): boolean => rest.length === 0 || (rest.length === 1 && tabs.has(rest[0] ?? ''));

/** A profile, a page or a channel with at most one of its own tabs: what a member would put under «web». Everything else (posts, share and login links, policies) is not. */
function isProfile(platform: Platform, segments: string[], url: URL): boolean {
  const [first = '', second = ''] = segments;
  const rest = segments.slice(1);
  switch (platform) {
    case 'linkedin':
      if (first === 'in') return !!second && (rest.length === 1 || (rest.length === 2 && /^[a-z]{2}$/.test(rest[1] ?? '')));
      return ['company', 'school', 'showcase'].includes(first) && !!second && oneTab(segments.slice(2), LINKEDIN_TABS);
    case 'youtube': {
      const after = first.startsWith('@') && first.length > 1 ? rest : ['channel', 'c', 'user'].includes(first) && second ? segments.slice(2) : undefined;
      return !!after && oneTab(after, YOUTUBE_TABS);
    }
    case 'tiktok':
      return /^@[\w.]{1,40}$/.test(first) && oneTab(rest, TIKTOK_TABS);
    case 'instagram':
      return /^[a-z0-9._]{1,30}$/.test(first) && !INSTAGRAM_RESERVED.has(first) && oneTab(rest, INSTAGRAM_TABS);
    case 'x':
      return /^[a-z0-9_]{1,15}$/.test(first) && !X_RESERVED.has(first) && oneTab(rest, X_TABS);
    case 'facebook':
      if (first === 'profile.php') return segments.length === 1 && /^\d+$/.test(url.searchParams.get('id') ?? '');
      if (first === 'groups') return !!second && oneTab(segments.slice(2), FACEBOOK_GROUP_TABS);
      if (first === 'p') return segments.length === 2;
      if (first === 'pages') return segments.length === 2 || segments.length === 3;
      if (first === 'people') return segments.length === 3;
      return /^[a-z0-9._-]{1,80}$/.test(first) && !FACEBOOK_RESERVED.has(first) && !/^v\d+(?:\.\d+)?$/.test(first) && oneTab(rest, FACEBOOK_TABS);
  }
}

/** The link as it stands on the page, so that validateExtraction finds it there. */
function toSocial(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_URL) return undefined;
  const link = value.trim();
  let url: URL;
  try { url = new URL(link); } catch { return undefined; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const platform = platformOf(url.hostname.toLowerCase());
  const segments = url.pathname.split('/').filter(Boolean).map((segment) => {
    try { return decodeURIComponent(segment).toLowerCase(); } catch { return segment.toLowerCase(); }
  });
  return platform && isProfile(platform, segments, url) ? link : undefined;
}

const webKey = (link: string): string => {
  const { hostname, pathname, search } = new URL(link);
  return `${hostname.replace(/^www\./i, '')}${pathname.replace(/\/$/, '')}${search}`.toLowerCase();
};

const HOUSE_NUMBER = /^\d+[a-zA-Z]?(?:[-/]\d+[a-zA-Z]?)?$/;

/** «Seestrasse 12a» → name and number; «5, rue de Lausanne» too. No pattern over the whole line. */
function splitStreet(value: unknown): { streetName: string; streetNumber: string } {
  const words = clean(value, 150).split(' ').filter(Boolean);
  const last = words[words.length - 1] ?? '';
  const first = (words[0] ?? '').replace(/,$/, '');
  if (words.length > 1 && HOUSE_NUMBER.test(last)) return { streetName: words.slice(0, -1).join(' ').replace(/,$/, ''), streetNumber: last };
  if (words.length > 1 && HOUSE_NUMBER.test(first)) return { streetName: words.slice(1).join(' '), streetNumber: first };
  return { streetName: words.join(' '), streetNumber: '' };
}

/* ---------------------------------------------------------------- structured data */

const ORG_TYPES = new Set(['ngo', 'professionalservice', 'sportsteam', 'performinggroup', 'musicgroup', 'theatergroup', 'dancegroup', 'airline',
  'consortium', 'dentist', 'physician', 'hospital', 'pharmacy', 'library', 'museum', 'restaurant', 'hotel', 'bank', 'gym', 'church', 'bakery']);
const ORG_ENDINGS = /(organi[sz]ation|business|club|corporation|school|store|shop|party|agency|clinic|pub|location|association|center|centre|firm|studio|theater|cinema)$/;
/** Whatever they carry, these are no organisation: their contact data belongs to a person, a place or the content. Events, series, venues and articles by ending. */
const NOT_ORGANISATIONS = new Set([
  'person', 'place', 'city', 'country', 'state', 'administrativearea', 'continent', 'geocoordinates', 'geoshape', 'landform', 'bodyofwater', 'mountain',
  'park', 'residence', 'service',
  'website', 'webpage', 'aboutpage', 'contactpage', 'collectionpage', 'itempage', 'profilepage', 'searchresultspage', 'faqpage', 'checkoutpage', 'qapage',
  'medicalwebpage', 'webpageelement', 'sitenavigationelement', 'wpheader', 'wpfooter', 'wpsidebar', 'wpadblock',
  'report', 'festival', 'courseinstance', 'hackathon', 'product', 'offer', 'breadcrumblist', 'imageobject', 'videoobject',
]);
const NOT_ORGANISATION_ENDINGS = /(event|series|venue|article|posting)$/;

/** `https://schema.org/Person`, `schema:Person` and `Person` are the same type. */
function typesOf(record: Raw): string[] {
  return many(own(record, '@type')).flatMap((type) => (typeof type === 'string' ? [clean(type, 100).split(/[/:]/).pop()?.toLowerCase() ?? ''] : []));
}

const hasValue = (value: unknown): boolean => many(value).some((item) => clean(item) !== '' || isRecord(item));
const nameOf = (record: Raw): string => clean(many(own(record, 'name')).find((name) => typeof name === 'string'));

/** An organisation: of a known kind, or with a name and any contact value, and not one of the excluded kinds. */
function isOrganisation(record: Raw): boolean {
  const types = typesOf(record);
  if (types.includes('person')) return false;
  // «Organization» and «Place» together is a club with a clubhouse
  if (types.some((type) => ORG_TYPES.has(type) || ORG_ENDINGS.test(type))) return true;
  if (types.some((type) => NOT_ORGANISATIONS.has(type) || NOT_ORGANISATION_ENDINGS.test(type))) return false;
  return nameOf(record) !== '' && ['telephone', 'email', 'address'].some((key) => hasValue(own(record, key)));
}

/** The top-level objects of every block, and the objects of a top-level `@graph`; nothing nested deeper. */
function topObjects(block: string): Raw[] {
  let parsed: unknown;
  try { parsed = JSON.parse(block); } catch { return []; }
  const roots = (Array.isArray(parsed) ? parsed : [parsed]).slice(0, MAX_OBJECTS).filter(isRecord);
  const graph = (root: Raw): Raw[] => { const g = own(root, '@graph'); return Array.isArray(g) ? g.slice(0, MAX_OBJECTS).filter(isRecord) : []; };
  return roots.flatMap((root) => [root, ...graph(root)]).slice(0, MAX_OBJECTS);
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
        // a Person, an event or an article speaks for someone else; an object without any type is taken as the organisation's
        const organisation = isOrganisation(record);
        if (!organisation && typesOf(record).length > 0) continue;
        many(own(record, 'email')).forEach(email);
        many(own(record, 'telephone')).forEach(phone);
        for (const point of many(own(record, 'contactPoint')).filter(isRecord)) {
          many(own(point, 'email')).forEach(email);
          many(own(point, 'telephone')).forEach(phone);
        }
        for (const postal of readPostals(own(record, 'address'))) postals.add(postal, fold(`${postal.zipCode}|${postal.city}|${postal.streetName}|${postal.streetNumber}`));
        for (const link of many(own(record, 'sameAs'))) { const web = toSocial(link); if (web) webs.add(web, webKey(web)); }
        if (organisation && nameOf(record)) orgNames.push(nameOf(record));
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
  const generic = (part: string): boolean => GENERIC_TITLES.has(fold(part).replace(/['’`]/g, ' ').replace(/\s+/g, ' ').trim());
  return parts.map((part) => part.trim()).find((part) => part && !generic(part)) ?? '';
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
