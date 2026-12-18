import { Signal } from '@angular/core';

/**
 * MUST mirror the lib's physical path under `libs/` — `libs/business/subscription-cost/util` →
 * `'@business/subscription-cost/util.'`. A wrong prefix makes every key 404 at runtime.
 * Placeholders use single braces ({month}) and are filled with `fill()`: translateAll erases `{{x}}`.
 */
const PFX = '@business/subscription-cost/util.';

export const SUBSCRIPTION_COST_I18N_KEYS = {
  title:              PFX + 'title',
  subtitle:           PFX + 'subtitle',
  empty:              PFX + 'empty',
  loadFailed:         PFX + 'loadFailed',

  segment_all:         PFX + 'segment.all',
  segment_operational: PFX + 'segment.operational',
  segment_development: PFX + 'segment.development',
  segment_membership:  PFX + 'segment.membership',
  segment_marketing:   PFX + 'segment.marketing',

  refresh:            PFX + 'refresh.label',
  refresh_conf:       PFX + 'refresh.conf',
  refresh_error:      PFX + 'refresh.error',
  add:                PFX + 'add',

  kpi_total:          PFX + 'kpi.total',
  kpi_previous:       PFX + 'kpi.previous',
  kpi_no_previous:    PFX + 'kpi.noPrevious',
  kpi_last12:         PFX + 'kpi.last12',

  chart_title:        PFX + 'chart.title',
  chart_total:        PFX + 'chart.total',
  chart_current:      PFX + 'chart.current',
  chart_estimate:     PFX + 'chart.estimate',
  chart_forecast:     PFX + 'chart.forecast',

  top3_title:         PFX + 'top3.title',
  top3_empty:         PFX + 'top3.empty',

  providers_title:    PFX + 'providers.title',
  card_plan:          PFX + 'card.plan',
  card_missing:       PFX + 'card.missing',
  card_estimate:      PFX + 'card.estimate',
  card_cancelled:     PFX + 'card.cancelled',

  detail_plan:        PFX + 'detail.plan',
  detail_cycle:       PFX + 'detail.cycle',
  detail_currency:    PFX + 'detail.currency',
  detail_source:      PFX + 'detail.source',
  detail_last_sync:   PFX + 'detail.lastSync',
  detail_never:       PFX + 'detail.never',
  detail_no_price:    PFX + 'detail.noPrice',
  detail_chart:       PFX + 'detail.chart',
  detail_months:      PFX + 'detail.months',
  detail_item_all:    PFX + 'detail.itemAll',
  detail_close:       PFX + 'detail.close',
  link_billing:       PFX + 'link.billing',
  link_dpa:           PFX + 'link.dpa',
  link_no_dpa:        PFX + 'link.noDpa',
  link_contract:      PFX + 'link.contract',

  entry_bill:         PFX + 'entry.bill',
  entry_api:          PFX + 'entry.api',
  entry_plan:         PFX + 'entry.plan',
  entry_manual:       PFX + 'entry.manual',

  costSource_api:     PFX + 'costSource.api',
  costSource_csv:     PFX + 'costSource.csv',
  costSource_pdf:     PFX + 'costSource.pdf',
  costSource_manual:  PFX + 'costSource.manual',

  cycle_monthly:      PFX + 'cycle.monthly',
  cycle_quarterly:    PFX + 'cycle.quarterly',
  cycle_yearly:       PFX + 'cycle.yearly',
  cycle_once:         PFX + 'cycle.once',
  per_month:          PFX + 'cycle.perMonth',
} satisfies Record<string, string>;

export type SubscriptionCostI18n = { [K in keyof typeof SUBSCRIPTION_COST_I18N_KEYS]: Signal<string> };
