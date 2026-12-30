import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { TemplateModel } from '@okr/shared-models';
import { emailPublishProblem } from './email-template.util';
import {
  canCopyTemplate, footerChoices, footerDeleteQuestion, footerFaultLine, footerFaultReason, footerOptions, isTemplateFault, layoutsWithFooter, newFooter, newFooterKey, starterFooterVersion, templateCopyFor,
} from './footer-template.util';

const footer = (okey: string, tenants: string[], name: string, extra: Partial<TemplateModel> = {}) =>
  ({ okey, tenants, name, kind: 'footer', isArchived: false, currentVersion: 1, ...extra }) as TemplateModel;

describe('footerOptions', () => {
  it('keeps own and shared footers, by name', () => {
    const list = [footer('b', ['scs'], 'Zeitung'), footer('a', ['system'], 'Anlass')];
    expect(footerOptions(list, 'scs')).toEqual([{ key: 'a', name: 'Anlass' }, { key: 'b', name: 'Zeitung' }]);
  });

  it('falls back to the key of a footer without a name', () => {
    expect(footerOptions([footer('a', ['scs'], '')], 'scs')).toEqual([{ key: 'a', name: 'a' }]);
  });

  it('leaves out drafts, archived, foreign, mixed-owner and other kinds', () => {
    const list = [
      footer('draft', ['scs'], 'x', { currentVersion: 0 }),
      footer('archived', ['scs'], 'x', { isArchived: true }),
      footer('mixed', ['a', 'b'], 'x'),
      footer('both', ['scs', 'system'], 'x'),
      footer('foreign', ['bkg'], 'x'),
      footer('layout', ['scs'], 'x', { kind: 'emailLayout' }),
    ];
    expect(footerOptions(list, 'scs')).toEqual([]);
  });
});

describe('footerChoices', () => {
  const list = [footer('own', ['scs'], 'Zeitung'), footer('shared', ['system'], 'Anlass'), footer('draft', ['scs'], 'Neu', { currentVersion: 0 })];

  it('offers the usable footers when the stored one is among them or none is stored', () => {
    const usable = [{ key: 'shared', name: 'Anlass' }, { key: 'own', name: 'Zeitung' }];
    expect(footerChoices(list, 'scs', 'own', 'n/a')).toEqual(usable);
    expect(footerChoices(list, 'scs', '', 'n/a')).toEqual(usable);
    expect(footerChoices(list, 'scs', undefined, 'n/a')).toEqual(usable);
  });

  it('marks a stored footer that can no longer be used, under its name or else its key', () => {
    expect(footerChoices(list, 'scs', 'draft', '(n/a)')).toContainEqual({ key: 'draft', name: 'Neu (n/a)' });
    expect(footerChoices(list, 'scs', 'gone', '(n/a)')).toContainEqual({ key: 'gone', name: 'gone (n/a)' });
    expect(footerChoices([], 'scs', 'gone', '(n/a)')).toEqual([{ key: 'gone', name: 'gone (n/a)' }]);
  });

  it('adds no mark without a label, as while the list is still loading', () => {
    expect(footerChoices([], 'scs', 'gone', '')).toEqual([{ key: 'gone', name: 'gone' }]);
  });

  it('offers only shared footers to a shared layout', () => {
    expect(footerChoices(list, 'system', '', 'n/a')).toEqual([{ key: 'shared', name: 'Anlass' }]);
  });
});

describe('layoutsWithFooter', () => {
  const layout = (okey: string, name: string, extra: Partial<TemplateModel> = {}) =>
    ({ okey, name, kind: 'emailLayout', footerKey: 'f', isArchived: false, ...extra }) as TemplateModel;

  it('names the layouts that use the footer, sorted', () => {
    const list = [layout('b', 'Zeitung'), layout('a', 'Anlass'), layout('c', 'Other', { footerKey: 'g' }), layout('d', '')];
    expect(layoutsWithFooter(list, 'f')).toEqual(['Anlass', 'd', 'Zeitung']);
  });

  it('names a layout once, as for a shared one and its copy', () => {
    expect(layoutsWithFooter([layout('a', 'Anlass'), layout('a_scs', 'Anlass')], 'f')).toEqual(['Anlass']);
  });

  it('leaves out archived layouts and other kinds', () => {
    const list = [layout('a', 'x', { isArchived: true }), layout('b', 'x', { kind: 'emailText' })];
    expect(layoutsWithFooter(list, 'f')).toEqual([]);
  });
});

describe('footerDeleteQuestion', () => {
  const usedBy = 'Used by: {names}.';

  it('asks only the question when no layout uses the footer', () => {
    expect(footerDeleteQuestion([], usedBy, 'Delete?')).toBe('Delete?');
  });

  it('names the layouts before the question', () => {
    expect(footerDeleteQuestion(['A', 'B'], usedBy, 'Delete?')).toBe('Used by: A, B. Delete?');
  });

  it('escapes the names, since the alert renders its message as html', () => {
    const message = footerDeleteQuestion(['<img src=x onerror=alert(1)>', '<a href="https://example.org">A & B</a>'], usedBy, 'Delete?');
    expect(message).not.toMatch(/<img|<a /);
    expect(message).toBe('Used by: &lt;img src=x onerror=alert(1)&gt;, &lt;a href=&quot;https://example.org&quot;&gt;A &amp; B&lt;/a&gt;. Delete?');
  });
});

