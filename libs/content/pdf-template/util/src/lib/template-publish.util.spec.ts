import Handlebars from 'handlebars';
import { describe, expect, it, vi } from 'vitest';
import type { Field, FieldType } from '@okr/shared-models';
import { newTemplateVersion } from './pdf-template.util';
import { newTemplateField, withFieldOrder } from './template-editor.util';
import { checkTemplateFields, type TemplateFinding } from './template-fields.util';
import { DRAFT_CONTENT, forgottenHalf, isSameDraft, isTemplateLoaded, passesFieldCheck, type PublishSteps, runPublish, storedPreviewVersion } from './template-publish.util';

const parse = Handlebars.parse;
const field = (key: string, type: FieldType = 'text', extra: object = {}) =>
  ({ id: key, key, type, label: `L ${key}`, required: false, width: 'full', order: 0, ...extra }) as Field;
const draft = (init: object = {}) => ({ ...newTemplateVersion(2), html: '{{a}}', fields: [field('a')], ...init });

describe('isSameDraft', () => {
  it('compares the content, not the object', () => {
    expect(isSameDraft(draft(), draft())).toBe(true);
    expect(isSameDraft(draft(), draft({ html: '{{b}}' }))).toBe(false);
    expect(isSameDraft(draft(), draft({ partials: { foot: 'x' } }))).toBe(false);
    expect(isSameDraft(draft(), draft({ fields: [field('a', 'number')] }))).toBe(false);
  });

  it('sees another order of the fields', () => {
    expect(isSameDraft(draft({ fields: [field('a'), field('b')] }), draft({ fields: [field('b'), field('a')] }))).toBe(false);
  });

  it('ignores what a round trip through the database changes', () => {
    const stored = { order: 0, width: 'full', required: false, label: 'L a', type: 'text', key: 'a', id: 'a' } as Field;
    expect(isSameDraft(draft({ fields: [field('a', 'text', { helpText: undefined })] }), draft({ fields: [stored] }))).toBe(true);
    expect(isSameDraft(draft({ partials: { a: '1', b: '2' } }), draft({ partials: { b: '2', a: '1' } }))).toBe(true);
  });

  it('takes a missing part as empty', () => {
    expect(isSameDraft(draft({ fields: undefined, partials: undefined }), draft({ fields: [], partials: {} }))).toBe(true);
    expect(isSameDraft(draft({ fields: undefined }), draft())).toBe(false);
  });

  it('looks at the style sheet and the mail texts only when asked to', () => {
    for (const change of [{ css: 'p {}' }, { text: 'x' }, { subject: 'x' }]) {
      expect(isSameDraft(draft(), draft(change))).toBe(true);
      expect(isSameDraft(draft(), draft(change), DRAFT_CONTENT)).toBe(false);
    }
    expect(isSameDraft(draft(), draft({ changelog: 'x' }), DRAFT_CONTENT)).toBe(true);
  });
});

