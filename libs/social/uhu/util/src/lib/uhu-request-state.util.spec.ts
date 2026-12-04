import { describe, expect, it } from 'vitest';
import { UhuHelperModel, UhuRequestModel } from '@okr/shared-models';
import { UHU_LIMITS, applyUhuTransition, checkSendRequest, getUhuRequestActions, isClientTransition } from './uhu-request-state.util';

const req = (patch: Partial<UhuRequestModel> = {}): UhuRequestModel => Object.assign(new UhuRequestModel(), patch);
const helper = (patch: Partial<UhuHelperModel> = {}): UhuHelperModel => Object.assign(new UhuHelperModel(), { personKey: 'h1' }, patch);
const send = (over: Partial<Parameters<typeof checkSendRequest>[0]> = {}) =>
  checkSendRequest({ requesterPersonKey: 'p1', requesterTenant: 'scs', helper: helper(), requesterOpen: 0, helperOpen: 0, ...over });

describe('getUhuRequestActions', () => {
  it('requested', () => {
    expect(getUhuRequestActions(req(), 'helper', false)).toEqual(['accept', 'decline', 'report']);
    expect(getUhuRequestActions(req(), 'requester', false)).toEqual(['cancel', 'report']);
  });
  it('accepted', () => {
    expect(getUhuRequestActions(req({ state: 'accepted' }), 'helper', false)).toEqual(['done', 'report']);
    expect(getUhuRequestActions(req({ state: 'accepted' }), 'requester', false)).toEqual(['cancel', 'done', 'report']);
  });
  it('done', () => {
    const done = req({ state: 'done' });
    expect(getUhuRequestActions(done, 'requester', false)).toEqual(['thank', 'rate', 'report']);
    expect(getUhuRequestActions(done, 'requester', true)).toEqual(['thank', 'report']);
    expect(getUhuRequestActions(req({ state: 'done', thankedAt: '20261129120000' }), 'requester', false)).toEqual(['rate', 'report']);
    expect(getUhuRequestActions(done, 'helper', false)).toEqual(['report']);
  });
});

describe('applyUhuTransition', () => {
  it('sets state and timestamps without mutating', () => {
    const r = req();
    expect(applyUhuTransition(r, 'decline', '20261129120000')).toMatchObject({ state: 'declined', answeredAt: '20261129120000' });
    expect(applyUhuTransition(r, 'cancel', 'x').state).toBe('cancelled');
    expect(applyUhuTransition(r, 'done', '20261129120000')).toMatchObject({ state: 'done', doneAt: '20261129120000' });
    expect(r.state).toBe('requested');
  });
});

describe('isClientTransition', () => {
  it('allows only the rule pairs', () => {
    expect(isClientTransition('requested', 'declined', 'helper')).toBe(true);
    expect(isClientTransition('requested', 'declined', 'requester')).toBe(false);
    expect(isClientTransition('requested', 'cancelled', 'requester')).toBe(true);
    expect(isClientTransition('accepted', 'cancelled', 'requester')).toBe(true);
    expect(isClientTransition('accepted', 'cancelled', 'helper')).toBe(false);
    expect(isClientTransition('accepted', 'done', 'helper')).toBe(true);
    expect(isClientTransition('accepted', 'done', 'requester')).toBe(true);
    expect(isClientTransition('requested', 'accepted', 'helper')).toBe(false);
  });
});

describe('checkSendRequest', () => {
  it('checks in order', () => {
    expect(send({ helper: helper({ personKey: 'p1' }) })).toBe('self');
    expect(send({ helper: helper({ isPaused: true }) })).toBe('paused');
    expect(send({ helper: helper({ level: '2ls', tenants: ['abc'] }) })).toBe('otherTenant');
    expect(send({ requesterOpen: UHU_LIMITS.requesterOpen })).toBe('tooManyOpen');
    expect(send({ helperOpen: UHU_LIMITS.helperOpen })).toBe('helperFull');
    expect(send({ requesterOpen: 2, helperOpen: 9 })).toBe('ok');
    expect(send({ helper: helper({ level: '2ls', tenants: ['scs'] }) })).toBe('ok');
  });
});
