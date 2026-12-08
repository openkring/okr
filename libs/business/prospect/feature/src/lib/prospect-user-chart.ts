import { Component, computed, inject, input, signal } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle } from '@ionic/angular';
import type { EChartsOption } from 'echarts';
import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';

import { SIZE_MD } from '@okr/shared-constants';
import { Spinner } from '@okr/shared-ui';

import { ProspectService } from '@okr/business-prospect-data-access';
import { ProspectI18n, UserHistory } from '@okr/business-prospect-util';

/** yyyyMM → MM.yyyy */
function formatMonth(month: string): string {
  return month.length === 6 ? `${month.slice(4, 6)}.${month.slice(0, 4)}` : month;
}

/** The text colour of the theme; echarts draws on a canvas and cannot read CSS variables. */
function themeColor(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/**
 * Users per month across all tenants (line), each tenant that went live marked with its logo at the
 * month of its `live` milestone. Platform tenant only — the parent gates it with `isPlatform()`.
 * Collapsible; collapsed by default below `SIZE_MD`. The data is fetched on the first expansion.
 *
 * echarts loads lazily on first render (lazy-loading skill): only `import type` from echarts here.
 */
@Component({
  selector: 'okr-prospect-user-chart',
  standalone: true,
  imports: [NgxEchartsDirective, IonCard, IonCardHeader, IonCardTitle, IonCardContent, Spinner],
  providers: [
    provideEchartsCore({
      echarts: async () => {
        const [core, charts, comps, rend] = await Promise.all([
          import('echarts/core'), import('echarts/charts'), import('echarts/components'), import('echarts/renderers'),
        ]);
        core.use([charts.LineChart, comps.GridComponent, comps.TooltipComponent, comps.MarkPointComponent, rend.CanvasRenderer]);
        return core;
      },
    }),
  ],
  styles: [`
    ion-card { margin-inline: 8px; }
    .toggle { all: unset; cursor: pointer; display: block; width: 100%; }
    .chart { height: 260px; width: 100%; }
    .error { color: var(--ion-color-danger); }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <button type="button" class="toggle" [attr.aria-expanded]="open()" [attr.aria-label]="i18n().chart_toggle()" (click)="toggle()">
          <ion-card-title>{{ i18n().chart_title() }}</ion-card-title>
        </button>
      </ion-card-header>
      @if(open()) {
        <ion-card-content>
          @if(error()) {
            <p class="error">{{ i18n().chart_error() }}</p>
          } @else if(options(); as opts) {
            <div echarts [options]="opts" class="chart"></div>
          } @else {
            <okr-spinner />
          }
        </ion-card-content>
      }
    </ion-card>
  `,
})
export class ProspectUserChart {
  private readonly prospectService = inject(ProspectService);

  public readonly i18n = input.required<ProspectI18n>();

  protected readonly open = signal(false);
  protected readonly error = signal(false);
  private readonly history = signal<UserHistory | undefined>(undefined);
  private requested = false;

  constructor() {
    if (typeof window !== 'undefined' && window.innerWidth >= SIZE_MD) this.toggle();
  }

  protected toggle(): void {
    this.open.update(v => !v);
    if (this.open() && !this.requested) {
      this.requested = true;
      void this.load();
    }
  }

  private async load(): Promise<void> {
    try {
      this.history.set(await this.prospectService.userHistory());
    } catch {
      this.requested = false;
      this.error.set(true);
    }
  }

  protected readonly options = computed<EChartsOption | undefined>(() => {
    const h = this.history();
    if (!h) return undefined;
    const i18n = this.i18n();
    const text = themeColor('--ion-text-color', '#666666');
    const color = themeColor('--ion-color-primary', '#3880ff');
    const months = h.months.map(formatMonth);
    const marks = h.live
      .map(l => ({ l, index: h.months.indexOf(l.month) }))
      .filter(m => m.index >= 0)
      .map(({ l, index }) => ({
        name: l.name,
        coord: [index, h.totals[index]],
        symbol: l.logoUrl ? `image://${l.logoUrl}` : 'pin',
        symbolSize: 28,
      }));
    return {
      grid: { left: 8, right: 16, top: 40, bottom: 8, containLabel: true },
      tooltip: {
        trigger: 'item',
        formatter: (p: unknown) => {
          const param = p as { componentType: string; name: string; dataIndex: number };
          if (param.componentType === 'markPoint') {
            const live = h.live.filter(l => l.name === param.name)[0];
            return `${param.name}<br/>${i18n.chart_live()}: ${live ? formatMonth(live.month) : ''}`;
          }
          return `${months[param.dataIndex]}<br/>${i18n.chart_users()}: ${h.totals[param.dataIndex]}`;
        },
      },
      xAxis: { type: 'category', boundaryGap: false, data: months, axisLabel: { color: text } },
      yAxis: { type: 'value', minInterval: 1, axisLabel: { color: text } },
      series: [{
        name: i18n.chart_users(),
        type: 'line',
        data: h.totals,
        color,
        symbolSize: 5,
        areaStyle: { opacity: 0.12 },
        markPoint: { data: marks, tooltip: { trigger: 'item' } },
      }],
    };
  });
}
