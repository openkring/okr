import type { RenderedFile } from './render-site';

export type ArchiveBannerLang = 'de' | 'en' | 'fr' | 'es' | 'it';

export const ARCHIVE_BANNER_TEXT: Record<ArchiveBannerLang, string> = {
  de: 'Diese Website ist archiviert und wird nicht mehr aktualisiert.',
  en: 'This website is archived and is no longer updated.',
  fr: 'Ce site web est archivé et n’est plus mis à jour.',
  es: 'Este sitio web está archivado y ya no se actualiza.',
  it: 'Questo sito web è archiviato e non viene più aggiornato.',
};

const MARKER = 'data-okr-archived';
const NOINDEX = '<meta name="robots" content="noindex">';
const STYLE = 'margin:0;padding:12px 16px;background:#fff3cd;color:#664d03;border-bottom:1px solid #ffe69c;font:16px/1.4 system-ui,sans-serif;text-align:center';

function langOf(html: string): ArchiveBannerLang {
  const code = /<html\b[^>]*\blang\s*=\s*["']?([a-zA-Z]{2})/i.exec(html)?.[1]?.toLowerCase();
  return code && code in ARCHIVE_BANNER_TEXT ? (code as ArchiveBannerLang) : 'de';
}

function bannerOf(html: string): string {
  return `<div ${MARKER} role="status" style="${STYLE}">${ARCHIVE_BANNER_TEXT[langOf(html)]}</div>`;
}

function withBanner(html: string): string {
  if (html.includes(MARKER)) return html;
  let out = html;
  const robots = /<meta\b[^>]*\bname\s*=\s*["']robots["'][^>]*>/i;
  if (robots.test(out)) out = out.replace(robots, NOINDEX);
  else out = out.replace(/<head\b[^>]*>/i, (m) => `${m}${NOINDEX}`);
  return out.replace(/<body\b[^>]*>/i, (m) => `${m}${bannerOf(html)}`);
}

/** Published archived site: banner after `<body>` and noindex in `<head>` of every html file. Idempotent. */
export function applyArchiveBanner(files: RenderedFile[]): RenderedFile[] {
  return files.map((f) => (f.path.endsWith('.html') ? { ...f, content: withBanner(f.content) } : f));
}
