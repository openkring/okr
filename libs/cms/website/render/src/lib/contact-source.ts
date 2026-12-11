import type { SectionDoc } from './section-mapper';

/**
 * What a website may show of a contact section (spec 1.214 §5.7): the organisation's name, logo and postal
 * address, and the contact person's name and portrait. Nothing else ever leaves Firestore for a contact —
 * no email, phone, person address or map. The two `*Src` fields hold STORAGE PATHS here (the loader's output);
 * mapSection turns them into imgix urls.
 */
export interface PublicContact {
  orgName: string;
  orgLogoSrc: string;
  /** street + number, zip + city, country only when not CH */
  orgAddressLines: string[];
  personName: string;
  personAvatarSrc: string;
}

export interface ContactSource {
  orgKey: string;
  personKey: string;
}

/** A Firestore document id that can be read by key (no path separator). */
function docId(id: unknown): string {
  return typeof id === 'string' && id.trim() && !id.includes('/') ? id.trim() : '';
}

/** The organisation / person of a contact section, or undefined for every other section and for a contact without either. */
export function contactSourceOf(section: SectionDoc | undefined): ContactSource | undefined {
  if (section?.type !== 'contact') return undefined;
  const props = (section.properties ?? {}) as Record<string, unknown>;
  const orgKey = docId(props['orgKey']);
  const personKey = docId(props['personKey']);
  return orgKey || personKey ? { orgKey, personKey } : undefined;
}

/** The key of a source in the contacts map that `mapSection` / `renderSite` read. */
export function contactSourceKey(src: ContactSource): string {
  return `${src.orgKey}|${src.personKey}`;
}
