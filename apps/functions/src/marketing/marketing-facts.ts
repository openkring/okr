// apps/functions/src/marketing/marketing-facts.ts
//
// The facts the marketing agent may use in a prompt (spec 1.192 §6.2). Nothing else: prices only
// from this table, features only from this list, no invented customers, numbers or quotes.
//
// Sources (both live in private submodules that do not ship with the functions, hence this copy):
//  - prices, add-ons, trial: planning/specs/2026-08-04-kring-pricing-spec.md §2, §4, §6, §7
//    (bands as raised 2026-11-26; only add-ons marked publishable ✅ there)
//  - features and segment tone: .claude/skills/kring-knowledge/references/offering.md and audiences.md
//
// Whoever changes the pricing spec updates this module in the same change. Kring prices are public
// on kring.ch, so this constant may live in the public core.

import type { PartnerSegment } from '@okr/shared-models';

export interface PriceBand {
  product: string;
  /** Weighted users `n` (privileged accounts count double). */
  users: string;
  /** CHF per month excl. MWST; null = agreed individually. */
  chf: number | null;
}

/** Pricing spec §4 — normative bands. No published price above KringXL. */
export const PRICE_BANDS: readonly PriceBand[] = [
  { product: 'KringXXS', users: '1–25', chf: 9 },
  { product: 'KringXS', users: '26–50', chf: 15 },
  { product: 'KringS', users: '51–100', chf: 25 },
  { product: 'KringM', users: '101–249', chf: 35 },
  { product: 'KringL', users: '250–499', chf: 49 },
  { product: 'KringXL', users: '500–999', chf: 79 },
  { product: 'Grössere Organisationen', users: "ab 1'000", chf: null },
];

/** Pricing spec §7 — only the add-ons marked publishable (built and usable). Flat, independent of band. */
export const ADD_ONS: readonly { name: string; chf: number }[] = [
  { name: 'Buchhaltung inkl. QR-Rechnung und Zahlungsabgleich', chf: 20 },
  { name: 'Kostenrechnung (Kostenstellen, Kostenträger, Budgets)', chf: 5 },
  { name: 'Spesenerfassung mit OCR', chf: 5 },
  { name: 'Anlageverwaltung', chf: 5 },
  { name: 'Logbuch', chf: 5 },
];

/** Pricing spec §2/§3 — the rules around the table. */
export const PRICE_RULES: readonly string[] = [
  'Alle Preise in CHF pro Monat, exkl. MWST, pro Organisation.',
  'Der Preis richtet sich nach der gewichteten Nutzerzahl: Konten mit mehr Rechten (z. B. Vorstand, Administration) zählen doppelt.',
  'Kein Gratis-Abo, aber 30 Tage gratis testen mit vollem Funktionsumfang und ohne Zahlungsdaten.',
  'Kein Pro-Abo: jede Organisation erhält dasselbe Basispaket, unabhängig von ihrer Grösse.',
  'Zusatzleistungen wie Einrichtung, Schulung oder Migration kosten CHF 160 pro Stunde.',
];

/** Pricing spec §6 — what the base price includes. */
export const BASE_FEATURES: readonly string[] = [
  'Personen', 'Organisationen', 'Adressen', 'Mitglieder', 'Aufgaben', 'Chat', 'Gruppen', 'Kalender',
  'Dateiablage und Sharing', 'Content-Management (Website)', 'Office-Kollaboration',
];

/** offering.md — facts worth naming (no competitor names, no comparisons). */
export const HIGHLIGHTS: readonly string[] = [
  'Echtzeit-Chat für Gruppen (Matrix, verschlüsselt möglich)',
  'Aufgaben mit Zuständigen und Terminen',
  'Anlässe mit Anmeldung, Erinnerungen und Kalender-Export',
  'Open Source (openkring)',
  'Hosting in der Schweiz',
  'Mobile App mit Push-Mitteilungen',
];

export interface SegmentTone {
  form: 'du' | 'Sie';
  /** Who the segment is and how to sound (audiences.md). */
  note: string;
}

/** audiences.md — /club /alumni /coop du, /steg /kmu Sie. */
export const TONE: Record<PartnerSegment, SegmentTone> = {
  club: {
    form: 'du',
    note: 'Sport-, Kultur- oder Musikverein. Bodenständig, sympathisch, leicht augenzwinkernd, keine Phrasen. Wörter: Mitglied, Anlass.',
  },
  alumni: {
    form: 'du',
    note: 'Jahrgang, Klasse oder Verbindung. Würdevoll, ruhig, warm, traditionsbewusst, aber nicht steif.',
  },
  coop: {
    form: 'du',
    note: 'Genossenschaft, Quartierverein, Energiegemeinschaft oder Partei. Werteorientiert, gemeinschaftlich, mit Fingerspitzengefühl.',
  },
  steg: {
    form: 'Sie',
    note: 'Stockwerkeigentümergemeinschaft. Professionell, präzise, sachlich korrekt, kein Wohlfühl-Marketing.',
  },
  kmu: {
    form: 'Sie',
    note: 'Kleiner oder mittlerer Betrieb (5–50 Mitarbeitende) ohne IT-Abteilung. Pragmatisch, vertrauensvoll, schweizerisch-solide.',
  },
  foundation: {
    form: 'Sie',
    note: 'Stiftung. Seriös, transparent, zurückhaltend, auf Zweck und Nachvollziehbarkeit bedacht. Wörter: Stiftungsrat, Zweck, Rechenschaft.',
  },
};

/** The price table as plain text lines, exactly as it goes into a prompt. */
export function pricingTable(): string {
  const bands = PRICE_BANDS.map((b) =>
    `- ${b.product} (${b.users} gewichtete Nutzer): ${b.chf === null ? 'nach individueller Absprache' : `CHF ${b.chf}`}`);
  const addOns = ADD_ONS.map((a) => `- ${a.name}: CHF ${a.chf}`);
  return [
    'Preisstufen (CHF pro Monat):',
    ...bands,
    'Zusatzmodule (CHF pro Monat, unabhängig von der Stufe):',
    ...addOns,
    'Regeln:',
    ...PRICE_RULES.map((r) => `- ${r}`),
  ].join('\n');
}

/** The feature list as plain text, for a prompt. */
export function featureList(): string {
  return [`Im Basispaket enthalten: ${BASE_FEATURES.join(', ')}.`, 'Besonderheiten:', ...HIGHLIGHTS.map((h) => `- ${h}`)].join('\n');
}
