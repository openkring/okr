import type { CalendarOptions } from '@fullcalendar/core';
import type { EChartsOption } from 'echarts';

import { ButtonAction } from './enums/button-action.enum';
import { ColorIonic } from './enums/color-ionic.enum';
import { GalleryEffect } from './enums/gallery-effect.enum';
import { ViewPosition } from './enums/view-position.enum';
import { NameDisplay } from './enums/name-display.enum';
import { RoleName } from './menu-item.model';
import type { BaseType } from './base.model';
import { AvatarInfo } from './avatar-info';
import { ImageStyle, ImageConfig, Slot } from './image.model';
import type { I18nMeta, I18nString } from './i18n.model';
import type { ApplicationKind } from './application.model';

export const SectionCollection = 'sections';
export const SectionModelName = 'section';

/**
 * Every section type, as runtime DATA. `SectionType` is derived from it rather than declared
 * separately, so the list and the union cannot drift — and code that must iterate all types
 * (the `createSection` completeness test) has something to iterate.
 */
export const SECTION_TYPES = [
    'album', 'article', 'button', 'cal', 'chart', 'chat', 'hero', 'iframe', 'map',
    'people', 'responsibility', 'table', 'tracker', 'video', 'accordion', 'events', 'invitations', 'tasks',
    'news', 'activities', 'messages', 'rag', 'orgchart', 'context', 'member-age', 'member-cat', 'trip-stats', 'form',
    'sankey', 'spider', 'toc', 'testimonial', 'timeline', 'weather', 'learning', 'advent', 'connections', 'departures', 'energy', 'counter', 'footer', 'notices', 'marketplace', 'tiles',
    'track', 'course', 'contact', 'files', 'list', 'uhu-library', 'imagemap', 'vector',
] as const;

export type SectionType = (typeof SECTION_TYPES)[number];

// discriminated union of all section models
export type SectionModel =
    AlbumSection | ArticleSection | ButtonSection | CalendarSection | ChartSection | ChatSection |
    HeroSection | IframeSection | MapSection | PeopleSection | ResponsibilitySection |
    TableSection | TrackerSection | VideoSection | AccordionSection | EventsSection | InvitationsSection | TasksSection |
    NewsSection | ActivitiesSection | MessagesSection | RagSection | OrgchartSection | ContextDiagramSection | MemberAgeSection | MemberCatSection | TripStatsSection | FormSection | SankeySection | SpiderSection | TocSection | TestimonialSection | TimelineSection | WeatherSection | LearningSection | AdventSection | ConnectionsSection | DeparturesSection | EnergySection | CounterSection | FooterSection | NoticesSection | MarketplaceSection | TilesSection | JournalTrackSection | CourseSection | ContactSection | FilesSection | ListSection | UhuLibrarySection | ImageMapSection | VectorSection;

// --------------------------------------- ABSTRACT BASE SECTION MODELS ----------------------------------------
// --------------------------------------- ORGCHART ----------------------------------------
export interface OrgchartSection extends BaseSection {
  type: 'orgchart';
  properties: OrgchartConfig;
}

export interface OrgchartConfig {
  topElement: string;  // root element in the form "modelType.okey" (modelType: 'group' | 'org')
  showAvatar: boolean;
  showName: boolean;
  display: 'vertical' | 'horizontal';
}

// --------------------------------------- CONTEXT DIAGRAM ----------------------------------------
export interface ContextDiagramSection extends BaseSection {
  type: 'context';
  properties: ContextDiagramConfig;
}

export interface ContextDiagramConfig {
  startElement: string;           // "modelType.okey" — org | person | group
  showAvatar: boolean;            // default: true
  showName: boolean;              // default: true
  showMembers: boolean;           // default: false — show members of centered org/group
  showMemberships: boolean;       // default: false — show memberships of centered person
  showResponsibilities: boolean;  // default: true — workrels where node is the org/object
  showPersonalRels: boolean;      // default: false
  showWorkRels: boolean;          // default: false
  connectionNames: boolean;       // default: true — show relationship label on edge
  depth: number;                  // default: 1 — levels of connections to show
}

// --------------------------------------- SANKEY ----------------------------------------
export interface SankeySection extends BaseSection {
  type: 'sankey';
  properties: SankeyConfig;
}

/** A single flow (link) between two nodes. Nodes are derived from the flows. */
export interface SankeyFlow {
  source: string;
  target: string;
  value: number;
}

export interface SankeyConfig {
  flows: SankeyFlow[];
  nodeWidth: number;        // default 40
  nodeGap: number;          // default 20
  lineOpacity: number;      // default 0.6
  layoutIterations: number; // default 0 — keeps the node order as given
}

// --------------------------------------- SPIDER ----------------------------------------
export interface SpiderSection extends BaseSection {
  type: 'spider';
  properties: SpiderConfig;
}

/** One axis of the net; `maxValue` scales this axis only. */
export interface SpiderAxis {
  name: string;
  maxValue: number;
}

/** One value series drawn over the axes; `values` is index-parallel to `axes`. */
export interface SpiderSeries {
  name: string;
  values: number[];
}

export interface SpiderConfig {
  axes: SpiderAxis[];
  series: SpiderSeries[];   // one or more (Ist/Soll, Selbst-/Fremdbild, Person A vs. B)
  shape: 'polygon' | 'circle'; // default 'polygon'
  areaOpacity: number;      // default 0.2 — 0 draws lines only
  showLegend: boolean;      // default true
}

// --------------------------------------- TOC ----------------------------------------
export interface TocSection extends BaseSection {
  type: 'toc';
  properties: TocConfig;
}

export interface TocConfig {
  /** Section keys to list; empty = every section of the page (auto mode, never goes stale). */
  sectionKeys: string[];
  /** Prefix each entry with its position (1., 2., …). Default false. */
  numbered: boolean;
}

// --------------------------------------- TESTIMONIAL ----------------------------------------
export interface TestimonialSection extends BaseSection {
  type: 'testimonial';
  properties: TestimonialConfig;
}

/**
 * One voice. The author is free text on purpose: most testimonials come from people without an
 * account, and a published quote must not drag a `PersonModel` onto a public page (→ 1.19).
 */
export interface TestimonialEntry {
  quote: string;        // the short, prominent quote
  authorName: string;
  authorRole: string;   // role and/or organisation, free text
  imageUrl: string;     // optional portrait; '' renders the quote without an image
  detail: string;       // optional long version, expanded inline by the reader
  link: string;         // optional link to the full story or a video review
}

export interface TestimonialConfig {
  entries: TestimonialEntry[];
  /** 'grid' wraps responsively, 'carousel' scroll-snaps horizontally. Default 'grid'. */
  layout: 'grid' | 'carousel';
  /** Columns from md up (1–4); mobile is always one column. Default 3. */
  columns: number;
}

// --------------------------------------- SECTION CTA ----------------------------------------
export const SECTION_CTA_STYLES = ['primary', 'secondary'] as const;
export type SectionCtaStyle = (typeof SECTION_CTA_STYLES)[number];

/** A call-to-action button shown by hero and article sections. The app edits German only. */
export interface SectionCta {
  label: string;
  labelI18n?: I18nString;
  url: string;
  style: SectionCtaStyle;
}

// --------------------------------------- FACTS ----------------------------------------
/** One fact of a facts list (hero, tile card): a label and a value, rendered as a `<dl>` row (spec 1.214 §5.2). */
export interface SectionFact {
  label: string;
  labelI18n?: I18nString;
  /** inline text; may carry the inline formatting of spec 1.214 §5.5 (bold, links) */
  value: string;
  valueI18n?: I18nString;
  /** drawn as a large figure */
  emphasis?: boolean;
}
/** At most this many facts per list. */
export const SECTION_FACTS_MAX = 12;
/** At most this many tags (chips) per tile; the tile editor, its validation and the website mapper share it. */
export const TILE_CHIPS_MAX = 12;

// --------------------------------------- TILES ----------------------------------------
export const TILE_VARIANTS = ['stat', 'card', 'image'] as const;
/** How an image tile shows its picture: 'cover' fills the card (photo), 'contain' shows all of it (logo). */
export const TILE_IMAGE_FITS = ['cover', 'contain'] as const;
export type TileImageFit = (typeof TILE_IMAGE_FITS)[number];
export type TileVariant = (typeof TILE_VARIANTS)[number];
export const TILE_TONES = ['primary', 'secondary'] as const;
export type TileTone = (typeof TILE_TONES)[number];
/** Where the tiles come from: typed into the section, or built from the tenant's public groups. */
export const TILE_SOURCES = ['inline', 'groups', 'folders'] as const;
export type TileSource = (typeof TILE_SOURCES)[number];
/**
 * 'grid' = cards in columns; 'list' = one row per tile, picture left and text right;
 * 'logos' = the pictures only, small and side by side, each linked (the SDG goals of a la21staefa project);
 * 'carousel' = the cards in one horizontally scrolling row (spec 1.214 §5.4).
 */
export const TILE_LAYOUTS = ['grid', 'list', 'logos', 'carousel'] as const;
export type TileLayout = (typeof TILE_LAYOUTS)[number];

export interface TilesSection extends BaseSection {
  type: 'tiles';
  properties: TilesConfig;
}

/** One tile: a stat (value + text), a card (icon + title + text) or an image card (picture + title + text), optionally linked. */
export interface TileItem {
  value?: string;
  icon?: string;
  title?: string;
  text?: string;
  titleI18n?: I18nString;
  textI18n?: I18nString;
  url?: string;
  /** text of the link line at the foot of a card with a url; without it the card is still clickable */
  linkLabel?: string;
  linkLabelI18n?: I18nString;
  tone: TileTone;
  /** variant 'image' only: storage path or https url of the picture (spec 1.165 §10.1) */
  imageUrl?: string;
  /** variant 'image' only; absent = 'cover' */
  imageFit?: TileImageFit;
  /** background of the tile as a css hex value; absent or '' = the default tile background */
  color?: string;
  /** short line above the title (spec 1.214 §5.4) */
  kicker?: string;
  kickerI18n?: I18nString;
  /** line below the title (spec 1.214 §5.4) */
  subtitle?: string;
  subtitleI18n?: I18nString;
  /** small tags on the card */
  chips?: string[];
  /** facts list at the foot of the card (spec 1.214 §5.2) */
  facts?: SectionFact[];
  /** the card spans two grid columns */
  wide?: boolean;
  /** picture shown instead of `imageUrl` in dark mode */
  imageUrlDark?: string;
}

