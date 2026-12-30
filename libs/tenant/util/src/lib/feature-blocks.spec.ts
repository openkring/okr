import { describe, expect, it } from 'vitest';
import { CMS_MENU_ORDER, COMM_MENU_ORDER, FEATURE_BLOCKS, TRAVEL_MENU_ORDER } from './feature-blocks';
import type { MenuSpec } from './feature-catalogue.types';
import { blockOwnersOfMenuKey } from './feature-routes.util';
import { holdersOf } from './feature-deps.util';
import { effectiveFeatures } from './feature-rollout.util';

/**
 * `blockOfMenuKey` (`feature-routes.util.ts`) is fed a menu doc's `name` — the field
 * `MenuService.read` resolves by (`findByKey(this.list(), name, 'name')`,
 * `menu.service.ts`) — but it matches against every `MenuSpec.key` in the catalogue. That
 * only works if `key === name` on EVERY spec, always. Nothing in the type system pins this
 * (see `MenuSpec`'s doc comment in `feature-catalogue.types.ts`); a block author who writes
 * a spec where they differ — entirely legal per the type — silently breaks the feature-block
 * visibility filter (`MenuStore.menu` in `cms-menu-feature`): the item is misclassified as a
 * tenant-authored entry and always renders, even when its owning block is disabled for the
 * tenant. Nothing goes red anywhere else — this spec is the only thing that catches it.
 *
 * Deliberately asserts against the REAL `FEATURE_BLOCKS`, not a local fixture (contrast with
 * `blockOfMenuKey`'s own tests in `feature-routes.util.spec.ts`, which use a local catalogue
 * specifically to avoid churning as Tasks 12-18 add ~29 more blocks). This assertion is a
 * universal quantifier — "every spec, forever, key === name" — so it does NOT churn as blocks
 * are added; asserting it against the real catalogue is the whole point.
 */
describe('FEATURE_BLOCKS menu spec invariant', () => {
  it('every MenuSpec (recursively, including children) has key === name', () => {
    const mismatches: string[] = [];
    const visit = (blockId: string, spec: MenuSpec): void => {
      if (spec.key !== spec.name) {
        mismatches.push(`block '${blockId}': spec key '${spec.key}' !== name '${spec.name}'`);
      }
      (spec.children ?? []).forEach(child => visit(blockId, child));
    };
    FEATURE_BLOCKS.forEach(block => block.menu.forEach(spec => visit(block.id, spec)));
    expect(mismatches).toEqual([]);
  });
});

/**
 * Spec 1.101 phase 2: every domain's maintenance check sits at the END of that domain's context
 * menu, behind a divider whose `roleNeeded` matches the row. They no longer live under `aoc-menu`.
 */
