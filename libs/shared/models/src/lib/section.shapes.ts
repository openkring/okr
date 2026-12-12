import type { CalendarOptions } from "@fullcalendar/core";
import type { EChartsOption } from "echarts";

import { BUTTON_HEIGHT, BUTTON_WIDTH, DEFAULT_CONTENT_STATE, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_LABEL, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_SECTION_TYPE, DEFAULT_TAGS, DEFAULT_TITLE, DEFAULT_URL } from "@okr/shared-constants";
import type {
  AccordionSection, LearningConfig, LearningSection, AlbumConfig, AlbumSection, ArticleConfig, ArticleSection,
  AvatarConfig, ButtonConfig, ButtonSection, ButtonStyle, CalendarSection,
  ChartSection, ChatConfig, ChatSection, ContextDiagramConfig, ContextDiagramSection, CourseConfig, CourseSection, EditorConfig, EventsConfig, EventsSection,
  FormSection, FormSectionConfig,
  HeroConfig, HeroSection, IconConfig, IframeConfig,
  IframeSection, FilesConfig, FilesSection, InvitationsConfig, InvitationsSection, MapConfig, WeatherConfig, WeatherSection, ConnectionsConfig, ConnectionsSection, DeparturesConfig, DeparturesSection, EnergyConfig, EnergySection, CounterConfig, CounterSection, ContactConfig, ContactSection, FooterColumn, FooterConfig, FooterItem, FooterSection, MapSection, MemberAgeConfig, MemberAgeSection, MemberCatConfig, MemberCatSection, OrgchartConfig, OrgchartSection, PeopleConfig,
  PeopleSection, RagConfig, RagSection, SankeyConfig, SankeySection, SpiderConfig, SpiderSection, TocConfig, TocSection, TestimonialConfig, TestimonialSection, TilesConfig, TilesSection, TimelineConfig, TimelineSection, AdventConfig, AdventSection, NewsConfig, NewsSection, TasksConfig, TasksSection, ListConfig, ListSection, UhuLibraryConfig, UhuLibrarySection, ActivitiesConfig, ActivitiesSection, MessagesConfig, MessagesSection, NoticesConfig, NoticesSection, MarketplaceConfig, MarketplaceSection, TripStatsConfig, TripStatsSection, ResponsibilityConfig, ResponsibilitySection, TableConfig, TableSection,
  TrackerConfig, TrackerSection, VideoConfig, VideoSection, JournalTrackConfig, JournalTrackSection, ImageMapConfig, ImageMapSection, BeforeAfterConfig, BeforeAfterSection
} from "./section.model";
import { ButtonAction } from './enums/button-action.enum';
import { ColorIonic } from './enums/color-ionic.enum';
import { GalleryEffect } from './enums/gallery-effect.enum';
import { ViewPosition } from './enums/view-position.enum';
import { NameDisplay } from './enums/name-display.enum';
import { AvatarInfo } from './avatar-info';
import { ImageConfig, Slot } from './image.model';
import { IMAGE_CONFIG_SHAPE, IMAGE_STYLE_SHAPE } from "./image.shapes";

const imgixBaseUrl = 'https://bkaiser.imgix.net'; // tbd: temporary solution


// --------------------------------------- PART SHAPES (reused by several sections) ----------------------------------------
export const EDITOR_CONFIG_SHAPE = {
    htmlContent: '<p></p>',
    colSize: 4,
    position: ViewPosition.None
} as EditorConfig;

// --------------------------------------- ABSTRACT BASE SECTION SHAPE ----------------------------------------
export const BASE_SECTION_SHAPE = {
  okey: DEFAULT_KEY,
  type: DEFAULT_SECTION_TYPE,
  state: DEFAULT_CONTENT_STATE,
  name: DEFAULT_NAME,
  title: DEFAULT_TITLE,
  subTitle: DEFAULT_TITLE,
  index: DEFAULT_INDEX,
  color: ColorIonic.Primary,
  colSize: '12',
  roleNeeded: 'contentAdmin',
  isArchived: false,
  content: {
    htmlContent: '<p></p>',
    colSize: 3,
    position: ViewPosition.Top
  },
  notes: DEFAULT_NOTES,
  tags: DEFAULT_TAGS,
  tenants: []
};

