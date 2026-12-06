import type { Signal } from '@angular/core';

import type { ArticleEditorI18n } from './article-editor-i18n';

const PFX = '@cms/section/feature.';

/**
 * The texts of the testimonial editor (spec 1.202 §3.1): canvas, panel heads and the fields of one card. In a file of their own like
 * VIDEO_EDITOR_I18N_KEYS: only the editor needs them. It resolves `{ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS,
 * ...TESTIMONIAL_EDITOR_I18N_KEYS }` (as TestimonialEditorI18n); layout and columns reuse `testimonial_carousel_*` / `testimonial_columns_*`.
 */
export const TESTIMONIAL_EDITOR_I18N_KEYS = {
  testimonial_editor_panel_entry:               PFX + 'testimonial.editor.panel.entry',
  testimonial_editor_panel_back:                PFX + 'testimonial.editor.panel.back',
  testimonial_editor_panel_label:               PFX + 'testimonial.editor.panel.label',
  testimonial_editor_panel_errors:              PFX + 'testimonial.editor.panel.errors',
  testimonial_editor_panel_look:                PFX + 'testimonial.editor.panel.look',
  testimonial_editor_canvas_hint:               PFX + 'testimonial.editor.canvas.hint',
  testimonial_editor_canvas_add:                PFX + 'testimonial.editor.canvas.add',
  testimonial_editor_canvas_select:             PFX + 'testimonial.editor.canvas.select',
  testimonial_editor_canvas_empty:              PFX + 'testimonial.editor.canvas.empty',
  testimonial_editor_canvas_noQuote:            PFX + 'testimonial.editor.canvas.noQuote',
  testimonial_editor_canvas_noAuthor:           PFX + 'testimonial.editor.canvas.noAuthor',
  testimonial_editor_entry_quote_label:         PFX + 'testimonial.editor.entry.quote.label',
  testimonial_editor_entry_quote_placeholder:   PFX + 'testimonial.editor.entry.quote.placeholder',
  testimonial_editor_entry_authorName_label:    PFX + 'testimonial.editor.entry.authorName.label',
  testimonial_editor_entry_authorName_placeholder: PFX + 'testimonial.editor.entry.authorName.placeholder',
  testimonial_editor_entry_authorRole_label:    PFX + 'testimonial.editor.entry.authorRole.label',
  testimonial_editor_entry_authorRole_placeholder: PFX + 'testimonial.editor.entry.authorRole.placeholder',
  testimonial_editor_entry_imageUrl_label:      PFX + 'testimonial.editor.entry.imageUrl.label',
  testimonial_editor_entry_imageUrl_placeholder: PFX + 'testimonial.editor.entry.imageUrl.placeholder',
  testimonial_editor_entry_imageUrl_helper:     PFX + 'testimonial.editor.entry.imageUrl.helper',
  testimonial_editor_entry_detail_label:        PFX + 'testimonial.editor.entry.detail.label',
  testimonial_editor_entry_detail_placeholder:  PFX + 'testimonial.editor.entry.detail.placeholder',
  testimonial_editor_entry_detail_helper:       PFX + 'testimonial.editor.entry.detail.helper',
  testimonial_editor_entry_link_label:          PFX + 'testimonial.editor.entry.link.label',
  testimonial_editor_entry_link_placeholder:    PFX + 'testimonial.editor.entry.link.placeholder',
  testimonial_editor_entry_link_helper:         PFX + 'testimonial.editor.entry.link.helper',
  testimonial_editor_entry_consent:             PFX + 'testimonial.editor.entry.consent',
  testimonial_editor_entry_moveBack:            PFX + 'testimonial.editor.entry.moveBack',
  testimonial_editor_entry_moveForward:         PFX + 'testimonial.editor.entry.moveForward',
  testimonial_editor_entry_remove:              PFX + 'testimonial.editor.entry.remove',
} satisfies Record<string, string>;

export type TestimonialEditorI18n = ArticleEditorI18n & { [K in keyof typeof TESTIMONIAL_EDITOR_I18N_KEYS]: Signal<string> };
