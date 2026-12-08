// apps/functions/src/business/user-history.logic.ts
//
// Pure logic of the CRM "total users per month" chart (callable `prospectUserHistory`).

export interface TenantMonthValue { tenantId: string; period: string /* yyyyMM */; totalUsers: number }

/** `months` periods (yyyyMM) ending at `endPeriod`, ascending, inclusive. */
export function monthRange(endPeriod: string, months: number): string[] {
  let year = Number(endPeriod.slice(0, 4));
  let month = Number(endPeriod.slice(4, 6));
  const out: string[] = [];
  for (let i = 0; i < months; i++) {
    out.unshift(`${year}${String(month).padStart(2, '0')}`);
    month--;
    if (month === 0) { month = 12; year--; }
  }
  return out;
}

/**
 * One value per tenant and month. A tenant measured by both sources in the same month counts once:
 * the billing run wins over the metering record.
 */
export function mergeSources(billing: TenantMonthValue[], metering: TenantMonthValue[]): TenantMonthValue[] {
  const byKey = new Map<string, TenantMonthValue>();
  for (const v of metering) byKey.set(`${v.tenantId}|${v.period}`, v);
  for (const v of billing) byKey.set(`${v.tenantId}|${v.period}`, v);
  return [...byKey.values()];
}

/**
 * Sum over all tenants per month. A tenant carries its last known value forward until it is measured
 * again, and is not counted before its first value.
 */
export function totalsByMonth(values: TenantMonthValue[], months: string[]): number[] {
  const perTenant = new Map<string, TenantMonthValue[]>();
  for (const v of values) {
    const list = perTenant.get(v.tenantId) ?? [];
    list.push(v);
    perTenant.set(v.tenantId, list);
  }
  for (const list of perTenant.values()) list.sort((a, b) => a.period.localeCompare(b.period));
  return months.map((month) => {
    let sum = 0;
    for (const list of perTenant.values()) {
      let last: TenantMonthValue | undefined;
      for (const v of list) { if (v.period <= month) last = v; else break; }
      if (last) sum += last.totalUsers;
    }
    return sum;
  });
}
