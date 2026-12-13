import { Component, DestroyRef, computed, inject, input, linkedSignal, signal, untracked, viewChild, type Signal } from '@angular/core';
import { AlertController, IonButton, IonContent, IonIcon, IonLabel, IonModalToken, IonSegment, IonSegmentButton, IonSpinner, ModalController, ToastController } from '@ionic/angular';

import { deviceFor, historyKey, isTypedInto, topOverlay, type ArticleHeaderChange } from '@okr/cms-article-feature';
import { SectionService, TimelineEditorGate } from '@okr/cms-section-data-access';
import { LinkedSectionNote, TimelineEditorPanel } from '@okr/cms-section-ui';
import {
  ARTICLE_EDITOR_I18N_KEYS, ARTICLE_PROFILE, SECTION_I18N_KEYS, createHistory, isTimelineSectionChanged, newTimelineEntry, openTimelineSection,
  record, redo, replacePresent, timelinePropertiesToSave, timelineSectionValidations, timelineTypingTag, undo,
  type ArticleEditorI18n, type ArticlePreviewDevice, type EditorHistory, type TimelineEditorState,
} from '@okr/cms-section-util';
import { AppStore, CalendarSelectModal } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { TIMELINE_CONFIG_SHAPE, TIMELINE_SECTION_SHAPE, type CategoryListModel, type TimelineConfig, type TimelineSection, type UserModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ChangeConfirmation, Header, EditorPanelWidth, PanelWidthToggle } from '@okr/shared-ui';
import { DateFormat, generateRandomString, getTodayStr } from '@okr/shared-util-core';
import { showToast } from '@okr/shared-util-angular';

import { closeDecision } from './article-editor-modal.util';
import { TimelineEditorCanvas } from './timeline-editor-canvas';

type History = EditorHistory<TimelineEditorState>;

/** a second press on the close icon waits in Ionic until the question of the first one was answered */
const CLOSE_AGAIN_MS = 300;

/**
 * The Zeitstrahl block editor (spec 1.211 §7): header, change-confirmation, a toolbar row (devices, undo, redo), the canvas and the panel.
 * It holds the section being edited, its undo history and its saving; it stays open until a save succeeded, and `onSaved` tells the key
 * of each one. Nothing is written in trial mode, or while the gate does not allow it.
 *
 * Open it with `openTimelineEditor` only: it is in no chunk that readers load and not exported from the lib.
 */