describe('FEATURE_BLOCKS Wartung rows (1.101 phase 2)', () => {
  const findContext = (name: string) => {
    for (const block of FEATURE_BLOCKS) {
      const hit = block.menu.find(spec => spec.name === name);
      if (hit) return hit;
    }
    return undefined;
  };
  const cases: [string, string, string, string, string, string][] = [
    // context menu, divider, divider role, row, action, row role
    ['c-calevents', 'maint-divider', 'admin', 'calevent-check-duplicates', 'call', 'admin'],
    ['c-pages', 'maint-divider-content', 'contentAdmin', 'page-integrity', 'navigate', 'contentAdmin'],
    ['c-documents', 'maint-divider', 'admin', 'document-orphans', 'navigate', 'admin'],
    ['c-trips', 'maint-divider', 'admin', 'trip-kiosk', 'navigate', 'admin'],
  ];

  it.each(cases)('%s ends with %s then %s', (ctx, divider, dividerRole, row, action, rowRole) => {
    const children = findContext(ctx)?.children ?? [];
    const tail = children.slice(-2);
    expect(tail.map(c => c.name)).toEqual([divider, row]);
    expect(tail[0]).toMatchObject({ action: 'divider', url: '', roleNeeded: dividerRole });
    expect(tail[1]).toMatchObject({ action, roleNeeded: rowRole });
  });

  it('c-diary ends with the divider, the place/person repair page and the Drive export, all admin', () => {
    const tail = (findContext('c-diary')?.children ?? []).slice(-3);
    expect(tail.map(c => c.name)).toEqual(['maint-divider', 'diary-import', 'diary-export-archive']);
    expect(tail[0]).toMatchObject({ action: 'divider', url: '', roleNeeded: 'admin' });
    expect(tail.slice(1).map(c => [c.url, c.action, c.roleNeeded])).toEqual([
      ['/diary/import', 'navigate', 'admin'],
      ['exportArchive', 'call', 'admin'],
    ]);
  });

  it('c-diary offers the automatic entries to every member of the diary, before the admin rows', () => {
    const children = findContext('c-diary')?.children ?? [];
    const row = children.findIndex(c => c.name === 'diary-automation');
    expect(children[row]).toMatchObject({ url: 'automation', action: 'call', roleNeeded: 'registered' });
    expect(children[row + 1].name).toBe('maint-divider');
  });

  it.each([['c-persons', 2], ['c-orgs', 1], ['c-prel', 1]])('%s opens for a memberAdmin in every block that declares it', (key, count) => {
    const roles = FEATURE_BLOCKS.flatMap((b) => b.menu ?? []).filter((m) => m.key === key).map((m) => m.roleNeeded);
    expect(roles).toEqual(Array(count).fill('memberAdmin'));
  });

  it('org-add needs memberAdmin, the role OrgStore.add asks for', () => {
    expect(findContext('c-orgs')?.children?.find((c) => c.key === 'org-add')?.roleNeeded).toBe('memberAdmin');
  });

  it.each([['c-persons', 'person-date-analysis'], ['c-orgs', 'org-date-analysis']])('%s offers the date analysis to a memberAdmin', (key, name) => {
    expect(findContext(key)?.children?.find((c) => c.name === name)).toMatchObject({ url: 'dateAnalysis', action: 'call', roleNeeded: 'memberAdmin' });
  });

  it('c-persons ends with the divider, the favourite-address check and the Bexio contacts page, all admin', () => {
    const tail = (findContext('c-persons')?.children ?? []).slice(-3);
    expect(tail.map(c => c.name)).toEqual(['maint-divider', 'person-check-favaddress', 'person-bexio-contacts']);
    expect(tail[0]).toMatchObject({ action: 'divider', url: '', roleNeeded: 'admin' });
    expect(tail.slice(1).map(c => [c.url, c.action, c.roleNeeded])).toEqual([
      ['checkFavAddresses', 'call', 'admin'],
      ['/person/bexio-contacts', 'navigate', 'admin'],
    ]);
  });

  it('Strecken is its own free block, apart from the Logbuch (split 2026-11-26)', () => {
    expect(blockOwnersOfMenuKey(FEATURE_BLOCKS, 'trip-tracker')).toEqual(['tracker']);
    expect(blockOwnersOfMenuKey(FEATURE_BLOCKS, 'logbuch')).toEqual(['trip']);
    const tracker = FEATURE_BLOCKS.find(b => b.id === 'tracker');
    expect(tracker).toMatchObject({ dependsOn: [], defaultAvailability: 'ga' });
    expect(tracker?.core).toBeFalsy();
  });

  it('c-trips holds the tripAdmin maintenance row before the admin-only kiosk row', () => {
    const tail = (findContext('c-trips')?.children ?? []).slice(-4);
    expect(tail.map(c => c.name)).toEqual(['maint-divider-trip', 'trip-maintenance', 'maint-divider', 'trip-kiosk']);
    expect(tail[1]).toMatchObject({ action: 'navigate', url: '/trips/maintenance', roleNeeded: 'tripAdmin' });
    expect(tail[3]).toMatchObject({ action: 'navigate', url: '/trips/kiosk', roleNeeded: 'admin' });
  });

  it('c-groups ends with the divider, the hygiene check and the three chat sync rows, all admin', () => {
    const children = findContext('c-groups')?.children ?? [];
    const tail = children.slice(-5);
    expect(tail.map(c => c.name)).toEqual(['maint-divider', 'group-check-hygiene', 'group-chat-members', 'group-chat-postpolicy', 'group-chat-guests']);
    expect(tail[0]).toMatchObject({ action: 'divider', url: '', roleNeeded: 'admin' });
    expect(tail.slice(1).map(c => [c.url, c.action, c.roleNeeded])).toEqual([
      ['checkHygiene', 'call', 'admin'],
      ['chatMembers', 'call', 'admin'],
      ['chatPostPolicy', 'call', 'admin'],
      ['chatGuests', 'call', 'admin'],
    ]);
  });

  it('c-membership ends with the member maintenance divider, the four membership reports and the SRV page, all memberAdmin', () => {
    const children = findContext('c-membership')?.children ?? [];
    const tail = children.slice(-6);
    expect(tail.map(c => c.name)).toEqual(['maint-divider-member', 'membership-date-analysis', 'membership-old-juniors', 'membership-no-team', 'membership-category-changes', 'membership-srv']);
    expect(tail[0]).toMatchObject({ action: 'divider', url: '', roleNeeded: 'memberAdmin' });
    expect(tail.slice(1).map(c => [c.url, c.action, c.roleNeeded])).toEqual([
      ['dateAnalysis', 'call', 'memberAdmin'],
      ['oldJuniors', 'call', 'memberAdmin'],
      ['noTeam', 'call', 'memberAdmin'],
      ['categoryChanges', 'call', 'memberAdmin'],
      ['/membership/srv', 'navigate', 'memberAdmin'],
    ]);
  });

  it('the shared maint-divider doc is field-identical wherever it is declared', () => {
    const seen: string[] = [];
    const visit = (spec: MenuSpec): void => {
      if (spec.name.startsWith('maint-divider')) {
        const { children: _c, ...fields } = spec;
        seen.push(JSON.stringify(Object.entries(fields).sort()) + spec.name);
      }
      (spec.children ?? []).forEach(visit);
    };
    FEATURE_BLOCKS.forEach(b => b.menu.forEach(visit));
    const byName = new Map<string, Set<string>>();
    seen.forEach(s => {
      const name = /(maint-divider[a-z-]*)$/.exec(s)![1];
      byName.set(name, (byName.get(name) ?? new Set()).add(s));
    });
    byName.forEach(variants => expect(variants.size).toBe(1));
  });

  it('none of the new names sits under aoc-menu', () => {
    const aoc = FEATURE_BLOCKS.find(b => b.id === 'aoc')!;
    const names = new Set<string>();
    const visit = (spec: MenuSpec): void => {
      names.add(spec.name);
      (spec.children ?? []).forEach(visit);
    };
    aoc.menu.forEach(visit);
    for (const n of ['maint-divider', 'maint-divider-content', 'maint-divider-trip', 'calevent-check-duplicates', 'group-check-hygiene', 'person-check-favaddress', 'person-bexio-contacts', 'aoc-bexio', 'page-integrity', 'document-orphans', 'trip-maintenance', 'trip-kiosk', 'aoc-kiosk', 'diary-import', 'aoc-content', 'aoc-doc', 'aoc-diary', 'chat-maintenance', 'aoc-chat', 'aoc-account', 'aoc-auth']) {
      expect(names.has(n), n).toBe(false);
    }
  });
});

