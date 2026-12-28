import { Component, ComponentRef, DestroyRef, ViewContainerRef, computed, effect, inject, input, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { catchError, map, of } from 'rxjs';
import { IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonItemDivider, IonLabel, IonPopover, IonSpinner, IonMenuButton, IonSegment, IonSegmentButton, IonTitle, IonToolbar } from '@ionic/angular';
import { ViewWillEnter } from '@ionic/angular/lazy';

import { GroupModel, PageModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, DeferError } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { resourceParams } from '@okr/shared-util-angular';
import { hasRole, safeStructuredClone, contextMenuId, groupNewsletterKey } from '@okr/shared-util-core';
import { canAccessGroup, isAdminMember } from '@okr/subject-group-util';
import { canManageFolders, groupsFolderKey } from '@okr/content-folder-util';
import { groupFilesSegment, groupLearningPageKey } from '@okr/content-learning-util';
import { PageService } from '@okr/cms-page-data-access';
import { DEFAULT_ID, DEFAULT_NAME } from '@okr/shared-constants';

import { Menu } from '@okr/cms-menu-feature';
import { MultiAvatar } from '@okr/cms-menu-ui';
import { PageDispatcher, PageStore } from '@okr/cms-page-feature';
import { getDocumentStoragePath } from '@okr/content-document-util';
import { FolderService } from '@okr/content-folder-data-access';
import { MembershipList } from '@okr/relationship-membership-feature';
import { TaskList } from '@okr/project-task-feature';
import { DocumentList } from '@okr/content-document-feature';
import { NewsletterDetail } from '@okr/relationship-newsletter-feature';
import { FeatureStore } from '@okr/tenant-feature';
import type { CalEventList } from '@okr/calendar-calevent-feature';

import { GroupStore } from './group.store';
import { loadCalEventList } from '@okr/calendar-calevent-feature';

@Component({
  selector: 'okr-group-view-page',
  standalone: true,
  imports: [
    ChangeConfirmation, DeferError, PageDispatcher, MembershipList, DocumentList, TaskList, NewsletterDetail,
    Menu, MultiAvatar, SvgIconPipe,
    IonContent, IonSegment, IonSegmentButton, IonLabel, IonToolbar, IonSpinner,
    IonHeader, IonButtons, IonTitle, IonMenuButton, IonButton, IonIcon, IonPopover, IonItem, IonItemDivider
],
  providers: [GroupStore],
  styles: [`
    /* separator between the group actions and the segment actions — a hairline, not a section header */
    ion-item-divider.separator { min-height: 2px;--padding-start: 0; --inner-padding-end: 0;
      --background: var(--ion-color-step-150, #d7d8da); }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ title() }}</ion-title>
        <ion-buttons slot="end">
          @if(access() === 'granted') {
          <!-- view toggle of the selected segment, hoisted from the segment toolbar -->
          @if(segmentHasViewToggle()) {
            <ion-button (click)="toggleSegmentView()">
              <ion-icon slot="icon-only" src="{{ viewToggleIcon() | svgIcon }}" />
            </ion-button>
          }
          <!-- info (help) icon of the chat segment, hoisted left of the context menu -->
          @if(showSegmentInfo()) {
            <ion-button (click)="openSegmentInfo()">
              <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
            </ion-button>
          }
          <!-- context menu: group actions first, then the actions of the selected segment (hoisted from its toolbar) -->
          @if(showSegmentContextMenu() || canEditGroup() || showOfflineMenu()) {
            <ion-button [id]="segmentPopupId">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover [trigger]="segmentPopupId" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true" (ionPopoverDidDismiss)="onSegmentPopoverDismiss($event)">
              <ng-template>
                <ion-content>
                  @if(canEditGroup()) {
                    <okr-multi-avatar icon="edit" [label]="store.i18n.update()" (click)="editGroup()" />
                    <ion-item-divider class="separator" />
                  }
                  @if(showSegmentContextMenu()) {
                    <okr-menu [menuName]="segmentContextMenuName()!" [forceVisible]="isGroupAdmin()" [excludeNames]="segmentExcludedNames()" [toggleStates]="segmentToggleStates()" />
                  }
                  @if(showOfflineMenu()) {
                    <!-- «Offline Daten» of the files segment, for every member (native apps only, spec 1.237) -->
                    <okr-multi-avatar icon="download" [label]="offlineMenuLabel()" (click)="openOfflinePage()" />
                  }
                </ion-content>
              </ng-template>
            </ion-popover>
          }
          }
        </ion-buttons>
      </ion-toolbar>
      @if(access() === 'granted') {
      <ion-toolbar>
      <ion-segment [scrollable]="true" color="secondary" (ionChange)="onSegmentChanged($event)" [value]="selectedSegment()">
        @if(hasContent()) {
          <ion-segment-button value="content">
            <ion-label>{{ store.i18n.segment_content() }}</ion-label>
          </ion-segment-button>
        }
        @if(hasChat()) {
          <ion-segment-button value="chat">
            <ion-label>{{ store.i18n.segment_chat() }}</ion-label>
          </ion-segment-button>
        }
        @if(hasCalendar()) {
          <ion-segment-button value="calendar">
            <ion-label>{{ store.i18n.segment_calendar() }}</ion-label>
          </ion-segment-button>
        }
        @if(hasTasks()) {
          <ion-segment-button value="tasks">
            <ion-label>{{ store.i18n.segment_tasks() }}</ion-label>
          </ion-segment-button>
        }
        @if(hasFiles()) {
          <ion-segment-button value="files">
            <ion-label>{{ store.i18n.segment_files() }}</ion-label>
          </ion-segment-button>
        }
        @if(hasMembers()) {
          <ion-segment-button value="members">
            <ion-label>{{ store.i18n.segment_members() }}</ion-label>
          </ion-segment-button>
        }
        @if(hasNewsletter()) {
          <ion-segment-button value="newsletter">
            <ion-label>{{ store.i18n.segment_newsletter() }}</ion-label>
          </ion-segment-button>
        }
      </ion-segment>
      </ion-toolbar>
      }
    </ion-header>
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if(access() === 'pending') {
        <div class="placeholder-center"><ion-spinner /></div>
      } @else if(access() === 'denied') {
        <ion-item lines="none">
          <ion-label class="ion-text-wrap">{{ store.i18n.view_denied() }}</ion-label>
        </ion-item>
      } @else {
      @if(id(); as id) {
        @if(id.length > 0) {
        @switch (selectedSegment()) {
          @case ('content') {
            @defer (on immediate) {
              <okr-page-dispatcher id="{{id + '_content'}}" contextMenuName="c-contentpage" [color]="color()" [isGroupView]="true" [groupAdmin]="isGroupAdmin()" />
            } @placeholder {
              <div class="placeholder-center"><ion-spinner /></div>
            } @error {
              <okr-defer-error />
            }
          }
          @case ('chat') {
            @defer (on immediate) {
              <okr-page-dispatcher id="{{id + '_chat'}}" [color]="color()" [isGroupView]="true" [groupAdmin]="isGroupAdmin()" />
            } @placeholder {
              <div class="placeholder-center"><ion-spinner /></div>
            } @error {
              <okr-defer-error />
            }
          }
          @case ('calendar') {
            @if(!caleventRef()) {
              <div class="placeholder-center"><ion-spinner /></div>
            }
            <div #caleventHost></div>
          }
          @case ('tasks') {
            @defer (on immediate) {
               <okr-task-list [listId]="id" contextMenuName="c-tasks" color="light" view="group" [showMenuButton]="false" [showContextMenu]="false" [showViewToggle]="false" [groupAdmin]="isGroupAdmin()" />
            } @placeholder {
              <div class="placeholder-center"><ion-spinner /></div>
            } @error {
              <okr-defer-error />
            }
          }
          @case ('files') {
            @if(filesSegment() === 'pending') {
              <div class="placeholder-center"><ion-spinner /></div>
            } @else if(filesSegment() === 'learning') {
              <!-- the group's learning room replaces the «Dateien» segment (spec 1.115 §5.1) -->
              @defer (on immediate) {
                <okr-page-dispatcher id="{{id + '_learning'}}" [color]="color()" [isGroupView]="true" [groupAdmin]="isGroupAdmin()" />
              } @placeholder {
                <div class="placeholder-center"><ion-spinner /></div>
              } @error {
                <okr-defer-error />
              }
            } @else if(folderConflict()) {
              <ion-item lines="none" color="danger">
                <ion-label class="ion-text-wrap">{{ store.i18n.files_conflict() }}</ion-label>
              </ion-item>
            } @else {
              @defer (on immediate) {
                <okr-document-list [listId]="listId()" contextMenuName="disable" color="light" view="grid" [showMenuButton]="false" [hoistedMenu]="true" [groupAdmin]="isGroupAdmin()" [groupKey]="groupKey()" />
              } @placeholder {
                <div class="placeholder-center"><ion-spinner /></div>
              } @error {
                <okr-defer-error />
              }
            }
          }
          @case ('members') {
            @defer (on immediate) {
              <okr-membership-list listId="persons" [orgId]="id" [group]="group()" contextMenuName="c-groupmembers" color="light" view="group" [showContextMenu]="false" [groupAdmin]="isGroupAdmin()" />
            } @placeholder {
              <div class="placeholder-center"><ion-spinner /></div>
            } @error {
              <okr-defer-error />
            }
          }
          @case ('newsletter') {
            <!-- the group's own newsletter (spec 1.213 §5.4): the detail view decides manager vs. subscriber -->
            @defer (on immediate) {
              <okr-newsletter-detail [newsletterKey]="newsletterKey()" [embedded]="true" />
            } @placeholder {
              <div class="placeholder-center"><ion-spinner /></div>
            } @error {
              <okr-defer-error />
            }
          }
        }
      }
    }
      }
    </ion-content>
  `
})
export class GroupViewPage implements ViewWillEnter {
  protected readonly store = inject(GroupStore);
  private readonly pageStore = inject(PageStore);
  private readonly folderService = inject(FolderService);
  private readonly pageService = inject(PageService);
  private readonly featureStore = inject(FeatureStore);

  // inputs
  public groupKey = input.required<string>();

 // signals
  protected formDirty = signal(false);
  protected formValid = signal(false);
  // Set when ensureGroupFolder refuses the group's well-known folder key because it is
  // already owned by someone outside the group's admins (folder-ID squatting guard,
  // spec 1.22). While set, the files segment shows a notice instead of the document list.
  protected folderConflict = signal(false);
  // Retain the last loaded group while group() transiently reloads to undefined
  // (auth/token refresh, Safari long-poll reconnect). Otherwise formData → undefined →
  // id() === '' collapses the @if and DESTROYS the segment content (e.g. the document
  // list), which resets folder navigation back to the top view on every reconnect.
  public formData = linkedSignal<GroupModel | undefined, GroupModel | undefined>({
    source: () => this.group(),
    computation: (group, previous) => group ? safeStructuredClone(group) : previous?.value,
  });

  // derived signals and fields
  protected readonly avatarTitle = computed(() => this.name() ?? DEFAULT_NAME);
  protected readonly listId = computed(() => `f:${this.groupKey()}`);
  protected currentUser = computed(() => this.store.currentUser());
  protected isGroupAdmin = computed(() => isAdminMember(this.group(), this.currentUser()?.personKey));
  /**
   * Whether the viewer may see this group at all (`canAccessGroup`: admin role, member,
   * group admin, or a role matching `visibility`). The route guard only checks
   * authentication, so this is what keeps a members-only group closed to a direct URL.
   *
   * 'pending' until the decision is certain, and NOTHING group-specific renders before it:
   * the chat segment resolves a room for whoever renders it, so a segment shown to a
   * non-member for even one tick is the leak this gate exists to close. `formData` retains
   * the previous group across a key change, so a record of another group counts as pending.
   */
  protected access = computed<'pending' | 'granted' | 'denied'>(() => {
    const group = this.formData();
    const user = this.currentUser();
    if (!group || !user || group.okey !== this.groupKey()) return 'pending';
    if (canAccessGroup(group, false, user)) return 'granted';
    const memberships = this.store.currentUserMembershipsResource;
    if (memberships.isLoading()) return 'pending';
    const isMember = memberships.hasValue() && memberships.value().some(m => m.orgKey === group.okey);
    return canAccessGroup(group, isMember, user) ? 'granted' : 'denied';
  });
  // Same rule as the group list's ActionSheet: group admins, memberAdmins and privileged users may reconfigure a group.
  protected canEditGroup = computed(() =>
    this.isGroupAdmin() || hasRole('memberAdmin', this.currentUser()) || hasRole('privileged', this.currentUser()));
  // Effective segment: the user's explicit choice, else the first enabled segment by priority.
  protected selectedSegment = computed(() => this.store.segment() ?? this.defaultSegment());
  protected group = computed(() => this.store.group());
  protected name = computed(() => this.formData()?.name ?? DEFAULT_NAME);
  protected id = computed(() => this.formData()?.okey ?? DEFAULT_ID);
  protected hasContent = computed(() => this.formData()?.hasContent ?? true);
  protected hasChat = computed(() => this.formData()?.hasChat ?? true);
  protected hasCalendar = computed(() => this.formData()?.hasCalendar ?? true);
  protected hasTasks = computed(() => this.formData()?.hasTasks ?? true);
  protected hasFiles = computed(() => this.formData()?.hasFiles ?? true);
  /**
   * `pages/<groupKey>_learning` (spec 1.115 §5.1): read only while the files segment is shown.
   * null = no such page or not readable (a get() on a missing doc can be rejected by the rules).
   */
  private readonly learningPageResource = rxResource({
    params: resourceParams(() => ({ key: this.selectedSegment() === 'files' && this.access() === 'granted' ? this.groupKey() : '' })),
    stream: ({ params }) => params.key
      ? this.pageService.read(groupLearningPageKey(params.key)).pipe(
          map(page => page ?? null),
          catchError(() => of(null)),
        )
      : of(undefined as PageModel | null | undefined),
  });
  /** the «Dateien» segment: the group's learning room, or today's document list */
  protected readonly filesSegment = computed(() => groupFilesSegment(
    this.learningPageResource.hasValue() ? this.learningPageResource.value() : undefined,
    this.groupKey(), this.store.tenantId()));
  protected hasMembers = computed(() => this.formData()?.hasMembers ?? true);
  /** the group's own newsletter (spec 1.213 §5.4): switched on in the group and the newsletter block on */
  protected hasNewsletter = computed(() => (this.formData()?.hasNewsletter ?? false) && this.featureStore.isEnabled()('newsletter'));
  protected newsletterKey = computed(() => groupNewsletterKey(this.id()));
  // First enabled segment in priority order: content > chat > todos(tasks) > members, then calendar/files as fallback.
  protected readonly defaultSegment = computed(() => {
    const ordered: ReadonlyArray<readonly [boolean, string]> = [
      [this.hasContent(), 'content'],
      [this.hasChat(), 'chat'],
      [this.hasTasks(), 'tasks'],
      [this.hasMembers(), 'members'],
      [this.hasCalendar(), 'calendar'],
      [this.hasFiles(), 'files'],
      [this.hasNewsletter(), 'newsletter'],
    ];
    return ordered.find(([enabled]) => enabled)?.[1] ?? 'content';
  });
  protected path = computed(() => getDocumentStoragePath(this.store.tenantId(), 'group', this.group()?.okey));
  protected groupTags = computed(() => this.store.getTags());
  protected color = computed(() => this.id().startsWith('notfall') ? 'danger' : 'light');
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save()} as ChangeConfirmationI18n));

  /* ---- hoisted segment toolbar (context menu + view toggle) ----
   * Each segment renders its own context menu / view toggle inside its own toolbar; in the group we
   * suppress that toolbar (via showContextMenu/showViewToggle/contextMenuName="disable") and render a
   * single context-menu + view-toggle in the group toolbar, delegating the action to the active segment
   * component queried below. content/chat go through PageDispatcher (menu lives inside the CMS page). */
  // CalEventList (@fullcalendar) is heavy — it must never be a static import (esbuild would
  // co-locate it into the eagerly-reachable dashboard chunk regardless of @defer). Instead it is
  // instantiated lazily via ViewContainerRef.createComponent, see the constructor below.
  private caleventHost = viewChild('caleventHost', { read: ViewContainerRef });
  protected caleventRef = signal<ComponentRef<CalEventList> | undefined>(undefined);
  private readonly creatingCalevent = signal(false);
  private readonly caleventList = computed(() => this.caleventRef()?.instance);
  private readonly taskList = viewChild(TaskList);
  private readonly documentList = viewChild(DocumentList);
  private readonly membershipList = viewChild(MembershipList);
  // content/chat render through the PageDispatcher; it exposes a hoist facade we delegate to.
  private readonly pageDispatcher = viewChild(PageDispatcher);

  // Group name; in the members segment preceded by the member count, e.g. «12/34 Vorstand» (as in the other lists).
  protected readonly title = computed(() => {
    const count = this.selectedSegment() === 'members' ? this.membershipList()?.getPersonsCountLabel(this.id()) : undefined;
    return count ? `${count} ${this.name()}` : this.name();
  });

  protected readonly segmentPopupId = contextMenuId('group-segment-menu');

  // Context menu name of the selected segment.
  protected readonly segmentContextMenuName = computed<string | undefined>(() => {
    switch (this.selectedSegment()) {
      case 'calendar': return 'c-calevents';
      case 'tasks': return 'c-tasks';
      case 'files': return this.filesSegment() === 'documents' ? 'c-folder' : undefined;
      case 'members': return 'c-groupmembers';
      case 'content':
      case 'chat': return this.pageDispatcher()?.hoistMenuName();
      default: return undefined;
    }
  });

  // Rows the calendar list hides for this user (admin-only Wartung rows): [forceVisible] bypasses roleNeeded
  // for a group admin, so the list's own exclusions must be passed on to the hoisted menu too.
  protected readonly segmentExcludedNames = computed<string[]>(() =>
    this.selectedSegment() === 'calendar' ? (this.caleventList()?.excludedMenuNames() ?? [])
      : this.selectedSegment() === 'chat' ? (this.pageDispatcher()?.chatMenuExcludeNames() ?? []) : []);

  // Show the hoisted context-menu button only when the active segment permits changes.
  protected readonly showSegmentContextMenu = computed(() => {
    if (!this.segmentContextMenuName()) return false;
    switch (this.selectedSegment()) {
      case 'calendar': return this.caleventList()?.canChange() ?? false;
      case 'tasks': return this.taskList()?.canChange() ?? false;
      case 'files': return this.documentList()?.canChange() ?? false;
      case 'members': return this.membershipList()?.canChange() ?? false;
      case 'content':
      case 'chat': return this.pageDispatcher()?.showHoistMenu() ?? false;
      default: return false;
    }
  });

  // «Offline Daten» of the files segment: not bound to canChange(), every member of the native apps gets it.
  protected readonly showOfflineMenu = computed(() =>
    this.selectedSegment() === 'files' && (this.documentList()?.showHoistedOfflineMenu() ?? false));
  protected readonly offlineMenuLabel = computed(() => this.documentList()?.offlineMenuLabel() ?? '');

  // Chat exposes an info (help) icon, hoisted left of the context menu.
  protected readonly showSegmentInfo = computed(() => this.pageDispatcher()?.showHoistInfo() ?? false);

  // State of any 'toggle' menu items in the hoisted context menu (e.g. the files filter show/hide).
  protected readonly segmentToggleStates = computed<Record<string, boolean>>(() => {
    const states: Record<string, boolean> = {};
    switch (this.selectedSegment()) {
      case 'files':
        states['toggleFilter'] = this.documentList()?.isFilterVisible() ?? false;
        states['toggleEditMode'] = this.documentList()?.isEditMode() ?? false;
        break;
      case 'tasks':
        states['toggleFilter'] = this.taskList()?.isFilterVisible() ?? false;
        states['toggleArchived'] = this.taskList()?.isArchivedVisible() ?? false;
        break;
      case 'calendar':
        states['toggleFilter'] = this.caleventList()?.isFilterVisible() ?? false;
        break;
      case 'content':
        states['toggleEditMode'] = this.pageDispatcher()?.contentEditActive() ?? false;
        break;
      case 'chat':
        Object.assign(states, this.pageDispatcher()?.chatMenuToggleStates() ?? {});
        break;
    }
    return states;
  });

  // Only calendar/tasks/files expose a list/alternative view toggle.
  protected readonly segmentHasViewToggle = computed(() => {
    const seg = this.selectedSegment();
    return seg === 'calendar' || seg === 'tasks' || (seg === 'files' && this.filesSegment() === 'documents');
  });

  protected readonly viewToggleIcon = computed(() => {
    const seg = this.selectedSegment();
    let isListView = true;
    switch (seg) {
      case 'calendar': isListView = this.caleventList()?.isListView() ?? true; break;
      case 'tasks': isListView = this.taskList()?.isListView() ?? true; break;
      case 'files': isListView = this.documentList()?.isListView() ?? true; break;
    }
    if (!isListView) return 'list'; // already in the alternative view → offer to go back to list
    switch (seg) {
      case 'calendar': return 'calendar';
      case 'tasks': return 'grid';
      case 'files': return 'grid';
      default: return 'list';
    }
  });

  protected toggleSegmentView(): void {
    switch (this.selectedSegment()) {
      case 'calendar': this.caleventList()?.toggleView(); break;
      case 'tasks': this.taskList()?.toggleView(); break;
      case 'files': this.documentList()?.toggleView(); break;
    }
  }

  protected async onSegmentPopoverDismiss($event: CustomEvent): Promise<void> {
    switch (this.selectedSegment()) {
      case 'calendar': await this.caleventList()?.onPopoverDismiss($event); break;
      case 'tasks': await this.taskList()?.onPopoverDismiss($event); break;
      case 'files': await this.documentList()?.onPopoverDismiss($event); break;
      case 'members': await this.membershipList()?.onPopoverDismiss($event); break;
      case 'content':
      case 'chat': await this.pageDispatcher()?.onHoistMenuDismiss($event); break;
    }
  }

  protected async openOfflinePage(): Promise<void> {
    await this.documentList()?.openOfflinePage();
  }

  /** Opens the group's configuration modal (same modal the group list offers as 'Gruppenkonfiguration ändern'). */
  protected async editGroup(): Promise<void> {
    await this.store.edit(this.group(), false);
  }

  protected async openSegmentInfo(): Promise<void> {
    await this.pageDispatcher()?.openHoistInfo();
  }

  constructor() {
    effect(() => {
      this.store.setGroupKey(this.groupKey());
      // The component instance is reused across a groupKey param change (ionViewWillEnter
      // below relies on that too), so a stale folder-adoption-guard notice from the
      // previous group must not leak into the next one — clear it here, before any check
      // for the new group has run.
      this.folderConflict.set(false);
    });

    // Lazily instantiate CalEventList (@fullcalendar) once the calendar segment's host
    // container appears. Never a static import — see the comment above caleventHost.
    effect(() => {
      const host = this.caleventHost();
      const existing = untracked(() => this.caleventRef());
      // The host lives inside `@case ('calendar')`. Switching to another segment destroys the
      // host container AND the component created in it — the ref we hold is dead. Drop it,
      // otherwise the next host is never filled (white calendar after switching segments).
      if (!host) {
        if (existing) {
          existing.destroy();
          this.caleventRef.set(undefined);
        }
        return;
      }
      // `creatingCalevent` closes the window between starting the import and setting the ref,
      // in which a second run would pass the ref guard and mount a second component.
      if (existing || this.creatingCalevent()) return;
      this.creatingCalevent.set(true);
      void (async () => {
        try {
          const CalEventList = await loadCalEventList();
          // The host may have left the DOM while the chunk was in flight: a component created in
          // a detached container would never be visible, yet the ref would block a remount.
          if (untracked(() => this.caleventHost()) !== host) return;
          const ref = host.createComponent(CalEventList);
          ref.setInput('listId', untracked(() => this.id()));
          ref.setInput('contextMenuName', 'disable');
          ref.setInput('color', 'light');
          ref.setInput('view', 'grid');
          ref.setInput('showMenuButton', false);
          ref.setInput('showViewToggle', false);
          ref.setInput('groupAdmin', untracked(() => this.isGroupAdmin()));
          this.caleventRef.set(ref);
        } finally {
          this.creatingCalevent.set(false);
        }
      })();
    });

    // Keep groupAdmin (and the segment id) in sync after creation.
    effect(() => {
      const id = this.id();
      const groupAdmin = this.isGroupAdmin();
      const ref = this.caleventRef();
      if (!ref) return;
      ref.setInput('listId', id);
      ref.setInput('groupAdmin', groupAdmin);
    });

    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this.caleventRef()?.destroy());
  }

  // Fires when Ionic restores this view from its cache (back navigation).
  // PageDispatcher is an embedded child — it doesn't receive ionViewWillEnter —
  // so we must reset pageId here to prevent the cached view from showing stale content.
  ionViewWillEnter(): void {
    if (this.access() !== 'granted') return;
    const groupId = this.id();
    const segment = this.selectedSegment();
    if ((segment === 'content' || segment === 'chat') && groupId && groupId !== DEFAULT_ID) {
      this.pageStore.setPageId(`${groupId}_${segment}`);
    } else if (segment === 'files' && this.filesSegment() === 'learning' && groupId && groupId !== DEFAULT_ID) {
      this.pageStore.setPageId(groupLearningPageKey(groupId));
    }
  }

  /******************************* actions *************************************** */
  protected async save(): Promise<void> {
    await this.store.save(this.formData());
  }

  protected async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.group()));  // reset the form
  }

  /******************************* helpers *************************************** */
  protected async onSegmentChanged($event: CustomEvent): Promise<void> {
    const selectedSegment = $event.detail.value;
    this.store.setSelectedSegment(selectedSegment);
    // Only folder-managers may (implicitly) create the group folder — members opening
    // the files tab before it exists just see an empty list (spec 1.22).
    if (selectedSegment === 'files' && canManageFolders(this.currentUser(), this.isGroupAdmin())) {
      const targetGroupKey = this.groupKey();
      // Prefer the retained formData mirror over group() — group() transiently reloads to
      // undefined (auth/token refresh, Safari long-poll reconnect; see the linkedSignal
      // comment above). But that linkedSignal retains the *previous* group's record across
      // ANY blip, including a groupKey change itself (switching groups also makes group()
      // reload through undefined) — so only trust the candidate when its own okey actually
      // matches the group we're checking; otherwise treat it as unresolved (same as the
      // group()-undefined case) and skip, rather than validating against the wrong group's
      // admin list. An empty allowedOwnerKeys array is the adoption guard's "disable the
      // guard" sentinel, so this must not run with a stale or absent record.
      const candidateGroup = this.formData() ?? this.group();
      const currentGroup = candidateGroup?.okey === targetGroupKey ? candidateGroup : undefined;
      if (currentGroup) {
        const allowedOwnerKeys = (currentGroup.admins ?? []).map(admin => admin.key);
        // a new group folder goes below the tenant's «Gruppen» folder (spec 1.189)
        const isUsable = await this.folderService.ensureGroupFolder(
          targetGroupKey, currentGroup.name, this.store.tenantId(), this.currentUser(), allowedOwnerKeys,
          [groupsFolderKey(this.store.tenantId())]
        );
        // The awaited call may resolve after the user has navigated to a different group —
        // only apply the result if it's still the group currently on screen.
        if (this.groupKey() === targetGroupKey) {
          this.folderConflict.set(!isUsable);
        }
      }
    }
  }
}
