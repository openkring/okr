import { WhiteboardTemplate } from './whiteboard-template.model';

/**
 * The blank canvas — the baseline for every whiteboard. No zones, no background: a plain wall to
 * stick notes on. `WhiteboardModel.templateKey === ''` resolves here.
 */
export const BLANK_WHITEBOARD: WhiteboardTemplate = {
  key: '',
  labelKey: '@instruments/whiteboard/util.template.blank.label',
  descriptionKey: '@instruments/whiteboard/util.template.blank.desc',
  backgroundUrl: '',
  width: 1920,
  height: 1080,
  zones: [],
  defaultItems: [],
};

/**
 * A simple 2×2 quadrant template (e.g. value/effort, impact/effort). Proves the zone hit-test:
 * dragging a note across the axis reclassifies it. Zone tints match the four Ionic accent hints.
 */
export const FOUR_QUADRANT_WHITEBOARD: WhiteboardTemplate = {
  key: 'four-quadrant',
  labelKey: '@instruments/whiteboard/util.template.fourQuadrant.label',
  descriptionKey: '@instruments/whiteboard/util.template.fourQuadrant.desc',
  backgroundUrl: '',
  width: 1600,
  height: 1000,
  zones: [
    { id: 'q1', labelKey: '@instruments/whiteboard/util.template.fourQuadrant.q1', hintKey: '@instruments/whiteboard/util.template.fourQuadrant.q1Hint', x: 0,   y: 0,   w: 800, h: 500, color: 'var(--ion-color-success)' },
    { id: 'q2', labelKey: '@instruments/whiteboard/util.template.fourQuadrant.q2', hintKey: '@instruments/whiteboard/util.template.fourQuadrant.q2Hint', x: 800, y: 0,   w: 800, h: 500, color: 'var(--ion-color-warning)' },
    { id: 'q3', labelKey: '@instruments/whiteboard/util.template.fourQuadrant.q3', hintKey: '@instruments/whiteboard/util.template.fourQuadrant.q3Hint', x: 0,   y: 500, w: 800, h: 500, color: 'var(--ion-color-tertiary)' },
    { id: 'q4', labelKey: '@instruments/whiteboard/util.template.fourQuadrant.q4', hintKey: '@instruments/whiteboard/util.template.fourQuadrant.q4Hint', x: 800, y: 500, w: 800, h: 500, color: 'var(--ion-color-medium)' },
  ],
  defaultItems: [],
};

/** SWOT on a free canvas: same quadrant order as the `SWOT_GRID` instrument. Zone ids are unique across all templates. */
export const SWOT_WHITEBOARD: WhiteboardTemplate = {
  key: 'swot',
  labelKey: '@instruments/whiteboard/util.template.swot.label',
  descriptionKey: '@instruments/whiteboard/util.template.swot.desc',
  backgroundUrl: '',
  width: 1600,
  height: 1000,
  zones: [
    { id: 'swot-strengths', labelKey: '@instruments/whiteboard/util.template.swot.strengths', hintKey: '@instruments/whiteboard/util.template.swot.strengthsHint', x: 0, y: 0, w: 800, h: 500, color: 'var(--ion-color-success)' },
    { id: 'swot-weaknesses', labelKey: '@instruments/whiteboard/util.template.swot.weaknesses', hintKey: '@instruments/whiteboard/util.template.swot.weaknessesHint', x: 800, y: 0, w: 800, h: 500, color: 'var(--ion-color-warning)' },
    { id: 'swot-opportunities', labelKey: '@instruments/whiteboard/util.template.swot.opportunities', hintKey: '@instruments/whiteboard/util.template.swot.opportunitiesHint', x: 0, y: 500, w: 800, h: 500, color: 'var(--ion-color-tertiary)' },
    { id: 'swot-threats', labelKey: '@instruments/whiteboard/util.template.swot.threats', hintKey: '@instruments/whiteboard/util.template.swot.threatsHint', x: 800, y: 500, w: 800, h: 500, color: 'var(--ion-color-danger)' },
  ],
  defaultItems: [],
};

