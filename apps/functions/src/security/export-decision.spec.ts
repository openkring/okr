import { describe, expect, it } from 'vitest';
import type { SecurityActivityModel } from '@okr/shared-models';
import type { ActorContext } from './activity-check';
import { exportDecision } from './export-decision';

const now = new Date('2026-12-14T10:15:00.000Z');
const past = (functionName: string, minutesAgo: number): SecurityActivityModel => ({
  type: 'export', at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(), functionName, details: { pii: 'true', kind: 'zip', feature: 'security' },
} as unknown as SecurityActivityModel);
const decide = (activities: SecurityActivityModel[]) => exportDecision(
  { activities, takeoverWithin24h: false, countryAllowed: true } as unknown as ActorContext,
  { type: 'export', kind: 'csv', pii: true, rows: 10, impersonated: false, carddavNewNetwork: false }, now,
);

describe('exportDecision: the operator\'s forensic reports', () => {
  it('counts ordinary exports of the last hour', () => {
    expect(decide([1, 2, 3, 4].map((m) => past('exportMyData', m))).rules).toContain('exportBurst');
  });

  it('does not count the reports of exportSecurityReport towards a burst', () => {
    const d = decide([1, 2, 3, 4, 5].map((m) => past('exportSecurityReport', m)));
    expect(d.rules).not.toContain('exportBurst');
    expect(d.type).toBe('export');
  });
});
