import { TripStatsYear } from '@okr/trip-util';

const WIDTH = 1600;
const HEIGHT = 900;
const TEXT = '#222222';
const LINE = '#1f6fb2';

/**
 * Draws the km per year as a PNG. White with dark text whatever the theme: the picture ends up in a report.
 * ECharts is loaded here and only here, so it never reaches the startup bundle.
 */
export async function renderYearChart(title: string, years: TripStatsYear[]): Promise<Blob> {
  const [core, charts, comps, rend] = await Promise.all([
    import('echarts/core'), import('echarts/charts'), import('echarts/components'), import('echarts/renderers'),
  ]);
  core.use([charts.LineChart, comps.GridComponent, comps.TitleComponent, rend.CanvasRenderer]);

  // never attached to the page; the size comes from the options
  const chart = core.init(document.createElement('div'), undefined, {
    renderer: 'canvas', width: WIDTH, height: HEIGHT, devicePixelRatio: 1,
  });
  try {
    chart.setOption({
      animation: false,
      backgroundColor: '#ffffff',
      title: { text: title, left: 'center', top: 30, textStyle: { color: TEXT, fontSize: 32, width: WIDTH - 120, overflow: 'break' } },
      grid: { left: 60, right: 60, top: 150, bottom: 50, containLabel: true },
      xAxis: { type: 'category', data: years.map((y) => String(y.year)), axisLabel: { color: TEXT, fontSize: 22 } },
      yAxis: { type: 'value', name: 'km', nameTextStyle: { color: TEXT, fontSize: 22 }, axisLabel: { color: TEXT, fontSize: 22 } },
      series: [{
        type: 'line', data: years.map((y) => y.km), symbolSize: 12,
        lineStyle: { width: 4, color: LINE }, itemStyle: { color: LINE },
        label: { show: true, position: 'top', color: TEXT, fontSize: 22 },
      }],
    });
    return pngToBlob(chart.getDataURL({ type: 'png' }));
  } finally {
    chart.dispose();
  }
}

/** `fetch()` of a data url is refused by the content security policy. */
function pngToBlob(dataUrl: string): Blob {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  return new Blob([Uint8Array.from(binary, (c) => c.charCodeAt(0))], { type: 'image/png' });
}
