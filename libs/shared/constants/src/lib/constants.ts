/**
 * Here, we define defaults that are used for consistency reasons across the app.
 * Only define defaults that are independent of any app-specific configuration.
 * App-specific configuration data is defined in the environment files or in the Firebase config.
 * The defaults are defined as constants, so that they can be used in the templates.
 * Any dependencies to other modules must be avoided. Otherwise, it could lead to circular dependencies.
 *
 */

//-----------------------------------------------
// form field patterns (for validators)
//-----------------------------------------------
export const SSN_PATTERN = '756[0-9]*';
export const TAX_ID_PATTERN = '^CHE[0-9]*';
export const IBAN_PATTERN = '^CH[0-9]*';
export const NAME_PATTERN = '[a-zA-Z öüäéâàèç-]*';
export const NAME_NUMBER_PATTERN = '[a-zA-Z0-9 öüäéâàèç-]*';
export const ALL_CHARS_PATTERN = '[!-~]*';
// keep the escapes, because we need it later within the regex)
// eslint-disable-next-line no-useless-escape
export const SPECIAL_CHARS_PATTERN = '[p{P}p{S}]'; // https://stackoverflow.com/questions/18057962/regex-pattern-including-all-special-characters
export const INTEGER_PATTERN = '[0-9]*';
export const PHONE_PATTERN = '[- +()0-9]{6,}';

// local images
export const AVATAR_URL = 'assets/img/logo_square.png';
export const AVATAR_ROUND_URL = 'assets/img/logo_round.png';
export const SHOW_FOOTER = false;
export const DEFAULT_IMAGE_WIDTH_SMALL = 160; // in px
export const DEFAULT_IMAGE_HEIGHT_SMALL = 90;
export const DEFAULT_IMAGE_WIDTH = 480; // in px
export const DEFAULT_IMAGE_HEIGHT = 270;
export const DEFAULT_ALBUM_WIDTH = 400;
export const DEFAULT_ALBUM_HEIGHT = 400;
export const THUMBNAIL_SIZE = 200; // in px
export const AVATAR_SIZE_SMALL = 30; // in px
export const LOGO_WIDTH = 300; // in px
export const LOGO_HEIGHT = 200; // in px
export const BUTTON_WIDTH = '60'; // in px
export const BUTTON_HEIGHT = '60'; // in px
export const ICON_SIZE = '40'; // in px
export const DEFAULT_SIZES = '(max-width: 786px) 50vw, 100vw';
export const DEFAULT_BORDER = '1px';
export const DEFAULT_BORDER_RADIUS = '4';
//-----------------------------------------------
// dates
//-----------------------------------------------
export const END_FUTURE_DATE = 99991231;
export const END_FUTURE_DATE_STR = '99991231';
export const START_PAST_DATE = 19000101;
export const START_PAST_DATE_STR = '19000101';
export const MIN_YEAR = 1900;
export const MAX_YEAR = 2100;
export const MAX_DATES_PER_SERIES = 100;

//-----------------------------------------------
// default types
//-----------------------------------------------
export const DEFAULT_ACCOUNT_NAME = 'bank';
export const DEFAULT_CALEVENT_TYPE = 'training';
/** calevent type of an event created from a public-transport connection (spec 1.162) */
export const TRIP_CALEVENT_TYPE = 'travel';
/** the calendar key of «Nur für mich»: a personal event with `calendars: []` */
export const PERSONAL_CALENDAR_KEY = 'personal';
export const DEFAULT_CAR_TYPE = 'hatchback';
export const DEFAULT_COMPETITION_LEVEL = 'masters';
export const DEFAULT_CONTENT_STATE = 'draft';
export const DEFAULT_DOCUMENT_TYPE = 'info';
export const DEFAULT_DOCUMENT_SOURCE = 'storage';
export const DEFAULT_GENDER = 'male';
export const DEFAULT_IMPORTANCE = 'medium';
export const DEFAULT_INVOICE_POSITION_TYPE = 'fix';
export const DEFAULT_INVOICE_POSITION_USAGE = 'membershipFee';
/** `address` is reserved for real postal addresses; an unclassified place is a geomarker. */
export const DEFAULT_LOCATION_TYPE = 'geomarker';
export const DEFAULT_MCAT = 'active';
export const DEFAULT_MSTATE = 'active';
export const DEFAULT_MENU_ACTION = 'browse';
/** Most rows a `top` or `segmented` main menu shows (the reserved account rows do not count). */
export const MAX_MENU_BAR_ITEMS = 6;
/** Most rows a `static` main menu shows (account and divider rows do not count). */
export const MAX_STATIC_MENU_ITEMS = 8;
/** Most children a `sub` row of a `static` main menu shows. */
export const MAX_STATIC_SUB_ITEMS = 2;
export const DEFAULT_STATIC_BULLET_SIZE = 12;
export const MIN_STATIC_BULLET_SIZE = 6;
export const MAX_STATIC_BULLET_SIZE = 32;
/**
 * Indent of submenu rows and gap below a dropdown, in px, when `submenuOffset` is absent. The sidebar
 * uses 0 instead: there the vertical line beside the rows already sets them apart.
 */
