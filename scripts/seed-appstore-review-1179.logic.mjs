/**
 * Pure planning for scripts/seed-appstore-review-1179.mjs (TOC 1.179, App Store review of the Kring portal).
 * No Firestore access here. All names and events are invented.
 */
export const SEED_BATCH = 'appstore-review-1179';
export const TENANTS = ['okr', 'kring'];
/** AI entry points a plain member can reach: receipt reading (expense) and the translator (instruments). Decision E4. */
export const AI_BLOCKS = ['expense', 'instruments'];

const PEOPLE = [
  { id: 'appreview', firstName: 'App', lastName: 'Review', gender: 'male' },
  { id: 'demoleitung', firstName: 'Lea', lastName: 'Musterfrau', gender: 'female' },
];
const EVENTS = [
  { name: 'Monatstreffen', startTime: '19:00', durationMinutes: 90, description: 'Austausch und Planung der nächsten Wochen.' },
  { name: 'Gemeinsamer Ausflug', startTime: '09:30', durationMinutes: 360, description: 'Wanderung mit Picknick. Bei Regen verschieben wir.' },
  { name: 'Einführungsabend', startTime: '18:30', durationMinutes: 60, description: 'Wir zeigen neuen Mitgliedern die App.' },
];
const EVENT_COUNT = 12;
const EVENT_STEP_DAYS = 14;

export function parseArgs(argv) {
  const args = argv.filter((a) => a !== '--');
  const unknown = args.filter((a) => a !== '--apply' && !/^--tenant=/.test(a));
  if (unknown.length) return { error: `Unknown argument: ${unknown.join(' ')}` };
  const wanted = args.filter((a) => a.startsWith('--tenant=')).map((a) => a.slice('--tenant='.length));
  const bad = wanted.filter((t) => !TENANTS.includes(t));
  if (bad.length) return { error: `Only the demo tenants ${TENANTS.join(' and ')} are allowed, not: ${bad.join(' ')}` };
  return { apply: args.includes('--apply'), tenants: wanted.length ? [...new Set(wanted)] : [...TENANTS] };
}

/** yyyyMMdd, `days` after `today` (also yyyyMMdd). */
export function addDays(today, days) {
  const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(4, 6)) - 1, Number(today.slice(6, 8)) + days));
  return d.toISOString().slice(0, 10).replaceAll('-', '');
}

const personKey = (tenant, p) => `${tenant}_${p.id}`;
const avatar = (tenant, p) => ({
  key: personKey(tenant, p), name1: p.firstName, name2: p.lastName, modelType: 'person', type: p.gender, subType: '', label: `${p.firstName} ${p.lastName}`,
});

