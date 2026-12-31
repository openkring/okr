import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DocumentSnapshot, Query, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import * as models from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import type { SubjectCtx, SubjectDataEntry } from './types';
import { SUBJECT_DATA_MAP, entriesFor, inTenant, resolveDocs } from './subject-data-map';

describe('SUBJECT_DATA_MAP', () => {
  it('has no duplicate collection rows', () => {
    const names = SUBJECT_DATA_MAP.map((e) => e.collection);
    expect(new Set(names).size).toBe(names.length);
  });

  it('declares a retention rule on every row', () => {
    for (const e of SUBJECT_DATA_MAP) {
      expect(e.retention, `${e.collection} has no retention`).toBeDefined();
      expect(e.retention.legalBasis.length).toBeGreaterThan(0);
    }
  });

  it('names the fields to overwrite on every anonymize row', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.onErasure === 'anonymize')) {
      expect(e.anonymizeFields?.length, `${e.collection} anonymizes nothing`).toBeGreaterThan(0);
    }
  });

  it('gives every index-export row the fields to build the index from', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.onExport === 'index')) {
      expect(e.indexFields, `${e.collection} has no indexFields`).toBeDefined();
    }
  });

  it('covers the vault and the person record', () => {
    const names = SUBJECT_DATA_MAP.map((e) => e.collection);
    expect(names).toContain('addresses');
    expect(names).toContain('persons');
  });

  it('never exports a financial row as index-only (they are full records)', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.dataClass === 'financial')) {
      // 'none' is allowed only for `courses/finance`, which lists everybody's rate (its own pay is exported via bookings),
      // and `trainer-invoices/rejectedBy` (the treasurer as rejector of somebody else's invoice)
      expect(e.onExport).not.toBe('index');
      if (!['courses/finance', 'trainer-invoices/rejectedBy'].includes(e.collection)) expect(e.onExport).toBe('full');
    }
  });

  it('entriesFor filters by export mode', () => {
    expect(entriesFor('full').every((e) => e.onExport === 'full')).toBe(true);
  });
});

// ────────────────────────────────────────────────────────────────────────────────────
// Completeness, DERIVED — not a re-listing of the map.
//
// The regression that matters is "someone adds a collection to shared-models and the
// privacy map never hears about it". So: read every `*Collection` constant out of
// `@okr/shared-models` at runtime, read the omission/gap comments out of the map's own
// source, and require each constant to be classified by exactly one of the three.
// ────────────────────────────────────────────────────────────────────────────────────
// Located from cwd rather than import.meta so the file stays type-clean under the
// app's CommonJS tsconfig; vitest runs with apps/functions as cwd, nx from the root.
function readMapSource(): string {
  const candidates = [
    resolve(process.cwd(), 'src/privacy/subject-data-map.ts'),
    resolve(process.cwd(), 'apps/functions/src/privacy/subject-data-map.ts'),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error(`subject-data-map.ts not found from ${process.cwd()}`);
  return readFileSync(hit, 'utf8');
}

const MAP_SOURCE = readMapSource();

function commentedCollections(marker: string): Set<string> {
  const re = new RegExp(`^//\\s*${marker}:\\s*([A-Za-z0-9_/-]+)`, 'gm');
  return new Set([...MAP_SOURCE.matchAll(re)].map((m) => m[1]));
}

/** Every `*Collection = '<name>'` constant exported by shared-models. */
function declaredCollections(): { constant: string; name: string }[] {
  return Object.entries(models as Record<string, unknown>)
    .filter(([k, v]) => k.endsWith('Collection') && typeof v === 'string')
    .map(([constant, v]) => ({ constant, name: v as string }));
}

describe('SUBJECT_DATA_MAP — completeness, derived from shared-models', () => {
  const rows = new Set(SUBJECT_DATA_MAP.map((e) => e.collection));
  const omitted = commentedCollections('not personal data');
  const gaps = commentedCollections('gap');

  it('finds the collection constants and the classification comments at all', () => {
    // guards the derivation itself: if the barrel import or the comment regex silently
    // returned nothing, every assertion below would pass vacuously.
    expect(declaredCollections().length).toBeGreaterThan(50);
    expect(omitted.size).toBeGreaterThan(10);
    expect(gaps.size).toBeGreaterThan(0);
  });

  it('classifies every declared collection as a row, an omission or a gap', () => {
    const unclassified = declaredCollections()
      .filter(({ name }) => !rows.has(name) && !omitted.has(name) && !gaps.has(name))
      .map(({ constant, name }) => `${constant} ('${name}')`);
    expect(
      unclassified,
      `unclassified collection(s) — add a row, a "// not personal data:" line or a "// gap:" line:\n  ${unclassified.join('\n  ')}`,
    ).toEqual([]);
  });

  it('classifies each collection exactly once', () => {
    for (const { name } of declaredCollections()) {
      const hits = [rows.has(name), omitted.has(name), gaps.has(name)].filter(Boolean).length;
      expect(hits, `${name} is classified ${hits} times`).toBeLessThanOrEqual(1);
    }
  });

  it('never omits or gaps a collection that already has a row', () => {
    for (const name of rows) {
      expect(omitted.has(name), `${name} is both a row and an omission`).toBe(false);
      expect(gaps.has(name), `${name} is both a row and a gap`).toBe(false);
    }
  });

  it('covers the collections that carry no *Collection constant', () => {
    // subcollections / CF-written paths the constant list cannot reach
    for (const c of ['users/fcmTokens', 'stats_members', 'websites/publishes']) {
      expect([...rows], `${c} has no row`).toContain(c);
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────────────
// Row-level invariants, blocker predicates and matches() post-filters.
// ────────────────────────────────────────────────────────────────────────────────────

/** A DocumentSnapshot stand-in supporting dotted `get()` paths, like the real one. */
function snap(data: Record<string, unknown>): DocumentSnapshot {
  return {
    get: (path: string) => path.split('.')
      .reduce<unknown>((acc, k) => (acc == null ? undefined : (acc as Record<string, unknown>)[k]), data),
  } as unknown as DocumentSnapshot;
}

function entry(name: string) {
  const e = SUBJECT_DATA_MAP.find((x) => x.collection === name);
  if (!e) throw new Error(`no row for ${name}`);
  return e;
}

describe('SUBJECT_DATA_MAP — row invariants', () => {
  it('declares a tenantScope on every row', () => {
    for (const e of SUBJECT_DATA_MAP) {
      expect(e.tenantScope, `${e.collection} has no tenantScope`).toBeTruthy();
    }
  });

  it('scopes the collections without a tenants[] array by their own mechanism', () => {
    // esignList has a singular tenantId, esignAudit has no tenant field at all — a
    // generic "filter on tenants[]" rule discards every document of both.
    expect(entry('esignList').tenantScope).toBe('inQuery');
    expect(entry('esignAudit').tenantScope).toBe('docPath');
  });

  it('declares a post-filter for every row whose find() is a scan', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.tenantScope === 'inQuery')) {
      expect(e.matches, `${e.collection} scans without a matches() post-filter`).toBeDefined();
    }
    for (const c of ['groups', 'calevents', 'trips', 'transfers', 'sections']) {
      expect(entry(c).matches, `${c} has no matches()`).toBeDefined();
    }
  });

  it('keeps every retention-bound financial row out of hard deletion', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.dataClass === 'financial')) {
      expect(e.onErasure, `${e.collection} deletes accounting data`).not.toBe('delete');
      expect(e.retention.months, `${e.collection} is not on the 10y clock`).toBe(120);
    }
  });

  it('gives every index row a title, a date and a route field', () => {
    const index = entriesFor('index');
    expect(index.length).toBeGreaterThan(0);
    for (const e of index) {
      expect(e.indexFields?.route.length, `${e.collection} has no route`).toBeGreaterThan(0);
      expect(e.indexFields?.title.length, `${e.collection} has no title field`).toBeGreaterThan(0);
      expect(e.indexFields?.date.length, `${e.collection} has no date field`).toBeGreaterThan(0);
    }
  });

  it('never index-exports a row it also hard-deletes', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.onErasure === 'delete')) {
      expect(['full', 'none'], `${e.collection} is deleted but only index-exported`).toContain(e.onExport);
    }
  });
});