export const DEFAULT_SUBMENU_OFFSET = 10;
/** Upper bound of `submenuOffset`, in px. */
export const MAX_SUBMENU_OFFSET = 40;
/** Names of the main-menu rows that live in the account area of the bar and do not count against the limit. */
export const MENU_BAR_ACCOUNT_KEYS: readonly string[] = ['login', 'logout', 'profile'];
export const DEFAULT_OCAT = 'use';
export const DEFAULT_ORG_TYPE = 'association';
export const DEFAULT_OSTATE = 'active';
export const DEFAULT_PAGE_TYPE = 'content';
export const DEFAULT_BLOG_TYPE = 'minimal';
export const DEFAULT_PERIODICITY = 'once';
export const DEFAULT_PERSONAL_REL = 'parentChild';
export const DEFAULT_PET_TYPE = 'cat';
export const DEFAULT_PRIORITY = 'medium';
export const DEFAULT_RBOAT_TYPE = 'b1x';
export const DEFAULT_RBOAT_USAGE = 'breitensport';
export const DEFAULT_RESOURCE_TYPE = 'rboat';
export const DEFAULT_RES_REASON = 'social';
export const DEFAULT_RES_STATE = 'initial';
export const DEFAULT_SECTION_TYPE = 'article';
export const DEFAULT_TASK_STATE = 'initial';
export const DEFAULT_PROJECT_STATE = 'planned';
export const DEFAULT_TRANSFER_TYPE = 'purchase';
export const DEFAULT_TRANSFER_STATE = 'initial';
export const DEFAULT_WORKREL_TYPE = 'employee';
export const DEFAULT_WORKREL_STATE = 'active';
export const DEFAULT_ROLE = 'registered';

//-----------------------------------------------
// other defaults
//-----------------------------------------------
export const DEFAULT_CURRENCY = 'CHF';
export const DEFAULT_ICON = 'other';
export const DEFAULT_SALARY = 6000;
export const DEFAULT_KEY = '';
export const DEFAULT_NAME = '';
export const DEFAULT_NOTES = '';
export const DEFAULT_TAGS = '';
export const DEFAULT_PRICE = 0;
export const DEFAULT_COUNT = '1';
export const DEFAULT_TITLE = '';
export const DEFAULT_LOCALE = 'de-ch';
export const DEFAULT_SECTIONS: string[] = [];
export const DEFAULT_TENANTS: string[] = [];
/** tenants[] of the shared postal-address register locations (spec 1.164): visible across all tenants, never a deployment */
export const ADDRESS_REGISTER_TENANT = 'address-register';
export const DEFAULT_DATE = '';
export const DEFAULT_DATETIME = '';
export const DEFAULT_TIME = '';
export const DEFAULT_ID = '';
export const DEFAULT_INDEX = '';
export const DEFAULT_LABEL = '';
export const DEFAULT_CALENDARS: string[] = [];
export const DEFAULT_MENUITEMS: string[] = [];
export const DEFAULT_URL = '';
export const DEFAULT_PATH = '';
export const DEFAULT_EMAIL = '';
export const DEFAULT_PHONE = '';
export const DEFAULT_ZIP = '';
export const DEFAULT_STREETNAME = '';
export const DEFAULT_STREETNUMBER = '';
export const DEFAULT_CITY = '';
export const DEFAULT_COUNTRY = 'CH';
export const DEFAULT_ORDER = 1;
export const DEFAULT_ADDRESS_CHANNEL = 'email';
export const DEFAULT_ADDRESS_USAGE = 'home';
/** Bank CSV statements. `.csv` is included because Safari sends an empty type for CSV files. */
export const BANK_CSV_MIMETYPES = ['text/csv', 'text/plain', 'application/vnd.ms-excel', '.csv'];
/** Bank import picker: CSV exports plus the Swissquote PDF statement (parsed from its text in the browser). */
export const BANK_IMPORT_MIMETYPES = [...BANK_CSV_MIMETYPES, 'application/pdf', '.pdf', 'application/xml', 'text/xml', '.xml'];
export const IMAGE_MIMETYPES = [
    'image/png',
    'image/jpg',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'image/tiff',
    'image/bmp']; //  'image/svg+xml' currently not supported. 
