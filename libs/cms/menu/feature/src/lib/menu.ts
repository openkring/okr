import { Component, DestroyRef, ElementRef, afterNextRender, computed, effect, forwardRef, inject, input, signal, untracked } from '@angular/core';
import { IonAccordion, IonAccordionGroup, IonItem, IonItemDivider, IonLabel, IonList, IonProgressBar, IonSegment, IonSegmentButton } from '@ionic/angular';

import { SelectedBooks } from '@okr/shared-feature';
import { MenuItemModel } from '@okr/shared-models';
import { Spinner } from '@okr/shared-ui';
import { debugData, hasRole } from '@okr/shared-util-core';
import { isIosApp, dismissOverlay, VersionCheckService } from '@okr/shared-util-angular';
import { DEFAULT_MENU_ACTION } from '@okr/shared-constants';

import { MenuInfo, MultiAvatar } from '@okr/cms-menu-ui';
import { isHiddenOnNarrowScreen, isMenuBlocked, nextVisitedKeys, popoverOffsetX, WIDE_SCREEN_QUERY } from '@okr/cms-menu-util';

import { MenuItemsStore } from './menu-items.store';
import { MenuLayout } from './menu-layout.service';
import { MenuSearch } from './menu-search';
import { MenuStore } from './menu.store';

