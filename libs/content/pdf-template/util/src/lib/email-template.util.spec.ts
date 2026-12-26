import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { TemplateModel } from '@okr/shared-models';
import {
  canDeleteEmailTemplate, emailCopyKey, emailCopyPlan, emailLayoutOptions, emailPublishProblem, isEmailTemplate, newEmailLayout, newEmailLayoutKey,
  hasTextHalf, layoutMailWidthOf, starterEmailLayoutVersion, templateKindOf, withLinksInNewTab,
} from './email-template.util';

describe('templateKindOf', () => {
  it('treats a legacy doc without kind as pdf', () => {
    expect(templateKindOf({} as TemplateModel)).toBe('pdf');
  });

  it('returns the stored kind', () => {
    expect(templateKindOf({ kind: 'emailLayout' } as TemplateModel)).toBe('emailLayout');
  });
});

describe('isEmailTemplate', () => {
  it('is true for the two email kinds', () => {
    expect(isEmailTemplate({ kind: 'emailText' } as TemplateModel)).toBe(true);
    expect(isEmailTemplate({ kind: 'emailLayout' } as TemplateModel)).toBe(true);
  });

  it('is false for pdf, footer and a legacy doc without kind', () => {
    expect(isEmailTemplate({ kind: 'pdf' } as TemplateModel)).toBe(false);
    expect(isEmailTemplate({ kind: 'footer' } as TemplateModel)).toBe(false);
    expect(isEmailTemplate({} as TemplateModel)).toBe(false);
  });
});

describe('hasTextHalf', () => {
  it('is true for both email kinds and the footer', () => {
    expect(hasTextHalf({ kind: 'emailText' } as TemplateModel)).toBe(true);
    expect(hasTextHalf({ kind: 'emailLayout' } as TemplateModel)).toBe(true);
    expect(hasTextHalf({ kind: 'footer' } as TemplateModel)).toBe(true);
  });

  it('is false for pdf and for a legacy doc without kind', () => {
    expect(hasTextHalf({ kind: 'pdf' } as TemplateModel)).toBe(false);
    expect(hasTextHalf({} as TemplateModel)).toBe(false);
  });
});

describe('emailPublishProblem of a footer', () => {
  const footer = { okey: 'footer-abc_scs', kind: 'footer', footerKey: '' } as const;

  it('needs both halves', () => {
    expect(emailPublishProblem(footer, { html: '<p>x</p>', text: ' ', subject: '' })).toBe('no_footer_content');
    expect(emailPublishProblem(footer, { html: '', text: 'x', subject: '' })).toBe('no_footer_content');
  });

  it('accepts two filled halves without a subject', () => {
    expect(emailPublishProblem(footer, { html: '<p>x</p>', text: 'x', subject: '' })).toBeUndefined();
  });
});

describe('emailPublishProblem', () => {
  it('needs the content slot in both layout halves', () => {
    const kind = { okey: 'email-layout_scs', kind: 'emailLayout', footerKey: '' } as const;
    expect(emailPublishProblem(kind, { html: '{{{content}}}', text: 'x', subject: '' })).toBe('no_content');
    expect(emailPublishProblem(kind, { html: 'x', text: '{{{content}}}', subject: '' })).toBe('no_content');
    expect(emailPublishProblem(kind, { html: '{{{content}}}', text: '{{{content}}}', subject: '' })).toBeUndefined();
  });

  it('needs url in both halves and a subject for the reset text', () => {
    const kind = { okey: 'email-text-password-reset_scs', kind: 'emailText', footerKey: '' } as const;
    expect(emailPublishProblem(kind, { html: '{{url}}', text: 'x', subject: 'S' })).toBe('no_link');
    expect(emailPublishProblem(kind, { html: '{{{url}}}', text: '{{url}}', subject: '' })).toBe('no_subject');
    expect(emailPublishProblem(kind, { html: '{{{url}}}', text: '{{url}}', subject: 'S' })).toBeUndefined();
  });

  it('checks the shared reset text as well as the tenant copy', () => {
    const kind = { okey: 'email-text-password-reset', kind: 'emailText', footerKey: '' } as const;
    expect(emailPublishProblem(kind, { html: 'x', text: 'x', subject: 'S' })).toBe('no_link');
  });

  it('asks nothing of other texts and of pdf templates', () => {
    const other = { okey: 'email-text-welcome_scs', kind: 'emailText', footerKey: '' } as const;
    expect(emailPublishProblem(other, { html: 'x', text: 'x', subject: '' })).toBeUndefined();
    const pdf = { okey: 'abc', kind: 'pdf', footerKey: '' } as const;
    expect(emailPublishProblem(pdf, { html: 'x', text: '', subject: '' })).toBeUndefined();
    expect(emailPublishProblem({ okey: 'abc' } as TemplateModel,{ html: 'x', text: '', subject: '' })).toBeUndefined();
  });
});

