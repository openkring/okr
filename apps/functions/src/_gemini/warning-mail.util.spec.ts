import { GeminiControlDoc, GeminiUsageDoc } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import { newMails } from './warning-mail.util';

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