/**
 * Spec 1.101 phase 4: Chat-Wartung leaves `aoc-menu` and sits at the end of `contextMenuChat`.
 * That wrapper is declared twice (blocks `chat` and `subject`), and the cross-block identity test
 * compares only the OWN fields, never `children` — so the two child lists are pinned here.
 */
describe('contextMenuChat Wartung rows (1.101 phase 4)', () => {
  const copies = FEATURE_BLOCKS
    .map(b => ({ id: b.id, spec: b.menu.find(m => m.name === 'contextMenuChat') }))
    .filter((c): c is { id: string; spec: MenuSpec } => !!c.spec);

  it('is declared by exactly the chat and subject blocks', () => {
    expect(copies.map(c => c.id).sort()).toEqual(['chat', 'subject']);
  });

  it.each(['chat', 'subject'])('the %s copy ends with the admin divider and the Chat-Wartung row', id => {
    const tail = (copies.find(c => c.id === id)?.spec.children ?? []).slice(-2);
    expect(tail.map(c => c.name)).toEqual(['maint-divider', 'chat-maintenance']);
    expect(tail[0]).toMatchObject({ action: 'divider', url: '', roleNeeded: 'admin' });
    expect(tail[1]).toMatchObject({ key: 'chat-maintenance', action: 'navigate', url: '/chat/maintenance', roleNeeded: 'admin', label: '@item.chat-maintenance' });
  });

  it('both copies carry field-identical children', () => {
    const [a, b] = copies.map(c => JSON.stringify(c.spec.children));
    expect(a).toBe(b);
  });
});

/**
 * Spec 1.101 phase 5: `aoc-menu` holds the four AOC hub rows. The tools the hub cards link to
 * (users, register, privacy audit, activity, escalations, workflow rules, features) are no longer
 * menu rows — and with that `aoc` is the only block left declaring the shared parent.
 */
