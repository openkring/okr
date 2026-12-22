import { describe, expect, it } from 'vitest';

import { ChatSettingsFormModel, chatSettingsValidations } from './chat-settings.validations';

const base: ChatSettingsFormModel = { postPolicy: 'all', notifyType: 'memberOnly', chatMode: 'shared' };

describe('chatSettingsValidations', () => {
  it.each(['all', 'privileged'] as const)('accepts postPolicy %s', (postPolicy) => {
    expect(chatSettingsValidations({ ...base, postPolicy }).isValid()).toBe(true);
  });

  it.each(['memberOnly', 'membersAndMatchingVisibility'] as const)('accepts notifyType %s', (notifyType) => {
    expect(chatSettingsValidations({ ...base, notifyType }).isValid()).toBe(true);
  });

  it.each(['shared', 'ask'] as const)('accepts chatMode %s', (chatMode) => {
    expect(chatSettingsValidations({ ...base, chatMode }).isValid()).toBe(true);
  });

  it('rejects chatMode members', () => {
    const result = chatSettingsValidations({ ...base, chatMode: 'members' as never });
    expect(result.hasErrors('chatMode')).toBe(true);
  });

  it('rejects unknown postPolicy and notifyType', () => {
    expect(chatSettingsValidations({ ...base, postPolicy: 'nobody' as never }).hasErrors('postPolicy')).toBe(true);
    expect(chatSettingsValidations({ ...base, notifyType: '' as never }).hasErrors('notifyType')).toBe(true);
  });
});