// --------------------------------------- CONCRETE SECTION CONFIG SHAPES ----------------------------------------
// --------------------------------------- ALBUM ----------------------------------------
export const ALBUM_CONFIG_SHAPE = {
    folder: '',
    imageStyle: IMAGE_STYLE_SHAPE,
    albumStyle: 'grid',
    showVideos: true,
    showStreamingVideos: false,
    showDocs: false,
    showPdfs: true,
    effect: GalleryEffect.Slide
} as AlbumConfig;

// --------------------------------------- ARTICLE ----------------------------------------
/** no imageStyle: an article stores only what differs from IMAGE_STYLE_SHAPE (spec 1.171 D1b) */
export const ARTICLE_CONFIG_SHAPE = {
    images: [],
} as ArticleConfig;

// --------------------------------------- BUTTON ----------------------------------------
export const ICON_CONFIG_SHAPE = {
    name: 'filetypes:pdf',
    size: 40,
    slot: 'icon-only' as Slot
} as IconConfig;

export const BUTTON_STYLE_SHAPE = {
  label: DEFAULT_LABEL,
  shape: 'default',
  fill: 'clear',
  width: BUTTON_WIDTH,
  height: BUTTON_HEIGHT,
  color: ColorIonic.Primary
} as ButtonStyle;

export const BUTTON_CONFIG_SHAPE = {
    icon: ICON_CONFIG_SHAPE,
    style: BUTTON_STYLE_SHAPE,
    action: {
      type: ButtonAction.Download,
      url: ''
    }
} as ButtonConfig;

// --------------------------------------- CALENDAR ----------------------------------------
export const CALENDAR_OPTIONS_SHAPE = {} as CalendarOptions;    // from FullCalendar

// --------------------------------------- CHART ----------------------------------------
export const ECHARTS_OPTIONS_SHAPE = {} as EChartsOption;

// --------------------------------------- CHAT ----------------------------------------
export const CHAT_CONFIG_SHAPE = {
  id: `chat-${Math.random().toString(36).substring(2)}`,
  name: 'Gruppenchat',
  url: imgixBaseUrl + '/logo/icons/chatbox.svg',
  description: '',
  type: 'messaging',
} as ChatConfig;

// --------------------------------------- EVENTS ----------------------------------------
export const EVENTS_CONFIG_SHAPE = {
  moreUrl: '',
  maxEvents: 5,
  showPastEvents: false,
  showUpcomingEvents: true,
  showEventTime: true,
  showEventLocation: false,
} as EventsConfig;

// --------------------------------------- COURSE ----------------------------------------
export const COURSE_CONFIG_SHAPE = {
  audience: [],
  emptyText: '',
} as CourseConfig;

// --------------------------------------- HERO ----------------------------------------
export const HERO_CONFIG_SHAPE = {
    logo: IMAGE_CONFIG_SHAPE,
    hero: IMAGE_CONFIG_SHAPE,
    imageStyle: IMAGE_STYLE_SHAPE,
} as HeroConfig;

// --------------------------------------- IFRAME ----------------------------------------
export const IFRAME_CONFIG_SHAPE = {
    url: DEFAULT_URL,
    height: 'M',
} as IframeConfig;

// --------------------------------------- INVITATIONS ----------------------------------------
export const INVITATIONS_CONFIG_SHAPE = {
  moreUrl: '',
  maxItems: 5,
  showPastItems: false,
  showUpcomingItems: true,
} as InvitationsConfig;

// --------------------------------------- MAP ----------------------------------------
export const MAP_CONFIG_SHAPE = {
    centerLatitude: 0,
    centerLongitude: 0,
    zoom: 10,
    useCurrentLocationAsCenter: true
} as MapConfig;

