import type { Signal } from '@angular/core';

import type { SectionType } from '@okr/shared-models';

import type { ArticleEditorI18n } from './article-editor-i18n';

const PFX = '@cms/section/feature.';

/**
 * The section types edited in the preview editor (spec 1.202 §2): sections that show live data, so the canvas is the section
 * itself and every setting stands in the panel. A type joins by its config component taking `advanced` and a case in the editor.
 */
export const PREVIEW_EDITOR_TYPES: readonly SectionType[] = ['news', 'events', 'album', 'orgchart'];

export function isPreviewEditorType(type: SectionType | undefined): boolean {
  return type !== undefined && PREVIEW_EDITOR_TYPES.includes(type);
}

/**
 * The texts of the preview editor's canvas and panel, in a file of their own like VIDEO_EDITOR_I18N_KEYS: only the editor needs them.
 * It resolves `{ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS, ...PREVIEW_EDITOR_I18N_KEYS }` (as PreviewEditorI18n).
 */
export const PREVIEW_EDITOR_I18N_KEYS = {
  preview_editor_panel_label:                   PFX + 'section.previewEditor.panel.label',
  preview_editor_panel_errors:                  PFX + 'section.previewEditor.panel.errors',
  preview_editor_canvas_label:                  PFX + 'section.previewEditor.canvas.label',
  preview_editor_canvas_hint:                   PFX + 'section.previewEditor.canvas.hint',
  preview_editor_calendar_label:                PFX + 'section.previewEditor.calendar.label',
  preview_editor_calendar_helper:               PFX + 'section.previewEditor.calendar.helper',
  preview_editor_calendar_all:                  PFX + 'section.previewEditor.calendar.all',
  preview_editor_calendar_my:                   PFX + 'section.previewEditor.calendar.my',
  preview_editor_album_label:                   PFX + 'section.previewEditor.album.label',
  preview_editor_album_folder_label:            PFX + 'section.previewEditor.album.folder.label',
  preview_editor_album_folder_helper:           PFX + 'section.previewEditor.album.folder.helper',
  preview_editor_album_upload:                  PFX + 'section.previewEditor.album.upload',
  preview_editor_album_upload_helper:           PFX + 'section.previewEditor.album.uploadHelper',
  preview_editor_album_no_upload:               PFX + 'section.previewEditor.album.noUpload',
  preview_editor_album_new_folder:              PFX + 'section.previewEditor.album.newFolder',
  preview_editor_orgchart_label:                PFX + 'section.previewEditor.orgchart.label',
  preview_editor_orgchart_top_label:            PFX + 'section.previewEditor.orgchart.top.label',
  preview_editor_orgchart_top_helper:           PFX + 'section.previewEditor.orgchart.top.helper',
  preview_editor_orgchart_display_label:        PFX + 'section.previewEditor.orgchart.display.label',
  preview_editor_orgchart_display_vertical:     PFX + 'section.previewEditor.orgchart.display.vertical',
  preview_editor_orgchart_display_horizontal:   PFX + 'section.previewEditor.orgchart.display.horizontal',
  preview_editor_orgchart_show_name:            PFX + 'section.previewEditor.orgchart.showName',
  preview_editor_orgchart_show_avatar:          PFX + 'section.previewEditor.orgchart.showAvatar',
} satisfies Record<string, string>;

export type PreviewEditorI18n = ArticleEditorI18n & { [K in keyof typeof PREVIEW_EDITOR_I18N_KEYS]: Signal<string> };