describe('passesFieldCheck', () => {
  const setup = (load: () => Promise<typeof parse> = async () => parse, answer = true) => {
    const calls: unknown[] = [];
    const steps = {
      findings: async (version: ReturnType<typeof draft>): Promise<TemplateFinding[] | undefined> => {
        try { return checkTemplateFields(version, await load()); } catch { return undefined; }
      },
      confirmWarnings: async (findings: TemplateFinding[]) => { calls.push(findings.map((f) => f.kind)); return answer; },
      showProblem: async (problem: string) => { calls.push(problem); },
    };
    return { calls, steps };
  };

  it('blocks when text and fields do not match', async () => {
    const { calls, steps } = setup();
    expect(await passesFieldCheck(draft({ html: '{{a}} {{b}}' }), steps)).toBe(false);
    expect(calls).toEqual(['findings']);
  });

  it('passes once the missing field is created', async () => {
    const { calls, steps } = setup();
    const fields = withFieldOrder([field('a'), newTemplateField('text', [field('a')], { key: 'b', label: 'b' })]);
    expect(await passesFieldCheck(draft({ html: '{{a}} {{b}}', fields }), steps)).toBe(true);
    expect(calls).toEqual([['noSignatures']]);
  });

  it('leaves warnings to the user', async () => {
    const { steps } = setup(undefined, false);
    expect(await passesFieldCheck(draft(), steps)).toBe(false);
  });

  it('does not pass a text it could not check', async () => {
    const { calls, steps } = setup(async () => { throw new Error('offline'); });
    expect(await passesFieldCheck(draft(), steps)).toBe(false);
    expect(calls).toEqual(['unchecked']);
  });

  it('checks nothing without fields', async () => {
    const { calls, steps } = setup();
    expect(await passesFieldCheck(draft({ html: '{{b}}', fields: undefined }), steps)).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('runPublish', () => {
  type Draft = ReturnType<typeof draft>;
  const setup = (over: Partial<PublishSteps<Draft>> = {}) => {
    const editor = { draft: draft() };
    const steps = {
      save: vi.fn(async (): Promise<Draft | undefined> => editor.draft),
      accept: vi.fn(async (_draft: Draft) => true),
      askChangelog: vi.fn(async (_draft: Draft): Promise<string | undefined> => 'neu'),
      currentDraft: () => editor.draft,
      showChanged: vi.fn(async () => undefined),
      publish: vi.fn(async (_draft: Draft, _changelog: string) => true),
    };
    Object.assign(steps, over);
    return { editor, steps };
  };

  it('saves, checks, asks and publishes the same draft', async () => {
    const { editor, steps } = setup();
    const saved = editor.draft;
    expect(await runPublish(steps)).toBe(saved);
    expect(steps.accept).toHaveBeenCalledWith(saved);
    expect(steps.publish).toHaveBeenCalledWith(saved, 'neu');
    expect(steps.showChanged).not.toHaveBeenCalled();
  });

  it('checks the stored draft, not an edit made while it was saved', async () => {
    const { editor, steps } = setup();
    const saved = editor.draft;
    steps.save.mockImplementation(async () => { editor.draft = draft({ html: 'fixed' }); return saved; });
    expect(await runPublish(steps)).toBeUndefined();
    expect(steps.accept).toHaveBeenCalledWith(saved);
    expect(steps.showChanged).toHaveBeenCalledOnce();
    expect(steps.publish).not.toHaveBeenCalled();
  });

  it.each(['accept', 'askChangelog'] as const)('stops after an edit during %s', async (step) => {
    const { editor, steps } = setup();
    const answer = { accept: true, askChangelog: 'neu' }[step];
    Object.assign(steps, { [step]: async () => { editor.draft = draft({ html: '{{b}}' }); return answer; } });
    expect(await runPublish(steps)).toBeUndefined();
    expect(steps.showChanged).toHaveBeenCalledOnce();
    expect(steps.publish).not.toHaveBeenCalled();
  });

  it('goes on when the saved draft was only read again', async () => {
    const { editor, steps } = setup();
    steps.accept.mockImplementation(async () => { editor.draft = draft(); return true; });
    expect(await runPublish(steps)).toBeDefined();
    expect(steps.publish).toHaveBeenCalledOnce();
  });

  it('stops without a word when a step says no', async () => {
    for (const over of [{ save: async () => undefined }, { accept: async () => false }, { askChangelog: async () => undefined }]) {
      const { steps } = setup(over);
      expect(await runPublish(steps)).toBeUndefined();
      expect(steps.publish).not.toHaveBeenCalled();
      expect(steps.showChanged).not.toHaveBeenCalled();
    }
    const { steps } = setup({ publish: async () => false });
    expect(await runPublish(steps)).toBeUndefined();
  });
});

describe('isTemplateLoaded', () => {
  const v1 = newTemplateVersion(1);

  it('is false until the template, its versions and the published one of them are here', () => {
    expect(isTemplateLoaded(undefined, [v1])).toBe(false);
    expect(isTemplateLoaded({ currentVersion: 1 }, undefined)).toBe(false);
    expect(isTemplateLoaded({ currentVersion: 1 }, [])).toBe(false);
    expect(isTemplateLoaded({ currentVersion: 2 }, [v1])).toBe(false);
  });

  it('is true with the published version, and for a template that was never published', () => {
    expect(isTemplateLoaded({ currentVersion: 1 }, [v1])).toBe(true);
    expect(isTemplateLoaded({ currentVersion: 0 }, [])).toBe(true);
  });
});

describe('storedPreviewVersion', () => {
  const v1 = newTemplateVersion(1);
  const v2 = newTemplateVersion(2);
  const v3 = newTemplateVersion(3);

  it('shows the published version right after publishing, so that no new draft is stored', () => {
    expect(storedPreviewVersion([v2, v1], 3, 2, false)).toBe(v2);
  });

  it('shows the stored draft when there is one', () => {
    expect(storedPreviewVersion([v3, v2, v1], 3, 2, false)).toBe(v3);
  });

  it('shows the published version after a rollback, not the newer one', () => {
    expect(storedPreviewVersion([v3, v2, v1], 4, 2, false)).toBe(v2);
  });

  it('asks to store the draft when it was edited or nothing is stored yet', () => {
    expect(storedPreviewVersion([v3, v2, v1], 3, 2, true)).toBeUndefined();
    expect(storedPreviewVersion([], 1, 0, false)).toBeUndefined();
  });
});

describe('forgottenHalf', () => {
  const published = { html: '<p>alt</p>', text: 'alt' };

  it('names the half that stayed as published', () => {
    expect(forgottenHalf({ html: '<p>alt</p>', text: 'neu' }, published)).toBe('html');
    expect(forgottenHalf({ html: '<p>neu</p>', text: 'alt' }, published)).toBe('text');
  });

  it('is quiet when both or none changed', () => {
    expect(forgottenHalf({ html: '<p>neu</p>', text: 'neu' }, published)).toBeUndefined();
    expect(forgottenHalf({ ...published }, published)).toBeUndefined();
  });

  it('is quiet before the first publish', () => {
    expect(forgottenHalf({ html: '<p>neu</p>', text: '' }, undefined)).toBeUndefined();
  });
});