export interface TilesConfig {
  variant: TileVariant;
  /** Columns from md up, 1–6. Default 3. */
  columns: number;
  items: TileItem[];
  /**
   * Absent = 'inline' (the items above). 'groups' builds one image tile per group whose content
   * page is on the website (`<groupKey>_content`, `showOnWebsite`): the group avatar as picture,
   * name, `subTitle`, `color`, linked to the content page; `items` is then ignored.
   * 'folders' builds one image tile per album folder (FolderModel, ordered by `sortOrder`, then alphabetically):
   * the folder cover as picture, the folder name as title, linked to the album; `items` is then ignored.
   */
  source?: TileSource;
  /** Absent = 'grid'. */
  layout?: TileLayout;
  /** source 'groups': the label of the link line, e.g. «mehr …»; '' = no link line (the tile still links) */
  linkLabel?: string;
  /**
   * A collapsed logo strip (owner, 2026-11-20 — the SDG block of la21staefa): only `collapse.imageUrl` (linked to
   * `collapse.url`) and an arrow button show; the button opens the tiles below. The tiles then show their picture
   * only, the title is its alt text and tooltip. Absent = the tiles show as always.
   */
  collapse?: TilesCollapse;
  /** where a click on the section title leads (https or a site path); absent or '' = the title is not linked */
  titleUrl?: string;
  /** background of the whole section as a css hex value, the text then white; absent or '' = no background */
  background?: string;
}

export interface TilesCollapse {
  /** storage path or https url of the header picture (the logo) */
  imageUrl: string;
  /** where a click on the picture leads; '' = not linked */
  url: string;
  /** alt text of the picture */
  label: string;
}

// --------------------------------------- TIMELINE ----------------------------------------
/**
 * A chronology of the events of one calendar. The calendar key lives in `name` (like the `events`
 * and `cal` sections), so the only thing to configure here is the reading direction.
 */
export interface TimelineSection extends BaseSection {
  type: 'timeline';
  properties: TimelineConfig;
}

export type TimelineSource = 'calendar' | 'entries';
export type TimelineSpacing = 'proportional' | 'even';
/** calendar source only */
export type TimelineLabelLayout = 'row' | 'stagger' | 'angled';
export type TimelineDateFormat = 'dayMonth' | 'dayMonthYear' | 'monthYear' | 'year';
export type TimelineTextSize = 's' | 'm' | 'l';

export interface TimelineTextStyle {
  size: TimelineTextSize;
  color: ColorIonic;
}

/** A hand-written card of a timeline with source 'entries'. Only `date` is mandatory. */
export interface TimelineEntryBlock {
  /** stable, generated on add; never reused */
  id: string;
  /** StoreDate, mandatory */
  date: string;
  title: string;
  subtitle: string;
  /** plain text, line breaks kept; no HTML */
  text: string;
  /** storage path ('' = none), rendered through imgix */
  image: string;
  imageAlt: string;
  /** '' = not linked; an in-app path or an https url */
  link: string;
}

/** A per-event override of a timeline with source 'calendar'. */
export interface TimelineEventOverride {
  /** CalEventModel.okey */
  eventKey: string;
  hidden: boolean;
  /** '' = not linked */
  link: string;
}

export interface TimelineConfig {
  /** 'horizontal' scroll-snaps left to right, 'vertical' stacks top to bottom. Default 'horizontal'. */
  orientation: 'horizontal' | 'vertical';
  source: TimelineSource;
  spacing: TimelineSpacing;
  labelLayout: TimelineLabelLayout;
  dateFormat: TimelineDateFormat;
  dateStyle: TimelineTextStyle;
  titleStyle: TimelineTextStyle;
  yearTicks: boolean;
  axisColor: ColorIonic;
  /** cards of source 'entries' */
  entries: TimelineEntryBlock[];
  /** overrides of source 'calendar' */
  eventOverrides: TimelineEventOverride[];
}

// --------------------------------------- ADVENT ----------------------------------------
/**
 * An Advent calendar: 25 doors cut out of a background image, door n opens from 1 December + n-1
 * (device-local date). Spec 1.119 `2026-10-24-advent-calendar-section-spec.md`.
 */
export interface AdventSection extends BaseSection {
  type: 'advent';
  properties: AdventConfig;
}

export interface AdventConfig {
  year: number; // calendar year of the doors
  showTitle: boolean; // show section.title over the background
  backgrounds: ImageConfig[]; // uploaded background images, in the editor's drag-and-drop order
  backgroundUrl: string; // url of the chosen background; '' or not in backgrounds -> backgrounds[0]
  layoutSeed: number; // seed of the generated door layout
  doors: AdventDoor[]; // 25 entries, day 1..25
}

export interface AdventDoor {
  day: number; // 1..25
  x: number; // left edge, percent of the section width
  y: number; // top edge, percent of the section height
  w: number; // width, percent
  h: number; // height, percent
  image: ImageConfig; // url = thumbnail + full image, actionUrl = optional link, overlay = optional text
}

// --------------------------------------- IMAGE MAP ----------------------------------------
/**
 * An image with clickable areas (points, rectangles, circles, polygons) and an optional reaction
 * panel (table, image or detail) beside, instead of or below it. Coordinates are percent of the
 * image (0..100), so the areas scale with it. Spec 1.205 `2026-12-08-imagemap-section-spec.md`.
 */
export interface ImageMapSection extends BaseSection {
  type: 'imagemap';
  properties: ImageMapConfig;
}

export const IMAGEMAP_SHAPES = ['point', 'rect', 'circle', 'polygon'] as const;
export type ImageMapShape = (typeof IMAGEMAP_SHAPES)[number];
export const IMAGEMAP_PANELS = ['none', 'table', 'image', 'detail'] as const;
export type ImageMapPanel = (typeof IMAGEMAP_PANELS)[number];
export const IMAGEMAP_LAYOUTS = ['side', 'replace', 'below'] as const;
export type ImageMapLayout = (typeof IMAGEMAP_LAYOUTS)[number];
export const IMAGEMAP_INITIALS = ['hint', 'image', 'first'] as const;
export type ImageMapInitial = (typeof IMAGEMAP_INITIALS)[number];
export const IMAGEMAP_VISIBILITIES = ['always', 'markers', 'hover'] as const;
export type ImageMapVisibility = (typeof IMAGEMAP_VISIBILITIES)[number];
export const IMAGEMAP_COLUMN_TYPES = ['text', 'number', 'link', 'download'] as const;
export type ImageMapColumnType = (typeof IMAGEMAP_COLUMN_TYPES)[number];
export const IMAGEMAP_MARKER_SIZES = ['S', 'M', 'L'] as const;
export type ImageMapMarkerSize = (typeof IMAGEMAP_MARKER_SIZES)[number];

export interface ImageMapConfig {
  image: ImageConfig;                 // the base image the areas are drawn on
  areas: ImageMapArea[];
  panel: ImageMapPanel;               // reaction panel; 'none' = the map alone (landing page)
  layout: ImageMapLayout;             // where the panel sits; phones fall back (spec §5.4)
  imageWidth: number;                 // percent of the width the image takes with layout 'side'
  rowClick: 'select' | 'action';      // table row: highlight the area, or run its action
  initial: ImageMapInitial;           // what the panel shows before anything is selected
  initialImage?: ImageConfig;         // with initial 'image'
  hint: string;                       // with initial 'hint'
  columns: ImageMapColumn[];          // with panel 'table'
  areaVisibility: ImageMapVisibility; // how the areas show before hover
  markerIcon: string;                 // default icon of point areas (icon picker name)
  markerSize: ImageMapMarkerSize;
  markerColor: ColorIonic;
  showLabels: boolean;                // label next to point markers
  highlightColor: ColorIonic;
  highlightOpacity: number;           // 0..1
}

export interface ImageMapArea {
  id: string;                         // stable within the section
  label: string;                      // required, unique; tooltip, aria-label, table row
  shape: ImageMapShape;
  coords: number[];                   // percent: point [x,y], rect [x,y,w,h], circle [cx,cy,r], polygon [x1,y1,…]
  icon: string;                       // point only; '' = config.markerIcon
  action: ButtonActionConfig;         // None = select only
  image?: ImageConfig;                // reaction image (panel 'image' / 'detail')
  caption: string;                    // text in the detail panel
  values: Record<string, string>;     // table cells by column key
}

export interface ImageMapColumn {
  key: string;
  label: string;
  type: ImageMapColumnType;
  advanced: boolean;                  // hidden on phones
}

// --------------------------------------- MEMBER AGE ----------------------------------------
export interface MemberAgeSection extends BaseSection {
  type: 'member-age';
  properties: MemberAgeConfig;
}

export interface MemberAgeConfig {
  orgId: string;
  chartType?: 'bar' | 'table'; // display the age distribution as a bar chart or a table
  sortOrder?: 'asc' | 'desc';  // sort the age-group rows
}

// --------------------------------------- MEMBER CAT ----------------------------------------
export interface MemberCatSection extends BaseSection {
  type: 'member-cat';
  properties: MemberCatConfig;
}

export interface MemberCatConfig {
  orgId: string;
  categoryFilter?: string;     // limit to a single membership category (empty = all)
  chartType?: 'bar' | 'table'; // display the category distribution as a bar chart or a table
  sortOrder?: 'asc' | 'desc';  // sort the category rows
}

