import { describe, expect, it } from 'vitest';

import { DeliveryChannel } from '@okr/shared-models';

import { channelsFrom } from './delivery-prefs';

const [P, E, C] = [DeliveryChannel.Post, DeliveryChannel.Email, DeliveryChannel.Chat];

describe('channelsFrom (spec 1.241 §8)', () => {
  it('takes the user settings, an empty list included', () => {
    expect(channelsFrom({ notifications: { news: [] } }, { notifications: { news: ['post'] } }, 'news')).toEqual([]);
  });

  it('takes the tenant settings when there is no account', () => {
    expect(channelsFrom(undefined, { notifications: { news: ['post'] } }, 'news')).toEqual([P]);
  });

  it('maps an app-config that still has only the old fields', () => {
    expect(channelsFrom(undefined, { newsDelivery: 0, invoiceDelivery: ['email'] }, 'news')).toEqual([P]);
    expect(channelsFrom(undefined, { newsDelivery: 0, invoiceDelivery: ['email'] }, 'invoice')).toEqual([E]);
  });

  it('gives the default without an account when the tenant default is off', () => {
    expect(channelsFrom(undefined, { notifications: { news: [] } }, 'news')).toEqual([E, C]);
  });

  it('gives the default when there is neither', () => {
    expect(channelsFrom(undefined, undefined, 'news')).toEqual([E, C]);
  });
});