// ────────────────────────────────────────────────────────────────────────────────────
// Tier (§3 of the membership-lifecycle spec) and tenant-exit disposition.
//
// `tier` is the legal basis of a row and is consumed by the erasure preview: a T2 row
// is offered for immediate deletion even while the membership runs, because consent is
// withdrawable at any time. `onTenantExit` has no consumer yet — it is declared here so
// the classification happens once, while the rows are fresh.
// ────────────────────────────────────────────────────────────────────────────────────
describe('SUBJECT_DATA_MAP — tiers and tenant-exit disposition', () => {
  it('declares a tier and a tenant-exit disposition on every row', () => {
    for (const e of SUBJECT_DATA_MAP) {
      expect(['T1', 'T2', 'T3', 'T4'], `${e.collection} has no valid tier`).toContain(e.tier);
      expect(['delete', 'anonymize', 'detach', 'retain'], `${e.collection} has no onTenantExit`)
        .toContain(e.onTenantExit);
    }
  });

  // The amendment's own instruction: "A row whose tier is T3 should already have a
  // retention rule with a legal basis; if it does not, that mismatch is itself the
  // finding." An accounting row with an indefinite retention is a row nobody can ever
  // purge, which is the opposite of what OR 958f requires.
  it('puts every T3 row on a finite clock with a named legal obligation', () => {
    const t3 = SUBJECT_DATA_MAP.filter((e) => e.tier === 'T3');
    expect(t3.length).toBeGreaterThan(0);
    for (const e of t3) {
      expect(e.retention.months, `${e.collection} is T3 but has no finite retention`).not.toBe('indefinite');
      expect(e.retention.legalBasis, `${e.collection} is T3 but names no legal obligation`)
        .toMatch(/GebüV|OR Art\./);
    }
  });

  // The whole point of the C1 amendment: consent is withdrawable at any time, so a T2
  // row must never be one the code refuses to erase.
  it('never marks a T2 row as retained — consent is withdrawable', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.tier === 'T2')) {
      expect(e.onErasure, `${e.collection} is voluntary but not erasable`).not.toBe('retain');
      expect(e.onTenantExit, `${e.collection} is voluntary but survives the exit`).not.toBe('retain');
    }
  });

  // A row's tier is the STRICTEST tier any of its documents can carry, because the
  // preview offers the WHOLE row for immediate deletion. Pinning the T2 set makes
  // widening it a deliberate act with a test to argue with.
  it('classifies only wholly-voluntary rows as T2', () => {
    // `prospects` joined 2026-08-08 (C5): a lead is collected on consent and nothing else —
    // no contract, no accounting duty, no club record — which is exactly what C5 §7 means by
    // "a revocation beats an active claim, immediately". The claim a partner holds is a
    // promise bkaiser made to the partner, never a ground to keep processing the person.
    // `diaries` joined 2026-08-23 (1.34): a personal diary is the author's own voluntary
    // record. No contract obliges it, no accounting duty touches it, and it is not a club
    // record — the entries are locked to `authorKey == request.auth.uid` and leave with
    // their author. So nothing may lawfully block their erasure, which is what T2 encodes.
    // `diaryAlbums` (spec 1.114) is the same author-owned, voluntary shape, one row after `diaries`.
    // `diaryImports` joined the same day: the import run's cursor/report is the same
    // author-locked, voluntary shape as `diaries` — it mirrors that row on purpose.
    // `hearingQuizResults` joined 2026-09-28 (1.64): a user's own Hörtraining results — the
    // same owner-locked, voluntary shape as `diaries`, and health data on top.
    // `chatReminders` joined 2026-10-18 (1.104): a person's own «remind me» on a chat bookmark —
    // owner-locked (`personKey`), voluntary, no club record; it leaves with its owner.
    // `ratings` joined 2026-10-23 (1.115): a person's own star rating of a learning document —
    // author-only reads, voluntary, no club record; the aggregate is recomputed without it.
    // `trips/tracker` joined 2026-10-27 (1.121 / 1.123): a person's own GPS recordings and the crew
    // copies made for them — owned via `track.personKey`, voluntary, not the club's Logbuch record.
    // `diarySources` joined 2026-11-04 (1.77 §12): one owner's pull settings, the same owner-locked shape as `diaries`.
    // `news-subscriptions` joined 2026-11-08 (NewsCenter): a member's own channel picks, doc id = uid — owner-locked and voluntary.
    // `marketplace-subscriptions` joined 2026-12-05 (1.183 phase B): a member's own «neue Inserate» picks — owner-locked, voluntary, the news-subscriptions shape.
    // `newsletterSubscriptions` / `newsletterSignups` joined 2026-11-21 (1.169): a newsletter subscription rests on double-opt-in consent alone and is withdrawable at any time; a pending sign-up is not even confirmed.
    // `carddavTokens` joined 2026-11-15 (1.159): an admin's own app password for the CardDAV mirror — voluntary, revocable at any time.
    // `mandates` joined 2026-11-26 (1.180): a Vollmacht is given voluntarily and revocable at any time; it names grantor and grantee and leaves with either.
    // `absences` joined 2026-12-31 (1.254): a member enters when they are away voluntarily and can delete it at any time.
    // `userKeys` / `vaults` joined 2026-12-04 (1.196): a person's own vault keys and personal vault — set up voluntarily, owner-locked.
    // `calendar-syncs` joined 2026-12-27 (1.244): the member's own Google Calendar connection — voluntary, disconnectable at any time.
    expect(SUBJECT_DATA_MAP.filter((e) => e.tier === 'T2').map((e) => e.collection)).toEqual(['avatars', 'newsletterSubscriptions', 'newsletterSignups', 'prospects', 'mandates', 'absences', 'trips/tracker', 'diaries', 'diaryAlbums', 'diarySources', 'diaryImports', 'hearingQuizResults', 'chatReminders', 'ratings', 'news-subscriptions', 'marketplace-subscriptions', 'carddavTokens', 'userKeys', 'vaults', 'calendar-syncs']);
  });

  it('names consent, not the membership, as the basis of a newsletter subscription', () => {
    const entry = SUBJECT_DATA_MAP.find((e) => e.collection === 'newsletterSubscriptions');
    expect(entry?.retention.legalBasis).toMatch(/^Einwilligung \(Newsletter\), bis zum Widerruf/);
    expect(entry?.retention.legalBasis).not.toContain('Mitgliedschaft');
  });

  // Regression guard on the strictest-tier rule. `addresses` holds both the favorite
  // e-mail the membership contract needs (T1) and the dob / second phone the member
  // gave voluntarily (T2). Flipping the row to T2 would make the preview promise to
  // delete the contact data the tenant is entitled to keep.
  it('keeps the mixed vault row at its strictest tier', () => {
    expect(entry('addresses').tier).toBe('T1');
    expect(entry('persons').tier).toBe('T1');
  });

  it('declares the fields to overwrite on every row that anonymizes at either moment', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.onErasure === 'anonymize' || x.onTenantExit === 'anonymize')) {
      expect(e.anonymizeFields?.length, `${e.collection} anonymizes nothing`).toBeGreaterThan(0);
    }
  });

  // D-P5-2 / D-L2: these four documents are shared across tenancies. A tenant exit may
  // only strip the tenant from them; the hard delete happens if and only if `tenants[]`
  // empties. Deleting them outright would damage another tenancy — and disclose that it
  // exists.
  it('detaches the parent-owned, tenant-shared documents instead of deleting them', () => {
    for (const c of ['persons', 'users', 'addresses', 'avatars']) {
      expect(entry(c).onTenantExit, `${c} is deleted globally at tenant exit`).toBe('detach');
    }
  });

  it('never deletes an accounting record at tenant exit', () => {
    for (const e of SUBJECT_DATA_MAP.filter((x) => x.tier === 'T3')) {
      expect(['anonymize', 'retain'], `${e.collection} deletes accounting data at exit`)
        .toContain(e.onTenantExit);
    }
  });
});

