import { describe, expect, it } from 'vitest';
import { deriveEnabledFeatures } from './feature-backfill.util';
import type { MenuDocInput } from './feature-backfill.util';
import { FEATURE_BLOCKS } from './feature-blocks';
import type { FeatureBlock, FeatureRollout, MenuSpec } from './feature-catalogue.types';

const spec = (key: string, children?: MenuSpec[]): MenuSpec => ({
  key, name: key, url: '', action: 'sub', roleNeeded: 'registered',
  icon: 'help-circle', label: '', ...(children ? { children } : {}),
});

const block = (id: string, over: Partial<FeatureBlock> = {}): FeatureBlock => ({
  id, bundle: 'special', label: `@f.${id}`, icon: 'help-circle',
  defaultAvailability: 'ga', dependsOn: [], menu: [], collections: [],
  ...over,
});

const rollout = (okey: string, over: Partial<FeatureRollout> = {}): FeatureRollout => ({
  okey, availability: 'ga', allowTenants: [], denyTenants: [],
  reason: '', updatedAt: '', updatedBy: '', ...over,
});

const doc = (name: string, tenants: string[], over: Partial<MenuDocInput> = {}): MenuDocInput => ({
  okey: `autoid-${name}`, name, tenants, isArchived: false, ...over,
});

/**
 * A miniature stand-in for the real shared-parent pattern: `shared-menu` is co-declared by
 * `alpha` and `beta`; only `alpha` also owns an exclusive child.
 */
const sharedParentCatalogue: FeatureBlock[] = [
  block('alpha', { menu: [spec('shared-menu', [spec('alpha-all')])] }),
  block('beta', { menu: [spec('shared-menu', [spec('beta-all')])] }),
];

const derive = (
  catalogue: FeatureBlock[],
  menuDocs: MenuDocInput[],
  over: { rollouts?: FeatureRollout[]; tenantId?: string; policy?: 'exclusive' | 'corroborated' | 'all' } = {},
) => deriveEnabledFeatures({
  catalogue,
  rollouts: over.rollouts ?? [],
  menuDocs,
  tenantId: over.tenantId ?? 't1',
  policy: over.policy,
});

describe('deriveEnabledFeatures — attribution policy', () => {
  it("'exclusive' (the default) refuses to attribute a co-declared shared parent", () => {
    // The tenant has the shared parent and alpha's exclusive child, but nothing of beta's.
    const docs = [doc('shared-menu', ['t1']), doc('alpha-all', ['t1'])];
    const out = derive(sharedParentCatalogue, docs);
    expect(out.policy).toBe('exclusive');
    expect(out.enabled).toEqual(['alpha']);
    expect(out.evidence).toEqual({ alpha: ['alpha-all'] });
  });

  it("'all' over-attributes the same data to every declaring block", () => {
    const docs = [doc('shared-menu', ['t1']), doc('alpha-all', ['t1'])];
    const out = derive(sharedParentCatalogue, docs, { policy: 'all' });
    expect(out.enabled).toEqual(['alpha', 'beta']);
    expect(out.evidence['beta']).toEqual(['shared-menu']);
  });

  it("'corroborated' is set-identical to 'exclusive' but records richer evidence", () => {
    const docs = [doc('shared-menu', ['t1']), doc('alpha-all', ['t1'])];
    const exclusive = derive(sharedParentCatalogue, docs, { policy: 'exclusive' });
    const corroborated = derive(sharedParentCatalogue, docs, { policy: 'corroborated' });
    expect(corroborated.enabled).toEqual(exclusive.enabled);
    expect(corroborated.evidence['alpha']).toEqual(['alpha-all', 'shared-menu']);
    expect(exclusive.evidence['alpha']).toEqual(['alpha-all']);
  });

  it('attributes nothing at all when the tenant owns only the shared parent', () => {
    const out = derive(sharedParentCatalogue, [doc('shared-menu', ['t1'])]);
    expect(out.enabled).toEqual([]);
    expect(out.evidence).toEqual({});
  });
});

