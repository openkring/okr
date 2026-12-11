import { describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import type { SectionDoc } from '@okr/cms-website-render';

import { loadSectionContacts, postalLines } from './contact-content';

type Doc = Record<string, unknown>;

function fakeDb(data: Record<string, Doc>, addresses: Doc[] = []) {
  const reads: string[] = [];
  const queries: string[] = [];
  const db = {
    collection: (c: string) => ({
      doc: (id: string) => ({ path: `${c}/${id}`, id }),
      where: (f: string, op: string, v: unknown) => ({
        get: async () => {
          queries.push(`${c} ${f} ${op} ${String(v)}`);
          return { docs: addresses.filter((a) => `${f}` === 'parentKey' && a['parentKey'] === v).map((a) => ({ data: () => a })) };
        },
      }),
    }),
    getAll: async (...refs: { path: string; id: string }[]) => {
      reads.push(...refs.map((r) => r.path));
      return refs.map((r) => ({ id: r.id, data: () => data[r.path] }));
    },
  } as unknown as Firestore;
  return { db, reads, queries };
}

const section = { type: 'contact', properties: { orgKey: 'bkg', personKey: 'bruno' } } as unknown as SectionDoc;
const base: Record<string, Doc> = {
  'orgs/bkg': { name: 'bkaiser GmbH', tenants: ['bkg'], email: 'o@x.ch', phone: '1' },
  'persons/bruno': { firstName: 'Bruno', lastName: 'Kaiser', tenants: ['bkg'], usageName: 0, email: 'p@x.ch', dateOfBirth: '19700101' },
  'avatars/bkg.org.bkg': { storagePath: 'avatars/bkg.org.bkg/logo.png' },
  'avatars/bkg.person.bruno': { storagePath: 'avatars/bkg.person.bruno/p.jpg' },
};
const postal = (extra: Doc = {}): Doc => ({
  parentKey: 'org.bkg', addressChannel: 'postal', tenants: ['bkg'], isArchived: false, isFavorite: false,
  streetName: 'Seestrasse', streetNumber: '1', zipCode: '8712', city: 'Stäfa', countryCode: 'CH', ...extra,
});

describe('loadSectionContacts (spec 1.214 §5.7)', () => {
  it('returns exactly the PublicContact fields, nothing else', async () => {
    const { db } = fakeDb(base, [postal({ email: 'leak@x.ch', phone: '9', iban: 'CH00' }), { parentKey: 'org.bkg', addressChannel: 'email', email: 'info@bkg.ch', tenants: ['bkg'] }]);
    const out = await loadSectionContacts(db, [section], ['bkg']);
    expect(out.get('bkg|bruno')).toEqual({
      orgName: 'bkaiser GmbH', orgLogoSrc: 'avatars/bkg.org.bkg/logo.png', orgAddressLines: ['Seestrasse 1', '8712 Stäfa'],
      personName: 'Bruno Kaiser', personAvatarSrc: 'avatars/bkg.person.bruno/p.jpg',
    });
    expect(JSON.stringify([...out.values()])).not.toMatch(/@|CH00|1970/);
  });

  it('reads orgs/persons by key, queries only the org addresses and never a person address', async () => {
    const { db, reads, queries } = fakeDb(base, [postal()]);
    await loadSectionContacts(db, [section], ['bkg']);
    expect(reads).toEqual(expect.arrayContaining(['orgs/bkg', 'persons/bruno']));
    expect(queries).toEqual(['addresses parentKey == org.bkg']);
    expect(queries.join()).not.toContain('person.');
  });

  it('prefers the favorite postal address, skips archived, non-postal and foreign-tenant rows', async () => {
    const { db } = fakeDb(base, [
      postal({ streetName: 'Alt', isArchived: true, isFavorite: true }),
      postal({ streetName: 'Fremd', tenants: ['other'], isFavorite: true }),
      postal({ streetName: 'Erste' }),
      postal({ streetName: 'Favorit', isFavorite: true }),
    ]);
    expect((await loadSectionContacts(db, [section], ['bkg'])).get('bkg|bruno')?.orgAddressLines[0]).toBe('Favorit 1');
  });

  it('drops an org and a person of another tenant, and archived ones', async () => {
    const foreign = { ...base, 'orgs/bkg': { ...base['orgs/bkg'], tenants: ['other'] }, 'persons/bruno': { ...base['persons/bruno'], tenants: ['other'] } };
    const { db, queries } = fakeDb(foreign, [postal()]);
    expect((await loadSectionContacts(db, [section], ['bkg'])).get('bkg|bruno')).toEqual({ orgName: '', orgLogoSrc: '', orgAddressLines: [], personName: '', personAvatarSrc: '' });
    expect(queries).toEqual([]);
    const archived = { ...base, 'orgs/bkg': { ...base['orgs/bkg'], isArchived: true }, 'persons/bruno': { ...base['persons/bruno'], isArchived: true } };
    expect((await loadSectionContacts(fakeDb(archived, [postal()]).db, [section], ['bkg'])).get('bkg|bruno')?.orgName).toBe('');
  });

  it('shows neither name nor portrait of a person whose name is not public, nor the portrait when images are restricted', async () => {
    const hidden = { ...base, 'persons/bruno': { ...base['persons/bruno'], usageName: 1 } };
    expect((await loadSectionContacts(fakeDb(hidden).db, [section], ['bkg'])).get('bkg|bruno')).toMatchObject({ personName: '', personAvatarSrc: '' });
    const noImage = { ...base, 'persons/bruno': { ...base['persons/bruno'], usageImages: 2 } };
    expect((await loadSectionContacts(fakeDb(noImage).db, [section], ['bkg'])).get('bkg|bruno')).toMatchObject({ personName: 'Bruno Kaiser', personAvatarSrc: '' });
  });

  it('does nothing without contact sections', async () => {
    const { db, reads } = fakeDb(base);
    expect((await loadSectionContacts(db, [{ type: 'article' } as SectionDoc], ['bkg'])).size).toBe(0);
    expect(reads).toEqual([]);
  });
});

describe('postalLines', () => {
  it('adds the country only when it is not CH', () => {
    expect(postalLines(postal({ countryCode: 'DE', city: 'Berlin', zipCode: '10115' }))).toEqual(['Seestrasse 1', '10115 Berlin', 'DE']);
    expect(postalLines(postal({ countryCode: '' }))).toEqual(['Seestrasse 1', '8712 Stäfa']);
  });
});
