import { Component, computed, input } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle } from '@ionic/angular';
import type { EChartsOption, LineSeriesOption } from 'echarts';
import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';

import { costLine, formatChf, formatMonth, MonthTotal, SubscriptionCostI18n } from '@okr/business-subscription-cost-util';

import { chf, cssColor } from './cost-chart.theme';

type LineField = 'total' | 'operational' | 'development';

interface TooltipParam {
  seriesName: string;
  value: number | null | undefined;
  marker: string;
  dataIndex: number;
}

/**
 * The trend graph (spec 1.198 §7.1): total (area), Betrieb (solid), Entwicklung (dashed), one CHF
 * axis. The last point is the current month, drawn as its own dashed segment from the last complete
 * month (§12 Q7). Months made only of plan estimates are lighter.
 *
 * echarts loads lazily on first render (lazy-loading skill): only `import type` from echarts here.
 */
@Component({
  selector: 'okr-cost-trend-chart',
  imports: [NgxEchartsDirective, IonCard, IonCardHeader, IonCardTitle, IonCardContent],
  providers: [
    provideEchartsCore({
      echarts: async () => {
        const [core, charts, comps, rend] = await Promise.all([
          import('echarts/core'), import('echarts/charts'), import('echarts/components'), import('echarts/renderers'),
        ]);
        core.use([charts.LineChart, comps.GridComponent, comps.LegendComponent, comps.TooltipComponent, rend.CanvasRenderer]);
        return core;
      },
    }),
  ],
  styles: [`
    ion-card { margin-inline: 0; }
    .chart { height: 300px; width: 100%; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().chart_title() }}</ion-card-title>
      </ion-card-header>
      <ion-card-content>
        <div echarts [options]="options()" class="chart"></div>
      </ion-card-content>
    </ion-card>
  `,
})
export class CostTrendChart {
  /** One per month, ascending; the last one is the current month-to-date. */
  public readonly totals = input.required<MonthTotal[]>();
  public readonly planMonths = input<string[]>([]);
  public readonly i18n = input.required<SubscriptionCostI18n>();

  protected readonly options = computed<EChartsOption>(() => {
    const totals = this.totals();
    const i18n = this.i18n();
    const planMonths = new Set(this.planMonths());
    const lastIndex = totals.length - 1;
    const colors = {
      total: cssColor('--ion-color-primary', '#3880ff'),
      operational: cssColor('--ion-color-secondary', '#3dc2ff'),
      development: cssColor('--ion-color-tertiary', '#5260ff'),
      text: cssColor('--ion-text-color', '#666666'),
    };
    const names: Record<LineField, string> = {
      total: i18n.chart_total(),
      operational: i18n.segment_operational(),
      development: i18n.segment_development(),
    };

    const series = (field: LineField, dashed: boolean, area: boolean): LineSeriesOption[] => {
      const line = costLine(totals, field);
      const point = (value: number | null, i: number) =>
        planMonths.has(totals[i].month) ? { value: chf(value), itemStyle: { opacity: 0.4 } } : chf(value);
      const base: LineSeriesOption = {
        name: names[field],
        type: 'line',
        symbolSize: 6,
        color: colors[field],
        connectNulls: false,
      };
      return [
        { ...base, data: line.complete.map(point) as LineSeriesOption['data'],
          lineStyle: { type: dashed ? 'dashed' : 'solid', width: 2 },
          ...(area ? { areaStyle: { opacity: 0.12 } } : {}) },
        { ...base, data: line.current.map(point) as LineSeriesOption['data'],
          lineStyle: { type: dashed ? 'dotted' : 'dashed', width: 2, opacity: 0.7 }, tooltip: { show: false } },
      ];
    };

    return {
      grid: { left: 8, right: 16, top: 40, bottom: 8, containLabel: true },
      legend: { top: 0, textStyle: { color: colors.text }, data: Object.values(names) },
      tooltip: {
        trigger: 'axis',
        formatter: (raw: unknown) => {
          const params = (Array.isArray(raw) ? raw : [raw]) as TooltipParam[];
          if (params.length === 0) return '';
          const index = params[0].dataIndex;
          const month = totals[index]?.month ?? '';
          // the complete and the current segment share a name: one line per series name
          const byName = new Map<string, TooltipParam>();
          for (const p of params) {
            if (typeof p.value === 'number' && !byName.has(p.seriesName)) byName.set(p.seriesName, p);
          }
          const lines = [...byName.values()]
            .map(p => `${p.marker}${p.seriesName}: CHF ${formatChf(Math.round((p.value as number) * 100))}`);
          const notes = [
            index === lastIndex ? i18n.chart_current() : '',
            planMonths.has(month) ? i18n.chart_estimate() : '',
          ].filter(Boolean);
          return [`${formatMonth(month)}${notes.length ? ` (${notes.join(', ')})` : ''}`, ...lines].join('<br/>');
        },
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: totals.map(t => formatMonth(t.month)),
        axisLabel: { color: colors.text },
      },
      yAxis: {
        type: 'value',
        name: 'CHF',
        nameTextStyle: { color: colors.text },
        axisLabel: { color: colors.text },
      },
      series: [
        ...series('total', false, true),
        ...series('operational', false, false),
        ...series('development', true, false),
      ],
    };
  });
}