describe('newFooterKey', () => {
  it('ends in the tenant', () => {
    expect(newFooterKey('bkg')).toMatch(/^footer-[a-z0-9]{8}_bkg$/i);
  });
});

describe('newFooter', () => {
  it('is a footer of the one tenant', () => {
    const t = newFooter('scs', 'footer-abc_scs', 'Fusszeile');
    expect(t).toMatchObject({ okey: 'footer-abc_scs', kind: 'footer', name: 'Fusszeile', defaultOutputFormat: 'html' });
    expect(t.tenants).toEqual(['scs']);
  });
});

describe('starterFooterVersion', () => {
  it('has both halves and can be published as it is', () => {
    const v = starterFooterVersion(3);
    expect(v.version).toBe(3);
    expect(v.html).toContain('{{#if contact_email}}');
    expect(v.text).toContain('{{#if contact_email}}');
    expect(emailPublishProblem({ okey: 'footer-abc_scs', kind: 'footer', footerKey: '' }, v)).toBeUndefined();
  });
});

describe('isTemplateFault', () => {
  it('is true for what the server answers when the template is faulty', () => {
    expect(isTemplateFault({ code: 'functions/failed-precondition' })).toBe(true);
  });

  it('is false for a network or unknown failure', () => {
    expect(isTemplateFault({ code: 'functions/unavailable' })).toBe(false);
    expect(isTemplateFault({ code: 'functions/internal' })).toBe(false);
    expect(isTemplateFault(undefined)).toBe(false);
  });
});

describe('footerFaultLine', () => {
  it('reads the line of a parse or lexical error', () => {
    expect(footerFaultLine({ message: 'Parse error on line 3' })).toBe(3);
    expect(footerFaultLine({ message: 'Lexical error on line 12' })).toBe(12);
  });

  it('has no line for any other message', () => {
    expect(footerFaultLine({ message: 'Die Fusszeile enthält einen Fehler.' })).toBeUndefined();
    expect(footerFaultLine(undefined)).toBeUndefined();
  });
});

describe('templateCopyFor', () => {
  it('gives a copy of a shared footer a new key and the copying tenant', () => {
    const copy = templateCopyFor(footer('footer-abc_system', ['system'], 'Fuss'), '(Kopie)', 'scs');
    expect(copy.okey).toMatch(/^footer-[a-z0-9]{8}_scs$/);
    expect(copy.tenants).toEqual(['scs']);
    expect(copy).toMatchObject({ kind: 'footer', name: 'Fuss (Kopie)', status: 'draft', currentVersion: 0 });
  });

  it.each([['email-layout', 'system'], ['email-layout_scs', 'scs'], ['email-layout-abcdefgh_scs', 'scs']])(
    'gives a copy of the layout %s a new key of its own', (okey, owner) => {
      const copy = templateCopyFor(footer(okey, [owner], 'Layout', { kind: 'emailLayout', footerKey: 'footer-x_scs' }), '(Kopie)', 'scs');
      expect(copy.okey).toMatch(/^email-layout-[a-z0-9]{8}_scs$/);
      expect(copy.okey).not.toBe(okey);
      expect(copy.tenants).toEqual(['scs']);
      expect(copy).toMatchObject({ kind: 'emailLayout', name: 'Layout (Kopie)', footerKey: 'footer-x_scs' });
    });

  it('leaves the key of a PDF template to be generated and makes the copy the own one', () => {
    const copy = templateCopyFor(footer('pdf1', ['scs', 'bkg'], 'Brief', { kind: 'pdf' }), '(Kopie)', 'scs');
    expect(copy.okey).toBe('');
    expect(copy.tenants).toEqual(['scs']);
  });
});

describe('canCopyTemplate', () => {
  it('is true for every kind but the email text', () => {
    expect([undefined, 'pdf', 'emailLayout', 'footer', 'emailText'].map((kind) => canCopyTemplate({ kind } as TemplateModel)))
      .toEqual([true, true, true, true, false]);
  });
});

describe('footer fault details', () => {
  const fault = (details: unknown) => ({ code: 'functions/failed-precondition', message: 'Parse error on line 9', details });

  it('names each cause that has a sentence of its own', () => {
    for (const reason of ['too-long', 'not-plain', 'reserved-address', 'misnested']) {
      expect(footerFaultReason(fault({ reason }))).toBe(reason);
      expect(footerFaultLine(fault({ reason }))).toBeUndefined();
    }
  });

  it('takes the line of a render fault from the details', () => {
    expect(footerFaultReason(fault({ reason: 'render-failed', line: 3 }))).toBeUndefined();
    expect(footerFaultLine(fault({ reason: 'render-failed', line: 3 }))).toBe(3);
    expect(footerFaultLine(fault({ reason: 'render-failed' }))).toBeUndefined();
  });

  it('falls back to the general text for unknown or malformed details', () => {
    for (const details of ['too-long', 7, [], {}, { reason: 'new-cause', line: 3 }, { reason: 'toString' },
      { reason: 'render-failed', line: '3' }, { reason: 'render-failed', line: 0 }, { reason: 'render-failed', line: 1.5 }]) {
      expect(footerFaultReason(fault(details))).toBeUndefined();
      expect(footerFaultLine(fault(details))).toBeUndefined();
    }
  });

  it('reads the line from the message when there are no details, as before', () => {
    for (const details of [undefined, null]) {
      expect(footerFaultReason(fault(details))).toBeUndefined();
      expect(footerFaultLine(fault(details))).toBe(9);
    }
    expect(footerFaultReason(undefined)).toBeUndefined();
  });
});