describe('aoc-menu hub rows (1.101 phase 5)', () => {
  const aocMenu = FEATURE_BLOCKS.find(b => b.id === 'aoc')?.menu.find(m => m.name === 'aoc-menu');

  it('lists the four hub rows in area order with the app settings after their area, billing last, then the closing divider', () => {
    expect(aocMenu?.children?.map(c => c.name)).toEqual(['aoc-access', 'aoc-ops', 'aoc-config', 'tenant-settings', 'aoc-data', 'billing', 'divider_empty']);
  });

  it.each([
    ['aoc-access', '/aoc/access'],
    ['aoc-ops', '/aoc/ops'],
    ['aoc-config', '/aoc/config'],
    ['tenant-settings', '/tenant/settings'],
    ['aoc-data', '/aoc/data'],
    ['billing', '/billing'],
  ])('%s navigates to %s, admin only, with its own menu label', (name, url) => {
    expect(aocMenu?.children?.find(c => c.name === name)).toMatchObject({
      key: name, action: 'navigate', url, roleNeeded: 'admin', label: `@item.${name}`,
    });
  });

  it('is declared by the aoc block, and by contracts for «Plattformkosten» only', () => {
    expect(blockOwnersOfMenuKey(FEATURE_BLOCKS, 'aoc-menu')).toEqual(['aoc', 'contracts']);
    const contractsAoc = FEATURE_BLOCKS.find(b => b.id === 'contracts')?.menu.find(m => m.name === 'aoc-menu');
    expect(contractsAoc?.children).toEqual([
      { key: 'subscription-cost', name: 'subscription-cost', url: '/subscription-cost', action: 'navigate', roleNeeded: 'admin', icon: 'chart', label: '@item.subscription-cost' },
    ]);
  });

  it('no block declares a row the hub absorbed', () => {
    for (const key of ['aoc-admin', 'aoc-sessions', 'aoc-email', 'user-all', 'priv-register', 'priv-audit', 'activity-all', 'ticket-all', 'workflow-all', 'tenant-features']) {
      expect(blockOwnersOfMenuKey(FEATURE_BLOCKS, key), key).toEqual([]);
    }
  });
});

/**
 * Spec 1.101 phase 5, final review (controller ruling): `aoc` is `core: true`. After phase 5 the
 * AOC hub is the only menu path to users, the privacy register/audit, system activities and the
 * feature picker — a tenant that switched `aoc` off would strand its admins outside all of them.
 */
describe('aoc is a core block (1.101 phase 5)', () => {
  const aoc = FEATURE_BLOCKS.find(b => b.id === 'aoc');
  const coreIds = FEATURE_BLOCKS.filter(b => b.core === true).map(b => b.id);

  it('is core and sits in the core bundle, so the picker offers no switch', () => {
    expect(aoc).toMatchObject({ core: true, bundle: 'core', defaultAvailability: 'ga' });
  });

  it('stays effective for a tenant whose stored selection omits it', () => {
    const effective = effectiveFeatures({ catalogue: FEATURE_BLOCKS, rollouts: [], enabled: [], tenantId: 'p13' });
    expect(effective.has('aoc')).toBe(true);
  });

  it('names no dependency, so it does not hold document on for every tenant', () => {
    expect(aoc?.dependsOn).toEqual([]);
    expect(holdersOf(FEATURE_BLOCKS, 'document', coreIds)).not.toContain('aoc');
  });

  /**
   * A core block is always effective, so any dependency it names becomes permanently 'required'
   * (`holdersOf` counts core blocks as holders) — its target can never be switched off. The rule
   * (see the `cms`, `avatar` and `aoc` blocks) is therefore: a core block names no non-core
   * dependency. `vcard` predates this guard and still holds `subject`/`relationship` on; it is
   * allowlisted as-is so that any NEW violation, or a new edge on vcard, still fails here.
   */
  const KNOWN_CORE_TO_NON_CORE: Record<string, string[]> = { vcard: ['subject', 'relationship'] };

  it('no core block depends on a non-core block, except the allowlisted pre-existing vcard edges', () => {
    const core = new Set(coreIds);
    for (const block of FEATURE_BLOCKS.filter(b => b.core === true)) {
      const nonCore = block.dependsOn.filter(dep => !core.has(dep));
      expect(nonCore, block.id).toEqual(KNOWN_CORE_TO_NON_CORE[block.id] ?? []);
    }
  });
});

/**
 * The member list of the tenant's own org (2026-11-23). The `membership` route had no catalogued row
 * at all: only scs reached it, through hand-made rows with `scs` in their url. A new tenant with
 * `relationship` on could not open its member list, and the picker had nothing to offer.
 */
