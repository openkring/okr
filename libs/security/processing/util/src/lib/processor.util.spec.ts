import type { AppConfig, ProcessorEntry } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import { INTEGRATION_KEYS, INTEGRATION_SWITCHES, PROCESSOR_CATALOGUE, activeProcessors, outOfReachRows } from './processor.util';

/**
 * A config stub. Deliberately partial: legacy `app-config` docs carry neither
 * `integrations` nor `additionalProcessors`, and every selector must survive that.
 */
const config = (over: Partial<AppConfig> = {}) => ({ ...over }) as AppConfig;

/** Countries whose transfer needs no mechanism beyond CH domestic / EU adequacy. */
const NO_MECHANISM_NEEDED = ['CH', 'DE', 'IE', 'NL'];

describe('PROCESSOR_CATALOGUE', () => {
  it('has unique keys', () => {
    const keys = PROCESSOR_CATALOGUE.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives every entry a legal entity, a purpose and a retention statement', () => {
    for (const p of PROCESSOR_CATALOGUE) {
      expect(p.legalEntity, `${p.key} has no legal entity`).not.toBe('');
      expect(p.retentionText, `${p.key} has no retention`).not.toBe('');
      expect(p.purposes.length, `${p.key} states no purpose`).toBeGreaterThan(0);
      expect(p.securityMeasures.length, `${p.key} states no security measures`).toBeGreaterThan(0);
      expect(p.dataClasses.length, `${p.key} names no data classes`).toBeGreaterThan(0);
    }
  });

  it('requires a transfer mechanism for every non-CH/EU processor', () => {
    for (const p of PROCESSOR_CATALOGUE.filter((x) => !NO_MECHANISM_NEEDED.includes(x.country))) {
      expect(p.transferMechanism, `${p.key} in ${p.country} has no mechanism`).not.toBe('none');
    }
  });

  it('covers all eight third-party destinations from inventory §4', () => {
    const keys = PROCESSOR_CATALOGUE.map((p) => p.key);
    for (const k of ['regasoft', 'bexio', 'deepsign', 'matrix', 'gemini', 'searchch', 'mailtrap', 'fcm']) {
      expect(keys, `inventory §4 lists ${k}`).toContain(k);
    }
  });

  it('names Cloud Translation for tenants with the instruments block, under the Cloud DPA', () => {
    const translate = PROCESSOR_CATALOGUE.find((p) => p.key === 'googletranslate');
    expect(translate?.role).toBe('processor');
    expect(translate?.dpaUrl).toBe('https://cloud.google.com/terms/data-processing-addendum');
    expect(translate?.cloudFunctions).toContain('translator');
  });

  it('covers the always-on platform layer', () => {
    const keys = PROCESSOR_CATALOGUE.map((p) => p.key);
    for (const k of ['firebase', 'sentry', 'imgix']) {
      expect(keys, `platform layer must list ${k}`).toContain(k);
    }
  });

  it('models Stripe as bkaiser\'s platform-level processor, not a per-tenant integration', () => {
    const stripe = PROCESSOR_CATALOGUE.find((p) => p.key === 'stripe');
    expect(stripe?.alwaysOn).toBe(true);
    expect(stripe?.enabledWhen).toBeUndefined();
    expect(INTEGRATION_KEYS).not.toContain('stripe');
    expect(stripe?.dataClasses).not.toContain('membership');
    expect(activeProcessors(config()).map((p) => p.key)).toContain('stripe');
  });

  it('records Pingen as a Swiss processor of letters, active with the mailing block, with no invented DPA link', () => {
    const pingen = PROCESSOR_CATALOGUE.find((p) => p.key === 'pingen');
    expect(pingen).toMatchObject({ legalEntity: expect.stringContaining('Pingen GmbH'), country: 'CH', role: 'processor', dpaUrl: '' });
    expect(pingen?.privacyUrl).toMatch(/^https:\/\/www\.pingen\.ch\//);
    expect(pingen?.cloudFunctions).toEqual(expect.arrayContaining(['pingen/quoteMailingLetters', 'pingen/onSendingCreated']));
    expect(activeProcessors(config({ enabledFeatures: ['subject'] })).map((p) => p.key)).toContain('pingen');
    expect(activeProcessors(config({ enabledFeatures: [] })).map((p) => p.key)).not.toContain('pingen');
  });

  it('records Google Drive as a processor of linked documents, active with the externalDocs block', () => {
    const gdrive = PROCESSOR_CATALOGUE.find((p) => p.key === 'gdrive');
    expect(gdrive).toMatchObject({ country: 'IE', role: 'processor', transferMechanism: 'adequacyDecision' });
    expect(gdrive?.dpaUrl).not.toBe('');
    expect(activeProcessors(config({ enabledFeatures: ['externalDocs'] })).map((p) => p.key)).toContain('gdrive');
    expect(activeProcessors(config({ enabledFeatures: [] })).map((p) => p.key)).not.toContain('gdrive');
    expect(INTEGRATION_KEYS).toContain('gdrive');
  });

  it('records Google Calendar for the calendar sync, active only with the calendarsync block, with no DPA (1.244)', () => {
    const gcalendar = PROCESSOR_CATALOGUE.find((p) => p.key === 'gcalendar');
    expect(gcalendar).toMatchObject({ country: 'IE', role: 'jointController', dpaUrl: '' });
    expect(activeProcessors(config({ enabledFeatures: ['calendarsync'] })).map((p) => p.key)).toContain('gcalendar');
    expect(activeProcessors(config({ enabledFeatures: [] })).map((p) => p.key)).not.toContain('gcalendar');
    // a beta block: a config without `enabledFeatures` does not run it
    expect(activeProcessors(config()).map((p) => p.key)).not.toContain('gcalendar');
  });

  it('records swisstopo as the federal address register, active with the subject block, with no invented DPA link', () => {
    const swisstopo = PROCESSOR_CATALOGUE.find((p) => p.key === 'swisstopo');
    expect(swisstopo).toMatchObject({ legalEntity: expect.stringContaining('Bundesamt für Landestopografie swisstopo'), country: 'CH', transferMechanism: 'domestic', dpaUrl: '' });
    expect(swisstopo?.privacyUrl).toBe('https://www.swisstopo.admin.ch/de/rechtliches');
    expect(swisstopo?.dataClasses).toEqual(['contact', 'content', 'log']);
    // map tiles load straight from the device: the register and the member notice must say that the IP address is sent
    expect(swisstopo?.securityMeasures.join(' ')).toContain('lädt die Bilder direkt von swisstopo');
    expect(swisstopo?.memberNoticeDe).toContain('IP-Adresse');
    expect(swisstopo?.cloudFunctions).toEqual(expect.arrayContaining(['address/searchSwissAddress', 'address/recordPostalMove', 'replication/onAddressChange', 'address/migratePostalResidences', '_gateway/searchPlaces', 'elevation/getTerrainElevations']));
    expect(swisstopo?.memberNoticeDe).toContain('Punkte dieser Strecke');
    expect(activeProcessors(config({ enabledFeatures: ['subject'] })).map((p) => p.key)).toContain('swisstopo');
    expect(activeProcessors(config({ enabledFeatures: [] })).map((p) => p.key)).not.toContain('swisstopo');
  });

  it('lists no entry for tenant-chosen calendar feeds: no processor, no personal data sent (1.240, Ruling 24)', () => {
    expect(PROCESSOR_CATALOGUE.map((p) => p.key)).not.toContain('calendarfeeds');
  });

  it('records Open-Meteo for route points and diary weather, active with the blocks that send them', () => {
    const openMeteo = PROCESSOR_CATALOGUE.find((p) => p.key === 'openmeteo');
    expect(openMeteo).toMatchObject({ legalEntity: expect.stringContaining('OpenMeteo GmbH'), country: 'CH', role: 'jointController', dpaUrl: '', dataClasses: ['content'] });
    expect(openMeteo?.cloudFunctions).toEqual(['elevation/getTerrainElevations', 'diary/fetchDiaryWeather', 'weather/addWeatherPlace']);
    // `weather` since 2026-12-21: a member's own places on the weather page may be private spots
    for (const block of ['tracker', 'journal', 'diary', 'weather']) {
      expect(activeProcessors(config({ enabledFeatures: [block] })).map((p) => p.key)).toContain('openmeteo');
    }
  });

  it('records Google Maps for maps, the 3D view and geocoded addresses, with no invented links', () => {
    const maps = PROCESSOR_CATALOGUE.find((p) => p.key === 'googlemaps');
    expect(maps).toMatchObject({ legalEntity: expect.stringContaining('Google Ireland Limited'), role: 'jointController', dpaUrl: '', privacyUrl: '', dataClasses: ['contact', 'content', 'log'] });
    expect(maps?.memberNoticeDe).toContain('IP-Adresse');
    for (const block of ['subject', 'journal', 'trip', 'mobility']) {
      expect(activeProcessors(config({ enabledFeatures: [block] })).map((p) => p.key)).toContain('googlemaps');
    }
    expect(activeProcessors(config({ enabledFeatures: [] })).map((p) => p.key)).not.toContain('googlemaps');
  });

  it('has no entry for adsb.lol: only our server asks it, with a rounded map position', () => {
    expect(PROCESSOR_CATALOGUE.map((p) => p.key)).not.toContain('adsblol');
  });

  it('records Infomaniak as a Swiss processor of mail forwarding, active with the relationship block, with no invented links (1.186)', () => {
    const infomaniak = PROCESSOR_CATALOGUE.find((p) => p.key === 'infomaniak');
    expect(infomaniak).toMatchObject({ legalEntity: expect.stringContaining('Infomaniak Network SA'), country: 'CH', role: 'processor', dpaUrl: '', privacyUrl: '' });
    expect(infomaniak?.cloudFunctions).toEqual(expect.arrayContaining(['infomaniak/onResponsibilityDocWritten']));
    // listed only when the tenant has a mail hosting: without one no address is ever sent to Infomaniak
    expect(activeProcessors(config({ enabledFeatures: ['relationship'], mailHostingId: '' })).map((p) => p.key)).not.toContain('infomaniak');
    expect(activeProcessors(config({ enabledFeatures: ['relationship'] })).map((p) => p.key)).not.toContain('infomaniak');
    expect(activeProcessors(config({ enabledFeatures: ['relationship'], mailHostingId: '123' })).map((p) => p.key)).toContain('infomaniak');
  });

  it('never ships a fabricated link — a url is either empty or absolute https', () => {
    for (const p of PROCESSOR_CATALOGUE) {
      for (const [field, url] of [['dpaUrl', p.dpaUrl], ['privacyUrl', p.privacyUrl]] as const) {
        if (url !== '') expect(url, `${p.key}.${field}`).toMatch(/^https:\/\//);
      }
    }
  });

  it('exposes every gated key through INTEGRATION_KEYS, so audit check 6 has a comparison set', () => {
    const gated = PROCESSOR_CATALOGUE.filter((p) => !p.alwaysOn).map((p) => p.key);
    expect([...INTEGRATION_KEYS].sort()).toEqual(gated.sort());
  });

  it('offers a switch for every entry that only its key of `integrations` turns on', () => {
    const keys = INTEGRATION_SWITCHES.map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['bexio', 'deepsign', 'matrix', 'regasoft']));
    // always on, or switched by a feature block (youtube, googlemaps, pingen, swisstopo, openmeteo, infomaniak) or a flag of its own (searchch)
    for (const key of ['firebase', 'stripe', 'youtube', 'googlemaps', 'pingen', 'swisstopo', 'openmeteo', 'infomaniak', 'searchch']) expect(keys).not.toContain(key);
    for (const { key, name } of INTEGRATION_SWITCHES) {
      expect(name).toBe(PROCESSOR_CATALOGUE.find((p) => p.key === key)?.name);
      expect(activeProcessors(config({ integrations: { [key]: true }, enabledFeatures: [] })).map((p) => p.key)).toContain(key);
      expect(activeProcessors(config({ integrations: {}, personLookupEnabled: true })).map((p) => p.key)).not.toContain(key);
    }
  });
});

