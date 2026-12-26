import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import {
  addPlaceToDiary, diaryAutomationOf, DiaryPlace, DiaryPositionReading, isDiaryCalendarDay, MAX_DIARY_READINGS, nearestDiaryPlace,
  withDiaryLocations,
} from '@okr/content-diary-util';
import { DiaryCollection, DiaryModel, DiarySourceModel, DiarySourcesCollection, LocationCollection, LocationModel } from '@okr/shared-models';
import { addDuration, zurichStoreDate } from '@okr/shared-util-core';
import { checkAppCheckToken, isRegisterLocation } from '@okr/shared-util-functions';

import { isImpersonated } from '../_shared/impersonation';
import { onSecureCall } from '../_shared/secure-call';
import { checkRateLimit } from '../publicApi/rateLimit';
import { automaticDiary, diaryDocument, ownDiaryTenant } from './diary-daily-entry';

export interface DiaryPositionRequest {
  readings: DiaryPositionReading[];
}

/** `added`: written · `present`: the entry has the place already · `no-place`: nothing known nearby · `archived`: the author removed that day. */
export type DiaryPositionStatus = 'added' | 'present' | 'no-place' | 'archived';

/** A phone without a connection may send late, but not without limit. */
const MAX_AGE_DAYS = 90;

/** Calls per user: two a day are normal, a queue after days at sea adds a few. */
const POSITION_WINDOW = { limit: 30, windowMs: 60 * 60_000 };

/** Throws on a malformed request; returns only the known fields of each reading. Pure. */
export function validateDiaryPositions(data: Partial<DiaryPositionRequest> | undefined, today: string): DiaryPositionReading[] {
  const readings = data?.readings;
  if (!Array.isArray(readings) || readings.length === 0 || readings.length > MAX_DIARY_READINGS) {
    throw new HttpsError('invalid-argument', `1..${MAX_DIARY_READINGS} readings required`);
  }
  const from = addDuration(today, { days: -MAX_AGE_DAYS });
  const to = addDuration(today, { days: 1 });   // the phone may already be on the next day
  return readings.map((r) => {
    if (typeof r?.date !== 'string' || !isDiaryCalendarDay(r.date) || r.date < from || r.date > to) {
      throw new HttpsError('invalid-argument', 'date must be a recent calendar day');
    }
    if (!Number.isFinite(r.latitude) || !Number.isFinite(r.longitude) || Math.abs(r.latitude) > 90 || Math.abs(r.longitude) > 180) {
      throw new HttpsError('invalid-argument', 'latitude/longitude required');
    }
    const placeKey = typeof r.placeKey === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(r.placeKey) ? r.placeKey : undefined;
    return { date: r.date, latitude: r.latitude, longitude: r.longitude, ...(placeKey ? { placeKey } : {}) };
  });
}

/**
 * The places a diary may name: the tenant's own, plus the shared towns the phone found. Never an address-register
 * location (somebody's home), and never one of another tenant, whatever key the phone sent. Pure.
 */
export function diaryPlaces(docs: { id: string; data: Partial<LocationModel> | undefined }[], tenantId: string): DiaryPlace[] {
  const places = new Map<string, DiaryPlace>();
  for (const { id, data } of docs) {
    if (!data || isRegisterLocation(data)) continue;
    const tenants = data.tenants ?? [];
    if (!tenants.includes(tenantId) && !tenants.includes('system')) continue;
    places.set(id, {
      okey: id, name: data.name ?? '', type: data.type ?? '', isArchived: data.isArchived ?? false,
      latitude: Number(data.latitude ?? 0), longitude: Number(data.longitude ?? 0), properties: data.properties ?? [],
    });
  }
  return [...places.values()];
}

async function loadPlaces(db: Firestore, tenantId: string, readings: DiaryPositionReading[]): Promise<DiaryPlace[]> {
  const fields = ['name', 'type', 'isArchived', 'latitude', 'longitude', 'properties', 'tenants'];
  const own = await db.collection(LocationCollection).where('tenants', 'array-contains', tenantId).select(...fields).get();
  const keys = [...new Set(readings.map((r) => r.placeKey).filter((k): k is string => !!k))];
  const shared = keys.length > 0 ? await db.getAll(...keys.map((k) => db.collection(LocationCollection).doc(k))) : [];
  return diaryPlaces([...own.docs, ...shared].map((d) => ({ id: d.id, data: d.data() as Partial<LocationModel> | undefined })), tenantId);
}

/** Adds the place to the day's entry, or opens the entry with it. The id is deterministic, so one transaction is enough. */
async function writePlace(db: Firestore, tenantId: string, uid: string, date: string, place: DiaryPlace): Promise<DiaryPositionStatus> {
  const blank = automaticDiary(tenantId, uid, date);
  const ref = db.collection(DiaryCollection).doc(blank.okey);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.create(ref, diaryDocument({ ...blank, ...addPlaceToDiary(blank, place) }));
      return 'added';
    }
    const diary = withDiaryLocations({ ...(snap.data() as DiaryModel), okey: blank.okey });
    if (diary.isArchived) return 'archived';
    const change = addPlaceToDiary(diary, place);
    if (!change) return 'present';
    tx.update(ref, { ...change });
    return 'added';
  });
}

/**
 * The place nearest to where the phone was, for the caller's own diary entry of that day (spec 1.245). The diary is the
 * one of the caller's settings doc (`diarySources/{uid}`), checked against the caller's own tenants. The coordinates are used
 * for the search only: they are neither stored nor logged.
 */
export const recordDiaryPosition = onSecureCall<DiaryPositionRequest, Promise<{ results: { date: string; status: DiaryPositionStatus }[] }>>('recordDiaryPosition',
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 60, enforceAppCheck: true },
  async (request) => {
    checkAppCheckToken(request, 'recordDiaryPosition');
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'sign in first');
    // an admin's phone must not write its own place into somebody else's diary
    if (isImpersonated({ impersonatedBy: request.auth?.token?.['impersonatedBy'] })) throw new HttpsError('failed-precondition', 'not in an impersonated session');
    const readings = validateDiaryPositions(request.data, zurichStoreDate());

    const db = getFirestore();
    const source = (await db.collection(DiarySourcesCollection).doc(uid).get()).data() as DiarySourceModel | undefined;
    const tenantId = await ownDiaryTenant(db, uid, source);
    if (!tenantId || !diaryAutomationOf(source).addLocation) {
      throw new HttpsError('failed-precondition', 'places are switched off');
    }
    const limit = await checkRateLimit('recordDiaryPosition', uid, POSITION_WINDOW);
    if (!limit.allowed) throw new HttpsError('resource-exhausted', 'too many positions', { retryAfterMs: limit.retryAfterMs });

    const places = await loadPlaces(db, tenantId, readings);
    const results: { date: string; status: DiaryPositionStatus }[] = [];
    for (const reading of readings) {
      const place = nearestDiaryPlace(reading, places);
      results.push({ date: reading.date, status: place ? await writePlace(db, tenantId, uid, reading.date, place) : 'no-place' });
    }
    logger.info(`recordDiaryPosition: tenant=${tenantId} results=${JSON.stringify(results)}`);
    return { results };
  },
);
