import { describe, expect, it } from 'vitest';

import { RoleName } from '@okr/shared-models';

import { AOC_AREA_IDS, AOC_AREAS, AOC_AREA_ROUTES, AocArea, isOperationVisible, visibleAocCards } from './aoc-areas';

const ctx = (tenantId: string, over: { enabled?: string[]; roles?: RoleName[] } = {}) => ({
  tenantId,
  isEnabled: (b: string) => (over.enabled ? over.enabled.includes(b) : true),
  hasRole: (r: RoleName) => (over.roles ? over.roles.includes(r) : true),
});
const ids = (area: AocArea, c: ReturnType<typeof ctx>) => visibleAocCards(AOC_AREAS, area, c).map(x => x.id);

/** Every route target, verified against feature-catalogue.ts / the app routes (2026-10-20). */
const EXPECTED_ROUTES: Record<string, string> = {
  users: '/user/all/c-users',
  notifications: '/aoc/notifications',
  aliasSpaces: '/alias/spaces',
  aliases: '/alias/all/alias-context',
  sessions: '/aoc/sessions',
  status: '/aoc/status',
  register: '/security/register',
  privacyAudit: '/security/privacy-audit',
  allocation: '/operator/allocation',
  security: '/operator/security',
  activity: '/activity',
  emailEvents: '/aoc/email',
  gemini: '/aoc/gemini',
  chatMaintenance: '/operator/chat',
  uhuModeration: '/private/uhu/moderation',
  escalations: '/ticket/all',
  features: '/tenant/features',
  settings: '/tenant/settings',
  operatorSettings: '/operator/settings',
  operatorWebsites: '/operator/websites/all/websites-review-context',
  workflow: '/workflow/all/workflow-context',
};
const EXPECTED_OPERATIONS: Record<string, string> = {
  privacy: 'privacy',
  iban: 'iban',
  validate: 'validate',
  reindex: 'reindex',
  packageScan: 'packageScan',
  reload: 'reload',
  upgrade: 'upgrade',
};

