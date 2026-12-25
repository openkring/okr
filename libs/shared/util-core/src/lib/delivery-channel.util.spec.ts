import { describe, expect, it } from 'vitest';
import { DeliveryChannel } from '@okr/shared-models';
import { isOrgRecipient, isProspectRecipient, mailingChannels, orgRecipientKey, recipientParentKey, toDeliveryChannels, toEditableChannels } from './delivery-channel.util';

describe('toDeliveryChannels', () => {
  it('maps the legacy numeric DeliveryType values', () => {
    expect(toDeliveryChannels(0)).toEqual([DeliveryChannel.Post]);          // Mail
    expect(toDeliveryChannels(1)).toEqual([DeliveryChannel.Email]);         // EmailAttachment
    expect(toDeliveryChannels(2)).toEqual([DeliveryChannel.Email]);         // SmsNotification -> email
    expect(toDeliveryChannels(3)).toEqual([DeliveryChannel.Email]);         // EmailNotification
    expect(toDeliveryChannels(4)).toEqual([DeliveryChannel.Chat]);          // InAppNotification
  });

  it('falls back to the default for missing or unknown input', () => {
    expect(toDeliveryChannels(undefined)).toEqual([DeliveryChannel.Email, DeliveryChannel.Chat]);
    expect(toDeliveryChannels(null)).toEqual([DeliveryChannel.Email, DeliveryChannel.Chat]);
    expect(toDeliveryChannels(99)).toEqual([DeliveryChannel.Email, DeliveryChannel.Chat]);
    expect(toDeliveryChannels('nonsense')).toEqual([DeliveryChannel.Email, DeliveryChannel.Chat]);
    expect(toDeliveryChannels([])).toEqual([DeliveryChannel.Email, DeliveryChannel.Chat]);
  });

  it('accepts a single textual channel', () => {
    expect(toDeliveryChannels('post')).toEqual([DeliveryChannel.Post]);
    expect(toDeliveryChannels('chat')).toEqual([DeliveryChannel.Chat]);
  });

  it('drops the retired signal channel', () => {
    expect(toDeliveryChannels(['signal', 'email'])).toEqual([DeliveryChannel.Email]);
    expect(toDeliveryChannels('signal')).toEqual([DeliveryChannel.Email, DeliveryChannel.Chat]);
  });

  it('passes a valid list through, de-duplicated and in canonical order', () => {
    expect(toDeliveryChannels(['chat', 'post'])).toEqual([DeliveryChannel.Post, DeliveryChannel.Chat]);
    expect(toDeliveryChannels(['email', 'email'])).toEqual([DeliveryChannel.Email]);
  });

  it('drops unknown entries but keeps the valid ones', () => {
    expect(toDeliveryChannels(['email', 'fax'])).toEqual([DeliveryChannel.Email]);
  });
});

describe('toEditableChannels', () => {
  it('converts a legacy numeric value', () => {
    expect(toEditableChannels(0)).toEqual([DeliveryChannel.Post]);
  });

  it('falls back to the default for undefined', () => {
    expect(toEditableChannels(undefined)).toEqual([DeliveryChannel.Email, DeliveryChannel.Chat]);
  });

  it('passes a valid array through unchanged', () => {
    expect(toEditableChannels([DeliveryChannel.Post, DeliveryChannel.Chat])).toEqual([DeliveryChannel.Post, DeliveryChannel.Chat]);
  });

  it('passes an empty array through unchanged, unlike toDeliveryChannels', () => {
    expect(toEditableChannels([])).toEqual([]);
  });

  it('passes an array with an unknown entry through unchanged', () => {
    expect(toEditableChannels(['fax'])).toEqual(['fax']);
  });
});

describe('mailingChannels', () => {
  const base = { personKey: 'p', hasAccount: true, hasEmail: true, hasPostal: true };

  it('takes the profile choice of an account, in column order', () => {
    expect(mailingChannels({ ...base, settings: { newsDelivery: ['email', 'chat'] } }))
      .toEqual({ personKey: 'p', possible: ['chat', 'email', 'post'], initial: ['chat', 'email'] });
  });

  it('drops a profile choice that is not possible', () => {
    expect(mailingChannels({ ...base, hasPostal: false, settings: { newsDelivery: ['post'] } }).initial).toEqual([]);
  });

  it('treats a retired signal choice like no choice: the profile default', () => {
    expect(mailingChannels({ ...base, settings: { newsDelivery: ['signal'] } }).initial).toEqual(['chat', 'email']);
  });

  it('reads a legacy numeric profile value', () => {
    expect(mailingChannels({ ...base, settings: { newsDelivery: 0 } }).initial).toEqual(['post']);
  });

  it('ticks nothing when news is switched off, but still offers every way (spec 1.241)', () => {
    const off = mailingChannels({ ...base, settings: { notifications: { news: [] } } });
    expect(off.initial).toEqual([]);
    expect(off.possible).toEqual(['chat', 'email', 'post']);
  });

  it('defaults a person without account to email, else post, else nothing', () => {
    const none = { personKey: 'p', hasAccount: false, hasEmail: false, hasPostal: false };
    expect(mailingChannels({ ...none, hasEmail: true, hasPostal: true, settings: { newsDelivery: ['chat'] } }))
      .toEqual({ personKey: 'p', possible: ['email', 'post'], initial: ['email'] });
    expect(mailingChannels({ ...none, hasPostal: true }).initial).toEqual(['post']);
    expect(mailingChannels(none)).toEqual({ personKey: 'p', possible: [], initial: [] });
  });
});

describe('recipient keys', () => {
  it('keeps a bare person okey as a person', () => {
    expect(isOrgRecipient('p1')).toBe(false);
    expect(recipientParentKey('p1')).toBe('person.p1');
  });

  it('marks an org with the org. prefix', () => {
    expect(orgRecipientKey('o1')).toBe('org.o1');
    expect(isOrgRecipient('org.o1')).toBe(true);
    expect(recipientParentKey('org.o1')).toBe('org.o1');
  });

  it('keeps a household key as it is: a household has no address of its own (spec 1.168)', () => {
    expect(recipientParentKey('household.h1')).toBe('household.h1');
  });

  it('keeps a prospect key as it is: its addresses hang on prospect.<okey> (spec 1.192 §6.4)', () => {
    expect(isProspectRecipient('prospect.p1')).toBe(true);
    expect(isProspectRecipient('p1')).toBe(false);
    expect(isProspectRecipient('org.o1')).toBe(false);
    expect(recipientParentKey('prospect.p1')).toBe('prospect.p1');
  });
});
