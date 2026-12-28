import { AppConfig, DeliveryChannel, GroupModel, OrgModel, defaultNotifications } from '@okr/shared-models';
import { notificationSettingsOf } from '@okr/shared-util-core';
import { describe, expect, it } from 'vitest';

import { appConfigFrom, defaultGroupOf, defaultOrgOf } from './app-config.util';

describe('appConfigFrom', () => {
  it('is the class default with the generated logo while nothing is loaded', () => {
    const config = appConfigFrom('kwa', undefined);
    expect(config.logoUrl).toBe('tenant/kwa/logo/logo-master.png');
    expect(config.notifications).toEqual(defaultNotifications());
  });

  it('lets the stored values win over the class defaults', () => {
    expect(appConfigFrom('kwa', { appName: 'KWA' } as AppConfig)).toMatchObject({ appName: 'KWA', enabledLanguages: new AppConfig('kwa').enabledLanguages });
  });

  it('does not hide the old delivery fields of a document without notifications behind the class default', () => {
    const loaded = { newsDelivery: ['email'], invoiceDelivery: ['post'] } as unknown as AppConfig;
    const config = appConfigFrom('kwa', loaded);
    expect(config.notifications).toEqual(notificationSettingsOf(loaded));
    expect(config.notifications.invitation).toEqual([DeliveryChannel.Email]);
  });

  it('keeps stored notifications, a source that is off included', () => {
    const notifications = { ...defaultNotifications(), event: [] };
    expect(appConfigFrom('kwa', { notifications } as unknown as AppConfig).notifications).toEqual(notifications);
  });
});

describe('the default org and group of a tenant', () => {
  const orgs = new Map(['shared', 'sc7'].map(okey => [okey, Object.assign(new OrgModel('t'), { okey })]));
  const groups = new Map(['sc7_eigentumer', 'shared'].map(okey => [okey, Object.assign(new GroupModel('t'), { okey })]));

  it('takes the org named by ownerOrgId, whatever its id', () => {
    expect(defaultOrgOf(orgs, 'shared', 'bkg')?.okey).toBe('shared');
    expect(defaultGroupOf(orgs, groups, 'shared')).toBeUndefined();
  });

  it('knows a group as default and keeps the org with the tenant id', () => {
    expect(defaultGroupOf(orgs, groups, 'sc7_eigentumer')?.okey).toBe('sc7_eigentumer');
    expect(defaultOrgOf(orgs, 'sc7_eigentumer', 'sc7')?.okey).toBe('sc7');
  });

  it('has neither when nothing matches', () => {
    expect(defaultOrgOf(orgs, undefined, 'kring')).toBeUndefined();
    expect(defaultGroupOf(orgs, groups, '')).toBeUndefined();
  });
});