/** Eisenhower on a free canvas: columns urgent / not urgent, rows important / not important, as in `EISENHOWER_GRID`. */
export const EISENHOWER_WHITEBOARD: WhiteboardTemplate = {
  key: 'eisenhower',
  labelKey: '@instruments/whiteboard/util.template.eisenhower.label',
  descriptionKey: '@instruments/whiteboard/util.template.eisenhower.desc',
  backgroundUrl: '',
  width: 1600,
  height: 1000,
  zones: [
    { id: 'eisenhower-do', labelKey: '@instruments/whiteboard/util.template.eisenhower.do', hintKey: '@instruments/whiteboard/util.template.eisenhower.doHint', x: 0, y: 0, w: 800, h: 500, color: 'var(--ion-color-danger)' },
    { id: 'eisenhower-schedule', labelKey: '@instruments/whiteboard/util.template.eisenhower.schedule', hintKey: '@instruments/whiteboard/util.template.eisenhower.scheduleHint', x: 800, y: 0, w: 800, h: 500, color: 'var(--ion-color-success)' },
    { id: 'eisenhower-delegate', labelKey: '@instruments/whiteboard/util.template.eisenhower.delegate', hintKey: '@instruments/whiteboard/util.template.eisenhower.delegateHint', x: 0, y: 500, w: 800, h: 500, color: 'var(--ion-color-warning)' },
    { id: 'eisenhower-delete', labelKey: '@instruments/whiteboard/util.template.eisenhower.delete', hintKey: '@instruments/whiteboard/util.template.eisenhower.deleteHint', x: 800, y: 500, w: 800, h: 500, color: 'var(--ion-color-medium)' },
  ],
  defaultItems: [],
};

/**
 * The BCG matrix: columns relative market share (high on the left, as in the original), rows market growth.
 * The axes run along the top and the left.
 */
export const BCG_WHITEBOARD: WhiteboardTemplate = {
  key: 'bcg',
  labelKey: '@instruments/whiteboard/util.template.bcg.label',
  descriptionKey: '@instruments/whiteboard/util.template.bcg.desc',
  backgroundUrl: '',
  width: 1130,
  height: 910,
  zones: [
    { id: 'bcg-stars', labelKey: '@instruments/whiteboard/util.template.bcg.stars', hintKey: '@instruments/whiteboard/util.template.bcg.starsHint', symbol: '⭐', x: 70, y: 70, w: 520, h: 410, color: '#3fa9d0' },
    { id: 'bcg-question-marks', labelKey: '@instruments/whiteboard/util.template.bcg.questionMarks', hintKey: '@instruments/whiteboard/util.template.bcg.questionMarksHint', symbol: '❓', x: 590, y: 70, w: 520, h: 410, color: '#ee8350' },
    { id: 'bcg-cash-cows', labelKey: '@instruments/whiteboard/util.template.bcg.cashCows', hintKey: '@instruments/whiteboard/util.template.bcg.cashCowsHint', symbol: '🐄', x: 70, y: 480, w: 520, h: 410, color: '#7a72c4' },
    { id: 'bcg-dogs', labelKey: '@instruments/whiteboard/util.template.bcg.dogs', hintKey: '@instruments/whiteboard/util.template.bcg.dogsHint', symbol: '🐕', x: 590, y: 480, w: 520, h: 410, color: '#2f9299' },
  ],
  captions: [
    { id: 'bcg-share', labelKey: '@instruments/whiteboard/util.template.bcg.share', x: 70, y: 4, w: 1040, h: 34, isAxis: true, arrow: 'start' },
    { id: 'bcg-share-high', labelKey: '@instruments/whiteboard/util.template.bcg.high', x: 70, y: 40, w: 520, h: 26 },
    { id: 'bcg-share-low', labelKey: '@instruments/whiteboard/util.template.bcg.low', x: 590, y: 40, w: 520, h: 26 },
    { id: 'bcg-growth', labelKey: '@instruments/whiteboard/util.template.bcg.growth', x: 4, y: 70, w: 34, h: 820, isVertical: true, isAxis: true, arrow: 'end' },
    { id: 'bcg-growth-high', labelKey: '@instruments/whiteboard/util.template.bcg.high', x: 40, y: 70, w: 26, h: 410, isVertical: true },
    { id: 'bcg-growth-low', labelKey: '@instruments/whiteboard/util.template.bcg.low', x: 40, y: 480, w: 26, h: 410, isVertical: true },
  ],
  defaultItems: [],
};

/** The v1 template catalogue (code constants; tenant/CMS overrides can layer on later). */
export const WHITEBOARD_TEMPLATES: WhiteboardTemplate[] = [
  BLANK_WHITEBOARD, FOUR_QUADRANT_WHITEBOARD, SWOT_WHITEBOARD, EISENHOWER_WHITEBOARD, BCG_WHITEBOARD,
];

/** Resolve a template by key. Unknown keys (incl. `''`) fall back to the blank canvas. */
export function getWhiteboardTemplate(key: string): WhiteboardTemplate {
  return WHITEBOARD_TEMPLATES.find(template => template.key === key) ?? BLANK_WHITEBOARD;
}

/**
 * The i18n keys of everything a template writes on its canvas, by zone or caption id
 * (an explanation: `<zone id>.hint`).
 */
export function getTemplateTextKeys(templates: readonly WhiteboardTemplate[] = WHITEBOARD_TEMPLATES): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const template of templates) {
    for (const zone of template.zones) {
      keys[zone.id] = zone.labelKey;
      if (zone.hintKey) keys[zone.id + '.hint'] = zone.hintKey;
    }
    for (const caption of template.captions ?? []) keys[caption.id] = caption.labelKey;
  }
  return keys;
}
