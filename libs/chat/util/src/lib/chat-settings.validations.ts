import { enforce, staticSuite, test } from 'vest';

/** Scoped key — `okr-error-note` resolves a bare key against the app's main bundle, which has none of these. */
const VPFX = '@chat/feature.validation.';

export const CHAT_SETTINGS_POST_POLICIES = ['all', 'privileged'] as const;
export const CHAT_SETTINGS_NOTIFY_TYPES = ['memberOnly', 'membersAndMatchingVisibility'] as const;
/**
 * «Chat-Einstellungen» of a hidden group (club chat, support): who may post and who is notified. The chat mode is
 * fixed (club chat `shared`, support `ask`) and not editable.
 */
export interface ChatSettingsFormModel {
  postPolicy: (typeof CHAT_SETTINGS_POST_POLICIES)[number];
  notifyType: (typeof CHAT_SETTINGS_NOTIFY_TYPES)[number];
}

/** Each field must hold one of the values the select offers. */
export const chatSettingsValidations = staticSuite((model: ChatSettingsFormModel) => {
  test('postPolicy', VPFX + 'chatSettingsInvalid', () => {
    enforce((CHAT_SETTINGS_POST_POLICIES as readonly string[]).includes(model.postPolicy)).isTruthy();
  });
  test('notifyType', VPFX + 'chatSettingsInvalid', () => {
    enforce((CHAT_SETTINGS_NOTIFY_TYPES as readonly string[]).includes(model.notifyType)).isTruthy();
  });
});

/** The fields to write: only those the user changed. */
export function chatSettingsPatch(seeded: ChatSettingsFormModel, edited: ChatSettingsFormModel): Partial<ChatSettingsFormModel> {
  const patch: Partial<ChatSettingsFormModel> = {};
  if (edited.postPolicy !== seeded.postPolicy) patch.postPolicy = edited.postPolicy;
  if (edited.notifyType !== seeded.notifyType) patch.notifyType = edited.notifyType;
  return patch;
}