describe('deriveEnabledFeatures — document selection', () => {
  it('matches a doc by its `name` field, not by its Firestore id', () => {
    // Live menu docs are overwhelmingly autoid-keyed; matching on the id misses them.
    const out = derive(sharedParentCatalogue, [{ okey: 'k3j4h5', name: 'alpha-all', tenants: ['t1'] }]);
    expect(out.enabled).toEqual(['alpha']);
  });

  it('ignores archived docs and docs belonging to another tenant', () => {
    const docs = [
      doc('alpha-all', ['t1'], { isArchived: true }),
      doc('beta-all', ['t2']),
    ];
    const out = derive(sharedParentCatalogue, docs);
    expect(out.enabled).toEqual([]);
    expect(out.docCount).toBe(0);
  });

  it('selects content by the tenant id it is GIVEN — the caller must pass the app-config doc id', () => {
    // Pins the identity contract. `app-config/demo` and `app-config/elab` both carry a stale
    // `tenantId: "test"` FIELD, but the whole system joins on the DOCUMENT ID: the app reads
    // app-config via `.doc(env.tenantId)` and queries content with `tenants array-contains`
    // the same string, `set-env.js` derives it from the Nx project name, and
    // `apply-feature-selection.ts` reuses it for the config doc, `tenants: [tenantId]` and
    // `main_<tenantId>`. Nothing queries the field. Deriving 'demo' must therefore look at
    // 'demo' content and find none — NOT silently fall through to 'test' content.
    const docs = [doc('alpha-all', ['test']), doc('beta-all', ['test'])];
    expect(derive(sharedParentCatalogue, docs, { tenantId: 'demo' }).enabled).toEqual([]);
    expect(derive(sharedParentCatalogue, docs, { tenantId: 'test' }).enabled).toEqual(['alpha', 'beta']);
  });

  it('reports tenant-authored names as uncatalogued without attributing them', () => {
    const out = derive(sharedParentCatalogue, [doc('scs-news', ['t1']), doc('alpha-all', ['t1'])]);
    expect(out.uncatalogued).toEqual(['scs-news']);
    expect(out.enabled).toEqual(['alpha']);
  });
});

describe('deriveEnabledFeatures — core, dependencies and the availability gate', () => {
  it('unions in every core block even with no evidence for it', () => {
    const catalogue = [block('core-a', { core: true }), block('opt-a')];
    const out = derive(catalogue, []);
    expect(out.enabled).toEqual(['core-a']);
    expect(out.coreOnly).toEqual(['core-a']);
  });

  it('closes over transitive dependencies and flags the dep-only additions', () => {
    const catalogue = [
      block('leaf', { dependsOn: ['mid'], menu: [spec('leaf-all')] }),
      block('mid', { dependsOn: ['root'] }),
      block('root'),
    ];
    const out = derive(catalogue, [doc('leaf-all', ['t1'])]);
    expect(out.enabled).toEqual(['leaf', 'mid', 'root']);
    expect(out.depsOnly).toEqual(['mid', 'root']);
  });

  it('drops a `disabled` block even when the tenant has its menu doc', () => {
    const catalogue = [block('dead', { defaultAvailability: 'disabled', menu: [spec('dead-all')] })];
    const out = derive(catalogue, [doc('dead-all', ['t1'])]);
    expect(out.enabled).toEqual([]);
    expect(out.gatedOut).toEqual([{ id: 'dead', availability: 'disabled' }]);
  });

  it('drops a CORE block that a rollout doc disables — core bypasses enablement, not rollout', () => {
    const catalogue = [block('core-a', { core: true })];
    const out = derive(catalogue, [], { rollouts: [rollout('core-a', { availability: 'disabled' })] });
    expect(out.enabled).toEqual([]);
  });

  it('drops a block for a tenant on its rollout denyTenants list only', () => {
    const catalogue = [block('opt-a', { menu: [spec('a-all')] })];
    const docs = [doc('a-all', ['t1', 't2'])];
    const rollouts = [rollout('opt-a', { denyTenants: ['t1'] })];
    expect(derive(catalogue, docs, { rollouts, tenantId: 't1' }).enabled).toEqual([]);
    expect(derive(catalogue, docs, { rollouts, tenantId: 't2' }).enabled).toEqual(['opt-a']);
  });

  it('drops a beta block unless the tenant is explicitly allowed', () => {
    const catalogue = [block('beta-a', { defaultAvailability: 'beta', menu: [spec('b-all')] })];
    const docs = [doc('b-all', ['t1', 't2'])];
    const rollouts = [rollout('beta-a', { availability: 'beta', allowTenants: ['t2'] })];
    expect(derive(catalogue, docs, { rollouts, tenantId: 't1' }).enabled).toEqual([]);
    expect(derive(catalogue, docs, { rollouts, tenantId: 't2' }).enabled).toEqual(['beta-a']);
  });

  it('gates a dependency too — an evidenced block cannot smuggle a disabled dep in', () => {
    const catalogue = [
      block('opt-a', { dependsOn: ['dead'], menu: [spec('a-all')] }),
      block('dead', { defaultAvailability: 'disabled' }),
    ];
    const out = derive(catalogue, [doc('a-all', ['t1'])]);
    expect(out.enabled).toEqual(['opt-a']);
    expect(out.gatedOut.map(g => g.id)).toEqual(['dead']);
  });
});

