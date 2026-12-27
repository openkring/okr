/**
 * Spec 1.137 — how a service reports its status. `none` = link only, no live status.
 * `internal` = our own check, read from a result document instead of a feed (spec 1.143).
 */
export type StatusSource = 'betterstack' | 'statuspage' | 'instatus' | 'google' | 'apple' | 'gatus' | 'internal' | 'none';

/** Spec 1.143: the receiver self-test row and its one part. */
export const WEBHOOK_RECEIVER_SERVICE_ID = 'webhook-receiver';
export const WEBHOOK_RECEIVER_PART = 'Selbsttest';

/** Spec 1.150: the Pingen row (letters). Internal: balance via the Pingen API, last webhook and self-test from our own data. */
export const PINGEN_SERVICE_ID = 'pingen';
export const PINGEN_PART_BALANCE = 'Guthaben';
export const PINGEN_PART_LAST_WEBHOOK = 'Letzter Webhook';
export const PINGEN_PART_SELFTEST = 'Webhook-Selbsttest';

/** Spec 1.186: the Infomaniak row (mail aliases and domains). Internal: one list call on the scs mail hosting. */
export const INFOMANIAK_SERVICE_ID = 'infomaniak';
export const INFOMANIAK_PART_API = 'Erreichbarkeit';

export type StatusLevel = 'ok' | 'degraded' | 'down' | 'maintenance' | 'unknown';

export interface StatusPart {
  /** Shown on the page, and the name matched in the feed. */
  label: string;
  /** Narrows the service's own blocks; absent = always with the service. */
  featureBlocks?: string[];
}

export interface StatusService {
  id: string;
  name: string;
  /** '' when the provider has no status page. Never invent one. */
  statusUrl: string;
  source: StatusSource;
  feedUrl?: string;
  /** Google only: its product list. An incidents feed alone cannot tell that a label no longer exists. */
  catalogUrl?: string;
  /** Shown when ANY of these is on. */
  featureBlocks: string[];
  parts: StatusPart[];
}

export interface StatusHistoryDay {
  day: string;
  status: string;
}

export interface PartStatus {
  level: StatusLevel;
  /** A short fact shown beside the part (balance, date of the last event). Never personal data. */
  detail?: string;
  history?: StatusHistoryDay[];
}

export interface ServiceStatus {
  parts: Record<string, PartStatus>;
}

/** What `getServiceStatus` returns. Nothing in it is tenant-specific: the page does the filtering. */
export interface ServiceStatusResult {
  checkedAt: string;
  services: Record<string, ServiceStatus>;
}

function live(
  id: string,
  name: string,
  statusUrl: string,
  source: StatusSource,
  feedUrl: string,
  featureBlocks: string[],
  parts: (string | StatusPart)[],
  catalogUrl?: string,
): StatusService {
  return {
    id, name, statusUrl, source, feedUrl, featureBlocks,
    ...(catalogUrl ? { catalogUrl } : {}),
    parts: parts.map(p => (typeof p === 'string' ? { label: p } : p)),
  };
}

function linkOnly(id: string, name: string, statusUrl: string, featureBlocks: string[]): StatusService {
  return { id, name, statusUrl, source: 'none', featureBlocks, parts: [] };
}

/**
 * Every external service the platform calls, whether or not personal data goes there
 * (`privacy-model` rule 4). `auth` and `geo` are core blocks, so those rows show for every tenant.
 * `parts` lists only what we use: a provider-wide incident that does not touch them is not ours.
 * Display order = array order, problems first (`sortByProblem`).
 */
