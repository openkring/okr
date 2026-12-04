/** A selector entry with its translated label. */
export interface LabelledItem<T> {
  item: T;
  label: string;
}

/**
 * Pairs every item with its translated label (the raw name while a label is missing or still
 * loading) and sorts by that label — case- and accent-insensitive, numbers in natural order,
 * using the active language's collation.
 */
export function sortByLabel<T extends { name: string }>(items: T[], labels: Record<string, string>, lang?: string): LabelledItem<T>[] {
  const collator = new Intl.Collator(lang || undefined, { sensitivity: 'base', numeric: true });
  return items
    .map(item => ({ item, label: labels[item.name] || item.name }))
    .sort((a, b) => collator.compare(a.label, b.label) || collator.compare(a.item.name, b.item.name));
}

/**
 * Section types without a picture of their own in the `section` icon set: they show an icon of the
 * default set (`icons`) instead. Any other missing picture falls back to the generic `other` icon.
 */
export const SECTION_TYPE_ICONS: Readonly<Record<string, string>> = {
  files: 'documents',
  marketplace: 'transfer',
  'uhu-library': 'library',
};

/** The icon of a card: `{ name, set }` for the svgIcon pipe (the section picture unless mapped to a normal icon). */
export function getCardIcon(name: string, set: string): { name: string; set: string } {
  const icon = set === 'section' ? SECTION_TYPE_ICONS[name] : undefined;
  return icon ? { name: icon, set: 'icons' } : { name, set };
}