describe('deriveEnabledFeatures — owner override (R-8)', () => {
  const override = (ids: string[]) => ({
    ruling: 'R-8', date: '2026-08-05', reason: 'test', ids,
  });

  it('replaces the derived set with the ruling, and reports what it overrode', () => {
    const catalogue = [block('alpha', { menu: [spec('alpha-all')] }), block('beta'), block('gamma')];
    const out = deriveEnabledFeatures({
      catalogue, rollouts: [], menuDocs: [doc('alpha-all', ['t1'])], tenantId: 't1',
      override: override(['beta', 'gamma']),
    });
    expect(out.enabled).toEqual(['beta', 'gamma']);
    expect(out.derivedInstead).toEqual(['alpha']);   // the evidence is still computed
    expect(out.evidence).toEqual({ alpha: ['alpha-all'] });
    expect(out.override?.ruling).toBe('R-8');
  });

  it('CANNOT smuggle a disabled block past the gate', () => {
    // The whole safety argument for allowing overrides at all. An owner ruling replaces the
    // request, never the gate.
    const catalogue = [block('dead', { defaultAvailability: 'disabled' }), block('ok')];
    const out = deriveEnabledFeatures({
      catalogue, rollouts: [], menuDocs: [], tenantId: 't1',
      override: override(['dead', 'ok']),
    });
    expect(out.enabled).toEqual(['ok']);
    expect(out.gatedOut.map(g => g.id)).toEqual(['dead']);
  });

  it('CANNOT bypass a denyTenants entry', () => {
    const catalogue = [block('opt-a')];
    const out = deriveEnabledFeatures({
      catalogue, rollouts: [rollout('opt-a', { denyTenants: ['t1'] })],
      menuDocs: [], tenantId: 't1', override: override(['opt-a']),
    });
    expect(out.enabled).toEqual([]);
  });

  it('still unions core blocks in', () => {
    const catalogue = [block('core-a', { core: true }), block('opt-a')];
    const out = deriveEnabledFeatures({
      catalogue, rollouts: [], menuDocs: [], tenantId: 't1', override: override(['opt-a']),
    });
    expect(out.enabled).toEqual(['core-a', 'opt-a']);
  });

  it('the R-8 shape — every catalogue id in, every non-disabled block out', () => {
    // Exactly what the script asks for okr: hand it the whole catalogue and let the gate
    // subtract. Nothing names social-feed or games.
    // `internal` and `beta` are subtracted for the same reason `disabled` is: the gate runs
    // `resolveAvailability`, which offers an internal or beta block only to a tenant an
    // allow-listing rollout doc names — and `rollouts: []` names nobody. The `business` block
    // (partner channel) is the first internal one, which is what made this filter's omission
    // visible; `diary` (spec 1.34) is the first beta one.
    const expected = FEATURE_BLOCKS
      .filter(b => b.defaultAvailability !== 'disabled' && b.defaultAvailability !== 'internal' && b.defaultAvailability !== 'beta')
      .map(b => b.id).sort();
    const out = deriveEnabledFeatures({
      catalogue: FEATURE_BLOCKS, rollouts: [], menuDocs: [], tenantId: 'okr',
      override: override(FEATURE_BLOCKS.map(b => b.id)),
    });
    expect(out.enabled).toEqual(expected);
    expect(out.enabled).toHaveLength(85);   // +1: `absence` (ga) 2026-12-31, +1: `congrats` (spec 1.251) 2026-12-29, +1: `mindmap` (spec 1.250, own block) 2026-12-29, -1: `mobility` ga→beta (bkg only) 2026-12-23, +1: `vectordraw` (spec 1.239, own block) 2026-12-22, +1: `presentation` (spec 2.175, ga) 2026-12-22, +1: `clock` (spec 3.65, ga) 2026-12-21, +1: `whiteboard` (spec 2.24.1, own block) 2026-12-21, +4: `swot`, `pestel`, `bmc`, `eisenhower` (spec 2.24, one block per instrument) 2026-12-21, +1: `kringdog` (ga game, was disabled by mistake) 2026-12-14, +1: `schieber` (ga game) 2026-12-11, +1: `mailing` split out of `subject` 2026-12-12, +8: `newsletter`, `journal`, `crm`, `contactsDav`, `crossword`, `hearing-quiz`, `social-feed`, `quiz` → ga 2026-12-11, +1: `contracts` internal→ga 2026-12-11, +1: `vault` (spec 1.196) 2026-12-04, +1: `uhu` (spec 1.188, ga) 2026-12-03, +1: `marketplace` (spec 1.183) 2026-11-29, +1: `video` (spec 1.187, paid add-on) 2026-11-29, +1: `tracker` split out of `trip` 2026-11-26, +1: `trainer-billing` (spec 1.167) 2026-11-20, +1: `course` split out of `calevent` 2026-11-19, +3: `cost-accounting`, `expense`, `asset` (finance split) 2026-11-10, +1: `news-center` (design 2026-11-08) 2026-11-08, +1: `energy` (spec 2026-11-04 municipal energy figures) 2026-11-04, +1: `murdoku` (ga game) 2026-10-30, +1: `mahjong` (ga game) 2026-10-30, +1: `learning` (spec 1.115 part 2) 2026-10-23, +1: `file-transfer` (spec 1.115) 2026-10-22, +1: `meeting` (spec 2.7) 2026-08-14, +1: `alias` (spec 3.21) 2026-08-22, +1: `trip` split out of core `geo` 2026-08-24, +1: `weather` (spec 1.45) 2026-08-29, +1: `member-fee` (member-fees-generic plan, task 17) 2026-09-17, +2: the per-game `games` split 2026-09-27 — the `games` umbrella flipped `disabled`→`ga` and `zip` is new, +2: `muehle` and `battleship` (ga games) 2026-09-29, +1: `jasstafel` (ga game) 2026-09-29, +1: `tetris` (ga game) 2026-09-29, +1: `mampf` (ga game) 2026-09-29, +1: `wordle` (ga game) 2026-09-29, +1: `bimaru` (ga game) 2026-09-29, +1: `chess` (spec 1.70) 2026-09-29, +1: `sudoku` (ga game) 2026-10-03, +1: `memory` (ga game) 2026-10-03, +1: `backgammon` (ga game) 2026-10-03, +1: `klondike` (ga game) 2026-10-03; `diary` (beta) and `quiz` (disabled) do not add to this count
    FEATURE_BLOCKS.filter(b => b.defaultAvailability === 'disabled')
      .forEach(b => expect(out.enabled).not.toContain(b.id));
  });
});

