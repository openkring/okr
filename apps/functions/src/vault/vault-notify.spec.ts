// Security notices (R22, spec 1.241): every vault notice goes out by push and email, whatever the person chose.
const h = vi.hoisted(() => ({ notify: vi.fn(async () => ({ pushed: 0, mailed: 0 })) }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }));
vi.mock('../calendar/deliver', () => ({
  notifyPersons: h.notify,
  tenantLinks: async () => ({ appName: 'A', appUrl: 'https://a', brandColor: '', logoUrl: '' }),
  brandOf: () => ({}),
  NO_TENANT_LINKS: { appName: '', appUrl: '', brandColor: '', logoUrl: '' },
}));
vi.mock('../calendar/mail', () => ({ layout: (_b: unknown, html: string) => html, escapeHtml: (s: string) => s }));

import { NOTICE, sendVaultNotice } from './vault-notify';

beforeEach(() => h.notify.mockClear());

describe('vault notices', () => {
  it('marks new keys, recovery opened and recovery closed as security notices', () => {
    for (const k of ['newKeys', 'recoveryRequested', 'recoveryDone', 'recoveryExpired', 'recoveryCancelled'] as const) {
      expect(NOTICE[k].security, k).toBe(true);
    }
    expect(Object.values(NOTICE).every((n) => n.security)).toBe(true);
  });

  it('§15: the five new notices are security notices with fixed copy', () => {
    for (const k of ['trusteeChangeProposed', 'trusteeChangeDone', 'backupKeyRenewed', 'trusteeChangeExpired', 'approvalRefused'] as const) {
      const n = (NOTICE as Record<string, { security?: boolean; title: string; body: string }>)[k];
      expect(n, k).toBeDefined();
      expect(n.security, k).toBe(true);
      expect(n.title + n.body, k).not.toContain('{');
    }
    expect(NOTICE.backupKeyRenewed.body).toContain('Der Backup-Schlüssel wurde nach einer Wiederherstellung erneuert');
  });

  it('sends a security notice', async () => {
    await sendVaultNotice(['p1'], 'scs', NOTICE.newKeys, 'vaultKeys:p1', 'test');
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ personKeys: ['p1'], security: true }));
  });

  it('sends the expired handover as a security notice too', async () => {
    await sendVaultNotice(['p1'], 'scs', NOTICE.handoverExpired, 'vault:v1', 'test');
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ security: true, push: expect.objectContaining({ source: 'security' }) }));
  });
});