describe('emailPublishProblem of the footer placeholder', () => {
  const layout = { okey: 'email-layout_scs', kind: 'emailLayout', footerKey: 'footer-a_scs' } as const;
  const bare = { okey: 'email-layout_scs', kind: 'emailLayout', footerKey: '' } as const;
  const both = { html: '{{{content}}}{{{footer}}}', text: '{{{content}}}{{{footer}}}', subject: '' };
  const none = { html: '{{{content}}}', text: '{{{content}}}', subject: '' };

  it('needs the placeholder in both halves when a footer is chosen', () => {
    expect(emailPublishProblem(layout, { ...both, html: none.html })).toBe('no_footer_html');
    expect(emailPublishProblem(layout, { ...both, text: none.text })).toBe('no_footer_text');
    expect(emailPublishProblem(layout, both)).toBeUndefined();
  });

  it('refuses a placeholder without a footer', () => {
    expect(emailPublishProblem(bare, { ...none, html: both.html })).toBe('no_footer_chosen');
    expect(emailPublishProblem(bare, { ...none, text: both.text })).toBe('no_footer_chosen');
    expect(emailPublishProblem(bare, none)).toBeUndefined();
  });

  it('counts a spaced placeholder, but not the escaping one', () => {
    expect(emailPublishProblem(layout, { ...none, html: '{{{content}}}{{{ footer }}}', text: '{{{content}}}{{{ footer }}}' })).toBeUndefined();
    expect(emailPublishProblem(layout, { ...both, html: '{{{content}}}{{footer}}' })).toBe('no_footer_html');
    expect(emailPublishProblem(bare, { ...none, html: '{{{content}}}{{footer}}' })).toBeUndefined();
  });

  it('reports a missing content slot first', () => {
    expect(emailPublishProblem(layout, { html: 'x', text: 'x', subject: '' })).toBe('no_content');
  });

  it('takes a layout read without footerKey as having none', () => {
    const legacy = { okey: 'email-layout_scs', kind: 'emailLayout' } as TemplateModel;
    expect(emailPublishProblem(legacy, none)).toBeUndefined();
    expect(emailPublishProblem(legacy, both)).toBe('no_footer_chosen');
  });
});

describe('canDeleteEmailTemplate', () => {
  it('never allows deleting a standard layout', () => {
    expect(canDeleteEmailTemplate('email-layout')).toBe(false);
    expect(canDeleteEmailTemplate('email-layout_scs')).toBe(false);
    expect(canDeleteEmailTemplate('email-layout-plain')).toBe(false);
    expect(canDeleteEmailTemplate('email-text-password-reset')).toBe(false);
    expect(canDeleteEmailTemplate('email-layout-plain_scs')).toBe(true);
    expect(canDeleteEmailTemplate('email-text-password-reset_scs')).toBe(true);
  });
});

describe('emailCopyPlan', () => {
  const live = { isArchived: false, currentVersion: 1, draftVersion: undefined };

  it('plans the copy from what exists', () => {
    expect(emailCopyPlan(undefined)).toBe('create');
    expect(emailCopyPlan(live)).toBe('open');
    expect(emailCopyPlan({ ...live, isArchived: true })).toBe('reset');
  });

  it('opens a copy that is not yet active but has a draft', () => {
    expect(emailCopyPlan({ isArchived: false, currentVersion: 0, draftVersion: 1 })).toBe('open');
  });

  it('resets a live doc with neither pointer, left by an interrupted copy', () => {
    expect(emailCopyPlan({ isArchived: false, currentVersion: 0, draftVersion: undefined })).toBe('reset');
    expect(emailCopyPlan({ isArchived: false, currentVersion: 0, draftVersion: null as unknown as undefined })).toBe('reset');
  });
});

describe('emailCopyKey', () => {
  it('appends the tenant to a shared key', () => {
    expect(emailCopyKey('email-layout', 'scs')).toBe('email-layout_scs');
  });

  it('keeps a key that already names the tenant copy', () => {
    expect(emailCopyKey('email-layout_scs', 'scs')).toBe('email-layout_scs');
  });

  it('still appends for another tenant', () => {
    expect(emailCopyKey('email-layout_scs', 'abc')).toBe('email-layout_scs_abc');
  });
});

