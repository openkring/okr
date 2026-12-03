import { describe, expect, it } from 'vitest';
import { UhuRequestModel } from '@okr/shared-models';
import { DateFormat, subDuration } from '@okr/shared-util-core';
import { getMaintenanceAction } from './uhu-maintenance.util';

const today = '20261129';
const ago = (days: number) => subDuration(today, { days }, DateFormat.StoreDate) + '090000';
const req = (patch: Partial<UhuRequestModel>) => Object.assign(new UhuRequestModel(), patch);

describe('getMaintenanceAction', () => {
  it('requested', () => {
    expect(getMaintenanceAction(req({ createdAt: ago(4) }), today)).toBeUndefined();
    expect(getMaintenanceAction(req({ createdAt: ago(5) }), today)).toBe('remindExpiry');
    expect(getMaintenanceAction(req({ createdAt: ago(6) }), today)).toBeUndefined();
    expect(getMaintenanceAction(req({ createdAt: ago(7) }), today)).toBe('expire');
    expect(getMaintenanceAction(req({ createdAt: ago(20) }), today)).toBe('expire');
  });
  it('done', () => {
    expect(getMaintenanceAction(req({ state: 'done', doneAt: ago(29) }), today)).toBeUndefined();
    expect(getMaintenanceAction(req({ state: 'done', doneAt: ago(30) }), today)).toBe('close');
  });
  it('finished requests lose the contact sub-document', () => {
    for (const state of ['declined', 'cancelled', 'expired', 'closed'] as const) {
      expect(getMaintenanceAction(req({ state }), today)).toBe('deleteContact');
    }
  });
  it('leaves accepted and requests without a date alone', () => {
    expect(getMaintenanceAction(req({ state: 'accepted', createdAt: ago(40) }), today)).toBeUndefined();
    expect(getMaintenanceAction(req({ createdAt: '' }), today)).toBeUndefined();
  });
});
