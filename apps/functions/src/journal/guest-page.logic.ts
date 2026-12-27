import { escapeHtml, getSafeEmbedUrl } from '@okr/shared-util-core';
import { guestPageKey, guestPagePath } from '@okr/travel-journal-util';

/*
 * Spec 1.243 — what a guest of a travel journal receives of an internal page. The answer is readable by anybody who
 * has the link, so every field is listed here and built anew from a checked value: nothing is copied and then
 * cleaned up. Whatever is not listed, or does not have the expected type, stays on the server.
 */

type Data = Record<string, unknown>;
/** Reads one stored value; undefined = the field is left out. */
type Reader = (value: unknown) => unknown;

export const GUEST_PAGE_SECTION_TYPES = ['article', 'hero', 'album', 'map', 'iframe'] as const;
export type GuestPageSectionType = (typeof GUEST_PAGE_SECTION_TYPES)[number];

export interface GuestPageSection {
  key: string; type: GuestPageSectionType; title: string; subTitle: string; intro: string; introPosition: string;
  /** a ColorIonic index, '' = none stored */
  color: string | number;
  colSize: string;
  /** colSize and position place the image of an article without blocks */
  content: { htmlContent: string; colSize?: number; position?: number };
  properties: Data;
}

/** Makes stored html safe to send; `imageTenants` are the tenants whose images it may show (`guestImageUrl`). */
export type GuestHtmlCleaner = (html: string, imageTenants: string[]) => string;

/** The roles whose sections a guest may see: everybody, or every member. An absent role counts as everybody. */
const GUEST_ROLES: readonly unknown[] = [undefined, null, 'none', 'public', 'registered'];

const isObject = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value);
const word = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** Published, not archived, and of this tenant. */
function isLive(data: Data, tenantId: string): boolean {
  return tenantId !== '' && data['state'] === 'published' && data['isArchived'] !== true && strings(data['tenants']).includes(tenantId);
}

/** `isPrivate` does not count: listing a page is the author's decision to show it. Footprints have their own gate. */
export function isGuestPage(page: Data | undefined, tenantId: string): boolean {
  return page !== undefined && isLive(page, tenantId) && page['type'] !== 'footprint';
}

// ------------------------------------------------- addresses ------------------------------------------------

const IMGIX_HOST = 'bkaiser.imgix.net';
/** Hosts that serve stored files by signature or token: such an address is a key to the file, not a picture on the web. */
const FILE_HOSTS = ['bkaiser-private.imgix.net', 'firebasestorage.googleapis.com', 'storage.googleapis.com'];
/** More links inside each other than this are no text anybody wrote. */
const INLINE_DEPTH_MAX = 10;
/** A longer text keeps the labels of its links only: checking the links takes time by the square of the length. */
const INLINE_LENGTH_MAX = 5000;
/** The pattern by which `formatInline` finds links; what it does not match is sent as it was written, as text. */
const INLINE_LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
/** Directories of files that are no page pictures (the list of the document browser), and of persons' pictures. */
const CLOSED_DIRECTORIES = ['ocr', 'rag', 'vault', 'private', 'finance', 'contracts', 'file-transfer', 'avatar', 'person'];
const INLINE_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;
// eslint-disable-next-line no-control-regex -- browsers drop control characters and read a backslash as a slash
const UNSAFE = /[\\\u0000-\u001f\u007f]/;

/** An http or https address without a user name. */
function webUrl(value: string): URL | undefined {
  if (!/^https?:\/\/[^/]/i.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.username === '' && url.password === '' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The host in the one spelling to compare: the parser has made it lower case, a dot at its end changes nothing. */
const hostOf = (url: URL): string => url.hostname.replace(/\.+$/, '');

/** The host itself or one below it: a bucket can be addressed as `<bucket>.storage.googleapis.com`. */
const isFileHost = (host: string): boolean => FILE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));

/** The public address of a stored picture in the size that footprint photos have, or undefined for any other file. */
function storedImageUrl(segments: string[], tenants: string[]): string | undefined {
  const [root, tenant] = segments;
  const known = root === 'general' || root === 'logo' || (root === 'tenant' && tenants.includes(tenant));
  if (!known || segments.length < 2 || segments.some((s) => s === '' || s === '.' || s === '..')) return undefined;
  if (segments.slice(0, -1).some((s) => CLOSED_DIRECTORIES.includes(s))) return undefined;
  // imgix turns an animated gif into a still for Safari with auto=format
  const format = /\.gif$/i.test(segments[segments.length - 1]) ? '' : 'auto=format&';
  return `https://${IMGIX_HOST}/${segments.map(encodeURIComponent).join('/')}?${format}fit=max&w=1600`;
}

