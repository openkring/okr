import { ORGCHART_CONFIG_SHAPE, ORGCHART_SECTION_SHAPE, OrgchartSection, LIST_CONFIG_SHAPE, LIST_SECTION_SHAPE, ListSection, UHU_LIBRARY_CONFIG_SHAPE, UHU_LIBRARY_SECTION_SHAPE, UhuLibrarySection, ACCORDION_SECTION_SHAPE, AccordionSection, ALBUM_SECTION_SHAPE, AlbumSection, ARTICLE_CONFIG_SHAPE, ARTICLE_SECTION_SHAPE, ArticleSection, BUTTON_SECTION_SHAPE, ButtonSection, CAL_SECTION_SHAPE, CalendarSection, CHART_SECTION_SHAPE, ChartSection, CHAT_SECTION_SHAPE, ChatSection, ColorIonic, CONTEXT_DIAGRAM_SECTION_SHAPE, ContextDiagramSection, COURSE_CONFIG_SHAPE, COURSE_SECTION_SHAPE, CourseSection, EVENTS_SECTION_SHAPE, EventsSection, HERO_SECTION_SHAPE, HeroSection, IFRAME_SECTION_SHAPE, IframeSection, INVITATIONS_SECTION_SHAPE, InvitationsSection, MAP_SECTION_SHAPE, MapSection, MEMBER_AGE_SECTION_SHAPE, MemberAgeSection, MEMBER_CAT_SECTION_SHAPE, MemberCatSection, PEOPLE_SECTION_SHAPE, PeopleSection, RAG_SECTION_SHAPE, RagSection, RESPONSIBILITY_SECTION_SHAPE, ResponsibilitySection, SANKEY_SECTION_SHAPE, SankeySection, SPIDER_SECTION_SHAPE, SpiderSection, TOC_SECTION_SHAPE, TocSection, TESTIMONIAL_SECTION_SHAPE, TestimonialSection, TIMELINE_SECTION_SHAPE, TimelineSection, TILES_CONFIG_SHAPE, TILES_SECTION_SHAPE, TilesSection, SectionModel, SectionType, TABLE_SECTION_SHAPE, TableSection, TRACKER_SECTION_SHAPE, TrackerSection, VIDEO_SECTION_SHAPE, VideoSection, ViewPosition, WEATHER_CONFIG_SHAPE, WEATHER_SECTION_SHAPE, WeatherSection, CONNECTIONS_CONFIG_SHAPE, CONNECTIONS_SECTION_SHAPE, ConnectionsSection, DEPARTURES_CONFIG_SHAPE, DEPARTURES_SECTION_SHAPE, DeparturesSection, ENERGY_CONFIG_SHAPE, ENERGY_SECTION_SHAPE, EnergySection, COUNTER_CONFIG_SHAPE, COUNTER_SECTION_SHAPE, CounterSection, CONTACT_CONFIG_SHAPE, CONTACT_SECTION_SHAPE, ContactSection, FOOTER_CONFIG_SHAPE, FOOTER_MAX_COLUMNS, FOOTER_SECTION_SHAPE, FooterSection, FORM_SECTION_CONFIG_SHAPE, FormSection, FORM_SECTION_SHAPE, LEARNING_CONFIG_SHAPE, LEARNING_SECTION_SHAPE, LearningSection, ADVENT_CONFIG_SHAPE, ADVENT_SECTION_SHAPE, AdventSection, NEWS_CONFIG_SHAPE, NEWS_SECTION_SHAPE, NewsSection, TASKS_CONFIG_SHAPE, TASKS_SECTION_SHAPE, TasksSection, ACTIVITIES_CONFIG_SHAPE, ACTIVITIES_SECTION_SHAPE, ActivitiesSection, MESSAGES_CONFIG_SHAPE, MESSAGES_SECTION_SHAPE, MessagesSection, NOTICES_CONFIG_SHAPE, NOTICES_SECTION_SHAPE, NoticesSection, MARKETPLACE_CONFIG_SHAPE, MARKETPLACE_SECTION_SHAPE, MarketplaceSection, TRIP_STATS_CONFIG_SHAPE, TRIP_STATS_SECTION_SHAPE, TripStatsSection, JOURNAL_TRACK_SECTION_SHAPE, JournalTrackSection, FILES_CONFIG_SHAPE, FILES_SECTION_SHAPE, FilesSection, IMAGEMAP_CONFIG_SHAPE, IMAGEMAP_SECTION_SHAPE, ImageMapSection, BEFORE_AFTER_CONFIG_SHAPE, BEFORE_AFTER_SECTION_SHAPE, BeforeAfterSection } from '@okr/shared-models';
import { cloneRows } from './contact-section.util';
import { DOWNLOAD_BUTTON_TEXT, downloadButtonConfig } from './button-presets.util';
import { createAdventDoors, newAdventSeed } from './advent.util';
import { buildSearchTokens, DateFormat, die, getTodayStr } from '@okr/shared-util-core';

