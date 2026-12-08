import { Injector, Signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel } from '@okr/shared-models';

import { ItemLabelOf, itemLabelKey } from '@okr/business-prospect-util';

/**
 * Reactive lookup of the label a tenant gave a category item (renamed stage, added source), by the item's
 * i18n key. The label signals are created once per key, outside the reactive context of the computed that
 * reads them, and follow language changes and tenant overrides. A missing translation (the missing-key
 * handler echoes the key) yields `undefined`, so the caller falls back to the shipped label.
 */
export function createItemLabeler(i18nService: I18nService, injector: Injector): (cat: CategoryListModel | undefined) => ItemLabelOf {
  const cache = new Map<string, Signal<string>>();
  return (cat) => (itemName) => {
    const key = itemLabelKey(cat, itemName);
    if (!key) return undefined;
    let label = cache.get(key);
    if (!label) {
      label = untracked(() => toSignal(i18nService.translate(key), { initialValue: '', injector }));
      cache.set(key, label);
    }
    const value = label();
    return value && value !== key && value !== key.substring(1) && !value.startsWith('@') ? value : undefined;
  };
}