describe('deriveEnabledFeatures — against the real catalogue', () => {
  const realDocs = (names: string[], tenantId: string): MenuDocInput[] =>
    names.map(n => doc(n, [tenantId]));

  it('never proposes a disabled block, without naming social-feed or games anywhere', () => {
    const disabled = FEATURE_BLOCKS.filter(b => b.defaultAvailability === 'disabled').map(b => b.id);
    // Since 2026-12-11 no block is disabled by default; the rollout-gated half below keeps the test live.
    // Feed EVERY catalogued menu key in, i.e. the most generous possible evidence.
    const everyKey: string[] = [];
    const walk = (s: MenuSpec): void => { everyKey.push(s.key); (s.children ?? []).forEach(walk); };
    FEATURE_BLOCKS.forEach(b => b.menu.forEach(walk));
    const out = deriveEnabledFeatures({
      catalogue: FEATURE_BLOCKS, rollouts: [], menuDocs: realDocs(everyKey, 'scs'),
      tenantId: 'scs', policy: 'all',
    });
    disabled.forEach(id => expect(out.enabled).not.toContain(id));

    // The assertion above is true partly by construction (both disabled blocks declare no
    // menu and nothing depends on them), so it would still pass with the gate ripped out.
    // Prove the gate is LIVE against the real catalogue: disable an otherwise-healthy,
    // heavily-evidenced block via a rollout doc and require it to disappear. This is also
    // what makes the "no hardcoded ids" claim testable — nothing here names social-feed or
    // games, and a third disabled block would be handled by the same code path.
    const gated = deriveEnabledFeatures({
      catalogue: FEATURE_BLOCKS,
      rollouts: [rollout('calevent', { availability: 'disabled' })],
      menuDocs: realDocs(everyKey, 'scs'), tenantId: 'scs', policy: 'all',
    });
    expect(out.enabled).toContain('calevent');
    expect(gated.enabled).not.toContain('calevent');
    expect(gated.gatedOut.map(g => g.id)).toContain('calevent');
  });

  it("attributes only `aoc` to a tenant whose only AOC docs are the submenu and a hub row", () => {
    // The p13-shaped case: the AOC submenu exists, but activity-all does not. `mobility` left
    // `aoc-menu` in spec 1.101 phase 1, and `activity`, `user`, `security` and `business` in
    // phase 5, so the shared parent attributes `aoc` alone — under either policy.
    const docs = realDocs(['aoc-menu', 'aoc-data'], 'p13');
    const exclusive = deriveEnabledFeatures({
      catalogue: FEATURE_BLOCKS, rollouts: [], menuDocs: docs, tenantId: 'p13', policy: 'exclusive',
    });
    expect(exclusive.enabled).toContain('aoc');
    expect(exclusive.enabled).not.toContain('mobility');
    expect(exclusive.enabled).not.toContain('activity');

    const all = deriveEnabledFeatures({
      catalogue: FEATURE_BLOCKS, rollouts: [], menuDocs: docs, tenantId: 'p13', policy: 'all',
    });
    expect(all.enabled).not.toContain('mobility');
    expect(all.enabled).not.toContain('activity');
  });

  it("the still-shared `cms-menu` parent: 'all' over-attributes its co-declarers, 'exclusive' only the true owner", () => {
    // `aoc-menu` is no longer shared (spec 1.101 phase 5), so the policy contrast is pinned on
    // `cms-menu`, declared by aoc, cms, category, geo, forms and learning (esign, pdf-template and document moved to `docs-menu`, spec 1.185).
    // The tenant owns the submenu and `tag-all`, which only `aoc` declares.
    const docs = realDocs(['cms-menu', 'tag-all'], 'p13');
    const exclusive = deriveEnabledFeatures({
      catalogue: FEATURE_BLOCKS, rollouts: [], menuDocs: docs, tenantId: 'p13', policy: 'exclusive',
    });
    const all = deriveEnabledFeatures({
      catalogue: FEATURE_BLOCKS, rollouts: [], menuDocs: docs, tenantId: 'p13', policy: 'all',
    });
    const coDeclarers = ['forms', 'learning']; // not core; aoc (core since 1.101 phase 5) names no dependency
    expect(exclusive.enabled).toContain('aoc');
    coDeclarers.forEach(id => expect(exclusive.enabled, id).not.toContain(id));
    expect(all.enabled).toContain('aoc');
    coDeclarers.forEach(id => expect(all.enabled, id).toContain(id));
  });

  it('every non-core block reachable by evidence owns at least one exclusively-declared key', () => {
    // Pins the premise the 'exclusive' policy rests on: shared PARENTS are shared, their
    // CHILDREN are not. Failure here means 'exclusive' has started under-attributing.
    const owners = new Map<string, string[]>();
    const walk = (id: string, s: MenuSpec): void => {
      owners.set(s.key, [...(owners.get(s.key) ?? []), id]);
      (s.children ?? []).forEach(c => walk(id, c));
    };
    FEATURE_BLOCKS.forEach(b => b.menu.forEach(s => walk(b.id, s)));

    const withoutExclusive = FEATURE_BLOCKS
      .filter(b => !b.core && b.defaultAvailability !== 'disabled')
      .filter(b => {
        const keys: string[] = [];
        const collect = (s: MenuSpec): void => { keys.push(s.key); (s.children ?? []).forEach(collect); };
        b.menu.forEach(collect);
        return !keys.some(k => (owners.get(k) ?? []).length === 1);
      })
      .map(b => b.id);

    // `instruments` used to be listed here (it declared no menu at all); since 2026-10-03 it owns
    // the `calculator` row (spec 1.81), which closes its half of the gap. `vcard` left the list
    // earlier by becoming `core: true` (unioned in regardless of menu evidence).
    //
    // `weather` left this list on 2026-12-21: it owns the «Wetter» row under «Reisen» now. The
    // backfill ran once (every tenant has `enabledFeatures`), so menu evidence switches nothing on
    // any more; a tenant enables it in the picker, which states the Open-Meteo licence remark.
    // `energy` (2026-11-04) is here BY DESIGN too. Its figures render in a CMS section variant, so
    // the block owns no menu row; being un-inferable is harmless — a tenant ticks it in the picker.
    // `games` (2026-09-27) is here BY DESIGN. It is the Spiele UMBRELLA: the
    // games it groups own the menu rows, and the shared `games-menu` parent they co-declare is
    // by definition not exclusive to any one of them. Declaring that parent on the umbrella too
    // would satisfy this test and be wrong — it would append an empty "Spiele" accordion to the
    // root nav of a tenant that has the umbrella on but no game enabled. Being un-inferable is
    // harmless here: `resolveWithDeps` closes every game's `dependsOn: ['games']` over the
    // umbrella, so evidence for a GAME already switches it on.
    // `activity` (spec 1.101 phase 5) is here BY DESIGN too. Its only row, `activity-all`, hung
    // under `aoc-menu`; the AOC hub's «System-Aktivitäten» card now links /activity by URL, and a
    // top-level row would put an admin log in every sidebar. Un-inferable is harmless: the
    // backfill ran once (every tenant has `enabledFeatures`), and a tenant ticks it in the picker.
    // `video` (spec 1.187) is here BY DESIGN: a paid add-on with no menu row of its own yet, and the
    // gate is fail-closed — it must never be switched on from menu evidence, only by the add-on.
    // `alias` (spec 1.185) is here BY DESIGN too: its two rows left the main menu, the screens are
    // AOC hub cards now, so it owns no menu key. A tenant ticks it in the picker.
    // `social-feed` (ga since 2026-12-11) declares no menu row yet; a tenant ticks it in the picker.
    expect(withoutExclusive).toEqual(['activity', 'games', 'video', 'social-feed', 'alias', 'energy']);
  });
});