// --------------------------------------- TRIP STATS ----------------------------------------
export interface TripStatsSection extends BaseSection {
  type: 'trip-stats';
  properties: TripStatsConfig;
}

export interface TripStatsConfig {
  viewType: 'list' | 'graph';
  contentType: 'boat' | 'member';
}

// --------------------------------------- ABSTRACT BASE SECTION MODELS ----------------------------------------
/**
 * Where a section shows its intro: 'above' = a small line over the title (the former «Überzeile» / kicker),
 * 'below' = a short paragraph under the title and subtitle (the default).
 */
export type SectionIntroPosition = 'above' | 'below';
export const SECTION_INTRO_POSITIONS: readonly SectionIntroPosition[] = ['above', 'below'];

export interface BaseSection {
  okey: string;
  type: SectionType;
  state: string;
  name: string;
  title: string;
  subTitle: string;
  intro?: string; // short intro text; translations in properties.introI18n
  introPosition?: SectionIntroPosition; // where the intro is shown; absent = 'below'
  index: string;
  color: ColorIonic;
  colSize: string; // col size(s) of the section card itself, e.g. '12' or '12,6,4' (default, md, lg)
  roleNeeded: RoleName;
  editRoleNeeded?: RoleName; // who may edit the content in place (vector: draw); absent = 'contentAdmin' (see effectiveEditRole)
  isArchived: boolean;
  content: EditorConfig; // content from rich text editor
  properties?: AccordionConfig | AlbumConfig | ArticleConfig | ButtonConfig | CalendarOptions | EChartsOption | ChatConfig | HeroConfig |
  IframeConfig | MapConfig | OrgchartConfig | ContextDiagramConfig | PeopleConfig | ResponsibilityConfig | TableConfig | TrackerConfig | VideoConfig | EventsConfig | InvitationsConfig |
  TasksConfig | NewsConfig | ActivitiesConfig | MessagesConfig | RagConfig | MemberAgeConfig | MemberCatConfig | TripStatsConfig | FormSectionConfig | SankeyConfig | SpiderConfig | TocConfig | TestimonialConfig | TimelineConfig | WeatherConfig | LearningConfig | AdventConfig | ConnectionsConfig | DeparturesConfig | EnergyConfig | CounterConfig | FooterConfig | NoticesConfig | MarketplaceConfig | TilesConfig | JournalTrackConfig | CourseConfig | ContactConfig | FilesConfig | ListConfig | UhuLibraryConfig | ImageMapConfig | VectorConfig;
  notes: string;
  tags: string;
  tenants: string[]; // list of tenant ids
  // travel journal (spec 1.113 §3.3); optional, absent on every other section
  authorKey?: string; // person.okey of the block's author; when set, only the author may edit
  journalKey?: string; // FK -> journals; drives the footprint read rule
  footprintKey?: string; // FK -> pages (type 'footprint') the block belongs to
  updatedAt?: string; // ISO timestamp, display only
  order?: string; // fractional order within the footprint, see orderBetween in @okr/travel-journal-util
  feedback?: SectionFeedback; // travel journal (spec 1.154 §7): comments and reactions; absent = SECTION_FEEDBACK_DEFAULT
}

/**
 * Which comments and emoji reactions a travel-journal section accepts (spec 1.154 §7, §10): on the section itself and
 * on each of its images (article and album only). Absent on a section = all on; a hero takes none.
 */
export interface SectionFeedback {
  comments: boolean;
  reactions: boolean;
  imageComments: boolean;
  imageReactions: boolean;
}

export const SECTION_FEEDBACK_DEFAULT: SectionFeedback = { comments: true, reactions: true, imageComments: true, imageReactions: true };

export interface EditorConfig {
  htmlContent: string; // html content from editor, default is <p></p>
  colSize: number; // md-size of the first col, 1-6, default is 4
  position: ViewPosition; // ViewPosition, default is ViewPosition.None
}

// --------------------------------------- CONCRETE SECTION MODELS ----------------------------------------
// --------------------------------------- ACCORDION ----------------------------------------
export interface AccordionSection extends BaseSection {
  type: 'accordion';
  properties: AccordionConfig;
}

export interface AccordionConfig {
  multiple: boolean;
  readonly: boolean;
  value: string;
  items: AccordionItem[];
  /** Absent = 'list' (the classic ion-accordion list). 'cards': white cards in columns, open text on a tinted panel. */
  viewType?: AccordionViewType;
  /** viewType 'cards' only: columns per screen size, each 1–4. Absent = { sm: 1, md: 2, lg: 2 }. */
  columns?: AccordionColumns;
  /** Absent = 'regular'. */
  titleStyle?: AccordionTitleStyle;
  /** Title font size in rem. Absent = 1. */
  titleSize?: number;
  /** Icon name (svgIcon) of a closed item. Absent = 'chevron-down' (list) or 'add' (cards). */
  iconClosed?: string;
  /** Icon name (svgIcon) of an open item. Absent = 'chevron-up' (list) or 'remove' (cards). */
  iconOpen?: string;
  /** Icon colour as css hex value; absent or '' = medium grey. */
  iconColor?: string;
  /** Absent = 'start' (list) or 'end' (cards). */
  iconPosition?: AccordionIconPosition;
  /** Background of the opened text as css hex value; absent or '' = no background (list) or a light tint (cards). */
  textBackground?: string;
  /** Text font size in rem. Absent = 1. */
  textSize?: number;
}

export const ACCORDION_VIEW_TYPES = ['list', 'cards'] as const;
export type AccordionViewType = typeof ACCORDION_VIEW_TYPES[number];
export const ACCORDION_TITLE_STYLES = ['regular', 'bold', 'italic', 'underline'] as const;
export type AccordionTitleStyle = typeof ACCORDION_TITLE_STYLES[number];
export const ACCORDION_ICON_POSITIONS = ['start', 'end'] as const;
export type AccordionIconPosition = typeof ACCORDION_ICON_POSITIONS[number];

/** Columns on small (< 768px), medium (768–991px) and large (≥ 992px) screens. */
export interface AccordionColumns {
  sm: number;
  md: number;
  lg: number;
}

export interface AccordionItem {
  key: string;    // reference to section key to render in accordion content
  label: string;
  value: string;        // used for accordion state (which item is open)
}

// --------------------------------------- ACTIVITIES ----------------------------------------
/**
 * Shows the latest activities.
 * Activities are changes in the system that are relevant to the user, e.g. entries, exits, category changes etc.
 * The activities section properties can be used to configure how many activities to show, whether to show past activities (e.g. activities that are older than a certain date), and whether to show upcoming activities (e.g. activities that are newer than a certain date).
 * The activities section can also show the time and location of the activities if available.
 * The activities section can also have a "more" button that navigates to a specified url, normally the list of all activities.
 */
export interface ActivitiesSection extends BaseSection {
  type: 'activities';
  properties: ActivitiesConfig;
}

export interface ActivitiesConfig {
  // title is from BaseSection
  moreUrl: string; // url to navigate to when 'more' button is clicked
  maxItems: number; // maximum number of activities to show
}

// --------------------------------------- ALBUM ----------------------------------------
export interface AlbumSection extends BaseSection {
  type: 'album';
  properties: AlbumConfig;
}

export interface AlbumConfig {
  folder: string;          // okey of the FolderModel the album starts at; defaults to the section name
  imageStyle: ImageStyle;
  albumStyle: string;      // item name of the 'album_style' category (grid | pinterest | imgix | list | avatar)
  showVideos: boolean;
  showStreamingVideos: boolean;
  showDocs: boolean;
  showPdfs: boolean;
  effect: GalleryEffect;
  images?: ImageConfig[];   // explicit image list (travel journal, spec 1.154); set => shown instead of the folder
}

// --------------------------------------- ARTICLE ----------------------------------------
export interface ArticleSection extends BaseSection {
  type: 'article';
  properties: ArticleConfig;
}

export interface ArticleConfig {
  /** The content as free blocks (spec 1.173). Absent = the article uses the fields below; readers go through `withClassicFields()`. */
  blocks?: ArticleBlock[];
  /** Only with `blocks`: the picture of teasers and lists that is not shown in the article. Absent = the first image of the blocks. */
  cover?: ImageConfig;
  images: ImageConfig[];
  /**
   * Only the fields that differ from IMAGE_STYLE_SHAPE (spec 1.171 D1b); absent = all defaults.
   * Readers resolve it with `resolveImageStyle` (`@okr/shared-util-core`); saves compact it.
   * Articles saved before 1.171 still carry a full style, which is a valid partial.
   */
  imageStyle?: Partial<ImageStyle>;
  /** How 2+ images are laid out (spec 1.154 §5): an id of `IMAGE_LAYOUT_IDS` in `@okr/cms-section-util`. Absent = 'slider' (today's carousel). */
  imageLayout?: string;
  titleI18n?: I18nString;
  subTitleI18n?: I18nString;
  excerptI18n?: I18nString;
  contentI18n?: I18nString;
  /** Provenance of translations (1.161 §3, 1.175 §10): field path → language. Written by the article editor. */
  i18nMeta?: I18nMeta;
  datePublished?: string;
  cta?: SectionCta;         // optional call-to-action button
  /** 'banner' renders the article as a full-width emphasised band. Default 'none'. */
  emphasis?: 'none' | 'banner';
  /** How the carousel of 2+ images (imageLayout 'slider') moves; absent = swipe only, as before. */
  slideshow?: ArticleSlideshow;
  /**
   * Solid background of the article as a css hex value (#rgb or #rrggbb), drawn as a coloured band
   * (e.g. the KISS block of la21staefa). Absent or '' = no own background (`emphasis` decides).
   */
  background?: string;
  /** Text colour on `background`: 'light' (white), 'dark', or 'auto' = chosen from the background's brightness. Absent = 'auto'. */
  textColor?: ArticleTextColor;
}

