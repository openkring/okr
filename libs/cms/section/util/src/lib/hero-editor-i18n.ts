import type { Signal } from '@angular/core';

import type { ArticleEditorI18n } from './article-editor-i18n';

const PFX = '@cms/section/feature.';

/**
 * The texts of the hero editor: canvas and the panels of section, cover, logo, scene and button. Like BUTTON_EDITOR_I18N_KEYS in a file of
 * their own: only the editor needs them. It resolves `{ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS, ...HERO_EDITOR_I18N_KEYS }`
 * (as HeroEditorI18n): title, subtitle, intro, devices and undo are said as in the article editor; heights, focus, gradient and the
 * button fields as in the former hero form (`hero_*`, `cta_*`).
 */
export const HERO_EDITOR_I18N_KEYS = {
  hero_editor_panel_section:                    PFX + 'hero.editor.panel.section',
  hero_editor_panel_cover:                      PFX + 'hero.editor.panel.cover',
  hero_editor_panel_logo:                       PFX + 'hero.editor.panel.logo',
  hero_editor_panel_scene:                      PFX + 'hero.editor.panel.scene',
  hero_editor_panel_back:                       PFX + 'hero.editor.panel.back',
  hero_editor_panel_label:                      PFX + 'hero.editor.panel.label',
  hero_editor_panel_errors:                     PFX + 'hero.editor.panel.errors',
  hero_editor_canvas_hint:                      PFX + 'hero.editor.canvas.hint',
  hero_editor_canvas_cover:                     PFX + 'hero.editor.canvas.cover',
  hero_editor_canvas_logo:                      PFX + 'hero.editor.canvas.logo',
  hero_editor_canvas_addLogo:                   PFX + 'hero.editor.canvas.addLogo',
  hero_editor_canvas_scene:                     PFX + 'hero.editor.canvas.scene',
  hero_editor_canvas_addScene:                  PFX + 'hero.editor.canvas.addScene',
  hero_editor_canvas_addCover:                  PFX + 'hero.editor.canvas.addCover',
  hero_editor_canvas_side:                      PFX + 'hero.editor.canvas.side',
  hero_editor_canvas_addSide:                   PFX + 'hero.editor.canvas.addSide',
  hero_editor_canvas_buttonPlaceholder:         PFX + 'hero.editor.canvas.buttonPlaceholder',
  hero_editor_cover_noImage:                    PFX + 'hero.editor.cover.noImage',
  hero_editor_height_own:                       PFX + 'hero.editor.height.own',
  hero_editor_gradient_title:                   PFX + 'hero.editor.gradient.title',
  hero_editor_advanced_title:                   PFX + 'hero.editor.advanced.title',
  hero_editor_advanced_helper:                  PFX + 'hero.editor.advanced.helper',
  hero_editor_logo_size_title:                  PFX + 'hero.editor.logo.size.title',
  hero_editor_logo_size_s:                      PFX + 'hero.editor.logo.size.s',
  hero_editor_logo_size_m:                      PFX + 'hero.editor.logo.size.m',
  hero_editor_logo_size_l:                      PFX + 'hero.editor.logo.size.l',
  hero_editor_logo_shape_title:                 PFX + 'hero.editor.logo.shape.title',
  hero_editor_logo_shape_square:                PFX + 'hero.editor.logo.shape.square',
  hero_editor_logo_shape_rounded:               PFX + 'hero.editor.logo.shape.rounded',
  hero_editor_logo_shape_round:                 PFX + 'hero.editor.logo.shape.round',
  hero_editor_logo_own:                         PFX + 'hero.editor.logo.own',
  hero_editor_logo_custom_title:                PFX + 'hero.editor.logo.custom.title',
  hero_editor_logo_custom_helper:               PFX + 'hero.editor.logo.custom.helper',
  hero_scene_empty:                             PFX + 'hero.editor.scene.empty',
  hero_scene_layersHint:                        PFX + 'hero.editor.scene.layersHint',
  hero_scene_colorsTitle:                       PFX + 'hero.editor.scene.colorsTitle',
  hero_scene_color_background:                  PFX + 'hero.editor.scene.color.background',
  hero_scene_color_text:                        PFX + 'hero.editor.scene.color.text',
  hero_scene_color_accent:                      PFX + 'hero.editor.scene.color.accent',
  hero_scene_color_accentText:                  PFX + 'hero.editor.scene.color.accentText',
  hero_scene_colorsUnset:                       PFX + 'hero.editor.scene.colorsUnset',
  hero_scene_remove:                            PFX + 'hero.editor.scene.remove',
  hero_editor_button_forward:                   PFX + 'hero.editor.button.forward',
  hero_editor_variant_title:                    PFX + 'hero.editor.variant.title',
  hero_editor_variant_image:                    PFX + 'hero.editor.variant.image',
  hero_editor_variant_zoom:                     PFX + 'hero.editor.variant.zoom',
  hero_editor_zoom_location:                    PFX + 'hero.editor.zoom.location',
  hero_editor_zoom_locationHelper:              PFX + 'hero.editor.zoom.locationHelper',
  hero_editor_zoom_noLocations:                 PFX + 'hero.editor.zoom.noLocations',
  hero_editor_zoom_imageHint:                   PFX + 'hero.editor.zoom.imageHint',
  hero_editor_zoom_advancedHelper:              PFX + 'hero.editor.zoom.advancedHelper',
  hero_editor_zoom_zoomLabel:                   PFX + 'hero.editor.zoom.zoomLabel',
  hero_editor_zoom_zoomHelper:                  PFX + 'hero.editor.zoom.zoomHelper',
  hero_editor_zoom_pitchLabel:                  PFX + 'hero.editor.zoom.pitchLabel',
  hero_editor_zoom_pitchHelper:                 PFX + 'hero.editor.zoom.pitchHelper',
  hero_editor_zoom_bearingLabel:                PFX + 'hero.editor.zoom.bearingLabel',
  hero_editor_zoom_bearingHelper:               PFX + 'hero.editor.zoom.bearingHelper',
  hero_editor_journal_overlay:                  PFX + 'hero.editor.journal.overlay',
  hero_editor_journal_overlayNote:              PFX + 'hero.editor.journal.overlayNote',
} satisfies Record<string, string>;

export type HeroEditorI18n = ArticleEditorI18n & { [K in keyof typeof HERO_EDITOR_I18N_KEYS]: Signal<string> };