describe('emailLayoutOptions', () => {
  const layout = (okey: string, tenants: string[], name: string, extra: Partial<TemplateModel> = {}) =>
    ({ okey, tenants, name, kind: 'emailLayout', isArchived: false, currentVersion: 1, ...extra }) as TemplateModel;

  it('leaves out standard and plain, which the select offers first', () => {
    const list = [layout('email-layout_scs', ['scs'], 'Std'), layout('email-layout-plain', ['system'], 'Plain'), layout('email-layout-plain_scs', ['scs'], 'Plain')];
    expect(emailLayoutOptions(list, 'scs')).toEqual([]);
  });

  it('never offers a footer', () => {
    expect(emailLayoutOptions([layout('footer-a_scs', ['scs'], 'Fuss', { kind: 'footer' })], 'scs')).toEqual([]);
  });

  it('offers shared and own layouts by name', () => {
    const list = [layout('news_scs', ['scs'], 'Zeitung'), layout('event', ['system'], 'Anlass')];
    expect(emailLayoutOptions(list, 'scs')).toEqual([{ key: 'event', name: 'Anlass' }, { key: 'news_scs', name: 'Zeitung' }]);
  });

  it('offers a tenant copy once, under the shared key', () => {
    const list = [layout('event', ['system'], 'Anlass'), layout('event_scs', ['scs'], 'Anlass SCS')];
    expect(emailLayoutOptions(list, 'scs')).toEqual([{ key: 'event', name: 'Anlass SCS' }]);
  });

  it('skips drafts, archived, foreign, mixed-owner and non-layout templates', () => {
    const list = [
      layout('a_scs', ['scs'], 'Draft', { currentVersion: 0 }),
      layout('b_scs', ['scs'], 'Archived', { isArchived: true }),
      layout('c_p13', ['p13'], 'Foreign'),
      layout('d', ['scs', 'system'], 'Mixed'),
      layout('e_scs', ['scs'], 'Text', { kind: 'emailText' }),
      layout('f_scs', ['scs'], 'Pdf', { kind: undefined as never }),
    ];
    expect(emailLayoutOptions(list, 'scs')).toEqual([]);
  });
});

describe('withLinksInNewTab', () => {
  it('puts the base right after the head tag, keeping the doctype first', () => {
    expect(withLinksInNewTab('<!doctype html><html><head lang="de"><title>x</title></head></html>'))
      .toBe('<!doctype html><html><head lang="de"><base target="_blank"><title>x</title></head></html>');
  });

  it('prepends it to a fragment without a head', () => {
    expect(withLinksInNewTab('<p><a href="https://x.ch">x</a></p>')).toBe('<base target="_blank"><p><a href="https://x.ch">x</a></p>');
  });
});

describe('newEmailLayoutKey', () => {
  it('is an own key of the tenant, outside the standard and plain families', () => {
    const key = newEmailLayoutKey('scs');
    expect(key).toMatch(/^email-layout-[a-z0-9]{8}_scs$/);
    expect(key.startsWith('email-layout_')).toBe(false);
    expect(canDeleteEmailTemplate(key)).toBe(true);
  });

  it('differs between calls', () => {
    expect(newEmailLayoutKey('scs')).not.toBe(newEmailLayoutKey('scs'));
  });
});

describe('newEmailLayout', () => {
  it('is an emailLayout for the one tenant under the given key', () => {
    const t = newEmailLayout('scs', 'email-layout-abcdefgh_scs');
    expect(t.kind).toBe('emailLayout');
    expect(t.tenants).toEqual(['scs']);
    expect(t.okey).toBe('email-layout-abcdefgh_scs');
    expect(t.defaultOutputFormat).toBe('html');
  });
});

describe('starterEmailLayoutVersion', () => {
  it('can be published as it is: the content slot is in both halves', () => {
    const v = starterEmailLayoutVersion(1);
    expect(v.version).toBe(1);
    expect(emailPublishProblem({ okey: 'email-layout-x_scs', kind: 'emailLayout', footerKey: '' }, v)).toBeUndefined();
  });
});

describe('layoutMailWidthOf', () => {
  const templates = [
    { okey: 'email-layout_scs', mailWidth: 700 },
    { okey: 'news', mailWidth: 500 },
    { okey: 'news_scs', mailWidth: 700 },
    { okey: 'event', mailWidth: 700 },
    { okey: 'legacy' } as { okey: string; mailWidth: number },
  ];

  it('reads the standard layout of the tenant', () => {
    expect(layoutMailWidthOf(templates, 'standard', 'scs')).toBe(700);
    expect(layoutMailWidthOf(templates, 'standard', 'p13')).toBe(500);
  });

  it('prefers the tenant copy of a chosen layout, else the layout itself', () => {
    expect(layoutMailWidthOf(templates, 'news', 'scs')).toBe(700);
    expect(layoutMailWidthOf(templates, 'news', 'p13')).toBe(500);
    expect(layoutMailWidthOf(templates, 'event', 'scs')).toBe(700);
  });

  it('is the normal width for plain, an unknown and a legacy layout', () => {
    expect(layoutMailWidthOf(templates, 'plain', 'scs')).toBe(500);
    expect(layoutMailWidthOf(templates, 'gone', 'scs')).toBe(500);
    expect(layoutMailWidthOf(templates, 'legacy', 'scs')).toBe(500);
  });
});
