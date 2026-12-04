import { describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), FieldPath: class {}, serverTimestamp: vi.fn() }));
vi.mock('@okr/shared-config', () => ({ ENV: 'ENV' }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));

import { inject } from '@angular/core';
import { UserKeysService } from './user-keys.service';

function makeService(read: (path: string) => Promise<unknown>) {
  const fs = { readObjectStrict: vi.fn(read) };
  (inject as ReturnType<typeof vi.fn>).mockImplementation((token: unknown) => (token === 'ENV' ? { tenantId: 'scs' } : fs));
  return new UserKeysService();
}

describe('UserKeysService strict reads', () => {
  it('mine: null from the server = no keys; a document comes back with okey', async () => {
    expect(await makeService(async () => null).mine('p1')).toBeUndefined();
    expect(await makeService(async () => ({ keyset: {} })).mine('p1')).toMatchObject({ okey: 'p1' });
  });

  it('mine and of reject on a read error instead of reporting «no keys»', async () => {
    const svc = makeService(async () => {
      throw new Error('unavailable');
    });
    await expect(svc.mine('p1')).rejects.toThrow('unavailable');
    await expect(svc.of(['p1'])).rejects.toThrow('unavailable');
  });

  it('of leaves out persons without keys', async () => {
    const svc = makeService(async (path) => (path.endsWith('/p1') ? { keyset: {} } : null));
    expect(Object.keys(await svc.of(['p1', 'p2', 'p1']))).toEqual(['p1']);
  });
});
