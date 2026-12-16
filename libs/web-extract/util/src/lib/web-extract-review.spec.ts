import { describe, expect, it } from 'vitest';

import { AddressModel } from '@okr/shared-models';

import { buildReview, createsPerson, hasSelection, isEmptyReview, missingExtracted, pairKey, personalPairKey, ReviewSubject, StoredData, toAddressModel, withPersonChoice } from './web-extract-review';
import { ExtractedAddress, ExtractedChannel, ExtractedPerson, WebExtraction } from './web-extract.types';

const URL_A = 'https://example.org';

const contact = (channel: ExtractedChannel, value: string): ExtractedAddress =>
  ({ channel, value, streetName: '', streetNumber: '', zipCode: '', city: '', countryCode: '' });
const postal = (streetName = 'Seestrasse', streetNumber = '1'): ExtractedAddress =>
  ({ channel: 'postal', value: '', streetName, streetNumber, zipCode: '8712', city: 'Stäfa', countryCode: 'CH' });
const row = (found: ExtractedAddress): AddressModel => toAddressModel(found, 't1', 'org.o1', 'work');

const extraction = (patch: Partial<WebExtraction> = {}): WebExtraction => ({
  sourceUrl: URL_A, movedTo: '', date: '', addresses: [], summary: '', imageUrls: [], work: [], memberships: [], relatives: [], persons: [], personsCut: 0, ...patch,
});
const listed = (patch: Partial<ExtractedPerson> = {}): ExtractedPerson => ({
  firstName: 'Anna', lastName: 'Muster', role: 'Präsidentin', isMember: false, dateOfBirth: '', addresses: [], summary: '', imageUrls: [], ...patch,
});
const org = (patch: Partial<ReviewSubject> = {}): ReviewSubject =>
  ({ kind: 'org', key: 'o1', name: 'Verein', orgType: 'association', url: URL_A, date: '', addresses: [], notes: '', mayHaveImage: true, ...patch });
const person = (patch: Partial<ReviewSubject> = {}): ReviewSubject => org({ kind: 'person', key: 'p1', name: 'Anna Muster', orgType: '', ...patch });
const stored = (patch: Partial<StoredData> = {}): StoredData =>
  ({ persons: [], orgs: [], details: {}, work: new Set(), memberships: new Set(), personal: new Set(), defaultOrgKey: 't1', ...patch });
const anna = { okey: 'p9', firstName: 'Anna', lastName: 'Muster', emails: ['anna@example.org'], phones: [] };

describe('buildReview: the subject itself', () => {
  it('proposes missing values and ticks them', () => {
    const review = buildReview(extraction({ date: '19010203', addresses: [contact('email', 'info@example.org')], summary: 'Ein Verein.', imageUrls: ['https://example.org/l.png'] }), org(), stored());
    expect(review.fields.map((f) => [f.kind, f.checked])).toEqual([['date', true], ['address', true], ['summary', true], ['image', true]]);
  });

  it('does not tick a portrait', () => {
    expect(buildReview(extraction({ imageUrls: ['https://example.org/a.jpg'] }), person(), stored()).fields).toMatchObject([{ kind: 'image', checked: false }]);
  });

  it('offers no image where none is wanted', () => {
    expect(buildReview(extraction({ imageUrls: ['https://example.org/a.jpg'] }), person({ mayHaveImage: false }), stored()).fields).toEqual([]);
  });

  it('shows a differing value as a hint only', () => {
    const review = buildReview(extraction({ date: '19010203', addresses: [postal()] }), org({ date: '19000101', addresses: [row(postal('Bahnhofstrasse', '5'))] }), stored());
    expect(review.fields).toEqual([]);
    expect(review.hints).toEqual([
      { kind: 'date', stored: '19000101', found: '19010203' },
      { kind: 'postal', stored: 'Bahnhofstrasse 5, 8712 Stäfa', found: 'Seestrasse 1, 8712 Stäfa' },
    ]);
  });

  it('sees no difference in the same postal address linked to the register', () => {
    const linked = Object.assign(row(postal('Seestr.', '1')), { locationKey: 'loc1' });
    expect(isEmptyReview(buildReview(extraction({ addresses: [postal()] }), org({ addresses: [linked] }), stored()))).toBe(true);
  });

  it('is empty when everything is known', () => {
    const subject = org({ date: '19010203', addresses: [row(contact('email', 'info@example.org'))], notes: 'Quelle: https://example.org, 01.01.2026\nEin Verein.' });
    const review = buildReview(extraction({ date: '19010203', addresses: [contact('email', 'INFO@example.org')], summary: 'Ein Verein.' }), subject, stored());
    expect(isEmptyReview(review)).toBe(true);
    expect(hasSelection(review)).toBe(false);
  });

  it('offers a moved address once and unticked', () => {
    const review = buildReview(extraction({ movedTo: 'https://neu.example', addresses: [contact('web', 'https://neu.example/')] }), org(), stored());
    expect(review.fields).toEqual([{ id: 'subject.movedTo', checked: false, kind: 'movedTo', value: 'https://neu.example' }]);
  });

  it('ignores a move that only adds https, www or a slash', () => {
    expect(buildReview(extraction({ movedTo: 'https://www.example.org/' }), org({ url: 'http://example.org' }), stored()).fields).toEqual([]);
  });
});