// --------------------------------------- PEOPLE ----------------------------------------
export const AVATAR_CONFIG_SHAPE = {
  color: ColorIonic.Light,
  nameDisplay: NameDisplay.FirstLast,
  altText: 'Avatar von @NAME@',
  title: DEFAULT_TITLE,
  linkedSection: DEFAULT_KEY,
  view: 'card',
  perRow: 5,
  sliderRows: 1,
  imgWidth: 120,
  imgHeight: 120,
  imgRadius: '50%',
  facePad: 0,
  background: 'original',
  bgOrgColor: 'primary',
  bgColors: [] as string[],
  grayscale: false,
  info: ['function'],
  infoPosition: 'below',
} as AvatarConfig;

export const PEOPLE_CONFIG_SHAPE = {
  avatar: AVATAR_CONFIG_SHAPE,
  persons: [] as AvatarInfo[],
  responsibilityIds: [] as string[],
} as PeopleConfig;

// --------------------------------------- TABLE ----------------------------------------
export const TABLE_CONFIG_SHAPE = {
    data: {
        header: [] as string[],
        body: [] as string[]
    },
    grid: {
        template: 'auto auto',
        gap: '1px',
        backgroundColor: 'grey',
        padding: '1px'
    },
    header: {
        backgroundColor: 'lightgrey',
        textAlign: 'center',
        fontSize: '1rem',
        fontWeight: 'bold',
        padding: '5px'
    },
    body: {
        backgroundColor: 'white',
        textAlign: 'left',
        fontSize: '0.8rem',
        fontWeight: 'normal',
        padding: '5px'
    }
} as TableConfig;

// --------------------------------------- TRACKER ----------------------------------------
export const TRACKER_CONFIG_SHAPE = {
    autostart: false,
    intervalInSeconds: 900,
    enableHighAccuracy: true,
    maximumAge: 0,
    exportFormat: 'kmz'
} as TrackerConfig;

// --------------------------------------- JOURNAL TRACK ----------------------------------------
export const JOURNAL_TRACK_CONFIG_SHAPE = {
    track: { trackKey: '' }
} as JournalTrackConfig;

// --------------------------------------- VIDEO ----------------------------------------
export const VIDEO_CONFIG_SHAPE = {
    url: DEFAULT_URL,
    baseUrl: 'https://www.youtube-nocookie.com/embed/',
    documentKey: '',
    aspectRatio: '16:9'
} as VideoConfig;

// --------------------------------------- CONCRETE SECTION SHAPES ----------------------------------------

export const ACCORDION_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'accordion',
  properties: {
    value: DEFAULT_LABEL,
    readonly: true,
    multiple: true,
    items: []
  }
} as AccordionSection;

export const ALBUM_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'album',
  properties: ALBUM_CONFIG_SHAPE
} as AlbumSection;

export const ARTICLE_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'article',
  properties: ARTICLE_CONFIG_SHAPE
} as ArticleSection;

export const BUTTON_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'button',
  properties: BUTTON_CONFIG_SHAPE
} as ButtonSection;

export const CAL_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'cal',
  properties: CALENDAR_OPTIONS_SHAPE
} as CalendarSection;

export const CHART_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'chart',
  properties: ECHARTS_OPTIONS_SHAPE
} as ChartSection;

export const CHAT_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'chat',
  properties: CHAT_CONFIG_SHAPE
} as ChatSection;

export const HERO_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'hero',
  properties: HERO_CONFIG_SHAPE
} as HeroSection;

export const IFRAME_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'iframe',
  properties: IFRAME_CONFIG_SHAPE
} as IframeSection;

export const MAP_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'map',
  properties: MAP_CONFIG_SHAPE
} as MapSection;

// --------------------------------------- WEATHER ----------------------------------------
export const WEATHER_CONFIG_SHAPE = {
    variant: 'day-horizontal',
    locationKey: '',
    locationKeys: [],
    orientation: 'horizontal',
    days: 6
} as WeatherConfig;