/** Every document the tenant needs, in write order: the group must exist before its memberships (they open the chat room). */
export function buildDocs(tenant, today) {
  if (!TENANTS.includes(tenant)) throw new Error(`not a demo tenant: ${tenant}`);
  const base = { tenants: [tenant], isArchived: false, tags: '', seedBatch: SEED_BATCH };
  const groupKey = `${tenant}_demogruppe`;
  const groupName = 'Demogruppe';
  const [review, lead] = PEOPLE;
  const docs = [];

  for (const p of PEOPLE) {
    docs.push({ path: `persons/${personKey(tenant, p)}`, data: {
      ...base, index: `n:${p.lastName} fn:${p.firstName}`, notes: '', firstName: p.firstName, lastName: p.lastName, gender: p.gender,
      isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
    } });
  }
  docs.push({ path: `calendars/${groupKey}`, data: {
    ...base, name: groupName, title: groupName, index: `n:${groupName}`, description: '', owner: `group.${groupKey}`, isPublic: false,
  } });
  docs.push({ path: `groups/${groupKey}`, data: {
    ...base, name: groupName, kind: 'group', index: `n:${groupName} k:${groupKey}`, notes: '', icon: 'group',
    hasContent: false, hasChat: true, hasCalendar: true, hasTasks: false, hasFiles: false, filesFolder: '', hasMembers: true,
    matrixRoomId: '', admins: [avatar(tenant, lead)], adminKeys: [personKey(tenant, lead)], memberKeys: [],
    parentKey: '', parentName: '', parentModelType: 'org', visibility: '', notifyType: 'memberOnly', chatMode: 'shared', postPolicy: 'all',
  } });
  for (const p of PEOPLE) {
    const key = personKey(tenant, p);
    docs.push({ path: `memberships/${groupKey}_${p.id}`, data: {
      ...base, index: `mn:${p.firstName} ${p.lastName} mk:${key} ok:${groupKey} on:${groupName}`, notes: '',
      memberKey: key, memberName1: p.firstName, memberName2: p.lastName, memberModelType: 'person', memberType: p.gender,
      memberNickName: '', memberAbbreviation: '', memberBirthYear: '', memberIsDeceased: false, memberDeathYear: '', memberZipCode: '',
      memberBexioId: '', memberId: '', orgKey: groupKey, orgName: groupName, orgModelType: 'group',
      dateOfEntry: today, dateOfExit: '99991231', category: 'active', state: 'active', orgFunction: '', order: 1,
      relLog: `${today}:A`, relIsLast: true, rebate: 0, rebateReason: 'none',
    } });
  }
  for (let i = 0; i < EVENT_COUNT; i++) {
    const e = EVENTS[i % EVENTS.length];
    const startDate = addDays(today, 7 + i * EVENT_STEP_DAYS);
    docs.push({ path: `calevents/${groupKey}_ev${String(i + 1).padStart(2, '0')}`, data: {
      ...base, name: e.name, index: `d:${startDate} n:${e.name} p:${lead.lastName} l: c:${groupKey}`, description: e.description, type: 'training',
      startDate, startTime: e.startTime, fullDay: false, durationMinutes: e.durationMinutes, endDate: '', periodicity: 'once',
      repeatUntilDate: '', seriesId: '', locations: [], calendars: [groupKey], url: '', urlLabel: '',
      responsiblePersons: [avatar(tenant, lead)], attendees: [], state: 'definitive', cancelMessage: '', columnLabel: '', pollMultiSelect: false,
    } });
  }
  docs.push({ path: `tasks/${groupKey}_task01`, data: {
    ...base, name: 'Getränke für das Monatstreffen besorgen', notes: '',
    index: `n:Getränke für das Monatstreffen besorgen an:${lead.firstName} ${lead.lastName} ak:${personKey(tenant, lead)} asn:${review.firstName} ${review.lastName} ask:${personKey(tenant, review)}`,
    author: avatar(tenant, lead), assignee: avatar(tenant, review), state: 'initial', dueDate: addDays(today, 21), completionDate: '',
    priority: 'medium', importance: 'medium', calendars: [], shareKey: '', rank: '', parentKey: '', relatedModelType: '', relatedKey: '',
    linkModelType: '', linkKey: '', links: [],
  } });
  return docs;
}

/** Missing → create. Ours with a date in the past → move the date. Foreign document under our id → warn, never touched. */
export function planDoc(doc, existing, today) {
  if (!existing) return { ...doc, action: 'create' };
  if (existing.seedBatch !== SEED_BATCH) return { path: doc.path, action: 'warn', reason: 'exists and is not from this seed' };
  const field = doc.path.startsWith('calevents/') ? 'startDate' : doc.path.startsWith('tasks/') ? 'dueDate' : '';
  if (field && existing[field] < today) {
    const patch = { [field]: doc.data[field] };
    if (field === 'startDate') patch.index = doc.data.index;
    return { path: doc.path, action: 'update', patch, reason: `${field} ${existing[field]} is past` };
  }
  return { path: doc.path, action: 'skip', reason: 'exists' };
}

/** Decisions E2, E3, E4. Returns only what differs. */
export function planConfig(tenant, config) {
  if (!config) return { path: `app-config/${tenant}`, action: 'warn', reason: 'missing' };
  const set = {};
  if (config.listedInPortal !== true) set.listedInPortal = true;
  if (config.accountDeletion !== 'request') set.accountDeletion = 'request';
  const removeBlocks = AI_BLOCKS.filter((b) => (config.enabledFeatures ?? []).includes(b));
  const nothing = Object.keys(set).length === 0 && removeBlocks.length === 0;
  return { path: `app-config/${tenant}`, action: nothing ? 'skip' : 'config', set, removeBlocks, reason: nothing ? 'already set' : '' };
}
