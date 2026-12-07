import { SectionModel } from '@okr/shared-models';

/**
 * An independent copy of a section for one tenant (spec 1.203 §5.6): content is cloned under a
 * new concrete key, so editing the copy never touches the original. Nested section keys
 * (accordion items) are kept as they are — those sections stay linked, not copied.
 *
 * @param section the section to copy; not mutated
 * @param tenantId the tenant that owns the copy (never the `@TID@` template)
 * @param newKey the document key of the copy
 * @param nameSuffix appended to the name so the copy can be told from the original
 */
export function copySection(section: SectionModel, tenantId: string, newKey: string, nameSuffix: string): SectionModel {
  const copy = structuredClone(section) as SectionModel;
  copy.okey = newKey;
  copy.tenants = [tenantId];
  // A section without a name is shown by its title; the copy carries that title as its name.
  const base = (section.name?.trim() || section.title?.trim()) ?? '';
  copy.name = base ? base + nameSuffix : nameSuffix.trim();
  copy.isArchived = false;
  return copy;
}
