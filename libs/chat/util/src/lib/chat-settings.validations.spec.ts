import { describe, expect, it } from 'vitest';

import { ChatSettingsFormModel, chatSettingsPatch, chatSettingsValidations } from './chat-settings.validations';

const base: ChatSettingsFormModel = { postPolicy: 'all', notifyType: 'memberOnly' };

describe('chatSettingsValidations', () => {
  it.each(['all', 'privileged'] as const)('accepts postPolicy %s', (postPolicy) => {
    expect(chatSettingsValidations({ ...base, postPolicy }).isValid()).toBe(true);
  });

  it.each(['memberOnly', 'membersAndMatchingVisibility'] as const)('accepts notifyType %s', (notifyType) => {
    expect(chatSettingsValidations({ ...base, notifyType }).isValid()).toBe(true);
  });

  it('rejects unknown postPolicy and notifyType', () => {
    expect(chatSettingsValidations({ ...base, postPolicy: 'nobody' as never }).hasErrors('postPolicy')).toBe(true);
    expect(chatSettingsValidations({ ...base, notifyType: '' as never }).hasErrors('notifyType')).toBe(true);
  });
});

describe('chatSettingsPatch', () => {
  it('writes nothing when nothing changed', () => {
    expect(chatSettingsPatch(base, { ...base })).toEqual({});
  });

  it('writes only the changed field', () => {
    expect(chatSettingsPatch(base, { ...base, notifyType: 'membersAndMatchingVisibility' }))
      .toEqual({ notifyType: 'membersAndMatchingVisibility' });
  });

  it('never writes a chat mode', () => {
    const edited = { ...base, postPolicy: 'privileged', chatMode: 'shared' } as ChatSettingsFormModel;
    expect(chatSettingsPatch(base, edited)).toEqual({ postPolicy: 'privileged' });
  });
});