describe('activeProcessors', () => {
  it('drops a processor whose integration is disabled', () => {
    expect(activeProcessors(config()).map((p) => p.key)).not.toContain('deepsign');
  });

  it('drops a processor whose integration is explicitly false', () => {
    const c = config({ integrations: { deepsign: false } });
    expect(activeProcessors(c).map((p) => p.key)).not.toContain('deepsign');
  });

  it('includes it once the integration is enabled', () => {
    const c = config({ integrations: { deepsign: true } });
    expect(activeProcessors(c).map((p) => p.key)).toContain('deepsign');
  });

  it('always includes the always-on platform layer', () => {
    expect(activeProcessors(config()).map((p) => p.key)).toContain('firebase');
  });

  it('appends the tenant-added entries', () => {
    const extra = { key: 'treuhand', name: 'Treuhand AG' } as ProcessorEntry;
    const c = config({ additionalProcessors: [extra] });
    expect(activeProcessors(c).map((p) => p.key)).toContain('treuhand');
  });

  it('survives a legacy config carrying neither field', () => {
    expect(() => activeProcessors({} as AppConfig)).not.toThrow();
    expect(activeProcessors({} as AppConfig).length).toBeGreaterThan(0);
  });

  it('lists YouTube when the news-center feature block is switched on, and not otherwise', () => {
    const keys = (c: AppConfig) => activeProcessors(c).map((p) => p.key);
    expect(keys(config({ enabledFeatures: ['news-center'] }))).toContain('youtube');
    expect(keys(config({ enabledFeatures: ['calevent'] }))).not.toContain('youtube');
    expect(keys(config({ enabledFeatures: [] }))).not.toContain('youtube');
    // an `integrations.youtube` flag does not exist and changes nothing
    expect(keys(config({ enabledFeatures: [], integrations: { youtube: true } }))).not.toContain('youtube');
  });

  it('lists YouTube on a legacy config without enabledFeatures (every non-internal block is on)', () => {
    expect(activeProcessors(config()).map((p) => p.key)).toContain('youtube');
  });

  it('does not leak the enabledWhen predicate into the returned entry', () => {
    for (const p of activeProcessors(config())) {
      expect(p, `${p.key} still carries catalogue-only fields`).not.toHaveProperty('enabledWhen');
      expect(p, `${p.key} still carries catalogue-only fields`).not.toHaveProperty('alwaysOn');
    }
  });
});

describe('outOfReachRows', () => {
  it('lists only active processors, so a disabled integration is not claimed to hold data', () => {
    expect(outOfReachRows(config()).map((r) => r.key)).not.toContain('deepsign');
  });

  it('gives every row a contact the member can write to', () => {
    const c = config({ integrations: { deepsign: true } });
    for (const r of outOfReachRows(c)) {
      expect(r.contact, `${r.key} has no contact`).not.toBe('');
    }
  });

  it('speaks to the member, not the auditor — no row is a bare provider e-mail', () => {
    const c = config({ integrations: { deepsign: true, bexio: true, matrix: true } });
    for (const r of outOfReachRows(c)) {
      // The erasure report is read by a member deciding whether to delete their account.
      // `erasure-preview.spec.ts` enforces the same floor from the consuming side.
      expect(r.contact.length, `${r.key} reads like a register field, not advice`).toBeGreaterThan(20);
      expect(r.contact, `${r.key} is a bare e-mail address`).not.toMatch(/^\S+@\S+$/);
    }
  });

  it('carries the data classes so the member reads what each party actually holds', () => {
    const rows = outOfReachRows(config());
    expect(rows.find((r) => r.key === 'firebase')?.dataClasses.length).toBeGreaterThan(0);
  });
});
