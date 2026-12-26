import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { TemplateModel } from '@okr/shared-models';
import { emailPublishProblem } from './email-template.util';
import {
  footerFaultLine, footerOptions, isTemplateFault, newFooter, newFooterKey, starterFooterVersion, templateCopyFor,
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
    expect(emailPublishProblem({ okey: 'footer-abc_scs', kind: 'footer' }, v)).toBeUndefined();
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

  it('leaves key and owners of any other kind to copyTemplate', () => {
    const copy = templateCopyFor(footer('pdf1', ['scs', 'bkg'], 'Brief', { kind: 'pdf' }), '(Kopie)', 'scs');
    expect(copy.okey).toBe('');
    expect(copy.tenants).toEqual(['scs', 'bkg']);
  });
});
