import { Component, computed, inject, input, signal } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonLabel, IonSegment, IonSegmentButton, ModalController } from '@ionic/angular';
import type { EChartsOption } from 'echarts';
import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';

import { ProspectModel } from '@okr/shared-models';
import { SIZE_MD } from '@okr/shared-constants';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList } from '@okr/shared-ui';

import { effortChartData, formatChartMonth, ProspectI18n } from '@okr/business-prospect-util';
import { ProspectEffortInfoModal } from './prospect-effort-info.modal';

type EffortMetric = 'hours' | 'cost';

/** The text colour of the theme; echarts draws on a canvas and cannot read CSS variables. */
function themeColor(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/**
 * Effort per month (hours or cost, switched by a segment), one line per prospect plus the «Total»
 * line of the hidden total prospect. Months before the session logs are shaded as estimated. The
 * (i) button explains the chart. Platform tenant only — the parent gates it with `isPlatform()`.
 *
 * echarts loads lazily on first render (lazy-loading skill): only `import type` from echarts here.
 */
@Component({
  selector: 'okr-prospect-effort-chart',
  standalone: true,
  imports: [
    NgxEchartsDirective, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonSegment, IonSegmentButton,
    IonLabel, IonButton, IonIcon, SvgIconPipe, EmptyList,
  ],
  providers: [
    provideEchartsCore({
      echarts: async () => {
        const [core, charts, comps, rend] = await Promise.all([
          import('echarts/core'), import('echarts/charts'), import('echarts/components'), import('echarts/renderers'),
        ]);
        core.use([
          charts.LineChart, comps.GridComponent, comps.TooltipComponent, comps.LegendComponent,
          comps.MarkAreaComponent, rend.CanvasRenderer,
        ]);
        return core;
      },
    }),
  ],
  styles: [`
    ion-card { margin-inline: 8px; }
    .head { display: flex; align-items: center; gap: 8px; }
    .toggle { all: unset; cursor: pointer; flex: 1; }
    ion-segment { max-width: 260px; margin-top: 8px; }
    .chart { height: 320px; width: 100%; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <div class="head">
          <button type="button" class="toggle" [attr.aria-expanded]="open()" [attr.aria-label]="i18n().effort_toggle()" (click)="open.set(!open())">
            <ion-card-title>{{ i18n().effort_title() }}</ion-card-title>
          </button>
          <ion-button fill="clear" size="small" [attr.aria-label]="i18n().effort_info()" (click)="showInfo()">
            <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
          </ion-button>
        </div>
        @if(open()) {
          <ion-segment [value]="metric()" (ionChange)="setMetric($event.detail.value)">
            <ion-segment-button value="hours"><ion-label>{{ i18n().effort_hours() }}</ion-label></ion-segment-button>
            <ion-segment-button value="cost"><ion-label>{{ i18n().effort_cost() }}</ion-label></ion-segment-button>
          </ion-segment>
        }
      </ion-card-header>
      @if(open()) {
        <ion-card-content>
          @if(options(); as opts) {
            <div echarts [options]="opts" class="chart"></div>
          } @else {
            <okr-empty-list [message]="i18n().effort_empty()" />
          }
        </ion-card-content>
      }
    </ion-card>
  `,
})
export class ProspectEffortChart {
  private readonly modalController = inject(ModalController);

  public readonly i18n = input.required<ProspectI18n>();
  /** every prospect of the tenant, the hidden total included */
  public readonly prospects = input.required<ProspectModel[]>();

  protected readonly open = signal(typeof window !== 'undefined' && window.innerWidth >= SIZE_MD);
  protected readonly metric = signal<EffortMetric>('hours');

  protected setMetric(value: unknown): void {
    if (value === 'hours' || value === 'cost') this.metric.set(value);
  }

  protected async showInfo(): Promise<void> {
    const modal = await this.modalController.create({
      component: ProspectEffortInfoModal,
      componentProps: { i18n: this.i18n() },
    });
    await modal.present();
  }

  protected readonly options = computed<EChartsOption | undefined>(() => {
    const i18n = this.i18n();
    const data = effortChartData(this.prospects(), i18n.effort_total());
    if (data.series.length === 0) return undefined;
    const metric = this.metric();
    const text = themeColor('--ion-text-color', '#666666');
    const shade = themeColor('--ion-color-medium', '#92949c');
    const months = data.months.map(formatChartMonth);
    const unit = metric === 'hours' ? ' h' : ' $';
    const estimated = data.estimatedCount > 0
      ? { silent: true, itemStyle: { color: shade, opacity: 0.12 }, label: { color: text, formatter: i18n.effort_estimated() },
        data: [[{ xAxis: months[0] }, { xAxis: months[data.estimatedCount - 1] }]] }
      : undefined;
    return {
      grid: { left: 8, right: 16, top: 56, bottom: 8, containLabel: true },
      legend: { type: 'scroll', top: 0, textStyle: { color: text } },
      tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => `${v}${unit}` },
      xAxis: { type: 'category', boundaryGap: false, data: months, axisLabel: { color: text } },
      yAxis: { type: 'value', axisLabel: { color: text } },
      series: data.series.map((s, i) => ({
        name: s.name,
        type: 'line',
        data: metric === 'hours' ? s.hours : s.cost,
        symbolSize: 5,
        lineStyle: { width: s.isTotal ? 3 : 2 },
        ...(s.isTotal ? { areaStyle: { opacity: 0.08 } } : {}),
        ...(i === 0 && estimated ? { markArea: estimated } : {}),
      })),
    } as EChartsOption;
  });
}