describe('missingExtracted', () => {
  it('ignores archived rows and repeats', () => {
    const archived = Object.assign(row(contact('phone', '+41 44 123 45 67')), { isArchived: true });
    expect(missingExtracted([contact('phone', '044 123 45 67'), contact('phone', '+41441234567')], [archived])).toHaveLength(1);
  });
  it('offers a single postal address, and only where there is none', () => {
    expect(missingExtracted([postal(), postal('Dorfstrasse')], [])).toHaveLength(1);
    expect(missingExtracted([postal('Dorfstrasse')], [row(postal())])).toEqual([]);
  });
});

describe('buildReview: relationships of a person', () => {
  it('asks about a known organisation, leaves a new one unticked', () => {
    const review = buildReview(extraction({ work: [{ orgName: 'ACME AG', role: 'CEO', from: '' }, { orgName: 'Neu AG', role: '', from: '' }] }), person(), stored({ orgs: [{ okey: 'o5', name: 'Acme AG' }] }));
    expect(review.relations).toMatchObject([
      { kind: 'work', checked: false, match: { certainty: 'uncertain', choice: 'skip', candidates: [{ key: 'o5' }] } },
      { kind: 'work', checked: false, match: { certainty: 'new', choice: 'create' } },
    ]);
  });

  it('asks when two organisations share the name', () => {
    const review = buildReview(extraction({ work: [{ orgName: 'Acme', role: '', from: '' }] }), person(), stored({ orgs: [{ okey: 'o5', name: 'Acme' }, { okey: 'o6', name: 'ACME' }] }));
    expect(review.relations).toMatchObject([{ checked: false, match: { certainty: 'uncertain', choice: 'skip', key: '' } }]);
  });

  it('never proposes a membership in the own club', () => {
    const own = stored({ orgs: [{ okey: 't1', name: 'Seeclub' }] });
    expect(buildReview(extraction({ memberships: [{ orgName: 'seeclub', role: '', from: '' }] }), person(), own).relations).toEqual([]);
  });

  it('leaves out existing relationships', () => {
    const data = stored({
      persons: [{ ...anna, okey: 'p2', firstName: 'Beat' }], orgs: [{ okey: 'o5', name: 'Acme' }],
      work: new Set([pairKey('p1', 'o5')]), memberships: new Set([pairKey('p1', 'o5')]), personal: new Set([personalPairKey('p2', 'p1')]),
    });
    const link = { orgName: 'Acme', role: '', from: '' };
    expect(buildReview(extraction({ work: [link], memberships: [link], relatives: [{ firstName: 'Beat', lastName: 'Muster', relation: 'Ehemann' }] }), person(), data).relations).toEqual([]);
  });

  it('never links a relative by name alone', () => {
    const review = buildReview(extraction({ relatives: [{ firstName: 'Beat', lastName: 'Muster', relation: 'Ehemann' }] }), person(), stored({ persons: [{ ...anna, okey: 'p2', firstName: 'Beat' }] }));
    expect(review.relations).toMatchObject([{ kind: 'personal', checked: false, match: { certainty: 'uncertain' } }]);
  });
});