export const AOC_STATUS_SERVICES: readonly StatusService[] = [
  live('kring', 'kring', 'https://status.kring.ch', 'betterstack', 'https://status.kring.ch/index.json', ['auth'], [
    'Frontend App',
    'Firebase Cloud Functions',
    { label: 'Matrix Server', featureBlocks: ['chat'] },
  ]),
  live('github', 'GitHub', 'https://www.githubstatus.com', 'statuspage', 'https://www.githubstatus.com/api/v2/summary.json', ['auth'], [
    'Git Operations',
    'Actions',
  ]),
  live('firebase', 'Firebase', 'https://status.firebase.google.com', 'google', 'https://status.firebase.google.com/incidents.json', ['auth'], [
    'Hosting',
    'Authentication',
    'Cloud Messaging',
    'Cloud Storage',
    'App Check',
  ], 'https://status.firebase.google.com/products.json'),
  live('googleCloud', 'Google Cloud', 'https://status.cloud.google.com', 'google', 'https://status.cloud.google.com/incidents.json', ['auth'], [
    'Cloud Firestore',
    'Google Cloud Functions',
    'Cloud Run',
    'Google Cloud Scheduler',
    'Secret Manager',
    { label: 'Cloud Translation', featureBlocks: ['instruments'] },
  ], 'https://status.cloud.google.com/products.json'),
  live('imgix', 'imgix', 'https://status.imgix.com', 'statuspage', 'https://status.imgix.com/api/v2/summary.json', ['auth'], [
    'Rendering Infrastructure',
    'Content Delivery Network',
    'Google Cloud Storage',
  ]),
  live('sentry', 'Sentry', 'https://status.sentry.io', 'statuspage', 'https://status.sentry.io/api/v2/summary.json', ['auth'], [
    'EU Error Ingestion',
    'EU Errors Alerting',
    'Dashboard',
  ]),
  live('apple', 'Apple', 'https://developer.apple.com/system-status/', 'apple', 'https://www.apple.com/support/systemstatus/data/developer/system_status_en_US.js', ['auth'], [
    'APNS',
    'App Attest',
  ]),
  live('googleMaps', 'Google Maps', 'https://status.cloud.google.com/maps-platform/', 'google', 'https://status.cloud.google.com/maps-platform/incidents.json', ['geo'], [
    'Maps JavaScript API',
    'Maps Tile API',
    'Geocoding API',
    'Places API',
  ], 'https://status.cloud.google.com/maps-platform/products.json'),
  // Shared by every tenant; shown wherever a feature receives webhooks (email delivery, e-signing).
  { id: WEBHOOK_RECEIVER_SERVICE_ID, name: 'Webhook-Empfang', statusUrl: '', source: 'internal', featureBlocks: ['auth', 'esign'], parts: [{ label: WEBHOOK_RECEIVER_PART }] },
  // Pingen (print and post). Shown where letters are sent (the mailing block); status page link verified 2026-11-09.
  { id: PINGEN_SERVICE_ID, name: 'Pingen', statusUrl: 'https://status.pingen.com', source: 'internal', featureBlocks: ['subject'], parts: [
    { label: PINGEN_PART_BALANCE }, { label: PINGEN_PART_LAST_WEBHOOK }, { label: PINGEN_PART_SELFTEST },
  ] },
  // Infomaniak (mail forwarding of role addresses, domains). Shown with the relationship block (responsibilities); status page verified 2026-11-29.
  { id: INFOMANIAK_SERVICE_ID, name: 'Infomaniak', statusUrl: 'https://infomaniakstatus.com', source: 'internal', featureBlocks: ['relationship'], parts: [{ label: INFOMANIAK_PART_API }] },
  linkOnly('mailtrap', 'Mailtrap', 'https://status.mailtrap.info', ['auth']),
  // Block 'auth' is a core block, so the row shows for every tenant (mailtrap precedent).
  linkOnly('stripe', 'Stripe', 'https://status.stripe.com', ['auth']),
  // Capawesome (Live Updates of the native apps, spec 1.10 §9). UptimeRobot page, no feed we read; verified 2026-12-18.
  linkOnly('capawesome', 'Capawesome', 'https://status.capawesome.io', ['auth']),
  linkOnly('googleAnalytics', 'Google Analytics', '', ['consent']),
  linkOnly('gemini', 'Gemini', 'https://aistudio.google.com/status', ['cms', 'finance', 'contracts', 'business', 'subject']),
  // OSV.dev (spec 1.199, checkFunctionPackages): publishes no status page (checked osv.dev 2026-12-06). It receives package
  // names and versions only, so it is no processor and has no PROCESSOR_CATALOGUE entry; the `aoc` block is core, so every tenant's /aoc/status page shows this row although only the operator can run the check.
  linkOnly('osv', 'OSV.dev', '', ['aoc']),
  // MaxMind GeoLite2 (spec 1.228, refreshGeoDatabases): status page checked 2026-12-14 (status.maxmind.com, reachable). Only the download
  // call leaves the platform (account id + licence key); no personal data is sent, so it is no processor and has no PROCESSOR_CATALOGUE entry.
  // The `aoc` block is core, so every tenant's /aoc/status page shows this row although only the operator sees the security events.
  linkOnly('maxmind', 'MaxMind GeoLite2', 'https://status.maxmind.com', ['aoc']),
  // Speech recognition of the browser (spec 5.12 voice search, translator dictation): Safari uses Apple's service, Chrome Google's.
  // Apple's page verified 2026-12-24. Google publishes no status for the recognition in Chrome.
  linkOnly('appleSpeech', 'Apple Spracherkennung', 'https://www.apple.com/support/systemstatus/', ['trip', 'instruments']),
  linkOnly('googleSpeech', 'Google Spracherkennung (Chrome)', '', ['trip', 'instruments']),
  linkOnly('swisstopo', 'swisstopo', 'https://docs.geo.admin.ch/page/status-page.html', ['geo', 'subject']),
  linkOnly('openStreetMap', 'OpenStreetMap', '', ['geo']),
  // Spec 1.240: the tenant chooses the feed address, so there is no provider status page. No personal data is sent.
  linkOnly('calendarFeeds', 'vom Tenant gewählte Kalender-Feeds (kein Personendatenversand)', '', ['calevent']),
  linkOnly('what3words', 'what3words', '', ['geo']),
  linkOnly('searchCh', 'search.ch', '', ['subject']),
  linkOnly('zefix', 'Zefix', '', ['subject']),
  linkOnly('youtube', 'YouTube', '', ['news-center']),
  // Google Drive documents (plan 2026-12-12, external office integration): Google's Workspace status dashboard, verified 2026-12-12.
  linkOnly('gdrive', 'Google Drive', 'https://www.google.com/appsstatus/dashboard/', ['externalDocs']),
  // Calendar sync (spec 1.244): Google Calendar is listed on the Workspace status dashboard, verified 2026-12-27.
  linkOnly('gcalendar', 'Google Kalender', 'https://www.google.com/appsstatus/dashboard/', ['calendarsync']),
  live('bexio', 'bexio', 'https://www.bexio-status.com', 'statuspage', 'https://bexio.statuspage.io/api/v2/summary.json', ['finance'], ['API']),
  linkOnly('snb', 'Schweizerische Nationalbank', '', ['finance']),
  live('deepcloud', 'DeepCloud', 'https://status.deepcloud.swiss', 'instatus', 'https://status.deepcloud.swiss/v2/components.json', ['esign'], [
    'DeepSign',
    'Swisscom Trust Services',
  ]),
  // Own Jitsi server (meet.kring.ch) on a rented Hostinger VPS in Frankfurt (spec 1.184). Hostinger's page
  // has no VPS component, so the row reads the data centre the server runs in; status page link verified 2026-11-29.
  live('jitsi', 'Hostinger (Video-Sitzungen)', 'https://statuspage.hostinger.com', 'statuspage', 'https://statuspage.hostinger.com/api/v2/summary.json', ['calevent'], [
    'DE Datacenter',
  ]),
  linkOnly('etke', 'etke.cc', '', ['chat']), // its Matrix server is covered by the kring row
  linkOnly('openMeteo', 'Open-Meteo', 'https://status.open-meteo.com', ['weather']),
  linkOnly('rainViewer', 'RainViewer', 'https://status.rainviewer.com', ['weather']),
  live('opensky', 'OpenSky', 'https://status.opensky-network.org', 'gatus', 'https://status.opensky-network.org/api/v1/endpoints/statuses', ['mobility'], ['API']),
  // adsb.lol (air traffic map, through `getAirTraffic`): publishes no status page link on its site (checked 2026-12-23).
  linkOnly('adsblol', 'adsb.lol', '', ['mobility']),
  linkOnly('aviationstack', 'aviationstack', 'https://status.aviationstack.com', ['mobility']),
  linkOnly('openTransportData', 'Open Transport Data', 'https://status.opentransportdata.swiss', ['mobility', 'trip']),
  linkOnly('regasoft', 'Regasoft', '', ['relationship']),
  linkOnly('lindas', 'Energiedaten des Bundes (LINDAS)', '', ['energy']),
  linkOnly('geoimpact', 'geoimpact', '', ['energy']),
  linkOnly('nasaGibs', 'NASA GIBS', '', ['journal']),
  linkOnly('protomaps', 'Protomaps', '', ['journal']),
  // Embedded webcam and route map of the ship (bkg Schiffscockpit). No status page: status.panomax.com is a catch-all of the webcam app (checked 2026-12-27).
  linkOnly('panomax', 'Panomax (Webcam)', '', ['journal']),
  // Embedded map of the visited sites in Antarctica (bkg Landungsstellen). Status page checked 2026-12-27.
  linkOnly('arcgis', 'ArcGIS Online (Esri)', 'https://status.arcgis.com', ['journal']),
];