@Component({
  selector: 'okr-timeline-editor-modal',
  standalone: true,
  imports: [
    PanelWidthToggle, ChangeConfirmation, Header, LinkedSectionNote, TimelineEditorCanvas, TimelineEditorPanel, SvgIconPipe,
    IonButton, IonContent, IonIcon, IonLabel, IonSegment, IonSegmentButton, IonSpinner,
  ],
  host: { '(document:keydown)': 'onKeydown($event)' },
  styles: [`
    .editor { display: flex; flex-direction: column; height: 100%; }
    .bar { flex: none; display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 8px; border-bottom: 1px solid var(--ion-color-light-shade); }
    .bar ion-segment { flex: none; width: 300px; min-height: 36px; }
    .bar ion-segment-button { min-height: 34px; min-width: 0; --padding-start: 4px; --padding-end: 4px; }
    .bar ion-button { flex: none; margin: 0; }
    .status { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: flex-end; gap: 8px; font-size: 0.85rem; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .status ion-spinner { width: 20px; height: 20px; flex: none; }
    .work { flex: 1; min-height: 0; display: flex; }
    .canvas { flex: 1; min-width: 0; min-height: 0; }
    .panel { flex: none; width: 360px; overflow: auto; overscroll-behavior: contain; padding-bottom: 24px; border-inline-start: 1px solid var(--ion-color-light-shade); background: var(--ion-background-color, #fff); color: var(--ion-text-color, #000); }
    /* the settings panel at half the width (okr-panel-width-toggle), side by side only */
    @media (width >= 1024px) { .panel.wide { width: 50%; } }
    @media (width < 1024px) {
      .work { flex-direction: column; }
      .canvas { flex: 1 1 0; }
      .panel { flex: 0 1 auto; width: auto; max-height: 50%; border-inline-start: 0; border-top: 1px solid var(--ion-color-light-shade); }
    }
  `],
  template: `
    @let t = i18n;
    <okr-header [i18n]="{ title: isNew() ? t.timeline_editor_title_new() : t.timeline_editor_title_edit() }" [isModal]="true" />
    @if (valid() && changed()) {
      <okr-change-confirmation [i18n]="{ cancel: t.cancel(), save: t.save() }" (cancelClicked)="reset()" (saveClicked)="save()" />
    }
    <okr-linked-section-note [text]="linkedNote()" />
    <ion-content [scrollY]="false" class="ion-no-padding">
      <div class="editor">
        <div class="bar">
          @if (!phone()) {
            <ion-segment [value]="device()" [attr.aria-label]="t.article_editor_device_label()" (ionChange)="chooseDevice($event.detail.value)">
              @for (name of devices; track name) {
                <ion-segment-button [value]="name"><ion-label>{{ deviceLabels()[name] }}</ion-label></ion-segment-button>
              }
            </ion-segment>
          }
          <ion-button fill="clear" size="small" [disabled]="history().past.length === 0" [title]="t.article_editor_undo()" [attr.aria-label]="t.article_editor_undo()" (click)="stepBack()">
            <ion-icon slot="icon-only" src="{{ 'undo' | svgIcon }}" aria-hidden="true" />
          </ion-button>
          <ion-button fill="clear" size="small" [disabled]="history().future.length === 0" [title]="t.article_editor_redo()" [attr.aria-label]="t.article_editor_redo()" (click)="stepForward()">
            <ion-icon slot="icon-only" src="{{ 'redo' | svgIcon }}" aria-hidden="true" />
          </ion-button>
          <div class="status" role="status">
            @if (saving()) {
              <ion-spinner name="crescent" aria-hidden="true" /><span>{{ t.timeline_editor_save_running() }}</span>
            } @else if (loading()) {
              <ion-spinner name="crescent" aria-hidden="true" /><span>{{ t.timeline_editor_loading() }}</span>
            } @else if (trial) {
              <span>{{ t.article_editor_notice_trial() }}</span>
            }
          </div>
          <okr-panel-width-toggle [widenLabel]="t.article_editor_panel_widen()" [narrowLabel]="t.article_editor_panel_narrow()" />
        </div>
        <div class="work">
          <okr-timeline-editor-canvas class="canvas" [section]="current()" [selectedKey]="selectedKey()" [device]="device()" [i18n]="t"
            (selectItem)="select($event)" (configChange)="onCanvasChange($event)" (headerChange)="onHeaderChange($event)" (add)="addEntry()" />
          <div class="panel" [class.wide]="panelWidth.wide()">
            <okr-timeline-editor-panel [section]="current()" (sectionChange)="onSectionChange($event)" [selectedKey]="selectedKey()" [events]="events()"
              [calendarName]="calendarTitle()" [roles]="roles()" [states]="states()" [currentUser]="currentUser()" [allTags]="allTags()" [i18n]="t" [errors]="errors()"
              [uploads]="uploads" [storagePath]="storagePath()" [onUpload]="onUpload" (pickCalendar)="pickCalendar()" (deselect)="select(undefined)" />
          </div>
        </div>
      </div>
    </ion-content>
  `,
})
export class TimelineEditorModal {
  protected readonly panelWidth = inject(EditorPanelWidth);
  private readonly alertController = inject(AlertController);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly appStore = inject(AppStore);
  private readonly gate = inject(TimelineEditorGate);
  private readonly sectionService = inject(SectionService);
  /** not named `modal`: Ionic sets a property of that name */
  private readonly overlay = inject(IonModalToken);
  private readonly destroyRef = inject(DestroyRef);
  private readonly i18nService = inject(I18nService);

  // inputs
  /** as it was read; a new one with the key it will get */
  public readonly section = input.required<TimelineSection>();
  public readonly isNew = input.required<boolean>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();
  public readonly tagModel = input.required<string>();
  /** warns that the section is also shown on other pages (spec 1.203 §5.7); '' = no note */
  public readonly linkedNote = input('');
  /** called after each save with the key of the document; never in trial mode */
  public readonly onSaved = input.required<(key: string) => void>();