export const WEATHER_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'weather',
  properties: WEATHER_CONFIG_SHAPE
} as WeatherSection;

// --------------------------------------- CONNECTIONS ----------------------------------------
export const CONNECTIONS_CONFIG_SHAPE = {
  destinationKey: '',
  sourceKey: '',
  favoriteDefaultOrg: true,
  favoriteHomeAddress: true,
  favoriteLocationKeys: [],
  anchor: 'departAt',
  allowAddToCalendar: true
} as ConnectionsConfig;

export const CONNECTIONS_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'connections',
  properties: CONNECTIONS_CONFIG_SHAPE
} as ConnectionsSection;

// --------------------------------------- DEPARTURES ----------------------------------------
export const DEPARTURES_CONFIG_SHAPE = {
  locationKey: '',
  stopRef: '',
  stopName: '',
  limit: 8,
  walkMinutes: -1
} as DeparturesConfig;

export const DEPARTURES_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'departures',
  properties: DEPARTURES_CONFIG_SHAPE
} as DeparturesSection;

// --------------------------------------- ENERGY ----------------------------------------
export const ENERGY_CONFIG_SHAPE = {
  locationKey: '',
  compareKeys: []
} as EnergyConfig;

export const ENERGY_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'energy',
  properties: ENERGY_CONFIG_SHAPE
} as EnergySection;

export const PEOPLE_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'people',
  properties: PEOPLE_CONFIG_SHAPE
} as PeopleSection;

// --------------------------------------- RESPONSIBILITY ----------------------------------------
export const RESPONSIBILITY_CONFIG_SHAPE = {
  okey: '',
  showAvatar: true,
  showName: true,
  showDescription: true,
} as ResponsibilityConfig;

export const RESPONSIBILITY_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'responsibility',
  properties: RESPONSIBILITY_CONFIG_SHAPE
} as ResponsibilitySection;

export const TABLE_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'table',
  properties: TABLE_CONFIG_SHAPE
} as TableSection;

export const TRACKER_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'tracker',
  properties: TRACKER_CONFIG_SHAPE
} as TrackerSection;

export const JOURNAL_TRACK_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'track',
  properties: JOURNAL_TRACK_CONFIG_SHAPE
} as JournalTrackSection;

export const VIDEO_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'video',
  properties: VIDEO_CONFIG_SHAPE
} as VideoSection;

export const EVENTS_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'events',
  properties: EVENTS_CONFIG_SHAPE
} as EventsSection;

export const COURSE_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'course',
  properties: COURSE_CONFIG_SHAPE
} as CourseSection;

export const INVITATIONS_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'invitations',
  properties: INVITATIONS_CONFIG_SHAPE
} as InvitationsSection;

// --------------------------------------- ORGCHART ----------------------------------------
export const ORGCHART_CONFIG_SHAPE = {
  topElement: '',
  showAvatar: true,
  showName: true,
  display: 'vertical',
} as OrgchartConfig;

export const ORGCHART_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'orgchart',
  properties: ORGCHART_CONFIG_SHAPE
} as OrgchartSection;

// --------------------------------------- CONTEXT DIAGRAM ----------------------------------------
export const CONTEXT_DIAGRAM_CONFIG_SHAPE = {
  startElement: '',
  showAvatar: true,
  showName: true,
  showMembers: false,
  showMemberships: false,
  showResponsibilities: true,
  showPersonalRels: false,
  showWorkRels: false,
  connectionNames: true,
  depth: 1,
} as ContextDiagramConfig;

export const CONTEXT_DIAGRAM_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'context',
  properties: CONTEXT_DIAGRAM_CONFIG_SHAPE,
} as ContextDiagramSection;

// --------------------------------------- MEMBER AGE ----------------------------------------
export const MEMBER_AGE_CONFIG_SHAPE: MemberAgeConfig = { orgId: '' };
export const MEMBER_AGE_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'member-age' as const,
  properties: MEMBER_AGE_CONFIG_SHAPE,
} as MemberAgeSection;

