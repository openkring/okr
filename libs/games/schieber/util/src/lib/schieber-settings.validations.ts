import { enforce, staticSuite, test } from 'vest';

import { CARD_DECKS } from './schieber.deck';
import { MULTIPLIER_MODES, SchieberSettings, isTarget } from './schieber.settings';

/** Messages are scoped i18n keys; `okr-error-note` resolves them through `I18nService`. */
export const schieberSettingsValidations = staticSuite((model: SchieberSettings) => {
  test('target', '@games/schieber/feature.settings.error_target', () => {
    enforce(isTarget(model.target)).isTruthy();
  });
  test('multipliers', '@games/schieber/feature.settings.error_choice', () => {
    enforce((MULTIPLIER_MODES as readonly string[]).includes(model.multipliers)).isTruthy();
  });
  test('deck', '@games/schieber/feature.settings.error_choice', () => {
    enforce((CARD_DECKS as readonly string[]).includes(model.deck)).isTruthy();
  });
});
