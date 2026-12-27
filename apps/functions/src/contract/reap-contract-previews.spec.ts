import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isExpiredPreview, runContractPreviewReap } from './reap-contract-previews';

const state = vi.hoisted(() => ({ files: [] as { name: string; metadata: { updated?: string }; delete: () => Promise<void> }[], deleted: [] as string[] }));
vi.mock('../_storage/private-bucket', () => ({ privateBucket: () => ({ getFiles: async () => [state.files] }) }));

const H = 3_600_000;
const now = Date.parse('2026-12-27T03:15:00Z');

describe('isExpiredPreview', () => {
  it('is a preview older than a day', () => {
    expect(isExpiredPreview('tenant/bkg/contract-previews/u1.pdf', now - 25 * H, now)).toBe(true);
    expect(isExpiredPreview('tenant/bkg/contract-previews/u1-signature-0f8fad5b-d9cb-469f-a165-70867728950e.pdf', now - 25 * H, now)).toBe(true);
    expect(isExpiredPreview('tenant/bkg/contract-previews/u1.docx', now - 23 * H, now)).toBe(false);
  });
  it('is never another file, however old', () => {
    for (const path of ['tenant/bkg/contracts/c1/d1.pdf', 'tenant/bkg/contracts/contract-previews/d1.pdf', 'x/tenant/bkg/contract-previews/u1.pdf',
      'tenant/contract-previews/u1.pdf', 'tenant/bkg/contract-previews/']) {
      expect(isExpiredPreview(path, 1, now)).toBe(false);
    }
  });
  it('keeps a file without a known time', () => {
    expect(isExpiredPreview('tenant/bkg/contract-previews/u1.pdf', NaN, now)).toBe(false);
    expect(isExpiredPreview('tenant/bkg/contract-previews/u1.pdf', 0, now)).toBe(false);
  });
});

describe('runContractPreviewReap', () => {
  const add = (name: string, ageHours: number | undefined, fails = false) => state.files.push({
    name, metadata: ageHours === undefined ? {} : { updated: new Date(Date.now() - ageHours * H).toISOString() },
    delete: async () => {
      if (fails) throw new Error('unavailable');
      state.deleted.push(name);
    },
  });
  beforeEach(() => { state.files = []; state.deleted = []; });

  it('deletes the old previews, also after a failure', async () => {
    add('tenant/bkg/contract-previews/u1.pdf', 30, true);
    add('tenant/bkg/contract-previews/u2.pdf', 30);
    add('tenant/bkg/contract-previews/u3.pdf', 1);
    add('tenant/bkg/contract-previews/u4.pdf', undefined);
    add('tenant/bkg/contracts/c1/d1.pdf', 30);
    await runContractPreviewReap();
    expect(state.deleted).toEqual(['tenant/bkg/contract-previews/u2.pdf']);
  });
});
