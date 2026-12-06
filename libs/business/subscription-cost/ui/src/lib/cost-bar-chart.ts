import { Component, computed, input } from '@angular/core';
import type { BarSeriesOption, EChartsOption } from 'echarts';
import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';

import { CostItemSeries, formatChf, formatMonth } from '@okr/business-subscription-cost-util';

import { chf, cssColor } from './cost-chart.theme';

interface TooltipParam {
  seriesName: string;
  value: number | null | undefined;
  marker: string;
  dataIndex: number;
}

/**
 * The 12-month bar chart of one subscription, stacked by line item (e.g. the GCP services).
 * echarts loads lazily on first render: only `import type` from echarts here.
 */
@Component({
  selector: 'okr-cost-bar-chart',
  imports: [NgxEchartsDirective],
  providers: [
    provideEchartsCore({
      echarts: async () => {
        const [core, charts, comps, rend] = await Promise.all([
          import('echarts/core'), import('echarts/charts'), import('echarts/components'), import('echarts/renderers'),
        ]);
        core.use([charts.BarChart, comps.GridComponent, comps.LegendComponent, comps.TooltipComponent, rend.CanvasRenderer]);
        return core;
      },
    }),
  ],
  styles: [`.chart { height: 240px; width: 100%; }`],
  template: `<div echarts [options]="options()" class="chart"></div>`,
})
export class CostBarChart {
  public readonly months = input.required<string[]>();
  public readonly items = input.required<CostItemSeries[]>();
  /** Label of the item '' (the whole subscription). */
  public readonly allLabel = input.required<string>();

  protected readonly options = computed<EChartsOption>(() => {
    const months = this.months();
    const text = cssColor('--ion-text-color', '#666666');
    const series: BarSeriesOption[] = this.items().map(s => ({
      name: s.item || this.allLabel(),
      type: 'bar',
      stack: 'cost',
      data: s.values.map(v => chf(v)),
    }));
    return {
      grid: { left: 8, right: 16, top: series.length > 1 ? 40 : 16, bottom: 8, containLabel: true },
      legend: series.length > 1 ? { top: 0, type: 'scroll', textStyle: { color: text } } : { show: false },
      tooltip: {
        trigger: 'axis',
        formatter: (raw: unknown) => {
          const params = ((Array.isArray(raw) ? raw : [raw]) as TooltipParam[]).filter(p => typeof p.value === 'number' && p.value !== 0);
          const month = months[(Array.isArray(raw) ? raw[0] : raw)?.dataIndex ?? 0] ?? '';
          return [formatMonth(month), ...params.map(p => `${p.marker}${p.seriesName}: CHF ${formatChf(Math.round((p.value as number) * 100))}`)].join('<br/>');
        },
      },
      xAxis: { type: 'category', data: months.map(formatMonth), axisLabel: { color: text } },
      yAxis: { type: 'value', name: 'CHF', nameTextStyle: { color: text }, axisLabel: { color: text } },
      series,
    };
  });
}
