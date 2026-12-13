import { describe, expect, it } from 'vitest';
import { applyArchiveBanner, ARCHIVE_BANNER_TEXT } from './archive-banner';

const page = (lang = 'de') => ({ path: 'index.html', content: `<!doctype html><html lang="${lang}"><head><title>x</title></head><body class="a"><main>hi</main></body></html>` });

describe('applyArchiveBanner', () => {
  it('injects the banner right after <body …>', () => {
    const [f] = applyArchiveBanner([page()]);
    expect(f.content).toContain(`<body class="a"><div data-okr-archived role="status"`);
    expect(f.content).toContain(ARCHIVE_BANNER_TEXT.de);
  });

  it('adds <meta name="robots" content="noindex"> inside <head>', () => {
    const [f] = applyArchiveBanner([page()]);
    expect(f.content).toMatch(/<head><meta name="robots" content="noindex"><title>/);
  });

  it('uses the en text for <html lang="en">', () => {
    const [f] = applyArchiveBanner([page('en')]);
    expect(f.content).toContain(ARCHIVE_BANNER_TEXT.en);
    expect(f.content).not.toContain(ARCHIVE_BANNER_TEXT.de);
  });

  it('falls back to de for an unknown language', () => {
    const [f] = applyArchiveBanner([page('pt')]);
    expect(f.content).toContain(ARCHIVE_BANNER_TEXT.de);
  });

  it('leaves sitemap.xml and robots.txt untouched', () => {
    const files = [{ path: 'sitemap.xml', content: '<urlset/>' }, { path: 'robots.txt', content: 'User-agent: *' }];
    expect(applyArchiveBanner(files)).toEqual(files);
  });

  it('is idempotent (a second call adds nothing)', () => {
    const once = applyArchiveBanner([page()]);
    expect(applyArchiveBanner(once)).toEqual(once);
  });
});
