import { Component, computed, inject } from '@angular/core';
import { IonButton, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { DateFormat, fill, getTodayStr } from '@okr/shared-util-core';
import { approversOf, trusteeChangeIsOpen } from '@okr/security-vault-util';

import { VaultStore } from './vault.store';

interface ChangeRow {
  key: string;
  title: string;
  oldList: string;
  newList: string;
  /** «{n} von {t}» while open, «Abgelaufen» once expired, '' otherwise */
  status: string;
  canApprove: boolean;
  canComplete: boolean;
  canCancel: boolean;
}

/** How many past changes the log shows below the open one. */
const SHOWN_CHANGES = 5;

/**
 * The current trustees and threshold, and the trustee changes (§15.2) for current trustees: «Freigeben» (another
 * trustee's open change, once), «Treuhänder-Wechsel abschliessen» (my change with `threshold - 1` approvals) and
 * «Zurückziehen» (my open change). A new trustee who is not yet a current trustee sees no list (the query is theirs
 * only once the change is done) — they do not approve.
 */
@Component({
  selector: 'okr-vault-trustee-change',
  standalone: true,
  imports: [IonList, IonItem, IonLabel, IonButton, IonNote],
  template: `
    @let i18n = store.i18n;
    @if (store.backupKey()) {
      <ion-item lines="none">
        <ion-label class="ion-text-wrap">
          <h3>{{ current() }}</h3>
          <p>{{ trusteeNames() }}</p>
        </ion-label>
      </ion-item>
      @if (rows().length > 0) {
        <ion-list lines="full">
          @for (r of rows(); track r.key) {
            <ion-item>
              <ion-label class="ion-text-wrap">
                <h3>{{ r.title }}</h3>
                <p>{{ r.oldList }}</p>
                <p><strong>{{ r.newList }}</strong></p>
                @if (r.status) {
                  <ion-note>{{ r.status }}</ion-note>
                }
              </ion-label>
              @if (r.canApprove) {
                <ion-button slot="end" [disabled]="store.isBusy()" (click)="store.openApproveTrusteeChange(r.key)">{{ i18n.recovery_approveSave() }}</ion-button>
              }
              @if (r.canComplete) {
                <ion-button slot="end" [disabled]="store.isBusy()" (click)="store.completeTrusteeChange(r.key)">{{ i18n.change_complete() }}</ion-button>
              }
              @if (r.canCancel) {
                <ion-button slot="end" fill="clear" color="medium" [disabled]="store.isBusy()" (click)="store.cancelTrusteeChange(r.key)">{{ i18n.change_cancel() }}</ion-button>
              }
            </ion-item>
          }
        </ion-list>
      }
    }
  `,
})
export class VaultTrusteeChange {
  protected readonly store = inject(VaultStore);

  private readonly me = computed(() => this.store.appStore.currentUser()?.personKey ?? '');

  protected readonly current = computed(() => {
    const b = this.store.backupKey();
    return b ? fill(this.store.i18n.trustees_current(), { t: String(b.threshold), n: String(b.trusteePersonKeys.length) }) : '';
  });
  protected readonly trusteeNames = computed(() => this.names(this.store.backupKey()?.trusteePersonKeys ?? []));

  protected readonly rows = computed<ChangeRow[]>(() => {
    const me = this.me();
    const backup = this.store.backupKey();
    if (!backup) return [];
    const i18n = this.store.i18n;
    const now = getTodayStr(DateFormat.StoreDateTime);
    const trustees = backup.trusteePersonKeys ?? [];
    const isTrustee = trustees.includes(me);
    return this.store.trusteeChanges().filter((c) => c.state === 'open' || c.state === 'expired').slice(0, SHOWN_CHANGES).map((c) => {
      const open = trusteeChangeIsOpen(c, now);
      const forThisKey = c.oldBackupKeyId === backup.backupKeyId;
      const mine = c.proposedBy === me;
      const n = approversOf(c.approvals, c.proposedBy, trustees).length;
      return {
        key: c.okey,
        title: fill(i18n.change_open(), { proposer: this.store.personName(c.proposedBy) }),
        oldList: fill(i18n.change_oldList(), { names: this.names(trustees), t: String(backup.threshold) }),
        newList: fill(i18n.change_newList(), { names: this.names(c.newTrusteePersonKeys ?? []), t: String(c.newThreshold) }),
        // the proposer's own part counts too: t-1 approvals of others complete it
        status: open ? fill(i18n.change_waiting(), { n: String(Math.min(n + 1, backup.threshold)), t: String(backup.threshold) }) : i18n.change_expired(),
        canApprove: open && forThisKey && isTrustee && !mine && !(c.approvals ?? []).some((a) => a.trusteePersonKey === me),
        canComplete: open && forThisKey && mine && n >= backup.threshold - 1,
        canCancel: open && mine,
      };
    });
  });

  private names(keys: string[]): string {
    return keys.map((k) => this.store.personName(k)).join(', ');
  }
}