describe('membership-all row', () => {
  const relationship = FEATURE_BLOCKS.find(b => b.id === 'relationship');
  const row = relationship?.menu.find(m => m.name === 'subjects-menu')?.children?.find(c => c.name === 'membership-all');

  it('sits under subjects-menu and opens the member list of the tenant org', () => {
    expect(row).toMatchObject({
      key: 'membership-all', action: 'navigate', url: '/membership/memberships/@TID@/c-membership', roleNeeded: 'memberAdmin',
    });
  });

  it('uses the role of the context menu it opens', () => {
    expect(row?.roleNeeded).toBe(relationship?.menu.find(m => m.name === 'c-membership')?.roleNeeded);
  });

  it('is owned by relationship alone', () => {
    expect(blockOwnersOfMenuKey(FEATURE_BLOCKS, 'membership-all')).toEqual(['relationship']);
  });
});

describe('CMS menu 1.185', () => {
  const allSpecs = (): MenuSpec[] => {
    const out: MenuSpec[] = [];
    const visit = (s: MenuSpec): void => {
      out.push(s);
      (s.children ?? []).forEach(visit);
    };
    FEATURE_BLOCKS.forEach((b) => b.menu.forEach(visit));
    return out;
  };
  const declarationsOf = (name: string): { blockId: string; spec: MenuSpec }[] => {
    const out: { blockId: string; spec: MenuSpec }[] = [];
    for (const b of FEATURE_BLOCKS) {
      for (const s of b.menu) if (s.name === name) out.push({ blockId: b.id, spec: s });
    }
    return out;
  };
  const mergedChildren = (name: string): string[] => {
    const names: string[] = [];
    for (const { spec } of declarationsOf(name)) {
      for (const c of spec.children ?? []) if (!names.includes(c.name)) names.push(c.name);
    }
    return names;
  };

  it('cms-menu children are the seven target rows in order', () => {
    expect(CMS_MENU_ORDER).toEqual([
      'sitemap', 'page-all', 'section-all', 'menu-all', 'forms-all', 'learning-rooms', 'cms-masterdata',
    ]);
    expect([...mergedChildren('cms-menu')].sort()).toEqual([...CMS_MENU_ORDER].sort());
  });

  it('comm-menu holds the communication rows in COMM_MENU_ORDER, owned by six blocks', () => {
    expect([...mergedChildren('comm-menu')]).toEqual([...COMM_MENU_ORDER]);
    const owners = FEATURE_BLOCKS.filter((b) => b.menu.some((s) => s.name === 'comm-menu')).map((b) => b.id);
    expect([...owners].sort()).toEqual(['congrats', 'mailing', 'marketplace', 'news-center', 'newsletter', 'uhu']);
    for (const id of ['mailing', 'newsletter', 'uhu', 'marketplace', 'news-center', 'congrats']) {
      expect(FEATURE_BLOCKS.find((b) => b.id === id)?.bundle).toBe('communication');
    }
    expect(declarationsOf('mailing-all')).toHaveLength(0); // never top-level
    expect(declarationsOf('newsletter-all')).toHaveLength(0);
  });

  it('travel-menu («Reisen») holds the five travel rows, each owned by its own block', () => {
    expect([...mergedChildren('travel-menu')].sort()).toEqual([...TRAVEL_MENU_ORDER].sort());
    const owners = FEATURE_BLOCKS.filter((b) => b.menu.some((s) => s.name === 'travel-menu')).map((b) => b.id);
    expect([...owners].sort()).toEqual(['diary', 'journal', 'mobility', 'tracker', 'weather']);
    for (const name of TRAVEL_MENU_ORDER) expect(declarationsOf(name)).toHaveLength(0); // never top-level
  });

  it('cms-masterdata is nested inside cms-menu and owned by category, aoc, cms, geo', () => {
    const owners = FEATURE_BLOCKS.filter((b) =>
      b.menu.some((s) => s.name === 'cms-menu' && (s.children ?? []).some((c) => c.name === 'cms-masterdata')),
    ).map((b) => b.id);
    expect([...owners].sort()).toEqual(['aoc', 'category', 'cms', 'geo']);
    expect(declarationsOf('cms-masterdata')).toHaveLength(0); // never top-level
    const children: string[] = [];
    for (const b of FEATURE_BLOCKS) {
      for (const s of b.menu) {
        if (s.name !== 'cms-menu') continue;
        for (const c of s.children ?? []) {
          if (c.name === 'cms-masterdata') (c.children ?? []).forEach((x) => children.push(x.name));
        }
      }
    }
    expect([...children].sort()).toEqual(['brand-styleguide', 'category-all', 'icon-all', 'location-all', 'tag-all']);
  });

  it('docs-menu is a root-level sub owned by document, pdf-template, esign, contracts', () => {
    const decls = declarationsOf('docs-menu');
    expect(decls.map((d) => d.blockId).sort()).toEqual(['contracts', 'document', 'esign', 'pdf-template']);
    for (const { spec } of decls) {
      expect(spec.action).toBe('sub');
      expect(spec.roleNeeded).toBe('contentAdmin');
      expect(spec.icon).toBe('documents');
      expect(spec.label).toBe('@item.docs-menu');
    }
    expect([...mergedChildren('docs-menu')].sort()).toEqual(['contract-all', 'contract-my', 'document-root', 'esign', 'templates']);
  });

  it('no block declares cms-graph, cms-website-sitemap or c-graphpage', () => {
    const names = allSpecs().map((s) => s.name);
    for (const gone of ['cms-graph', 'cms-website-sitemap', 'c-graphpage']) {
      expect(names).not.toContain(gone);
    }
  });

  it('the alias block declares no menu rows', () => {
    expect(FEATURE_BLOCKS.find((b) => b.id === 'alias')?.menu).toEqual([]);
  });

  it('brand-styleguide is a public navigate row to the CMS page', () => {
    const spec = allSpecs().find((s) => s.name === 'brand-styleguide');
    expect(spec).toMatchObject({
      url: '/public/brand-styleguide/c-contentpage',
      action: 'navigate',
      roleNeeded: 'public',
      icon: 'color',
    });
  });

  it('c-sections ends with test-sections', () => {
    const c = declarationsOf('c-sections')[0].spec.children ?? [];
    expect(c[c.length - 1].name).toBe('test-sections');
  });
});

