import type { AppConfig, ProcessorEntry } from '@okr/shared-models';

/**
 * The Bearbeitungsverzeichnis catalogue — every third party that can receive personal
 * data from this platform, as a typed constant versioned in git (D-P5-5, spec 1.19
 * Phase 5C). There is no `subprocessors` collection and no repo scanner: the catalogue
 * lives next to the code that talks to each provider, and privacy-audit **check 6**
 * (register drift) is what keeps it honest — an integration switched on in
 * `AppConfig.integrations` with no entry here is an error finding.
 *
 * ## Two rules for editing this file, both non-negotiable
 *
 * 1. **Never invent a DPA or privacy URL.** Every link below was opened and confirmed to
 *    resolve to that provider's actual document (verified 2026-08-01). If a provider
 *    publishes no DPA, the field stays `''` — audit check 5 then reports the gap, which
 *    is the honest outcome. A fabricated legal reference is worse than an empty field:
 *    the empty one is caught by the audit, the fabricated one is not, and it is the field
 *    an auditor reads first.
 * 2. **Never invent an enablement flag.** A gated entry's predicate reads
 *    `AppConfig.integrations[key]`; where a real flag already exists (search.ch has
 *    `personLookupEnabled`) the predicate honours it as well. A transfer that belongs to a
 *    feature block rather than an integration (YouTube → `news-center`) reads
 *    `AppConfig.enabledFeatures` through `byFeatureBlock`.
 *
 * Seeded from `planning/reference/privacy-data-inventory.md` §4 plus the always-on
 * platform layer. `purposes`, `securityMeasures` and `retentionText` are **German legal
 * text rendered verbatim** — they are data, not i18n keys.
 */
export interface CatalogueEntry extends ProcessorEntry {
  /**
   * `true` = every tenant transfers to this party and it has no `integrations` key: the
   * platform cannot run without it. These keys are deliberately absent from
   * `INTEGRATION_KEYS`, so check 6 never demands a flag for them.
   */
  readonly alwaysOn?: boolean;
  /** Only on gated entries. `activeProcessors` strips it before the entry is rendered. */
  readonly enabledWhen?: (config: AppConfig) => boolean;
  /**
   * Which of *our* Cloud Functions actually perform the transfer — from inventory §4,
   * kept next to the entry so adding a caller forces the register to be revisited.
   * Rendered on the detail page.
   */
  readonly cloudFunctions: readonly string[];
  /**
   * What the erasure report tells the **member**, in German, addressed to them.
   *
   * Distinct from `contact` on purpose. `contact` is the provider's own data-protection
   * address and belongs in the register, which an auditor reads. But for a processor
   * acting on the club's instruction the correct advice to a member is "go through the
   * club" — that is what "processor" means — and for the chat server the honest sentence
   * is that this erasure does not touch the message bodies at all. Putting a bare
   * provider e-mail in the report would be technically true and practically useless.
   */
  readonly memberNoticeDe: string;
}

/** Standard predicate: the tenant switched this integration on. */
const byIntegration = (key: string) => (config: AppConfig) => config?.integrations?.[key] === true;

/**
 * Predicate for a transfer that a feature block makes (not an integration): the tenant has the
 * block switched on in `AppConfig.enabledFeatures`. A legacy config without that field runs every
 * non-internal block (D-BB-10, `effectiveFeatures`), so it counts as on — the register would
 * rather list a transfer a rollout deny-list suppressed than omit one that happens.
 * Only for blocks whose `defaultAvailability` is not `internal`.
 */
const byFeatureBlock = (blockId: string) => (config: AppConfig) =>
  config?.enabledFeatures === undefined || config.enabledFeatures.includes(blockId);

