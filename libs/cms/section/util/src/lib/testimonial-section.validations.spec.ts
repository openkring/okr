import { describe, expect, it } from 'vitest';

import { TestimonialEntry, TestimonialSection } from '@okr/shared-models';

import { PREVIEW_EDITOR_TYPES, isPreviewEditorType } from './preview-editor-i18n';
import {
  TESTIMONIAL_QUOTE_LENGTH, testimonialEntryField, testimonialEntryIndex, testimonialSectionValidations,
} from './testimonial-section.validations';

const entry = (more: Partial<TestimonialEntry> = {}): TestimonialEntry =>
  ({ quote: 'Toll', authorName: 'Anna', authorRole: '', imageUrl: '', detail: '', link: '', ...more });
const model = (props: Partial<TestimonialSection['properties']>): TestimonialSection =>
  ({ type: 'testimonial', title: '', name: 'x', tenants: ['t'], properties: { entries: [], layout: 'grid', columns: 3, ...props } }) as unknown as TestimonialSection;

describe('testimonialSectionValidations', () => {
  it('accepts a complete voice', () => {
    const r = testimonialSectionValidations(model({ entries: [entry({ imageUrl: 'https://x/a.jpg', link: 'https://x' })] }));
    expect(Object.keys(r.getErrors()).filter((f) => f.startsWith('testimonial.'))).toEqual([]);
  });

  it('requires quote and name of every voice', () => {
    const r = testimonialSectionValidations(model({ entries: [entry(), entry({ quote: ' ', authorName: '' })] }));
    expect(r.hasErrors(testimonialEntryField(0, 'quote'))).toBe(false);
    expect(r.hasErrors(testimonialEntryField(1, 'quote'))).toBe(true);
    expect(r.hasErrors(testimonialEntryField(1, 'authorName'))).toBe(true);
  });

  it('caps the quote', () => {
    const r = testimonialSectionValidations(model({ entries: [entry({ quote: 'x'.repeat(TESTIMONIAL_QUOTE_LENGTH + 1) })] }));
    expect(r.hasErrors('testimonial.i0.quote')).toBe(true);
  });

  it('checks portrait and link only when set', () => {
    const bad = testimonialSectionValidations(model({ entries: [entry({ imageUrl: 'http://x/a.jpg', link: 'javascript:x' })] }));
    expect(bad.hasErrors('testimonial.i0.imageUrl')).toBe(true);
    expect(bad.hasErrors('testimonial.i0.link')).toBe(true);
    const empty = testimonialSectionValidations(model({ entries: [entry()] }));
    expect(empty.hasErrors('testimonial.i0.imageUrl')).toBe(false);
    expect(empty.hasErrors('testimonial.i0.link')).toBe(false);
  });

  it('checks layout and columns', () => {
    const r = testimonialSectionValidations(model({ layout: 'list' as never, columns: 5 }));
    expect(r.hasErrors('testimonial.layout')).toBe(true);
    expect(r.hasErrors('testimonial.columns')).toBe(true);
    expect(testimonialSectionValidations(model({ columns: 4 })).hasErrors('testimonial.columns')).toBe(false);
  });
});

describe('testimonialEntryIndex', () => {
  it('reads the card of a field', () => {
    expect(testimonialEntryIndex(testimonialEntryField(12, 'quote'))).toBe(12);
    expect(testimonialEntryIndex('testimonial.columns')).toBeUndefined();
    expect(testimonialEntryIndex('title')).toBeUndefined();
  });
});

describe('isPreviewEditorType', () => {
  it('knows the types of the preview editor', () => {
    expect(PREVIEW_EDITOR_TYPES).toEqual(['news', 'events', 'album', 'orgchart']);
    expect(isPreviewEditorType('news')).toBe(true);
    expect(isPreviewEditorType('article')).toBe(false);
    expect(isPreviewEditorType(undefined)).toBe(false);
  });
});
