import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonItem, IonLabel, IonList, IonToggle } from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import { hasRole, type HiddenGroupKind } from '@okr/shared-util-core';
import { FEATURE_PICKER_I18N_KEYS } from '@okr/tenant-util';

import { FeatureStore } from './feature.store';
import { hiddenGroupState } from './feature-picker.util';

/**
 * Two admin-only switches on `/tenant/features`: «Vereins-Chat» and «Support». Each creates, re-opens or
 * archives the tenant's reserved hidden group (`<tenant>_all` / `<tenant>_support`) — see
 * `FeatureStore.setHiddenGroup`. The state is read from the unfiltered group list.
 */
@Component({
  selector: 'okr-hidden-groups-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonList, IonItem, IonLabel, IonToggle],
  template: `
    @if (isAdmin()) {
      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n.hidden_groups_title() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <ion-list lines="none">
            @for (row of rows(); track row.kind) {
              <ion-item>
                <ion-toggle
                  [checked]="row.on"
                  [disabled]="busy()"
                  (ionChange)="onToggle(row.kind, $event)">
                  <ion-label class="ion-text-wrap">
                    {{ row.label }}
                    <p>{{ row.hint }}</p>
                  </ion-label>
                </ion-toggle>
              </ion-item>
            }
          </ion-list>
        </ion-card-content>
      </ion-card>
    }
  `,
})
export class HiddenGroupsCard {
  private readonly appStore = inject(AppStore);
  private readonly featureStore = inject(FeatureStore);
  private readonly alertService = inject(AlertService);

  protected readonly i18n = inject(I18nService).translateAll(FEATURE_PICKER_I18N_KEYS);
  protected readonly busy = signal(false);

  protected readonly isAdmin = computed(() => hasRole('admin', this.appStore.currentUser()));

  protected readonly rows = computed(() => {
    const groups = this.appStore.allGroupsAndChats();
    const tenantId = this.appStore.tenantId();
    return [
      { kind: 'all' as HiddenGroupKind, label: this.i18n.hidden_all_label(), hint: this.i18n.hidden_all_hint() },
      { kind: 'support' as HiddenGroupKind, label: this.i18n.hidden_support_label(), hint: this.i18n.hidden_support_hint() },
    ].map(row => ({ ...row, on: hiddenGroupState(groups, tenantId, row.kind) === 'on' }));
  });

  protected async onToggle(kind: HiddenGroupKind, event: Event): Promise<void> {
    const enabled = (event as CustomEvent<{ checked: boolean }>).detail.checked;
    if (this.busy() || enabled === this.rows().find(r => r.kind === kind)?.on) return;
    this.busy.set(true);
    try {
      await this.featureStore.setHiddenGroup(kind, enabled);
    } catch (error) {
      this.alertService.error(`HiddenGroupsCard.onToggle(${kind}): ${error}`);
    } finally {
      this.busy.set(false);
    }
  }
}
