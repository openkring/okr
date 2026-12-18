// The texts of the forensic report (spec 1.228 §6.3): README.md, summary.md, activity.csv and manifest.sha256. Pure.
// Values from stored data (login names, user agents) may come from an attacker: they are quoted in the Markdown files
// and defused in the CSV.
import { createHash } from 'node:crypto';
import {
  ACTIVITY_RULE_IDS, ACTIVITY_RULE_SCORES, BURST_RULE_IDS, BURST_RULE_SCORES, DENIAL_RULE_IDS, DENIAL_RULE_SCORES, HEALTH_RULE_IDS, HEALTH_RULE_SCORE,
  INFRA_RULE_IDS, INFRA_RULE_SCORES, RANSOMWARE_RULE_IDS, RANSOMWARE_RULE_SCORES, SESSION_RULE_IDS, SESSION_RULE_SCORES, TRIGGER_RULE_IDS, TRIGGER_RULE_SCORES,
} from '@okr/security-event-util';
import type { SecurityActivityModel, SecurityEventModel } from '@okr/shared-models';
import type { HistoryCheck, HistoryRead } from './history';
import type { LogSearchResult } from './platform-logs';
import { pushBodyOf } from './operator-push';
import { zurichStoreDateTimeToIso } from './session-signals';

export type EventRow = SecurityEventModel;
export interface EventHistory extends HistoryRead { eventKey: string }

/** What the texts need of an activity; its whole row is in activity.json. */
export interface ActivityInfo {
  okey: string;
  at: string;
  uid: string;
  ip: string;
  loginName: string;
  impersonatedBy: string;
  traceId: string;
  details: { principal: string };
  hold: boolean;
}

/** How far the activities of one user or network were read. They are read from the newest to the oldest. */
export interface SubjectState {
  field: 'uid' | 'ip';
  id: string;
  /** all: the whole window; since: without a gap after `since`; none: not read */
  read: 'all' | 'since' | 'none';
  since?: string;
}

export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/*-------------------------------- rules --------------------------------*/

const scoresOf = <R extends string>(ids: readonly R[], scores: Readonly<Record<R, number>>): [string, number][] => ids.map((id) => [id, scores[id]]);
const RULES: readonly [string, number][] = [
  ...scoresOf(SESSION_RULE_IDS, SESSION_RULE_SCORES), ...scoresOf(BURST_RULE_IDS, BURST_RULE_SCORES), ...scoresOf(ACTIVITY_RULE_IDS, ACTIVITY_RULE_SCORES),
  ...scoresOf(TRIGGER_RULE_IDS, TRIGGER_RULE_SCORES), ...scoresOf(DENIAL_RULE_IDS, DENIAL_RULE_SCORES), ...scoresOf(RANSOMWARE_RULE_IDS, RANSOMWARE_RULE_SCORES),
  ...scoresOf(INFRA_RULE_IDS, INFRA_RULE_SCORES), ...HEALTH_RULE_IDS.map((id): [string, number] => [id, HEALTH_RULE_SCORE]),
];
/** No version is kept by hand: the hash changes with every rule and every score. */
export const RULE_CATALOGUE_VERSION = sha256(JSON.stringify(RULES)).slice(0, 16);

/*-------------------------------- CSV --------------------------------*/

const CSV_FIELDS = [
  'okey', 'at', 'type', 'uid', 'personKey', 'loginName', 'authMethod', 'impersonatedBy', 'sessionKey', 'authTime', 'ip', 'country', 'asn', 'asnOrg',
  'userAgent', 'appVersion', 'functionName', 'traceId', 'target', 'before', 'after', 'details', 'hold', 'tenants', 'isArchived',
] as const satisfies readonly (keyof SecurityActivityModel)[];

