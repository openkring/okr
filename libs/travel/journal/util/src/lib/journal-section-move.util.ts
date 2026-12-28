import { isConflictCopyKey, originalOfCopy } from './journal-conflict.util';
import { JournalState } from './journal-merge.util';
import { orderBetween } from './journal-order.util';
import { sectionHasContent } from './journal-section.util';
import { FootprintView, SectionView } from './journal-view.util';

/**
 * «In anderen Footprint verschieben»: a section changes its footprint by one `set` record on the section itself —
 * `footprintKey` and `order` — so it is never in both footprints and never in none, and the move works offline like
 * every other edit. Photos, clips and tracks belong to the journal, not to a footprint: they need no copy, and
 * whether a guest may load them follows from the footprint the section is in now.
 */
export interface SectionMoveRecord { entityKey: string; fields: Record<string, unknown> }

/** The footprints a section can move to: all of the journal but its own, in the order of the journal; drafts included. */
export function moveTargets(footprints: FootprintView[], currentKey: string): FootprintView[] {
  return footprints.filter((f) => f.key !== currentKey);
}

/** The order at the end of the target. Heroes count too: they are listed first, but any of them may hold the highest key. */
function endOrder(sections: SectionView[]): string {
  const orders = sections.map((s) => s.order).filter((o) => o !== '').sort();
  return orderBetween(orders[orders.length - 1], undefined);
}

/**
 * Before the target's hero when that one is still empty (every new footprint starts with such a hero), so the moved
 * hero leads the footprint; else undefined. The empty hero stays: somebody may be choosing its cover right now.
 */
function leadOrder(section: SectionView, sections: SectionView[]): string | undefined {
  const heroes = sections.filter((s) => s.type === 'hero');
  if (section.type !== 'hero' || !sectionHasContent(section) || heroes.length === 0 || heroes.some(sectionHasContent)) return undefined;
  const first = heroes[0].order;
  return first === '' ? undefined : orderBetween(undefined, first);
}

/**
 * The records that move a section to the end of `target`; write them in one go. A section and its conflict copies are
 * one record in the change log, so they move together, whichever of them was chosen; a copy that was sorted by hand
 * has its own `order`, which is moved along.
 */
export function sectionMoveRecords(state: JournalState, section: SectionView, target: FootprintView): SectionMoveRecord[] {
  const original = isConflictCopyKey(section.key) ? originalOfCopy(section.key) : section.key;
  const order = leadOrder(section, target.sections) ?? endOrder(target.sections);
  const sortedCopies = Object.values(state).filter((e) =>
    e.entity === 'section' && isConflictCopyKey(e.entityKey) && originalOfCopy(e.entityKey) === original && e.fields['order'] !== undefined);
  return [
    { entityKey: original, fields: { footprintKey: target.key, order } },
    ...sortedCopies.map((e) => ({ entityKey: e.entityKey, fields: { order } })),
  ];
}