  protected readonly i18n = this.i18nService.translateAll({ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS }) as ArticleEditorI18n;
  /** optional: read in computeds that run before the view is created */
  protected readonly canvas = viewChild(TimelineEditorCanvas);
  protected readonly trial = this.gate.trial;
  /** nothing is written in trial mode */
  protected readonly uploads = !this.gate.trial;

  // the section
  /** once: the inputs of the modal do not change. A new section starts with the look of new sections (spec 1.211 §6.2). */
  protected readonly opened = computed(() => untracked(() => {
    const section = this.section();
    if (!this.isNew()) return openTimelineSection(section);
    const properties: TimelineConfig = { ...TIMELINE_CONFIG_SHAPE, ...(section.properties ?? {}) };
    return openTimelineSection({ ...section, roleNeeded: section.roleNeeded || TIMELINE_SECTION_SHAPE.roleNeeded, properties });
  }));
  protected readonly history = linkedSignal<History>(() => createHistory<TimelineEditorState>({ section: this.opened() }));
  /** what is stored: as opened, later as saved */
  private readonly baseline = linkedSignal<TimelineSection>(() => this.opened());
  protected readonly current = computed(() => this.history().present.section);
  protected readonly selectedKey = computed(() => this.history().present.selectedKey);
  protected readonly changed = computed(() => isTimelineSectionChanged(this.baseline(), this.current()));
  private readonly config = computed<TimelineConfig>(() => this.current().properties);

  // errors: one run of the suite for the panel and the banner
  private readonly result = computed(() => timelineSectionValidations(this.current()));
  protected readonly errors = computed(() => this.result().getErrors());
  protected readonly valid = computed(() => this.result().isValid());

  // what the canvas read
  // decided from this editor's own section: the canvas may be found before it has its inputs (see TimelineEditorCanvas)
  private readonly isEntries = computed(() => this.config().source === 'entries');
  /** while the events are read: before, the canvas's `eventKeys` is not complete */
  protected readonly loading = computed(() => !this.isEntries() && (this.canvas()?.storeLoading() ?? true));
  protected readonly events = computed(() => this.isEntries() ? [] : this.canvas()?.storeEvents() ?? []);
  /** the name of the chosen calendar, '' while unknown */
  protected readonly calendarTitle = computed(() => {
    const key = this.current().name;
    return key ? this.canvas()?.storeCalendars().find((c) => c.okey === key)?.name ?? '' : '';
  });
  /** «Werte bearbeiten» of the tags saves at once: in trial mode it is not offered */
  protected readonly allTags = computed(() => this.trial ? '' : this.appStore.getTags(this.tagModel()));
  protected readonly storagePath = computed(() => `tenant/${this.appStore.tenantId()}/section/${this.section().okey}`);

  // window
  protected readonly devices = ARTICLE_PROFILE.devices;
  protected readonly deviceLabels = computed<Record<ArticlePreviewDevice, string>>(() => ({
    auto: '', mobile: this.i18n.article_editor_device_mobile(), tablet: this.i18n.article_editor_device_tablet(), desktop: this.i18n.article_editor_device_desktop(),
  }));
  private readonly chosenDevice = signal<ArticlePreviewDevice>('desktop');
  protected readonly phone = mediaSignal('(width < 768px)');
  protected readonly device = computed(() => deviceFor(this.chosenDevice(), this.phone(), ARTICLE_PROFILE));

