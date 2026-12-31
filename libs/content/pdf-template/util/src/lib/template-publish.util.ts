// libs/content/pdf-template/util/src/lib/template-publish.util.ts
// The order of the steps that publish a template (spec 1.246), without Angular: the steps are passed in.
import type { TemplateModel, TemplateVersionModel } from '@okr/shared-models';
import { isBlocking, type TemplateFinding, type TemplateSource } from './template-fields.util';

// ──────────────────────────────────────────
// Comparing drafts
// ──────────────────────────────────────────

export type DraftPart = 'html' | 'css' | 'text' | 'subject' | 'partials' | 'assets' | 'fields';

/** What the check of the fields reads. */
export const CHECKED_CONTENT: DraftPart[] = ['html', 'partials', 'fields'];
/** Everything the editor changes in a version. */
export const DRAFT_CONTENT: DraftPart[] = [...CHECKED_CONTENT, 'css', 'text', 'subject', 'assets'];

/**
 * Whether two drafts have the same content. The database drops `undefined` and sorts the keys of an object, so a
 * draft that was only stored and read again is still the same. A missing part counts as empty.
 */
export function isSameDraft(
  a: Partial<TemplateVersionModel>, b: Partial<TemplateVersionModel>, parts: DraftPart[] = CHECKED_CONTENT,
): boolean {
  return a === b || parts.every((part) => canonical(a[part]) === canonical(b[part]));
}

function canonical(value: unknown): string {
  const json = JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v) ?? '';
  return ['""', '{}', '[]', 'null'].includes(json) ? '' : json;
}

/**
 * True once the template and its published version are here. Before that the editor only holds an empty next draft,
 * which a preview would ask the server for (it does not exist) or even store.
 */
export function isTemplateLoaded(
  template: Pick<TemplateModel, 'currentVersion'> | undefined, versions: Pick<TemplateVersionModel, 'version'>[] | undefined,
): boolean {
  if (!template || !versions) return false;
  return !template.currentVersion || versions.some((v) => v.version === template.currentVersion);
}

/**
 * The stored version a preview can render as it is, or `undefined` when the draft must be stored first.
 * Without edits and without a stored draft (right after publishing, or on opening a published template) the
 * draft only repeats the published version. Storing it would leave a new draft nobody asked for.
 */
export function storedPreviewVersion<T extends Pick<TemplateVersionModel, 'version'>>(
  versions: T[], draftNo: number, currentNo: number | undefined, isDirty: boolean,
): T | undefined {
  if (isDirty) return undefined;
  return versions.find((v) => v.version === draftNo) ?? versions.find((v) => v.version === currentNo);
}

// ──────────────────────────────────────────
// Publishing
// ──────────────────────────────────────────

/**
 * The half of an email template that is still as published while the other one was changed: most likely forgotten,
 * because HTML and text are edited apart. `undefined` when both or none changed, or nothing is published yet.
 */
export function forgottenHalf(
  draft: Pick<TemplateVersionModel, 'html' | 'text'>, published: Pick<TemplateVersionModel, 'html' | 'text'> | undefined,
): 'html' | 'text' | undefined {
  if (!published) return undefined;
  const isHtmlSame = isSameDraft(draft, published, ['html']);
  if (isHtmlSame === isSameDraft(draft, published, ['text'])) return undefined;
  return isHtmlSame ? 'html' : 'text';
}

/** Why the check of the fields stops publishing. */
export type FieldCheckProblem = 'findings' | 'unchecked';

export interface FieldCheckSteps<T extends TemplateSource> {
  /** `undefined` when the text could not be checked */
  findings(draft: T): Promise<TemplateFinding[] | undefined>;
  confirmWarnings(findings: TemplateFinding[]): Promise<boolean>;
  showProblem(problem: FieldCheckProblem): Promise<void>;
}

/** Whether text and fields of the draft match, or the user accepts what is only a warning. */
export async function passesFieldCheck<T extends TemplateSource>(draft: T, steps: FieldCheckSteps<T>): Promise<boolean> {
  if (!draft.fields?.length) return true;
  const findings = await steps.findings(draft);
  if (findings && !findings.some(isBlocking)) return steps.confirmWarnings(findings);
  await steps.showProblem(findings ? 'findings' : 'unchecked');
  return false;
}

export interface PublishSteps<T extends Partial<TemplateVersionModel>> {
  /** stores the draft and returns exactly what it wrote; `undefined` when that failed */
  save(): Promise<T | undefined>;
  /** checks the stored draft; tells the user itself why it says no */
  accept(draft: T): Promise<boolean>;
  /** `undefined` when the user cancels */
  askChangelog(draft: T): Promise<string | undefined>;
  /** what the editor holds now */
  currentDraft(): T;
  /** tells the user that the draft was changed in the meantime */
  showChanged(): Promise<void>;
  publish(draft: T, changelog: string): Promise<boolean>;
}

/**
 * Saves, checks, asks and publishes one and the same draft. An edit in the meantime stops it: the user would else
 * publish something other than what the editor shows.
 * @return the published draft, `undefined` when nothing was published
 */
export async function runPublish<T extends Partial<TemplateVersionModel>>(steps: PublishSteps<T>): Promise<T | undefined> {
  const draft = await steps.save();
  if (!draft || !await steps.accept(draft)) return undefined;
  // before the dialog, so that nobody describes a change that is then not published
  if (!isSameDraft(draft, steps.currentDraft())) {
    await steps.showChanged();
    return undefined;
  }
  const changelog = await steps.askChangelog(draft);
  if (!changelog) return undefined;
  if (!isSameDraft(draft, steps.currentDraft())) {
    await steps.showChanged();
    return undefined;
  }
  return await steps.publish(draft, changelog) ? draft : undefined;
}