describe('SUBJECT_DATA_MAP — blocker predicates', () => {
  const blocking = SUBJECT_DATA_MAP.filter((e) => e.blocksErasure);
  const subject: SubjectCtx = { uid: 'u1', personKey: 'p1', parentKey: 'person.p1', tenantId: 't1', email: 'a@b.ch' };

  it('covers every Blocker code', () => {
    expect(blocking.length).toBeGreaterThanOrEqual(4);
  });

  it('never blocks on an empty result set', () => {
    for (const e of blocking) {
      expect(e.blocksErasure?.([], subject), `${e.collection} blocks on an empty result`).toBeUndefined();
    }
  });

  it('writes each message as plain, complete German addressed to the member', () => {
    // house register is the informal 'du' (152 hits vs 18 across the de.json bundles,
    // and Stage B's export README already uses it) — these details render in the same
    // modal as the profile card's own strings, so they must not switch to 'Sie'.
    const german = /\b(du|dein\w*|dir|dich|Du|Dein\w*)\b/;
    for (const e of blocking) {
      // force the blocking branch with a doc that fails every terminal-state test
      const b = e.blocksErasure?.([snap({
        dateOfExit: '', state: 'created', status: 'draft', documentStatus: 'in-progress',
        paymentDate: '', admins: [{ key: 'p1' }], partyPersonKeys: ['p1'],
      })], subject);
      expect(b, `${e.collection} did not block on an obviously open record`).toBeDefined();
      expect(b?.count, `${e.collection} reports no count`).toBe(1);
      expect(b?.detail.length, `${e.collection}: message too terse`).toBeGreaterThan(40);
      expect(b?.detail, `${e.collection}: message does not address the member`).toMatch(german);
      expect(b?.detail.endsWith('.'), `${e.collection}: message is not a finished sentence`).toBe(true);
      expect(b?.detail, `${e.collection}: message leaks English`).not.toMatch(/\b(the|your|please)\b/i);
    }
  });

  // The C1 amendment: a blocker names the tiers it blocks, and none of them may block
  // the consent tier — consent is withdrawable at any time, so no open invoice and no
  // running membership can make an avatar unerasable.
  it('scopes every blocker to the tiers it actually blocks, and never to T2', () => {
    const open = snap({
      dateOfExit: '', state: 'created', status: 'draft', documentStatus: 'in-progress',
      paymentDate: '', admins: [{ key: 'p1' }], partyPersonKeys: ['p1'],
    });
    for (const e of blocking) {
      const b = e.blocksErasure?.([open], subject);
      expect(b?.blocksTiers?.length, `${e.collection} does not say what it blocks`).toBeGreaterThan(0);
      expect(b?.blocksTiers, `${e.collection} blocks voluntary data`).not.toContain('T2');
    }
  });

  it('memberships blocks the contract tier only', () => {
    const b = entry('memberships').blocksErasure?.([snap({ dateOfExit: '' })], subject);
    expect(b?.blocksTiers).toEqual(['T1']);
  });

  it('contracts blocks the contract tier only, and only until the contract has ended', () => {
    const b = entry('contracts').blocksErasure;
    const party = { partyPersonKeys: ['p1'] };
    for (const state of ['draft', 'negotiating', 'active', 'noticeGiven']) {
      expect(b?.([snap({ ...party, state })], subject)?.code, state).toBe('activeContract');
    }
    expect(b?.([snap({ ...party, state: 'active' })], subject)?.blocksTiers).toEqual(['T1']);
    expect(b?.([snap({ ...party, state: 'ended' })], subject)).toBeUndefined();
    expect(b?.([snap({ ...party, state: 'draft', isArchived: true })], subject)).toBeUndefined();
  });

  // Being the internal `responsible` person is a staff function, not a contractual tie:
  // such a contract is found (and its responsible fields pseudonymised) but never blocks.
  it('contracts never blocks on a contract the subject is only responsible for', () => {
    const b = entry('contracts').blocksErasure;
    const responsibleOnly = snap({
      state: 'active', partyPersonKeys: ['p9'], responsible: { key: 'p1', modelType: 'person' },
    });
    expect(b?.([responsibleOnly], subject)).toBeUndefined();
    const both = snap({ state: 'active', partyPersonKeys: ['p9'] });
    const asParty = snap({ state: 'active', partyPersonKeys: ['p1'] });
    expect(b?.([both, asParty], subject)?.count).toBe(1);
  });

  it('memberships blocks only while the membership is running', () => {
    const b = entry('memberships').blocksErasure;
    expect(b?.([snap({ dateOfExit: '' })])?.code).toBe('activeMembership');
    expect(b?.([snap({ dateOfExit: '20250101' })])).toBeUndefined();
  });

  // C1 regression. The bug survived a fix round because both attempts picked status
  // literals the code never writes to an expense, so every filer blocked forever. The
  // old test could not catch that: it hardcoded the union and asserted only that SOME
  // literal clears. These assertions pin the states the code ACTUALLY writes.
  describe('expenses clears on the states the code actually writes', () => {
    const b = entry('expenses').blocksErasure;

    it('clears once booked — handleExpenseResult sets bookingKey', () => {
      expect(b?.([snap({ status: 'processing', bookingKey: 'BK-1' })])).toBeUndefined();
    });

    it('clears on a failed OCR, a dead end the member cannot resolve', () => {
      expect(b?.([snap({ status: 'processing', bookingKey: '', ocrError: 'unreadable' })])).toBeUndefined();
    });

    it('clears on the terminal states done and cancelled', () => {
      // done: reviewBooking approve / task completed; cancelled: reviewBooking reject
      expect(b?.([snap({ status: 'done', bookingKey: '' })])).toBeUndefined();
      expect(b?.([snap({ status: 'cancelled', bookingKey: '' })])).toBeUndefined();
    });

    it('blocks while the expense is still in flight', () => {
      // 'processing' is written on create and on redo
      expect(b?.([snap({ status: 'processing', bookingKey: '' })])?.code).toBe('openInvoice');
    });

    it('does NOT treat the retired states as terminal', () => {
      // posted/validated/error/pending-export were migrated away (2026-09-28); a stray one
      // must keep blocking rather than silently clear.
      expect(b?.([snap({ status: 'posted', bookingKey: '' })])?.code).toBe('openInvoice');
      expect(b?.([snap({ status: 'pending-export', bookingKey: '' })])?.code).toBe('openInvoice');
    });

    it('keys on bookingKey, the field redoOcr itself guards on', () => {
      expect(b?.([snap({ status: 'whatever', bookingKey: 'BK-1' })])).toBeUndefined();
    });

    it('a doc with no settlement signal is still open', () => {
      expect(b?.([snap({})])?.code).toBe('openInvoice');
    });
  });

  // C2 regression: same failure mode on esignList — a fully signed document blocked forever.
  it('esignList clears on a real terminal EsignDocumentStatus', () => {
    const ESIGN_STATUS = ['uploading', 'draft', 'in-progress', 'signed', 'withdrawn', 'rejected', 'error'] as const;
    const b = entry('esignList').blocksErasure;
    const clearing = ESIGN_STATUS.filter((s) => b?.([snap({ documentStatus: s })]) === undefined);
    expect(clearing.length, 'no EsignDocumentStatus can ever clear the esign blocker').toBeGreaterThan(0);
    expect(clearing, 'a signed document must not block erasure').toContain('signed');
    expect(b?.([snap({ documentStatus: 'in-progress' })])?.code).toBe('pendingSignature');
  });

  // member-fees.state is a preparation-workflow state that stops at 'uploaded';
  // nothing writes 'paid' back from Bexio. Gating erasure on it blocked every member
  // who was ever invoiced. The invoice it produced is the debt, and `invoices` gates
  // on paymentDate.
  it('member-fees never blocks erasure on its stale workflow state', () => {
    const b = entry('member-fees').blocksErasure;
    expect(b).toBeUndefined();
  });

  it('invoices clears once paid or cancelled', () => {
    const b = entry('invoices').blocksErasure;
    expect(b?.([snap({ paymentDate: '20260101', state: 'paid' })])).toBeUndefined();
    expect(b?.([snap({ paymentDate: '', state: 'cancelled' })])).toBeUndefined();
    expect(b?.([snap({ paymentDate: '', state: 'created' })])?.code).toBe('openInvoice');
  });

  // I7 regression: blocksErasure sees the post-`matches` set, so a group with a second
  // admin must not block. Handed the raw scan, an admin-less group would block everybody.
  it('groups blocks only when the subject is the last admin', () => {
    const b = entry('groups').blocksErasure;
    expect(b?.([snap({ admins: [{ key: 'p1' }, { key: 'p2' }] })])).toBeUndefined();
    expect(b?.([snap({ admins: [{ key: 'p1' }] })])?.code).toBe('soleAdmin');
  });
});