describe('AOC_AREAS', () => {
  it('has unique ids', () => {
    const all = AOC_AREAS.map(c => c.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('pins every route target', () => {
    const routes = Object.fromEntries(AOC_AREAS.filter(c => 'route' in c.target).map(c => [c.id, (c.target as { route: string }).route]));
    expect(routes).toEqual(EXPECTED_ROUTES);
    for (const r of Object.values(routes)) expect(r.startsWith('/')).toBe(true);
  });

  it('pins every operation target', () => {
    const ops = Object.fromEntries(AOC_AREAS.filter(c => 'operation' in c.target).map(c => [c.id, (c.target as { operation: string }).operation]));
    expect(ops).toEqual(EXPECTED_OPERATIONS);
  });

  it('requires admin and has an i18n label and effect on every card', () => {
    for (const c of AOC_AREAS) {
      expect(c.roleNeeded).toBe('admin');
      expect(c.labelKey).toContain('hub.card.' + c.id + '.label');
      expect(c.effectKey).toContain('hub.card.' + c.id + '.effect');
    }
  });

  it('exposes the four hub routes', () => {
    expect(AOC_AREA_ROUTES).toEqual({ access: '/aoc/access', ops: '/aoc/ops', config: '/aoc/config', data: '/aoc/data' });
  });
});

describe('visibleAocCards', () => {
  it('aliasSpaces sits in config, aliases in ops, both gated by the alias block', () => {
    expect(ids('config', ctx('scs', { enabled: ['aoc', 'alias'] }))).toContain('aliasSpaces');
    expect(ids('config', ctx('scs', { enabled: ['aoc'] }))).not.toContain('aliasSpaces');
    expect(ids('ops', ctx('scs', { enabled: ['aoc', 'alias'] }))).toContain('aliases');
    expect(ids('ops', ctx('scs', { enabled: ['aoc'] }))).not.toContain('aliases');
  });

  it('alias cards are admin-only', () => {
    const c = ctx('scs', { roles: ['privileged'] });
    expect(ids('config', c)).not.toContain('aliasSpaces');
    expect(ids('ops', c)).not.toContain('aliases');
  });

  it('hides operator cards for scs and shows them for bka', () => {
    expect(ids('ops', ctx('scs'))).not.toContain('emailEvents');
    expect(ids('ops', ctx('scs'))).not.toContain('gemini');
    expect(ids('ops', ctx('scs'))).not.toContain('chatMaintenance');
    expect(ids('ops', ctx('scs'))).not.toContain('uhuModeration');
    expect(ids('access', ctx('scs'))).not.toContain('allocation');
    expect(ids('access', ctx('scs'))).not.toContain('security');
    expect(ids('config', ctx('scs'))).toEqual(['features', 'settings', 'aliasSpaces', 'workflow']);
    expect(ids('config', ctx('bka'))).toEqual(['features', 'settings', 'aliasSpaces', 'operatorSettings', 'operatorWebsites', 'workflow']);
    expect(ids('ops', ctx('bka'))).toEqual(['status', 'activity', 'aliases', 'emailEvents', 'gemini', 'chatMaintenance', 'uhuModeration', 'packageScan', 'reload', 'upgrade']);
    expect(ids('access', ctx('bka'))).toEqual(['users', 'notifications', 'sessions', 'register', 'privacyAudit', 'privacy', 'iban', 'allocation', 'security']);
    expect(ids('data', ctx('scs'))).toEqual(['validate', 'reindex']);
    expect(ids('data', ctx('bka'))).toEqual(['validate', 'reindex']);
  });

  it('shows Eskalationen only for kring and only with the business block', () => {
    expect(ids('ops', ctx('scs'))).not.toContain('escalations');
    expect(ids('ops', ctx('bka'))).not.toContain('escalations');
    expect(ids('ops', ctx('kring'))).toContain('escalations');
    expect(ids('ops', ctx('kring', { enabled: ['aoc'] }))).not.toContain('escalations');
  });

  it('shows all four areas on kring, like on every catalogue-composed app', () => {
    expect(ids('access', ctx('kring'))).toEqual(['users', 'notifications', 'sessions', 'register', 'privacyAudit', 'privacy', 'iban']);
    expect(ids('ops', ctx('kring'))).toEqual(['status', 'activity', 'aliases', 'reload', 'upgrade', 'escalations']);
    expect(ids('config', ctx('kring'))).toEqual(['features', 'settings', 'aliasSpaces', 'workflow']);
    expect(ids('data', ctx('kring'))).toEqual(['validate', 'reindex']);
  });

  it('filters by role', () => {
    expect(ids('access', ctx('scs', { roles: ['registered'] }))).toEqual([]);
    expect(ids('access', ctx('scs', { roles: ['admin'] }))).toContain('users');
  });

  it('filters by feature block', () => {
    expect(ids('access', ctx('scs', { enabled: ['user'] }))).toEqual(['users']);
  });
});

describe('the Dienst-Status card', () => {
  it('shows on Betrieb for an admin of any tenant', () => {
    expect(ids('ops', ctx('scs'))[0]).toBe('status');
    expect(ids('ops', ctx('elab'))).toContain('status');
  });

  it('stays hidden from a non-admin', () => {
    expect(ids('ops', ctx('scs', { roles: ['registered'] }))).not.toContain('status');
  });
});

describe('isOperationVisible', () => {
  it('allows an operation only when its card is visible in some area', () => {
    expect(isOperationVisible(AOC_AREAS, 'validate', ctx('scs'))).toBe(true);
    expect(isOperationVisible(AOC_AREAS, 'iban', ctx('scs'))).toBe(true);
    expect(isOperationVisible(AOC_AREAS, 'iban', ctx('kring'))).toBe(true);
    expect(isOperationVisible(AOC_AREAS, 'privacy', ctx('scs'))).toBe(true);
    expect(isOperationVisible(AOC_AREAS, 'privacy', ctx('scs', { roles: ['privileged'] }))).toBe(false);
    expect(isOperationVisible(AOC_AREAS, 'validate', ctx('scs', { roles: ['registered'] }))).toBe(false);
    expect(isOperationVisible(AOC_AREAS, 'reindex', ctx('scs', { enabled: ['user'] }))).toBe(false);
    expect(isOperationVisible(AOC_AREAS, 'unknown', ctx('bka'))).toBe(false);
  });

  it('lists the four areas in hub order', () => {
    expect(AOC_AREA_IDS).toEqual(['access', 'ops', 'config', 'data']);
  });
});

describe('the Paket-Schwachstellen card', () => {
  it('shows to the operator only', () => {
    expect(ids('ops', ctx('bka'))).toContain('packageScan');
    expect(ids('ops', ctx('scs'))).not.toContain('packageScan');
  });
});
