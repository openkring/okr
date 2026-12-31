import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

// render-email is only called through the injected render; keep its send-side imports out of the test
vi.mock('../auth/email-templates', () => ({ getAppEmailConfig: vi.fn() }));
vi.mock('../srv/sentry', () => ({ reportToSentry: vi.fn(async () => undefined) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { getAppEmailConfig } from '../auth/email-templates';
import { EmailTemplateError, renderEmail, RenderEmailRequest } from '../email/render-email';
import { bannerUrlOf, frameWith, journalLayoutKeys, journalMailFrame, journalMailSender, withBanner } from './journal-mail';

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

/** The journal layout as it was seeded before its last row became a footer template. */
const OLD_HTML = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <!--[if gte mso 9]>
  <xml>
    <o:OfficeDocumentSettings>
      <o:AllowPNG/>
      <o:PixelsPerInch>96</o:PixelsPerInch>
    </o:OfficeDocumentSettings>
  </xml>
  <![endif]-->
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="x-apple-disable-message-reformatting">
  <title>%%JOURNAL_TITLE%%</title>

  <style type="text/css">
    body { margin:0; padding:0; -webkit-text-size-adjust:100%; background-color:#eef3f8; }
    table, td, tr { border-collapse:collapse; vertical-align:top; }
    p { margin:0 0 12px 0; }
    a[x-apple-data-detectors=true] { color:inherit !important; text-decoration:none !important; }
    @media only screen and (max-width: {{mail_breakpoint}}px) {
      .journal-banner { height:150px !important; }
      .journal-title { font-size:24px !important; }
      .journal-avatar { width:44px !important; height:44px !important; }
    }
  </style>
</head>

<body style="margin:0;padding:0;background-color:#eef3f8;">

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#eef3f8;">
    <tr>
      <td align="center" style="padding:24px 0;">
        <table role="presentation" width="{{mail_width}}" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:{{mail_width}}px;background:#ffffff;">

          <!-- Banner: the trip photo, the two writers' round photos and the title top left -->
          <tr>
            <td class="journal-banner" background="%%JOURNAL_BANNER_URL%%" bgcolor="#dbe6ef" height="203" valign="top"
                style="background-image:url('%%JOURNAL_BANNER_URL%%');background-size:cover;background-position:center;background-color:#dbe6ef;height:203px;">
              <!--[if gte mso 9]>
              <v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:{{mail_width}}px;height:203px;">
                <v:fill type="frame" src="%%JOURNAL_BANNER_URL%%" color="#dbe6ef" />
                <v:textbox inset="0,0,0,0">
              <![endif]-->
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding:18px 0 0 20px;">
                    <img class="journal-avatar" src="%%JOURNAL_AVATAR1_URL%%" alt="%%JOURNAL_AVATAR1_ALT%%" width="56" height="56"
                         style="display:block;width:56px;height:56px;border-radius:50%;border:2px solid #ffffff;">
                  </td>
                  <td style="padding:18px 0 0 8px;">
                    <img class="journal-avatar" src="%%JOURNAL_AVATAR2_URL%%" alt="%%JOURNAL_AVATAR2_ALT%%" width="56" height="56"
                         style="display:block;width:56px;height:56px;border-radius:50%;border:2px solid #ffffff;">
                  </td>
                  <td class="journal-title" style="padding:30px 0 0 14px;font-family:Helvetica,Arial,sans-serif;font-size:30px;line-height:34px;font-weight:bold;color:#0b2d5b;white-space:nowrap;">
                    %%JOURNAL_TITLE%%
                  </td>
                </tr>
              </table>
              <!--[if gte mso 9]></v:textbox></v:rect><![endif]-->
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding:30px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;">
              {{{content}}}
            </td>
          </tr>

          <!-- Footer: the mascot bottom left, the trip's mail address -->
          <tr>
            <td style="padding:0 30px 20px 20px;border-top:1px solid #e3eaf1;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="40" valign="bottom" style="padding-top:12px;vertical-align:bottom;">
                    <img src="%%JOURNAL_MASCOT_URL%%" alt="" width="34" height="53" style="display:block;width:34px;height:auto;border:0;">
                  </td>
                  <td valign="bottom" style="vertical-align:bottom;padding:0 0 6px 10px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#5b6b7c;">
                    <a href="mailto:%%JOURNAL_EMAIL%%" style="color:#0b2d5b;text-decoration:none;">%%JOURNAL_EMAIL%%</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;
const OLD_TEXT = `%%JOURNAL_TITLE%%

{{{content}}}

--
%%JOURNAL_EMAIL%%
`;

describe('the seeded journal layout with its footer template', () => {
  const VALUES: Record<string, string> = {
    JOURNAL_TITLE: 'Polarfahrt 2030',
    JOURNAL_BANNER_URL: 'https://img.example.test/banner.jpg?w=1200&h=406',
    JOURNAL_AVATAR1_URL: 'https://img.example.test/a1.jpeg',
    JOURNAL_AVATAR1_ALT: 'Anna',
    JOURNAL_AVATAR2_URL: 'https://img.example.test/a2.jpeg',
    JOURNAL_AVATAR2_ALT: 'Ben',
    JOURNAL_MASCOT_URL: 'https://img.example.test/mascot.png?w=68&auto=format',
    JOURNAL_EMAIL: 'reise@acme.example',
  };
  const fill = (source: string) => source.replace(/%%([A-Z0-9_]+)%%/g, (_match, name: string) => VALUES[name]);
  const seed = (name: string) => readFileSync(join(__dirname, '../../../../scripts/email-templates', name), 'utf8');

  async function send(html: string, text: string, footer?: { html: string; text: string }) {
    vi.mocked(getAppEmailConfig).mockResolvedValue({ appName: 'App', appDomain: 'a.ch', contactEmail: '' } as never);
    const docs: Record<string, [string, string, string]> = { 'email-layout-journal_bkg': ['emailLayout', fill(html), fill(text)] };
    if (footer) docs['footer-journal-j1_bkg'] = ['footer', fill(footer.html), fill(footer.text)];
    return renderEmail({ tenantId: 'bkg', layout: 'email-layout-journal_bkg', body: '<p>Hallo <b>du</b></p>' }, async (okey) => {
      const [kind, h, t] = docs[okey] ?? [];
      if (!h) return {};
      return {
        doc: { kind: kind as never, tenants: ['bkg'], currentVersion: 1, footerKey: footer ? 'footer-journal-j1_bkg' : '' },
        version: { html: h, text: t, subject: '', status: 'published' },
      };
    });
  }

  /**
   * Takes away what the footer template adds around the old last row: its own table, the clipping section and the
   * bare cell that holds them. Anything that is not exactly that stays, so the comparison fails.
   */
  function unwrapFooter(document: Document): void {
    const section = document.querySelector('section');
    const cell = section?.parentElement;
    const row = cell?.parentElement;
    const table = section?.firstElementChild;
    const attributes = (el: Element) => [...el.attributes].map((a) => `${a.name}=${a.value}`).sort().join(' ');
    if (!section || !cell || !row || !table) return;
    if (section.children.length !== 1 || cell.children.length !== 1 || row.children.length !== 1) return;
    if (attributes(section) !== 'style=overflow:hidden' || !['style=padding:0', 'style=padding:0;'].includes(attributes(cell))) return;
    if (attributes(table) !== 'border=0 cellpadding=0 cellspacing=0 role=presentation width=100%') return;
    row.replaceWith(...[...table.children].flatMap((body) => [...body.children])); // not `:scope`, which jsdom reads too widely
  }

  /** What a mail program shows: elements, attributes, style declarations, text and Outlook's conditional comments. */
  function visible(html: string): string[] {
    const { document, Node } = new JSDOM(html).window;
    unwrapFooter(document);
    const out: string[] = [String(document.doctype?.publicId)];
    const squeeze = (value: string) => value.replace(/\s+/g, ' ').trim();
    const walk = (node: ChildNode): void => {
      if (node.nodeType === Node.COMMENT_NODE) {
        if (/^\s*\[if|<!\[endif\]/.test(node.textContent ?? '')) out.push(`<!--${squeeze(node.textContent ?? '')}-->`);
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        if (squeeze(node.textContent ?? '')) out.push(squeeze(node.textContent ?? ''));
        return;
      }
      const el = node as Element;
      const attributes = [...el.attributes].map((a) => {
        const value = a.name === 'style' ? a.value.split(';').map((d) => d.trim().replace(/\s*:\s*/, ':')).filter(Boolean).join(';') : a.value;
        return `${a.name}="${value}"`;
      });
      out.push(`<${el.localName} ${attributes.sort().join(' ')}>`);
      el.childNodes.forEach(walk);
      out.push(`</${el.localName}>`);
    };
    walk(document.documentElement);
    return out;
  }

  const newMail = (footerHtml = seed('footer-journal.html')) =>
    send(seed('layout-journal.html'), seed('layout-journal.txt'), { html: footerHtml, text: seed('footer-journal.txt') });

  it('sends the same text and shows the same as the layout with its own last row', async () => {
    const before = await send(OLD_HTML, OLD_TEXT);
    const after = await newMail();
    expect(after.html).toContain('<section style="overflow:hidden">');
    expect(after.text).toBe(before.text);
    expect(visible(after.html)).toEqual(visible(before.html));
  });

  it.each([
    ['text', '>%%JOURNAL_EMAIL%%</a>', '>Post</a>'],
    ['link', 'mailto:%%JOURNAL_EMAIL%%', 'mailto:other@acme.example'],
    ['image', '%%JOURNAL_MASCOT_URL%%', 'https://img.example.test/other.png'],
    ['colour', '#5b6b7c', '#000000'],
    ['size', 'width="34"', 'width="35"'],
    ['footer table', 'width="100%"', 'width="90%"'],
  ])('notices a changed %s in the footer', async (_what, from, to) => {
    const before = await send(OLD_HTML, OLD_TEXT);
    const source = seed('footer-journal.html');
    expect(source).toContain(from);
    expect(visible((await newMail(source.replace(from, to))).html)).not.toEqual(visible(before.html));
  });
});

describe('journalMailSender', () => {
  const dbWith = (get: () => Promise<unknown>) => {
    const doc = vi.fn(() => ({ get }));
    return { db: { doc } as never, doc };
  };

  it('reads the journal\'s own sender and reply address', async () => {
    const stored = { from: ' "Antarktis 2027" <pinguin@a.com> ', replyTo: 'pinguin@a.ch', other: 'x' };
    const { db, doc } = dbWith(async () => ({ data: () => stored }));
    expect(await journalMailSender(db, 'j1')).toEqual({ from: '"Antarktis 2027" <pinguin@a.com>', replyTo: 'pinguin@a.ch' });
    expect(doc).toHaveBeenCalledWith('journals/j1/private/mailSender');
  });

  it('is empty without one, with unusable values, and when the read fails', async () => {
    expect(await journalMailSender(dbWith(async () => ({ data: () => undefined })).db, 'j1')).toEqual({});
    expect(await journalMailSender(dbWith(async () => ({ data: () => ({ from: 7, replyTo: ' ' }) })).db, 'j1')).toEqual({});
    expect(await journalMailSender(dbWith(async () => { throw new Error('down'); }).db, 'j1')).toEqual({});
  });
});
