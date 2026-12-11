// Contact sections on websites (spec 1.214 §5.7): the Firestore side of mapSection's `contact` case.
// This is the ONLY place contact data leaves Firestore for a published site, so it reads the narrow subset
// and nothing else: the organisation's name, logo and favorite postal address, and the person's name and
// portrait. It never queries a person's addresses (`parentKey == 'person.…'`) and never reads an email,
// phone or web channel — not even to filter them out.
import type { Firestore } from 'firebase-admin/firestore';
import { AddressCollection, AvatarCollection, OrgCollection, PersonCollection, type PrivacyUsage } from '@okr/shared-models';
import {
  contactSourceKey, contactSourceOf, sharesTenant, PUBLIC_USAGE,
  type PublicContact, type SectionDoc,
} from '@okr/cms-website-render';
import { mayOfferPortrait } from '@okr/shared-util-core';

import { readByKeys } from './group-people';

interface OrgDoc { name?: unknown; tenants?: unknown; isArchived?: unknown }
interface PersonDoc { firstName?: unknown; lastName?: unknown; tenants?: unknown; isArchived?: unknown; isDeceased?: unknown; usageName?: number; usageImages?: PrivacyUsage }
interface AddressDoc {
  addressChannel?: unknown; isFavorite?: unknown; isArchived?: unknown; tenants?: unknown;
  streetName?: unknown; streetNumber?: unknown; zipCode?: unknown; city?: unknown; countryCode?: unknown;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Street + number, zip + city, the country only when it is not Switzerland. */
export function postalLines(a: AddressDoc): string[] {
  const country = text(a.countryCode).toUpperCase();
  return [
    [text(a.streetName), text(a.streetNumber)].filter(Boolean).join(' '),
    [text(a.zipCode), text(a.city)].filter(Boolean).join(' '),
    country && country !== 'CH' ? country : '',
  ].filter((l) => l.length > 0);
}

/** The org's favorite postal address, else its first one; archived and foreign-tenant rows never count. */
function pickPostal(docs: AddressDoc[], siteTenants: string[]): AddressDoc | undefined {
  const postal = docs.filter((a) => a.addressChannel === 'postal' && a.isArchived !== true && sharesTenant(a.tenants, siteTenants));
  return postal.find((a) => a.isFavorite === true) ?? postal[0];
}

/** `<tenant>.<subject>` avatar first, then the shared `<subject>` one — the app's lookup. */
async function avatarPaths(db: Firestore, subjects: string[], tenantId: string | undefined): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (subjects.length === 0) return out;
  const own = tenantId ? await readByKeys<{ storagePath?: string }>(db, AvatarCollection, subjects.map((s) => `${tenantId}.${s}`)) : new Map<string, { storagePath?: string }>();
  const shared = await readByKeys<{ storagePath?: string }>(db, AvatarCollection, subjects);
  for (const s of subjects) {
    const path = (tenantId ? own.get(`${tenantId}.${s}`)?.storagePath : undefined) || shared.get(s)?.storagePath;
    if (path) out.set(s, path);
  }
  return out;
}

/**
 * The public data of every contact section among `sections`, keyed by `contactSourceKey` — the map
 * mapSection and renderSite read. Orgs and persons of another tenant, archived ones and a person whose
 * name is not public are left out (an empty field, the section still renders its texts). A person's portrait
 * is also left out unless `usageImages` allows the public website.
 */
export async function loadSectionContacts(
  db: Firestore,
  sections: (SectionDoc | undefined)[],
  siteTenants: string[],
): Promise<Map<string, PublicContact>> {
  const out = new Map<string, PublicContact>();
  const sources = new Map<string, { orgKey: string; personKey: string }>();
  for (const s of sections) {
    const src = contactSourceOf(s);
    if (src) sources.set(contactSourceKey(src), src);
  }
  const tenants = siteTenants.filter(Boolean);
  if (sources.size === 0 || tenants.length === 0) return out;

  const orgs = await readByKeys<OrgDoc>(db, OrgCollection, [...sources.values()].map((s) => s.orgKey));
  const persons = await readByKeys<PersonDoc>(db, PersonCollection, [...sources.values()].map((s) => s.personKey));
  const orgOk = (key: string): OrgDoc | undefined => {
    const o = orgs.get(key);
    return o && o.isArchived !== true && sharesTenant(o.tenants, tenants) ? o : undefined;
  };
  const personOk = (key: string): PersonDoc | undefined => {
    const p = persons.get(key);
    return p && p.isArchived !== true && p.isDeceased !== true && sharesTenant(p.tenants, tenants) ? p : undefined;
  };

  const orgKeys = [...new Set([...sources.values()].map((s) => s.orgKey).filter((k) => !!k && !!orgOk(k)))];
  const addresses = new Map<string, AddressDoc[]>();
  await Promise.all(orgKeys.map(async (key) => {
    // the ORG's addresses only; a person's addresses are never queried
    const snap = await db.collection(AddressCollection).where('parentKey', '==', `org.${key}`).get();
    addresses.set(key, snap.docs.map((d) => d.data() as AddressDoc));
  }));

  const personKeys = [...new Set([...sources.values()].map((s) => s.personKey).filter((k) => !!k && !!personOk(k)))];
  const portraitKeys = personKeys.filter((k) => mayOfferPortrait(persons.get(k)?.usageImages, 'public'));
  const avatars = await avatarPaths(db, [...orgKeys.map((k) => `org.${k}`), ...portraitKeys.map((k) => `person.${k}`)], tenants[0]);

  for (const [sourceKey, src] of sources) {
    const org = src.orgKey ? orgOk(src.orgKey) : undefined;
    const person = src.personKey ? personOk(src.personKey) : undefined;
    const showName = !!person && person.usageName === PUBLIC_USAGE;
    const postal = org ? pickPostal(addresses.get(src.orgKey) ?? [], tenants) : undefined;
    out.set(sourceKey, {
      orgName: org ? text(org.name) : '',
      orgLogoSrc: org ? avatars.get(`org.${src.orgKey}`) ?? '' : '',
      orgAddressLines: postal ? postalLines(postal) : [],
      personName: showName ? [text(person.firstName), text(person.lastName)].filter(Boolean).join(' ') : '',
      personAvatarSrc: showName && portraitKeys.includes(src.personKey) ? avatars.get(`person.${src.personKey}`) ?? '' : '',
    });
  }
  return out;
}
