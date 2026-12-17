import { GeminiControlDoc, GeminiUsageDoc } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import { newMails, newsItems } from './warning-mail.util';

const URL = 'https://app.bka.example/aoc/gemini';
const control: Partial<GeminiControlDoc> = { budgetChf: 20, usdChf: 0.8 };
const usage = (over: Partial<GeminiUsageDoc> = {}): GeminiUsageDoc => ({
  month: '2026-12', costUsd: 20.25, cells: {}, indexedDocuments: 0, warnings: [], refusedDays: [], unpricedModels: [], ...over,
});
const w80 = { percent: 80 as const, limitChf: 20, at: '20261217101500' };
const w100 = { percent: 100 as const, limitChf: 20, at: '20261217101500' };

describe('newMails', () => {
  it('mails a new 80 % warning with cost, limit, what happens next and the link', () => {
    const mails = newMails(usage({ warnings: [] }), usage({ warnings: [w80] }), control, URL);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toContain('80 %');
    expect(mails[0].content).toContain('CHF 16.20');
    expect(mails[0].content).toContain('CHF 20.00');
    expect(mails[0].content).toContain('Ab 100 % laufen die Funktionen ohne Gemini weiter.');
    expect(mails[0].content).toContain(`href="${URL}"`);
  });

  it('mails a new 100 % warning and says Gemini is switched off', () => {
    const mails = newMails(usage({ warnings: [w80] }), usage({ warnings: [w80, w100] }), control, URL);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toContain('100 %');
    expect(mails[0].content).toContain('CHF 20.00');
    expect(mails[0].content).toContain(`href="${URL}"`);
  });

  it('names the real, rounded-down percentage when the cost jumps past 80 %', () => {
    // 0.8 CHF per USD would be wrong here: usdChf 1, cost 18.5 of 20 = 92.5 %
    const [mail] = newMails(usage(), usage({ costUsd: 18.5, warnings: [w80] }), { budgetChf: 20, usdChf: 1 }, URL);
    expect(mail.content).toContain('92 %');
    expect(mail.content).not.toContain('Das sind 80 %');
    const [exact] = newMails(usage(), usage({ costUsd: 16, warnings: [w80] }), { budgetChf: 20, usdChf: 1 }, URL);
    expect(exact.content).toContain('80 %');
  });

  it('says Google refused at least one request and that credit or daily quota may be used up', () => {
    const [mail] = newMails(usage(), usage({ refusedDays: ['20261217'] }), control, URL);
    expect(mail.content).toContain('mindestens eine');
    expect(mail.content).toMatch(/Guthaben/);
    expect(mail.content).toMatch(/Tageskontingent/);
  });

  it('mails a new refused day', () => {
    const mails = newMails(usage(), usage({ refusedDays: ['20261217'] }), control, URL);
    expect(mails).toHaveLength(1);
    expect(mails[0].content).toContain('Google');
    expect(mails[0].content).toContain(`href="${URL}"`);
  });

  it('mails nothing for an unrelated change', () => {
    const before = usage({ warnings: [w80], refusedDays: ['20261216'] });
    expect(newMails(before, usage({ costUsd: 21, warnings: [w80], refusedDays: ['20261216'] }), control, URL)).toEqual([]);
  });

  it('mails nothing twice for the same document', () => {
    const after = usage({ warnings: [w80] });
    expect(newMails(after, after, control, URL)).toEqual([]);
  });

  it('a limit raised later is a new warning of its own', () => {
    const raised = { percent: 80 as const, limitChf: 40, at: '20261218000000' };
    expect(newMails(usage({ warnings: [w80] }), usage({ warnings: [w80, raised] }), control, URL)).toHaveLength(1);
  });

  it('sends the 100 % mail when both thresholds are new, and from a missing before-document', () => {
    for (const before of [undefined, usage()]) {
      const mails = newMails(before, usage({ warnings: [w80, w100] }), control, URL);
      expect(mails.some((m) => m.subject.includes('100 %'))).toBe(true);
    }
  });

  it('German, informal, no exclamation marks, no technical words', () => {
    const all = [
      ...newMails(undefined, usage({ warnings: [w80] }), control, URL),
      ...newMails(undefined, usage({ warnings: [w100] }), control, URL),
      ...newMails(undefined, usage({ refusedDays: ['20261217'] }), control, URL),
    ];
    for (const mail of all) {
      expect(mail.subject + mail.content).not.toContain('!');
      expect(mail.subject + mail.content).not.toMatch(/\b(Sie|Ihr|Token|Quota|API|HTTP)\b/);
      expect(mail.content).toMatch(/\bdu\b|\bdein/);
    }
  });

  it('escapes the link', () => {
    const [mail] = newMails(undefined, usage({ warnings: [w80] }), control, 'https://x.example/a"b');
    expect(mail.content).not.toContain('a"b');
  });
});

describe('newsItems', () => {
  const ids = (items: { id: string }[]) => items.map((i) => i.id);

  it('has one stable id per limit reached, valid as a document id', () => {
    const items = newsItems(undefined, usage({ warnings: [w80, w100] }), control, URL);
    expect(items).toHaveLength(1);
    expect(items[0].action).toBe('gemini-auto-block');
    expect(items[0].id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(ids(newsItems(usage(), usage({ warnings: [w100] }), control, URL))).toEqual(ids(items));
  });

  it('the same limit gives the same id, a raised limit another one', () => {
    const raised = { percent: 100 as const, limitChf: 40.5, at: w100.at };
    const a = newsItems(usage(), usage({ warnings: [w100] }), control, URL)[0].id;
    const b = newsItems(usage(), usage({ warnings: [raised] }), control, URL)[0].id;
    expect(a).not.toBe(b);
    expect(b).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('names the 80 % warning and the refused day', () => {
    expect(newsItems(usage(), usage({ warnings: [w80] }), control, URL)[0]).toMatchObject({ action: 'gemini-warning' });
    const refused = newsItems(usage(), usage({ refusedDays: ['20261217'] }), control, URL)[0];
    expect(refused).toMatchObject({ action: 'gemini-refused' });
    expect(refused.id).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
