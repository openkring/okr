import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import {
  IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonContent, IonGrid, IonHeader,
  IonIcon, IonLabel, IonMenuButton, IonModal, IonNote, IonRow, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';

import { ContractStore } from '@okr/business-contract-feature';
import { CostProviderCard, CostProviderDetail, CostTrendChart } from '@okr/business-subscription-cost-ui';
import { CostSegmentFilter, formatChange, formatChf, formatMonth, planOnlyMonths } from '@okr/business-subscription-cost-util';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';

import { SubscriptionCostStore } from './subscription-cost.store';

const NARROW_QUERY = '(max-width: 767.98px)';

/**
 * «Plattformkosten» (spec 1.198 §7.1): KPI row, trend graph, top 3, provider grid and the detail of
 * the selected card (below the grid; a sheet modal on a phone). Admins of the tenant only (route guard
 * and the `cost-entries` rules).
 */
@Component({
  selector: 'okr-subscription-cost-dashboard',
  imports: [
    CostProviderCard, CostProviderDetail, CostTrendChart, EmptyList, Spinner, SvgIconPipe,
    IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonContent, IonGrid, IonHeader,
    IonIcon, IonLabel, IonMenuButton, IonModal, IonNote, IonRow, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
  ],
  providers: [SubscriptionCostStore, ContractStore],
  styles: [`
    .subtitle { margin: 12px 16px 0; color: var(--ion-color-medium); font-size: 0.9em; }
    .page { padding: 0 8px 16px; }
    ion-card { margin-inline: 0; }
    .kpi { height: 100%; margin: 0; }
    .kpi-label { font-size: 0.85em; color: var(--ion-color-medium); }
    .kpi-value { font-size: 1.4em; font-weight: 600; color: var(--ion-text-color); white-space: nowrap; }
    .kpi-note { font-size: 0.8em; color: var(--ion-color-medium); }
    .driver { margin-bottom: 10px; }
    .driver-head { display: flex; justify-content: space-between; gap: 8px; color: var(--ion-text-color); }
    .bar { height: 6px; border-radius: 3px; background: var(--ion-color-light); overflow: hidden; margin-top: 4px; }
    .bar > div { height: 100%; background: var(--ion-color-primary); }
    .section-title { margin: 16px 4px 8px; font-weight: 600; color: var(--ion-text-color); }
    ion-segment { max-width: 480px; margin: 0 auto; }
  `],
  template: `
    @let t = store.i18n;
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ t.title() }}</ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="store.addSubscription()" [title]="t.add()">
            <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}" />
          </ion-button>
          <ion-button (click)="store.refresh()" [disabled]="store.isSyncing()" [title]="t.refresh()">
            <ion-icon slot="start" src="{{ 'reload' | svgIcon }}" />
            <span class="ion-hide-sm-down">{{ t.refresh() }}</span>
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
      <ion-toolbar>
        <ion-segment [value]="store.segment()" (ionChange)="onSegment($event)">
          <ion-segment-button value="all"><ion-label>{{ t.segment_all() }}</ion-label></ion-segment-button>
          @for (segment of store.segments(); track segment) {
            <ion-segment-button [value]="segment"><ion-label>{{ store.segmentLabel(segment) }}</ion-label></ion-segment-button>
          }
        </ion-segment>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <p class="subtitle">{{ t.subtitle() }}</p>
      @if (store.isLoading()) {
        <okr-spinner />
      } @else if (store.loadFailed()) {
        <okr-empty-list [message]="t.loadFailed()" />
      } @else {
        <div class="page">
          @if (store.contracts().length === 0) {
            <okr-empty-list [message]="t.empty()" />
          } @else {
            <ion-grid class="ion-no-padding">
              <ion-row>
                <ion-col size="6" size-md="3" class="ion-padding-end ion-padding-bottom">
                  <ion-card class="kpi"><ion-card-content>
                    <div class="kpi-label">{{ kpiTotalLabel() }}</div>
                    <div class="kpi-value">CHF {{ chf(store.kpis().total) }}</div>
                    <div class="kpi-note">{{ changeText() }}</div>
                  </ion-card-content></ion-card>
                </ion-col>
                <ion-col size="6" size-md="2" class="ion-padding-end ion-padding-bottom">
                  <ion-card class="kpi"><ion-card-content>
                    <div class="kpi-label">{{ t.segment_operational() }}</div>
                    <div class="kpi-value">CHF {{ chf(store.kpis().operational) }}</div>
                    <div class="kpi-note">{{ latestMonthText() }}</div>
                  </ion-card-content></ion-card>
                </ion-col>
                <ion-col size="6" size-md="2" class="ion-padding-end ion-padding-bottom">
                  <ion-card class="kpi"><ion-card-content>
                    <div class="kpi-label">{{ t.segment_development() }}</div>
                    <div class="kpi-value">CHF {{ chf(store.kpis().development) }}</div>
                    <div class="kpi-note">{{ latestMonthText() }}</div>
                  </ion-card-content></ion-card>
                </ion-col>
                <ion-col size="6" size-md="2" class="ion-padding-end ion-padding-bottom">
                  <ion-card class="kpi"><ion-card-content>
                    <div class="kpi-label">{{ t.segment_membership() }}</div>
                    <div class="kpi-value">CHF {{ chf(store.kpis().membership) }}</div>
                    <div class="kpi-note">{{ latestMonthText() }}</div>
                  </ion-card-content></ion-card>
                </ion-col>
                <ion-col size="12" size-md="3" class="ion-padding-bottom">
                  <ion-card class="kpi"><ion-card-content>
                    <div class="kpi-label">{{ t.kpi_last12() }}</div>
                    <div class="kpi-value">CHF {{ chf(store.kpis().last12) }}</div>
                  </ion-card-content></ion-card>
                </ion-col>
              </ion-row>
            </ion-grid>

            <okr-cost-trend-chart [totals]="store.totals()" [forecast]="store.forecastTotals()" [planMonths]="planMonths()" [i18n]="t" />

            <ion-card>
              <ion-card-header><ion-card-title>{{ top3Title() }}</ion-card-title></ion-card-header>
              <ion-card-content>
                @for (driver of store.top3(); track driver.contractKey) {
                  <div class="driver">
                    <div class="driver-head">
                      <span>{{ driver.name }}</span>
                      <span>CHF {{ chf(driver.amountChf) }} · {{ percent(driver.share) }}</span>
                    </div>
                    <div class="bar"><div [style.width.%]="driver.share * 100"></div></div>
                  </div>
                } @empty {
                  <ion-note>{{ t.top3_empty() }}</ion-note>
                }
              </ion-card-content>
            </ion-card>
          }

          @if (store.cards().length > 0 || store.missing().length > 0) {
            <div class="section-title">{{ t.providers_title() }}</div>
            <ion-grid class="ion-no-padding">
              <ion-row>
                @for (card of store.cards(); track card.contractKey) {
                  <ion-col size="12" size-md="6" size-lg="4" class="ion-padding-end ion-padding-bottom">
                    <okr-cost-provider-card [card]="card" [segmentLabel]="store.segmentLabel(card.segment)"
                      [selected]="card.contractKey === store.selectedContractKey()" [i18n]="t" (tapped)="store.select(card.contractKey)" />
                  </ion-col>
                }
                @for (missing of store.missing(); track missing.processorKey) {
                  <ion-col size="12" size-md="6" size-lg="4" class="ion-padding-end ion-padding-bottom">
                    <okr-cost-provider-card [missing]="missing" [i18n]="t" (tapped)="store.addSubscription(missing.processorKey)" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          }

          @if (!isNarrow() && store.detail(); as detail) {
            <okr-cost-provider-detail [detail]="detail" [i18n]="t" (closed)="store.select(detail.contractKey)" />
          }
        </div>
      }

      <ion-modal [isOpen]="isNarrow() && !!store.detail()" [breakpoints]="[0, 0.75, 1]" [initialBreakpoint]="0.75"
        (didDismiss)="onModalDismiss()">
        <ng-template>
          <ion-content class="ion-padding">
            @if (store.detail(); as detail) {
              <okr-cost-provider-detail [detail]="detail" [i18n]="t" (closed)="onModalDismiss()" />
            }
          </ion-content>
        </ng-template>
      </ion-modal>
    </ion-content>
  `,
})
export class SubscriptionCostDashboard {
  protected readonly store = inject(SubscriptionCostStore);

  protected readonly isNarrow = signal(false);
  protected readonly planMonths = computed(() => [...planOnlyMonths(this.store.entries(), this.store.months())]);
  protected readonly latestMonthText = computed(() => formatMonth(this.store.latestMonth()));
  protected readonly kpiTotalLabel = computed(() => fill(this.store.i18n.kpi_total(), { month: this.latestMonthText() }));
  protected readonly top3Title = computed(() => fill(this.store.i18n.top3_title(), { month: this.latestMonthText() }));
  protected readonly changeText = computed(() => {
    const change = formatChange(this.store.kpis().change);
    return change ? `${change} ${this.store.i18n.kpi_previous()}` : this.store.i18n.kpi_no_previous();
  });

  constructor() {
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia(NARROW_QUERY);
      this.isNarrow.set(mq.matches);
      const onChange = (e: MediaQueryListEvent) => this.isNarrow.set(e.matches);
      mq.addEventListener('change', onChange);
      inject(DestroyRef).onDestroy(() => mq.removeEventListener('change', onChange));
    }
  }

  protected onSegment(event: CustomEvent): void {
    this.store.setSegment((event.detail.value ?? 'all') as CostSegmentFilter);
  }

  /** The sheet was swiped away or closed: deselect, so it does not reopen. */
  protected onModalDismiss(): void {
    if (this.store.selectedContractKey()) this.store.select(this.store.selectedContractKey());
  }

  protected chf(cents: number): string {
    return formatChf(cents);
  }

  protected percent(share: number): string {
    return Number.isFinite(share) ? `${Math.round(share * 100)} %` : '';
  }
}
