import { describe, expect, it, vi } from 'vitest';
import { ResponsibilityModel } from '@okr/shared-models';
import { runMailAliasSweep, SWEEP_BUDGET_MS, type AliasRow, type SweepIo } from './alias-sweep';
import { InfomaniakError } from './infomaniak-client';

const role = (okey: string, tenant = 't'): ResponsibilityModel =>
  Object.assign(new ResponsibilityModel(tenant), { okey, hasManagedAlias: true });

const row = (okey: string, patch: Partial<AliasRow> = {}): AliasRow => ({ okey, tenants: ['t'], state: 'active', ...patch });

const io = (
  rs: ResponsibilityModel[], sync: SweepIo['sync'], clock: SweepIo['clock'] = () => 0,
  rows: AliasRow[] = rs.map((r) => row(r.okey, { tenants: r.tenants })), single: Record<string, ResponsibilityModel> = {},
): SweepIo => ({
  responsibilities: async () => rs,
  aliasRows: async () => rows,
  responsibility: async (okey) => single[okey],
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

  it('revisits an alias whose responsibility is no longer managed', async () => {
    const off = Object.assign(role('a'), { hasManagedAlias: false });
    const sync = vi.fn(async () => undefined);
    await runMailAliasSweep(new Date(), io([], sync, () => 0, [row('a')], { a: off }));
    expect(sync.mock.calls.map((c) => c[0])).toEqual([off]);
  });

  it('syncs an archived stand-in when the responsibility is gone', async () => {
    const sync = vi.fn(async (_r: ResponsibilityModel) => undefined);
    await runMailAliasSweep(new Date(), io([], sync, () => 0, [row('gone', { tenants: ['t2'] })]));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls[0][0]).toMatchObject({ okey: 'gone', tenants: ['t2'], isArchived: true, hasManagedAlias: false });
  });

  it('does not sync a row twice when its responsibility is still managed', async () => {
    const sync = vi.fn(async () => undefined);
    await runMailAliasSweep(new Date(), io([role('a')], sync));
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('skips an archived responsibility whose alias is already disabled or absent', async () => {
    const sync = vi.fn(async () => undefined);
    const archived = Object.assign(role('a'), { isArchived: true });
    await runMailAliasSweep(new Date(), io([archived], sync, () => 0, []));
    expect(sync).not.toHaveBeenCalled();
  });

  it('syncs an archived responsibility whose alias is still active', async () => {
    const sync = vi.fn(async () => undefined);
    const archived = Object.assign(role('a'), { isArchived: true });
    await runMailAliasSweep(new Date(), io([archived], sync));
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('stops at a retryable error while revisiting unmanaged aliases', async () => {
    const sync = vi.fn(async () => { throw new InfomaniakError('slow', 429, true, false); });
    await expect(runMailAliasSweep(new Date(), io([], sync, () => 0, [row('x'), row('y')]))).resolves.toBeUndefined();
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('switches off a multi-tenant responsibility using only the mail tenant of its alias row', async () => {
    const multi = Object.assign(role('m'), { tenants: ['b', 'a'] });
    const seen: string[] = [];
    const base = io([multi], vi.fn(async () => undefined), () => 0, [row('m', { tenants: ['a'] })]);
    const sync = vi.fn(async (_r: ResponsibilityModel, _m: unknown) => undefined);
    await runMailAliasSweep(new Date(), { ...base, sync, tenantMail: async (t) => { seen.push(t); return { mailHostingId: '1', emailDomain: 'club.ch' }; } });
    expect(seen).toEqual(['a']);
    expect(sync.mock.calls[0][0]).toMatchObject({ okey: 'm', tenants: ['a'], isArchived: true, hasManagedAlias: false });
  });

  it('passes no mail hosting when the alias row of a multi-tenant responsibility is not single-tenant', async () => {
    const multi = Object.assign(role('m'), { tenants: ['b', 'a'] });
    const sync = vi.fn(async (_r: ResponsibilityModel, _m: unknown) => undefined);
    const tenantMail = vi.fn(async () => ({ mailHostingId: '1', emailDomain: 'club.ch' }));
    await runMailAliasSweep(new Date(), { ...io([multi], sync, () => 0, [row('m', { tenants: ['b', 'a'] })]), tenantMail });
    expect(tenantMail).not.toHaveBeenCalled();
    expect(sync.mock.calls[0][1]).toEqual({ mailHostingId: '', emailDomain: '' });
    expect(sync.mock.calls[0][0]).toMatchObject({ isArchived: true, hasManagedAlias: false });
  });

  it('does nothing for a multi-tenant responsibility without an alias row', async () => {
    const sync = vi.fn(async () => undefined);
    await runMailAliasSweep(new Date(), io([Object.assign(role('m'), { tenants: ['b', 'a'] })], sync, () => 0, []));
    expect(sync).not.toHaveBeenCalled();
  });

  it('removes the alias under the row tenant first when the responsibility moved to another tenant', async () => {
    const moved = role('m', 'b');
    const seen: string[] = [];
    const sync = vi.fn(async (_r: ResponsibilityModel, _m: unknown) => ({ state: 'disabled', providerId: '' }));
    const base = io([moved], sync, () => 0, [row('m', { tenants: ['a'] })]);
    await runMailAliasSweep(new Date(), { ...base, tenantMail: async (t) => { seen.push(t); return { mailHostingId: `${t}-host`, emailDomain: 'club.ch' }; } });
    expect(sync.mock.calls.map((c) => [c[0].tenants, (c[1] as { mailHostingId: string }).mailHostingId, c[0].isArchived])).toEqual([[['a'], 'a-host', true], [['b'], 'b-host', false]]);
  });

  it('runs no step at all when the row tenant has no mail hosting', async () => {
    const moved = role('m', 'b');
    const sync = vi.fn(async (_r: ResponsibilityModel, _m: unknown) => ({ state: 'disabled', providerId: '' }));
    const base = io([moved], sync, () => 0, [row('m', { tenants: ['a'] })]);
    await runMailAliasSweep(new Date(), { ...base, tenantMail: async (t) => (t === 'a' ? undefined : { mailHostingId: 'b-host', emailDomain: 'club.ch' }) });
    expect(sync).not.toHaveBeenCalled();
  });

  it('runs the second step only when the first left the alias disabled without a providerId', async () => {
    const moved = role('m', 'b');
    const sync = vi.fn(async (_r: ResponsibilityModel, _m: unknown) => ({ state: 'active', providerId: 'old-9' }));
    await runMailAliasSweep(new Date(), io([moved], sync, () => 0, [row('m', { tenants: ['a'] })]));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls[0][0].isArchived).toBe(true);
  });
});
