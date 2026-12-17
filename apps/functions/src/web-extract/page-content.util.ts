import { parseDocument } from 'htmlparser2';

export interface PageLink { url: string; text: string }
export interface PageImage { url: string; alt: string }
export interface PageContent {
  url: string;
  text: string;
  /** `<title>` of the page; '' when absent */
  title: string;
  /** meta description; '' when absent */
  description: string;
  /** the raw structured-data blocks, each cut at 10,000 characters, so a block can still be read on its own */
  jsonLd: string[];
  links: PageLink[];
  images: PageImage[];
}

type DomNode = ReturnType<typeof parseDocument>['children'][number];

const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'head']);
const BLOCKS = new Set(['p', 'div', 'br', 'li', 'ul', 'ol', 'tr', 'table', 'section', 'article', 'header', 'footer', 'main', 'aside',
  'address', 'figure', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dt', 'dd', 'dl', 'hr', 'nav']);
const MAX_TEXT = 60_000;
const MAX_JSON_LD = 10_000;
const MAX_LINK_TEXT = 200;
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 500;
const MAX_JSON_LD_BLOCKS = 20;

/** Words in a path or link text that lead to a page about the organisation or its people (de, fr, it, en). */
const PAGE_WORDS: [RegExp, number][] = [
  [/vorstand|comite|comitato|board|committee/, 6],
  [/team|equipe|squadra|personen|people|mitarbeit|collaborat|staff/, 5],
  [/kontakt|contact|contatt/, 5],
  [/impressum|mentions-?\s?legales|imprint|legal-?\s?notice/, 4],
  [/uber-?\s?uns|ueber-?\s?uns|about|a-?\s?propos|qui-?\s?sommes|chi-?\s?siamo|portrait/, 4],
  [/organi[sz]ation|organisazione|organizzazione|verein|association|associazione/, 3],
  [/geschichte|histoire|storia|history|chronik/, 2],
];

/** A document cannot be read as a page. */
const FILE_PATH = /\.(pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|webp|gif|svg|mp[34]|ics|xml)$/i;

function fold(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function resolveUrl(raw: string | undefined, base: string): URL | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw.trim(), base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
}

function decode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** The text inside an element, up to `max` characters. Without recursion, for the same reason as in toPageContent. */
function textOf(element: DomNode, max: number): string {
  let text = '';
  const stack: DomNode[] = [element];
  // links inside links would otherwise walk the same markup again and again
  for (let visited = 0; stack.length > 0 && text.length < max && visited < 500; visited++) {
    const node = stack.pop() as DomNode;
    if (node.type === 'text') text += (node as unknown as { data: string }).data.replace(/\s+/g, ' ');
    else if ('children' in node) for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
  }
  return text.trim().slice(0, max);
}

/**
 * A block that parses is written compactly, so that `Z\u00fcrich` stands as `Zürich` and the page text can be compared with
 * what is read from the block. One that does not parse (or is too deep to write again) stays as it is.
 */
function compactJson(block: string): string {
  try {
    return JSON.stringify(JSON.parse(block)) ?? block;
  } catch {
    return block;
  }
}

/** Reduces a page to what the extraction needs (spec 1.230 §4 step 4). Links and images are written into the text. */
export function toPageContent(html: string, url: string): PageContent {
  const links: PageLink[] = [];
  const images: PageImage[] = [];
  const imageUrls = new Set<string>();
  const jsonLd: string[] = [];
  let title = '';
  let description = '';
  let socialDescription = '';
  const out: string[] = [];

  const addImage = (raw: string | undefined, alt: string): void => {
    const src = resolveUrl(raw, url);
    if (!src || imageUrls.has(src.href)) return;
    imageUrls.add(src.href);
    images.push({ url: src.href, alt });
    out.push(`\n[image: ${src.href} | ${alt}]\n`);
  };

  // an explicit stack: foreign markup may be nested deeper than the call stack allows
  const stack: (DomNode | string)[] = [...parseDocument(html).children].reverse();
  while (stack.length > 0) {
    const node = stack.pop() as DomNode | string;
    if (typeof node === 'string') { out.push(node); continue; }
    if (node.type === 'text') { out.push((node as unknown as { data: string }).data.replace(/\s+/g, ' ')); continue; }
    if (!('children' in node)) continue;
    const tag = 'name' in node ? String(node.name).toLowerCase() : '';
    const attribs = ('attribs' in node ? node.attribs : {}) as Record<string, string>;

    if (tag === 'script' && (attribs['type'] ?? '').toLowerCase().includes('ld+json')) {
      const block = textOf(node, MAX_JSON_LD);
      if (block && jsonLd.length < MAX_JSON_LD_BLOCKS) jsonLd.push(block);
      continue;
    }
    if (tag === 'head') { // the head is not text, but it names the title, the preview image and structured data
      stack.push(...[...node.children].filter((c) => 'name' in c && ['title', 'meta', 'link', 'script'].includes(String(c.name).toLowerCase())).reverse());
      continue;
    }
    if (SKIPPED.has(tag)) continue; // so a title inside an svg never gets here
    if (tag === 'title' && !title) title = textOf(node, MAX_TITLE);
    if (tag === 'meta') {
      const name = (attribs['property'] ?? attribs['name'] ?? '').toLowerCase();
      if (name === 'og:image') addImage(attribs['content'], 'og:image');
      else if (name === 'description') {
        out.push(`${attribs['content'] ?? ''}\n`);
        description ||= (attribs['content'] ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION);
      } else if (name === 'og:description') socialDescription ||= (attribs['content'] ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION);
      continue;
    }
    if (tag === 'link') {
      if ((attribs['rel'] ?? '').toLowerCase().includes('apple-touch-icon')) addImage(attribs['href'], 'site icon');
      continue;
    }
    if (tag === 'img') { addImage(attribs['src'] || attribs['data-src'], (attribs['alt'] ?? '').trim()); continue; }

    const after: string[] = [];
    if (tag === 'a') {
      const href = (attribs['href'] ?? '').trim();
      if (/^(mailto|tel):/i.test(href)) after.push(` [${decode(href.replace(/\?.*$/, ''))}] `);
      else {
        const target = resolveUrl(href, url);
        if (target) {
          links.push({ url: target.href, text: textOf(node, MAX_LINK_TEXT) });
          if (target.hostname !== new URL(url).hostname) after.push(` [link: ${target.href}] `);
        }
      }
    }
    if (BLOCKS.has(tag) || tag === 'title') { out.push('\n'); after.push('\n'); }
    if (tag === 'td' || tag === 'th') after.push(' | ');
    stack.push(...after.reverse(), ...[...node.children].reverse());
  }

  const text = out.join('').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim().slice(0, MAX_TEXT);
  const data = jsonLd.map(compactJson).join('\n').slice(0, MAX_JSON_LD);
  return { url, text: data ? `${text}\n[json-ld]\n${data}` : text, title, description: description || socialDescription, jsonLd, links, images };
}

const bareHost = (hostname: string): string => hostname.toLowerCase().replace(/^www\./, '');
const pageId = (url: URL): string => `${bareHost(url.hostname)}${url.pathname.replace(/\/$/, '')}${url.search}`;

/** The pages of the same host that most likely name people, contacts or history, best first. */
export function pickExtraPages(page: PageContent, max: number): string[] {
  const base = new URL(page.url);
  const best = new Map<string, { url: string; score: number }>();
  for (const link of page.links) {
    const url = new URL(link.url);
    url.hash = '';
    const id = pageId(url);
    if (bareHost(url.hostname) !== bareHost(base.hostname) || id === pageId(base) || FILE_PATH.test(url.pathname)) continue;
    const haystack = fold(`${decode(url.pathname)} ${link.text.slice(0, 100)}`);
    const score = PAGE_WORDS.reduce((sum, [word, weight]) => (word.test(haystack) ? sum + weight : sum), 0);
    if (score > (best.get(id)?.score ?? 0)) best.set(id, { url: url.href, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, max).map((p) => p.url);
}