// OSV.dev (`checkFunctionPackages`, spec 1.199) receives package names and versions only, so it is not a processor
// and has no entry here, only an AOC status row (`AOC_STATUS_SERVICES`, id `osv`).
// The same holds for adsb.lol (`getAirTraffic`, id `adsblol`): our server sends a map position rounded to 2 degrees, never a
// user, an IP address or the exact position.
export const PROCESSOR_CATALOGUE: readonly CatalogueEntry[] = [
  // ── Always-on platform layer ────────────────────────────────────────────────────────
  {
    key: 'firebase',
    name: 'Google Firebase / Google Cloud',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    role: 'subProcessor',
    category: 'infrastructure',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Betrieb der Datenbank (Firestore), der Authentifizierung und des Dateispeichers',
      'Ausführung der serverseitigen Funktionen (Cloud Functions)',
    ],
    dataClasses: ['identity', 'contact', 'membership', 'financial', 'communication', 'content', 'consent', 'log'],
    retentionText: 'Für die Dauer der Nutzung; Backups gemäss Point-in-Time-Recovery (7 Tage). Zugriffe von Gästen eines Reisetagebuchs mit IP-Adresse: 90 Tage; erster und letzter Besuch, Anzahl und gelesene Beiträge: bis der Gast entfernt wird',
    securityMeasures: [
      'Verschlüsselung bei Übertragung und Speicherung',
      'Zugriffskontrolle über Firebase Authentication und Firestore Security Rules',
      'Verarbeitung in der Region europe-west6 (Zürich)',
      'App Check gegen missbräuchliche Zugriffe',
    ],
    dpaUrl: 'https://firebase.google.com/terms/data-processing-terms',
    privacyUrl: 'https://policies.google.com/privacy',
    contact: 'google_ireland_dprep@vischer.com',
    alwaysOn: true,
    cloudFunctions: ['alle', 'subscription-cost/index.ts'],
    memberNoticeDe:
      'Die Vereinsdaten liegen auf der Infrastruktur von Google in der Region Zürich. Gelöschte Daten verschwinden dort mit der Löschung; in den Sicherungskopien bleiben sie noch bis zu 7 Tage bestehen und werden danach automatisch überschrieben.',
  },
  {
    key: 'fcm',
    name: 'Firebase Cloud Messaging (Push-Nachrichten)',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    role: 'subProcessor',
    category: 'infrastructure',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: ['Zustellung von Push-Nachrichten an die Geräte der Mitglieder'],
    // The notification title/body carries sender names and message text — that is the
    // personal data here, not the device token.
    dataClasses: ['identity', 'communication'],
    retentionText: 'Nachrichten werden nur bis zur Zustellung zwischengespeichert (max. 28 Tage)',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Gerätetoken statt Klarnamen als Empfängeradresse',
    ],
    dpaUrl: 'https://firebase.google.com/terms/data-processing-terms',
    privacyUrl: 'https://policies.google.com/privacy',
    contact: 'google_ireland_dprep@vischer.com',
    alwaysOn: true,
    cloudFunctions: ['matrix-simple/push.ts', 'task/index.ts'],
    memberNoticeDe:
      'Bereits zugestellte Push-Nachrichten lassen sich nicht zurückholen. Sie verbleiben auf deinem Gerät, bis du sie dort entfernst.',
  },
  {
    key: 'mailtrap',
    name: 'Mailtrap (E-Mail-Versand)',
    legalEntity: 'Railsware Products Studio LLC (Mailtrap), 117 E Colorado Blvd, Pasadena CA, US',
    role: 'processor',
    category: 'saasService',
    country: 'US',
    transferMechanism: 'scc',
    purposes: [
      'Versand von Transaktions-E-Mails (Registrierung, Passwort-Zurücksetzung samt Benutzername, Benachrichtigungen)',
      'Versand von Dokumenten als E-Mail-Anhang',
      'Zustellung von Chat-Nachrichten per E-Mail in Chats, die das eingeschaltet haben',
      'Versand von Einzel-Mails an Interessenten (Versand mit einem Interessenten als Empfänger, nur durch Administratoren)',
    ],
    // Der Benutzername (loginId, spec 1.71) steht in der Passwort-Zurücksetzen-Mail und zählt zur
    // Klasse 'identity'; eine eigene DataClass gibt es nicht.
    dataClasses: ['identity', 'contact', 'communication', 'content'],
    retentionText: 'Zustellprotokolle beim Anbieter gemäss dessen Aufbewahrungsfristen',
    securityMeasures: [
      'TLS-verschlüsselte Übertragung',
      'API-Schlüssel serverseitig im Secret Manager, nie im Client',
    ],
    dpaUrl: 'https://mailtrap.io/dpa/',
    privacyUrl: 'https://mailtrap.io/privacy/',
    contact: 'privacy@mailtrap.io',
    // E-Mail ist nicht abwählbar: ohne sie gibt es keine Registrierung und kein
    // Passwort-Zurücksetzen.
    alwaysOn: true,
    cloudFunctions: ['auth/sendEmail', 'email/group-mail', 'esign/esign-send-by-email', 'publicApi/contact', 'matrix-simple/chat-email.ts'],
    memberNoticeDe:
      'Bereits versandte E-Mails lassen sich nicht zurückholen, auch nicht, wenn eine Chat-Nachricht später gelöscht wird. Die Zustellprotokolle beim Versanddienst löschen sich nach dessen eigener Frist.',
  },
  {
    key: 'sentry',
    name: 'Sentry (Fehlerprotokollierung)',
    legalEntity: 'Functional Software, Inc. d/b/a Sentry, 45 Fremont Street, San Francisco CA, US',
    role: 'subProcessor',
    category: 'infrastructure',
    country: 'US',
    transferMechanism: 'scc',
    purposes: ['Erfassung von Programmfehlern zur Behebung von Störungen'],
    dataClasses: ['identity', 'log'],
    retentionText: 'Fehlerereignisse 90 Tage',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Standardvertragsklauseln gemäss Auftragsverarbeitungsvertrag',
    ],
    dpaUrl: 'https://sentry.io/legal/dpa/',
    privacyUrl: 'https://sentry.io/privacy/',
    contact: 'compliance@sentry.io',
    alwaysOn: true,
    cloudFunctions: [],
    memberNoticeDe:
      'Bei einem Programmfehler wird ein technisches Protokoll erstellt, das deine Benutzerkennung enthalten kann. Diese Protokolle löschen sich nach 90 Tagen automatisch.',
  },
  // Capawesome Cloud Live Updates (spec 1.10 §9, §15.1): the native store apps fetch their web layer from here.
  // Every native build carries it, the iOS portal for every tenant, so it has no flag. The device sends
  // app id, app and OS version, platform, an installation id, channel, bundle id and its IP address; never
  // a person (we never call setCustomId). The DPA and privacy URLs were opened and confirmed 2026-12-18.
  {
    key: 'capawesome',
    name: 'Capawesome Cloud (Aktualisierung der mobilen App)',
    legalEntity: 'Genz IT Solutions GmbH, Brückengasse 1b, 78462 Konstanz, DE',
    role: 'subProcessor',
    category: 'infrastructure',
    country: 'DE',
    // Deutschland ist für die Schweiz angemessen; die Unterauftragsverarbeiter in den USA (Cloudflare,
    // PlanetScale) sind unter dem Data Privacy Framework bzw. mit Standardvertragsklauseln angebunden.
    transferMechanism: 'adequacyDecision',
    purposes: ['Auslieferung neuer Versionen der App-Oberfläche an die installierten mobilen Apps'],
    dataClasses: ['log'],
    retentionText: 'Gerätedatensätze nach der Frist des Anbieters (Bestätigung angefragt)',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Signierte Pakete: die App übernimmt nur Versionen mit gültiger Signatur',
      'Keine Personenkennung: nur eine zufällige Installationskennung des Geräts',
    ],
    dpaUrl: 'https://capawesome.io/legal/data-processing-agreement/',
    privacyUrl: 'https://capawesome.io/legal/privacy-policy/',
    contact: 'privacy@capawesome.io',
    alwaysOn: true,
    cloudFunctions: [],
    memberNoticeDe:
      'Die mobile App fragt beim Start nach einer neuen Version ihrer Oberfläche. Dabei werden nur Angaben zum Gerät und zur App übermittelt, keine Angaben zu deiner Person. Mit dem Löschen der App endet das.',
  },
  {
    key: 'imgix',
    name: 'imgix (Bild- und Videoauslieferung)',
    legalEntity: 'Imgix, Inc., 535 Mission St, San Francisco CA, US',
    role: 'subProcessor',
    category: 'infrastructure',
    country: 'US',
    // Imgix ist unter dem Swiss-U.S. Data Privacy Framework zertifiziert; die Schweiz
    // anerkennt das DPF seit dem 15. September 2024 als angemessenen Schutz.
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Auslieferung und Grössenanpassung von Profil- und Inhaltsbildern',
      // imgix transkodiert keine Videos (die imgix Video API ist auf der Source nicht
      // freigeschaltet) — das übernimmt die eigene Cloud Function onAlbumVideoFinalized
      // (ffmpeg). imgix liefert bei Videoinhalten nur das Original als Byte-Durchreichung
      // sowie den von der Function erzeugten Poster-Frame aus.
      'Auslieferung von Videoinhalten einschliesslich Tonspur (Byte-Durchreichung des Originals) und des dazugehörigen Poster-Frames',
    ],
    dataClasses: ['identity', 'content'],
    retentionText:
      'Zwischenspeicher (Cache) des Anbieters; Originalbilder und -videos bleiben bei Firebase Storage',
    securityMeasures: [
      'Auslieferung ausschliesslich über HTTPS',
      'Zertifizierung unter dem Swiss-U.S. Data Privacy Framework',
    ],
    dpaUrl: 'https://www.imgix.com/data-processing-agreement',
    privacyUrl: 'https://www.imgix.com/privacy',
    contact: 'privacy@imgix.com',
    alwaysOn: true,
    cloudFunctions: [],
    memberNoticeDe:
      'Dein Profilbild sowie hochgeladene Videos werden über einen Bilddienst ausgeliefert, der Kopien zwischenspeichert. Bei Videos liefert dieser Dienst nur das Originalvideo (inkl. Tonspur) und ein Vorschaubild aus, bearbeitet es aber nicht. Diese Zwischenspeicher laufen nach dem Löschen des Originals von selbst ab.',
  },

  // ── Integrations gated by AppConfig.integrations ────────────────────────────────────
  {
    key: 'bexio',
    name: 'bexio (Buchhaltung und Rechnungsstellung)',
    legalEntity: 'bexio AG, Alte Jonastrasse 24, 8640 Rapperswil, CH',
    role: 'processor',
    category: 'saasService',
    country: 'CH',
    transferMechanism: 'domestic',
    purposes: [
      'Rechnungsstellung und Debitorenbuchhaltung',
      'Abgleich der Kontaktdaten zahlungspflichtiger Mitglieder',
    ],
    dataClasses: ['identity', 'contact', 'financial'],
    retentionText: '10 Jahre (Aufbewahrungspflicht nach OR Art. 958f / GebüV)',
    securityMeasures: [
      'Verschlüsselte Übertragung über die bexio-API',
      'API-Schlüssel serverseitig im Secret Manager, nie im Client',
      'Datenhaltung in der Schweiz',
    ],
    dpaUrl: 'https://cdn.www.bexio.com/assets/content_craft/documents/legal/auftragsbearbeitungsvertrag_DE.pdf',
    privacyUrl: 'https://www.bexio.com/de-CH/richtlinien/datenschutz',
    contact: 'datenschutz@bexio.com',
    enabledWhen: byIntegration('bexio'),
    cloudFunctions: ['bexio/contact.ts', 'bexio/invoice.ts'],
    memberNoticeDe:
      'Über die Datenschutz-Kontaktstelle des Vereins (siehe Impressum). Rechnungen unterliegen dort derselben zehnjährigen Aufbewahrungspflicht wie bei uns.',
  },
  {
    key: 'deepsign',
    name: 'DeepSign (elektronische Signatur)',
    legalEntity: 'DeepCloud AG, Abacus-Platz 1, 9300 Wittenbach, CH',
    role: 'processor',
    category: 'saasService',
    country: 'CH',
    transferMechanism: 'domestic',
    purposes: ['Elektronische Signatur von Verträgen und Vereinbarungen'],
    dataClasses: ['identity', 'contact', 'content'],
    retentionText: 'Dokumente bis 14 Tage nach Abschluss des Signaturvorgangs; Angaben zum Vorgang (Namen, E-Mail-Adressen, Prüfwerte) gemäss Anbieter',
    securityMeasures: [
      'Elektronische Signatur mit qualifiziertem Zeitstempel; fortgeschrittene und qualifizierte Signatur nach ZertES möglich',
      'Verschlüsselte Übertragung',
      'Datenhaltung in der Schweiz',
    ],
    // Der ADV gilt mit der Eröffnung des DeepCloud-Kontos (AB Ziff. 15.2), auch für Daten, die wir als
    // Auftragsbearbeiterin übermitteln (ADV Ziff. 1.1 und 5.1; Auskunft von DeepCloud vom 29.12.2026).
    // Gelesen in Fassung 2.00 vom 5.5.2026; Unterauftragsbearbeiter: AV_ADV-DeepCloud-AG_DE.pdf im selben Ordner.
    dpaUrl: 'https://www.deepcloud.swiss/legal/ADV-DeepCloud-AG_DE.pdf',
    privacyUrl: 'https://www.deepcloud.swiss/datenschutz/',
    contact: 'datenschutz@deepcloud.swiss',
    enabledWhen: byIntegration('deepsign'),
    cloudFunctions: ['esign/*'],
    memberNoticeDe:
      'Über die Datenschutz-Kontaktstelle des Vereins (siehe Impressum). Bereits signierte Dokumente bleiben als Beweismittel unverändert bestehen.',
  },
  {
    key: 'matrix',
    name: 'Matrix-Chat (etke.cc, gehosteter Synapse-Server)',
    legalEntity: 'Etke, Sociedade Unipessoal, LDA, Rua Humberto Cruz 705, 4450-696 Leça da Palmeira, PT',
    role: 'processor',
    category: 'saasService',
    // Vertragspartnerin sitzt in Portugal; die Server stehen laut Anbieter bei Hetzner in
    // Deutschland. Beides innerhalb des EWR.
    country: 'PT',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Betrieb des Vereinschats (Räume, Mitgliedschaften, Nachrichten)',
      'Anzeige von Namen und Profilbildern der Chat-Teilnehmenden',
    ],
    dataClasses: ['identity', 'communication', 'content'],
    retentionText:
      'Nachrichten bleiben auf dem Homeserver, bis sie gelöscht werden; in den Backups danach noch bis zu 7 Tage',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Serverstandort Deutschland (Hetzner)',
      'Administrativer Zugriff nur über ein serverseitig gehaltenes Admin-Token',
    ],
    // Der Auftragsverarbeitungsvertrag von etke.cc ist auf Anfang 2027 angekündigt (Auskunft vom
    // 28.12.2026). Bis er vorliegt bewusst leer — Prüfung 5 meldet die Lücke.
    // Hinweis: Chat-Inhalte sind von einer Löschung nicht erreichbar.
    dpaUrl: '',
    privacyUrl: 'https://etke.cc/privacy/',
    contact: 'https://etke.cc/contacts/',
    enabledWhen: byIntegration('matrix'),
    cloudFunctions: ['matrix-simple/*'],
    memberNoticeDe:
      'Die Inhalte deiner Chatnachrichten liegen auf dem Chatserver und werden durch diese Löschung nicht entfernt. Wende dich dafür an die Datenschutz-Kontaktstelle des Vereins (siehe Impressum).',
  },
  {
    key: 'jitsi',
    name: 'Video-Sitzungen (Jitsi auf eigenem Server bei Hostinger)',
    legalEntity: 'HOSTINGER, UAB, Švitrigailos str. 34, LT-03230 Vilnius, LT',
    role: 'processor',
    category: 'infrastructure',
    // Vertragspartnerin ist laut Datenschutzerklärung die litauische HOSTINGER, UAB (EWR).
    // Der Jitsi-Server ist unsere eigene Installation auf einem gemieteten Server.
    country: 'LT',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Video-Sitzungen (Bild, Ton, Bildschirmfreigabe)',
      'Anzeige der Namen der Teilnehmenden',
      'Teilnahme auch eingeladener Gäste ohne Konto (Anzeigename im Video-Raum)',
    ],
    dataClasses: ['identity', 'communication'],
    retentionText: 'Nichts gespeichert; Bild und Ton werden nur weitergeleitet',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Eigene Jitsi-Installation: Zutritt nur mit einem signierten Zutrittsausweis, den die App ausstellt',
      'Serverstandort: Deutschland (Frankfurt)',
    ],
    dpaUrl: 'https://www.hostinger.com/legal/dpa',
    privacyUrl: 'https://www.hostinger.com/legal/privacy-policy',
    contact: 'gdpr@hostinger.com',
    memberNoticeDe:
      'Bei Video-Sitzungen wird nichts gespeichert: Bild und Ton werden nur während der Sitzung weitergeleitet. Nach dem Ende einer Sitzung liegen auf dem Server keine Daten von dir, die gelöscht werden müssten. Das gilt auch für eingeladene Gäste ohne Konto.',
    enabledWhen: byFeatureBlock('video'),
    cloudFunctions: ['calendar/online-meeting', 'calendar/invite-guest', 'calendar/answer', 'video/video-call'],
  },
  {
    key: 'gemini',
    name: 'Google Gemini API (Dokumentenauswertung)',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    role: 'processor',
    category: 'saasService',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Automatisches Auslesen von Belegen und Rechnungen (OCR)',
      'Beantwortung von Fragen zu Vereinsdokumenten',
      'Zusammenfassung von Verträgen auf Anfrage (nie für streng vertrauliche Verträge)',
      'Marketing-Entwürfe zu Interessenten (ohne Kontaktdaten)',
      'Newsletter-Entwürfe aus Kring-Artikeln (ohne Personendaten)',
      'Auslesen öffentlicher Websites von Personen und Organisationen auf Anfrage',
    ],
    dataClasses: ['identity', 'contact', 'financial', 'content'],
    retentionText: 'Anfragen und Antworten werden vom Anbieter nicht zur Produktverbesserung genutzt (kostenpflichtige Nutzung)',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'API-Schlüssel serverseitig im Secret Manager, nie im Client',
      'Nutzung ausschliesslich im kostenpflichtigen Tarif — nur dieser ist vom Auftragsverarbeitungsvertrag gedeckt',
    ],
    // Wichtig: Wir rufen die Gemini *Developer* API auf, nicht Vertex AI. Massgebend ist
    // deshalb der "DPA for Products Where Google is a Data Processor", nicht der Google
    // Cloud DPA. Er deckt nur den kostenpflichtigen Tarif.
    dpaUrl: 'https://business.safety.google/processorterms/',
    privacyUrl: 'https://policies.google.com/privacy',
    contact: 'legal-notices@google.com',
    enabledWhen: byIntegration('gemini'),
    cloudFunctions: ['ocr/*', 'rag/*', 'contract/summarizeContract', 'marketing/marketingAgent', 'web-extract/extractWebAddress'],
    memberNoticeDe:
      'Belege und Dokumente, die du hochgeladen hast, wurden zur automatischen Auswertung an den Dienst übermittelt. Dasselbe gilt für Texte öffentlicher Websites, auf denen du genannt bist und die dein Verein ausgelesen hat. Der Anbieter verwendet sie vertraglich nicht zur Produktverbesserung.',
  },
  {
    key: 'googletranslate',
    name: 'Google Cloud Translation (Übersetzer)',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    role: 'processor',
    category: 'saasService',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Übersetzung von Texten, die ein Mitglied im Übersetzer eingibt oder diktiert',
      'Übersetzung von Text, den die Kamera in der Live-Ansicht erkennt (nie das Bild)',
    ],
    dataClasses: ['identity', 'content'],
    retentionText: 'Texte werden vom Anbieter nicht zur Produktverbesserung genutzt; bei uns bleibt nur die Übersetzung, höchstens einen Tag und ohne Bezug zur Person',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Aufruf nur serverseitig, keine Zugangsdaten im Client',
      'Nur nach Einwilligung des Mitglieds; die Cloud Function prüft sie vor jedem Aufruf',
    ],
    // Cloud Translation ist ein Google-Cloud-Dienst: hier gilt der Cloud DPA, nicht der der Gemini Developer API.
    dpaUrl: 'https://cloud.google.com/terms/data-processing-addendum',
    privacyUrl: 'https://docs.cloud.google.com/translate/data-usage',
    contact: 'legal-notices@google.com',
    enabledWhen: byFeatureBlock('instruments'),
    cloudFunctions: ['translator', '_gateway/adapters/google-translate.ts'],
    memberNoticeDe:
      'Texte, die du im Übersetzer eingegeben oder mit der Kamera erfasst hast, wurden zum Übersetzen an Google übermittelt. Bei uns liegt höchstens einen Tag lang die Übersetzung in einem Zwischenspeicher, ohne Bezug zu dir. Der Anbieter verwendet sie vertraglich nicht zur Produktverbesserung.',
  },
  {
    key: 'regasoft',
    name: 'Regasoft / Swiss Rowing (Verbandsportal)',
    // Eine "Regasoft AG" gibt es nicht: Regasoft ist das Regatta- und Meldeportal des
    // Verbands, betrieben unter regasoft.swissrowing.ch. Vertragspartner ist deshalb der
    // Verband selbst — 2026-08-01 verifiziert.
    legalEntity: 'Schweizerischer Ruderverband (SWISS ROWING), Brünigstrasse 182a, 6060 Sarnen, CH',
    role: 'jointController',
    category: 'externalParty',
    country: 'CH',
    transferMechanism: 'domestic',
    purposes: [
      'Meldung von Mitgliedern für Regatten und Lizenzen',
      'Führung der Verbandsmitgliedschaft',
    ],
    dataClasses: ['identity', 'contact', 'membership'],
    retentionText: 'Gemäss Aufbewahrungspraxis des Verbands',
    securityMeasures: ['Verschlüsselte Übertragung', 'API-Schlüssel serverseitig im Secret Manager'],
    // Der Verband veröffentlicht keinen Auftragsverarbeitungsvertrag. Bewusst leer —
    // Prüfung 5 meldet die Lücke, damit sie schriftlich eingefordert wird.
    dpaUrl: '',
    privacyUrl: 'https://www.swissrowing.ch/de/datenschutz',
    contact: 'info@swissrowing.ch',
    enabledWhen: byIntegration('regasoft'),
    cloudFunctions: ['srv/contact.ts'],
    memberNoticeDe:
      'Über die Datenschutz-Kontaktstelle des Vereins (siehe Impressum) — wir leiten deine Anfrage an den Verband weiter. Deine Verbandsmitgliedschaft und Lizenzen werden dort eigenständig geführt.',
  },
  {
    key: 'searchch',
    name: 'search.ch (Adresssuche)',
    legalEntity: 'Swisscom Directories AG, Förrlibuckstrasse 62, 8005 Zürich, CH',
    role: 'processor',
    category: 'saasService',
    country: 'CH',
    transferMechanism: 'domestic',
    purposes: ['Nachschlagen von Adressen zu Name und Ort beim Erfassen neuer Personen'],
    // Übermittelt wird die Suchanfrage (Name + Ort), nicht der Datensatz.
    dataClasses: ['identity', 'contact'],
    retentionText: 'Suchanfragen gemäss Protokollierung des Anbieters',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'API-Schlüssel serverseitig in app-secrets, nie im Client',
      'Antworten werden serverseitig max. 1 Stunde zwischengespeichert (apiCache, nur Admin-SDK, automatische Löschung per TTL); der Suchbegriff selbst nur als Hash',
    ],
    // search.ch veröffentlicht keinen Auftragsverarbeitungsvertrag. Bewusst leer.
    dpaUrl: '',
    privacyUrl: 'https://search.ch/privacy.de.html',
    contact: 'dataprivacy@localsearch.ch',
    // Diese Integration hat als einzige bereits ein echtes Flag (personLookupEnabled);
    // die Vorhersage ehrt es, damit bestehende Mandanten nicht neu konfiguriert werden
    // müssen.
    enabledWhen: (config) =>
      config?.integrations?.['searchch'] === true || config?.personLookupEnabled === true,
    cloudFunctions: ['_gateway/adapters/searchch.ts', 'searchch/parse.ts'],
    memberNoticeDe:
      'Beim Erfassen deiner Adresse wurde eine Suchanfrage mit deinem Namen und Ort an das Verzeichnis gesendet. Übermittelt wurde nur die Anfrage, nicht dein Datensatz.',
  },
  {
    key: 'stripe',
    name: 'Stripe (Online-Zahlung der Plattformgebühren, nur bkaiser-Abrechnung)',
    legalEntity: 'Stripe Payments Europe Limited, 1 Grand Canal Street Lower, Grand Canal Dock, Dublin, D02 H210, IE',
    role: 'processor',
    category: 'saasService',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Einzug von Rechnungen und Guthaben-Aufladungen der Plattform per Karte oder PayPal',
      'Hinterlegen der Zahlungsart der Organisation für wiederkehrende Belastungen',
      'Gilt für Mandanten, die bkaiser selbst abrechnet (Selbstanmeldung); keine Mitgliederdaten',
    ],
    // Übermittelt werden Name der Organisation, Rechnungs-E-Mail, Rechnungsnummer und
    // Beträge. Karten- und PayPal-Daten erfasst und hält Stripe selbst; wir speichern nur
    // Anzeigedaten (Marke, letzte vier Ziffern, Ablauf, PayPal-E-Mail).
    dataClasses: ['identity', 'contact', 'financial'],
    retentionText: 'Gemäss Aufbewahrungspflichten des Anbieters (Zahlungs- und Geldwäschereivorschriften)',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Karten- und PayPal-Daten werden nie auf unseren Systemen verarbeitet oder gespeichert',
      'API-Schlüssel und Webhook-Geheimnis serverseitig im Secret Manager, nie im Client',
      'Webhook-Signatur wird bei jedem Ereignis geprüft',
    ],
    dpaUrl: 'https://stripe.com/legal/dpa',
    privacyUrl: 'https://stripe.com/privacy',
    contact: '',
    // Plattformebene: bkaiser ist selbst Verantwortliche ihrer Abrechnung, Stripe bearbeitet
    // in deren Auftrag. Gilt für jeden von bkaiser abgerechneten Mandanten (Selbstanmeldung),
    // ohne Mitgliederdaten; kein Mandanten-Schalter, daher kein `integrations`-Schlüssel.
    alwaysOn: true,
    cloudFunctions: ['collection/*', 'webhooks/stripe'],
    memberNoticeDe:
      'Betroffen sind nur Organisationen, die bkaiser Plattformgebühren online bezahlen, keine einzelnen Mitglieder. Zahlungsdaten liegen beim Zahlungsdienst; wende dich für eine Löschung an die Datenschutz-Kontaktstelle (siehe Impressum).',
  },
  {
    key: 'youtube',
    name: 'YouTube (eingebettete Videos, NewsCenter)',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    role: 'processor',
    category: 'saasService',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Anzeigen der Vorschaubilder und Abspielen von Videos, die der Verein im NewsCenter als Kanal eingebunden hat',
    ],
    // Client-Einbettung, keine Cloud Function dazwischen: Der Browser der Person lädt die
    // Vorschaubilder von i.ytimg.com, sobald der Video-Tab geöffnet wird, und den Player von
    // YouTube, sobald die Detailansicht eines Videos geöffnet wird (nicht erst beim Abspielen).
    dataClasses: ['log'],
    retentionText:
      'Gemäss Aufbewahrung des Anbieters; Daten fallen an, sobald der Video-Tab (Vorschaubilder) oder die Detailansicht eines Videos (Player) geöffnet wird',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Vorschaubilder ohne Referrer geladen',
      'Player wird erst in der Detailansicht eines Videos geladen',
    ],
    // Nicht verifiziert — bewusst leer, bis die Seiten geprüft sind.
    dpaUrl: '',
    privacyUrl: '',
    contact: '',
    enabledWhen: byFeatureBlock('news-center'),
    cloudFunctions: [],
    memberNoticeDe:
      'Beim Öffnen des Video-Tabs im NewsCenter wurde deine IP-Adresse beim Laden der Vorschaubilder an YouTube übermittelt, beim Öffnen eines Videos zusätzlich Wiedergabedaten.',
  },
  {
    key: 'applespeech',
    name: 'Apple (Spracherkennung in Safari)',
    // Verantwortliche für EWR, UK und Schweiz gemäss https://www.apple.com/legal/privacy/en-ww/, geprüft am 2026-12-24.
    legalEntity: 'Apple Distribution International Limited, IE',
    // Der Dienst gehört zum Browser und handelt nicht in unserem Auftrag; `jointController` ist die nächste Rolle im Modell.
    role: 'jointController',
    category: 'externalParty',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: ['Umwandeln gesprochener Wörter in Text: Diktat im Übersetzer'],
    // Client-Aufruf (Web Speech API), keine Cloud Function dazwischen: Der Browser sendet die Aufnahme direkt.
    dataClasses: ['content', 'log'],
    retentionText: 'Gemäss Anbieter werden Aufnahmen ohne Zustimmung zur Verbesserung nicht gespeichert; Angaben zur Anfrage bis zu zwei Jahre unter einer zufälligen Kennung',
    securityMeasures: [
      'Aufnahme erst nach Tippen auf das Mikrofon und nach Freigabe im Browser',
      'Der Verein speichert die Aufnahme nicht',
      'Hinweis: Je nach Gerät wird die Sprache direkt auf dem Gerät verarbeitet; Daten können auch in den USA bearbeitet werden',
    ],
    // Ein Auftragsverarbeitungsvertrag für diesen Dienst ist nicht bekannt. Bewusst leer.
    dpaUrl: '',
    privacyUrl: 'https://www.apple.com/legal/privacy/data/en/ask-siri-dictation/',
    contact: '',
    enabledWhen: byFeatureBlock('instruments'),
    cloudFunctions: [],
    memberNoticeDe:
      'Wenn du das Diktat in Safari benutzt hast, wurde deine Aufnahme zur Umwandlung in Text an Apple übermittelt. Der Verein hat die Aufnahme nicht gespeichert.',
  },
  {
    key: 'googlespeech',
    name: 'Google (Spracherkennung in Chrome)',
    // Was Chrome bei der Spracherkennung genau sendet und wie lange Google es aufbewahrt, ist nicht geprüft.
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    // Der Dienst gehört zum Browser und handelt nicht in unserem Auftrag; `jointController` ist die nächste Rolle im Modell.
    role: 'jointController',
    category: 'externalParty',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: ['Umwandeln gesprochener Wörter in Text: Diktat im Übersetzer'],
    // Client-Aufruf (Web Speech API), keine Cloud Function dazwischen: Der Browser sendet die Aufnahme direkt.
    dataClasses: ['content', 'log'],
    retentionText: 'Gemäss Aufbewahrung des Anbieters',
    securityMeasures: [
      'Aufnahme erst nach Tippen auf das Mikrofon und nach Freigabe im Browser',
      'Der Verein speichert die Aufnahme nicht',
      'Hinweis: Daten können auch in den USA bearbeitet werden',
    ],
    // Ein Auftragsverarbeitungsvertrag für diesen Dienst ist nicht bekannt. Bewusst leer.
    dpaUrl: '',
    privacyUrl: 'https://policies.google.com/privacy?hl=de',
    contact: '',
    enabledWhen: byFeatureBlock('instruments'),
    cloudFunctions: [],
    memberNoticeDe:
      'Wenn du das Diktat in Chrome benutzt hast, wurde deine Aufnahme zur Umwandlung in Text an Google übermittelt. Der Verein hat die Aufnahme nicht gespeichert.',
  },
  {
    key: 'googlemaps',
    name: 'Google Maps (Karten, 3D-Ansicht und Adressen auf der Karte)',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    // Dass Google hier nur in unserem Auftrag handelt, ist nicht belegt. Das Modell kennt keine Rolle
    // «eigenständig Verantwortlicher»; `jointController` ist die nächste, wie bei swisstopo.
    role: 'jointController',
    category: 'externalParty',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Anzeigen von Strassenkarten, Satellitenbildern und der 3D-Ansicht im Reisetagebuch sowie von Karten mit Orten des Vereins',
      'Finden einer Postadresse auf der Karte',
    ],
    // Karten und 3D-Ansicht: das Gerät lädt die Bilder direkt (tile.googleapis.com, maps.googleapis.com); Google sieht
    // IP-Adresse und Kartenausschnitt (`log`). In der 3D-Ansicht zeichnet Googles Programm im Browser die Orte, Titel und
    // den Reiseweg des Reisetagebuchs (`content`); ob es davon etwas an Google überträgt, ist nicht geprüft.
    // Adressen: die Cloud Function `geocodeAddress` sendet den Text der Postadresse (`contact`), ohne Namen.
    // `convertLocation` sendet nur Orte des Vereins; `getTimezone` (Uhr, Spec 3.65) nur die Koordinaten eines Orts.
    dataClasses: ['contact', 'content', 'log'],
    retentionText:
      'Gemäss Aufbewahrung des Anbieters; Daten fallen an, sobald eine Google-Karte oder die 3D-Ansicht geöffnet oder eine Adresse auf der Karte gesucht wird',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Die 3D-Ansicht wird erst geladen, wenn jemand sie öffnet',
      'Adressen: Nur der Adresstext wird gesendet, ohne Namen oder Kennung der Person',
      'Hinweis: Das Gerät lädt die Karten direkt von Google und übermittelt dabei IP-Adresse und Kartenausschnitt; Daten können auch in den USA bearbeitet werden',
    ],
    // Nicht verifiziert — bewusst leer, bis die Seiten geprüft sind.
    dpaUrl: '',
    privacyUrl: '',
    contact: '',
    // Adressen gehören zum Block «subject», Karten zeigen auch andere Blöcke.
    enabledWhen: (config) => ['subject', 'journal', 'trip', 'mobility'].some((blockId) => byFeatureBlock(blockId)(config)),
    cloudFunctions: ['location/convertLocation', 'location/geocodeAddress', 'location/getTimezone'],
    memberNoticeDe:
      'Beim Öffnen von Google-Karten und der 3D-Ansicht wurden deine IP-Adresse und der angezeigte Kartenausschnitt an Google übermittelt. Wurde deine Postadresse auf der Karte gesucht, ging der Text der Adresse ohne deinen Namen an Google.',
  },
  {
    key: 'pingen',
    name: 'Pingen (Druck und Versand von Briefen)',
    legalEntity: 'Pingen GmbH, Badenerstrasse 47, 8004 Zürich, CH',
    role: 'processor',
    category: 'saasService',
    country: 'CH',
    transferMechanism: 'domestic',
    purposes: [
      'Druck und Versand von Briefen (Postversand), die ein Verein aus der Mitteilungszentrale in Auftrag gibt',
    ],
    // Übermittelt wird der fertige Brief als PDF: Empfängername und Postadresse stehen im Adressfenster,
    // dazu der Brieftext. Die Webhook-Ereignisse von Pingen enthalten keine Personendaten; eine dort
    // gemeldete korrigierte Adresse wird nie gespeichert. bkaiser zahlt für alle Mandanten aus einem
    // vorausbezahlten Konto bei Pingen (eine Organisation) und verrechnet den Mandanten den Versand.
    dataClasses: ['identity', 'contact', 'content'],
    retentionText:
      'Solange die Geschäftsbeziehung besteht, längstens bis 18 Monate nach Abschluss des Auftrags (Datenschutzerklärung des Anbieters)',
    securityMeasures: [
      'TLS-verschlüsselte Übertragung',
      'Zugangsdaten und Webhook-Signaturschlüssel serverseitig im Secret Manager, nie im Client',
      'Webhook-Signatur wird bei jedem Ereignis geprüft',
      'Adresse und Briefinhalt gelangen nur mit dem Versandauftrag zu Pingen, nie in Ereignisprotokolle',
    ],
    // Pingen veröffentlicht keinen Auftragsverarbeitungsvertrag (Datenschutzerklärung geprüft am 2026-11-09;
    // sie verweist nur auf eine Liste der Unterauftragnehmer). Bewusst leer: Prüfung 5 meldet die Lücke,
    // der Vertrag ist bei Pingen anzufordern.
    dpaUrl: '',
    privacyUrl: 'https://www.pingen.ch/en/privacy-policy/',
    contact: 'dsgvo@pingen.com',
    // Kein Mandanten-Schalter: jeder Mandant mit der Mitteilungszentrale kann Briefe versenden.
    enabledWhen: byFeatureBlock('subject'),
    cloudFunctions: ['pingen/quoteMailingLetters', 'pingen/onSendingCreated', 'webhooks/pingen'],
    memberNoticeDe:
      'Wenn der Verein dir einen Brief per Post schickt, wurden dein Name und deine Postadresse zusammen mit dem Brief an den Druck- und Versanddienst übermittelt. Ein bereits versandter Brief lässt sich nicht zurückholen. Der Dienst löscht seine Daten nach eigener Frist, spätestens 18 Monate nach Abschluss des Auftrags.',
  },
  {
    key: 'swisstopo',
    name: 'swisstopo (amtliches Gebäudeadressverzeichnis, Adress- und Ortssuche, Karten, Geländehöhen)',
    // Adresse und Datenschutzkontakt: Seite «Rechtliches» von swisstopo, geprüft am 2026-11-19.
    legalEntity: 'Bundesamt für Landestopografie swisstopo, Seftigenstrasse 264, 3084 Wabern, CH',
    // Ein Bundesamt, das den Dienst auf eigener gesetzlicher Grundlage betreibt (GeoIV), nicht in
    // unserem Auftrag: Es bestimmt über seine Protokolle selbst. Das Modell kennt keine Rolle
    // «eigenständig Verantwortlicher»; `jointController` ist die nächste («eigene Zwecke»).
    role: 'jointController',
    category: 'externalParty',
    country: 'CH',
    transferMechanism: 'domestic',
    purposes: [
      'Suchen und Prüfen von Schweizer Wohnadressen beim Erfassen eines Umzugs',
      'Zuordnen bestehender Postadressen zum amtlichen Gebäudeadressverzeichnis (einmalige Übernahme und Prüfung bei jeder Änderung)',
      'Suchen von Orten in der Schweiz',
      'Ermitteln der Geländehöhen entlang einer aufgezeichneten Strecke und an den Orten eines Reisetagebuchs (3D-Ansicht)',
      'Anzeigen von Landeskarten und Luftbildern',
    ],
    // Adresssuche: übermittelt wird nur Text einer Adresse (Strasse, Nummer, PLZ, Ort) als Suchbegriff —
    // nie ein Name, nie eine Personen-ID. Die Anfrage geht von unseren Cloud Functions aus, nicht vom Gerät.
    // Ortssuche (`searchPlaces`): nur der eingegebene Suchtext, ebenfalls über unsere Cloud Functions.
    // Geländehöhen (`getTerrainElevations`): bis zu 100 Punkte einer aufgezeichneten Strecke (`content`), wenn sie
    // ganz in der Schweiz liegt; sonst und als Ausweg geht die Anfrage an Open-Meteo, nicht an swisstopo.
    // Karten und Luftbilder: die Kacheln (wmts.geo.admin.ch) lädt das Gerät direkt; swisstopo sieht dabei
    // die IP-Adresse und den angezeigten Kartenausschnitt (`log`).
    dataClasses: ['contact', 'content', 'log'],
    retentionText:
      'Gemäss swisstopo werden Verbindungsdaten (IP-Adresse, Zeitpunkt, Anfrage) aufgrund der gesetzlichen Pflicht (BÜPF) sechs Monate aufbewahrt; ob dies für den Geodienst gleich gilt, ist dort nicht ausdrücklich festgehalten',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Adresssuche: Nur der Adresstext wird gesendet, ohne Namen oder Kennung der Person',
      'Ortssuche: Nur der eingegebene Suchtext wird gesendet, ohne Namen oder Kennung der Person',
      'Geländehöhen: Höchstens 100 Punkte der Strecke werden gesendet, ohne Namen, Kennung oder Zeitangaben; zwischengespeichert werden nur Distanzen und Höhen, keine Koordinaten',
      'Adresssuche, Ortssuche und Geländehöhen: Anfragen laufen über unsere Cloud Functions, die IP-Adresse des Mitglieds erreicht swisstopo dabei nicht',
      'Karten und Luftbilder: Das Gerät lädt die Bilder direkt von swisstopo und übermittelt dabei IP-Adresse und Kartenausschnitt, aber weder Namen noch Kennung der Person',
      'Adresssuche: Antworten werden nur im Speicher der Function kurz zwischengespeichert',
    ],
    // swisstopo veröffentlicht keinen Auftragsverarbeitungsvertrag (kein Auftragsverhältnis, offene
    // Behördendaten mit Nutzungsbedingungen der BGDI). Bewusst leer.
    dpaUrl: '',
    privacyUrl: 'https://www.swisstopo.admin.ch/de/rechtliches',
    contact: 'datenschutz@swisstopo.ch',
    // Kein Mandanten-Schalter: die Adressen gehören zum Block «subject», wie bei Pingen. Karten zeigen auch
    // andere Blöcke; alle Mandanten haben «subject», der Eintrag erscheint also überall.
    enabledWhen: byFeatureBlock('subject'),
    cloudFunctions: [
      'address/searchSwissAddress',
      'address/recordPostalMove',
      'replication/onAddressChange',
      'address/migratePostalResidences',
      '_gateway/searchPlaces',
      'elevation/getTerrainElevations',
    ],
    memberNoticeDe:
      'Beim Erfassen oder Prüfen deiner Postadresse wurde der Adresstext (Strasse, Nummer, PLZ, Ort) ohne deinen Namen an das Adressverzeichnis des Bundes gesendet. Bei einer Ortssuche wurde dein Suchtext, beim Ermitteln der Höhen einer aufgezeichneten Strecke wurden einzelne Punkte dieser Strecke ohne deinen Namen an swisstopo gesendet. Beim Anzeigen einer Karte oder eines Luftbilds von swisstopo wurden deine IP-Adresse und der Kartenausschnitt direkt an swisstopo übermittelt. Dort bleibt nur das Verbindungsprotokoll nach den Fristen des Bundes.',
  },
  {
    key: 'openmeteo',
    name: 'Open-Meteo (Geländehöhen und Wetter)',
    // Firma, Adresse, Kontakt und Datenschutzhinweis: Seite «Terms», geprüft am 2026-12-18.
    legalEntity: 'OpenMeteo GmbH, Hintere Schilligmatte 6, 6463 Bürglen (UR), CH',
    // Open-Meteo bezeichnet sich selbst als eigenständig Verantwortliche («independent data controller»);
    // `jointController` ist die nächste Rolle im Modell, wie bei swisstopo.
    role: 'jointController',
    category: 'externalParty',
    country: 'CH',
    // Empfängerin ist eine Schweizer Firma. Ihre Server stehen laut Preisseite in Europa und Nordamerika;
    // welcher eine Anfrage beantwortet, ist nicht angegeben. Darum steht es ausdrücklich in `securityMeasures`.
    transferMechanism: 'domestic',
    purposes: [
      'Ermitteln der Geländehöhen aufgezeichneter Strecken und von Orten, wenn sie ausserhalb der Schweiz liegen oder swisstopo keine ausreichende Antwort liefert',
      'Abrufen des gemessenen Wetters zu Ort und Tag eines Tagebucheintrags',
      'Abrufen der Wettervorhersage für Orte, die ein Mitglied auf seiner Wetterseite hinzufügt',
    ],
    // Strecken: bis zu 100 Punkte je Anfrage. Tagebuch: Koordinaten des Ortes und Datum. Beides über unsere Cloud
    // Functions, ohne Name und Personen-ID. Die Wettervorhersage (`weatherFetch`) sendet nur Koordinaten
    // der Orte, die der Verein dafür markiert hat — keine Personendaten. Orte, die ein Mitglied selbst hinzufügt
    // (`addWeatherPlace`, Koordinaten oder Kartenpunkt), können private Orte sein und zählen darum hier mit.
    dataClasses: ['content'],
    retentionText:
      'Gemäss Open-Meteo können die Server-Protokolle Koordinaten enthalten; sie werden nach 90 Tagen gelöscht',
    securityMeasures: [
      'Verschlüsselte Übertragung',
      'Nur Koordinaten und beim Wetter das Datum werden gesendet, ohne Namen oder Kennung der Person',
      'Anfragen laufen über unsere Cloud Functions, die IP-Adresse des Mitglieds erreicht Open-Meteo nicht',
      'Strecken in der Schweiz gehen zuerst an swisstopo',
      'Hinweis: Die Server von Open-Meteo stehen gemäss Anbieter in Europa und Nordamerika',
    ],
    // Auf den geprüften Seiten ist kein Auftragsverarbeitungsvertrag veröffentlicht. Bewusst leer.
    dpaUrl: '',
    // Der Datenschutzhinweis steht auf der Seite mit den Nutzungsbedingungen, eine eigene Seite gibt es nicht.
    privacyUrl: 'https://open-meteo.com/en/terms',
    contact: 'info@open-meteo.com',
    enabledWhen: (config) => ['tracker', 'journal', 'diary', 'weather'].some((blockId) => byFeatureBlock(blockId)(config)),
    // `weather/addWeatherPlace` (2026-12-21): coordinates a member typed or tapped on the map may be a private spot.
    cloudFunctions: ['elevation/getTerrainElevations', 'diary/fetchDiaryWeather', 'weather/addWeatherPlace'],
    memberNoticeDe:
      'Für die Höhen aufgezeichneter Strecken, für das Wetter in Tagebucheinträgen und für die Orte deiner Wetterseite wurden Koordinaten, beim Wetter auch das Datum, ohne deinen Namen an den Schweizer Wetterdienst Open-Meteo gesendet. Seine Protokolle werden nach 90 Tagen gelöscht.',
  },
  {
    key: 'infomaniak',
    name: 'Infomaniak (E-Mail-Weiterleitungen und Domains)',
    legalEntity: 'Infomaniak Network SA, Genf, CH',
    role: 'processor',
    category: 'saasService',
    country: 'CH',
    transferMechanism: 'domestic',
    purposes: [
      'E-Mail-Weiterleitungen für Amts- und Gruppenadressen (zum Beispiel praesident@verein.ch)',
      'Verwaltung der Domains der Mandanten',
    ],
    // Übermittelt wird die bevorzugte E-Mail-Adresse der aktuellen Amtsinhaberin oder des Amtsinhabers als
    // Weiterleitungsziel; bei Gruppenadressen die Adressen der Mitglieder mit E-Mail-Freigabe «eingeschränkt»
    // oder «öffentlich» (nicht «geschützt»). Die Zuordnung (`mailAliases`) selbst speichert keine Zieladressen.
    dataClasses: ['contact'],
    retentionText:
      'Solange die Weiterleitung besteht; sie wird gelöscht, wenn das Amt unbesetzt, die Funktion deaktiviert oder archiviert wird',
    securityMeasures: [
      'TLS-verschlüsselte Übertragung',
      'API-Schlüssel serverseitig im Secret Manager, nie im Client',
      'Datenhaltung in der Schweiz',
      'Ziele werden bei jedem Abgleich neu aus den Adressen berechnet und nirgends zusätzlich gespeichert',
    ],
    // Infomaniak-Seiten zu Auftragsverarbeitung und Datenschutz nicht geprüft — bewusst leer, bis sie geöffnet
    // und bestätigt sind. Prüfung 5 meldet die Lücke.
    dpaUrl: '',
    privacyUrl: '',
    contact: '',
    // Kein Schalter in `integrations`: Infomaniak wird erst genutzt, wenn der Mandant ein Mail-Hosting hat (`mailHostingId`).
    // Ohne Hosting geht nie eine Adresse dorthin.
    enabledWhen: (config) => typeof config?.mailHostingId === 'string' && config.mailHostingId.trim() !== '',
    cloudFunctions: ['infomaniak/onResponsibilityDocWritten', 'nightlyMaintenance', 'infomaniak/resendMailAliasConfirmation'],
    memberNoticeDe:
      'Wenn du ein Amt innehast, wurde deine bevorzugte E-Mail-Adresse als Weiterleitungsziel der Amtsadresse an den Schweizer Mail-Dienst Infomaniak übermittelt; die Weiterleitung endet, wenn du das Amt abgibst. Bist du Mitglied einer Gruppe mit Gruppenadresse, wird deine Adresse nur verwendet, wenn deine E-Mail-Freigabe «eingeschränkt» oder «öffentlich» ist; bei «geschützt» wird sie nicht verwendet.',
  },
  {
    key: 'gdrive',
    name: 'Google Drive (verknüpfte Google-Dokumente)',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    role: 'processor',
    category: 'saasService',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Ein Mitglied verknüpft eigene Google-Dokumente (Docs, Sheets, Slides, PDF) mit einem Ordner; der Verein legt davon PDF-Kopien als Dokumente ab',
    ],
    // Gespeichert wird je Verbindung die E-Mail-Adresse des Google-Kontos, je Verknüpfung die Dateikennung, der Titel und
    // der Dateityp. Die PDF-Kopien liegen als Dokumente im Speicher des Mandanten. Der Zugriff beschränkt sich auf die Dateien,
    // die das Mitglied im Google-Dateiauswahldialog selbst wählt (Berechtigung drive.file).
    dataClasses: ['identity', 'content'],
    retentionText:
      'PDF-Kopien folgen dem normalen Lebenszyklus der Dokumente im Ordner; das Zugriffstoken wird beim Trennen der Verbindung gelöscht (und bei Google widerrufen); eine noch nicht bestätigte Google-Anmeldung verfällt nach 10 Minuten',
    securityMeasures: [
      'TLS-verschlüsselte Übertragung',
      'Zugriffstoken mit AES-256-GCM verschlüsselt, nur serverseitig lesbar, nie im Client',
      'Nur die vom Mitglied gewählten Dateien (drive.file), kein Zugriff auf das übrige Google Drive',
      'Mitglieder verwalten und trennen nur ihre eigenen Verbindungen',
    ],
    dpaUrl: 'https://business.safety.google/processorterms/',
    privacyUrl: 'https://policies.google.com/privacy',
    contact: 'legal-notices@google.com',
    // Kein Schalter in `integrations`: der Datenfluss entsteht erst, wenn ein Mitglied sein Google-Konto verbindet.
    enabledWhen: byFeatureBlock('externalDocs'),
    cloudFunctions: ['external-doc/externalDoc', 'external-doc/externalDocOauth', 'external-doc/externalDocSync', 'webhooks/gdrive'],
    memberNoticeDe:
      'Wenn du dein Google-Konto verbunden hast, speichert der Verein die E-Mail-Adresse deines Kontos und von dir gewählte Dokumente (Titel, Dateikennung) sowie PDF-Kopien davon. Mit «Trennen» löschen wir den gespeicherten Zugriff und bitten Google, ihn zu widerrufen; bereits abgelegte PDF-Kopien bleiben als Dokumente im Ordner.',
  },
  {
    key: 'gcalendar',
    name: 'Google Kalender (Kalender synchronisieren)',
    legalEntity: 'Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, IE',
    // Das Mitglied verbindet sein eigenes, meist privates Google-Konto: Für dessen Inhalte gilt Googles eigene
    // Datenschutzerklärung, nicht ein Auftragsverarbeitungsvertrag mit uns. Das Modell kennt keine Rolle
    // «eigenständig Verantwortlicher»; `jointController` ist die nächste, wie bei swisstopo.
    role: 'jointController',
    category: 'externalParty',
    country: 'IE',
    transferMechanism: 'adequacyDecision',
    purposes: [
      'Ein Mitglied lässt seine Vereinstermine in einen von der App angelegten Kalender in seinem eigenen Google-Konto schreiben (nur in Richtung Google)',
    ],
    // Je Termin: Titel, Zeit, Ort, Beschreibung, Namen der Organisierenden, die 10 neuesten Kommentare mit Namen (auch
    // anderer Mitglieder), Link in die App. Keine Teilnehmerliste. Von Google kommt die E-Mail-Adresse des Kontos.
    dataClasses: ['identity', 'communication', 'content'],
    retentionText:
      'Termine der letzten 3 und nächsten 12 Monate, solange verbunden. Beim «Trennen» versucht die App, den angelegten Kalender zu löschen. Bleibt er bestehen, etwa weil der Zugriff schon bei Google entzogen war, löscht ihn das Mitglied dort selbst',
    securityMeasures: [
      'TLS-verschlüsselte Übertragung',
      'Zugriffstoken mit AES-256-GCM unter einem eigenen Schlüssel verschlüsselt, nur serverseitig lesbar, nie im Client',
      'Zugriff nur auf Kalender, die die App selbst angelegt hat (calendar.app.created), nicht auf die übrigen Kalender',
      'Mitglieder verbinden und trennen nur ihre eigene Verbindung',
      'Hinweis: Bei privaten Google-Konten gilt keine EU-Datenregion; Daten können auch in den USA bearbeitet werden',
    ],
    // Kein Auftragsverarbeitungsvertrag für private Google-Konten. Bewusst leer.
    dpaUrl: '',
    privacyUrl: 'https://policies.google.com/privacy',
    contact: 'legal-notices@google.com',
    // Der Block ist `beta` und ohne Eintrag in `enabledFeatures` aus: kein Rückfall auf «an» wie `byFeatureBlock`.
    enabledWhen: (config) => config?.enabledFeatures?.includes('calendarsync') === true,
    cloudFunctions: ['calendar/google-sync/*', 'nightlyMaintenance', 'halfHourlyJobs'],
    memberNoticeDe:
      'Wenn du «Kalender synchronisieren» benutzt hast, stehen deine Vereinstermine samt Kommentaren in einem eigenen Kalender in deinem Google-Konto. Beim Löschen trennen wir die Verbindung und versuchen, diesen Kalender zu löschen. Hattest du den Zugriff schon bei Google entzogen, lösche den Kalender dort selbst.',
  },
] as const;