type IsEnabled = (block: string) => boolean;

/** Worst first. */
const LEVEL_ORDER: readonly StatusLevel[] = ['down', 'degraded', 'maintenance', 'unknown', 'ok'];

const PROBLEM_LEVELS: readonly (StatusLevel | 'none')[] = ['down', 'degraded', 'maintenance'];

export function visibleStatusServices(services: readonly StatusService[], isEnabled: IsEnabled): StatusService[] {
  return services.filter(s => s.featureBlocks.some(isEnabled));
}

export function visibleParts(service: StatusService, isEnabled: IsEnabled): StatusPart[] {
  return service.parts.filter(p => !p.featureBlocks || p.featureBlocks.some(isEnabled));
}

/** The worst of the VISIBLE parts: a Matrix outage must not colour kring for a tenant without chat. */
export function serviceLevel(service: StatusService, status: ServiceStatus | undefined, isEnabled: IsEnabled): StatusLevel | 'none' {
  if (service.source === 'none') return 'none';
  const levels = visibleParts(service, isEnabled).map(p => status?.parts[p.label]?.level ?? 'unknown');
  return LEVEL_ORDER.find(level => levels.includes(level)) ?? 'unknown';
}

/** Problems first, worst on top; everything else keeps its order. `sort` is stable. */
export function sortByProblem(services: readonly StatusService[], result: ServiceStatusResult | undefined, isEnabled: IsEnabled): StatusService[] {
  const rank = (service: StatusService): number => {
    const index = PROBLEM_LEVELS.indexOf(serviceLevel(service, result?.services[service.id], isEnabled));
    return index === -1 ? PROBLEM_LEVELS.length : index;
  };
  return [...services].sort((a, b) => rank(a) - rank(b));
}

/** How many of these services report a problem or an unknown state. Link-only services count for neither. */
export function statusSummary(services: readonly StatusService[], result: ServiceStatusResult | undefined, isEnabled: IsEnabled): { problems: number; unknown: number } {
  const levels = services.map(s => serviceLevel(s, result?.services[s.id], isEnabled));
  return {
    problems: levels.filter(level => PROBLEM_LEVELS.includes(level)).length,
    unknown: levels.filter(level => level === 'unknown').length,
  };
}

/** One bar of the Better Stack history. `recovered` is a day that had an outage, so it is not green. */
export function dayLevel(status: string): StatusLevel {
  switch (status) {
    case 'operational': return 'ok';
    case 'recovered':
    case 'degraded': return 'degraded';
    case 'downtime': return 'down';
    case 'maintenance': return 'maintenance';
    default: return 'unknown';
  }
}
