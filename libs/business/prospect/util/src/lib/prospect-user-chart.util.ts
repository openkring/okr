import type { UserHistory } from './prospect.util';

type LiveEntry = UserHistory['live'][number];

/** yyyyMM → MM.yyyy */
export function formatChartMonth(month: string): string {
  return month.length === 6 ? `${month.slice(4, 6)}.${month.slice(0, 4)}` : month;
}

/** Escapes text for ECharts' HTML tooltips; tenant names are editable by tenant admins. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/** `image://<url>` for an http(s) logo, else the default `pin` symbol. */
export function liveSymbol(logoUrl: string): string {
  return /^https?:\/\/[^\s"'<>]+$/i.test(logoUrl) ? `image://${logoUrl}` : 'pin';
}

/** The go-live markers that fall into the history's months, in the order of the markPoint data. */
export function liveMarks(h: UserHistory): { live: LiveEntry; index: number }[] {
  return h.live.map(live => ({ live, index: h.months.indexOf(live.month) })).filter(m => m.index >= 0);
}

/** Tooltip HTML of a go-live marker (data index = position in `liveMarks`); every tenant value is escaped. */
export function liveTooltip(marks: { live: LiveEntry }[], dataIndex: number, liveLabel: string): string {
  const live = marks[dataIndex]?.live;
  return live ? `${escapeHtml(live.name)}<br/>${escapeHtml(liveLabel)}: ${formatChartMonth(live.month)}` : '';
}
