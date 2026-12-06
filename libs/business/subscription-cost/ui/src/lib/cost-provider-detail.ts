import { Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonList, IonNote, IonRow } from '@ionic/angular';

import { CostDetail, formatChf, formatMonth, SubscriptionCostI18n } from '@okr/business-subscription-cost-util';
import { CostEntrySource } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';

import { CostBarChart } from './cost-bar-chart';

/**
 * Detail of the selected subscription (spec 1.198 §7.1): the terms, the links, a 12-month bar chart
 * stacked by line item, and the month list with the source of each amount. Rendered below the grid,
 * and inside a sheet modal on a phone (the page decides).
 */
@Component({
  selector: 'okr-cost-provider-detail',
  imports: [CostBarChart, RouterLink, SvgIconPipe, IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonList, IonNote, IonRow],
  styles: [`
    ion-card { margin-inline: 0; }
    ion-card-header { display: flex; flex-direction: row; align-items: center; justify-content: space-between; }
    .label { font-size: 0.85em; color: var(--ion-color-medium); }
    .value { color: var(--ion-text-color); }
    .links { display: flex; flex-wrap: wrap; gap: 4px; margin: 8px 0; }
    .no-dpa { align-self: center; padding-inline: 8px; }
    .amount { text-align: right; white-space: nowrap; }
    .estimate { opacity: 0.6; }
  `],
  template: `
    @let d = detail();
    @let t = i18n();
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ d.card.name }}</ion-card-title>
        @if (showClose()) {
          <ion-buttons>
            <ion-button fill="clear" (click)="closed.emit()" [title]="t.detail_close()">
              <ion-icon slot="icon-only" src="{{ 'close' | svgIcon }}" />
            </ion-button>
          </ion-buttons>
        }
      </ion-card-header>
      <ion-card-content>
        <ion-grid>
          <ion-row>
            <ion-col size="6" size-md="4"><div class="label">{{ t.detail_plan() }}</div><div class="value">{{ d.plan || '–' }}</div></ion-col>
            <ion-col size="6" size-md="4"><div class="label">{{ t.detail_cycle() }}</div><div class="value">{{ d.cycle }}</div></ion-col>
            <ion-col size="6" size-md="4"><div class="label">{{ t.detail_currency() }}</div><div class="value">{{ d.currency || '–' }}</div></ion-col>
            <ion-col size="6" size-md="4"><div class="label">{{ t.detail_source() }}</div><div class="value">{{ d.source }}</div></ion-col>
            <ion-col size="6" size-md="4"><div class="label">{{ t.detail_last_sync() }}</div><div class="value">{{ d.lastSync }}</div></ion-col>
          </ion-row>
        </ion-grid>

        <div class="links">
          @if (d.billingUrl) {
            <ion-button size="small" fill="outline" [href]="d.billingUrl" target="_blank" rel="noopener noreferrer">
              <ion-icon slot="start" src="{{ 'open' | svgIcon }}" />{{ t.link_billing() }}
            </ion-button>
          }
          @if (d.dpaUrl) {
            <ion-button size="small" fill="outline" [href]="d.dpaUrl" target="_blank" rel="noopener noreferrer">
              <ion-icon slot="start" src="{{ 'link' | svgIcon }}" />{{ t.link_dpa() }}
            </ion-button>
          } @else {
            <ion-note class="no-dpa">{{ t.link_no_dpa() }}</ion-note>
          }
          <ion-button size="small" fill="outline" [routerLink]="['/contract/detail', d.contractKey]">
            <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />{{ t.link_contract() }}
          </ion-button>
        </div>

        <div class="label">{{ t.detail_chart() }}</div>
        <okr-cost-bar-chart [months]="d.months" [items]="d.items" [allLabel]="t.detail_item_all()" />

        <div class="label">{{ t.detail_months() }}</div>
        <ion-list lines="inset">
          @for (row of d.rows; track row.month) {
            <ion-item>
              <ion-label>{{ month(row.month) }}</ion-label>
              @if (row.sources.length > 0) {
                <ion-note slot="end">{{ sourceText(row.sources) }}</ion-note>
              }
              <ion-label slot="end" class="amount" [class.estimate]="isEstimate(row.sources)">
                {{ row.sources.length > 0 ? 'CHF ' + chf(row.amountChf) : '–' }}
              </ion-label>
            </ion-item>
          }
        </ion-list>
      </ion-card-content>
    </ion-card>
  `,
})
export class CostProviderDetail {
  public readonly detail = input.required<CostDetail>();
  public readonly i18n = input.required<SubscriptionCostI18n>();
  public readonly showClose = input(true);

  public readonly closed = output<void>();

  protected chf(cents: number): string {
    return formatChf(cents);
  }

  protected month(month: string): string {
    return formatMonth(month);
  }

  protected isEstimate(sources: CostEntrySource[]): boolean {
    return sources.length > 0 && sources.every(s => s === 'plan');
  }

  /** Rechnung / API / geschätzt / von Hand. */
  protected sourceText(sources: CostEntrySource[]): string {
    const t = this.i18n();
    return sources.map(s => t[`entry_${s}`]()).join(', ');
  }
}
