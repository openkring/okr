import type { ReviewPageKind } from './website-review.model';

export interface ExtractedLinks {
  pages: string[];
  assets: string[];
  external: string[];
}

const SKIPPED_SCHEME = /^(?:mailto|tel|javascript|data|sms|blob|about):/i;
const ASSET_EXTENSION = /\.(?:css|js|mjs|map|json|xml|txt|ico|png|jpe?g|gif|webp|avif|svg|bmp|woff2?|ttf|otf|eot|mp3|mp4|webm|ogg|wav|pdf|zip|docx?|xlsx?|pptx?|ics)$/i;
const ATTRIBUTE = /(?<![\w-])(href|src|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

function decodeEntities(value: string): string {
  return value.replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
}

function resolveUrl(raw: string, pageUrl: string): string | null {
  const value = decodeEntities(raw).trim();
  if (value === '' || value.startsWith('#') || SKIPPED_SCHEME.test(value)) return null;
  try {
    const url = new URL(value, pageUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function srcsetUrls(srcset: string): string[] {
  return srcset
    .split(/,\s+|(?<=\s\d+[wx]),/) // a comma inside a URL (imgix `auto=format,compress`) is not a separator
    .map((candidate) => candidate.trim().split(/\s+/)[0])
    .filter((candidate) => candidate !== '');
}

export function extractLinks(html: string, pageUrl: string): ExtractedLinks {
  const pages = new Set<string>();
  const assets = new Set<string>();
  const external = new Set<string>();
  const host = new URL(pageUrl).host;

  for (const match of html.matchAll(ATTRIBUTE)) {
    const attr = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    const candidates = attr === 'srcset' ? srcsetUrls(decodeEntities(value)) : [value];
    for (const candidate of candidates) {
      const resolved = resolveUrl(candidate, pageUrl);
      if (resolved === null) continue;
      const url = new URL(resolved);
      if (url.host !== host) external.add(resolved);
      else if (attr !== 'href' || ASSET_EXTENSION.test(url.pathname)) assets.add(resolved);
      else pages.add(resolved);
    }
  }
  return { pages: [...pages], assets: [...assets], external: [...external] };
}

const PATH_PATTERNS: Record<Exclude<ReviewPageKind, 'styleguide'>, RegExp> = {
  impressum: /^\/(?:[a-z]{2}\/)?(?:impressum|imprint)(?:\.html|\/)?$/i,
  privacy: /^\/(?:[a-z]{2}\/)?(?:datenschutz|privacy)(?:\.html|\/)?$/i,
  terms: /^\/(?:[a-z]{2}\/)?(?:agb|nutzungsbedingungen|terms)(?:\.html|\/)?$/i,
};

const TEXT_PATTERNS: Record<Exclude<ReviewPageKind, 'styleguide'>, RegExp> = {
  impressum: /^(?:impressum|imprint)$/i,
  privacy: /^(?:datenschutz|privacy)$/i,
  terms: /^(?:agb|nutzungsbedingungen|terms)$/i,
};

const KINDS = ['impressum', 'privacy', 'terms'] as const;
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

/** Same site: case-insensitive host, with the apex and its `www.` twin counted as one (as the link check does). */
const bareHost = (h: string): string => h.toLowerCase().replace(/^www\./, '');

export function findReviewPages(html: string, pageUrl: string): Record<ReviewPageKind, string | null> {
  const host = bareHost(new URL(pageUrl).host);
  const anchors: { url: URL; text: string }[] = [];
  for (const match of html.matchAll(ANCHOR)) {
    const href = HREF.exec(match[1]);
    if (!href) continue;
    const resolved = resolveUrl(href[1] ?? href[2] ?? href[3] ?? '', pageUrl);
    if (resolved === null) continue;
    const url = new URL(resolved);
    if (bareHost(url.host) !== host) continue;
    anchors.push({ url, text: decodeEntities(match[2].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim() });
  }

  const result: Record<ReviewPageKind, string | null> = { impressum: null, privacy: null, terms: null, styleguide: null };
  for (const kind of KINDS) {
    const byPath = anchors.find((a) => PATH_PATTERNS[kind].test(a.url.pathname));
    const found = byPath ?? anchors.find((a) => TEXT_PATTERNS[kind].test(a.text));
    result[kind] = found ? found.url.href : null;
  }
  return result;
}
