import { beforeEach, describe, expect, it, vi } from 'vitest';

const createProspect = vi.fn(async (_v: Record<string, unknown>) => 'PROSPECT-1');
vi.mock('../business/prospect', () => ({ createProspect: (v: Record<string, unknown>) => createProspect(v) }));

import { submitProspectForm } from './prospect-target';

/** A db that knows one group (`G1`, a live newsletter group of `kring`) and records what is set. */
const sets: { collection: string; data: Record<string, unknown> }[] = [];
const GROUPS: Record<string, Record<string, unknown>> = {
  G1: { kind: 'newsletter', isArchived: false, tenants: ['kring'], name: 'Kring Interessierte' },
  OLD: { kind: 'newsletter', isArchived: true, tenants: ['kring'], name: 'Archiviert' },
  FOREIGN: { kind: 'newsletter', isArchived: false, tenants: ['scs'], name: 'Fremd' },
};
const db = {
  collection: (name: string) => ({
    doc: (id = 'SIGNUP-1') => ({
      id,
      get: async () => ({ exists: name === 'groups' && id in GROUPS, data: () => (name === 'groups' ? GROUPS[id] : undefined) }),
      set: async (data: Record<string, unknown>) => { sets.push({ collection: name, data }); },
    }),
  }),
} as never;

const BASE = { name: 'Turnverein Musterhausen', contactName: 'Ann Müller', email: 'ann@example.ch', consent: true };
const run = (values: Record<string, unknown>, isSpam = false) =>
  submitProspectForm(db, { isSpam, tenantId: 'kring', formKey: 'demo', values, defaults: { source: 'kring.ch' }, now: new Date('2026-12-04T10:00:00Z') });
const signups = () => sets.filter((s) => s.collection === 'newsletterSignups');

describe('submitProspectForm', () => {
  beforeEach(() => { sets.length = 0; createProspect.mockClear(); });

  it('creates the prospect and one signup carrying its prospectKey when newsletter is ticked', async () => {
    const key = await run({ ...BASE, newsletter: true, groupKey: 'G1' });
    expect(key).toBe('PROSPECT-1');
    expect(signups()).toHaveLength(1);
    expect(signups()[0].data).toMatchObject({
      prospectKey: 'PROSPECT-1', groupKey: 'G1', email: 'ann@example.ch', firstName: 'Ann', lastName: 'Müller',
      tenants: ['kring'], state: 'pending',
    });
  });

  it("accepts the string 'true' for the checkbox", async () => {
    await run({ ...BASE, newsletter: 'true', groupKey: 'G1' });
    expect(signups()).toHaveLength(1);
  });

  it('stores no signup when newsletter is false or missing', async () => {
    await run({ ...BASE, newsletter: false, groupKey: 'G1' });
    await run({ ...BASE, groupKey: 'G1' });
    expect(createProspect).toHaveBeenCalledTimes(2);
    expect(signups()).toHaveLength(0);
  });

  it('creates the prospect without a signup and without an error when there is no groupKey', async () => {
    await expect(run({ ...BASE, newsletter: true })).resolves.toBe('PROSPECT-1');
    expect(signups()).toHaveLength(0);
  });

  it('creates the prospect without a signup and without an error for an empty groupKey', async () => {
    await expect(run({ ...BASE, newsletter: true, groupKey: '' })).resolves.toBe('PROSPECT-1');
    await expect(run({ ...BASE, newsletter: true, groupKey: '   ' })).resolves.toBe('PROSPECT-1');
    expect(signups()).toHaveLength(0);
  });

  it('keeps the prospect, stores no signup and raises no error when the e-mail is malformed', async () => {
    await expect(run({ ...BASE, email: 'not-an-email', newsletter: true, groupKey: 'G1' })).resolves.toBe('PROSPECT-1');
    expect(createProspect).toHaveBeenCalledTimes(1);
    expect(signups()).toHaveLength(0);
  });

  it('creates the prospect without a signup for a missing, archived or foreign group', async () => {
    for (const groupKey of ['NOPE', 'OLD', 'FOREIGN']) {
      await expect(run({ ...BASE, newsletter: true, groupKey })).resolves.toBe('PROSPECT-1');
    }
    expect(signups()).toHaveLength(0);
  });

  it('stores nothing for spam', async () => {
    const key = await run({ ...BASE, newsletter: true, groupKey: 'G1' }, true);
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(createProspect).not.toHaveBeenCalled();
    expect(sets).toHaveLength(0);
  });

  it('applies the mapping defaults over the submitted values', async () => {
    await run({ ...BASE, source: 'evil', newsletter: true, groupKey: 'G1' });
    const passed = createProspect.mock.calls[0][0];
    expect(passed['source']).toBe('kring.ch');
  });
});