export const ARTICLE_TEXT_COLORS = ['auto', 'light', 'dark'] as const;
export type ArticleTextColor = (typeof ARTICLE_TEXT_COLORS)[number];

/** Transition between two images of an article carousel. 'none' = swipe/arrows only. */
export const SLIDESHOW_EFFECTS = ['none', 'fade', 'slide', 'zoom', 'kenburns'] as const;
export type SlideshowEffect = (typeof SLIDESHOW_EFFECTS)[number];

export interface ArticleSlideshow {
  effect: SlideshowEffect;
  /** advance by itself */
  autoplay: boolean;
  /** how long one image stays, in seconds (la21staefa.ch: 3) */
  interval: number;
  /** how long the transition takes, in seconds (la21staefa.ch: 1) */
  duration: number;
}

// the free blocks of an article (spec 1.173)
/** The blocks that an article and a mail have in common. */
export const SHARED_BLOCK_TYPES = [
  'text', 'image', 'gallery', 'button', 'columns', 'callout', 'divider', 'space',
] as const;
/** `before-after` needs a pointer: articles only, a mail has no such block. */
export const ARTICLE_BLOCK_TYPES = [...SHARED_BLOCK_TYPES, 'before-after'] as const;
export type ArticleBlockType = (typeof ARTICLE_BLOCK_TYPES)[number];
export type BlockAlign = 'left' | 'center' | 'right';
export type CalloutTone = 'primary' | 'secondary' | 'tertiary' | 'neutral';
export type SpaceSize = 'small' | 'medium' | 'large';

interface BaseArticleBlock { id: string; type: ArticleBlockType }   // id: unique within the article

/** `html` is the German text, `htmlI18n` holds the other languages. */
export interface TextBlock    extends BaseArticleBlock { type: 'text'; html: string; htmlI18n?: I18nString; align?: BlockAlign }
export interface ImageBlock   extends BaseArticleBlock { type: 'image'; image: ImageConfig; imageStyle?: Partial<ImageStyle> }
/** May hold a single image: with layout `side-by-side`, or with a slideshow (the website's still header). */
export interface GalleryBlock extends BaseArticleBlock { type: 'gallery'; images: ImageConfig[]; imageStyle?: Partial<ImageStyle>; layout?: string; slideshow?: ArticleSlideshow }
export interface ButtonBlock  extends BaseArticleBlock { type: 'button'; cta: SectionCta; align?: BlockAlign }
export interface CalloutBlock extends BaseArticleBlock { type: 'callout'; html: string; htmlI18n?: I18nString; tone: CalloutTone }
export interface DividerBlock extends BaseArticleBlock { type: 'divider' }
export interface SpaceBlock   extends BaseArticleBlock { type: 'space'; size: SpaceSize }

/** Which way the divider of a before/after block moves: `horizontal` = left/right (before on the left), `vertical` = up/down (before on top). */
export const BEFORE_AFTER_ORIENTATIONS = ['horizontal', 'vertical'] as const;
export type BeforeAfterOrientation = (typeof BEFORE_AFTER_ORIENTATIONS)[number];
/**
 * Two pictures of the same scene laid exactly over each other; a divider reveals one over the other. The before picture sets the
 * size, the after picture covers the same box. Top level of an article only. Absent fields: horizontal, divider at 50 %, no captions.
 */
export interface BeforeAfterBlock extends BaseArticleBlock {
  type: 'before-after';
  before: ImageConfig;
  after: ImageConfig;
  orientation?: BeforeAfterOrientation;
  start?: number;              // divider position at load, percent 0..100
  beforeLabel?: string;        // caption on the before picture, e.g. «2024»
  afterLabel?: string;
}

/** What a column may hold: no columns inside columns. */
export type ColumnContentBlock = TextBlock | ImageBlock | ButtonBlock;
export interface ArticleColumn { size: number; blocks: ColumnContentBlock[] }   // size of 12
export interface ColumnsBlock extends BaseArticleBlock {
  type: 'columns';
  columns: ArticleColumn[];      // 2 or 3; sizes sum to 12
  stackReverse?: boolean;        // stacked on the phone: last column first. Absent = first column first
}

/** The events block of a Versand mail page (spec 1.176): the next events of a calendar. Mail pages only, never part of an article. */
export interface EventsBlock { id: string; type: 'events'; calendarKey: string; title?: string; maxEvents: number }

/**
 * The Anmeldung block of a Versand mail page: one event the recipients answer, with their personal «An- oder abmelden» link.
 * `text` stands above the event; absent = the default (`MAIL_REGISTRATION_TEXT`), '' = no text. Mail pages only, top level only.
 */
export interface RegistrationBlock { id: string; type: 'registration'; caleventKey: string; text?: string }

/** The blocks of a Versand mail page: the free article blocks plus the events and the Anmeldung block. */
export const MAIL_BLOCK_TYPES = [...SHARED_BLOCK_TYPES, 'events', 'registration'] as const;
/** Every block type the editor knows, of an article or a mail; `MAIL_BLOCK_TYPES` are those a mail offers. */
export type MailBlockType = ArticleBlockType | (typeof MAIL_BLOCK_TYPES)[number];
/** Every block type the editor knows, in the library's order: an article's, then those only a mail offers. */
export const EDITOR_BLOCK_TYPES: readonly MailBlockType[] = [...new Set<MailBlockType>([...ARTICLE_BLOCK_TYPES, ...MAIL_BLOCK_TYPES])];

export type ArticleBlock = TextBlock | ImageBlock | GalleryBlock | ButtonBlock | ColumnsBlock | CalloutBlock | DividerBlock | SpaceBlock | BeforeAfterBlock;
/** A mail holds no before/after block; the editor and its panel still meet one while an article is turned into a mail. */
export type MailBlock = ArticleBlock | EventsBlock | RegistrationBlock;

// --------------------------------------- BUTTON ----------------------------------------
export interface ButtonSection extends BaseSection {
  type: 'button';
  properties: ButtonConfig;
}

export interface ButtonConfig {
  icon: IconConfig;
  style: ButtonStyle;
  action: ButtonActionConfig;
  imageStyle: ImageStyle;
}

export interface IconConfig {
    name: string; // either ion-icon name (e.g. download, contains -) or FileTypeIcon (e.g. pdf) that resolves into assets/filetypes/file-pdf-light.svg
    size: number; // size in px, default is 60, if size is not given, it is set to 60% of the button size (min(width, height))
    slot: Slot; // default is 'start'
}

export interface ButtonStyle {
    label: string; // the label on the button
    shape: 'round' | 'default';
    fill: 'clear' | 'outline' | 'solid';
    width: string; // should be bigger than the iconSize, default is same value for width and height (cicle button)
    height: string;
    color: ColorIonic; // default is ColorIonic.Primary
}

export interface ButtonActionConfig {
  type: ButtonAction; // default is 'none'
  url: string; // the url to navigate to
  altText: string; // alt text for the button, default is the label
}

// --------------------------------------- CALENDAR ----------------------------------------
export interface CalendarSection extends BaseSection {
  type: 'cal';
  // title is from BaseSection
  // name is from BaseSection:  calendar name to show (all, my, explicit)
  properties: CalendarOptions;   // from FullCalendar
}

/*
{
  "calendarOptions": {
    "editable": true,
    "headerToolbar": {
      "center": "title",
      "left": "prev,next,today",
      "right": "dayGridMonth,timeGridWeek,timeGridDay"
    },
    "initialView": "timeGridWeek",
    "locale": "deLocal",
    "slotMaxTime": "22:00:00",
    "slotMinTime": "05:00:00",
    "weekNumbers": true
  }
}
  see:  https://fullcalendar.io/docs#toc
*/

// --------------------------------------- CHART ----------------------------------------
export interface ChartSection extends BaseSection {
  type: 'chart';
  properties: EChartsOption;
}

/*
see: https://echarts.apache.org/en/option.html#title
*/

// --------------------------------------- CHAT ----------------------------------------
export interface ChatSection extends BaseSection {
  type: 'chat';
  properties: ChatConfig;
}

export interface ChatConfig {
  id: string; // the id of the chat channel, default is 'chat'
  name: string; // the name of the chat channel, default is 'Chat'
  url: string; // the image of the chat channel, default is ''
  description: string; // the description of the chat channel, default is ''
  type: string; // the type of the chat channel, default is 'messaging'
  showChannelList: boolean; // if true, the channel list is shown, default is true
  matrixHomeserver?: string; // Matrix homeserver URL, default is 'https://matrix.bkchat.etke.host'
}

// --------------------------------------- EVENTS ----------------------------------------
export interface EventsSection extends BaseSection {
  type: 'events';
  properties: EventsConfig;
}

export interface EventsConfig {
  // the list of calendars is typically resolved by the caller based on the currentUser
  // calendarName: string; // calendar name to show: all, my or an explicit calendar name; its name from BaseSection
  // title is from BaseSection
  moreUrl: string; // url to navigate to when 'more' button is clicked
  // later: showPager: boolean; // if true, show pager to navigate between months/weeks/days
  // later: pageSize: number; // number of events per page
  maxEvents: number; // maximum number of events to show
  showPastEvents: boolean; // if true, show past events
  showUpcomingEvents: boolean; // if true, show upcoming events
  showEventTime: boolean; // if true, show event time
  showEventLocation: boolean; // if true, show event location
  /** where a clicked event opens on the website: '_self' (same tab, the default when absent) or '_blank' (new tab/window) */
  linkTarget?: EventsLinkTarget;
}
export type EventsLinkTarget = '_self' | '_blank';

// --------------------------------------- COURSE ----------------------------------------
/** The announced courses of the tenant (spec 1.166). The list itself is read from the public course projection. */
export interface CourseSection extends BaseSection {
  type: 'course';
  properties: CourseConfig;
}

export interface CourseConfig {
  audience: ApplicationKind[]; // which application kinds the section shows courses for; [] = all
  emptyText: string; // shown when no course is announced; '' = the section is hidden; translations in emptyTextI18n
  emptyTextI18n?: I18nString;
}

