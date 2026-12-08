import { CategoryItemModel, CategoryListModel, MANUAL_SOURCES, PROSPECT_STAGES, ProspectStage } from '@okr/shared-models';

import { ProspectI18n } from './prospect-i18n';

/** The category names of the two prospect lists (spec 1.209 §4.4). */
export const PROSPECT_STAGE_CATEGORY = 'prospect_stage';
export const PROSPECT_SOURCE_CATEGORY = 'prospect_source';

/** `CategoryListModel.i18n` of both lists: item labels resolve to `<scope>.<list>.<item>.label` (see `getItemLabel`). */
export const PROSPECT_CATEGORY_I18N = '@business/prospect/util';

export interface StageOption {
  key: ProspectStage;
  label: string;
  icon: string;
  color: string;
  hidden: boolean;
}

export interface SourceOption {
  key: string;
  label: string;
}

/** Icon per stage, used when no category supplies one. */
export const DEFAULT_STAGE_ICONS: Record<ProspectStage, string> = {
  new: 'bulb', contacted: 'chatbubbles', demo: 'play', trial: 'flask', customer: 'checkmark-circle', lost: 'close-circle',
};

/** Colour per stage (Ionic colour name), used when no category supplies one. */
export const DEFAULT_STAGE_COLORS: Record<ProspectStage, string> = {
  new: 'dark', contacted: 'dark', demo: 'primary', trial: 'primary', customer: 'success', lost: 'medium',
};

function isStage(name: string): name is ProspectStage {
  return (PROSPECT_STAGES as readonly string[]).includes(name);
}

function isHidden(item: CategoryItemModel): boolean {
  return item.state === 'inactive';
}

/**
 * The six stages in the order the tenant's `prospect_stage` category gives them. Unknown item names are
 * ignored (the keys are a closed type), duplicates count once, a missing key is appended in
 * `PROSPECT_STAGES` order. Without a category the code defaults apply.
 */
export function stageOptions(cat: CategoryListModel | undefined, fallbackLabels: Record<ProspectStage, string>): StageOption[] {
  const seen = new Set<ProspectStage>();
  const result: StageOption[] = [];
  for (const item of cat?.items ?? []) {
    if (!isStage(item.name) || seen.has(item.name)) continue;
    seen.add(item.name);
    result.push({
      key: item.name,
      label: fallbackLabels[item.name],
      icon: item.icon || DEFAULT_STAGE_ICONS[item.name],
      color: item.color || DEFAULT_STAGE_COLORS[item.name],
      hidden: isHidden(item),
    });
  }
  for (const key of PROSPECT_STAGES) {
    if (seen.has(key)) continue;
    result.push({ key, label: fallbackLabels[key], icon: DEFAULT_STAGE_ICONS[key], color: DEFAULT_STAGE_COLORS[key], hidden: false });
  }
  return result;
}

/** The manual sources in the category's order (inactive items dropped); without a category `MANUAL_SOURCES`. */
export function sourceOptions(cat: CategoryListModel | undefined, fallbackLabels: Record<string, string>): SourceOption[] {
  const keys = cat && cat.items.length > 0
    ? cat.items.filter(i => i.name && !isHidden(i)).map(i => i.name)
    : [...MANUAL_SOURCES];
  return [...new Set(keys)].map(key => ({ key, label: fallbackLabels[key] ?? key }));
}

/** A new, unsaved category list built from the code defaults — what the editor opens when the tenant has none yet. */
export function buildStageCategory(tenantId: string): CategoryListModel {
  const cat = new CategoryListModel(tenantId);
  cat.name = PROSPECT_STAGE_CATEGORY;
  cat.i18n = PROSPECT_CATEGORY_I18N;
  cat.translateItems = true;
  cat.notes = 'Stufen der Interessenten (feste Schlüssel; umbenennen, umordnen, ausblenden).';
  cat.items = PROSPECT_STAGES.map(key => {
    const item = new CategoryItemModel(key, DEFAULT_STAGE_ICONS[key], undefined, 'active');
    item.color = DEFAULT_STAGE_COLORS[key];
    return item;
  });
  return cat;
}

const SOURCE_ICONS: Record<string, string> = {
  website: 'globe', reference: 'people', direct: 'mail', manual: 'edit', cold: 'call',
};

export function buildSourceCategory(tenantId: string): CategoryListModel {
  const cat = new CategoryListModel(tenantId);
  cat.name = PROSPECT_SOURCE_CATEGORY;
  cat.i18n = PROSPECT_CATEGORY_I18N;
  cat.translateItems = true;
  cat.notes = 'Herkunft der Interessenten (frei erweiterbar).';
  cat.items = MANUAL_SOURCES.map(key => new CategoryItemModel(key, SOURCE_ICONS[key] ?? '', undefined, 'active'));
  return cat;
}

/** Labels of the six stages as the bundle (plus tenant overrides) resolves them; the fallback of `stageOptions`. */
export function stageLabelsOf(i18n: ProspectI18n): Record<ProspectStage, string> {
  return {
    new: i18n.stage_new(), contacted: i18n.stage_contacted(), demo: i18n.stage_demo(),
    trial: i18n.stage_trial(), customer: i18n.stage_customer(), lost: i18n.stage_lost(),
  };
}

/** Labels of the known sources, including the function-written `self-signup`; the fallback of `sourceOptions`. */
export function sourceLabelsOf(i18n: ProspectI18n): Record<string, string> {
  return {
    website: i18n.source_website(), reference: i18n.source_reference(), direct: i18n.source_direct(),
    manual: i18n.source_manual(), cold: i18n.source_cold(), 'self-signup': i18n.source_self_signup(),
  };
}