/**
 * Convenience function to create a new SectionModel with given values.
 * @param type
 * @param tenantId
 * @param name
 * @returns 
 */
export function createSection(type: SectionType, tenantId: string): SectionModel {
  let section: SectionModel;
  switch (type) {
    // items is an ARRAY: a fresh one per section, see 'weather' (the group website's «details» starter, spec 1.165 §7.4)
    case 'accordion': section = { ...ACCORDION_SECTION_SHAPE, properties: { ...ACCORDION_SECTION_SHAPE.properties, items: [] } } as AccordionSection; break;
    case 'album': section = { ...ALBUM_SECTION_SHAPE } as AlbumSection; break;
    case 'article':
      // `properties` is cloned, not shared: the shapes are module-level constants, so a bare
      // `{ ...ARTICLE_SECTION_SHAPE }` leaves every new article pointing at the SAME
      // ARTICLE_CONFIG_SHAPE object — writing datePublished onto it would stamp the constant
      // and leak that date into every article created afterwards in the same session.
      section = {
        ...ARTICLE_SECTION_SHAPE,
        properties: {
          ...ARTICLE_CONFIG_SHAPE,
          // Never leave an article undated: `datePublished` is what the news feed sorts on
          // and what publicApi returns as `date`. Nothing used to write it, so all 209
          // existing article sections carried none and the feed's sort key was empty for
          // every one of them (backfilled by scripts/backfill-article-date-published.mjs).
          datePublished: getTodayStr(DateFormat.StoreDate),
        },
      } as ArticleSection;
      section.content.position = ViewPosition.Top;
      break;
    case 'button':
      // fresh content and properties: writing into the spread shape would change the module-level constants for every later section
      section = {
        ...BUTTON_SECTION_SHAPE,
        // the PDF icon on the left (a quarter of the width), the text that says what to click beside it
        content: { ...BUTTON_SECTION_SHAPE.content, position: ViewPosition.Left, colSize: 3, htmlContent: DOWNLOAD_BUTTON_TEXT },
        properties: downloadButtonConfig(),
      } as ButtonSection;
      break;
    case 'cal': section = { ...CAL_SECTION_SHAPE } as CalendarSection; break;
    case 'chart': section = { ...CHART_SECTION_SHAPE } as ChartSection; break;
    case 'chat': section = { ...CHAT_SECTION_SHAPE } as ChatSection; break;
    case 'hero': section = { ...HERO_SECTION_SHAPE } as HeroSection; break;
    case 'iframe': section = { ...IFRAME_SECTION_SHAPE } as IframeSection; break;
    case 'map': section = { ...MAP_SECTION_SHAPE } as MapSection; break;
    case 'people': section = { ...PEOPLE_SECTION_SHAPE } as PeopleSection; break;
    case 'table': section = { ...TABLE_SECTION_SHAPE } as TableSection; break;
    case 'tracker': section = { ...TRACKER_SECTION_SHAPE } as TrackerSection; break;
    case 'video': section = { ...VIDEO_SECTION_SHAPE } as VideoSection; break;
    case 'events': section = { ...EVENTS_SECTION_SHAPE } as EventsSection; break;
    case 'invitations': section = { ...INVITATIONS_SECTION_SHAPE } as InvitationsSection; break;
    case 'context': section = { ...CONTEXT_DIAGRAM_SECTION_SHAPE } as ContextDiagramSection; break;
    case 'responsibility': section = { ...RESPONSIBILITY_SECTION_SHAPE } as ResponsibilitySection; break;
    case 'member-age': section = { ...MEMBER_AGE_SECTION_SHAPE } as MemberAgeSection; break;
    case 'member-cat': section = { ...MEMBER_CAT_SECTION_SHAPE } as MemberCatSection; break;
    case 'rag': section = { ...RAG_SECTION_SHAPE } as RagSection; break;
    case 'sankey': section = { ...SANKEY_SECTION_SHAPE } as SankeySection; break;
    case 'spider': section = { ...SPIDER_SECTION_SHAPE } as SpiderSection; break;
    case 'toc': section = { ...TOC_SECTION_SHAPE } as TocSection; break;
    case 'testimonial': section = { ...TESTIMONIAL_SECTION_SHAPE } as TestimonialSection; break;
    // areas and columns are ARRAYS, image an object: a fresh one per section, see 'weather'
    case 'imagemap': section = { ...IMAGEMAP_SECTION_SHAPE, properties: { ...IMAGEMAP_CONFIG_SHAPE, image: { ...IMAGEMAP_CONFIG_SHAPE.image }, areas: [], columns: [] } } as ImageMapSection; break;
    case 'orgchart': section = { ...ORGCHART_SECTION_SHAPE, properties: { ...ORGCHART_CONFIG_SHAPE } } as OrgchartSection; break;
    case 'tiles': section = { ...TILES_SECTION_SHAPE, properties: { ...TILES_CONFIG_SHAPE } } as TilesSection; break;
    case 'timeline': section = { ...TIMELINE_SECTION_SHAPE } as TimelineSection; break;
    case 'form': section = { ...FORM_SECTION_SHAPE } as FormSection; break;
    case 'weather':
      // `properties` is cloned for the same reason as 'article' above, and one reason more:
      // WeatherConfig carries `locationKeys`, an ARRAY. A bare spread would hand every new
      // weather section the SAME array instance, so picking locations for one map section
      // would silently add them to every other one created in the session.
      section = {
        ...WEATHER_SECTION_SHAPE,
        properties: { ...WEATHER_CONFIG_SHAPE, locationKeys: [] },
      } as WeatherSection;
      break;
    case 'connections':
      // properties cloned like 'weather': the shapes are shared module constants (favoriteLocationKeys is an ARRAY)
      section = { ...CONNECTIONS_SECTION_SHAPE, properties: { ...CONNECTIONS_CONFIG_SHAPE, favoriteLocationKeys: [...CONNECTIONS_CONFIG_SHAPE.favoriteLocationKeys] } } as ConnectionsSection;
      break;
    case 'departures':
      section = { ...DEPARTURES_SECTION_SHAPE, properties: { ...DEPARTURES_CONFIG_SHAPE } } as DeparturesSection;
      break;
    case 'energy':
      // compareKeys is an ARRAY: cloned per section, see 'weather'
      section = { ...ENERGY_SECTION_SHAPE, properties: { ...ENERGY_CONFIG_SHAPE, compareKeys: [] } } as EnergySection;
      break;
    case 'contact':
      // formFields and rows are ARRAYS: cloned per section, see 'weather'
      section = { ...CONTACT_SECTION_SHAPE, properties: { ...CONTACT_CONFIG_SHAPE, formFields: CONTACT_CONFIG_SHAPE.formFields.map(f => ({ ...f })), rows: cloneRows(CONTACT_CONFIG_SHAPE.rows) } } as ContactSection;
      break;
    case 'before-after':
      section = { ...BEFORE_AFTER_SECTION_SHAPE, properties: { ...BEFORE_AFTER_CONFIG_SHAPE, before: { ...BEFORE_AFTER_CONFIG_SHAPE.before }, after: { ...BEFORE_AFTER_CONFIG_SHAPE.after } } } as BeforeAfterSection;
      break;
    case 'counter':
      section = { ...COUNTER_SECTION_SHAPE, properties: { ...COUNTER_CONFIG_SHAPE } } as CounterSection;
      break;
    case 'list':
      section = { ...LIST_SECTION_SHAPE, properties: { ...LIST_CONFIG_SHAPE } } as ListSection;
      break;
    case 'uhu-library':
      // topicKeys is an ARRAY: a fresh one per section
      section = { ...UHU_LIBRARY_SECTION_SHAPE, properties: { ...UHU_LIBRARY_CONFIG_SHAPE, topicKeys: [] } } as UhuLibrarySection;
      break;
    case 'footer':
      // columns and their items are ARRAYS: a fresh set per section, see 'weather'
      section = {
        ...FOOTER_SECTION_SHAPE,
        properties: { ...FOOTER_CONFIG_SHAPE, columns: Array.from({ length: FOOTER_MAX_COLUMNS }, () => ({ items: [] })) }
      } as FooterSection;
      break;
    case 'learning':
      section = { ...LEARNING_SECTION_SHAPE, properties: { ...LEARNING_CONFIG_SHAPE, curators: [] } } as LearningSection;
      break;
    // properties cloned per section, like 'weather': the shapes are shared module constants
    case 'news': section = { ...NEWS_SECTION_SHAPE, properties: { ...NEWS_CONFIG_SHAPE } } as NewsSection; break;
    case 'tasks': section = { ...TASKS_SECTION_SHAPE, properties: { ...TASKS_CONFIG_SHAPE } } as TasksSection; break;
    case 'activities': section = { ...ACTIVITIES_SECTION_SHAPE, properties: { ...ACTIVITIES_CONFIG_SHAPE } } as ActivitiesSection; break;
    case 'messages': section = { ...MESSAGES_SECTION_SHAPE, properties: { ...MESSAGES_CONFIG_SHAPE } } as MessagesSection; break;
    case 'marketplace': section = { ...MARKETPLACE_SECTION_SHAPE, properties: { ...MARKETPLACE_CONFIG_SHAPE } } as MarketplaceSection; break;
    case 'files': section = { ...FILES_SECTION_SHAPE, properties: { ...FILES_CONFIG_SHAPE, types: [], mime: [] } } as FilesSection; break;
    case 'notices': section = { ...NOTICES_SECTION_SHAPE, properties: { ...NOTICES_CONFIG_SHAPE } } as NoticesSection; break;
    case 'course': section = { ...COURSE_SECTION_SHAPE, properties: { ...COURSE_CONFIG_SHAPE, audience: [] } } as CourseSection; break;
    case 'trip-stats': section = { ...TRIP_STATS_SECTION_SHAPE, properties: { ...TRIP_STATS_CONFIG_SHAPE } } as TripStatsSection; break;
    // travel journal only (spec 1.154 §6): a fresh `track` object per section, see 'weather'
    case 'track': section = { ...JOURNAL_TRACK_SECTION_SHAPE, properties: { track: { trackKey: '' } } } as JournalTrackSection; break;
    case 'advent': {
      // fresh arrays per section (a bare spread would share them, see 'weather'); doors come from a new seed
      const layoutSeed = newAdventSeed();
      section = {
        ...ADVENT_SECTION_SHAPE,
        properties: { ...ADVENT_CONFIG_SHAPE, year: new Date().getFullYear(), backgrounds: [], layoutSeed, doors: createAdventDoors(layoutSeed) },
      } as AdventSection;
      break;
    }
    default:
      die(`section.util.createSection: unknown section type '${type}'`);
  }
  section.tenants = [tenantId];
  section.color = ColorIonic.Primary;
  section.roleNeeded = 'contentAdmin';
  section.index = getSectionIndex(section);
  return section;
}