// --------------------------------------- HERO ----------------------------------------
export interface HeroSection extends BaseSection {
  type: 'hero';
  properties: HeroConfig;
}

export interface HeroConfig {
  logo: ImageConfig; // the logo image
  hero: ImageConfig; // the hero background image
  imageStyle: ImageStyle;
  chips?: string[]; // short facts under the title, e.g. date, coordinates, place (travel journal, spec 1.113)
  ctas?: SectionCta[];      // call-to-action buttons
  overlay?: HeroOverlay;    // text overlay on the hero image (travel journal, spec 1.154); absent => none
  height?: 'S' | 'M' | 'L' | 'full' | number; // number = px; absent => as today
  focus?: 'center' | 'top' | 'bottom'; // vertical focus of the cropped hero image
  gradient?: HeroGradient;  // colours of the band drawn when there is no hero image (website); absent => primary / secondary
  facts?: SectionFact[];    // facts list beside/under the title, at most SECTION_FACTS_MAX (spec 1.214 §5.3)
  factsLabel?: string;      // heading of the facts list
  factsLabelI18n?: I18nString;
  sideImage?: ImageConfig;  // picture next to the title block (spec 1.214 §5.3)
  display?: HeroDisplay;    // website: 'banner' = a framed action box; absent = the standard hero
  scene?: HeroScene;        // layered scene of the «Szene» hero variant (website; kwa spec 2026-12-12 §5)
  variant?: HeroVariant;    // 'zoom' = the globe-to-location flight instead of the cover image (spec 1.216); absent = 'image'
  zoom?: HeroZoomConfig;    // the location the zoom hero flies to; only read with variant 'zoom' (spec 1.216)
}

/** how a hero draws its background: the cover image, or the zoom flight to a location (spec 1.216); one shared list */
export const HERO_VARIANTS = ['image', 'zoom'] as const;
export type HeroVariant = (typeof HERO_VARIANTS)[number];

/**
 * The target of the zoom hero (spec 1.216). `locationKey` -> locations is the link; latitude, longitude and label are a snapshot
 * taken when the location was chosen, so the website (no Firestore) can fly without a lookup. A moved location is not followed.
 */
export interface HeroZoomConfig {
  locationKey: string;
  latitude: number;
  longitude: number;
  label: string;
  zoom?: number;    // final camera zoom, 1-19; absent = 16.4
  pitch?: number;   // final tilt in degrees, 0-80; absent = 62
  bearing?: number; // final heading in degrees, -180..180; absent = -25
}

/** most layers of a hero scene (back to front) */
export const HERO_SCENE_LAYERS_MAX = 4;

/** The four colours (#rgb or #rrggbb) of a hero scene: all or none. */
export interface HeroSceneColors {
  background: string;
  text: string;
  accent: string;
  accentText: string;
}

/** The «Szene» hero variant: up to HERO_SCENE_LAYERS_MAX stacked pictures (back to front) and optional colours. */
export interface HeroScene {
  layers: ImageConfig[];
  colors?: HeroSceneColors;
}

/** How the website draws a hero besides the standard look; absent = standard. */
export const HERO_DISPLAYS = ['banner'] as const;
export type HeroDisplay = (typeof HERO_DISPLAYS)[number];

/** The two colours (#rgb or #rrggbb) of the gradient band of a hero without image: left and right glow. */
export interface HeroGradient {
  from: string;
  to: string;
}

export interface HeroOverlay {
  title: boolean;
  subtitle: boolean;
  coords: boolean;
  weather: boolean;
  label: string;
  position: 'bottom-left' | 'bottom-center' | 'center' | 'top-left';
  color: string;      // css color of the overlay text
  darkening: number;  // percent, darkening of the image behind the text
  fontSize: 'S' | 'M' | 'L';
}

export const HERO_OVERLAY_DEFAULT: HeroOverlay = {
  title: true,
  subtitle: true,
  coords: true,
  weather: true,
  label: '',
  position: 'bottom-left',
  color: '#ffffff',
  darkening: 40,
  fontSize: 'M',
};

// --------------------------------------- IFRAME ----------------------------------------
export interface IframeSection extends BaseSection {
  type: 'iframe';
  properties: IframeConfig;
}

/** The heights an iframe section offers: S 300px, M 400px, L 600px, full 80vh. Its width is always the section's. */
export type IframeHeight = 'S' | 'M' | 'L' | 'full';
export const IFRAME_HEIGHTS: readonly IframeHeight[] = ['S', 'M', 'L', 'full'];

export interface IframeConfig {
  url: string; // the url of the embedded page (https, on the embed allowlist)
  height?: IframeHeight; // absent = derived from a legacy `style`, else 'M'
  /** @deprecated free css of a section stored before 2026-11-27; only read to derive `height`, never written */
  style?: string;
}

// --------------------------------------- INVITATIONS ----------------------------------------
export interface InvitationsSection extends BaseSection {
  type: 'invitations';
  properties: InvitationsConfig;
}

export interface InvitationsConfig {
  // the list of invitations is typically resolved by the caller based on the currentUser
  // scope: string; // determines the invitations to show: all, my or an explicit calevent key; stored as the name from BaseSection
  // title is from BaseSection
  moreUrl: string; // url to navigate to when 'more' button is clicked
  // later: showPager: boolean; // if true, show pager to navigate between months/weeks/days
  // later: pageSize: number; // number of events per page
  maxItems: number; // maximum number of invitations to show
  showPastItems: boolean; // if true, show past events
  showUpcomingItems: boolean; // if true, show upcoming events
}

// --------------------------------------- MAP ----------------------------------------
export interface MapSection extends BaseSection {
  type: 'map';
  properties: MapConfig;
}

export interface MapConfig {
  centerLatitude: number;
  centerLongitude: number;
  zoom: number;
  useCurrentLocationAsCenter: boolean;
  // travel journal (spec 1.154 §3, plan phase 5 decision 4); absent on every other map. In the journal the map is
  // centred on the footprint, so centerLatitude/centerLongitude/useCurrentLocationAsCenter are ignored there.
  layer?: string; // id of the journal base layer (journal-base-layer.util); absent = the journal's selected layer
  showRoute?: boolean; // also draw the journal route (photo positions in time order); absent = off
  // map editor (2026-11-27); all optional, absent on maps stored before
  showLocateButton?: boolean; // offer «Mein Standort» to the reader; absent = useCurrentLocationAsCenter (as before)
  locationKeys?: string[]; // FK -> locations: shown as pins, in this order; absent = no pins
  pinFields?: MapPinField[]; // what a pin says about its location, in this order; absent = ['name']
  centerLocationKey?: string; // FK -> locations: the location the centre was taken from (spec 1.216); absent = a view of its own
}

/** the location fields a map pin can show (`MapConfig.pinFields`) */
export const MAP_PIN_FIELDS = ['name', 'address', 'what3words', 'seaLevel', 'notes'] as const;
export type MapPinField = (typeof MAP_PIN_FIELDS)[number];

// --------------------------------------- MESSAGES ----------------------------------------
/**
 * Shows the latest messages.
 * Messages are chat messages to the current user in her channels.
 * The messages section properties can be used to configure how many messages to show, whether to show past messages (e.g. messages that are older than a certain date), and whether to show upcoming messages (e.g. messages that are newer than a certain date).
 * The messages section can also show the time and location of the messages if available.
 * The messages section can also have a "more" button that navigates to a specified url, normally the list of all messages.
 */
export interface MessagesSection extends BaseSection {
  type: 'messages';
  properties: MessagesConfig;
}

export interface MessagesConfig {
  // title is from BaseSection
  moreUrl: string; // url to navigate to when 'more' button is clicked
  maxItems: number; // maximum number of messages to show
}

// --------------------------------------- NOTICES ----------------------------------------
/**
 * Shows the reader's latest Mitteilungen (notices, spec 1.145): the In-App delivery of a Versand.
 * Each row opens the notice page.
 */
export interface NoticesSection extends BaseSection {
  type: 'notices';
  properties: NoticesConfig;
}

export interface NoticesConfig {
  // title is from BaseSection
  moreUrl: string; // url to navigate to when 'more' button is clicked, '' hides the button
  maxItems: number; // maximum number of notices to show
}

// --------------------------------------- MARKETPLACE ----------------------------------------
/**
 * The open listings of one marketplace board (spec 1.183 §11.7): cards that open the listing page, and a
 * «Neues Inserat» button. A board is picked by its okey; an optional category narrows the listings.
 */
export interface MarketplaceSection extends BaseSection {
  type: 'marketplace';
  properties: MarketplaceConfig;
}

export interface MarketplaceConfig {
  // title is from BaseSection
  boardKey: string; // okey of the board; '' = not configured yet
  categoryKey: string; // item name of the board's category list; '' = all categories
  maxItems: number; // maximum number of listings to show
  view: 'list' | 'grid';
  showNewButton: boolean; // offer «Neues Inserat» to those who may post on the board
}

// --------------------------------------- FILES ----------------------------------------
/**
 * A view of the document system (spec 1.189): the file browser started at a folder, with preset filters.
 * A saved view is a page of type `files` holding one such section; the section can also sit on a content
 * page. The config is the same one a link view carries in its query params (`filesConfigUrl`).
 *
 * Preset filters NARROW: they apply before the reader's filter bar. Upload, move and delete rights are not
 * part of a view — they stay with the folder (`membersMayUpload`) and the roles, so a view never grants one.
 */
export interface FilesSection extends BaseSection {
  type: 'files';
  properties: FilesConfig;
}

/** The file classes a view can be narrowed to (mirrors `MimeClass` of `@okr/content-document-util`). */
export type FilesMimeClass = 'image' | 'pdf' | 'video' | 'audio' | 'doc';

/** The columns the file browser sorts by. `type` is the `document_type` category item. */
export type FilesSortField = 'title' | 'type' | 'size' | 'dateOfDocLastUpdate';