export const DEFAULT_MIMETYPES = [
    'image/png', 
    'image/jpg', 
    'image/jpeg',   // the real JPEG mime type; 'image/jpg' alone greys out .jpg files in the file dialog
    'image/webp',
    'image/heic',
    'image/heif',
    // Handy-Clips fürs Album (Spec 2026-09-09-album-video). Nur registrierte Mime-Typen —
    // die blanken Endungen gehören in DEFAULT_ACCEPT_ATTRIBUTE, weil FilePicker.pickFiles
    // (nativ) ausschliesslich Mime-Typen verträgt.
    'video/mp4',
    'video/quicktime',
    'video/x-msvideo',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.apple.pages',
    'application/vnd.apple.numbers',
    'application/vnd.apple.keynote',
    'com.apple.iwork.pages.pages',
    'com.apple.iwork.numbers.numbers',
    'com.apple.iwork.keynote.key',
    'application/x-iwork-pages-sffpages',
    'public.zip-archive',
    'application/zip',
    'public.data'
    ];

/**
 * The value for an <input type="file" accept="..."> attribute.
 *
 * Same list as DEFAULT_MIMETYPES plus bare extensions: a browser that cannot decode HEIC reports
 * an empty type for the file and therefore never matches 'image/heic', which greys the file out
 * in the dialog. Extensions are accepted by the accept attribute only — the native FilePicker
 * (Capacitor) expects mime types, so it keeps using DEFAULT_MIMETYPES.
 */
export const DEFAULT_ACCEPT_ATTRIBUTE = [...DEFAULT_MIMETYPES, '.heic', '.heif', '.webp', '.mp4', '.mov', '.avi'].join(',');

/** The accept attribute of an image-only picker: images plus HEIC/HEIF (empty type in Chrome/Firefox, hence the bare extensions). */
export const IMAGE_ACCEPT_ATTRIBUTE = [...IMAGE_MIMETYPES, 'image/heic', 'image/heif', '.heic', '.heif', '.webp'].join(',');
/** Receipts: photos of a slip or a PDF. Only what the Gemini OCR can read (no gif/tiff/bmp; image/jpg is a legacy alias of jpeg). */
export const RECEIPT_MIMETYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
export const VIDEO_MIMETYPES = ['video/mp4', 'video/quicktime', 'video/x-msvideo'];
export const AUDIO_MIMETYPES = ['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/wav', 'audio/aac'];
/**
 * The accept attribute of the RAG upload: what the assistant can read. Text files come first
 * because they index best; pictures, videos and archives are left out on purpose, the RAG store
 * cannot index them and the failure would stay invisible. The bare extensions are needed for a
 * browser that reports an empty type for .md.
 */
