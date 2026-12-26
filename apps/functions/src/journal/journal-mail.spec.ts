import { describe, expect, it, vi } from 'vitest';

// render-email is only called through the injected render; keep its send-side imports out of the test
vi.mock('../auth/email-templates', () => ({ getAppEmailConfig: vi.fn() }));
vi.mock('../srv/sentry', () => ({ reportToSentry: vi.fn(async () => undefined) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { getAppEmailConfig } from '../auth/email-templates';
import { EmailTemplateError, renderEmail, RenderEmailRequest } from '../email/render-email';
import { bannerUrlOf, frameWith, journalLayoutKeys, journalMailFrame, withBanner } from './journal-mail';

const layoutHtml = (req: RenderEmailRequest) => `<html><td>${req.body}</td><footer>${req.layout}</footer></html>`;

describe('journal mail layout', () => {
  it('looks for the journal\'s own layout first, then the tenant\'s', () => {
    expect(journalLayoutKeys('j1', 'bkg')).toEqual(['email-layout-journal-j1_bkg', 'email-layout-journal_bkg']);
  });

  it('places the content once and keeps a $ in it literal', () => {
    expect(frameWith('<a>T</a>', 'T')?.('x $& y')).toBe('<a>x $& y</a>');
    expect(frameWith('<a>T</a><b>T</b>', 'T')).toBeUndefined();
    expect(frameWith('<a></a>', 'T')).toBeUndefined();
  });

  it('uses the journal\'s own layout when it exists', async () => {
    const render = vi.fn(async (req: RenderEmailRequest) => ({ subject: '', text: '', html: layoutHtml(req) }));
    const frame = await journalMailFrame('bkg', 'j1', render);
    expect(frame('<p>Hallo</p>')).toBe('<html><td><p>Hallo</p></td><footer>email-layout-journal-j1_bkg</footer></html>');
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('falls back to the tenant\'s journal layout, then to the bare mail', async () => {
    const tenantOnly = vi.fn(async (req: RenderEmailRequest) => {
      if (req.layout === 'email-layout-journal-j1_bkg') throw new EmailTemplateError('none', 'no-layout');
      return { subject: '', text: '', html: layoutHtml(req) };
    });
    expect((await journalMailFrame('bkg', 'j1', tenantOnly))('C')).toBe('<html><td>C</td><footer>email-layout-journal_bkg</footer></html>');

    const none = vi.fn(async () => { throw new EmailTemplateError('none', 'no-layout'); });
    expect((await journalMailFrame('bkg', 'j1', none))('<p>C</p>')).toBe('<p>C</p>');

    const broken = vi.fn(async () => { throw new Error('firestore down'); });
    expect((await journalMailFrame('bkg', 'j1', broken))('<p>C</p>')).toBe('<p>C</p>');
  });

  it('ends with the footer of its layout, filled for the tenant that sends', async () => {
    vi.mocked(getAppEmailConfig).mockImplementation(async (tenantId) => ({ appName: `App ${tenantId}`, appDomain: 'a.ch', contactEmail: '' }) as never);
    const docs: Record<string, [string, string]> = {
      'email-layout-journal_bkg': ['emailLayout', '<i>{{{content}}}</i>{{{footer}}}'],
      'footer-trip_bkg': ['footer', '<p>{{app_name}}</p>'],
    };
    const render = (req: RenderEmailRequest) => renderEmail(req, async (okey) => {
      const [kind, source] = docs[okey] ?? [];
      return source ? { doc: { kind: kind as never, tenants: ['bkg'], currentVersion: 1, footerKey: 'footer-trip_bkg' }, version: { html: source, text: source, subject: '', status: 'published' } } : {};
    });
    expect((await journalMailFrame('bkg', 'j1', render))('C')).toBe('<i>C</i><section style="overflow:hidden"><p>App bkg</p></section>');
  });

  it('frames in the email template the author chose (1.234)', async () => {
    const render = vi.fn(async (req: RenderEmailRequest) => ({ subject: '', text: '', html: layoutHtml(req) }));
    const frame = await journalMailFrame('bkg', 'j1', render, undefined, 'standard');
    expect(frame('C')).toBe('<html><td>C</td><footer>standard</footer></html>');
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('falls back to the journal layout when the chosen template cannot be used', async () => {
    const render = vi.fn(async (req: RenderEmailRequest) => {
      if (req.layout === 'email-layout-x_other') throw new EmailTemplateError('none', 'no-layout');
      return { subject: '', text: '', html: layoutHtml(req) };
    });
    expect((await journalMailFrame('bkg', 'j1', render, undefined, 'email-layout-x_other'))('C'))
      .toBe('<html><td>C</td><footer>email-layout-journal-j1_bkg</footer></html>');
  });

  describe('notice banner', () => {
    const OLD = 'https://img.example/banner.jpg?w=1200&amp;h=406';
    const layout = `<td class="journal-banner" background="${OLD}" bgcolor="#dbe6ef" style="background-image:url('${OLD}');"><v:fill src="${OLD}" /></td>`;
    const NEW = 'https://p.imgix.net/j/1.jpg?w=1200&h=406&fit=crop&auto=format&s=abc';

    it('finds the banner of the journal layout', () => {
      expect(bannerUrlOf(layout)).toBe(OLD);
      expect(bannerUrlOf('<td class="other" background="x">')).toBeUndefined();
    });

    it('replaces every use of the old banner, ampersands escaped', () => {
      const out = withBanner(layout, NEW);
      expect(out).not.toContain(OLD);
      expect(out.split('https://p.imgix.net/j/1.jpg?w=1200&amp;h=406&amp;fit=crop&amp;auto=format&amp;s=abc')).toHaveLength(4);
    });

    it('keeps the layout without a banner choice or without a banner cell', () => {
      expect(withBanner(layout, undefined)).toBe(layout);
      expect(withBanner('<p>plain</p>', NEW)).toBe('<p>plain</p>');
    });

    it('cannot break out of the attribute or the CSS url', () => {
      expect(withBanner(layout, 'https://x/a.jpg" onload="y')).not.toContain('" onload');
      expect(withBanner(layout, "https://x/a.jpg') ; x:url('y")).not.toContain("x:url('");
    });

    it('frames the content in the layout with the chosen banner', async () => {
      const render = vi.fn(async (req: RenderEmailRequest) => ({ subject: '', text: '', html: `${layout}<div>${req.body}</div>` }));
      const frame = await journalMailFrame('bkg', 'j1', render, NEW);
      expect(frame('<p>Hallo</p>')).toContain('<div><p>Hallo</p></div>');
      expect(frame('<p>Hallo</p>')).not.toContain(OLD);
    });
  });
});
