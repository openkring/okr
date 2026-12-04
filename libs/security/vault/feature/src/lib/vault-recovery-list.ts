import { Component, computed, inject, OnInit } from '@angular/core';
import { IonButton, IonIcon, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { DateFormat, fill, getTodayStr } from '@okr/shared-util-core';
import { recoveryIsOpen } from '@okr/security-vault-util';

import { VaultStore } from './vault.store';

interface RecoveryRow {
  key: string;
  text: string;
  approvals: string;
  mine: boolean;
  canApprove: boolean;
  canComplete: boolean;
  /** I6: the requester's keys are new — marked red, the approval asks for the fingerprint */
  newKeys: boolean;
}

/**
 * The trustee view of recoveries (§7.2): «Tresor wiederherstellen» and every open request of the tenant,
 * with «Freigeben» (another trustee's request), «Abschliessen» (my request with enough approvals) and
 * «Zurückziehen» (my request). Shows nothing to anyone who is no trustee. Needs an unlocked vault.
 */
@Component({
  selector: 'okr-vault-recovery-list',
  standalone: true,
  imports: [SvgIconPipe, IonList, IonItem, IonLabel, IonButton, IonIcon, IonNote],
  template: `
    @let i18n = store.i18n;
    @if (isTrustee()) {
      <ion-list lines="full">
        <ion-item lines="none">
          <ion-label><h2>{{ i18n.recovery_listTitle() }}</h2></ion-label>
          <ion-button slot="end" [disabled]="store.isBusy()" (click)="store.openRequestRecovery()">
            <ion-icon slot="start" src="{{ 'shield' | svgIcon }}" />
            {{ i18n.recovery_request() }}
          </ion-button>
        </ion-item>
        @for (r of rows(); track r.key) {
          <ion-item [color]="r.newKeys ? 'danger' : undefined">
            @if (r.newKeys) {
              <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
            }
            <ion-label class="ion-text-wrap">
              <h3>{{ r.text }}</h3>
              <ion-note>{{ r.approvals }}</ion-note>
              @if (r.newKeys) {
                <p>{{ i18n.recovery_requesterNewKeys() }}</p>
              }
            </ion-label>
            @if (r.canApprove) {
              <ion-button slot="end" [disabled]="store.isBusy()" (click)="store.openApproveRecovery(r.key)">{{ i18n.recovery_approveSave() }}</ion-button>
            }
            @if (r.canComplete) {
              <ion-button slot="end" [disabled]="store.isBusy()" (click)="store.completeRecovery(r.key)">{{ i18n.recovery_complete() }}</ion-button>
            }
            @if (r.mine) {
              <ion-button slot="end" fill="clear" color="medium" [disabled]="store.isBusy()" (click)="store.cancelRecovery(r.key)">{{ i18n.recovery_cancel() }}</ion-button>
            }
          </ion-item>
        } @empty {
          <ion-item lines="none">
            <ion-note>{{ i18n.recovery_empty() }}</ion-note>
          </ion-item>
        }
      </ion-list>
    }
  `,
})
export class VaultRecoveryList implements OnInit {
  protected readonly store = inject(VaultStore);

  private readonly me = computed(() => this.store.appStore.currentUser()?.personKey ?? '');
  protected readonly isTrustee = computed(() => !!this.store.backupKey()?.trusteePersonKeys.includes(this.me()));

  protected readonly rows = computed<RecoveryRow[]>(() => {
    const me = this.me();
    const backup = this.store.backupKey();
    const t = backup?.threshold ?? 0;
    const now = getTodayStr(DateFormat.StoreDateTime);
    const vaults = this.store.tenantVaults();
    const i18n = this.store.i18n;
    const newKeys = this.store.newKeyRequests();
    return this.store.trusteeRecoveries().filter((r) => recoveryIsOpen(r, now)).map((r) => {
      const n = this.store.approvalCount(r);
      const mine = r.requestedBy === me;
      const vault = vaults.find((v) => v.okey === r.vaultKey)?.name ?? r.vaultKey;
      return {
        key: r.okey,
        text: fill(i18n.recovery_line(), { vault, target: this.store.personName(r.targetPersonKey), requester: this.store.personName(r.requestedBy) }),
        // the requester's own part counts too: t-1 approvals of others complete it
        approvals: fill(i18n.recovery_approvals(), { n: String(Math.min(n + 1, t)), t: String(t) }),
        mine,
        canApprove: !mine && !(r.approvals ?? []).some((a) => a.trusteePersonKey === me),
        canComplete: mine && n >= t - 1,
        newKeys: newKeys[r.okey] === true,
      };
    });
  });

  public ngOnInit(): void {
    void this.store.watchTrusteeView();
  }
}
