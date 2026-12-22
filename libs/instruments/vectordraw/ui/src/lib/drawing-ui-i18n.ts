import { Signal } from '@angular/core';

import { PFX } from './scope';

/** i18n keys of the drawing canvas, toolbar and viewer (resolved via `I18nService.translateAll`, passed as `[i18n]`). */
export const DRAWING_UI_I18N_KEYS = {
  tool_select: PFX + 'tool.select',
  tool_pen: PFX + 'tool.pen',
  tool_eraser: PFX + 'tool.eraser',
  tool_line: PFX + 'tool.line',
  tool_arrow: PFX + 'tool.arrow',
  tool_rect: PFX + 'tool.rect',
  tool_ellipse: PFX + 'tool.ellipse',
  tool_polygon: PFX + 'tool.polygon',
  tool_text: PFX + 'tool.text',
  tool_image: PFX + 'tool.image',
  prop_stroke: PFX + 'prop.stroke',
  prop_fill: PFX + 'prop.fill',
  prop_noFill: PFX + 'prop.noFill',
  prop_strokeWidth: PFX + 'prop.strokeWidth',
  prop_dash: PFX + 'prop.dash',
  prop_dash_solid: PFX + 'prop.dashSolid',
  prop_dash_dashed: PFX + 'prop.dashDashed',
  prop_dash_dotted: PFX + 'prop.dashDotted',
  prop_opacity: PFX + 'prop.opacity',
  prop_fontSize: PFX + 'prop.fontSize',
  prop_snap: PFX + 'prop.snap',
  prop_gridSize: PFX + 'prop.gridSize',
  action_undo: PFX + 'action.undo',
  action_redo: PFX + 'action.redo',
  action_delete: PFX + 'action.delete',
  action_duplicate: PFX + 'action.duplicate',
  action_front: PFX + 'action.front',
  action_back: PFX + 'action.back',
  action_group: PFX + 'action.group',
  action_ungroup: PFX + 'action.ungroup',
  action_zoomIn: PFX + 'action.zoomIn',
  action_zoomOut: PFX + 'action.zoomOut',
  action_fit: PFX + 'action.fit',
  text_placeholder: PFX + 'text.placeholder',
  polygon_hint: PFX + 'polygon.hint',
  loading: PFX + 'loading',
  loadFailed: PFX + 'loadFailed',
  viewer_alt: PFX + 'viewer.alt',
  viewer_edit: PFX + 'viewer.edit',
} as const;

export type DrawingUiI18n = { [K in keyof typeof DRAWING_UI_I18N_KEYS]: Signal<string> };
