import type { AddressModel } from '@okr/shared-models';

import { addressIdentity, collectedTenants } from './address-identity.util';

export interface MergeRow {
  readonly okey: string;
  readonly createTimeMs: number;
  readonly address: Partial<AddressModel>;
}

export interface AddressMergeGroup {
  readonly identity: string;
  readonly survivorKey: string;
  readonly loserKeys: string[];
  readonly patch: Pick<AddressModel, 'tenants' | 'collectedBy' | 'isFavorite' | 'isValidated' | 'isCc' | 'addressUsage' | 'addressUsageLabel' | 'addressChannelLabel' | 'tags' | 'notes'>;
}

export interface AddressMergePlan {
  readonly groups: AddressMergeGroup[];
  readonly skippedForNotes: string[];
}

function byAge(a: MergeRow, b: MergeRow): number {
  return a.createTimeMs - b.createTimeMs || (a.okey < b.okey ? -1 : a.okey > b.okey ? 1 : 0);
}

const rowTenants = (r: MergeRow): string[] => r.address.tenants ?? [];
const rowCollected = (r: MergeRow): string[] => collectedTenants({ tenants: rowTenants(r), collectedBy: r.address.collectedBy });
const sortedUnion = (lists: string[][]): string[] => [...new Set(lists.flat())].sort();

function firstNonEmpty(sorted: MergeRow[], pick: (a: Partial<AddressModel>) => string | undefined): string {
  for (const r of sorted) {
    const v = pick(r.address);
    if (v && v.trim() !== '') return v;
  }
  return '';
}

function unionTags(sorted: MergeRow[]): string {
  const seen = new Set<string>();
  for (const r of sorted) {
    for (const t of (r.address.tags ?? '').split(',')) {
      const tag = t.trim();
      if (tag) seen.add(tag);
    }
  }
  return [...seen].join(',');
}

function buildGroup(identity: string, rows: MergeRow[]): AddressMergeGroup {
  const sorted = [...rows].sort(byAge);
  const [survivor, ...losers] = sorted;
  return {
    identity,
    survivorKey: survivor.okey,
    loserKeys: losers.map((l) => l.okey),
    patch: {
      tenants: sortedUnion(sorted.map(rowTenants)),
      collectedBy: sortedUnion(sorted.map(rowCollected)),
      isFavorite: sorted.some((r) => r.address.isFavorite === true),
      isValidated: sorted.some((r) => r.address.isValidated === true),
      isCc: sorted.some((r) => r.address.isCc === true),
      addressUsage: firstNonEmpty(sorted, (a) => a.addressUsage),
      addressUsageLabel: firstNonEmpty(sorted, (a) => a.addressUsageLabel),
      addressChannelLabel: firstNonEmpty(sorted, (a) => a.addressChannelLabel),
      tags: unionTags(sorted),
      notes: firstNonEmpty(sorted, (a) => a.notes),
    },
  };
}

/**
 * Plans which duplicate address rows of one parent collapse onto one survivor (spec 1.193 §5.2).
 * Pure and order-independent. Archived rows and rows without an identity are ignored; postal rows
 * only with `includePostal`. In a candidate group where any row has notes, only rows with an
 * identical tenant set merge (D-AD-5), and never when they carry two different notes (nothing is dropped); rows left out are listed in `skippedForNotes`.
 */
export function planAddressMerge(rows: readonly MergeRow[], options: { includePostal?: boolean } = {}): AddressMergePlan {
  const candidates = new Map<string, { identity: string; rows: MergeRow[] }>();
  for (const r of rows) {
    if (r.address.isArchived === true) continue;
    const identity = addressIdentity(r.address);
    if (!identity || !r.address.parentKey) continue;
    if (r.address.addressChannel === 'postal' && !options.includePostal) continue;
    const key = `${r.address.parentKey ?? ''}\u0000${identity}`;
    const entry = candidates.get(key) ?? { identity, rows: [] };
    entry.rows.push(r);
    candidates.set(key, entry);
  }

  const groups: AddressMergeGroup[] = [];
  const skipped: string[] = [];
  for (const { identity, rows: members } of candidates.values()) {
    if (members.length < 2) continue;
    const hasNotes = members.some((m) => (m.address.notes ?? '').trim() !== '');
    if (!hasNotes) {
      groups.push(buildGroup(identity, members));
      continue;
    }
    const partitions = new Map<string, MergeRow[]>();
    for (const m of members) {
      const k = JSON.stringify([...new Set(rowTenants(m))].sort());
      partitions.set(k, [...(partitions.get(k) ?? []), m]);
    }
    for (const part of partitions.values()) {
      const distinctNotes = new Set(part.map((m) => (m.address.notes ?? '').trim()).filter((n) => n !== ''));
      if (part.length >= 2 && distinctNotes.size < 2) groups.push(buildGroup(identity, part));
      else skipped.push(...part.map((m) => m.okey));
    }
  }

  groups.sort((a, b) => (a.survivorKey < b.survivorKey ? -1 : a.survivorKey > b.survivorKey ? 1 : 0));
  skipped.sort();
  return { groups, skippedForNotes: skipped };
}
