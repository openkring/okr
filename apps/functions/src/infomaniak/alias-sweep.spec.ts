import { describe, expect, it, vi } from 'vitest';
import { ResponsibilityModel } from '@okr/shared-models';
import { runMailAliasSweep, SWEEP_BUDGET_MS, type SweepIo } from './alias-sweep';
import { InfomaniakError } from './infomaniak-client';

const role = (okey: string, tenant = 't'): ResponsibilityModel =>
  Object.assign(new ResponsibilityModel(tenant), { okey, hasManagedAlias: true });

const io = (rs: ResponsibilityModel[], sync: SweepIo['sync'], clock: SweepIo['clock'] = () => 0): SweepIo => ({
  responsibilities: async () => rs,
  tenantMail: async (t) => (t === 'none' ? undefined : { mailHostingId: '1', emailDomain: 'club.ch' }),
  sync,
  clock,
});

describe('runMailAliasSweep', () => {
  it('stops at the first retryable provider error and resolves', async () => {
    const sync = vi.fn(async (r: ResponsibilityModel) => {
      if (r.okey === 'b') throw new InfomaniakError('rate limited', 429, true, false);
    });
    await expect(runMailAliasSweep(new Date(), io([role('a'), role('b'), role('c')], sync))).resolves.toBeUndefined();
    expect(sync.mock.calls.map((c) => c[0].okey)).toEqual(['a', 'b']);
  });

  it('carries on after a non-retryable or non-provider error', async () => {
    const sync = vi.fn(async (r: ResponsibilityModel) => {
      if (r.okey === 'a') throw new InfomaniakError('bad', 422, false, false);
      if (r.okey === 'b') throw new Error('firestore down');
    });
    await runMailAliasSweep(new Date(), io([role('a'), role('b'), role('c')], sync));
    expect(sync.mock.calls.map((c) => c[0].okey)).toEqual(['a', 'b', 'c']);
  });

  it('skips tenants without mail hosting', async () => {
    const sync = vi.fn(async () => undefined);
    await runMailAliasSweep(new Date(), io([role('a', 'none'), role('b')], sync));
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('stops when the time budget is used up', async () => {
    let t = 0;
    const sync = vi.fn(async () => { t += SWEEP_BUDGET_MS / 2 + 1; });
    await runMailAliasSweep(new Date(), io([role('a'), role('b'), role('c')], sync, () => t));
    expect(sync).toHaveBeenCalledTimes(3 - 1);
  });
});
