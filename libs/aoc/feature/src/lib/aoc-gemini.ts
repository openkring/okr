import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import {
  IonBadge, IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonContent, IonHeader,
  IonMenuButton, IonNote, IonProgressBar, IonTitle, IonToolbar,
} from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { Spinner } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';
import { formatChf, geminiDayLabel, geminiMonthLabel, geminiRateText } from '@okr/aoc-util';

import { AocGeminiStore } from './aoc-gemini.store';

/** Where the operator sees what Google charges; the amounts here are estimates. */
const BILLING_URL = 'https://console.cloud.google.com/billing';

/**
 * Gemini-Kosten (spec 1.231 §7): cost and budget of the month, the status, and the three changes the operator can
 * make (budget, block, unblock). The numbers update live.
 */
@Component({
  selector: 'okr-aoc-gemini',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Spinner,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonButton, IonBadge, IonNote,
    IonProgressBar, IonCard, IonCardHeader, IonCardTitle, IonCardContent,
  ],
  providers: [AocGeminiStore],
  styles: [`
    .wrap { max-width: 900px; margin: 0 auto; padding: 16px; }
    .head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
    .month { margin: 0; }
    .figures { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 12px 0 8px; }
    .cost { font-size: 1.4rem; font-weight: 600; overflow-wrap: anywhere; }
    .percent { font-size: 1.4rem; }
    ion-progress-bar { height: 10px; border-radius: 5px; }
    p { margin: 8px 0; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
    ion-card { margin: 16px 0 0; }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; }
    th, td { padding: 6px 4px; text-align: right; overflow-wrap: anywhere; vertical-align: top; }
    th:first-child, td:first-child { text-align: left; width: auto; }
    th:not(:first-child), td:not(:first-child) { width: 5.5rem; }
    thead th { font-weight: 600; border-bottom: 1px solid var(--ion-color-step-150, #d9d9d9); }
    tbody tr + tr td { border-top: 1px solid var(--ion-color-step-100, #ececec); }
    .notes { margin-top: 24px; }
    .notes p { font-size: 0.85rem; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ i18n.title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      <div class="wrap">
        @if (store.failed()) {
          <ion-card>
            <ion-card-content>
              <p>{{ i18n.load_failed() }}</p>
              <ion-button fill="outline" (click)="store.subscribe()">{{ i18n.retry() }}</ion-button>
            </ion-card-content>
          </ion-card>
        } @else if (!store.loaded()) {
          <okr-spinner />
          <p class="ion-text-center">{{ i18n.loading() }}</p>
        } @else {
          <div class="head">
            <h2 class="month">{{ monthLabel() }}</h2>
            <ion-badge [color]="statusColor()">{{ statusLabel() }}</ion-badge>
          </div>

          <div class="figures">
            <span class="cost">{{ costText() }}</span>
            @if (store.progress()) {
              <span class="percent">{{ percentText() }}</span>
            }
          </div>
          @if (store.progress(); as progress) {
            <ion-progress-bar [value]="progress.fraction" [color]="barColor()" [attr.aria-label]="percentText()" />
          } @else {
            <p><ion-note>{{ i18n.no_budget() }}</ion-note></p>
          }

          @if (raisedText(); as raised) {
            <p>{{ raised }}</p>
          }
          <p><ion-note>{{ callsText() }}</ion-note></p>
          @if (projectionText(); as projection) {
            <p>{{ projection }}</p>
          }
          @if (unpricedText(); as unpriced) {
            <p>{{ unpriced }}</p>
          }
          @if (refusedText(); as refused) {
            <p>{{ refused }}</p>
          }

          <div class="actions">
            <ion-button fill="outline" [disabled]="store.busy()" (click)="store.changeBudget()">
              {{ store.limitChf() > 0 ? i18n.btn_budget() : i18n.btn_budget_set() }}
            </ion-button>
            @if (store.status() === 'active') {
              <ion-button color="danger" fill="outline" [disabled]="store.busy()" (click)="store.block()">{{ i18n.btn_block() }}</ion-button>
            } @else {
              <ion-button [disabled]="store.busy()" (click)="store.unblock()">{{ i18n.btn_unblock() }}</ion-button>
            }
          </div>

          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n.by_feature() }}</ion-card-title></ion-card-header>
            <ion-card-content>
              <table>
                <thead>
                  <tr>
                    <th scope="col">{{ i18n.col_feature() }}</th>
                    <th scope="col">{{ i18n.col_calls() }}</th>
                    <th scope="col">{{ i18n.col_chf() }}</th>
                    <th scope="col">{{ i18n.col_without_ai() }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of store.featureRows(); track row.key) {
                    <tr>
                      <td>{{ store.featureLabel()[row.key] }}</td>
                      <td>{{ row.calls }}</td>
                      <td>{{ amount(row.costChf) }}</td>
                      <td>{{ row.withoutAi }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </ion-card-content>
          </ion-card>

          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n.by_tenant() }}</ion-card-title></ion-card-header>
            <ion-card-content>
              @if (store.tenantRows().length) {
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{{ i18n.col_tenant() }}</th>
                      <th scope="col">{{ i18n.col_calls() }}</th>
                      <th scope="col">{{ i18n.col_chf() }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of store.tenantRows(); track row.key) {
                      <tr>
                        <td>{{ row.label }}</td>
                        <td>{{ row.calls }}</td>
                        <td>{{ amount(row.costChf) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              } @else {
                <ion-note>{{ i18n.empty() }}</ion-note>
              }
            </ion-card-content>
          </ion-card>

          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n.previous() }}</ion-card-title></ion-card-header>
            <ion-card-content>
              @if (store.previousRows().length) {
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{{ i18n.col_month() }}</th>
                      <th scope="col">{{ i18n.col_calls() }}</th>
                      <th scope="col">{{ i18n.col_chf() }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of store.previousRows(); track row.month) {
                      <tr>
                        <td>{{ label(row.month) }}</td>
                        <td>{{ row.calls }}</td>
                        <td>{{ amount(row.costChf) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              } @else {
                <ion-note>{{ i18n.empty() }}</ion-note>
              }
            </ion-card-content>
          </ion-card>

          <div class="notes">
            <p><ion-note>{{ i18n.note_estimate() }}</ion-note></p>
            <p><ion-note>{{ rateText() }}</ion-note></p>
            <p><ion-note>{{ indexedText() }}</ion-note></p>
            <p><a [href]="billingUrl" target="_blank" rel="noopener">{{ i18n.billing_link() }}</a></p>
          </div>
        }
      </div>
    </ion-content>
  `,
})
export class AocGemini {
  protected readonly store = inject(AocGeminiStore);
  private readonly i18nService = inject(I18nService);
  protected readonly i18n = this.store.i18n;
  protected readonly billingUrl = BILLING_URL;

