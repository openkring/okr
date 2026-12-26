import { describe, expect, it } from 'vitest';

import { DiaryAutomation } from '@okr/shared-models';

import {
  addPlaceToDiary, DEFAULT_DIARY_AUTOMATION, DiaryPlace, diaryAutomationOf, diaryLocalTime, dueDiaryEntryDate, nearestDiaryPlace, openDiaryPositionSlot,
} from './diary-automation.util';
import { diaryAutomationValidations } from './diary-automation.validations';
import { newDiary } from './diary-key.util';

const settings = (patch: Partial<DiaryAutomation> = {}): DiaryAutomation =>
  ({ ...DEFAULT_DIARY_AUTOMATION, createEntry: true, addLocation: true, ...patch });
const place = (okey: string, latitude: number, longitude: number, patch: Partial<DiaryPlace> = {}): DiaryPlace =>
  ({ okey, name: okey, type: 'geomarker', latitude, longitude, isArchived: false, properties: [], ...patch });

describe('diaryAutomationOf', () => {
  it('fills a legacy document: everything off, 06:00 and 22:00', () => {
    expect(diaryAutomationOf({})).toEqual(DEFAULT_DIARY_AUTOMATION);
    expect(diaryAutomationOf(undefined).createEntry).toBe(false);
  });
});

describe('diaryLocalTime', () => {
  it('reads the wall clock of the zone', () => {
    const now = new Date('2027-01-05T02:30:00Z');
    expect(diaryLocalTime(now, 'America/Argentina/Ushuaia')).toEqual({ date: '20270104', time: '23:30' });
    expect(diaryLocalTime(now, 'Europe/Zurich')).toEqual({ date: '20270105', time: '03:30' });
  });
  it('writes midnight as 00 and survives an unknown zone', () => {
    expect(diaryLocalTime(new Date('2027-01-04T23:00:00Z'), 'Nowhere/Land')).toEqual({ date: '20270105', time: '00:00' });
  });
});

describe('dueDiaryEntryDate', () => {
  it('waits for the time in the zone of the diary', () => {
    const ushuaia = settings({ timezone: 'America/Argentina/Ushuaia' });
    expect(dueDiaryEntryDate(ushuaia, new Date('2027-01-05T08:59:00Z'))).toBeUndefined();
    expect(dueDiaryEntryDate(ushuaia, new Date('2027-01-05T09:00:00Z'))).toBe('20270105');
  });
  it('is never due while switched off', () => {
    expect(dueDiaryEntryDate(settings({ createEntry: false }), new Date('2027-01-05T12:00:00Z'))).toBeUndefined();
  });
});

describe('openDiaryPositionSlot', () => {
  const at = (iso: string) => openDiaryPositionSlot(settings(), new Date(iso));
  it('opens the morning, then the evening', () => {
    expect(at('2027-01-05T05:00:00Z')).toEqual({ id: '20270105T06:00', date: '20270105' });
    expect(at('2027-01-05T20:59:00Z')?.id).toBe('20270105T06:00');
    expect(at('2027-01-05T21:00:00Z')?.id).toBe('20270105T22:00');
  });
  it('belongs to yesterday before the first time, across the year end', () => {
    expect(at('2027-01-01T01:00:00Z')).toEqual({ id: '20261231T22:00', date: '20261231' });
  });
  it('is closed while switched off', () => {
    expect(openDiaryPositionSlot(settings({ addLocation: false }), new Date())).toBeUndefined();
  });
});

describe('nearestDiaryPlace', () => {
  const wide = (km: number): Partial<DiaryPlace> => ({ properties: [{ key: 'radiusKm', value: String(km) }] });
  const stanley = place('stanley', -51.6977, -57.8517);
  const leg = place('leg', -53.4, -62.5, wide(700));
  it('takes the nearest within reach', () => {
    expect(nearestDiaryPlace({ latitude: -51.7, longitude: -57.9 }, [place('far', -51.9, -58), stanley])?.okey).toBe('stanley');
  });
  it('finds nothing rather than something far away', () => {
    expect(nearestDiaryPlace({ latitude: -40, longitude: -20 }, [stanley, leg])).toBeUndefined();
  });
  it('names the sea leg on open water, and the port in port', () => {
    expect(nearestDiaryPlace({ latitude: -53, longitude: -61 }, [stanley, leg])?.okey).toBe('leg');
    expect(nearestDiaryPlace({ latitude: -51.7, longitude: -57.9 }, [stanley, leg])?.okey).toBe('stanley');
  });
  it('prefers a port nearby to the closer centre of a wide area', () => {
    const port = place('port', 0.25, 10);
    expect(nearestDiaryPlace({ latitude: 0, longitude: 10 }, [place('sea', 0, 10, wide(500)), port])?.okey).toBe('port');
  });
  it('skips archived places, rowing targets, areas and places without a coordinate', () => {
    expect(nearestDiaryPlace({ latitude: 0, longitude: 0 }, [
      place('zero', 0, 0), place('old', 0.01, 0, { isArchived: true }), place('row', 0.01, 0, { type: 'logbuch' }), place('area', 0.01, 0, { type: 'region' }),
    ])).toBeUndefined();
  });
});

describe('addPlaceToDiary', () => {
  const stanley = place('stanley', -51.6977, -57.8517, { name: 'Stanley' });
  const diary = () => newDiary('bka', 'u1', '20270106');
  it('adds the place with its album key', () => {
    const change = addPlaceToDiary(diary(), stanley);
    expect(change?.locations.map(l => l.key)).toEqual(['stanley']);
    expect(change?.albumKeys).toContain('location.stanley');
    expect(change?.index).toBeTruthy();
  });
  it('changes nothing when the place is there, linked or as free text', () => {
    const linked = { ...diary(), locations: addPlaceToDiary(diary(), stanley)?.locations ?? [] };
    expect(addPlaceToDiary(linked, stanley)).toBeUndefined();
    const typed = { ...diary(), locations: [{ ...linked.locations[0], key: '', name1: 'Stanley', label: 'Stanley' }] };
    expect(addPlaceToDiary(typed, stanley)).toBeUndefined();
  });
});

describe('diaryAutomationValidations', () => {
  it('accepts the defaults, switched off or on', () => {
    expect(diaryAutomationValidations(DEFAULT_DIARY_AUTOMATION).isValid()).toBe(true);
    expect(diaryAutomationValidations(settings()).isValid()).toBe(true);
  });
  it('rejects an unreadable time only while its part is on', () => {
    expect(diaryAutomationValidations(settings({ entryTime: '6' })).hasErrors('entryTime')).toBe(true);
    expect(diaryAutomationValidations(settings({ createEntry: false, entryTime: '6' })).isValid()).toBe(true);
    expect(diaryAutomationValidations(settings({ entryTime: '27:80' })).hasErrors('entryTime')).toBe(true);
  });
  it('rejects an evening before the morning', () => {
    expect(diaryAutomationValidations(settings({ eveningTime: '05:00' })).hasErrors('eveningTime')).toBe(true);
  });
});