/**
 * The full address of a page picture. A stored picture must belong to one of `tenants`; a live reference to a person's
 * portrait (`avatar:…`) is refused, as its owner decides who sees it. `http:` becomes `https:`, as in the app.
 */
export function guestImageUrl(value: unknown, tenants: string[]): string | undefined {
  if (typeof value !== 'string') return undefined;
  const address = value.trim().replace(/^http:/i, 'https:');
  if (INLINE_IMAGE.test(address)) return address;
  if (UNSAFE.test(address)) return undefined;
  const url = webUrl(address);
  if (!url) return /^[a-z]+:/i.test(address) ? undefined : storedImageUrl(address.split('/'), tenants);
  const host = hostOf(url);
  if (host !== IMGIX_HOST) return isFileHost(host) ? undefined : address;
  try {
    // from the raw text: the parser would have resolved `..`
    return storedImageUrl(address.replace(/^https:\/\/[^/]+\//i, '').split(/[?#]/)[0].split('/').map(decodeURIComponent), tenants);
  } catch {
    return undefined;
  }
}

/** An internal page or a journal, as it is written; undefined for any other place in the app. */
const internalPath = (path: string): string | undefined => (guestPagePath(path, []) || /^\/journal(?:\/[^/?#]+)?\/?$/.test(path) ? path : undefined);

/**
 * A link target that may reach a guest: an outside address, an internal page or a journal. Any other place in the app
 * is dropped here already, because its address can name a person. A full address into the app (`appUrl`, '' = not known)
 * counts as the internal path it holds. Whether an internal page is listed is decided by the guest page.
 */
export function guestLink(value: unknown, appUrl = ''): string | undefined {
  if (typeof value !== 'string') return undefined;
  const address = value.trim();
  if (UNSAFE.test(address)) return undefined;
  const [url, app] = [webUrl(address), webUrl(appUrl)];
  // the host decides, not the origin: http or a port lead to the same places
  if (url && app && hostOf(url) === hostOf(app)) {
    const path = address.replace(/^https?:\/\/[^/?#]+/i, '');
    return guestPagePath(path, []) ?? internalPath(path);
  }
  return url || /^(?:mailto|tel):./i.test(address) ? address : internalPath(address);
}

/** What the readers of one section need: whose images it may show, the cleaner for its html and the check of its links. */
interface Context { tenants: string[]; html: Reader; link: Reader }

// ------------------------------------------------- readers ------------------------------------------------

const text: Reader = (v) => (typeof v === 'string' ? v : undefined);
const flag: Reader = (v) => (typeof v === 'boolean' ? v : undefined);
const num: Reader = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const textOrNum: Reader = (v) => text(v) ?? num(v);
const hex: Reader = (v) => (typeof v === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) ? v : undefined);
/** A css colour: a name, a hex value or a function of numbers, never an address. */
const color: Reader = (v) => (typeof v === 'string' && /^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|(?:rgb|hsl)a?\([\d\s.,%/]+\)|var\(--[\w-]+\))$/i.test(v) ? v : undefined);
/** Every link of a text reduced to its label, in one pass: for texts of any length and nesting. */
function labelsOnly(value: string): string {
  const out: string[] = [];
  const open: number[] = []; // where the `[` of `out` are that a link could start with
  const end = /[)\s]/g; // of an address
  let stop = -1; // the first one after the address looked at last
  for (let i = 0; i < value.length; i++) {
    const start = open[open.length - 1];
    if (value[i] === ']' && value[i + 1] === '(' && start !== undefined && start < out.length - 1) {
      if (stop < i + 2) {
        end.lastIndex = i + 2;
        stop = end.exec(value)?.index ?? value.length;
      }
      if (value[stop] === ')' && stop > i + 2) {
        out[start] = '';
        open.pop();
        i = stop;
        continue;
      }
    }
    if (value[i] === '[') open.push(out.length);
    else if (value[i] === ']') open.length = 0; // a label holds none
    out.push(value[i]);
  }
  return out.join('').replace(/\]\(/g, '] ('); // what was no link must not have become one
}

/** Text in the inline format: a link that a guest may not get keeps its label only, which can complete the link around it. */
const inline = (link: Reader): Reader => (v) => {
  if (typeof v !== 'string') return undefined;
  // `formatInline` drops this character, which could join a link that was none here
  let result = v.replace(/\uE000/g, '');
  for (let depth = 0; depth < INLINE_DEPTH_MAX && result.length <= INLINE_LENGTH_MAX; depth++) {
    const before = result;
    result = before.replace(INLINE_LINK, (_all, label, url) => {
      const target = link(url);
      return target ? `[${label}](${target})` : label;
    });
    if (result === before) return result;
  }
  return labelsOnly(result); // too long or still changing: no link at all
};

function fields(value: unknown, readers: Record<string, Reader>): Data {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(readers).map(([key, read]) => [key, read(value[key])]).filter(([, v]) => v !== undefined));
}
const object = (readers: Record<string, Reader>): Reader => (v) => (isObject(v) ? fields(v, readers) : undefined);
const list = (read: Reader): Reader => (v) => (Array.isArray(v) ? v.map(read).filter((item) => item !== undefined) : undefined);
/** A translated text: language → text. */
const i18n = (read: Reader = text): Reader => (v) => (isObject(v)
  ? Object.fromEntries(Object.entries(v).filter(([lang]) => /^[a-z]{2}$/.test(lang)).map(([lang, t]) => [lang, read(t)]).filter(([, t]) => t !== undefined))
  : undefined);

const imageStyle = object({
  width: text, height: text, border: text, borderRadius: text, isThumbnail: flag, slot: text, action: num,
  captionPosition: text, captionSize: text, captionStyle: text, captionAlign: text,
});
const slideshow = object({ effect: text, autoplay: flag, interval: num, duration: num });
const facts = (link: Reader): Reader => list(object({ label: text, labelI18n: i18n(), value: inline(link), valueI18n: i18n(inline(link)), emphasis: flag }));

/** A button; without a label or a target that a guest may get there is none. */
const cta = (link: Reader): Reader => (v) => {
  const button = fields(v, { label: text, labelI18n: i18n(), url: link, style: text });
  return button['label'] && button['url'] ? button : undefined;
};

/** A picture (`ImageType.Image`) that can be shown; the key of its document and its credit stay on the server. */
const image = ({ tenants, link }: Context): Reader => (v) => {
  if (!isObject(v) || (v['type'] !== undefined && v['type'] !== 0)) return undefined;
  const url = guestImageUrl(v['url'], tenants);
  if (!url) return undefined;
  return { label: text(v['label']) ?? '', type: 0, url, actionUrl: link(v['actionUrl']) ?? '', altText: text(v['altText']) ?? '', overlay: text(v['overlay']) ?? '' };
};

// ------------------------------------------------- section types ------------------------------------------------

const COLUMN_BLOCKS = ['text', 'image', 'button'];

/** One block of an article; undefined for an unknown type and for a block without its content. */
function block(value: unknown, ctx: Context, allowed?: string[]): Data | undefined {
  if (!isObject(value) || typeof value['type'] !== 'string' || (allowed && !allowed.includes(value['type']))) return undefined;
  const picture = image(ctx);
  const read = (readers: Record<string, Reader>, ...needed: string[]) => {
    const result = fields(value, { id: text, type: text, ...readers });
    return needed.every((key) => result[key] !== undefined) ? result : undefined;
  };
  switch (value['type']) {
    case 'text': return read({ html: ctx.html, htmlI18n: i18n(ctx.html), align: text }, 'html');
    case 'callout': return read({ html: ctx.html, htmlI18n: i18n(ctx.html), tone: text }, 'html');
    case 'image': return read({ image: picture, imageStyle }, 'image');
    case 'gallery': {
      const gallery = read({ images: list(picture), imageStyle, layout: text, slideshow }, 'images');
      return (gallery?.['images'] as unknown[] | undefined)?.length ? gallery : undefined;
    }
    case 'button': return read({ cta: cta(ctx.link), align: text }, 'cta');
    case 'columns': return read({ columns: list(object({ size: num, blocks: list((b) => block(b, ctx, COLUMN_BLOCKS)) })), stackReverse: flag }, 'columns');
    case 'divider': return read({});
    case 'space': return read({ size: text });
    case 'before-after': return read({ before: picture, after: picture, orientation: text, start: num, beforeLabel: text, afterLabel: text }, 'before', 'after');
    default: return undefined;
  }
}

const TEXTS: Record<string, Reader> = { titleI18n: i18n(), subTitleI18n: i18n(), introI18n: i18n() };

/** With blocks, the older fields hold what the article once was: no reader shows them, so they are not sent. */
function articleProperties(properties: Data, ctx: Context): Data {
  const look = fields(properties, { ...TEXTS, datePublished: text, emphasis: text, background: hex, textColor: text });
  if (Array.isArray(properties['blocks'])) return { ...look, blocks: list((b) => block(b, ctx))(properties['blocks']) };
  return {
    ...look, images: [],
    ...fields(properties, { images: list(image(ctx)), imageStyle, imageLayout: text, slideshow, cta: cta(ctx.link), contentI18n: i18n(ctx.html) }),
  };
}

function heroProperties(properties: Data, ctx: Context): Data {
  const picture = image(ctx);
  return fields(properties, {
    ...TEXTS, logo: picture, hero: picture, sideImage: picture, imageStyle, chips: list(text), ctas: list(cta(ctx.link)), height: textOrNum, focus: text, display: text, variant: text,
    facts: facts(ctx.link), factsLabel: text, factsLabelI18n: i18n(), gradient: object({ from: hex, to: hex }),
    overlay: object({ title: flag, subtitle: flag, coords: flag, weather: flag, label: text, position: text, color, darkening: num, fontSize: text }),
    scene: object({ layers: list(picture), colors: object({ background: hex, text: hex, accent: hex, accentText: hex }) }),
    zoom: object({ latitude: num, longitude: num, label: text, zoom: num, pitch: num, bearing: num }), // without the key of the place
  });
}

/** Only an album with its own list: a folder holds whatever is put into it later. */
function albumProperties(properties: Data, ctx: Context): Data | undefined {
  const album = fields(properties, { ...TEXTS, albumStyle: text, effect: num, imageStyle, images: list(image(ctx)) });
  return (album['images'] as unknown[] | undefined)?.length ? album : undefined;
}

/** Only a map with a fixed position; 0/0 is the default of a map that nobody has placed. Its places are club data. */
function mapProperties(properties: Data): Data | undefined {
  const { centerLatitude: lat, centerLongitude: lng, useCurrentLocationAsCenter } = properties;
  if (useCurrentLocationAsCenter === true || num(lat) === undefined || num(lng) === undefined) return undefined;
  if (Math.abs(lat as number) > 90 || Math.abs(lng as number) > 180 || (lat === 0 && lng === 0)) return undefined;
  return { ...fields(properties, { ...TEXTS, centerLatitude: num, centerLongitude: num, zoom: num, layer: text }), useCurrentLocationAsCenter: false };
}

/** Only a website that the app itself embeds; the host is checked, the address is sent in its normalised form. */
function iframeProperties(properties: Data): Data | undefined {
  const url = getSafeEmbedUrl(text(properties['url']) as string | undefined);
  return url ? { ...fields(properties, { ...TEXTS, height: text }), url } : undefined;
}

/**
 * An image map with pictures in its panel as an article: each area with its name, text and picture, one below the other. A guest
 * gets no map to click on (its component needs an account); a map without such pictures has nothing to show here.
 */
function withoutImageMap(data: Data): Data {
  if (data['type'] !== 'imagemap') return data;
  const properties = isObject(data['properties']) ? data['properties'] : {};
  const isDetail = properties['panel'] === 'detail';
  const areas = isDetail || properties['panel'] === 'image' ? (Array.isArray(properties['areas']) ? properties['areas'] : []).filter(isObject) : [];
  const blocks = areas.flatMap((area) => {
    if (!isObject(area['image']) || !area['image']['url']) return [];
    const caption = isDetail ? word(area['caption']) : '';
    const html = `<h3>${escapeHtml(word(area['label']))}</h3>${caption ? `<p>${escapeHtml(caption).replace(/\n/g, '<br />')}</p>` : ''}`;
    return [{ type: 'text', html }, { type: 'image', image: area['image'] }];
  });
  return blocks.length > 0 ? { ...data, type: 'article', properties: { blocks } } : data;
}

function propertiesOf(type: GuestPageSectionType, properties: Data, ctx: Context): Data | undefined {
  switch (type) {
    case 'article': return articleProperties(properties, ctx);
    case 'hero': return heroProperties(properties, ctx);
    case 'album': return albumProperties(properties, ctx);
    case 'map': return mapProperties(properties);
    case 'iframe': return iframeProperties(properties);
  }
}

function guestSection(key: string, stored: Data, tenantId: string, clean: GuestHtmlCleaner, appUrl: string): GuestPageSection | undefined {
  const data = withoutImageMap(stored);
  const type = GUEST_PAGE_SECTION_TYPES.find((t) => t === data['type']);
  // a section of a travel journal has its own gate, the publishing of its footprint
  if (!type || !isLive(data, tenantId) || !GUEST_ROLES.includes(data['roleNeeded']) || data['journalKey']) return undefined;
  const tenants = strings(data['tenants']);
  const ctx: Context = { tenants, html: (v) => (typeof v === 'string' ? clean(v, tenants) : undefined), link: (v) => guestLink(v, appUrl) };
  const raw = isObject(data['properties']) ? data['properties'] : {};
  const properties = propertiesOf(type, raw, ctx);
  if (!properties) return undefined;
  const content = isObject(data['content']) ? data['content'] : {};
  // drawn for an article without blocks only
  const htmlContent = type === 'article' && !Array.isArray(raw['blocks']) && content['htmlContent'] ? String(ctx.html(content['htmlContent']) ?? '') : '';
  return {
    key, type,
    title: String(text(data['title']) ?? ''), subTitle: String(text(data['subTitle']) ?? ''), intro: String(text(data['intro']) ?? ''),
    introPosition: data['introPosition'] === 'above' ? 'above' : 'below',
    color: (textOrNum(data['color']) ?? '') as string | number, colSize: String(text(data['colSize']) ?? ''),
    content: { htmlContent, ...fields(content, { colSize: num, position: num }) }, properties,
  };
}

/** The section as `guestPageSections` would send it, but without its html (none is cleaned) and so without the blocks of text. */
export const guestSectionOutline = (data: Data, tenantId: string, appUrl = ''): GuestPageSection | undefined => guestSection('', data, tenantId, () => '', appUrl);

/** The first picture of a value that the readers have built; an embedded one (`data:`) is too big for a list. */
function firstPicture(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.reduce<string | undefined>((found, item) => found ?? firstPicture(item), undefined);
  if (!isObject(value)) return undefined;
  const url = value['url'];
  if (value['type'] === 0 && typeof url === 'string') return /^data:/i.test(url) ? undefined : url;
  return firstPicture(Object.values(value));
}

/** The picture of a page's card: its banner, else the first one in `sections`; undefined = none. */
export function guestPageImage(page: Data, sections: GuestPageSection[]): string | undefined {
  const banner = word(page['bannerUrl']) ? guestImageUrl(page['bannerUrl'], strings(page['tenants'])) : undefined;
  const url = banner && !/^data:/i.test(banner) ? banner : sections.reduce<string | undefined>((found, { properties }) => found ?? firstPicture(properties['hero']) ?? firstPicture(properties), undefined);
  // a card is smaller than a page
  return url?.startsWith(`https://${IMGIX_HOST}/`) ? url.replace(/([?&]w=)1600$/, '$1800') : url;
}

/** The keys of the pages that the pictures of the albums lead to, each once. */
export function albumPageKeys(sections: GuestPageSection[]): string[] {
  const images = sections.filter((s) => s.type === 'album').flatMap((s) => s.properties['images'] as Data[]);
  return [...new Set(images.flatMap((i) => guestPageKey(String(i['actionUrl'])) ?? []))];
}

/** The keys of a page's sections, in order, each once. */
export const sectionKeysOf = (page: Data): string[] => [...new Set(strings(page['sections']))];

/**
 * The sections of a page that a guest may see, in the page's order. `clean` runs on every html that is sent; `appUrl` is
 * the address of the app (`guestLink`).
 */
export function guestPageSections(page: Data, sections: { id: string; data: Data }[], tenantId: string, clean: GuestHtmlCleaner, appUrl = ''): GuestPageSection[] {
  const byKey = new Map(sections.map((s) => [s.id, s.data]));
  return sectionKeysOf(page).flatMap((key) => {
    const data = byKey.get(key);
    const section = data && guestSection(key, data, tenantId, clean, appUrl);
    return section ? [section] : [];
  });
}