export interface FilesConfig {
  folder: string;          // start folder okey, or 'root' for the tenant's virtual root folder
  lockToFolder: boolean;   // readers cannot go above `folder`
  recursive: boolean;      // also list the files of every folder below the current one
  types: string[];         // document_type items; [] = all
  tags: string;            // comma-separated; a file matches if it has ANY of them; '' = all
  namePattern: string;     // glob on the file name or title ('Protokoll*', '*.pdf'); '' = all
  mime: FilesMimeClass[];  // [] = all
  view: 'list' | 'grid';
  sort: FilesSortField;
  sortAsc: boolean;
  showFilterBar: boolean;  // readers may refine the view in the filter bar
}

// --------------------------------------- NEWS ----------------------------------------
/**
 * Shows the latest news.
 * News are written as Articles on a BlogPage, and the news section lists links to the latest news articles based on the creation date.
 * The news section properties can be used to configure how many news items to show, whether to show past news (e.g. news that are older than a certain date), and whether to show upcoming news (e.g. news that are newer than a certain date).
 * The news section can also show the time and location of the news if available.
 * The news section can also have a "more" button that navigates to a specified url, normally the blog page that shows all news articles.
 */
export interface NewsSection extends BaseSection {
  type: 'news';
  properties: NewsConfig;
}

export interface NewsConfig {
  // title is from BaseSection
  moreUrl: string; // url to navigate to when 'more' button is clicked
  showMoreButton: boolean; 
  maxItems: number; // maximum number of news items to show
  blogPageKey: string; // the key of the blog page where the news articles are stored, used for navigation when clicking on a news item
  tag?: string; // only news with this tag; on a group page the group key (spec 1.165 NW2). Absent = all news.
}

// --------------------------------------- PEOPLE ----------------------------------------
/**
 * The people section shows a list of persons with their avatars and names. 
 * The properties configure the layout (card, grid, slider), the portrait (size, radius, face crop,
 * background via imgix), how the names are displayed and which details (function, email) are shown.
 */
export interface PeopleSection extends BaseSection {
  type: 'people';
  properties: PeopleConfig;
}

export interface PeopleConfig {
  avatar: AvatarConfig;
  type: 'persons' | 'group' | 'responsibility';
  persons: AvatarInfo[]; // explicit list of persons to be shown
  groupId?: string; // members of this group are shown
  /**
   * type 'group' only: members of `groupId` that are NOT shown in this section (app and website), e.g. a
   * group admin who is not a coach. AvatarInfo (not just the key) so the form can label its chips; only
   * `key` is read for the filter. Cleared when another group is chosen.
   */
  excludedPersons?: AvatarInfo[];
  responsibilityIds?: string[]; // persons with these responsibilities are shown (responsible and delegate of each)
  /**
   * 'group.<okey>': after the chosen `responsibilityIds`, every responsibility with this `parentKey` that is
   * not archived and valid today is shown too (by name, then the responsible's name) — a team such as
   * «Trainerteam» follows its responsibilities without editing the section.
   */
  responsibilityParentKey?: string;
  /** display name of `responsibilityParentKey` (the group's name when it was chosen), for the form only */
  responsibilityParentName?: string;
  /** @deprecated replaced by responsibilityIds; still read from sections saved before 2026-11-13 */
  responsibilityId?: string;
  /** keys of persons that are not shown (1.181), whatever the source; for type 'group' the stale `excludedPersons` count too */
  hiddenKeys?: string[];
  /** person keys in the wanted order (1.181), type 'group' and 'responsibility'; unlisted persons follow in source order */
  orderKeys?: string[];
}

/** The website width of a people section (AvatarConfig.width). */
export type PeopleWidth = 'full' | 'article';
export const PEOPLE_WIDTHS: PeopleWidth[] = ['full', 'article'];

/** Portrait size of a people section (1.181): S 120 px, M 200 px, L 300 px. */
export type PeopleSize = 'S' | 'M' | 'L';
export const PEOPLE_SIZES: PeopleSize[] = ['S', 'M', 'L'];
/** Portrait shape: round = 50%, rounded = 5px, square = 0. */
export type PeopleShape = 'round' | 'rounded' | 'square';
export const PEOPLE_SHAPES: PeopleShape[] = ['round', 'rounded', 'square'];
/** Portrait fill: the photo as uploaded, the tenant's primary colour, or primary/secondary alternating. */
export type PeopleFill = 'original' | 'primary' | 'alternating';
export const PEOPLE_FILLS: PeopleFill[] = ['original', 'primary', 'alternating'];
/** Where the name and details sit relative to the portrait. */
export type PeopleTextPosition = 'below' | 'right' | 'overlay';
export const PEOPLE_TEXT_POSITIONS: PeopleTextPosition[] = ['below', 'right', 'overlay'];

/** How the persons of a people section are laid out. */
export type PeopleView = 'card' | 'grid' | 'slider';
export const PEOPLE_VIEWS: PeopleView[] = ['card', 'grid', 'slider'];

/**
 * Which details are shown with each person (the name itself is governed by `nameDisplay`):
 * - function: the person's label, or the responsibility's name
 * - email: the email address is shown (as a mailto link)
 * - emailLink: the whole person card is a mailto link (the address itself is not shown unless 'email' is set too)
 */
export type PeopleInfo = 'function' | 'email' | 'emailLink';
export const PEOPLE_INFOS: PeopleInfo[] = ['function', 'email', 'emailLink'];

/** Where the details sit relative to the image. */
export type PeopleInfoPosition = 'overlayTop' | 'overlayBottom' | 'above' | 'below' | 'left' | 'right';
export const PEOPLE_INFO_POSITIONS: PeopleInfoPosition[] = ['overlayTop', 'overlayBottom', 'above', 'below', 'left', 'right'];

/**
 * The background of the portrait (imgix):
 * - original: the photo as uploaded
 * - removed: background cut out (bg-remove=true, transparent)
 * - orgColor: background cut out and filled with the tenant's primary or secondary colour (or both, alternating)
 * - colors: background cut out and filled with 1–4 colours, cycled over the persons
 * Every mode except `original` uses the paid imgix background removal.
 */
export type PeopleBackground = 'original' | 'removed' | 'orgColor' | 'colors';
export const PEOPLE_BACKGROUNDS: PeopleBackground[] = ['original', 'removed', 'orgColor', 'colors'];
/** The tenant colour of background = orgColor; 'alternating' cycles primary, secondary, primary, … over the persons. */
export type PeopleOrgColor = 'primary' | 'secondary' | 'alternating';
export const PEOPLE_ORG_COLORS: PeopleOrgColor[] = ['primary', 'secondary', 'alternating'];

/** Placeholder in `altText` that is replaced by the full name of each person. */
export const PEOPLE_NAME_PLACEHOLDER = '@NAME@';

export interface AvatarConfig {
  altText: string; // alt text for each image; @NAME@ is replaced by the person's full name
  color: ColorIonic; // background color of the info area (ion-item), default is ColorIonic.Light
  linkedSection: string; // this section content will be shown in a modal when the list name is clicked
  nameDisplay: NameDisplay; // NameDisplay enum incl. None, default is FirstLast
  title: string; // name of the person list (e.g. Vorstand), shown beside / above the persons when set

  // view
  view: PeopleView; // default: card
  perRow: number; // slider: persons visible per slide (3-10)
  sliderRows: number; // slider: number of slider lines (1-4)
  /**
   * Width of the section on the published website: 'full' = the wide content column (max-w-6xl, as before),
   * 'article' = aligned with the text column of the articles (max-w-3xl). Absent = 'full'.
   */
  width?: PeopleWidth;

  // image
  imgWidth: number; // px
  imgHeight: number; // px
  imgRadius: string; // border radius: 'NNpx' or '50%' (circle)
  facePad: number; // imgix fit=facearea facepad (0 = off: crop=faces, otherwise 1-2)
  background: PeopleBackground;
  bgOrgColor: PeopleOrgColor; // used when background = orgColor
  bgColors: string[]; // hex colours (#rrggbb), used when background = colors
  grayscale: boolean; // portrait in black and white (sat=-100); with a removed background only the person, never the fill colour

  /** 1.181 look choices; when absent the look is derived from the old fields above (see `resolvePeopleLook`) */
  size?: PeopleSize;
  shape?: PeopleShape;
  fill?: PeopleFill;
  textPosition?: PeopleTextPosition;

  // info
  info: PeopleInfo[]; // details shown besides the name
  infoPosition: PeopleInfoPosition;

  /** @deprecated replaced by nameDisplay = None; still read from sections saved before 2026-11-10 */
  showName?: boolean;
  /** @deprecated replaced by info 'function'; still read from sections saved before 2026-11-10 */
  showLabel?: boolean;
}

// --------------------------------------- RESPONSIBILITY ----------------------------------------
export interface ResponsibilitySection extends BaseSection {
  type: 'responsibility';
  properties: ResponsibilityConfig;
}

export interface ResponsibilityConfig {
  okey: string;           // okey of the ResponsibilityModel to display
  showAvatar: boolean;    // default: true — show avatar of responsible person
  showName: boolean;      // default: true — show name of responsible person
  showDescription: boolean; // default: true — clicking opens a modal with responsibility.notes
}

// --------------------------------------- RAG ----------------------------------------
/**
 * A RAG (retrieval augmented generation) section as a chat interface with specific domain knowledge. 
 * The RAG section can be used to ask questions and get answers based on the domain knowledge, 
 * which is typically stored in documents that are embedded into a vector database and connected to the RAG system.
 * Essentially, this section lets the user input his question, sends it to the external RAG system, 
 * and shows the answer from the RAG system in a chat-like interface.
 */
export interface RagSection extends BaseSection {
  type: 'rag';
  properties: RagConfig;
}

