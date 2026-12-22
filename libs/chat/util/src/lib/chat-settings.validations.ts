import { enforce, staticSuite, test } from 'vest';

/** Scoped key — `okr-error-note` resolves a bare key against the app's main bundle, which has none of these. */
const VPFX = '@chat/feature.validation.';

export const CHAT_SETTINGS_POST_POLICIES = ['all', 'privileged'] as const;
export const CHAT_SETTINGS_NOTIFY_TYPES = ['memberOnly', 'membersAndMatchingVisibility'] as const;
/** The two modes a hidden group may use; `members` is for closed groups and makes no sense for club chat or support. */
export const CHAT_SETTINGS_CHAT_MODES = ['shared', 'ask'] as const;

/** «Chat-Einstellungen» of a hidden group (club chat, support): the three chat fields of the group, nothing else. */
export interface ChatSettingsFormModel {
  postPolicy: (typeof CHAT_SETTINGS_POST_POLICIES)[number];
  notifyType: (typeof CHAT_SETTINGS_NOTIFY_TYPES)[number];
  chatMode: (typeof CHAT_SETTINGS_CHAT_MODES)[number];
}

/** Each field must hold one of the values the select offers. */
export const chatSettingsValidations = staticSuite((model: ChatSettingsFormModel) => {
  test('postPolicy', VPFX + 'chatSettingsInvalid', () => {
    enforce((CHAT_SETTINGS_POST_POLICIES as readonly string[]).includes(model.postPolicy)).isTruthy();
  });
  test('notifyType', VPFX + 'chatSettingsInvalid', () => {
    enforce((CHAT_SETTINGS_NOTIFY_TYPES as readonly string[]).includes(model.notifyType)).isTruthy();
  });
  test('chatMode', VPFX + 'chatSettingsInvalid', () => {
    enforce((CHAT_SETTINGS_CHAT_MODES as readonly string[]).includes(model.chatMode)).isTruthy();
  });
});

/**
 * The fields to write: `postPolicy` and `notifyType` when changed, `chatMode` only when the form offers it
 * (`includeChatMode`) AND the user changed it. A group in another mode (`members`) is never touched.
 */
export function chatSettingsPatch(
  seeded: ChatSettingsFormModel,
  edited: ChatSettingsFormModel,
  includeChatMode: boolean,
): Partial<ChatSettingsFormModel> {
  const patch: Partial<ChatSettingsFormModel> = {};
  if (edited.postPolicy !== seeded.postPolicy) patch.postPolicy = edited.postPolicy;
  if (edited.notifyType !== seeded.notifyType) patch.notifyType = edited.notifyType;
  if (includeChatMode && edited.chatMode !== seeded.chatMode) patch.chatMode = edited.chatMode;
  return patch;
}