describe('buildReview: listed persons', () => {
  const build = (persons: ExtractedPerson[], data: StoredData, subject = org()) => buildReview(extraction({ persons }), subject, data).persons;

  it('is certain with the same name and email', () => {
    expect(build([listed({ addresses: [contact('email', 'Anna@example.org')] })], stored({ persons: [anna] })))
      .toMatchObject([{ checked: true, match: { certainty: 'certain', key: 'p9' } }]);
  });

  it('is certain with the same name and a relationship to this organisation', () => {
    const known = stored({ persons: [anna], memberships: new Set([pairKey('p9', 'o1')]) });
    expect(build([listed()], known)).toMatchObject([{ checked: true, match: { certainty: 'certain' }, membership: undefined, work: { checked: true } }]);
  });

  it('is uncertain with the same name alone', () => {
    expect(build([listed()], stored({ persons: [anna] }))).toMatchObject([{ checked: false, match: { certainty: 'uncertain', choice: 'skip' } }]);
  });

  it('is uncertain when two stored persons fit', () => {
    const twins = stored({ persons: [anna, { ...anna, okey: 'p10' }] });
    expect(build([listed({ addresses: [contact('email', 'anna@example.org')] })], twins)).toMatchObject([{ checked: false, match: { certainty: 'uncertain' } }]);
  });

  it('links neither of two listed persons that look like one stored person', () => {
    const rows = build([listed(), listed({ role: 'Trainerin' })], stored({ persons: [anna], memberships: new Set([pairKey('p9', 'o1')]) }));
    expect(rows.map((r) => [r.checked, r.match.certainty, r.match.key])).toEqual([[false, 'uncertain', ''], [false, 'uncertain', '']]);
  });

  it('does not tick a new person', () => {
    expect(build([listed()], stored())).toMatchObject([{ checked: false, match: { certainty: 'new', choice: 'create' } }]);
  });

  it('offers a membership only to members of an association', () => {
    expect(build([listed({ isMember: true })], stored())[0].membership).toEqual({ checked: true });
    expect(build([listed()], stored())[0].membership).toBeUndefined();
    expect(build([listed({ isMember: true })], stored(), org({ orgType: 'company' }))[0].membership).toBeUndefined();
    expect(build([listed({ isMember: true })], stored(), org({ key: 't1' }))[0].membership).toBeUndefined();
  });

  it('leaves out a known person with nothing to add', () => {
    expect(build([listed()], stored({ persons: [anna], work: new Set([pairKey('p9', 'o1')]) }))).toEqual([]);
  });

  it('recomputes what is missing when the user picks the person', () => {
    const detail = { date: '19800101', addresses: [], notes: '', mayHaveImage: false };
    const data = stored({ persons: [anna], details: { p9: detail }, work: new Set([pairKey('p9', 'o2')]) });
    const [before] = build([listed({ dateOfBirth: '19800101', imageUrls: ['https://example.org/a.jpg'] })], data);
    expect(before.fields.map((f) => f.kind)).toEqual(['date', 'image']);
    const after = withPersonChoice(before, 'link', 'p9', org(), data);
    expect(after).toMatchObject({ checked: true, fields: [], match: { choice: 'link', key: 'p9' } });
    expect(withPersonChoice(after, 'skip', '', org(), data)).toMatchObject({ checked: false, match: { key: '' } });
  });
});

describe('hasSelection and createsPerson', () => {
  it('count only rows that will be saved', () => {
    const review = buildReview(extraction({ persons: [listed()] }), org(), stored());
    expect([hasSelection(review), createsPerson(review)]).toEqual([false, false]);
    review.persons[0].checked = true;
    expect([hasSelection(review), createsPerson(review)]).toEqual([true, true]);
  });

  it('do not count a known person with every tick removed', () => {
    const review = buildReview(extraction({ persons: [listed({ addresses: [contact('email', 'anna@example.org')] })] }), org(), stored({ persons: [anna], details: { p9: { date: '', addresses: [row(contact('email', 'anna@example.org'))], notes: '', mayHaveImage: true } } }));
    expect(hasSelection(review)).toBe(true);
    review.persons[0].work = { checked: false };
    expect([hasSelection(review), createsPerson(review)]).toEqual([false, false]);
  });

  it('count a new relative as a new person', () => {
    const review = buildReview(extraction({ relatives: [{ firstName: 'Beat', lastName: 'Muster', relation: 'Ehemann' }] }), person(), stored());
    review.relations[0].checked = true;
    expect(createsPerson(review)).toBe(true);
  });
});