describe('SUBJECT_DATA_MAP — matches() post-filters', () => {
  const ctx = { uid: 'u1', personKey: 'p1', parentKey: 'person.p1', tenantId: 't1', email: 'a@b.ch' };
  const other = { ...ctx, uid: 'u9', personKey: 'p9', parentKey: 'person.p9', email: 'z@b.ch' };

  it('groups matches an admin entry and nothing else', () => {
    const m = entry('groups').matches;
    expect(m?.(snap({ admins: [{ key: 'p1', modelType: 'person' }] }), ctx)).toBe(true);
    expect(m?.(snap({ admins: [{ key: 'p1', modelType: 'person' }] }), other)).toBe(false);
    expect(m?.(snap({}), ctx)).toBe(false);
  });

  it('treats a missing modelType as person', () => {
    // hand-built section configs and older documents omit it; requiring it would
    // silently exclude them from both export and erasure
    expect(entry('trips').matches?.(snap({ participants: [{ key: 'p1' }] }), ctx)).toBe(true);
  });

  // I11 regression: sections was filed as an unsolvable gap; for the people section the
  // path is fixed at properties.persons.
  it('sections matches a people section listing the member', () => {
    const m = entry('sections').matches;
    expect(m?.(snap({ type: 'people', properties: { persons: [{ key: 'p1' }] } }), ctx)).toBe(true);
    expect(m?.(snap({ type: 'people', properties: { persons: [{ key: 'p9' }] } }), ctx)).toBe(false);
    expect(m?.(snap({ type: 'article', properties: {} }), ctx)).toBe(false);
  });

  it('calevents matches both the responsible person and an attendee', () => {
    const m = entry('calevents').matches;
    expect(m?.(snap({ responsiblePersons: [{ key: 'p1' }] }), ctx)).toBe(true);
    expect(m?.(snap({ attendees: [{ person: { key: 'p1' } }] }), ctx)).toBe(true);
    expect(m?.(snap({ attendees: [{ person: { key: 'p9' } }] }), ctx)).toBe(false);
  });

  // spec 1.180: the grantee who signed somebody else up under a Vollmacht
  it('calevents matches the grantee stamped as actedByKey on somebody else\'s attendee entry', () => {
    const m = entry('calevents').matches;
    expect(m?.(snap({ attendees: [{ person: { key: 'p2' }, actedByKey: 'p1' }] }), ctx)).toBe(true);
    expect(m?.(snap({ attendees: [{ person: { key: 'p2' }, actedByKey: 'p9' }] }), ctx)).toBe(false);
    expect(m?.(snap({ attendees: [{ person: { key: 'p2' }, actedByKey: '' }] }), { ...ctx, personKey: '' })).toBe(false);
  });

  // spec 1.132 §13: attendance is a map keyed by personKey — a person only there must be found
  it('calevents matches a person who appears only in attendance or as its confirmer', () => {
    const m = entry('calevents').matches;
    expect(m?.(snap({ attendance: { p1: { person: { key: 'p1' }, presence: 'present' } } }), ctx)).toBe(true);
    expect(m?.(snap({ attendance: { legacy: { person: { key: 'p1' } } } }), ctx)).toBe(true);
    expect(m?.(snap({ attendance: { p9: { person: { key: 'p9' } } } }), ctx)).toBe(false);
    expect(m?.(snap({ attendance: {} }), ctx)).toBe(false);
    // the writer of somebody else's entry (AttendanceEntry.by)
    expect(m?.(snap({ attendance: { p2: { person: { key: 'p2' }, by: 'p1' } } }), ctx)).toBe(true);
    expect(m?.(snap({ attendance: { p2: { person: { key: 'p2' }, by: 'p9' } } }), ctx)).toBe(false);
    expect(m?.(snap({ attendanceConfirmedBy: { key: 'p1' } }), ctx)).toBe(true);
    expect(m?.(snap({ attendanceConfirmedBy: { key: 'p9' } }), ctx)).toBe(false);
    // an empty ctx.personKey must not sweep up every event
    expect(m?.(snap({ attendance: { '': { person: { key: '' } } } }), { ...ctx, personKey: '' })).toBe(false);
  });

  it('courses matches a trainer or a responsible person, scans the tenant and keeps the course', () => {
    const e = entry('courses');
    expect(e.matches?.(snap({ trainers: [{ key: 'p1' }] }), ctx)).toBe(true);
    expect(e.matches?.(snap({ responsiblePersons: [{ key: 'p1' }] }), ctx)).toBe(true);
    expect(e.matches?.(snap({ trainers: [{ key: 'p9' }], responsiblePersons: [{ key: 'p8' }] }), ctx)).toBe(false);
    // the person who froze the course
    expect(e.matches?.(snap({ lockedBy: { key: 'p1' } }), ctx)).toBe(true);
    expect(e.matches?.(snap({ lockedBy: { key: 'p9' } }), ctx)).toBe(false);
    // the mirrors alone never identify: they lag until the trigger has run
    expect(e.matches?.(snap({ trainerKeys: ['p1'], responsibleKeys: ['p1'] }), ctx)).toBe(false);
    // legacy doc without the arrays
    expect(e.matches?.(snap({}), ctx)).toBe(false);
    expect(e.tenantScope).toBe('inQuery');
    expect(e.onErasure).toBe('anonymize');
    expect(e.anonymizeFields).toEqual(expect.arrayContaining(['trainers', 'responsiblePersons', 'trainerKeys', 'responsibleKeys']));
  });

  it('courses/finance matches a person only in eligible[] or requestedBy, never exports verbatim', () => {
    const e = entry('courses/finance');
    expect(e.matches?.(snap({ eligible: [{ person: { key: 'p1' }, rate: { amount: 500 } }] }), ctx)).toBe(true);
    expect(e.matches?.(snap({ eligible: [{ person: { key: 'p9' } }] }), ctx)).toBe(false);
    expect(e.matches?.(snap({ eligible: [], requestedBy: { key: 'p1' } }), ctx)).toBe(true);
    expect(e.matches?.(snap({}), ctx)).toBe(false);
    // the document lists everybody's rate: the subject's own pay is exported through bookings
    expect(e.onExport).toBe('none');
    expect(e.dataClass).toBe('financial');
    expect(e.tier).toBe('T3');
    expect(e.onErasure).toBe('anonymize');
    expect(e.retention.months).toBe(120);
  });

  it('persons keeps externalIds (J+S number) in the full export and deletes it with the document', () => {
    const e = entry('persons');
    expect(e.onExport).toBe('full');
    expect(e.onErasure).toBe('delete');
  });

  // I8 regression: an anonymously submitted application still has an empty personKey.
  it('applications matches by e-mail when personKey is still empty', () => {
    const m = entry('applications').matches;
    const pending = snap({ personKey: '', email: 'A@B.ch' });
    expect(m?.(pending, ctx)).toBe(true);
    expect(m?.(pending, other)).toBe(false);
    // an empty ctx.personKey must not sweep up every unconverted application
    expect(m?.(pending, { ...ctx, personKey: '', email: 'z@b.ch' })).toBe(false);
  });

  // I10 regression: a member who only SIGNED someone else's document.
  it('esignList matches both the owner and a signee', () => {
    const m = entry('esignList').matches;
    expect(m?.(snap({ ownerUserId: 'u1', signees: [] }), ctx)).toBe(true);
    expect(m?.(snap({ ownerUserId: 'u9', signees: [{ email: 'A@B.ch' }] }), ctx)).toBe(true);
    expect(m?.(snap({ ownerUserId: 'u9', signees: [{ email: 'x@y.ch' }] }), ctx)).toBe(false);
  });

  // I9 regression: logAuth writes author.key = '' and puts the e-mail into payload.
  it('activities matches both the authored events and the login events', () => {
    const m = entry('activities').matches;
    expect(m?.(snap({ author: { key: 'p1' }, scope: 'person' }), ctx)).toBe(true);
    expect(m?.(snap({ author: { key: '' }, scope: 'auth', payload: 'login A@B.ch ok' }), ctx)).toBe(true);
    expect(m?.(snap({ author: { key: '' }, scope: 'auth', payload: 'login z@b.ch ok' }), ctx)).toBe(false);
    // an empty e-mail must not make every auth record match
    expect(m?.(
      snap({ author: { key: '' }, scope: 'auth', payload: 'login x@y.ch' }),
      { ...ctx, personKey: '', email: '' },
    )).toBe(false);
  });

  // Final review 1.192 I1: the phase-1 address log wrote `<addressOkey>: email/<value>` for a prospect address.
  it('activities matches an address log row by the e-mail in its payload, anchored', () => {
    const m = entry('activities').matches;
    const subject = { ...ctx, personKey: '', email: 'anna@x.ch' };
    const address = (payload: string) => snap({ author: { key: 'ADMIN' }, scope: 'address', payload });
    expect(m?.(address('A1: email/anna@x.ch'), subject)).toBe(true);
    expect(m?.(address('A1: email = Anna@X.ch'), subject)).toBe(true);
    expect(m?.(address('A1: email/johanna@x.ch'), subject)).toBe(false);
    expect(m?.(address('A1: phone/+41 79 000 00 00'), subject)).toBe(false);
    // only the address scope: a free-text row of another scope naming the e-mail is not the subject's
    expect(m?.(snap({ author: { key: 'ADMIN' }, scope: 'person', payload: 'A1: anna@x.ch' }), subject)).toBe(false);
  });

  // N1 regression: `payload.includes(email)` made johans@ match a request for hans@.
  // This row exports in full and then deletes, so a collision hands one member's login
  // history to another and erases it.
  describe('activities e-mail matching is anchored, not a substring test', () => {
    const m = entry('activities').matches;
    const hans = { ...ctx, personKey: '', email: 'hans@scs.ch' };
    const auth = (payload: string) => snap({ author: { key: '' }, scope: 'auth', payload });

    it('does not let a longer local part collide', () => {
      expect(m?.(auth('johans@scs.ch: SUCCESS'), hans)).toBe(false);
      expect(m?.(auth('hansueli@scs.ch: SUCCESS'), hans)).toBe(false);
      expect(m?.(auth('hans@scs.church: SUCCESS'), hans)).toBe(false);
    });

    it('still matches every real payload format', () => {
      // auth.service.ts:68,72 — e-mail as prefix
      expect(m?.(auth('hans@scs.ch: SUCCESS'), hans)).toBe(true);
      expect(m?.(auth('Hans@SCS.ch: ERROR: FirebaseError(auth/wrong-password)'), hans)).toBe(true);
      // logout.page.ts:32 / menu.store.ts:278 — e-mail as suffix
      expect(m?.(auth('on url: hans@scs.ch'), hans)).toBe(true);
      expect(m?.(auth('on menu: hans@scs.ch'), hans)).toBe(true);
    });

    it('ignores the token-free payloads', () => {
      // auth.service.ts:83,86 — LoginWithToken carries no e-mail at all
      expect(m?.(auth('LoginWithToken: SUCCESS'), hans)).toBe(false);
    });
  });
});