export function narrowSection(section: any): SectionModel | undefined {
  switch (section.type) {
    case 'accordion': return section as AccordionSection;
    case 'album': return section as AlbumSection;
    case 'article': return section as ArticleSection;
    case 'button': return section as ButtonSection;
    case 'cal': return section as CalendarSection;
    case 'chart': return section as ChartSection;
    case 'chat': return section as ChatSection;
    case 'form': return section as FormSection;
    case 'hero': return section as HeroSection;
    case 'iframe': return section as IframeSection;
    case 'map': return section as MapSection;
    case 'people': return section as PeopleSection;
    case 'table': return section as TableSection;
    case 'tracker': return section as TrackerSection;
    case 'video': return section as VideoSection;
    case 'course': return section as CourseSection;
    case 'events': return section as EventsSection;
    case 'invitations': return section as InvitationsSection;
    case 'rag': return section as RagSection;
    case 'context': return section as ContextDiagramSection;
    case 'responsibility': return section as ResponsibilitySection;
    case 'member-age': return section as MemberAgeSection;
    case 'member-cat': return section as MemberCatSection;
    case 'sankey': return section as SankeySection;
    case 'spider': return section as SpiderSection;
    case 'toc': return section as TocSection;
    case 'testimonial': return section as TestimonialSection;
    case 'imagemap': return section as ImageMapSection;
    case 'before-after': return section as BeforeAfterSection;
    case 'orgchart': return section as OrgchartSection;
    case 'tiles': return section as TilesSection;
    case 'timeline': return section as TimelineSection;
    case 'weather': return section as WeatherSection;
    case 'connections': return section as ConnectionsSection;
    case 'departures': return section as DeparturesSection;
    case 'energy': return section as EnergySection;
    case 'counter': return section as CounterSection;
    case 'contact': return section as ContactSection;
    case 'list': return section as ListSection;
    case 'uhu-library': return section as UhuLibrarySection;
    case 'footer': return section as FooterSection;
    case 'learning': return section as LearningSection;
    case 'advent': return section as AdventSection;
    case 'news': return section as NewsSection;
    case 'tasks': return section as TasksSection;
    case 'activities': return section as ActivitiesSection;
    case 'messages': return section as MessagesSection;
    case 'notices': return section as NoticesSection;
    case 'marketplace': return section as MarketplaceSection;
    case 'files': return section as FilesSection;
    case 'trip-stats': return section as TripStatsSection;
    case 'track': return section as JournalTrackSection;
    default: return undefined;
  }
}

/*-------------------------- search index --------------------------------*/
/**
 * Create an index entry for a given section based on its values.
 * @param section the section for which to create the index
 * @returns the index string
 */
export function getSectionIndex(section: SectionModel): string {
  return 'n:' + section.name + ' t:' + section.type +
    ' tt:' + buildSearchTokens(section.title) +
    ' st:' + buildSearchTokens(section.subTitle);
}

export function getSectionIndexInfo(): string {
  return 'n:name t:type tt:titleTokens st:subTitleTokens';
}

/**
 * For PeopleWidget and ResponsibitySection, calculate the width of a column depending on the number of avatars to show.
 * @param itemsCount how many avatars
 * @param title if exists, title gets 3 columns at the start
 * @returns width of the columns
 */
export function calculateCols(itemsCount: number, title: string): number {
  if (title.length > 0) {  // distribute the avatars to max 9 columns if title is shown
    if (itemsCount === 1) return 12;
    if (itemsCount === 2) return 6;
    if (itemsCount === 3) return 4;
    return 3; // for 4 or more avatars
  } else {      // distribute the avatars to max 12 columns if no title is shown
    if (itemsCount > 4) return 2;
    return 12/itemsCount;
  }
}