  // saving
  protected readonly saving = signal(false);
  /** after the first save of a new section it is an update */
  private isCreate = true;
  /** saved, closes by itself */
  private done = false;
  private leaving = false;
  /** a question stands above the editor, or was answered just now: it does not close */
  private asking = false;
  private askingOver: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.overlay.canDismiss = () => this.mayClose();
    this.destroyRef.onDestroy(() => clearTimeout(this.askingOver));
  }

  /** Ionic: closed by now, only its animation goes on. */
  public ionViewWillLeave(): void { this.leaving = true; }

  // ------------------------------------------------------- changes -------------------------------------------------------

  private apply(section: TimelineSection, tag?: string): void {
    this.history.update((history) => section === history.present.section ? history : record(history, { ...history.present, section }, { tag }));
  }

  /** From the panel; a run of typing in one field is one step. */
  protected onSectionChange(section: TimelineSection): void {
    this.apply(section, timelineTypingTag(this.current(), section));
  }

  /** From the canvas: title, subtitle or intro typed in place; a run of typing in one of them is one step. */
  protected onHeaderChange(change: ArticleHeaderChange): void {
    this.onSectionChange({ ...this.current(), [change.field]: change.value });
  }

  /** From the canvas: remove, hide, show. */
  protected onCanvasChange(properties: TimelineConfig): void {
    this.apply({ ...this.current(), properties });
  }

  /** Selecting is no step. */
  protected select(key: string | undefined): void {
    this.history.update((history) => history.present.selectedKey === key ? history : replacePresent(history, { ...history.present, selectedKey: key }));
  }

  /** «Abbrechen»: the section as it is stored, as a step that can be undone. */
  protected reset(): void {
    this.history.update((history) => record(history, { section: this.baseline(), selectedKey: history.present.selectedKey }));
  }

  protected stepBack(): void { this.history.update(undo); }
  protected stepForward(): void { this.history.update(redo); }

  /** «+»: a new entry dated today, selected. */
  protected addEntry(): void {
    if (this.done || this.leaving) return;
    const entry = newTimelineEntry(getTodayStr(DateFormat.StoreDate), generateRandomString(20));
    this.apply({ ...this.current(), properties: { ...this.config(), entries: [...this.config().entries, entry] } });
    this.select(entry.id);
  }

  /** A picture uploaded for an entry, whatever is selected by now; nothing when the entry is gone. */
  protected readonly onUpload = (entryId: string, image: string): void => {
    if (!this.uploads || this.gone()) return;
    const entries = this.config().entries;
    if (!entries.some((e) => e.id === entryId)) return;
    this.apply({ ...this.current(), properties: { ...this.config(), entries: entries.map((e) => (e.id === entryId ? { ...e, image } : e)) } });
  };

  /** The calendar is chosen with the picker of the calendar forms; it is stored in `name`, as for every calendar section. */
  protected async pickCalendar(): Promise<void> {
    const currentUser = this.currentUser();
    if (this.done || this.leaving || !currentUser) return;
    const modal = await this.modalController.create({ component: CalendarSelectModal, componentProps: { currentUser } });
    await modal.present();
    const { data: calendarKey, role } = await modal.onDidDismiss<string>();
    if (role !== 'confirm' || !calendarKey || this.gone() || calendarKey === this.current().name) return;
    this.apply({ ...this.current(), name: calendarKey });
    this.select(undefined);
  }

  private gone(): boolean {
    return this.done || this.leaving || this.destroyRef.destroyed;
  }

  // ----------------------------------------------------- undo and redo ---------------------------------------------------

  /** Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z; in a text field of the panel the browser's own undo works. */
  protected onKeydown(event: KeyboardEvent): void {
    const key = historyKey(event);
    if (!key || this.done || this.leaving || !this.isOnTop()) return;
    const from = event.composedPath()[0];
    if (from instanceof Element && isTypedInto(from)) return;
    event.preventDefault();
    if (key === 'undo') this.stepBack();
    else this.stepForward();
  }

  /** Whether no picker, sheet or question is open above this modal. */
  private isOnTop(): boolean {
    return topOverlay() === this.overlay;
  }

  protected chooseDevice(value: unknown): void {
    const device = this.devices.find((name) => name === value);
    if (device) this.chosenDevice.set(device);
  }

  // ------------------------------------------------------- saving -------------------------------------------------------

  /** A second press while a save runs is ignored; what is changed meanwhile stays and can be saved next. */
  protected async save(): Promise<void> {
    if (this.saving() || this.asking || this.done || this.leaving || !this.valid() || !this.changed()) return;
    // before the events are read the keys are not complete, and every override would be dropped
    if (this.loading()) {
      void showToast(this.toastController, this.i18n.timeline_editor_loading());
      return;
    }
    if (this.trial) {
      void showToast(this.toastController, this.i18n.timeline_editor_save_trial());
      return;
    }
    const canvas = this.canvas();
    if (!canvas) return;
    const state = this.history().present;
    const stored = this.baseline();
    this.saving.set(true);
    let key: string | undefined;
    try {
      if (!(await this.gate.loadMayWrite())) {
        console.warn('TimelineEditorModal: the gate is closed, nothing is written');
        void showToast(this.toastController, this.i18n.timeline_editor_save_failed());
        return;
      }
      // the same calendar read as empty keeps the stored overrides: it may be a failed read (timelinePropertiesToSave)
      const prepared: TimelineSection = { ...state.section, properties: timelinePropertiesToSave(state.section, stored, canvas.eventKeys()) };
      if (!prepared.tenants?.length) prepared.tenants = [this.appStore.tenantId()];
      // the service shows its own message, also when it fails (then undefined)
      key = this.isCreate && this.isNew()
        ? await this.sectionService.create(prepared, this.currentUser())
        : await this.sectionService.update(prepared, this.currentUser());
    } catch (error) {
      console.error('TimelineEditorModal: the section could not be saved', error);
      void showToast(this.toastController, this.i18n.timeline_editor_save_failed());
      return;
    } finally {
      this.saving.set(false);
    }
    if (!key) return;
    this.isCreate = false;
    this.onSaved()(key);
    this.baseline.set(this.adoptKey(key, state.section));
    // changed meanwhile, or at work in a picker: stays open, with the banner if there is something to save
    if (!this.changed() && this.isOnTop()) await this.close(key);
  }

  /**
   * A section of another tenant is saved as this tenant's copy `<key>_<tenantId>` (`SectionService.update` forks it): from then on the
   * editor works on the copy, in every step of its history, so that a later save updates it instead of forking again.
   * @returns `saved` with that key
   */
  private adoptKey(key: string, saved: TimelineSection): TimelineSection {
    if (saved.okey === key) return saved;
    const tenants = [this.appStore.tenantId()];
    const adopted = new Map<TimelineSection, TimelineSection>();
    const adopt = (section: TimelineSection): TimelineSection => {
      let copy = adopted.get(section);
      if (!copy) adopted.set(section, copy = { ...section, okey: key, tenants });
      return copy;
    };
    const step = (state: TimelineEditorState): TimelineEditorState => ({ ...state, section: adopt(state.section) });
    this.history.update((history) => ({ ...history, past: history.past.map(step), present: step(history.present), future: history.future.map(step) }));
    return adopt(saved);
  }

  // ------------------------------------------------------- closing -------------------------------------------------------

  private async close(key?: string): Promise<void> {
    this.done = true;
    await this.overlay.dismiss(key, 'confirm');
  }

  /** Close icon, Escape, hardware back and everything else that closes a modal. */
  private async mayClose(): Promise<boolean> {
    if (this.asking && !this.done) return false;
    switch (closeDecision({ done: this.done, saving: this.saving(), changed: this.changed() })) {
      case 'allow': return true;
      case 'refuse':
        void showToast(this.toastController, this.i18n.timeline_editor_save_running());
        return false;
      case 'ask': return this.ask(this.i18n.article_editor_discard_message(), this.i18n.article_editor_discard_confirm(), this.i18n.article_editor_discard_keep());
    }
  }

  /** Answered when the question is gone. */
  private async ask(message: string, yes: string, no: string): Promise<boolean> {
    clearTimeout(this.askingOver);
    this.asking = true;
    try {
      const alert = await this.alertController.create({ message, buttons: [{ text: no, role: 'cancel' }, { text: yes, role: 'confirm' }] });
      await alert.present();
      return (await alert.onDidDismiss()).role === 'confirm';
    } finally {
      this.askingOver = setTimeout(() => { this.asking = false; }, CLOSE_AGAIN_MS);
    }
  }
}

/** Whether the window matches `query`; in an injection context. */
function mediaSignal(query: string): Signal<boolean> {
  const media = window.matchMedia(query);
  const matches = signal(media.matches);
  const onChange = (event: MediaQueryListEvent): void => matches.set(event.matches);
  media.addEventListener('change', onChange);
  inject(DestroyRef).onDestroy(() => media.removeEventListener('change', onChange));
  return matches.asReadonly();
}