// ────────────────────────────────────────────────────────────────────────────────────
// resolveDocs — the only supported access path.
//
// `matches` is load-bearing on 8 rows; a consumer calling `entry.find(ctx).get()`
// directly compiles fine and returns other members' documents. These tests pin the
// pipeline order and the filtering so that the safe path stays the easy path.
// ────────────────────────────────────────────────────────────────────────────────────
describe('resolveDocs', () => {
  const ctx: SubjectCtx = { uid: 'u1', personKey: 'p1', parentKey: 'person.p1', tenantId: 't1', email: 'a@b.ch' };

  /** A QueryDocumentSnapshot stand-in that also carries a fake parent path. */
  function qdoc(id: string, data: Record<string, unknown>, grandparentId?: string): QueryDocumentSnapshot {
    return {
      id,
      ref: { parent: { parent: grandparentId ? { id: grandparentId } : null } },
      get: (path: string) => path.split('.')
        .reduce<unknown>((acc, k) => (acc == null ? undefined : (acc as Record<string, unknown>)[k]), data),
    } as unknown as QueryDocumentSnapshot;
  }

  function fakeEntry(over: Partial<SubjectDataEntry>, docs: QueryDocumentSnapshot[]): SubjectDataEntry {
    return {
      collection: 'fake',
      dataClass: 'log',
      find: () => ({ get: async () => ({ docs }) }) as unknown as Query,
      tenantScope: 'tenantsArray',
      onExport: 'none',
      onErasure: 'delete',
      retention: { months: 12, legalBasis: 'test' },
      ...over,
    };
  }

  it('drops documents of another tenant when the row scopes by tenants[]', async () => {
    const docs = [qdoc('a', { tenants: ['t1'] }), qdoc('b', { tenants: ['t2'] }), qdoc('c', {})];
    const got = await resolveDocs(fakeEntry({}, docs), ctx);
    expect(got.map((d) => d.id)).toEqual(['a']);
  });

  it('keeps everything when the query already pins the tenant', async () => {
    const docs = [qdoc('a', {}), qdoc('b', { tenants: ['t2'] })];
    const got = await resolveDocs(fakeEntry({ tenantScope: 'inQuery' }, docs), ctx);
    expect(got.map((d) => d.id)).toEqual(['a', 'b']);
  });

  it('reads the tenant off the document path for docPath rows', async () => {
    // esignAudit/{tenantId}/deletions/{esignId}
    const docs = [qdoc('a', {}, 't1'), qdoc('b', {}, 't2'), qdoc('c', {})];
    const got = await resolveDocs(fakeEntry({ tenantScope: 'docPath' }, docs), ctx);
    expect(got.map((d) => d.id)).toEqual(['a']);
  });

  it('applies matches after the tenant filter, never instead of it', async () => {
    const docs = [
      qdoc('right', { tenants: ['t1'], owner: 'p1' }),
      qdoc('wrongTenant', { tenants: ['t2'], owner: 'p1' }),
      qdoc('wrongSubject', { tenants: ['t1'], owner: 'p9' }),
    ];
    const entryWithMatches = fakeEntry({ matches: (d, c) => d.get('owner') === c.personKey }, docs);
    const got = await resolveDocs(entryWithMatches, ctx);
    expect(got.map((d) => d.id)).toEqual(['right']);
  });

  it('passes everything through when a row has no matches', async () => {
    const docs = [qdoc('a', { tenants: ['t1'] }), qdoc('b', { tenants: ['t1'] })];
    const got = await resolveDocs(fakeEntry({}, docs), ctx);
    expect(got).toHaveLength(2);
  });

  it('covers every TenantScope variant in inTenant', async () => {
    const scopes = new Set(SUBJECT_DATA_MAP.map((e) => e.tenantScope));
    for (const scope of scopes) {
      const e = fakeEntry({ tenantScope: scope }, []);
      expect(() => inTenant(e, qdoc('x', { tenants: ['t1'] }, 't1'), ctx), `${scope} not handled`).not.toThrow();
    }
    // the dead 'tenantIdField' variant was removed; nothing may reintroduce it silently
    expect([...scopes].sort()).toEqual(['docPath', 'inQuery', 'none', 'tenantsArray']);
  });

  // A `matches` that accepts everything silently disables the post-filter on a row whose
  // find() deliberately over-fetches — the export then hands over other members' records
  // and the executor anonymises or deletes them. An empty document belongs to nobody, so
  // no row may claim it.
  it('has no row whose matches accepts a document belonging to nobody', () => {
    const scanning = SUBJECT_DATA_MAP.filter((e) => e.matches);
    expect(scanning.length).toBeGreaterThanOrEqual(8);
    const stranger: SubjectCtx = {
      uid: 'no-such-uid', personKey: 'no-such-person', parentKey: 'person.no-such-person',
      tenantId: 'no-such-tenant', email: 'nobody@example.invalid',
    };
    for (const e of scanning) {
      expect(e.matches?.(qdoc('empty', {}), stranger), `${e.collection} matches an empty doc`).toBe(false);
      expect(e.matches?.(qdoc('other', {
        admins: [{ key: 'someone-else' }], participants: [{ key: 'someone-else' }],
        subjects: [{ key: 'someone-else' }], responsiblePersons: [{ key: 'someone-else' }],
        properties: { persons: [{ key: 'someone-else' }] },
        personKey: 'someone-else', email: 'someone.else@scs.ch', ownerUserId: 'someone-else',
        author: { key: 'someone-else' }, scope: 'auth', payload: 'someone.else@scs.ch: SUCCESS',
      }), stranger), `${e.collection} matches another member's doc`).toBe(false);
    }
  });
});