// --------------------------------------- MEMBER CAT ----------------------------------------
export const MEMBER_CAT_CONFIG_SHAPE: MemberCatConfig = { orgId: '' };
export const MEMBER_CAT_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'member-cat' as const,
  properties: MEMBER_CAT_CONFIG_SHAPE,
} as MemberCatSection;

// --------------------------------------- RAG ----------------------------------------
export const RAG_CONFIG_SHAPE: RagConfig = { model: 'gemini-3-flash-preview' };
export const RAG_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'rag' as const,
  properties: RAG_CONFIG_SHAPE,
} as RagSection;

// --------------------------------------- SANKEY ----------------------------------------
export const SANKEY_CONFIG_SHAPE: SankeyConfig = {
  flows: [],
  nodeWidth: 40,
  nodeGap: 20,
  lineOpacity: 0.6,
  layoutIterations: 0,
};
export const SANKEY_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'sankey' as const,
  properties: SANKEY_CONFIG_SHAPE,
} as SankeySection;

// --------------------------------------- SPIDER ----------------------------------------
export const SPIDER_CONFIG_SHAPE: SpiderConfig = {
  axes: [],
  series: [],
  shape: 'polygon',
  areaOpacity: 0.2,
  showLegend: true,
};
export const SPIDER_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'spider' as const,
  properties: SPIDER_CONFIG_SHAPE,
} as SpiderSection;

// --------------------------------------- TOC ----------------------------------------
export const TOC_CONFIG_SHAPE: TocConfig = {
  sectionKeys: [],
  numbered: false,
};
export const TOC_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'toc' as const,
  properties: TOC_CONFIG_SHAPE,
} as TocSection;

// --------------------------------------- TESTIMONIAL ----------------------------------------
export const TESTIMONIAL_CONFIG_SHAPE: TestimonialConfig = {
  entries: [],
  layout: 'grid',
  columns: 3,
};
export const TESTIMONIAL_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'testimonial' as const,
  properties: TESTIMONIAL_CONFIG_SHAPE,
} as TestimonialSection;

// --------------------------------------- IMAGE MAP ----------------------------------------
export const IMAGEMAP_CONFIG_SHAPE: ImageMapConfig = {
  image: { ...IMAGE_CONFIG_SHAPE },
  areas: [],
  panel: 'none',
  layout: 'side',
  imageWidth: 50,
  rowClick: 'select',
  initial: 'hint',
  hint: '',
  columns: [],
  areaVisibility: 'markers',
  markerIcon: 'location',
  markerSize: 'M',
  markerColor: ColorIonic.Primary,
  showLabels: false,
  highlightColor: ColorIonic.Primary,
  highlightOpacity: 0.5,
};
export const IMAGEMAP_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'imagemap' as const,
  properties: IMAGEMAP_CONFIG_SHAPE,
} as ImageMapSection;

// --------------------------------------- BEFORE / AFTER ----------------------------------------
export const BEFORE_AFTER_CONFIG_SHAPE: BeforeAfterConfig = {
  before: { ...IMAGE_CONFIG_SHAPE },
  after: { ...IMAGE_CONFIG_SHAPE },
  orientation: 'horizontal',
  start: 50,
  beforeLabel: '',
  afterLabel: '',
};
export const BEFORE_AFTER_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'before-after' as const,
  properties: BEFORE_AFTER_CONFIG_SHAPE,
} as BeforeAfterSection;

// --------------------------------------- TILES ----------------------------------------
export const TILES_CONFIG_SHAPE: TilesConfig = {
  variant: 'card',
  columns: 3,
  items: [],
};
export const TILES_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'tiles' as const,
  properties: TILES_CONFIG_SHAPE,
} as TilesSection;