export interface RagConfig {
  model: string;            // LLM model id, e.g. 'gemini-3-flash-preview'
  systemPrompt?: string;    // optional system prompt steering the assistant
  documentScope?: string;   // optional folder path or tag limiting the retrieved documents
  maxTokens?: number;       // optional cap on the response length
}

// --------------------------------------- TABLE ----------------------------------------
/**
 * The table section shows a table with a header and body. 
 * The properties of the table section can be used to configure the content of the table (header and body), 
 * the grid style (e.g. gap, background color, padding), and the style of the header and body (e.g. text color, font size, border).
 * The data property contains the content of the table, where the header is a list of strings that represent the column headers, 
 * and the body is a list of strings that represent the content of the fields, from top left to bottom right (row by row and column by column).
 */
export interface TableSection extends BaseSection {
  type: 'table';
  properties: TableConfig;
}

export interface TableConfig {
  data: {
    header: string[]; // column headers: strings or html, the length determines the number of columns
    body: string[]; // the content of the fields, from top left to bottom right (row by row)
  },
  grid: TableGrid;
  header: TableStyle;
  body: TableStyle;
  /** the columns as the table editor sets them; when present, `grid.template` is written from them (older apps keep reading it) */
  columns?: TableColumn[];
  /** how the table fits a narrow container; absent = 'auto' below 'mobile' */
  responsive?: TableResponsive;
}

/** width of a column: 'auto' shares the rest, 'narrow' / 'wide' are flexible presets, or a CSS length (e.g. '25%', '120px') */
export type TableColumnWidth = 'auto' | 'narrow' | 'wide' | string;
export type TableAlign = 'left' | 'center' | 'right';

export interface TableColumn {
  width: TableColumnWidth;
  align?: TableAlign;
}

/**
 * 'stack': below the breakpoint each row becomes a block (cells labelled with their header, or label above value for two columns).
 * 'scroll': the table keeps its columns and scrolls sideways, the first column pinned.
 * 'auto': stack for up to two columns, scroll for more.
 */
export type TableResponsiveMode = 'auto' | 'stack' | 'scroll';
export type TableBreakpoint = 'mobile' | 'tablet';
export const TABLE_RESPONSIVE_MODES: readonly TableResponsiveMode[] = ['auto', 'stack', 'scroll'];
export const TABLE_BREAKPOINTS: readonly TableBreakpoint[] = ['mobile', 'tablet'];

export interface TableResponsive {
  mode: TableResponsiveMode;
  breakpoint: TableBreakpoint;
}

export interface TableGrid {
    template: string;
    /** not drawn (the renderer sets no gap); kept for stored documents */
    gap: string;
    /** not drawn; kept for stored documents */
    backgroundColor: string;
    /** not drawn; kept for stored documents */
    padding: string;
    showTitleAs: 'title' | 'legend' | 'header' | 'none';
}

export interface TableStyle {
  backgroundColor: string;
  textAlign: string;
  fontSize: string;
  fontWeight: string;
  padding: string;
  textColor: string;
  border: string;
}

// --------------------------------------- TASKS ----------------------------------------
/**
 * Shows the tasks of the current user.
 */
export interface TasksSection extends BaseSection {
  type: 'tasks';
  properties: TasksConfig;
}

export interface TasksConfig {
  // title is from BaseSection
  moreUrl: string; // url to navigate to when 'more' button is clicked
  // later: showPager: boolean; // if true, show pager to navigate between months/weeks/days
  // later: pageSize: number; // number of events per page
  maxItems: number; // maximum number of tasks to show
}

// --------------------------------------- LIST ----------------------------------------
/**
 * A shared, live checklist (spec 1.195). The list's identity is the section's okey; the entries
 * live in the `listItems` collection (ListItemModel).
 */
export interface ListSection extends BaseSection {
  type: 'list';
  properties: ListConfig;
}

export interface ListConfig {
  /** Group whose members may read and edit the list. '' = every signed-in member of the tenant. */
  groupKey: string;
  /** Show the «erledigt» block (true) or hide ticked entries entirely (false). Default true. */
  showCompleted: boolean;
  /** Show «Erledigte entfernen». Default true. */
  allowClear: boolean;
}

// --------------------------------------- UHU LIBRARY ----------------------------------------
/**
 * The help library of «Users help users» (spec 1.188 §14.8): published `uhu-library` entries as cards that open the
 * entry page. Shows nothing in a tenant without the UHU feature.
 */
export interface UhuLibrarySection extends BaseSection {
  type: 'uhu-library';
  properties: UhuLibraryConfig;
}

export interface UhuLibraryConfig {
  /** item names of the `uhu-topics` list; an entry of any of them is shown. [] = every topic */
  topicKeys: string[];
  /** newest publication first, or the best average rating first */
  sort: 'newest' | 'best';
  /** maximum number of entries to show (default 6) */
  max: number;
}

// --------------------------------------- TRACKER ----------------------------------------
export interface TrackerSection extends BaseSection {
  type: 'tracker';
  properties: TrackerConfig;
}

export interface TrackerConfig {
  autostart: boolean; // if true, the tracker starts automatically, default is false
  intervalInSeconds: number; // the interval in seconds for the tracker, default is 900 (15 min)
  enableHighAccuracy: boolean; // high accuracy (such as GPS, if available), default is true
  maximumAge: number; // the maximum wait time in milliseconds of a possible cached position that is acceptable to return, default is 0
  exportFormat: 'kmz' | 'json' | 'csv'; // the format for exporting the data, default is 'kmz'
}

// --------------------------------------- JOURNAL TRACK ----------------------------------------
/**
 * A recorded tracker track shown inside a travel-journal footprint (spec 1.154 §6, plan phase 5 decision 1). The
 * section only refers to the journal's derived track copy (change-log entity `track`, `journals/{jk}/tracks/{trackKey}`);
 * it holds no points itself. Named `Journal…` because `TrackSection` is a recorded trip's section (trip.model.ts).
 */
export interface JournalTrackSection extends BaseSection {
  type: 'track';
  properties: JournalTrackConfig;
}

export interface JournalTrackConfig {
  track: { trackKey: string }; // key of the journal's `track` entity (`trk__<journalKey>__<tripKey>`); '' = no track chosen yet
}

// --------------------------------------- VIDEO ----------------------------------------
export interface VideoSection extends BaseSection {
  type: 'video';
  properties: VideoConfig;
}

/** How wide a video is against its height; absent on a section stored before 2026-11-27 = '16:9'. */
export type VideoAspectRatio = '16:9' | '4:3' | '1:1' | '9:16';
export const VIDEO_ASPECT_RATIOS: readonly VideoAspectRatio[] = ['16:9', '4:3', '1:1', '9:16'];

/**
 * A video: an embedded YouTube/Vimeo player (`baseUrl` + `url`) or an album video (`documentKey`). The editor takes the link as
 * pasted and writes these fields (`parseVideoSource` in @okr/content-document-util). The player always fills the width; its height
 * follows `aspectRatio`. (Before 2026-11-27 also `width`, `height`, `frameborder`: no reader used them, old documents still carry them.)
 */
export interface VideoConfig {
  url: string; // the video id of the player (YouTube: 11 characters; Vimeo: the number, a private video with '?h=<hash>')
  baseUrl: string; // the player's embed url the id is appended to, e.g. https://www.youtube-nocookie.com/embed/
  documentKey: string; // album video (DocumentModel okey, spec 1.82 §7.3); set → card instead of the iframe
  aspectRatio?: VideoAspectRatio; // absent = '16:9'
  clips?: ImageConfig[]; // explicit clip list (travel journal, spec 1.154)
}

// --------------------------------------- FORM ----------------------------------------
/** 'inline' = the form is drawn in the page; 'dialog' = it opens in a dialog from a link to the section (spec 1.214 §5.6). */
export const FORM_SECTION_DISPLAYS = ['inline', 'dialog'] as const;
export type FormSectionDisplay = (typeof FORM_SECTION_DISPLAYS)[number];

export interface FormSection extends BaseSection {
  type: 'form';
  properties: FormSectionConfig;
}

export interface FormSectionConfig {
  /** Absent = 'inline'. */
  display?: FormSectionDisplay;
  formKey: string;
  mappingKey?: string;
  url?: string;
  responsibilityKey?: string;
  emailAddresses?: string[];
  showCaptcha: boolean;
  encryptFileUpload: boolean;
  rateLimit: { limit: number; periodMinutes: number };
  /** §8.1 — values for the form's `implicit` fields, keyed by field `key`; wins over the field's `defaultValue`. */
  implicitValues?: Record<string, BaseType>;
  // §11 — per-section overrides of the form's acceptance rules; absent = inherit from the form definition.
  isOpen?: boolean;
  closesAt?: string;
  maxResponses?: number;
  showRemaining?: boolean;
  closedMessage?: string;
  /**
   * The page's parameter for the form: fixed answers of visible choice fields (category, dropdown, radio),
   * keyed by field `key` — e.g. the contact form on «Junioren» fixes its topic to 'junior'. A field with a
   * value here is not shown and the server stores this value whatever the client sends; a field without
   * one is asked as usual. Absent or '' = the filler chooses.
   */
  fixedValues?: Record<string, string>;
}

// --------------------------------------- WEATHER ----------------------------------------
/**
 * One section type for all eight weather widgets. The widget is chosen by `variant`
 * rather than by its own `SectionType`: they share the data source, the location and
 * the configuration, so eight types would mean eight dispatcher branches, vest suites
 * and configuration forms for no gain.
 */
export type WeatherVariant =
  'day-horizontal' | 'day-vertical' | 'forecast_overview' | 'forecast_detail' |
  'forecast_table' | 'hourly_detail' | 'map' | 'rain_radar';

export interface WeatherSection extends BaseSection {
  type: 'weather';
  properties: WeatherConfig;
}