describe('subject-data-map — collection names are constants, not literals', () => {
  // A renamed collection must not silently drop out of erasure coverage. Every `collection`
  // value in the map has to be a string some `*Collection` constant also exports, so a rename
  // that misses this file fails here instead of in production.
  const exportedCollections = new Set(
    Object.entries(models)
      .filter(([name, value]) => name.endsWith('Collection') && typeof value === 'string')
      .map(([, value]) => value as string),
  );

  // Collections addressed by literal because no `*Collection` constant models them. Each entry
  // needs a reason: this list is deliberate friction, so that a MODEL collection can never be
  // renamed out of erasure coverage by quietly appending to it.
  const NON_MODEL_COLLECTIONS = new Set([
    'users/fcmTokens', // subcollection path, not a top-level collection
    'stats_members', // derived stats, written by a scheduled function, no model
    'trainer-invoices/rejectedBy', // second row on the trainer-invoices collection: the rejector
    'courses/finance', // courses/{key}/finance/settings, the compensation settings subdocument (CourseFinanceModel)
    'trips/tracker', // the tracker-type half of TripCollection, keyed by track.personKey (own row, other fate)
    'websites/publishes', // websites/{siteId}/publishes, the publish log subcollection (no model, Admin SDK only)
    'carddavTokens', // contacts mirror app passwords (spec 1.159), Admin SDK only, no model class
    'contactsDavBooks/cards', // contactsDavBooks/{tenantId}/cards/{uid}, the rendered CardDAV book (spec 1.159), no model class
    'uhu-requests/contact', // uhu-requests/{id}/private/contact (UhuRequestContact), a sub-document of a request
    'uhu-requests/helper', // second row on the uhu-requests collection: the subject as the request's helper
    'uhu-library/ratings', // uhu-ratings + uhu-rating-queue of the subject's own library entries, reached through them
    'emailEvents', // Mailtrap webhook rows (spec 1.142), Admin SDK only; the type lives in functions, not shared-models
    'mailings', // Versand docs (spec 1.145); the type MailingDoc lives in functions, not shared-models
    'newsletterSignups', // pending double-opt-in sign-ups (spec 1.169), Admin SDK only; its type lives in functions, not shared-models
    'vaults/shares', // vaults/{vaultKey}/shares/{personKey}, the subject's key to an office vault (spec 1.196); VaultShareSubcollection
    'vaultBackupKeys/trusteeShares', // vaultBackupKeys/{tenantId}/trusteeShares/{personKey} (spec 1.196); TrusteeShareSubcollection
  ]);

  it('every entry resolves to an exported collection constant', () => {
    const unknown = SUBJECT_DATA_MAP
      .map(entry => entry.collection)
      .filter(collection => !exportedCollections.has(collection))
      .filter(collection => !NON_MODEL_COLLECTIONS.has(collection));
    expect(unknown).toEqual([]);
  });
});
