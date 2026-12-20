import { describe, expect, it, vi } from 'vitest';

// render-email is only called through the injected render; keep its send-side imports out of the test
vi.mock('../auth/email-templates', () => ({ getAppEmailConfig: vi.fn() }));
vi.mock('../srv/sentry', () => ({ reportToSentry: vi.fn(async () => undefined) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { EmailTemplateError, RenderEmailRequest } from '../email/render-email';
import { frameWith, journalLayoutKeys, journalMailFrame } from './journal-mail';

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
});
