import { describe, expect, it } from 'vitest';
import { appLinkOrigins, getDeepLinkPath, isOwnStorageUrl, getSafeEmbedUrl, getSafeFrameUrl, getSafeLinkUrl, getSafeReturnUrl, isSafeLinkTarget, stripReturnUrlSecrets, isWebOrigin, publicAppOrigin, publicWebsiteOrigin, resolveAppOrigin } from './url.util';

describe('url.util', () => {
  describe('isSafeLinkTarget', () => {
    it.each([
      'https://example.com/a?b=1#c', 'http://example.com', 'HTTPS://EXAMPLE.COM', 'mailto:a@b.ch', 'tel:+41441234567', '  https://example.com  ', 'https://example.com\n',
      '', '   ', undefined, null, '/page', 'page.html', '#anchor', '?q=1', 'www.example.com/x', 'a/b:c', '//example.com', 'tenant/scs/a b.pdf', 'Bücher und ä',
    ])('accepts %j', (url) => {
      expect(isSafeLinkTarget(url)).toBe(true);
    });

    it.each([
      'javascript:alert(1)', 'JavaScript:alert(1)', '  javascript:alert(1)', 'javascript://example.com/%0aalert(1)', 'javascript:1/alert(1)',
      'java\nscript:alert(1)', 'java\tscript:alert(1)', '\u0000javascript:alert(1)', '\u0001javascript:alert(1)', 'javascript\r:alert(1)', '\u00a0javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'blob:https://example.com/x', 'capacitor://localhost/x', 'intent://x', 'ftp://example.com',
      'https:\\\\example.com', '\\\\example.com', '/\\example.com', 'https://example.com/\u007f', 5, {}, ['javascript:alert(1)'], true,
    ])('rejects %j', (url) => {
      expect(isSafeLinkTarget(url)).toBe(false);
    });
  });

  describe('getSafeLinkUrl', () => {
    it('accepts http and https URLs', () => {
      expect(getSafeLinkUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
      expect(getSafeLinkUrl('http://example.com')).toBe('http://example.com/');
    });

    it('reads a bare host as https', () => {
      expect(getSafeLinkUrl('www.example.com/x')).toBe('https://www.example.com/x');
      expect(getSafeLinkUrl('  example.com  ')).toBe('https://example.com/');
    });

    it('rejects javascript:, data: and other schemes', () => {
      expect(getSafeLinkUrl('javascript:alert(1)')).toBeNull();
      expect(getSafeLinkUrl('JavaScript:alert(1)')).toBeNull();
      expect(getSafeLinkUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
      expect(getSafeLinkUrl('mailto:a@b.ch')).toBeNull();
    });

    it('rejects empty values', () => {
      expect(getSafeLinkUrl('')).toBeNull();
      expect(getSafeLinkUrl('   ')).toBeNull();
      expect(getSafeLinkUrl(undefined)).toBeNull();
      expect(getSafeLinkUrl(null)).toBeNull();
    });
  });

  describe('getSafeFrameUrl', () => {
    it('accepts a page the app ships itself', () => {
      expect(getSafeFrameUrl('/assets/embed/antarktis-schiffe.html')).toBe('/assets/embed/antarktis-schiffe.html');
      expect(getSafeEmbedUrl('/assets/embed/antarktis-schiffe.html')).toBeNull();
    });

    it('accepts pages on the embed allowlist and no others', () => {
      expect(getSafeFrameUrl('https://www.youtube.com/embed/x')).toBe('https://www.youtube.com/embed/x');
      expect(getSafeFrameUrl('https://evil.com/embed')).toBeNull();
      expect(getSafeFrameUrl(undefined)).toBeNull();
    });

    it('rejects every other path of the app', () => {
      for (const url of ['/', '/private/home', '/assets/embed/../../index.html', '/assets/embed/x.html?a=1', '/assets/embed/x.html#a', '/assets/embed/x.js',
        '//evil.com/assets/embed/x.html', '/assets/embed//evil.html', '/assets/embed/x.html\n', 'https://evil.com/assets/embed/x.html', 'javascript:/assets/embed/x.html']) {
        expect(getSafeFrameUrl(url)).toBeNull();
      }
    });
  });

  describe('getSafeEmbedUrl', () => {
    it('accepts https URLs on allowlisted hosts', () => {
      expect(getSafeEmbedUrl('https://www.youtube.com/embed/dQw4w9WgXcQ'))
        .toBe('https://www.youtube.com/embed/dQw4w9WgXcQ');
      expect(getSafeEmbedUrl('https://player.vimeo.com/video/12345'))
        .toBe('https://player.vimeo.com/video/12345');
      expect(getSafeEmbedUrl('https://www.openstreetmap.org/export/embed.html'))
        .toBe('https://www.openstreetmap.org/export/embed.html');
      expect(getSafeEmbedUrl('https://hlkf.panomax.com/hanseatic-inspiration?shipMap=1&cu=de-DE'))
        .toBe('https://hlkf.panomax.com/hanseatic-inspiration?shipMap=1&cu=de-DE');
      expect(getSafeEmbedUrl('https://experience.arcgis.com/experience/c87cf5f7f5ed42649e14dc11747050fe'))
        .toBe('https://experience.arcgis.com/experience/c87cf5f7f5ed42649e14dc11747050fe');
    });

    it('preserves query parameters', () => {
      expect(getSafeEmbedUrl('https://www.youtube.com/embed/abc?autoplay=1'))
        .toBe('https://www.youtube.com/embed/abc?autoplay=1');
    });

    it('rejects javascript: and data: URLs', () => {
      expect(getSafeEmbedUrl('javascript:alert(1)')).toBeNull();
      expect(getSafeEmbedUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    });

    it('rejects http: (non-TLS) URLs', () => {
      expect(getSafeEmbedUrl('http://www.youtube.com/embed/abc')).toBeNull();
    });

    it('rejects hosts that are not on the allowlist', () => {
      expect(getSafeEmbedUrl('https://evil.com/embed')).toBeNull();
      // look-alike host must not pass
      expect(getSafeEmbedUrl('https://youtube.com.evil.com/embed')).toBeNull();
    });

    it('returns null for empty / malformed input', () => {
      expect(getSafeEmbedUrl('')).toBeNull();
      expect(getSafeEmbedUrl(undefined)).toBeNull();
      expect(getSafeEmbedUrl('not a url')).toBeNull();
    });

    it('honors a custom host allowlist', () => {
      expect(getSafeEmbedUrl('https://maps.example.com/x', ['maps.example.com']))
        .toBe('https://maps.example.com/x');
      expect(getSafeEmbedUrl('https://www.youtube.com/embed/x', ['maps.example.com']))
        .toBeNull();
    });
  });

  describe('getDeepLinkPath', () => {
    it('returns the in-app path of an https universal link', () => {
      expect(getDeepLinkPath('https://seeclub.org/album/xyz')).toBe('/album/xyz');
    });

    it('keeps query string and fragment', () => {
      expect(getDeepLinkPath('https://seeclub.org/album/xyz?page=2#top')).toBe('/album/xyz?page=2#top');
    });

    it('ignores the host, so a foreign origin cannot redirect the app', () => {
      expect(getDeepLinkPath('https://evil.com/album/xyz')).toBe('/album/xyz');
    });

    it('resolves a custom-scheme link', () => {
      expect(getDeepLinkPath('org.bkaiser.scs://album/xyz')).toBe('/album/xyz');
      expect(getDeepLinkPath('org.bkaiser.scs:///album/xyz')).toBe('/album/xyz');
    });

    it('rejects http, protocol-relative and non-URL input', () => {
      expect(getDeepLinkPath('http://seeclub.org/album/xyz')).toBeNull();
      expect(getDeepLinkPath('https://seeclub.org//evil.com')).toBeNull();
      expect(getDeepLinkPath('not a url')).toBeNull();
      expect(getDeepLinkPath('')).toBeNull();
      expect(getDeepLinkPath(undefined)).toBeNull();
    });

    it('rejects the bare root, which carries no destination', () => {
      expect(getDeepLinkPath('https://seeclub.org/')).toBeNull();
      expect(getDeepLinkPath('org.bkaiser.scs://')).toBeNull();
    });

    it('rejects the excluded hosting prefixes', () => {
      expect(getDeepLinkPath('https://seeclub.org/web/news')).toBeNull();
      expect(getDeepLinkPath('https://seeclub.org/__/auth/action?mode=resetPassword')).toBeNull();
      expect(getDeepLinkPath('https://seeclub.org/.well-known/apple-app-site-association')).toBeNull();
    });
  });

  describe('stripReturnUrlSecrets', () => {
    it('keeps a plain route unchanged', () => {
      expect(stripReturnUrlSecrets('/private/external-docs')).toBe('/private/external-docs');
      expect(stripReturnUrlSecrets('/album/x?view=grid')).toBe('/album/x?view=grid');
    });
    it('drops the fragment', () => {
      expect(stripReturnUrlSecrets('/private/external-docs?connected=1#grant=abc')).toBe('/private/external-docs?connected=1');
      expect(stripReturnUrlSecrets('/page#section')).toBe('/page');
    });
    it('drops a grant query parameter and keeps the others', () => {
      expect(stripReturnUrlSecrets('/private/external-docs?grant=abc')).toBe('/private/external-docs');
      expect(stripReturnUrlSecrets('/x?a=1&grant=abc&b=2')).toBe('/x?a=1&b=2');
      expect(stripReturnUrlSecrets('/x?grant=abc&b=2#grant=z')).toBe('/x?b=2');
    });
    it('does not touch parameters that only contain the word', () => {
      expect(stripReturnUrlSecrets('/x?grants=1&mygrant=2')).toBe('/x?grants=1&mygrant=2');
    });
  });

  describe('getSafeReturnUrl', () => {
    it('accepts a relative in-app route', () => {
      expect(getSafeReturnUrl('/album/xyz')).toBe('/album/xyz');
      expect(getSafeReturnUrl('/album/xyz?page=2#top')).toBe('/album/xyz?page=2#top');
    });

    it('falls back (null) when there is no returnUrl', () => {
      expect(getSafeReturnUrl(undefined)).toBeNull();
      expect(getSafeReturnUrl(null)).toBeNull();
      expect(getSafeReturnUrl('')).toBeNull();
      expect(getSafeReturnUrl('/')).toBeNull();
    });

    // The value arrives through the address bar, so a crafted login link must not be
    // able to bounce a freshly authenticated user off-origin.
    it('rejects anything that would leave the app', () => {
      expect(getSafeReturnUrl('https://evil.com/steal')).toBeNull();
      expect(getSafeReturnUrl('//evil.com/steal')).toBeNull();
      expect(getSafeReturnUrl('/\\evil.com/steal')).toBeNull();
      expect(getSafeReturnUrl('javascript:alert(1)')).toBeNull();
      expect(getSafeReturnUrl('album/xyz')).toBeNull();
    });

    it('rejects the non-Angular hosting prefixes', () => {
      expect(getSafeReturnUrl('/web/news')).toBeNull();
      expect(getSafeReturnUrl('/__/auth/action')).toBeNull();
    });
  });
});

describe('app origin (spec 1.82: links from native builds)', () => {
  it('derives app.<apex> from either appDomain form, like the alias functions', () => {
    expect(publicAppOrigin('seeclub.org', 'scs')).toBe('https://app.seeclub.org');
    expect(publicAppOrigin('app.kring.ch', 'kring')).toBe('https://app.kring.ch');
    expect(publicAppOrigin(' https://App.P13.ch/ ', 'p13')).toBe('https://app.p13.ch');
  });
  it('falls back to the Firebase Hosting default without a domain', () => {
    expect(publicAppOrigin('', 'scs')).toBe('https://scs-app-54aef.web.app');
    expect(publicAppOrigin(undefined, 'elab')).toBe('https://elab-app-54aef.web.app');
  });
  it('treats the native Capacitor origins as not shareable', () => {
    expect(isWebOrigin('capacitor://localhost')).toBe(false);
    expect(isWebOrigin('https://localhost')).toBe(false);
    expect(isWebOrigin('')).toBe(false);
    expect(isWebOrigin(undefined)).toBe(false);
  });
  it('treats real web origins and dev serve as shareable', () => {
    expect(isWebOrigin('https://app.seeclub.org')).toBe(true);
    expect(isWebOrigin('http://localhost:4200')).toBe(true);
    expect(isWebOrigin('https://scs-app-54aef.web.app')).toBe(true);
  });
  it('resolves to the page origin on the web and to the public origin natively', () => {
    expect(resolveAppOrigin('https://app.seeclub.org', 'https://scs-app-54aef.web.app')).toBe('https://scs-app-54aef.web.app');
    expect(resolveAppOrigin('https://app.seeclub.org', 'capacitor://localhost')).toBe('https://app.seeclub.org');
    expect(resolveAppOrigin('https://app.seeclub.org', 'https://localhost')).toBe('https://app.seeclub.org');
    expect(resolveAppOrigin('https://app.seeclub.org', undefined)).toBe('https://app.seeclub.org');
  });
  it('lists the link origin first, deduplicated', () => {
    expect(appLinkOrigins('https://app.seeclub.org', 'https://app.seeclub.org')).toEqual(['https://app.seeclub.org']);
    expect(appLinkOrigins('https://app.seeclub.org', 'http://localhost:4200')).toEqual(['http://localhost:4200', 'https://app.seeclub.org']);
    expect(appLinkOrigins('https://app.seeclub.org', 'capacitor://localhost')).toEqual(['https://app.seeclub.org', 'capacitor://localhost']);
  });
});

describe('publicWebsiteOrigin', () => {
  it('serves the website on the apex of app.<apex>', () => {
    expect(publicWebsiteOrigin('app.seeclub.org', 'scs')).toBe('https://seeclub.org');
    expect(publicWebsiteOrigin('app.elab.glp-staefa.ch', 'elab')).toBe('https://elab.glp-staefa.ch');
  });
  it('accepts the apex form, a scheme and a trailing path', () => {
    expect(publicWebsiteOrigin('kring.ch', 'kring')).toBe('https://kring.ch');
    expect(publicWebsiteOrigin(' https://APP.p13.ch/ ', 'p13')).toBe('https://p13.ch');
  });
  it('maps the Hosting default app site to its website sibling', () => {
    expect(publicWebsiteOrigin('la21staefa-app-54aef.web.app', 'la21staefa')).toBe('https://la21staefa-website-54aef.web.app');
  });
  it('falls back to the tenant website site without a domain', () => {
    expect(publicWebsiteOrigin('', 'kwa')).toBe('https://kwa-website-54aef.web.app');
    expect(publicWebsiteOrigin(undefined, 'kwa')).toBe('https://kwa-website-54aef.web.app');
  });
});

describe('isOwnStorageUrl', () => {
  const bucket = 'bkaiser-org.appspot.com';

  it('accepts a download URL or a GCS URL of the own bucket', () => {
    expect(isOwnStorageUrl(`https://firebasestorage.googleapis.com/v0/b/${bucket}/o/tenant%2Fscs%2Fa.pdf?alt=media&token=x`, bucket)).toBe(true);
    expect(isOwnStorageUrl(`https://storage.googleapis.com/${bucket}/tenant/scs/a.pdf`, bucket)).toBe(true);
  });

  it('refuses another bucket, another host, http, credentials and a port', () => {
    expect(isOwnStorageUrl('https://firebasestorage.googleapis.com/v0/b/evil.appspot.com/o/a.pdf', bucket)).toBe(false);
    expect(isOwnStorageUrl(`https://storage.googleapis.com/${bucket}-evil/a.pdf`, bucket)).toBe(false);
    expect(isOwnStorageUrl(`https://evil.example/v0/b/${bucket}/o/a.pdf`, bucket)).toBe(false);
    expect(isOwnStorageUrl(`http://firebasestorage.googleapis.com/v0/b/${bucket}/o/a.pdf`, bucket)).toBe(false);
    expect(isOwnStorageUrl(`https://u:p@firebasestorage.googleapis.com/v0/b/${bucket}/o/a.pdf`, bucket)).toBe(false);
    expect(isOwnStorageUrl(`https://firebasestorage.googleapis.com:8443/v0/b/${bucket}/o/a.pdf`, bucket)).toBe(false);
  });

  it('refuses empty and malformed input', () => {
    expect(isOwnStorageUrl('', bucket)).toBe(false);
    expect(isOwnStorageUrl('not a url', bucket)).toBe(false);
    expect(isOwnStorageUrl(`https://storage.googleapis.com/${bucket}/a.pdf`, '')).toBe(false);
  });
});