@Component({
  selector: 'okr-menu',
  standalone: true,
  imports: [
    forwardRef(() => Menu), Spinner, MultiAvatar, MenuInfo, MenuSearch,
    IonList, IonItem, IonLabel, IonAccordionGroup, IonAccordion, IonItemDivider, IonSegment, IonSegmentButton, IonProgressBar
  ],
  styles: [`
    /* the info-circle on a sub-menu header sits on the primary colour */
    okr-menu-info.on-primary { --okr-menu-info-color: var(--ion-color-primary-contrast); }
      ion-icon { color: var(--ion-color-dark); }
    @media (prefers-color-scheme: dark) {
      ion-icon { color: var(--ion-color-white); }
    }
    /* Ionic's hover overlay on a coloured item always uses the contrast colour: only its strength is ours */
    ion-item[slot='header'] { --background-hover-opacity: 0.16; }
    /* the sub-menu on the path to the current page: an inset bar in the contrast colour */
    ion-item.on-path::part(native) { box-shadow: inset 3px 0 0 var(--ion-color-primary-contrast); }
    ::ng-deep ion-accordion ion-icon[slot="start"] { margin-inline-end: 8px; }
    ion-item-divider.separator { min-height: 2px; --padding-start: 0; --inner-padding-end: 0;
      --background: var(--ion-color-step-150, #d7d8da); }
    ion-progress-bar.update { height: 2px; }
    /* the sidebar draws a line beside the rows of a sub-menu, centred under the header's arrow
       (16px item padding + half the 24px icon - half the line). The variables inherit, so every
       nested level gets its own line; a dropdown sits outside the list and keeps the plain indent. */
    ion-list.sidebar { --okr-submenu-line-inset: 27px; --okr-submenu-line-width: 2px; }
    /* the rows of a sub-menu are indented by the root's submenuOffset; nested levels add up */
    .children {
      margin-inline-start: var(--okr-submenu-line-inset, 0);
      border-inline-start: var(--okr-submenu-line-width, 0) solid var(--ion-color-primary);
      padding-inline-start: var(--okr-submenu-offset, 10px);
    }
    `],
  providers: [MenuStore],
  template: `
    @if(menuStore.isMenuLoading()) {
      <okr-spinner />
    } @else {
      @if (isVisible()) {
        @if(menuItem(); as menuItem) {
          @switch(action()) {
            @case('navigate') {
              <okr-multi-avatar [icon]="icon()" [label]="menuStore.translatedMenuLabel()" [info]="menuStore.translatedMenuInfo()" [badge]="notificationCount()" [active]="isActive()" (click)="select(menuItem)" />
            }
            @case('browse') {
              @if (isReleaseRow()) {
                <!-- the Release row mirrors the service worker's next version: a bar while it
                     downloads (ngsw reports no progress, hence indeterminate), «… bereit» + tap
                     installs once downloaded, a red retry icon when the download failed -->
                <okr-multi-avatar [icon]="icon()" [label]="appUpdate.readyLabel() || menuStore.translatedMenuLabel()" [info]="menuStore.translatedMenuInfo()"
                  [statusIcon]="appUpdate.updateState() === 'failed' ? 'reload' : ''" [statusLabel]="appUpdate.retryLabel()"
                  (statusClicked)="appUpdate.retryUpdate()" (click)="selectRelease(menuItem)" />
                @if (appUpdate.updateState() === 'downloading') {
                  <ion-progress-bar class="update" type="indeterminate" [attr.aria-label]="appUpdate.downloadingLabel()" />
                }
              } @else {
                <okr-multi-avatar [icon]="icon()" [label]="menuStore.translatedMenuLabel()" [info]="menuStore.translatedMenuInfo()" [badge]="notificationCount()" (click)="select(menuItem)" />
              }
            }
            @case('sub') {
              <!-- The entries of a sub-menu are created on the FIRST expand, not at boot: every
                   accordion starts collapsed, and the main menu of a tenant holds ~18 of them
                   with ~170 entries in total — instantiating them all up front was the largest
                   remaining main-thread task of the dashboard (perf-baselines.md, 2026-09-09).
                   Once expanded, the entries stay in the DOM so collapsing costs nothing. -->
              <ion-accordion-group [value]="accordionValue()" (ionChange)="onAccordionChange($event)">
                <ion-accordion [value]="menuItem.name" toggle-icon-slot="start" >
                  <ion-item slot="header" color="primary" [class.on-path]="onPath()">
                    <ion-label>{{ menuStore.translatedMenuLabel() }}</ion-label>
                    @if(menuStore.translatedMenuInfo(); as info) {
                      <okr-menu-info slot="end" class="on-primary" [text]="info" [title]="menuStore.translatedMenuLabel()" />
                    }
                  </ion-item>
                  <div slot="content" class="children">
                    @if (expanded()) {
                      @for(menuItemName of menuItem.menuItems; track menuItemName) {
                        @if(isBlocked(menuItemName)) {
                          @if(isAdmin()) {
                            <ion-item color="warning"><ion-label>↻ circular reference to {{ menuItemName }}</ion-label></ion-item>
                          }
                        } @else {
                          <okr-menu [menuName]="menuItemName" [forceVisible]="forceVisible()" [excludeNames]="excludeNames()" [toggleStates]="toggleStates()" [inputDepth]="childDepth()" [inputVisitedKeys]="childVisitedKeys()" [inMainTree]="inMainTree()" />
                        }
                      }
                    }
                  </div>
                </ion-accordion>
              </ion-accordion-group>
            }
            @case('divider') {
              @if(menuItem.label) {
                <ion-item-divider color="light">
                  <ion-label>{{ menuStore.translatedMenuLabel() }}</ion-label>
                </ion-item-divider>
              } @else {
                <!-- no caption: a hairline separator, not a section header -->
                <ion-item-divider class="separator" />
              }
            }
            @case('main') {
              <!-- app-config.useMenuSearch: the search replaces the rows while a term is entered.
                   display:none, not @if, so the opened sub-menus keep their state behind the results. -->
              @if (showSearch()) {
                <okr-menu-search [rootName]="menuName()" (searching)="searching.set($event)" />
              }
              <ion-list class="sidebar" [style.display]="searching() ? 'none' : null" [style.--okr-submenu-offset.px]="layout.sidebarSubmenuOffset()">
                @for(menuItemName of menuItem.menuItems; track menuItemName) {
                  @if(isBlocked(menuItemName)) {
                    @if(isAdmin()) {
                      <ion-item color="warning"><ion-label>↻ circular reference to {{ menuItemName }}</ion-label></ion-item>
                    }
                  } @else {
                    <okr-menu [menuName]="menuItemName" [excludeNames]="excludeNames()" [toggleStates]="toggleStates()" [inputDepth]="childDepth()" [inputVisitedKeys]="childVisitedKeys()" [inMainTree]="true" />
                  }
                }
              </ion-list>
            }
            @case('context') {
              <ion-list>
                @for(menuItemName of menuItem.menuItems; track menuItemName) {
                  @if(isBlocked(menuItemName)) {
                    @if(isAdmin()) {
                      <ion-item color="warning"><ion-label>↻ circular reference to {{ menuItemName }}</ion-label></ion-item>
                    }
                  } @else {
                    <!-- forceVisible must reach the entries too: a caller that forces the menu open
                         (group admin, personal calendar) otherwise gets an empty list -->
                    <okr-menu [menuName]="menuItemName" [forceVisible]="forceVisible()" [excludeNames]="excludeNames()" [toggleStates]="toggleStates()" [inputDepth]="childDepth()" [inputVisitedKeys]="childVisitedKeys()" />
                  }
                }
              </ion-list>
            }
            @case('call') {
              <okr-multi-avatar [icon]="icon()" [label]="menuStore.translatedMenuLabel()" [info]="menuStore.translatedMenuInfo()" [badge]="notificationCount()" (click)="select(menuItem)" [safariWorkaround]="safariWorkaround()"/>
            }
            @case('workflow') {
              <!-- renders exactly like 'call'; selecting it also fires the ui.menuCalled workflow
                   event (spec 2026-08-29 §3). NB this @switch has no @default: an action with no
                   case here renders NOTHING, with no error anywhere — a fourth way for a row to
                   go missing, on top of the three gates in the menu skill. -->
              <okr-multi-avatar [icon]="icon()" [label]="menuStore.translatedMenuLabel()" [info]="menuStore.translatedMenuInfo()" [badge]="notificationCount()" (click)="select(menuItem)" [safariWorkaround]="safariWorkaround()"/>
            }
            @case('books') {
              <!-- the books switcher inside «Buchhaltung» (spec 1.100 §4.2): only with several sets of
                   books; switching re-points every '@BOOKS@' row and moves an open accounting screen -->
              @if (selectedBooks.available().length > 1) {
                <ion-item lines="none">
                  <ion-segment [value]="selectedBooks.current()" [attr.aria-label]="menuStore.translatedMenuLabel()" (ionChange)="onBooks($event)">
                    @for (books of selectedBooks.available(); track books) {
                      <ion-segment-button [value]="books"><ion-label>{{ books.toUpperCase() }}</ion-label></ion-segment-button>
                    }
                  </ion-segment>
                </ion-item>
              }
            }
            @case('toggle') {
              <!-- icon/label reflect the current toggle state (from toggleStates); selecting flips it via the host feature -->
              <okr-multi-avatar [icon]="effectiveIcon()" [label]="menuStore.translatedMenuLabel()" [info]="menuStore.translatedMenuInfo()" [badge]="notificationCount()" (click)="select(menuItem)" />
            }
          }
        } @else {
          <ion-item color="warning">
            <ion-label>Missing: {{ menuName() }}</ion-label>
          </ion-item>
        }
      }
    }
  `
})
export class Menu {
  protected readonly menuStore = inject(MenuStore);
  protected readonly selectedBooks = inject(SelectedBooks);
  private readonly menuItemsStore = inject(MenuItemsStore);
  /** `submenuOffset` of the root document, bound on the `main` list. */
  protected readonly layout = inject(MenuLayout);
  protected readonly appUpdate = inject(VersionCheckService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  // inputs
  public menuName = input.required<string>();
  /** Shows this menu AND all its entries, ignoring their roleNeeded (group admins: they hold no tenant role). */
  public forceVisible = input(false);
  /** Shows this menu only — entries keep their own roleNeeded gate (personal calendar: 'add' yes, 'schedule' no). */
  public forceVisibleSelf = input(false);
  public excludeNames = input<string[]>([]);
  /** Nesting depth of this menu (0 at the root). */
  public inputDepth = input(0);
  /** Names already rendered on the current path, used to break circular references. */
  public inputVisitedKeys = input<ReadonlySet<string>>(new Set<string>());
  /** Current state of any 'toggle' action items, keyed by their url (e.g. { toggleFilter: true }). */
  public toggleStates = input<Record<string, boolean>>({});
  /** Set by the 'main' and 'sub' cases for their entries: only the main tree marks the current page (context menus never do). */
  public inMainTree = input(false);

  // derived signals
  protected safariWorkaround = computed(() => this.menuName() === 'files-add');
  protected menuItem = computed(() => this.menuStore.menu());
  private currentUser = computed(() => this.menuStore.currentUser());

  // circular-reference / depth protection
  protected readonly childDepth = computed(() => this.inputDepth() + 1);
  protected readonly childVisitedKeys = computed(() => nextVisitedKeys(this.inputVisitedKeys(), this.menuName()));
  protected readonly isAdmin = computed(() => hasRole('admin', this.currentUser()));
  protected roleNeeded = computed(() => this.menuItem()?.roleNeeded);
  protected action = computed(() => this.menuItem()?.action ?? DEFAULT_MENU_ACTION);
  protected icon = computed(() => this.menuItem()?.icon ?? 'help-circle');
  // toggle items: whether this item's toggled state is active, and the icon reflecting it
  protected readonly toggleActive = computed(() => this.toggleStates()[this.menuItem()?.url ?? ''] ?? false);
  protected readonly effectiveIcon = computed(() =>
    this.toggleActive() ? (this.menuItem()?.iconAlt ?? this.icon()) : this.icon()
  );
  /** Read when the menu renders: a context menu is built fresh each time its popover opens. */
  private readonly isWideScreen = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(WIDE_SCREEN_QUERY).matches : true;
  protected readonly isVisible = computed(() => {
    // fall back to the requested name: an excluded row must not surface as «Missing:» either
    const name = this.menuItem()?.name ?? this.menuName();
    if (name && this.excludeNames().includes(name)) return false;
    if (isHiddenOnNarrowScreen(this.menuItem(), this.isWideScreen)) return false;
    if (this.menuItem()?.url === '/billing' && isIosApp()) return false;
    return this.forceVisible() || this.forceVisibleSelf() || hasRole(this.roleNeeded(), this.currentUser());
  });
  /** 'main' at the top of the tree only (the sidebar): the search field, while the tenant enabled it. */
  protected readonly showSearch = computed(() =>
    this.inputDepth() === 0 && this.menuStore.appStore.appConfig()?.useMenuSearch === true);
  /** 'main' only: a search term is entered, the rows are hidden behind the results. */
  protected readonly searching = signal(false);
  /** the release-notes row (catalogue `version`; a tenant fork keeps the name) */
  protected readonly isReleaseRow = computed(() => this.menuItem()?.name === 'version');
  protected readonly notificationCount = computed(() => this.menuStore.notificationCount());
  /** 'sub' only: whether the accordion has been opened at least once — its entries render from then on. */
  protected readonly expanded = signal(false);
  /** 'sub' only: the open accordion's value, bound to the group so the active path can open it. */
  protected readonly accordionValue = signal<string | undefined>(undefined);
  /** The active row's key as a plain string, so that an effect re-runs on a new row, not on a new object. */
  private readonly activeKey = computed(() => this.menuItemsStore.activeMenu()?.key);
  /** 'navigate' only: this row is the current page. */
  protected readonly isActive = computed(() => this.inMainTree() && this.activeKey() === this.menuName());
  /** 'sub' only: this sub-menu lies on the path to the current page. */
  protected readonly onPath = computed(
    () => this.inMainTree() && !!this.menuItemsStore.activeMenu()?.ancestors.includes(this.menuName()),
  );

  constructor() {
    effect(() => {
      this.currentUser();
      this.menuStore.setMenuName(this.menuName());
    });
    // keep the store's toggle state in sync so translatedMenuLabel can pick label vs labelAlt
    effect(() => {
      this.menuStore.setToggleActive(this.toggleActive());
    });
    // Open the branch that leads to the current page, once per navigation: it keys on the active
    // row only, so a branch the person closed by hand stays closed until the next navigation.
    effect(() => {
      if (!this.activeKey() || !this.inMainTree()) return;
      untracked(() => {
        if (!this.onPath()) return;
        this.accordionValue.set(this.menuName());
        this.expanded.set(true);
      });
    });
    // Warn (admins/debug) when a child would create a cycle, naming the offending key.
    effect(() => {
      const children = this.menuItem()?.menuItems ?? [];
      for (const child of children) {
        if (this.inputVisitedKeys().has(child)) {
          debugData(`Menu.cycle: circular reference to '${child}' under '${this.menuName()}'`, { path: [...this.inputVisitedKeys()] }, this.currentUser());
        }
      }
    });
    afterNextRender(() => this.keepPopoverOnScreen());
  }

  /**
   * Context menu only (the root node inside a context-menu popover): keep the popover inside the
   * screen while its content settles.
   *
   * Ionic positions a popover ONCE, from the width it measures at the start of the enter
   * animation, and never again. The apps give every context-menu popover
   * `--width: max-content`, which measures ~0 at that moment (or too narrow while the row
   * labels are still being translated), so the box was placed for a sliver and then grew out of
   * the screen to the right. Depending on the timing — which differs from open to open, and most
   * on the native iOS app — the «…» seemed dead (popover entirely off-screen, only the backdrop),
   * showed a white strip, or worked. Ionic's `left` is `calc(<px> + var(--offset-x, 0))`, so
   * moving `--offset-x` on the popover corrects the position without fighting Ionic.
   */
  private keepPopoverOnScreen(): void {
    if (this.inputDepth() !== 0 || typeof ResizeObserver === 'undefined') return;
    const popover = this.host.nativeElement.closest('ion-popover');
    // the menu bar's dropdowns (okr-menu-dropdown) are positioned by their own trigger rules
    if (!popover || popover.classList.contains('okr-menu-dropdown')) return;
    const content = popover.shadowRoot?.querySelector<HTMLElement>('.popover-content');
    if (!content) return;

    let offset = 0;
    const fit = (): void => {
      // offsetLeft/offsetWidth are layout px (not scaled by the enter animation or a CSS zoom),
      // the same space as Ionic's `left`; the popover host is fixed over the whole viewport
      const viewportWidth = popover.clientWidth;
      if (!viewportWidth || !content.offsetWidth) return;
      const next = popoverOffsetX(content.offsetLeft, content.offsetWidth, viewportWidth, offset);
      if (next === offset) return;
      offset = next;
      popover.style.setProperty('--offset-x', `${offset}px`);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    // Ionic writes `left` at the start of the animation: the size may not change after that
    popover.addEventListener('ionPopoverDidPresent', fit);
    this.destroyRef.onDestroy(() => {
      observer.disconnect();
      popover.removeEventListener('ionPopoverDidPresent', fit);
      // the ion-popover element outlives this menu (the content unmounts on dismiss): the next
      // open must start from Ionic's own position
      popover.style.removeProperty('--offset-x');
    });
  }

  /** Whether a child menu must render as a placeholder (cycle or depth cap reached). */
  protected isBlocked(childName: string): boolean {
    return isMenuBlocked(this.inputVisitedKeys(), childName, this.inputDepth());
  }

  /**
   * ion-accordion-group reports the open accordion's value (or undefined when all are
   * collapsed). This group has exactly one accordion, so any defined value means "opened".
   * ionChange bubbles: ignore the events of the groups nested in this one.
   */
  protected onAccordionChange(event: Event): void {
    if (event.target !== event.currentTarget) return;
    const value = (event as CustomEvent<{ value?: string | string[] | null }>).detail?.value;
    const open = typeof value === 'string' && value !== '';
    this.accordionValue.set(open ? value : undefined);
    if (open) this.expanded.set(true);
  }

  /** The books switcher row. ionChange bubbles — keep it away from the enclosing accordion group. */
  protected onBooks(event: Event): void {
    event.stopPropagation();
    this.selectedBooks.switchTo(String((event as CustomEvent<{ value?: string }>).detail?.value ?? ''));
  }

  /** Release row: installs a downloaded update; otherwise opens the release notes as usual. */
  protected async selectRelease(menuItem: MenuItemModel): Promise<void> {
    if (this.appUpdate.updateState() === 'ready') {
      await this.appUpdate.installUpdate();
      return;
    }
    await this.select(menuItem);
  }

  protected async select(menuItem: MenuItemModel) {
    // A context menu lives in a popover: a page opened from there is a step away from the
    // current page, so its close button must lead back here (not to the start page).
    // The dropdown of the menu bar is also a popover, but it is main navigation: its pages start
    // a fresh history, and it has no dismissOnSelect (that would also close it on an accordion
    // header), so it is closed here.
    const popover = this.host.nativeElement.closest('ion-popover');
    const dropdown = popover?.classList.contains('okr-menu-dropdown') ? popover : null;
    // Closed before navigating, not after: a slow lazy route would keep it open over the old page.
    // Not awaited, for the same reason. A `call` row dismisses it a second time through the
    // controller (SCS-5G in menu.store.ts), and dismissOverlay takes 'overlay does not exist' there.
    void dismissOverlay(dropdown);
    await this.menuStore.select(menuItem, !!popover && !dropdown);
  }
}
