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
import { pushBodyOf } from './operator-push';
import { zurichStoreDateTimeToIso } from './session-signals';

export type EventRow = SecurityEventModel;
export interface EventHistory extends HistoryRead { eventKey: string }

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

/** A spreadsheet runs a cell that begins with one of these characters as a formula. */
function csvCell(value: unknown): string {
  const raw = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${text.replace(/"/g, '""')}"`;
}

export function activityCsv(rows: readonly SecurityActivityModel[]): string {
  return [CSV_FIELDS.map(csvCell), ...rows.map((r) => CSV_FIELDS.map((f) => csvCell(r[f])))].map((cells) => `${cells.join(',')}\r\n`).join('');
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
  uids: readonly string[];
  ips: readonly string[];
  activities: number;
  logEntries: number;
  logError?: string;
  /** one sentence per limit that was reached */
  limits: readonly string[];
}

export function readmeOf(r: ReadmeInput): string {
  return `# Forensik-Bericht

Dieser Bericht enthält Personendaten. Gib ihn nur an Stellen weiter, die ihn für die Abklärung brauchen.

## Umfang

- Vorfälle: ${codes(r.eventKeys)}
- Zeitraum: ${r.from} bis ${r.to}
- Beteiligte Konten (${r.uids.length}): ${codes(r.uids)}
- Beteiligte Netzwerkadressen (${r.ips.length}): ${codes(r.ips)}
- Aktivitäten: ${r.activities}
- Einträge aus den Plattform-Protokollen: ${r.logEntries}
- Erstellt am: ${r.generatedAt}
- Erstellt durch: ${code(r.operator)} (uid des Betreibers)
- Version des Regelkatalogs: ${RULE_CATALOGUE_VERSION}

Beteiligt sind die Konten und Netzwerkadressen der Vorfälle und der mit ihnen verknüpften Aktivitäten sowie jene,
die beim Erstellen zusätzlich angegeben wurden. Verknüpfte Aktivitäten sind auch dann enthalten, wenn sie ausserhalb
des Zeitraums liegen. Vor dem Lesen wurden alle Vorfälle und die Aktivitäten ihrer Konten und Netzwerkadressen vor
dem Löschen geschützt. Für zusätzlich angegebene Konten und Netzwerkadressen gilt dieser Schutz nicht.

## Vollständigkeit

${r.limits.length ? r.limits.map((l) => `- ${l}`).join('\n') : 'Keine Obergrenze wurde erreicht.'}
${r.logError ? `\nDie Plattform-Protokolle konnten nicht vollständig gelesen werden (Fehler ${code(r.logError)}).\n` : ''}
Die Plattform-Protokolle reichen höchstens 30 Tage zurück. Ältere Einträge liegen im Archiv der Protokolle, und
Änderungen an der Infrastruktur liegen im Protokoll-Speicher _Required. Beide sind hier nicht enthalten.

## Zeitangaben

Alle Zeiten sind UTC. Ausnahme: \`createdAt\` in events.json ist Schweizer Zeit im Format yyyyMMddHHmmss.

## Dateien

- summary.md: Zusammenfassung der Vorfälle
- events.json: die Vorfälle mit allen Feldern
- history.json: der Verlauf jedes Vorfalls und der Schreibsperre, mit dem Ergebnis der Prüfung
- activity.json und activity.csv: alle Aktivitäten der beteiligten Konten und Netzwerkadressen, ungekürzt
- context.json: Rollen, Gruppenleitungen, Administratoren, Sicherheitseinstellungen, Stand der Regeln und Funktionen
- platform-logs.json: Einträge aus den Protokollen der Plattform
- manifest.sha256: sha256 jeder Datei, prüfbar mit \`shasum -a 256 -c manifest.sha256\`

In activity.csv steht vor Zellen, die mit = + - @, Tabulator oder Wagenrücklauf beginnen, ein Apostroph. So führt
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

function eventSummary(e: EventRow, history: EventHistory | undefined, rows: ReadonlyMap<string, SecurityActivityModel>): string {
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
  activities: readonly SecurityActivityModel[];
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
