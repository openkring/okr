import type { MenuItemModel } from '@okr/shared-models';
import type { MenuSpec } from './feature-catalogue.types';

/**
 * The live `sub`/`main` menu of `tenantId` that lists `companion`, or undefined. The companion row itself must
 * be a live row of this tenant too — a name the tenant cannot read is no anchor.
 */
export function companionHost(
  companion: string, tenantId: string, existing: Map<string, MenuItemModel>,
): MenuItemModel | undefined {
  const ofTenant = (d: MenuItemModel | undefined): boolean =>
    !!d && d.isArchived !== true && (d.tenants ?? []).includes(tenantId);
  if (!ofTenant(existing.get(companion))) return undefined;
  for (const doc of existing.values()) {
    if (!ofTenant(doc) || (doc.action !== 'sub' && doc.action !== 'main')) continue;
    if ((doc.menuItems ?? []).includes(companion)) return doc;
  }
  return undefined;
}

/** Whether one of `tenantId`'s live `sub`/`main` menus already lists `key`. */
export function isListedInMenus(key: string, tenantId: string, existing: Map<string, MenuItemModel>): boolean {
  for (const doc of existing.values()) {
    if (doc.isArchived === true || !(doc.tenants ?? []).includes(tenantId)) continue;
    if ((doc.action === 'sub' || doc.action === 'main') && (doc.menuItems ?? []).includes(key)) return true;
  }
  return false;
}

/** A row planned next to its companion: the row's own spec and the menu that receives it. */
export interface CompanionPlacement {
  spec: MenuSpec;
  host: MenuItemModel;
  companion: string;
}

/**
 * Split the (already pruned) top-level `specs` of one block into the specs planned at their declared place and
 * the rows that go next to their companion (`MenuSpec.goesWith`) for this tenant.
 *
 * A placed row is cut out of its parent. A `sub` that held children and is left with none is dropped too: it was
 * only the carrier of the placed row, and planning it would create an empty submenu and attach it to the root
 * («Reisen» with nothing but «Strecke aufzeichnen» would be exactly that). Pure.
 */
export function planCompanionPlacement(
  specs: MenuSpec[], tenantId: string, existing: Map<string, MenuItemModel>,
): { specs: MenuSpec[]; placed: CompanionPlacement[] } {
  const placed: CompanionPlacement[] = [];
  const visit = (spec: MenuSpec): MenuSpec | undefined => {
    if (spec.goesWith) {
      const host = companionHost(spec.goesWith, tenantId, existing);
      if (host) {
        placed.push({ spec, host, companion: spec.goesWith });
        return undefined;
      }
    }
    if (!spec.children?.length) return spec;
    const children = spec.children.map(visit).filter((c): c is MenuSpec => !!c);
    if (children.length === 0 && spec.action === 'sub') return undefined;
    return { ...spec, children };
  };
  return { specs: specs.map(visit).filter((s): s is MenuSpec => !!s), placed };
}

/** `items` with `key` right after `companion` (appended when the companion is missing); unchanged if present. */
export function insertAfterCompanion(items: string[], key: string, companion: string): string[] {
  if (items.includes(key)) return items;
  const at = items.indexOf(companion);
  return at < 0 ? [...items, key] : [...items.slice(0, at + 1), key, ...items.slice(at + 1)];
}