// --------------------------------------- TIMELINE ----------------------------------------
/** the colours the Zeitstrahl editor offers (and its Vest suite accepts), in picker order */
export const TIMELINE_COLORS: readonly ColorIonic[] = [
  ColorIonic.Primary,
  ColorIonic.Secondary,
  ColorIonic.Tertiary,
  ColorIonic.Success,
  ColorIonic.Warning,
  ColorIonic.Danger,
  ColorIonic.Dark,
  ColorIonic.Medium,
];
export const TIMELINE_CONFIG_SHAPE: TimelineConfig = {
  orientation: 'horizontal',
  source: 'calendar',
  spacing: 'proportional',
  labelLayout: 'stagger',
  dateFormat: 'dayMonthYear',
  dateStyle: { size: 's', color: ColorIonic.Primary },
  titleStyle: { size: 'm', color: ColorIonic.Dark },
  yearTicks: true,
  axisColor: ColorIonic.Medium,
  entries: [],
  eventOverrides: [],
};
export const TIMELINE_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'timeline' as const,
  properties: TIMELINE_CONFIG_SHAPE,
} as TimelineSection;

// --------------------------------------- LIST WIDGETS ----------------------------------------
// news, tasks, activities and messages: a short list with an optional «more» link (empty = no link)
export const NEWS_CONFIG_SHAPE: NewsConfig = {
  moreUrl: '',
  showMoreButton: false,
  maxItems: 5,
  blogPageKey: 'news_@TID@', // resolved per tenant, the same page as the /public/news route
};
export const NEWS_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'news' as const,
  properties: NEWS_CONFIG_SHAPE,
} as NewsSection;

export const TASKS_CONFIG_SHAPE: TasksConfig = { moreUrl: '', maxItems: 5 };
export const TASKS_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'tasks' as const,
  properties: TASKS_CONFIG_SHAPE,
} as TasksSection;

export const LIST_CONFIG_SHAPE: ListConfig = { groupKey: '', showCompleted: true, allowClear: true };
export const LIST_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'list' as const,
  properties: LIST_CONFIG_SHAPE,
} as ListSection;
export const UHU_LIBRARY_CONFIG_SHAPE: UhuLibraryConfig = { topicKeys: [], sort: 'newest', max: 6 };
export const UHU_LIBRARY_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'uhu-library' as const,
  properties: UHU_LIBRARY_CONFIG_SHAPE,
} as UhuLibrarySection;

export const ACTIVITIES_CONFIG_SHAPE: ActivitiesConfig = { moreUrl: '', maxItems: 5 };
export const ACTIVITIES_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'activities' as const,
  properties: ACTIVITIES_CONFIG_SHAPE,
} as ActivitiesSection;

export const MESSAGES_CONFIG_SHAPE: MessagesConfig = { moreUrl: '', maxItems: 5 };
export const MESSAGES_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'messages' as const,
  properties: MESSAGES_CONFIG_SHAPE,
} as MessagesSection;

export const MARKETPLACE_CONFIG_SHAPE: MarketplaceConfig = { boardKey: '', categoryKey: '', maxItems: 6, view: 'grid', showNewButton: true };
export const MARKETPLACE_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'marketplace' as const,
  properties: MARKETPLACE_CONFIG_SHAPE,
} as MarketplaceSection;
/** The defaults of a file view (spec 1.189): the whole tenant, as a list, filters on. */
export const FILES_CONFIG_SHAPE: FilesConfig = {
  folder: 'root', lockToFolder: false, recursive: false, types: [], tags: '', namePattern: '', mime: [],
  view: 'list', sort: 'title', sortAsc: true, showFilterBar: true,
};
export const FILES_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'files' as const,
  properties: FILES_CONFIG_SHAPE,
} as FilesSection;
export const NOTICES_CONFIG_SHAPE: NoticesConfig = { moreUrl: '', maxItems: 5 };
export const NOTICES_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'notices' as const,
  properties: NOTICES_CONFIG_SHAPE,
} as NoticesSection;