  protected amount(chf: number): string {
    return formatChf(chf);
  }

  protected label(month: string): string {
    return geminiMonthLabel(month, this.locale());
  }

  // reading the title makes the label follow a language change, which the translated texts do on their own
  private locale(): string {
    this.i18n.title();
    return this.i18nService.getActiveLang();
  }

  protected readonly monthLabel = computed(() => this.label(this.store.month()));
  protected readonly statusLabel = computed(() => ({ active: this.i18n.status_active, budget: this.i18n.status_budget, manual: this.i18n.status_manual })[this.store.status()]());
  protected readonly statusColor = computed(() => ({ active: 'success', budget: 'danger', manual: 'warning' })[this.store.status()]);

  protected readonly costText = computed(() => {
    const cost = formatChf(this.store.costChf());
    return this.store.limitChf() > 0 ? fill(this.i18n.cost_of_limit(), { cost, limit: formatChf(this.store.limitChf()) }) : fill(this.i18n.cost_only(), { cost });
  });
  protected readonly percentText = computed(() => fill(this.i18n.percent(), { percent: this.store.progress()?.percent ?? 0 }));
  protected readonly barColor = computed(() => {
    const percent = this.store.progress()?.percent ?? 0;
    return percent >= 100 ? 'danger' : percent >= 80 ? 'warning' : 'primary';
  });

  protected readonly raisedText = computed(() => {
    const raised = this.store.raisedLimitChf();
    return raised ? fill(this.i18n.raised(), { limit: formatChf(raised) }) : '';
  });
  protected readonly callsText = computed(() => fill(this.i18n.calls_this_month(), { count: this.store.callsThisMonth() }));
  protected readonly projectionText = computed(() => {
    const projection = this.store.projectionChf();
    if (projection === undefined) return '';
    const text = this.store.projectionOver() ? this.i18n.projection_over() : this.i18n.projection();
    return fill(text, { amount: formatChf(projection) });
  });
  protected readonly unpricedText = computed(() => {
    const models = this.store.unpricedModels();
    return models.length ? fill(this.i18n.unpriced(), { models: models.join(', ') }) : '';
  });
  protected readonly refusedText = computed(() => {
    const days = this.store.refusedDays();
    return days.length ? fill(this.i18n.refused(), { days: days.map(geminiDayLabel).join(', ') }) : '';
  });

  protected readonly rateText = computed(() => {
    const control = this.store.control();
    const rate = typeof control?.usdChf === 'number' ? control.usdChf : 0;
    if (!(rate > 0)) return this.i18n.note_no_rate();
    return fill(this.i18n.note_rate(), { date: geminiDayLabel(control?.usdChfDate ?? ''), rate: geminiRateText(rate) });
  });
  protected readonly indexedText = computed(() => fill(this.i18n.note_indexed(), { count: this.store.indexedDocuments() }));
}