describe('FEATURE_BLOCKS newsletter block (1.213)', () => {
  const block = FEATURE_BLOCKS.find(b => b.id === 'newsletter');

  it('exists as an opt-in block on the subject container (which owns groups)', () => {
    expect(block).toBeDefined();
    expect(block?.defaultAvailability).toBe('ga');
    expect(block?.dependsOn).toEqual(['subject']);
    expect(block?.collections).toEqual(['newsletterSubscriptions', 'newsletterSignups']);
  });

  it('has one menu row to /newsletter for registered users, under «Kommunikation»', () => {
    expect(block?.menu).toEqual([
      expect.objectContaining({ key: 'comm-menu', action: 'sub', children: [
        expect.objectContaining({ key: 'newsletter-all', name: 'newsletter-all', url: '/newsletter', action: 'navigate', roleNeeded: 'registered', icon: 'mail' }),
      ] }),
    ]);
  });
});

describe('chat block club-chat row (2.174)', () => {
  it('declares chat-club, opening the tenant hidden group <tenant>_all', () => {
    const row = FEATURE_BLOCKS.find(b => b.id === 'chat')?.menu.find(m => m.name === 'chat-club');
    expect(row).toMatchObject({
      key: 'chat-club', action: 'navigate', roleNeeded: 'registered', label: '@item.chatClub',
      url: '/private/chat/contextMenuChat?selectedRoom=@TID@_all',
    });
  });
});

describe('FEATURE_BLOCKS calendarsync block (1.244)', () => {
  const block = FEATURE_BLOCKS.find(b => b.id === 'calendarsync');

  it('exists as a beta block on calevent, owning the calendar-syncs collection', () => {
    expect(block?.defaultAvailability).toBe('beta');
    expect(block?.dependsOn).toEqual(['calevent']);
    expect(block?.collections).toEqual(['calendar-syncs']);
  });

  it('adds one row for registered users to the calendar context menu', () => {
    expect(block?.menu).toEqual([
      expect.objectContaining({ key: 'c-calevents', action: 'context', children: [
        expect.objectContaining({
          key: 'calevent-google-sync', name: 'calevent-google-sync', url: 'googleSync', action: 'call',
          roleNeeded: 'registered', icon: 'sync', label: '@item.calevent-google-sync',
        }),
      ] }),
    ]);
  });

  it('is the only owner of the row, so the row hides with the block', () => {
    expect(blockOwnersOfMenuKey(FEATURE_BLOCKS, 'calevent-google-sync')).toEqual(['calendarsync']);
  });
});