/** A spreadsheet runs a cell as a formula that begins with one of these characters, for some after a line break. */
function csvCell(value: unknown): string {
  const raw = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const text = /^[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return `"${text.replace(/"/g, '""')}"`;
}

const csvLine = (cells: readonly unknown[]): string => `${cells.map(csvCell).join(',')}\r\n`;
export const CSV_HEADER = csvLine(CSV_FIELDS);
export const csvRow = (row: SecurityActivityModel): string => csvLine(CSV_FIELDS.map((f) => row[f]));

/** The encoded rows as a JSON array, one per line: readable, and no text or object of the whole list is ever made. */
export function jsonArray(rows: readonly Buffer[]): Buffer {
  if (!rows.length) return Buffer.from('[]');
  const comma = Buffer.from(',\n');
  return Buffer.concat([Buffer.from('[\n'), ...rows.flatMap((r, i) => (i ? [comma, r] : [r])), Buffer.from('\n]')]);
}

/** The format of `shasum -a 256 -c manifest.sha256`. */
export const manifestOf = (files: ReadonlyMap<string, Buffer>): string => [...files].map(([name, data]) => `${sha256(data)}  ${name}\n`).join('');

/*-------------------------------- Markdown --------------------------------*/

/** A stored value as inline code on one line: nothing in it is read as Markdown. */
const code = (v: unknown): string => {
  const text = String(v ?? '').replace(/[\p{Cc}\s]+/gu, ' ').replace(/`/g, "'").trim().slice(0, 300);
  return text ? `\`${text}\`` : '–';
};
const codes = (vs: readonly string[]): string => (vs.length ? vs.map(code).join(', ') : '–');

export interface ReadmeInput {
  eventKeys: readonly string[];
  operator: string;
  generatedAt: string;
  from: string;
  to: string;
  subjects: readonly SubjectState[];
  activities: readonly ActivityInfo[];
  /** the searches in the platform logs and in the admin activity audit logs */
  platform: readonly LogSearchResult[];
  admin: readonly LogSearchResult[];
  /** one sentence per limit that was reached and per part that could not be read */
  gaps: readonly string[];
}

const SEARCH_NAMES: Readonly<Record<string, string>> = {
  trace: 'Kennungen (traceId)', ip: 'Netzwerkadressen', uid: 'Konten', incident: 'alle Änderungen rund um die Vorfälle', account: 'Konten und Netzwerkadressen',
};
const isCut = (r: LogSearchResult): boolean => !!(r.limit || r.error);
function searchLine(r: LogSearchResult): string {
  const state = r.error ? `unvollständig, Fehler ${code(r.error)}`
    : r.limit ? `unvollständig, Obergrenze der ${r.limit === 'count' ? 'Anzahl' : 'Datenmenge'} erreicht, ältere fehlen` : 'ohne Abbruch gelesen';
  return `- Suche nach ${SEARCH_NAMES[r.name] ?? r.name}: ${r.entries} Einträge, ${state}`;
}
const searchLines = (rs: readonly LogSearchResult[]): string => (rs.length ? rs.map(searchLine).join('\n') : '- Keine Suche: Es gab keine passende Angabe.');

const nameOf = (s: { field: 'uid' | 'ip'; id: string }): string => `${s.field === 'uid' ? 'Konto' : 'Netzwerkadresse'} ${code(s.id)}`;

/** The activities of the report without protection, by user, or by network when they name no user. */
function unprotectedLines(activities: readonly ActivityInfo[]): string[] {
  const groups = new Map<string, { name: string; count: number; first: string; last: string }>();
  for (const a of activities) {
    if (a.hold) continue;
    const name = a.uid ? nameOf({ field: 'uid', id: a.uid }) : a.ip ? nameOf({ field: 'ip', id: a.ip }) : 'Ohne Konto und Netzwerkadresse';
    const g = groups.get(name);
    if (!g) groups.set(name, { name, count: 1, first: a.at, last: a.at });
    else Object.assign(g, { count: g.count + 1, first: a.at < g.first ? a.at : g.first, last: a.at > g.last ? a.at : g.last });
  }
  return [...groups.values()].map((g) => `- ${g.name}: ${g.count}, von ${code(g.first)} bis ${code(g.last)}`);
}

function completeness(r: ReadmeInput): string {
  const partly = r.subjects.filter((s) => s.read !== 'all');
  const cut = r.gaps.length > 0 || partly.length > 0 || [...r.platform, ...r.admin].some(isCut);
  return `${cut ? 'Dieser Bericht ist nicht vollständig. Was fehlt, steht in diesem Abschnitt.' : 'Keine Obergrenze wurde erreicht, und alle Teile konnten gelesen werden.'}
${r.gaps.length ? `\n${r.gaps.map((g) => `- ${g}`).join('\n')}\n` : ''}
### Aktivitäten

${partly.length ? `Die Aktivitäten dieser Konten und Netzwerkadressen sind im Zeitraum nicht vollständig:

${partly.map((s) => `- ${nameOf(s)}: ${s.read === 'since' ? `lückenlos nur für die Zeit nach ${code(s.since)}` : 'nicht gelesen'}`).join('\n')}`
    : 'Die Aktivitäten aller beteiligten Konten und Netzwerkadressen wurden für den ganzen Zeitraum gelesen.'}

Eine Aktivität ohne Schutz verliert nach 90 Tagen die Netzwerkadresse und das Gerät und wird nach einem Jahr gelöscht.
Was vor diesem Bericht gelöscht wurde, fehlt hier, und eine Aktivität ohne Netzwerkadresse wird nur über das Konto gefunden.

### Plattform-Protokolle

${searchLines(r.platform)}

Sie reichen höchstens 30 Tage zurück. Ältere Einträge liegen im Archiv der Protokolle und sind hier nicht enthalten.

### Änderungen an der Infrastruktur

${searchLines(r.admin)}

Sie stammen aus dem Protokoll-Speicher _Required und reichen höchstens 400 Tage zurück. Gesucht wurde im Zeitraum nach den
Anmeldeadressen der beteiligten Konten und nach den Netzwerkadressen. Bei Vorfällen, welche die Infrastruktur oder
Zugangsdaten betreffen, kommen alle Änderungen von einer Stunde vor bis eine Stunde nach den verknüpften Aktivitäten dazu.`;
}

function protection(activities: readonly ActivityInfo[]): string {
  const open = unprotectedLines(activities);
  return `Beim Erstellen wurden die Vorfälle, ihre verknüpften Aktivitäten und die Aktivitäten ihrer Konten und Netzwerkadressen ab
7 Tagen vor der ersten verknüpften Aktivität vor dem Löschen geschützt. Für zusätzlich angegebene Konten und
Netzwerkadressen und für jene der verknüpften Aktivitäten gilt dieser Schutz nicht. Die Protokolle der Plattform sind in
der Plattform nicht geschützt.

${open.length ? `Diese Aktivitäten stehen im Bericht, sind in der Datenbank aber nicht geschützt und werden dort nach der üblichen Frist gelöscht:

${open.join('\n')}` : 'Alle Aktivitäten in diesem Bericht waren beim Lesen geschützt.'}

Diese ZIP-Datei wird im Speicher ein Jahr nach dem Erstellen gelöscht. Bewahre eine Kopie auf, wenn du sie länger brauchst.`;
}

const total = (rs: readonly LogSearchResult[]): number => rs.reduce((n, r) => n + r.entries, 0);

export function readmeOf(r: ReadmeInput): string {
  const uids = r.subjects.filter((s) => s.field === 'uid').map((s) => s.id);
  const ips = r.subjects.filter((s) => s.field === 'ip').map((s) => s.id);
  return `# Forensik-Bericht

Dieser Bericht enthält Personendaten. Gib ihn nur an Stellen weiter, die ihn für die Abklärung brauchen. In
platform-logs.json stehen aufgerufene Adressen im Wortlaut. Sie können Zugangslinks enthalten, mit denen sich jemand
ohne Anmeldung Zugriff verschaffen kann. Gib die ZIP-Datei deshalb nur mit Bedacht weiter.

## Umfang

- Vorfälle: ${codes(r.eventKeys)}
- Zeitraum: ${r.from} bis ${r.to}
- Beteiligte Konten (${uids.length}): ${codes(uids)}
- Beteiligte Netzwerkadressen (${ips.length}): ${codes(ips)}
- Aktivitäten: ${r.activities.length}
- Einträge aus den Plattform-Protokollen: ${total(r.platform)}
- Änderungen an der Infrastruktur: ${total(r.admin)}
- Erstellt am: ${r.generatedAt}
- Erstellt durch: ${code(r.operator)} (uid des Betreibers)
- Version des Regelkatalogs: ${RULE_CATALOGUE_VERSION}

Beteiligt sind die Konten und Netzwerkadressen der Vorfälle und der mit ihnen verknüpften Aktivitäten sowie jene,
die beim Erstellen zusätzlich angegeben wurden. Verknüpfte Aktivitäten sind auch dann enthalten, wenn sie ausserhalb
des Zeitraums liegen.

## Vollständigkeit

${completeness(r)}

## Schutz vor dem Löschen

${protection(r.activities)}

## Zeitangaben

Alle Zeiten sind UTC. Ausnahme: \`createdAt\` in events.json ist Schweizer Zeit im Format yyyyMMddHHmmss.

## Dateien

- summary.md: Zusammenfassung der Vorfälle
- events.json: die Vorfälle mit allen Feldern
- history.json: der Verlauf jedes Vorfalls und der Schreibsperre, mit dem Ergebnis der Prüfung
- activity.json und activity.csv: die gelesenen Aktivitäten der beteiligten Konten und Netzwerkadressen, mit allen Feldern
- context.json: Rollen, Gruppenleitungen, Administratoren, Sicherheitseinstellungen, Stand der Regeln und Funktionen
- platform-logs.json: Einträge aus den Protokollen der Plattform, unter \`adminActivity\` die Änderungen an der Infrastruktur
- manifest.sha256: sha256 jeder Datei, prüfbar mit \`shasum -a 256 -c manifest.sha256\`

In activity.csv steht vor Zellen, die mit = + - @, Tabulator oder Zeilenumbruch beginnen, ein Apostroph. So führt
eine Tabellenkalkulation sie nicht als Formel aus. Massgebend ist activity.json.

## Verlauf prüfen

Jeder Eintrag in history.json trägt in \`prevHash\` den Hash des Eintrags davor. \`hash\` ist der sha256 über den Eintrag
ohne \`hash\`, als JSON ohne Leerzeichen und mit alphabetisch sortierten Schlüsseln auf jeder Ebene. Beim Vorfall
müssen \`historyCount\` und \`historyHash\` zum letzten Eintrag passen. Die Schreibsperre führt keine solche Angabe:
Fehlt dort der letzte Eintrag, ist das nicht erkennbar. Der Eintrag über diesen Bericht entsteht erst danach und
steht nur in der Datenbank. Er enthält den sha256 der ZIP-Datei.

## Felder

| Feld | Bedeutung |
| --- | --- |
| okey | Schlüssel des Datensatzes |
| at | Zeitpunkt |
| type | Art des Vorfalls oder der Aktivität |
| rules, score, severity | ausgelöste Regeln, Summe ihrer Punkte, Schweregrad |
| uid, personKey, loginName | Konto, Person, verwendeter Anmeldename |
| impersonatedBy | Administrator, der im Namen des Kontos handelte |
| ip, country, asn, asnOrg | Netzwerkadresse, Land, Nummer und Name des Netzbetreibers |
| target, before, after | betroffener Datensatz, Wert davor und danach |
| functionName, traceId | Funktion, die den Eintrag schrieb, und Kennung in den Plattform-Protokollen |
| activityKeys | verknüpfte Aktivitäten |
| hold, legalHold | vor dem Löschen geschützt |
| tenants | Mandanten (\`system\`: keinem zugeordnet) |

## Regelkatalog

| Regel | Punkte |
| --- | --- |
${RULES.map(([id, score]) => `| ${id} | ${score} |`).join('\n')}
`;
}

/** What the push would say about the event; an old or damaged event falls back to its type. */
function findingOf(e: EventRow): string {
  try {
    return pushBodyOf({ ...e, rules: Array.isArray(e.rules) ? e.rules : [] }, '');
  } catch {
    return `Vorfall ${e.type}`;
  }
}

const checkText = (c: HistoryCheck): string => (c.ok ? 'unverändert' : `beschädigt ab Eintrag ${c.brokenAt}`);

function eventSummary(e: EventRow, history: EventHistory | undefined, rows: ReadonlyMap<string, ActivityInfo>): string {
  const linked = (Array.isArray(e.activityKeys) ? e.activityKeys : []).flatMap((k) => rows.get(k) ?? []);
  const ats = linked.map((a) => String(a.at ?? '')).filter(Boolean).sort();
  const actions = (history?.entries ?? []).filter(({ entry }) => ['action', 'legalHold', 'statusChanged', 'note', 'reportExported'].includes(entry.kind));
  return `## Vorfall ${code(e.okey)}

- Befund: ${code(findingOf(e))}
- Schweregrad: ${code(e.severity)} (${Number(e.score) || 0} Punkte), Regeln: ${codes(Array.isArray(e.rules) ? e.rules : [])}
- Status: ${code(e.status)}
- Erfasst am: ${zurichStoreDateTimeToIso(String(e.createdAt ?? '')) || '–'}
- Betroffenes Konto: ${code(e.uid)}, Anmeldename ${code(e.loginName)}, Netzwerkadresse ${code(e.ip)}
- Erste verdächtige Aktivität: ${ats[0] ?? '–'}
- Letzte verdächtige Aktivität: ${ats[ats.length - 1] ?? '–'}
- Verlauf: ${history ? checkText(history.check) : '–'}

Getroffene Massnahmen:

${actions.length ? actions.map(({ entry }) => `- ${code(entry.at)}: ${code(entry.text)}, durch ${code(entry.by)}`).join('\n') : 'Keine.'}
`;
}

export interface SummaryInput {
  events: readonly EventRow[];
  histories: readonly EventHistory[];
  lockHistory: HistoryRead;
  activities: readonly ActivityInfo[];
  uids: readonly string[];
}

export function summaryOf(s: SummaryInput): string {
  const rows = new Map(s.activities.map((a) => [a.okey, a]));
  const perUid = new Map(s.uids.map((uid) => [uid, { names: new Set<string>(), count: 0 }]));
  for (const a of s.activities) {
    const u = perUid.get(a.uid);
    if (!u) continue;
    u.count++;
    if (a.loginName && u.names.size < 5) u.names.add(a.loginName);
  }
  const lock = s.lockHistory;
  return `# Zusammenfassung

## Beteiligte Konten

${perUid.size ? [...perUid].map(([uid, u]) => `- ${code(uid)}: Anmeldename ${codes([...u.names])}, ${u.count} Aktivitäten`).join('\n') : 'Keine.'}

${s.events.map((e) => eventSummary(e, s.histories.find((h) => h.eventKey === e.okey), rows)).join('\n')}
## Schreibsperre des Projekts

- Verlauf: ${lock.entries.length ? checkText(lock.check) : 'keine Einträge'}
${lock.entries.map(({ entry }) => `- ${code(entry.at)}: ${code(entry.text)}, durch ${code(entry.by)}\n`).join('')}`;
}