export const RAG_ACCEPT_ATTRIBUTE = [
    'text/markdown',
    'text/plain',
    '.md',
    '.markdown',
    '.txt',
    'application/pdf',
    '.pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ].join(',');
export const DEFAULT_BANNER_URL = 'tenant/default/app/banner.jpg';

/**-------------------------------------------------------------------------
 * Styling
---------------------------------------------------------------------------*/
export const MODAL_STYLE = '.modalContent { background: #fff; border-radius: 10px; @media only screen and (min-width: 768px)  {  width: 50%; display: block; margin-left: auto; margin-right: auto; }}';
export const SIZE_SM = 576; // px
export const SIZE_MD = 768; // px
export const SIZE_LG = 992; // px
export const SIZE_XL = 1200; // px
/**
 * User experience (UX)
 */
export const TOAST_LENGTH = 3000;

/**-------------------------------------------------------------------------
 * The length of a form field.
---------------------------------------------------------------------------*/
export const NAME_LENGTH = 50;
export const SHORT_NAME_LENGTH = 30;
export const LONG_NAME_LENGTH = 100;
export const ABBREVIATION_LENGTH = 5;
export const WORD_LENGTH = 20;
export const STREET_LENGTH = 50;
export const CITY_LENGTH = 30;
export const ZIP_LENGTH = 4;
export const INT_LENGTH = 6;
export const NUMBER_LENGTH = 10;
export const SHORT_NUMBER_LENGTH = 4;
export const COUNTRY_LENGTH = 2;
export const CURRENCY_LENGTH = 3;
export const DESCRIPTION_LENGTH = 5000;
export const COMMENT_LENGTH = 500;
export const EMAIL_LENGTH = 100;
export const PHONE_LENGTH = 30;
export const IBAN_LENGTH = 26;  // a Swiss IBAN in its friendly format (21 characters + 5 blanks)
// any IBAN typed in its friendly format: 34 characters at most + 8 blanks
export const IBAN_INPUT_LENGTH = 42;
export const BEXIO_ID_LENGTH = 6;
export const TAX_ID_LENGTH = 12;
// 16, not 13: the AHV number is stored and displayed in its dotted notation
// ('756.0803.5816.61'), so the string is 13 digits PLUS 3 separators — the same
// formatted-length convention IBAN_LENGTH follows. The 13 was the digit count, and it went
// unnoticed while stringValidations only applied a cap to mandatory fields.
export const SSN_LENGTH = 16;
export const DATE_LENGTH = 10;
export const STORE_DATE_LENGTH = 8;
export const STORE_DATETIME_LENGTH = 14;
export const TIME_LENGTH = 5;
export const LOCKER_LENGTH = 3;
export const KEY_LENGTH = 5;
export const URL_LENGTH = 1000;
/**
 * Floor for a password being TYPED AT LOGIN. Stays at 6 deliberately: accounts created before
 * the set-password floor was raised still have 6-character passwords, and a stricter login
 * validator would lock those members out of their own account with a form error.
 */
export const PASSWORD_MIN_LENGTH = 6;
/**
 * Floor for a password being SET. Firebase Auth itself rejects anything under 6
 * (auth/weak-password); 8 is what we ask for, checked in the form so the user learns it while
 * typing rather than after a round trip.
 */
export const PASSWORD_SET_MIN_LENGTH = 8;
/**
 * Was 24, which silently truncated passwords generated by iOS or a password manager. Long
 * enough now that no generated password is cut off; nothing parses or stores this field by
 * width, so the cap exists only to bound the input.
 */
export const PASSWORD_MAX_LENGTH = 64;

// misc form field values
export const DESCRIPTION_ROWS = 5;
export const COMMENT_ROWS = 2;
export const DEBOUNCE_TIME = 500;

/**-------------------------------------------------------------------------
 * Input Mode is a hint to the browser for which keyboard to display.
---------------------------------------------------------------------------*/
export type InputMode = 'decimal' | 'email' | 'numeric' | 'search' | 'tel' | 'text' | 'url';

/**-------------------------------------------------------------------------
 * Input Type defines the type of control to display.
---------------------------------------------------------------------------*/
export type InputType = 'date' | 'datetime-local' | 'email' | 'month' | 'number' | 'password' | 'search' | 'tel' | 'text' | 'time' | 'url' | 'week';

/**-------------------------------------------------------------------------
 * AutoComplete allows to apply automated assitance in filling out form field values
 * as well as guide the browser as to the type of information expected in a given field.
 *  * see: https://developer.mozilla.org/en-US/docs/Web/HTML/Attributes/autocomplete
---------------------------------------------------------------------------*/
export type AutoComplete = 'name' | 'email' | 'tel' | 'url' | 'off' | 'given-name' | 'family-name' | 'new-password' | 'current-password' | 'organization' | 'street-address' | 'country' | 'country-name' | 'postal-code' | 'bday' | 'address-level2' | 'address-line1' | 'honorific-prefix';

/**
 * Android notification channel for every push the native (Capacitor) app shows (spec 1.10).
 * Created by FcmService with HIGH importance — the FCM fallback channel is DEFAULT, which puts
 * pushes into the shade without a heads-up banner. The Cloud Functions name it in
 * `android.notification.channelId`; a device whose app predates the channel falls back to the
 * FCM default channel, so the id must never change.
 */
export const NATIVE_PUSH_CHANNEL_ID = 'okr_default';

/**
 * The Android channels the native app creates (spec 1.127 §3.5): one per kind of push, so a member
 * can silence one kind in the system settings. Ids never change once shipped; `okr_default`
 * ("Weitere") stays for everything else and for builds that predate the other channels.
 */
export const NATIVE_PUSH_CHANNELS = [
  { id: 'okr_chat', name: 'Chat' },
  { id: 'okr_call', name: 'Videoanrufe' },
  { id: 'okr_tasks', name: 'Aufgaben' },
  { id: 'okr_events', name: 'Termine und Einladungen' },
  { id: 'okr_default', name: 'Weitere' },
] as const;

export type NativePushChannelId = (typeof NATIVE_PUSH_CHANNELS)[number]['id'];

/** Self-hosted Jitsi server for online meetings (spec 1.184). */
export const JITSI_DOMAIN = 'meet.kring.ch';
/** The iOS portal's associated domain (spec 1.179 §8): `https://<host>/t/<tenantId>` opens the portal at a tenant's login. */
export const PORTAL_HOST = 'app.kring.ch';

/** Location types that form the shared place hierarchy, from coarse to fine (spec 1.229). */
export const SHARED_PLACE_TYPES = ['continent', 'country', 'region', 'district', 'city', 'locality'] as const;
export type SharedPlaceType = (typeof SHARED_PLACE_TYPES)[number];
/** The other `location_type` values: everything a tenant lists in bulk besides the shared hierarchy (spec 1.229 §9). */
export const NON_HIERARCHY_LOCATION_TYPES = ['address', 'water', 'mountain', 'geomarker', 'airport', 'station', 'business', 'logbuch', 'other'] as const;
/** Property keys a shared place may carry in `LocationModel.properties` (spec 1.229 §6.3). */
export const SHARED_PLACE_PROPERTY_KEYS = [
  'wikidata',
  'bfsNr',
  'bfsDistrictNr',
  'ags',
  'gkz',
  'geonameid',
  'iso3166_1',
  'iso3166_2',
  'liNr',
  'canton',
  'population',
  'plz',
  'officialName',
] as const;

/** Tag of a person the travel journal created from an email address alone (spec 1.232 §5.7); `release` archives it again. */
export const JOURNAL_GUEST_TAG = '@tag.reisetagebuch-gast';

// ─── Kring platform legal texts (App Store 1.2 / 5.1.1) ──────────────────────
export const KRING_PRIVACY_URL = 'https://kring.ch/datenschutz';
export const KRING_TERMS_URL = 'https://kring.ch/nutzungsbedingungen.html';
export const KRING_IMPRINT_URL = 'https://kring.ch/impressum.html';
/** Raise when the terms of use change in substance: every portal user is asked to accept them again. */
export const TERMS_OF_USE_VERSION = '2026-12';
/**
 * Version of the question «KI von Google» (spec 1.179). Raise it when the question changes in substance, e.g. a new
 * provider: every member is asked again, and until then the Cloud Functions make no AI call for them. Functions and
 * apps both carry it, so ship the apps first.
 */
export const AI_CONSENT_VERSION = '2026-12';
