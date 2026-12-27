import { Component, computed, inject, input, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { IonItem, IonLabel } from '@ionic/angular';

import { RoleName, SectionModel, UserModel } from '@okr/shared-models';
import { ButtonCopyI18n, DeferError, IMAGE_PRIORITY, ImagePriority, Spinner } from '@okr/shared-ui';
import { AppNavigationService } from '@okr/shared-util-angular';
import { hasRole } from '@okr/shared-util-core';

import { followTextLink } from './text-link';
import { AccordionSectionComponent } from './accordion-section';
import { AlbumSectionComponent } from './album-section';
import { ArticleSectionComponent } from './article-section';
import { ButtonSectionComponent } from './button-section';
import { CalendarSectionComponent } from './calendar-section';
import { ChartSectionComponent } from './chart-section';
import { HeroSectionComponent } from './hero-section';
import { IframeSectionComponent } from './iframe-section';
import { MapSectionComponent } from './map-section';
import { FilesSectionComponent } from './files-section';
import { MissingSectionComponent } from './missing-section';
import { PeopleSectionComponent } from './people-section';
import { TableSectionComponent } from './table-section';
import { TrackerSectionComponent } from './tracker-section';
import { VideoSectionComponent } from './video-section';
import { EventsSectionComponent } from './events-section';
import { CourseSection } from './course-section';
import { InvitationsSectionComponent } from './invitations-section';
import { TasksSectionComponent } from './tasks-section';
import { ActivitiesSectionComponent } from './activities-section';
import { MessagesSectionComponent } from './messages-section';
import { NoticesSectionComponent } from './notices-section';
import { MarketplaceSectionComponent } from './marketplace-section';
import { UhuLibrarySectionComponent } from './uhu-library-section';
import { NewsSectionComponent } from './news-section';
import { OrgchartSectionComponent } from './orgchart-section';
import { RagSectionComponent } from './rag-section';
import { ContextDiagramSectionComponent } from './context-diagram-section';
import { ResponsibilitySectionComponent } from './responsibility-section';
import { MemberAgeSectionComponent } from './member-age-section';
import { MemberCatSectionComponent } from './member-cat-section';
import { SankeySectionComponent } from './sankey-section';
import { SpiderSectionComponent } from './spider-section';
import { TocSectionComponent } from './toc-section';
import { TestimonialSectionComponent } from './testimonial-section';
import { ImageMapSectionComponent } from './imagemap-section';
import { TilesSectionComponent } from './tiles-section';
import { TimelineSectionComponent } from './timeline-section';
import { AdventSectionComponent } from './advent-section';
import { TripStatsSectionComponent } from './trip-stats-section';
import { FormSectionComponent } from './form-section';
import { CounterSectionComponent } from './counter-section';
import { ListSectionComponent } from './list-section';
import { ContactSectionComponent } from './contact-section';
import { FooterSectionComponent } from './footer-section';
import { WeatherSectionComponent } from '@okr/weather-feature';
import { EnergySectionComponent } from '@okr/energy-feature';
import { TransitSectionHost } from './transit-section-host';
import { VectorSectionHost } from './vector-section-host';
import { SectionStore } from './section.store';

/**
 * This component shows a section view. A section is part of a page. There are many different types of sections.
 * The section renders differently depending on the type property.
 * Use it like this: <okr-section-dispatcher sectionType="name of the sectionType"></okr-section-dispatcher>
 */
@Component({
  selector: 'okr-section-dispatcher',
  standalone: true,
  // links in the texts of all section types (article, table, chart intro …) open through the router
  host: { '(click)': 'onClick($event)' },
  providers: [
    SectionStore,
    // the first image of the page's first section loads first (see ImagePriority)
    { provide: IMAGE_PRIORITY, useFactory: () => { const dispatcher = inject(SectionDispatcher); return new ImagePriority(() => dispatcher.isFirst()); } },
  ],
  imports: [
    // Eagerly loaded — lightweight sections, needed immediately
    AccordionSectionComponent,
    ArticleSectionComponent, MissingSectionComponent, TableSectionComponent, VideoSectionComponent, EventsSectionComponent, CourseSection,
    IframeSectionComponent, MapSectionComponent, FilesSectionComponent, AlbumSectionComponent, ButtonSectionComponent,
    PeopleSectionComponent, ResponsibilitySectionComponent, TrackerSectionComponent, HeroSectionComponent,
    InvitationsSectionComponent, TasksSectionComponent, ActivitiesSectionComponent, MessagesSectionComponent, NoticesSectionComponent, MarketplaceSectionComponent, UhuLibrarySectionComponent, NewsSectionComponent, OrgchartSectionComponent, RagSectionComponent, ContextDiagramSectionComponent, MemberAgeSectionComponent, MemberCatSectionComponent, SankeySectionComponent, SpiderSectionComponent, TocSectionComponent, TestimonialSectionComponent, ImageMapSectionComponent, TilesSectionComponent, TimelineSectionComponent, AdventSectionComponent,
    IonItem, IonLabel, Spinner, DeferError,
    CalendarSectionComponent, ChartSectionComponent,
    TripStatsSectionComponent,
    FormSectionComponent,
    CounterSectionComponent, ListSectionComponent,
    ContactSectionComponent,
    FooterSectionComponent,
    WeatherSectionComponent,
    EnergySectionComponent,
    TransitSectionHost, VectorSectionHost,
  ],
  template: `
    @if (section(); as section) {
      @if (hasRole(roleNeeded())) {
        @switch (section.type) {
          @case('accordion') {
            @defer (on viewport) {
              <okr-accordion-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('album') {
            @defer (on viewport) {
              <okr-album-section #albumSection [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('article') {
            <okr-article-section [section]="section" [editMode]="editMode()" />
          }
          @case('button') {  
            <okr-button-section [section]="section" [editMode]="editMode()" />
          }
          @case('cal') {
            @defer (on viewport) {
              <okr-calendar-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('chart') {
            @defer (on viewport) {
              <okr-chart-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('course') {
            @defer (on viewport) {
              <okr-course-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('events') {
            @defer (on viewport) {
              <okr-events-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('hero') {
            <okr-hero-section [section]="section" />
          }
          @case('iframe') {
            @defer (on viewport) {
              <okr-iframe-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('invitations') {
            @defer (on viewport) {
              <okr-invitations-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('map') {
            @defer (on viewport) {
              <okr-map-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('messages') {
            @defer (on viewport) {
              <okr-messages-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('news') {
            @defer (on viewport) {
              <okr-news-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('files') {
            @defer (on viewport) {
              <okr-files-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('marketplace') {
            @defer (on viewport) {
              <okr-marketplace-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('uhu-library') {
            @defer (on viewport) {
              <okr-uhu-library-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('notices') {
            @defer (on viewport) {
              <okr-notices-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('orgchart') {
            @defer (on viewport) {
              <okr-orgchart-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('people') {
            @defer (on viewport) {
              <okr-people-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('responsibility') {
            @defer (on viewport) {
              <okr-responsibility-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('context') {
            @defer (on viewport) {
              <okr-context-diagram-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('rag') {
            @defer (on viewport) {
              <okr-rag-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('table') {
            @defer (on viewport) {
              <okr-table-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('tasks') {
            @defer (on viewport) {
              <okr-tasks-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('activities') {
            @defer (on viewport) {
              <okr-activities-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('tracker') {
            @defer (on viewport) {
              <okr-tracker-section [section]="section" [editMode]="editMode()" [buttonCopyI18n]="buttonCopyI18n()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('video') {
            @defer (on viewport) {
              <okr-video-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('weather') {
            @defer (on viewport) {
              <okr-weather-section [section]="section" [pageLocationKey]="pageLocationKey()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('contact') {
            @defer (on viewport) {
              <okr-contact-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('list') {
            @defer (on viewport) {
              <okr-list-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('counter') {
            @defer (on viewport) {
              <okr-counter-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('footer') {
            @defer (on viewport) {
              <okr-footer-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('energy') {
            @defer (on viewport) {
              <okr-energy-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('connections') {
            @defer (on viewport) {
              <okr-transit-section-host kind="connections" [section]="section" [pageLocationKey]="pageLocationKey()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('departures') {
            @defer (on viewport) {
              <okr-transit-section-host kind="departures" [section]="section" [pageLocationKey]="pageLocationKey()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('member-age') {
            @defer (on viewport) {
              <okr-member-age-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('member-cat') {
            @defer (on viewport) {
              <okr-member-cat-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('trip-stats') {
            @defer (on viewport) {
              <okr-trip-stats-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('sankey') {
            @defer (on viewport) {
              <okr-sankey-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('spider') {
            @defer (on viewport) {
              <okr-spider-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            } @error {
              <okr-defer-error />
            }
          }
          @case('testimonial') {
            @defer (on viewport) {
              <okr-testimonial-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('imagemap') {
            @defer (on viewport) {
              <okr-imagemap-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('vector') {
            <!-- the drawing libs load on demand (spec 1.239 §12): never a static import here -->
            <okr-vector-section-host [section]="section" />
          }
          @case('tiles') {
            @defer (on viewport) {
              <okr-tiles-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('timeline') {
            @defer (on viewport) {
              <okr-timeline-section [section]="section" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('advent') {
            @defer (on viewport) {
              <okr-advent-section #adventSection [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('toc') {
            @defer (on viewport) {
              <okr-toc-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @case('form') {
            @defer (on viewport) {
              <okr-form-section [section]="section" [editMode]="editMode()" />
            } @placeholder {
              <okr-spinner />
            }
          }
          @default {
            <okr-missing-section [section]="section" />
          }
        }
      }
    } @else {
      <ion-item color="warning">
        <ion-label>Missing type on section {{ section().okey }}</ion-label>
      </ion-item>
    }
  `
})
export class SectionDispatcher {
  private readonly store = inject(SectionStore);
  private readonly router = inject(Router);
  private readonly appNavigationService = inject(AppNavigationService);

  // inputs
  public section = input.required<SectionModel>();
  public currentUser = input.required<UserModel | undefined>();
  public editMode = input.required<boolean>();
  /**
   * The hosting page's `locationKey`. Weather, connections and departures sections inherit it when they do not name a
   * location of their own; every other section type ignores it. Optional, so the page types
   * that cannot host a weather section need not pass anything.
   */
  public pageLocationKey = input('');
  /** true for the first section of a page: its first image is loaded before all others */
  public isFirst = input(false);

  /**
   * The rendered album section, if this dispatcher renders one. Exposed so the hosting page can
   * route its context-menu 'addFiles' action to the album (which owns the current folder).
   */
  public readonly albumSection = viewChild<AlbumSectionComponent>('albumSection');
  /** The rendered advent section, if any — the hosting page toggles its preview from the context menu. */
  public readonly adventSection = viewChild<AdventSectionComponent>('adventSection');

  // derived
  protected readonly buttonCopyI18n = computed(() => ({ copy_conf: this.store.i18n.copy_conf() } as ButtonCopyI18n));
  protected readonly roleNeeded = computed(() => this.section()?.roleNeeded as RoleName);

  protected onClick(event: MouseEvent): void {
    followTextLink(this.router, this.appNavigationService, event);
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
