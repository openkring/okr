// apps/functions/src/vault/vault-notify.ts
//
// Vault notices (spec 1.196 §9.1 vaultNotify): push and email (calendar `notifyPersons`). All of them are
// security notices and cannot be switched off (spec 1.241). Fixed copy only — never a vault name, an entry
// title or a secret.
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { VaultBackupKeyCollection } from '@okr/shared-models';

import { brandOf, NO_TENANT_LINKS, notifyPersons, tenantLinks } from '../calendar/deliver';
import { escapeHtml, layout } from '../calendar/mail';

/** In-app page every vault notice opens (spec §10.1). */
export const VAULT_URL = '/vault';

export interface VaultNotice {
  title: string;
  body: string;
  /** Every vault notice is a security notice: push and email whatever the person chose (R22, spec 1.241). */
  security: true;
}

export const NOTICE = {
  newKeys: {
    security: true,
    title: 'Neue Tresor-Schlüssel',
    body: 'Für dein Konto wurden neue Tresor-Schlüssel erstellt. Warst du das nicht, melde dich bitte gleich beim Vorstand.',
  },
  recoveryRequested: {
    security: true,
    title: 'Wiederherstellung beantragt',
    body: 'Für einen Tresor, zu dem du gehörst, wurde eine Wiederherstellung beantragt. Die Einzelheiten siehst du im Tresor.',
  },
  recoveryDone: {
    security: true,
    title: 'Wiederherstellung abgeschlossen',
    body: 'Eine Tresor-Wiederherstellung wurde abgeschlossen. Die Einzelheiten siehst du im Tresor.',
  },
  recoveryExpired: {
    security: true,
    title: 'Wiederherstellung abgelaufen',
    body: 'Eine Tresor-Wiederherstellung wurde nicht rechtzeitig bestätigt und ist abgelaufen.',
  },
  recoveryCancelled: {
    security: true,
    title: 'Wiederherstellung zurückgezogen',
    body: 'Eine beantragte Tresor-Wiederherstellung wurde zurückgezogen.',
  },
  // I4 (§6.4): the window opened — the outgoing holder confirms the successor, the successor waits for it.
  // Security notices: access to the office's secrets changes hands.
  handoverOpened: {
    security: true,
    title: 'Tresor übergeben',
    body: 'Dein Amt hat eine Nachfolge. Bitte bestätige deine Nachfolge im Tresor innert 14 Tagen, damit sie Zugang zu den Einträgen des Amts bekommt.',
  },
  handoverSuccessor: {
    security: true,
    title: 'Tresor des Amts',
    body: 'Du übernimmst ein Amt mit einem Tresor. Sobald deine Vorgängerin oder dein Vorgänger dich im Tresor bestätigt, bekommst du Zugang.',
  },
  // §15.2 / §15.3 / §15.5: trustee change, renewal after a recovery, refused approval — all security notices.
  trusteeChangeProposed: {
    security: true,
    title: 'Wechsel der Treuhänder vorgeschlagen',
    body: 'Für die Treuhänder des Tresors wurde ein Wechsel vorgeschlagen. Die bisherigen Treuhänder bestätigen ihn im Tresor innert 7 Tagen. Die Einzelheiten siehst du im Tresor.',
  },
  trusteeChangeDone: {
    security: true,
    title: 'Treuhänder gewechselt',
    body: 'Die Treuhänder des Tresors wurden gewechselt, und es gibt einen neuen Backup-Schlüssel. Die Einzelheiten siehst du im Tresor.',
  },
  backupKeyRenewed: {
    security: true,
    title: 'Backup-Schlüssel erneuert',
    body: 'Der Backup-Schlüssel wurde nach einer Wiederherstellung erneuert. Die Treuhänder bleiben dieselben.',
  },
  // §15.3 skip-and-drop: a vault's `_recovery` share did not open or verify during a renewal and was removed;
  // the next member who opens the vault writes a fresh one. Sent to the vault's members only.
  recoveryShareDropped: {
    security: true,
    title: 'Notfall-Kopie wird neu erstellt',
    body: 'Beim Erneuern des Backup-Schlüssels war die Notfall-Kopie eines Tresors, zu dem du gehörst, nicht lesbar. Sie wurde entfernt und wird neu erstellt, sobald jemand den Tresor öffnet. Öffne den Tresor bitte bald, damit er wieder wiederhergestellt werden kann.',
  },
  trusteeChangeExpired: {
    security: true,
    title: 'Wechsel der Treuhänder abgelaufen',
    body: 'Ein vorgeschlagener Wechsel der Treuhänder wurde nicht rechtzeitig bestätigt und ist abgelaufen. Die bisherigen Treuhänder bleiben.',
  },
  approvalRefused: {
    security: true,
    title: 'Bestätigung nicht angenommen',
    body: 'Deine Bestätigung als Treuhänderin oder Treuhänder wurde nicht angenommen, weil die Angaben zur Person nicht übereinstimmten. Du kannst sie im Tresor noch einmal geben.',
  },
  handoverExpired: {
    security: true,
    title: 'Tresor-Übergabe abgelaufen',
    body: 'Die Übergabe eines Tresors wurde nicht rechtzeitig bestätigt. Damit die neuen Verantwortlichen Zugang bekommen, braucht es eine Wiederherstellung durch die Treuhänder.',
  },
} satisfies Record<string, VaultNotice>;

/** Push + mail to `personKeys` in `tenantId`; never throws (a notice must not fail the write it reports). */
export async function sendVaultNotice(personKeys: string[], tenantId: string, notice: VaultNotice, ruleKey: string, context: string): Promise<void> {
  const keys = [...new Set(personKeys)].filter(Boolean);
  if (keys.length === 0 || !tenantId) return;
  try {
    const links = await tenantLinks(tenantId).catch(() => NO_TENANT_LINKS);
    const brand = brandOf(links);
    const html = layout(brand, `<h2 style="margin:0 0 12px;">${escapeHtml(notice.title)}</h2><p>${escapeHtml(notice.body)}</p>`
      + (links.appUrl ? `<p><a href="${escapeHtml(links.appUrl + VAULT_URL)}">Tresor öffnen</a></p>` : ''));
    await notifyPersons({
      personKeys: keys,
      tenantId,
      push: { source: 'security', type: 'vault', tenantId, title: notice.title, body: notice.body, url: VAULT_URL, channelId: ruleKey },
      email: () => ({ subject: notice.title, html }),
      ruleKey,
      security: true,
      context,
    });
  } catch (err) {
    logger.warn(`${context}: vault notice failed`, err);
  }
}

/** The tenant's current trustees ([] without a backup key). */
export async function trusteesOf(tenantId: string): Promise<string[]> {
  const d = (await getFirestore().collection(VaultBackupKeyCollection).doc(tenantId).get()).data();
  const list = d?.['trusteePersonKeys'];
  return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [];
}