export interface WeatherConfig {
  variant: WeatherVariant;
  /** Empty ⇒ inherit the page's `locationKey`. */
  locationKey: string;
  /** Only `variant: 'map'` — 4 to 10 locations shown as pins. */
  locationKeys?: string[];
  /** Only `variant: 'forecast_overview'`. Default 'horizontal'. */
  orientation?: 'horizontal' | 'vertical';
  /** forecast_overview / forecast_table / forecast_detail — number of days, default 6. */
  days?: number;
}

// --------------------------------------- CONNECTIONS ----------------------------------------
/**
 * Public-transport connections to a place, «So erreichst du uns» (spec 1.131 §4.1). Both keys
 * are `LocationModel` okeys; the viewer may still change the start and the time in the view,
 * which never writes back here.
 */
export interface ConnectionsSection extends BaseSection {
  type: 'connections';
  properties: ConnectionsConfig;
}

export interface ConnectionsConfig {
  /** Empty ⇒ inherit the page's `locationKey`. */
  destinationKey: string;
  /** Empty ⇒ the viewer's current position. */
  sourceKey: string;
  /** Favourites offered at the top of the Von/Nach picker: the tenant's default org. Default true. */
  favoriteDefaultOrg: boolean;
  /** Favourites offered at the top of the Von/Nach picker: the viewer's home address. Default true. */
  favoriteHomeAddress: boolean;
  /** Saved locations pinned as favourites, in this order. Default []. */
  favoriteLocationKeys: string[];
  /** Initial anchor of the date/time row (same values as `TransitAnchor`). Default 'departAt'. */
  anchor: 'departAt' | 'arriveBy';
  /** Show «In Kalender eintragen» on a chosen connection. Default true. */
  allowAddToCalendar: boolean;
}

// --------------------------------------- DEPARTURES ----------------------------------------
/**
 * Live departures at the stop next to a place, with disruption messages (spec 1.130 §6.4). The
 * location is a `LocationModel` okey; the stop is the nearest one unless a `stopRef` is pinned.
 */
export interface DeparturesSection extends BaseSection {
  type: 'departures';
  properties: DeparturesConfig;
}

export interface DeparturesConfig {
  /** Empty ⇒ inherit the page's `locationKey`. */
  locationKey: string;
  /** Swiss stop id (`ch:1:sloid:…`); empty ⇒ the stop nearest to the location. */
  stopRef: string;
  /** Name of the pinned stop, so the header renders before the first answer. */
  stopName: string;
  /** Departures shown, 1–20, default 8. */
  limit: number;
  /**
   * Minutes on foot to the stop; -1 ⇒ derived from the walking distance. A number rather than an
   * optional field: section saves merge, so a removed key would never leave the stored document.
   */
  walkMinutes: number;
}

// --------------------------------------- ENERGY ----------------------------------------
/**
 * Municipal energy figures: consumption, production, solar, heating, e-mobility and tariffs of one
 * municipality, with a comparison table against up to four others. Both keys are `LocationModel`
 * okeys of type `city`.
 */
export interface EnergySection extends BaseSection {
  type: 'energy';
  properties: EnergyConfig;
}

export interface EnergyConfig {
  /** The municipality. Required: unlike weather, the page's `locationKey` is not inherited. */
  locationKey: string;
  /** Up to four further municipalities for the comparison table. Always present, may be empty. */
  compareKeys: string[];
}

// --------------------------------------- CONTACT ----------------------------------------
/**
 * «So findest du uns»: one organization and one contact person, optionally a map of the
 * organization's postal address and a contact form, arranged by a drag-and-drop layout.
 * Contact data (address, email, phone) is never copied into the section: the renderer reads it
 * live from the address-directory projection, so it follows the privacy floors of each viewer.
 */
export interface ContactSection extends BaseSection {
  type: 'contact';
  properties: ContactConfig;
}

/** Every block a contact layout can place. `title`/`subTitle` are the base section's fields. */
export const CONTACT_ELEMENTS = [
  'title', 'subTitle',
  'orgLogo', 'orgName', 'orgAddress', 'orgEmail', 'orgPhone',
  'personAvatar', 'personName', 'personAddress', 'personEmail', 'personPhone',
  'map', 'form',
] as const;
export type ContactElement = (typeof CONTACT_ELEMENTS)[number];

/** The fields of the contact form, in display order. */
export const CONTACT_FORM_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'message'] as const;
export type ContactFormFieldName = (typeof CONTACT_FORM_FIELDS)[number];

export interface ContactFormField {
  name: ContactFormFieldName;
  isVisible: boolean;
  isRequired: boolean;
}

/** One column of a layout row; `width` is its share of the row (1–3, like CSS fr units). */
export interface ContactColumn {
  width: number;
  elements: ContactElement[];
}

/** A row of 1–3 columns. Rows hold objects, not nested arrays: Firestore rejects arrays of arrays. */
export interface ContactRow {
  columns: ContactColumn[];
}

/** The named starting layouts; 'custom' once the user has moved anything. */
export const CONTACT_LAYOUTS = ['classic', 'split', 'cards', 'formFocus', 'stacked', 'custom'] as const;
export type ContactLayout = (typeof CONTACT_LAYOUTS)[number];

export interface ContactConfig {
  /** okey of the organization ('' = none) */
  orgKey: string;
  /** okey of the contact person ('' = none) */
  personKey: string;
  showMap: boolean;
  showForm: boolean;
  formFields: ContactFormField[];
  layout: ContactLayout;
  rows: ContactRow[];
}

// --------------------------------------- COUNTER ----------------------------------------
/**
 * A number a visitor counts up or down by hand, or that ticks by itself (`isAuto`). The count is
 * local to the viewer and starts at 0 on every render — nothing is written back. The visible
 * heading is the base section's `title`/`subTitle`; `label` is the caption next to the number.
 */
export interface CounterSection extends BaseSection {
  type: 'counter';
  properties: CounterConfig;
}

/** The look of a counter: big number, compact stepper, flip-clock tiles or a ring. */
export const COUNTER_UI_TYPES = ['display', 'stepper', 'flip', 'ring'] as const;
export type CounterUiType = (typeof COUNTER_UI_TYPES)[number];
export type CounterDirection = 'up' | 'down';

export interface CounterConfig {
  uiType: CounterUiType;
  /** caption shown with the number, e.g. «Teilnehmende»; may be empty */
  label: string;
  showUpButton: boolean;
  showDownButton: boolean;
  /** buttons show «Plus»/«Minus» beside their icon */
  showButtonLabels: boolean;
  /** counts by itself, one step every `autoInterval` ms in `autoDirection` */
  isAuto: boolean;
  autoInterval: number;
  autoDirection: CounterDirection;
}

// --------------------------------------- FOOTER ----------------------------------------
/**
 * A page footer of one to three columns plus an optional bottom line (copyright, small print).
 * Each column is an ordered list of items: titles, texts, links, icons and logos (sponsors,
 * «Swiss made software»). Rendered by the app and, through the public API, by the website with
 * its own styling — so the config holds content only, never colors or CSS.
 * `columns` always holds FOOTER_MAX_COLUMNS entries; a lower `columnCount` hides the rest
 * without losing their items.
 */
export interface FooterSection extends BaseSection {
  type: 'footer';
  properties: FooterConfig;
}

export const FOOTER_MAX_COLUMNS = 3;
/** 'button' = a link drawn as a button (e.g. «Mitglied werden», «Newsletter abonnieren»). */
export const FOOTER_ITEM_TYPES = ['title', 'text', 'link', 'icon', 'logo', 'button'] as const;
export type FooterItemType = (typeof FOOTER_ITEM_TYPES)[number];
export const FOOTER_LOGO_HEIGHTS = ['small', 'medium', 'large'] as const;
export type FooterLogoHeight = (typeof FOOTER_LOGO_HEIGHTS)[number];

export interface FooterConfig {
  /** 1–3 visible columns */
  columnCount: number;
  columns: FooterColumn[];
  showBottomLine: boolean;
  /** e.g. «© 2026 Seeclub Stäfa»; may be empty */
  bottomLine: string;
  /** background of the footer as a css hex value; absent or '' = the theme's footer colour */
  background?: string;
  /** links in the bottom line after the text, e.g. Impressum, Datenschutz */
  bottomLinks?: FooterLink[];
  /** the social row (Instagram, Facebook, …), shown above the bottom line; absent = none */
  social?: FooterLink[];
}

/** A plain link of the footer: a bottom-line link or a social link (its `icon` from the `icons` set). */
export interface FooterLink {
  label: string;
  url: string;
  icon?: string;
}

export interface FooterColumn {
  items: FooterItem[];
}

export interface FooterItem {
  type: FooterItemType;
  /** the text of a title/text/link, the caption of an icon, the alt text of a logo */
  label: string;
  /** target: required for a link or a button, optional for an icon or a logo, unused otherwise */
  url: string;
  /** icon name in the `icons` set (type 'icon') */
  icon: string;
  /** storage path of the logo image (type 'logo'), rendered through imgix */
  image: string;
  /** rendered height of a logo */
  height: FooterLogoHeight;
}

// --------------------------------------- LEARNING ----------------------------------------
// Learning rooms (spec 1.115 part 2). Rendered by the learning page type, not by SectionDispatcher.
export interface LearningSection extends BaseSection {
  type: 'learning';
  properties: LearningConfig;
}

export interface LearningCurators {
  tag: string;           // topic tag the curators look after
  personKeys: string[];  // person okeys only
}

export interface LearningConfig {
  folder: string;        // root folder key
  topics: string;        // comma-separated tags shown as chips, in order
  curators: LearningCurators[]; // per topic; persons only
  defaultTab: 'files' | 'videos' | 'images';
}

// --------------------------------------- VECTOR ----------------------------------------
export interface VectorConfig {
  drawingKey: string;                 // FK -> drawings
  fit: 'width' | 'contain';           // scale to the card width, or fit width+height
  allowDownload: boolean;             // show SVG/PDF download for viewers
}

export interface VectorSection extends BaseSection {
  type: 'vector';
  properties: VectorConfig;
}
