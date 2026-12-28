import { CategoryItemModel, CategoryListModel } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import { defaultItemName, getItemDescription, getItemLabel, getNextCategoryName, selectedCategoryItem } from './category.util';

describe('category.util', () => {
  // Helper function to create test category models
  const createCategoryModel = (
    name: string,
    i18n?: string,
    translateItems?: boolean,
    additionalProps: Partial<CategoryListModel> = {}
  ): CategoryListModel => ({
    key: `category-${name}`,
    name,
    i18n: i18n || '',
    translateItems: translateItems || false,
    index: '',
    tags: '',
    state: 'active',
    ...additionalProps
  } as CategoryListModel);

  describe('getItemLabel', () => {
    // a tenant without the list (e.g. no 'mcat'): AppStore.tryGetCategory answers undefined (LA21STAEFA-3)
    it('should return the item name when there is no category list', () => {
      expect(getItemLabel(undefined, 'active')).toBe('active');
      expect(getItemLabel(undefined, undefined)).toBe('');
    });

    it('should return empty string when itemName is not provided', () => {
      const category = createCategoryModel('testCategory', 'base', true);
      
      const result = getItemLabel(category, undefined);
      
      expect(result).toBe('');
    });

    it('should return empty string when itemName is null', () => {
      const category = createCategoryModel('testCategory', 'base', true);
      
      const result = getItemLabel(category, null as any);
      
      expect(result).toBe('');
    });

    it('should return empty string when itemName is empty string', () => {
      const category = createCategoryModel('testCategory', 'base', true);
      
      const result = getItemLabel(category, '');
      
      expect(result).toBe('');
    });

    // the calendar sync stores the type `external` for every tenant, also where the item names are the labels (la21staefa)
    it('translates the system type external in an untranslated calevent_type list, and nothing else', () => {
      const types = createCategoryModel('calevent_type', '@calendar/calevent/feature', false);
      expect(getItemLabel(types, 'external')).toBe('@calendar/calevent/feature.calevent_type.external.label');
      expect(getItemLabel(types, 'Verein LA21')).toBe('Verein LA21');
      expect(getItemLabel(createCategoryModel('other', '@x', false), 'external')).toBe('external');
      expect(getItemLabel(createCategoryModel('calevent_type', '', false), 'external')).toBe('external');
    });

    it('should return itemName when i18nBase is not provided', () => {
      const category = createCategoryModel('testCategory', undefined, true);
      const itemName = 'testItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    it('should return itemName when i18nBase is null', () => {
      const category = createCategoryModel('testCategory', null as any, true);
      const itemName = 'testItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    it('should return itemName when i18nBase is empty string', () => {
      const category = createCategoryModel('testCategory', '', true);
      const itemName = 'testItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    it('should return itemName when translateItems is false', () => {
      const category = createCategoryModel('testCategory', 'base', false);
      const itemName = 'testItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    it('should return itemName when translateItems is undefined', () => {
      const category = createCategoryModel('testCategory', 'base', undefined);
      const itemName = 'testItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    it('should return itemName when translateItems is null', () => {
      const category = createCategoryModel('testCategory', 'base', null as any);
      const itemName = 'testItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    // The `i18n` field already carries the leading '@' (the scoped convention, e.g. '@task/feature'),
    // matching production category documents and the working okr-category-select component.
    // getItemLabel passes it through — it must NOT prepend a second '@' (that produced the
    // '@@task/feature…' → assets/i18n/@task/feature/de.json 404 board crash).
    it('should return translation key when all conditions are met', () => {
      const category = createCategoryModel('colors', '@general.categories', true);
      const itemName = 'red';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@general.categories.colors.red.label');
    });

    it('should handle category names with special characters', () => {
      const category = createCategoryModel('user-types', '@admin.categories', true);
      const itemName = 'super-admin';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@admin.categories.user-types.super-admin.label');
    });

    it('should handle item names with special characters', () => {
      const category = createCategoryModel('status', '@app.states', true);
      const itemName = 'in_progress';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@app.states.status.in_progress.label');
    });

    it('should pass through a scoped (@domain/layer) i18n base without doubling the @', () => {
      const category = createCategoryModel('task_state', '@task/feature', true);

      expect(getItemLabel(category, 'initial')).toBe('@task/feature.task_state.initial.label');
    });

    it('should handle nested i18n base paths', () => {
      const category = createCategoryModel('priorities', '@ui.components.forms', true);
      const itemName = 'high';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@ui.components.forms.priorities.high.label');
    });

    it('should handle single character names', () => {
      const category = createCategoryModel('a', '@x', true);
      const itemName = 'b';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@x.a.b.label');
    });

    it('should handle numeric names as strings', () => {
      const category = createCategoryModel('123', '@numeric', true);
      const itemName = '456';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@numeric.123.456.label');
    });

    it('should handle whitespace in names', () => {
      const category = createCategoryModel('my category', '@base.path', true);
      const itemName = 'my item';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@base.path.my category.my item.label');
    });

    it('should return itemName when i18nBase has value but translateItems is false', () => {
      const category = createCategoryModel('categories', 'some.base', false);
      const itemName = 'someItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    it('should return itemName when translateItems is true but i18nBase is empty', () => {
      const category = createCategoryModel('categories', '', true);
      const itemName = 'someItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });

    it('should handle complex category and item names', () => {
      const category = createCategoryModel('document-types', '@business.admin.categories', true);
      const itemName = 'invoice-template-v2';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@business.admin.categories.document-types.invoice-template-v2.label');
    });

    it('should handle edge case with just spaces in itemName', () => {
      const category = createCategoryModel('test', '@base', true);
      const itemName = '   ';

      const result = getItemLabel(category, itemName);

      expect(result).toBe('@base.test.   .label');
    });

    it('should handle case where all conditions fail', () => {
      const category = createCategoryModel('test', '', false);
      const itemName = 'testItem';
      
      const result = getItemLabel(category, itemName);
      
      expect(result).toBe(itemName);
    });
  });

  describe('getItemDescription', () => {
    it('swaps the .label suffix for .description', () => {
      const category = createCategoryModel('rboat_usage', '@resource/feature', true);

      expect(getItemDescription(category, 'ls1')).toBe('@resource/feature.rboat_usage.ls1.description');
    });

    it('returns empty for an untranslated category or a missing item', () => {
      expect(getItemDescription(createCategoryModel('rboat_usage', '', false), 'ls1')).toBe('');
      expect(getItemDescription(createCategoryModel('rboat_usage', '@resource/feature', true), undefined)).toBe('');
    });
  });

  describe('getNextCategoryName', () => {
    const states = createCategoryModel('task_state', '@task/feature', true, {
      items: [
        { name: 'initial', icon: 'bulb' },
        { name: 'planned', icon: 'calendar' },
        { name: 'done', icon: 'checkmark' },
      ],
    } as Partial<CategoryListModel>);

    it('should return the next item, wrapping around at the end', () => {
      expect(getNextCategoryName(states, 'initial')).toBe('planned');
      expect(getNextCategoryName(states, 'planned')).toBe('done');
      expect(getNextCategoryName(states, 'done')).toBe('initial');
    });

    it('should fall back to the first item for an unknown or missing item', () => {
      expect(getNextCategoryName(states, 'legacy')).toBe('initial');
      expect(getNextCategoryName(states, undefined)).toBe('initial');
    });

    it('should return an empty string for a missing or empty category', () => {
      expect(getNextCategoryName(undefined, 'initial')).toBe('');
      expect(getNextCategoryName(createCategoryModel('empty', '', false), 'initial')).toBe('');
    });
  });

  describe('selectedCategoryItem', () => {
    const male = new CategoryItemModel('male', 'man');
    const female = new CategoryItemModel('female', 'woman');

    it('returns the matching item', () => {
      expect(selectedCategoryItem([male, female], 'female')).toBe(female);
    });

    it('keeps a stored value that is not in the list, without an icon', () => {
      const item = selectedCategoryItem([male, female], 'other');
      expect(item.name).toBe('other');
      expect(item.icon).toBe('');
    });

    it('falls back to the first item for an empty or undefined name', () => {
      expect(selectedCategoryItem([male, female], '')).toBe(male);
      expect(selectedCategoryItem([male, female], undefined)).toBe(male);
    });

    it('builds an item from the name when the list is empty', () => {
      expect(selectedCategoryItem([], 'x').name).toBe('x');
      expect(selectedCategoryItem([], '').name).toBe('');
    });

    it('does not mutate the input array', () => {
      const items = [male, female];
      selectedCategoryItem(items, 'other');
      expect(items).toEqual([male, female]);
    });
  });

  describe('defaultItemName', () => {
    const cat = createCategoryModel('gender', '@x/y', true, {
      items: [new CategoryItemModel('male', ''), new CategoryItemModel('female', '')]
    });

    it('returns the preferred name when it is in the list', () => {
      expect(defaultItemName(cat, 'female')).toBe('female');
    });

    it('returns the first item when the preferred name is not in the list', () => {
      expect(defaultItemName(cat, 'other')).toBe('male');
    });

    it('returns the preferred name for an undefined or empty list', () => {
      expect(defaultItemName(undefined, 'other')).toBe('other');
      expect(defaultItemName(createCategoryModel('e', '', false, { items: [] }), 'other')).toBe('other');
    });
  });

});
