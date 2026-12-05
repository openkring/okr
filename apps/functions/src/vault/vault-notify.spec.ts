// Security notices (R22): new keys and every recovery notice go out as security notices (email even when
// turned off); the handover notice to the trustees keeps the person's own channels.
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
    expect((NOTICE.handoverExpired as { security?: boolean }).security).toBeUndefined();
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

  it('sends a security notice with the email opt-out bypassed', async () => {
    await sendVaultNotice(['p1'], 'scs', NOTICE.newKeys, 'vaultKeys:p1', 'test');
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ personKeys: ['p1'], security: true }));
  });

  it('sends an ordinary notice over the person\'s own channels', async () => {
    await sendVaultNotice(['p1'], 'scs', NOTICE.handoverExpired, 'vault:v1', 'test');
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ security: false }));
  });
});