// --------------------------------------- TRIP STATS ----------------------------------------
export const TRIP_STATS_CONFIG_SHAPE: TripStatsConfig = { viewType: 'list', contentType: 'boat' };
export const TRIP_STATS_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'trip-stats' as const,
  properties: TRIP_STATS_CONFIG_SHAPE,
} as TripStatsSection;

// --------------------------------------- ADVENT ----------------------------------------
/** Doors and layout are generated by createSection (cms-section-util), the shape has none. */
export const ADVENT_CONFIG_SHAPE: AdventConfig = {
  year: 2026,
  showTitle: true,
  backgrounds: [],
  backgroundUrl: '',
  layoutSeed: 1,
  doors: [],
};
export const ADVENT_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'advent' as const,
  properties: ADVENT_CONFIG_SHAPE,
} as AdventSection;

// --------------------------------------- FORM ----------------------------------------
export const FORM_SECTION_CONFIG_SHAPE: FormSectionConfig = {
  formKey: '',
  showCaptcha: false,
  encryptFileUpload: false,
  rateLimit: { limit: 10, periodMinutes: 5 },
  implicitValues: {},
  fixedValues: {},
};
export const FORM_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'form' as const,
  properties: FORM_SECTION_CONFIG_SHAPE,
} as FormSection;
// --------------------------------------- CONTACT ----------------------------------------
export const CONTACT_CONFIG_SHAPE: ContactConfig = {
  orgKey: '',
  personKey: '',
  showMap: true,
  showForm: false,
  formFields: [
    { name: 'firstName', isVisible: true, isRequired: true },
    { name: 'lastName', isVisible: true, isRequired: true },
    { name: 'email', isVisible: true, isRequired: true },
    { name: 'phone', isVisible: true, isRequired: false },
    { name: 'message', isVisible: true, isRequired: true },
  ],
  layout: 'classic',
  rows: [{ columns: [
    { width: 1, elements: ['title', 'orgName', 'orgAddress', 'orgEmail', 'orgPhone'] },
    { width: 1, elements: ['map'] },
    { width: 1, elements: ['subTitle', 'personName', 'personEmail', 'personPhone', 'personAvatar'] },
  ] }],
};

export const CONTACT_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'contact' as const,
  properties: CONTACT_CONFIG_SHAPE,
} as ContactSection;

// --------------------------------------- COUNTER ----------------------------------------
export const COUNTER_CONFIG_SHAPE: CounterConfig = {
  uiType: 'display',
  label: '',
  showUpButton: true,
  showDownButton: true,
  showButtonLabels: false,
  isAuto: false,
  autoInterval: 1000,
  autoDirection: 'up',
};

export const COUNTER_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'counter' as const,
  properties: COUNTER_CONFIG_SHAPE,
} as CounterSection;

// --------------------------------------- FOOTER ----------------------------------------
export const FOOTER_ITEM_SHAPE: FooterItem = {
  type: 'text',
  label: '',
  url: '',
  icon: '',
  image: '',
  height: 'medium',
};

/** Arrays inside: clone per section (see createSection), never share this object. */
export const FOOTER_COLUMN_SHAPE: FooterColumn = { items: [] };

export const FOOTER_CONFIG_SHAPE: FooterConfig = {
  columnCount: 3,
  columns: [FOOTER_COLUMN_SHAPE, FOOTER_COLUMN_SHAPE, FOOTER_COLUMN_SHAPE],
  showBottomLine: true,
  bottomLine: '',
};

export const FOOTER_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'footer' as const,
  properties: FOOTER_CONFIG_SHAPE,
} as FooterSection;

// --------------------------------------- LEARNING ----------------------------------------
export const LEARNING_CONFIG_SHAPE: LearningConfig = {
  folder: '',
  topics: '',
  curators: [],
  defaultTab: 'videos'
};

export const LEARNING_SECTION_SHAPE = {
  ...BASE_SECTION_SHAPE,
  type: 'learning',
  properties: LEARNING_CONFIG_SHAPE
} as LearningSection;
