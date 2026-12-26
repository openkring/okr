import { describe, expect, it, vi } from 'vitest';

vi.mock('../auth/email-templates', () => ({
  getAppEmailConfig: vi.fn(async () => ({ appName: 'Seeclub', appDomain: 'app.example.org', contactEmail: 'info@example.org' })),
}));
vi.mock('../srv/sentry', () => ({ reportToSentry: vi.fn(async () => undefined) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { sanitizeEmailBody } from '../pdf/sanitize';
import { mailingAnswerUrl } from '../calendar/answer-link';
import { composeBody, TemplateReader } from './render-email';
import { ANSWER_URL_PLACEHOLDER, answerBlockHtml, fillUrl, UNSUBSCRIBE_URL_PLACEHOLDER, unsubscribeBlockHtml } from './personal-mail.logic';

const events = [{ name: 'GV', when: '01.12.2026, 19:00' }];
const url = mailingAnswerUrl('https://europe-west6-p.cloudfunctions.net/mailingAnswer', 'm1', 'p1', 'secret');

describe('the answer link through the real sanitiser', () => {
  it('survives sanitizeEmailBody and is replaced by the signed url', async () => {
    const clean = await sanitizeEmailBody('<p>Hallo</p>' + answerBlockHtml(ANSWER_URL_PLACEHOLDER, events));
    expect(clean).toContain(ANSWER_URL_PLACEHOLDER);
    const out = fillUrl({ html: clean }, 'answer', ANSWER_URL_PLACEHOLDER, url);
    expect(out?.html).toContain(`href="${url.replace(/&/g, '&amp;')}"`);
    expect(url).toMatch(/\?m=m1&p=p1&s=/);
    expect(out?.html).not.toContain(ANSWER_URL_PLACEHOLDER);
  });
});

describe('the answer link through composeBody', () => {
  const read: TemplateReader = async (okey) => okey === 'email-layout-standard' || okey.startsWith('email-layout')
    ? {
      doc: { kind: 'emailLayout', tenants: ['system'], currentVersion: 1 },
      version: { status: 'published', html: '<div>{{{content}}}</div>', text: '{{{content}}}' } as never,
    }
    : {};

  it('keeps the placeholder in html and text, and both halves take the url', async () => {
    const composed = await composeBody('scs', { body: '<p>Hallo</p>' + answerBlockHtml(ANSWER_URL_PLACEHOLDER, events) }, read);
    const out = fillUrl(composed, 'answer', ANSWER_URL_PLACEHOLDER, url);
    expect(out?.html).toContain(url.replace(/&/g, '&amp;'));
    expect(out?.text).toContain(url);
  });
});

describe('the unsubscribe link through the real sanitiser and composeBody', () => {
  const read: TemplateReader = async (okey) => okey.startsWith('email-layout')
    ? {
      doc: { kind: 'emailLayout', tenants: ['system'], currentVersion: 1 },
      version: { status: 'published', html: '<div>{{{content}}}</div>', text: '{{{content}}}' } as never,
    }
    : {};

  it('keeps the placeholder, the link text and the centring', async () => {
    const clean = await sanitizeEmailBody('<p>Hallo</p>' + unsubscribeBlockHtml(UNSUBSCRIBE_URL_PLACEHOLDER));
    expect(clean).toContain(UNSUBSCRIBE_URL_PLACEHOLDER);
    expect(clean).toContain('Newsletter abbestellen');
    expect(clean).toContain('text-align:center');
  });

  it('keeps the placeholder in html and text, and both halves take the url', async () => {
    const composed = await composeBody('scs', { body: '<p>Hallo</p>' + unsubscribeBlockHtml(UNSUBSCRIBE_URL_PLACEHOLDER) }, read);
    const out = fillUrl(composed, 'unsubscribe', UNSUBSCRIBE_URL_PLACEHOLDER, 'https://u/?p=1&g=2');
    expect(out?.html).toContain('https://u/?p=1&amp;g=2');
    expect(out?.text).toContain('https://u/?p=1&g=2');
  });
});