/**
 * Every catalogue key that is gated by `AppConfig.integrations`. Audit check 6 compares
 * the tenant's enabled keys against this set: a key switched on that is not here has no
 * register entry, which is register drift and an error finding.
 *
 * Always-on entries are deliberately excluded — they need no flag.
 */
export const INTEGRATION_KEYS: readonly string[] = PROCESSOR_CATALOGUE
  .filter((p) => !p.alwaysOn)
  .map((p) => p.key);

/**
 * The services that only their key of `AppConfig.integrations` puts into the register: their key and name. Not the same
 * list as {@link INTEGRATION_KEYS}: an entry that a feature block or a flag of its own (`personLookupEnabled`) turns on
 * would stay listed with its key off, so a switch for it would not say the truth. Asked of the predicates themselves.
 */
export const INTEGRATION_SWITCHES: readonly { readonly key: string; readonly name: string }[] = PROCESSOR_CATALOGUE
  .filter((p) => {
    const isOn = (config: Partial<AppConfig>): boolean => p.enabledWhen?.(config as AppConfig) === true;
    // on by its key alone, and off without it while every block (no `enabledFeatures`) and the one other flag are on
    return !p.alwaysOn && isOn({ integrations: { [p.key]: true }, enabledFeatures: [] }) && !isOn({ integrations: {}, personLookupEnabled: true });
  })
  .map(({ key, name }) => ({ key, name }));
