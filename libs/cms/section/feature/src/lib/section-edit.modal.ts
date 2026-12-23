import { Component, computed, effect, inject, Injector, input, linkedSignal, runInInjectionContext, signal, untracked } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, firstValueFrom, from, map, of, switchMap } from 'rxjs';
import { IonContent, ModalController } from '@ionic/angular';

import { ButtonSection, CategoryListModel, ContactSection, DrawingCollection, DrawingModel, effectiveEditRole, FormSection, ListSection, LocationModel, SectionModel, UserModel, VectorSection } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, DeferError, ErrorBanner, Header, Spinner } from '@okr/shared-ui';
import { coerceBoolean, deepEqual, effectiveAcceptance, hasRole, safeStructuredClone } from '@okr/shared-util-core';
import { ChoiceFieldOption, CourseOption, FormOption, LinkedSectionNote, ResponsibilityOption, SectionForm, VectorDrawingInfo } from '@okr/cms-section-ui';
import { LocationService, PlaceIndexService } from '@okr/location-data-access';
import { mergeEnergyOptions, missingIndexKeys, missingLocationKeys } from '@okr/location-util';
import { ContractService } from '@okr/business-contract-data-access';
import { dismissOverlay, lazyService } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';
import { FormDefinitionService } from '@okr/forms-data-access';
import { ResponsibilityService } from '@okr/relationship-responsibility-data-access';
import { FORM_I18N_KEYS, FormI18n } from '@okr/forms-util';
import { isPreviewEditorType, journalSectionResult, opensJournalCanvas, SECTION_I18N_KEYS, SECTION_ICON_PICKER, SectionI18n, selectableAlbumStyles, withImageStyleDefaults, withLegacyEmergency } from '@okr/cms-section-util';


import { ButtonEditor } from './button-editor';
import { HeroEditor } from './hero-editor';
import { JournalArticleEditor } from './journal-article-editor';
import { IframeEditor } from './iframe-editor';
import { MapEditor } from './map-editor';
import { TableEditor } from './table-editor';
import { TestimonialEditor } from './testimonial-editor';
import { ImageMapEditor } from './imagemap-editor';
import { VideoEditor } from './video-editor';
import { SectionPreviewEditor } from './section-preview-editor';
import { CmsSectionIconPicker } from './section-icon-picker';
import type { JournalEditContext } from './journal-edit-context';

import { SectionStore } from './section.store';
import { ContactDetailsService } from './contact-details.service';
import { AppStore } from '@okr/shared-feature';


/**
 * This modal is used to edit a SectionModel.
 * `dirty` is derived from a deep comparison of initial vs current form data, while validity
 * comes from the per-type vest suite run inside SectionForm (emitted via its `valid` output).
 * The save action is only offered when the form is both dirty and valid.
 *
 * Journal mode (travel journal, spec 1.154 §2): the form or, for a type in JOURNAL_GRAPHICAL_EDITORS (spec 1.233),
 * the canvas shows only what the journal's change record carries, and the modal reads nothing from Firestore — no
 * SectionStore (it lists every section on construction), no locations, contracts, forms, courses or
 * responsibilities. It still only dismisses with the form data; the journal turns that into change records. The
 * journal provides SECTION_IMAGE_PICKER for its photos.
 */
@Component({
    selector: 'okr-section-edit-modal',
    standalone: true,
    imports: [
      ButtonEditor, DeferError, Spinner, JournalArticleEditor, HeroEditor, LinkedSectionNote, MapEditor, TableEditor, ChangeConfirmation, Header, ErrorBanner, IframeEditor, SectionForm, SectionPreviewEditor, TestimonialEditor, ImageMapEditor, VideoEditor,
      IonContent
    ],
    providers: [SectionStore, { provide: SECTION_ICON_PICKER, useClass: CmsSectionIconPicker }],
    template: `
      <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
      @if(formDirty() && formValid() && formData()) {
        <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
      }
      @if(store(); as store) {
        <okr-error-banner [message]="store.errorMessage()" (dismiss)="store.clearError()" />
      }
      <okr-linked-section-note [text]="linkedNote()" />
      <ion-content class="ion-no-padding" [scrollY]="!isButtonEditor() && !isHeroEditor() && !isVideoEditor() && !isTableEditor() && !isIframeEditor() && !isMapEditor() && !isPreviewEditor() && !isTestimonialEditor() && !isImageMapEditor() && !isJournalArticle()">
        @if (isTableEditor()) {
          <!-- a table section is edited graphically too: cells typed in place, settings in the panel -->
          <okr-table-editor
            [formData]="$any(formData())"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            (valid)="formValid.set($event)"
          />
        } @else if (isButtonEditor()) {
          <!-- a button section is edited graphically, as an article is: canvas and panel. Not re-mounted by «Abbrechen»: the reset is a step of its history -->
          <okr-button-editor
            [formData]="$any(formData())"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            [contracts]="contracts()"
            [forms]="forms()"
            [onUpload]="uploadButtonFile"
            (valid)="formValid.set($event)"
          />
        } @else if (isHeroEditor()) {
          <!-- a hero is edited graphically too: cover, logo, buttons and text on the canvas, their settings in the panel -->
          <okr-hero-editor
            [formData]="$any(formData())"
            [locations]="mapLocations()"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            [tenantId]="tenantId()"
            [journalMode]="journalMode()"
            [journal]="journal()"
            (valid)="formValid.set($event)"
          />
        } @else if (isJournalArticle()) {
          <!-- travel journal: an article on the canvas of the article editor, with two fixed parts (photos, text) -->
          @defer (on immediate) {
            <okr-journal-article-editor
              [formData]="$any(formData())"
              (formDataChange)="onFormDataChange($event)"
              [opened]="$any(section())"
              [journal]="journal()"
              [currentUser]="currentUser()"
              [roles]="roles()"
              [states]="states()"
              (valid)="formValid.set($event)"
            />
          } @placeholder {
            <okr-spinner />
          } @error {
            <okr-defer-error />
          }
        } @else if (isVideoEditor()) {
          <!-- a video section is edited graphically too: the video as readers see it, and a panel -->
          <okr-video-editor
            [formData]="$any(formData())"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            [journalMode]="journalMode()"
            [journal]="journal()"
            (valid)="formValid.set($event)"
          />
        } @else if (isTestimonialEditor()) {
          <!-- a testimonial section: the voices as readers see them, a click on one shows its quote and person -->
          <okr-testimonial-editor
            [formData]="$any(formData())"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            (valid)="formValid.set($event)"
          />
        } @else if (isImageMapEditor()) {
          <!-- an image map: the image with its areas, drawn and moved on the canvas; the area or the section in the panel -->
          <okr-imagemap-editor
            [formData]="$any(formData())"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            [tenantId]="tenantId()"
            (valid)="formValid.set($event)"
          />
        } @else if (isIframeEditor()) {
          <!-- an iframe section likewise: the embedded page as readers see it, and a panel -->
          <okr-iframe-editor
            [formData]="$any(formData())"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            (valid)="formValid.set($event)"
          />
        } @else if (isMapEditor()) {
          <!-- a map is edited graphically too: the map is framed on the canvas, its start, zoom and pins set in the panel -->
          <okr-map-editor
            [formData]="$any(formData())"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            [locations]="mapLocations()"
            [tenantId]="tenantId()"
            [journalMode]="journalMode()"
            [journal]="journal()"
            (valid)="formValid.set($event)"
          />
        } @else if (isPreviewEditor()) {
          <!-- a section that shows live data (news, events, …): the section as readers see it, every setting in the panel (spec 1.202) -->
          <okr-section-preview-editor
            [formData]="$any(formData())"
            [albumStyles]="albumStyles()"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [roles]="roles()"
            [states]="states()"
            [allTags]="allTags()"
            (valid)="formValid.set($event)"
          />
        } @else if(formData(); as formData) {
          <okr-section-form
            [i18n]="i18n()"
            [formData]="formData"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser()"
            [showForm]="showForm()"
            [roles]="roles()"
            [states]="states()"
            [albumStyles]="albumStyles()"
            [categoryLists]="appStore.allCategories()"
            [weatherLocations]="weatherLocations()"
            [energyLocations]="energyLocations()"
            (energySearch)="energySearchTerm.set($event)"
            [contracts]="contracts()"
            [forms]="forms()"
            [courses]="courses()"
            [pageResponseCount]="pageResponseCount()"
            [responsibilities]="responsibilities()"
            (openFormClicked)="openFormBuilder($event)"
            [formI18n]="formI18n"
            [allTags]="allTags()"
            [tenantId]="tenantId()"
            [linkOrigins]="appStore.appLinkOrigins()"
            [readOnly]="isReadOnly()"
            [journalMode]="journalMode()"
            [contactDetails]="contactDetails()"
            [listGroupName]="listGroupName()"
            [vectorDrawing]="vectorDrawing()"
            (drawingPickClicked)="pickDrawing()"
            (valid)="formValid.set($event)"
          />
        }
      </ion-content>
  `
})
export class SectionEditModal {
  private readonly modalController = inject(ModalController);
  private readonly injector = inject(Injector);
  private readonly i18nService = inject(I18nService);
  protected readonly appStore = inject(AppStore);

  // inputs
  public section = input.required<SectionModel>();
  public currentUser = input.required<UserModel>();
  public tags = input<string>('');
  /** When set, the tag vocabulary is read live, so a value added via «Werte bearbeiten» validates at once. */
  public tagModel = input<string>('');
  /** travel journal: only the change-record fields, no Firestore read (see the class comment) */
  public journalMode = input(false);
  /** travel journal: what the canvases need besides the section (photo frame text, map, …); undefined outside the journal */
  public readonly journal = input<JournalEditContext | undefined>(undefined);
  /** the journal edits this section on the graphical canvas (opensJournalCanvas) instead of the form */
  protected readonly journalCanvas = computed(() => this.journalMode() && opensJournalCanvas(this.section().type));
  protected readonly allTags = computed(() => this.tagModel() ? this.appStore.getTags(this.tagModel()) : this.tags());
  /** a button section that may be changed is edited in its graphical editor; read-only and in the journal it shows the form */
  protected readonly isButtonEditor = computed(() => this.section().type === 'button' && !this.isReadOnly() && !this.journalMode());
  /** a hero that may be changed is edited in its graphical editor, in the journal when its canvas is on (`journalCanvas`); else it shows the form */
  protected readonly isHeroEditor = computed(() => this.section().type === 'hero' && !this.isReadOnly() && (!this.journalMode() || this.journalCanvas()));
  protected readonly isTestimonialEditor = computed(() => this.section().type === 'testimonial' && !this.isReadOnly() && !this.journalMode());
  protected readonly isImageMapEditor = computed(() => this.section().type === 'imagemap' && !this.isReadOnly() && !this.journalMode());
  /** an article of the travel journal when its canvas is on; the CMS has an article window of its own (ArticleEditorModal) */
  protected readonly isJournalArticle = computed(() => this.journalCanvas() && this.section().type === 'article' && !this.isReadOnly());
  /** a video section as a hero: in the journal only when its canvas is on */
  protected readonly isVideoEditor = computed(() => this.section().type === 'video' && !this.isReadOnly() && (!this.journalMode() || this.journalCanvas()));
  /** a table section likewise: cells typed in place; in the journal and read-only it keeps the form */
  protected readonly isTableEditor = computed(() => this.section().type === 'table' && !this.isReadOnly() && !this.journalMode());
  /** an iframe section too */
  protected readonly isIframeEditor = computed(() => this.section().type === 'iframe' && !this.isReadOnly() && !this.journalMode());
  /** a section of PREVIEW_EDITOR_TYPES that may be changed: the preview editor; read-only and in the journal it shows the form */
  protected readonly isPreviewEditor = computed(() => isPreviewEditorType(this.section().type) && !this.isReadOnly() && !this.journalMode());
  /** a map as a hero: in the journal only when its canvas is on */
  protected readonly isMapEditor = computed(() => this.section().type === 'map' && !this.isReadOnly() && (!this.journalMode() || this.journalCanvas()));
  public roles = input.required<CategoryListModel>();
  public states = input.required<CategoryListModel>();
  public readOnly = input(true);
  /** warns that the section is also shown on other pages (spec 1.203 §5.7); '' = no note */
  public readonly linkedNote = input('');
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected albumStyles = computed(() => selectableAlbumStyles(this.appStore.getCategory('album_style')));

  /**
   * The CMS store, created on first use and never in journal mode, which must not touch
   * the CMS (ruling P3). Created outside the reading reactive context (untracked), as a
   * signal store must not be built inside a computed.
   */
  protected readonly store = computed(() => this.journalMode() ? undefined : untracked(() => this.injector.get(SectionStore)));
  /** a download button's file, uploaded from the button editor (through the CMS store, which records it as a document) */
  protected readonly uploadButtonFile = (sectionKey: string | undefined) => this.store()?.uploadButtonFile(sectionKey) ?? Promise.resolve(undefined);
  private journalI18n: SectionI18n | undefined;
  /** the section texts: resolved here, as the store only carries its own small subset (SECTION_STORE_I18N_KEYS) */
  protected readonly i18n = computed<SectionI18n>(() => this.getJournalI18n());

  /**
   * Locations offered by the weather configuration. Subscribed for every CMS section rather
   * than only for weather sections: `FirestoreService` shares the query, so a second subscriber
   * costs nothing, and gating it on the section type would need the type before the form
   * exists. Never in journal mode, which reads nothing from Firestore.
   */
  private readonly locationService = inject(LocationService);
  private locations = toSignal(toObservable(this.journalMode).pipe(
    switchMap((journal) => (journal ? of([] as LocationModel[]) : this.locationService.list())),
  ), { initialValue: [] as LocationModel[] });
  /** the map editor: the club's location, the places a map starts at, its pins */
  protected readonly mapLocations = computed(() => this.locations());
  protected weatherLocations = computed(() =>
    this.locations().map((l) => ({ okey: l.okey, name: l.name })));
  /** Municipalities offered by the energy configuration: `city` locations only (spec 2026-11-04 §6.2). */
  protected energyLocations = computed(() => mergeEnergyOptions(
    this.locations().filter((l) => l.type === 'city').map((l) => ({ okey: l.okey, name: l.name })),
    // shared cities are not in list(): the ones already chosen, then the ones the editor searched for; both labelled by path
    this.energySelectedShared(),
    this.energySearchHits().map((h) => ({ okey: h.k, name: h.p })),
  ));
  protected readonly energySearchTerm = signal('');
  private readonly placeIndex = inject(PlaceIndexService);
  private readonly energySearchHits = toSignal(toObservable(this.energySearchTerm).pipe(
    switchMap((term) => from(this.placeIndex.search(term, 30))),
    map((hits) => hits.filter((h) => h.t === 'city').slice(0, 10)),
  ), { initialValue: [] });
  /** the chosen municipality and comparison keys that are shared places, read by key so that they keep their name */
  private readonly energySelectedShared = toSignal(toObservable(computed(() => {
    const f = this.formData() as { type?: string; properties?: { locationKey?: string; compareKeys?: string[] } } | undefined;
    if (this.journalMode() || f?.type !== 'energy') return '';
    return missingLocationKeys(this.locations(), [f.properties?.locationKey, ...(f.properties?.compareKeys ?? [])]).join('|');
  })).pipe(
    switchMap((keys) => from(this.chosenSharedOptions(keys ? keys.split('|') : []))),
  ), { initialValue: [] as { okey: string; name: string }[] });

  /** index entries labelled by path; keys the index does not cover (failed load) are read by key and labelled by name */
  private async chosenSharedOptions(keys: string[]): Promise<{ okey: string; name: string }[]> {
    const entries = await this.placeIndex.byKey(keys);
    const missing = missingIndexKeys(keys, entries);
    const read = missing.length ? await firstValueFrom(this.locationService.readMany(missing)) : [];
    return [...entries.map((e) => ({ okey: e.k, name: e.p })), ...read.map((l) => ({ okey: l.okey, name: l.name }))];
  }

  /**
   * Contracts a ContractDocument button may point at (spec 1.97). Only contract staff may list
   * them (rules), so anyone else gets [] and types the key; strictly confidential contracts are
   * left out because they can never share a file.
   */
  private readonly canListContracts = computed(() =>
    !this.journalMode() && this.section().type === 'button' && (hasRole('admin', this.currentUser()) || hasRole('treasurer', this.currentUser())));
  private readonly contractService = inject(ContractService);
  protected contracts = toSignal(toObservable(this.canListContracts).pipe(
    switchMap((ok) => (ok ? this.contractService.listStaff(false) : of([]))),
    map((list) => list.map((c) => ({ okey: c.okey, name: c.name || c.okey }))),
  ), { initialValue: [] as { okey: string; name: string }[] });

  /**
   * What a form section offers (spec 1.125 B): the forms with their implicit fields, the courses for «Feste Werte»
   * and (below) the forms' texts for the acceptance card. Forms and courses are loaded for a form section only; every other type gets [].
   * The course data-access is imported lazily: it drags the finance booking service and has no business in this chunk's
   * static graph (same reasoning as the calevent store, spec 1.132).
   */
  private readonly isFormSection = computed(() => !this.journalMode() && this.section().type === 'form');
  /** a button may open a form: its editor offers them by name */
  private readonly needsForms = computed(() => this.isFormSection() || this.isButtonEditor());
  private readonly formDefinitionService = inject(FormDefinitionService);
  private readonly courseService = lazyService(this.injector, () =>
    import('@okr/calendar-course-data-access').then(m => m.CourseService));
  protected forms = toSignal(toObservable(this.needsForms).pipe(
    switchMap((ok) => (ok ? this.formDefinitionService.list().pipe(catchError(() => of([]))) : of([]))),
    map((list): FormOption[] => list
      .filter((def) => !def.isArchived && !!def.formKey)
      .map((def) => ({
        formKey: def.formKey,
        okey: def.okey,
        name: def.name || def.formKey,
        implicitFields: (def.fields ?? []).flatMap((field) => (field.type === 'implicit' ? [field] : [])),
        choiceFields: (def.fields ?? []).flatMap((field): ChoiceFieldOption[] => {
          if (field.type === 'category' && field.display !== 'checkboxes') {
            const items = this.appStore.getCategory(field.categoryName)?.items ?? [];
            return [{ key: field.key, label: field.label, values: items.map((i) => i.name), labels: items.map((i) => i.name) }];
          }
          return [];
        }),
        showRemaining: def.showRemaining === true,
      }))),
  ), { initialValue: [] as FormOption[] });
  protected courses = toSignal(toObservable(this.isFormSection).pipe(
    switchMap((ok) => (ok ? from(this.courseService()).pipe(switchMap((service) => service.listAll()), catchError(() => of([]))) : of([]))),
    map((list): CourseOption[] => list
      .filter((course) => !course.isArchived)
      .map((course) => ({ okey: course.okey, name: course.name || course.okey }))
      .sort((a, b) => a.name.localeCompare(b.name))),
  ), { initialValue: [] as CourseOption[] });
  /**
   * A form section with places of its own (spec §11, «Per section») counts them in `formStats/<formOkey>__<sectionOkey>`:
   * that counter's id, '' for a page that inherits the form's limit or is not saved yet. The same rule as the server's
   * (`effectiveAcceptance`), so the card counts what `submitForm` counts.
   */
  private readonly pageStatsId = computed(() => {
    const data = this.formData();
    if (!this.isFormSection() || data?.type !== 'form' || !data.okey) return '';
    const props = (data as FormSection).properties;
    const formOkey = this.forms().find((f) => f.formKey === props?.formKey)?.okey;
    if (!formOkey || !(typeof props?.maxResponses === 'number' && props.maxResponses > 0)) return '';
    return effectiveAcceptance({ okey: formOkey }, props, data.okey).statsId;
  });
  /** «7 von 8 Antworten» next to the page's own limit; null hides it */
  protected readonly pageResponseCount = toSignal(toObservable(this.pageStatsId).pipe(
    switchMap((id) => (id
      ? this.formDefinitionService.readResponseCount(id).pipe(map((n): number | null => n), catchError(() => of(null)))
      : of(null))),
  ), { initialValue: null });
  /** form section: the responsibilities, so the chosen one shows by name rather than by its key */
  private readonly responsibilityService = inject(ResponsibilityService);
  protected responsibilities = toSignal(toObservable(this.isFormSection).pipe(
    switchMap((ok) => (ok ? this.responsibilityService.list('name').pipe(catchError(() => of([]))) : of([]))),
    map((list): ResponsibilityOption[] => list.map((r) => ({ okey: r.okey, name: r.name || r.okey }))),
  ), { initialValue: [] as ResponsibilityOption[] });

  /**
   * Opens the form builder on top of this modal. The builder lives in forms-feature and is loaded on
   * demand: its editor (drag and drop, previews) has no business in the section editor's chunk.
   */
  protected async openFormBuilder(formKey: string): Promise<void> {
    const [form] = await firstValueFrom(this.formDefinitionService.list().pipe(
      map((list) => list.filter((def) => def.formKey === formKey && !def.isArchived)),
      catchError(() => of([])),
    ));
    if (!form) return;
    const { FormBuilderEditor } = await import('@okr/forms-feature');
    const modal = await this.modalController.create({ component: FormBuilderEditor, cssClass: ['modal-wide', 'modal-fixed-height'], componentProps: { form } });
    await modal.present();
  }

  /** the forms' texts for the acceptance card; a field initializer, because translateAll calls toSignal (no reactive context) */
  protected readonly formI18n = this.i18nService.translateAll(FORM_I18N_KEYS) as FormI18n;

  // signals
  protected initialData = signal<SectionModel | undefined>(undefined);
  protected formDirty = linkedSignal(() => {
    const fd = this.formData();
    return fd ? !fd.okey || fd.okey.length === 0 : false;
  });
  // missing imageStyle fields get their defaults, else the suite reports them undefined and saving is blocked
  // an emergency button stored before ButtonAction.Emergency opens converted: the save banner shows, and one save patches it
  protected formData = linkedSignal(() => this.forEditor(this.opened()));
  /** contact section: the chosen organization and person, resolved live from the address book */
  private readonly contactDetailsService = inject(ContactDetailsService);
  protected readonly contactDetails = computed(() => {
    const section = this.formData();
    if (section?.type !== 'contact') return {};
    const config = (section as ContactSection).properties;
    return this.contactDetailsService.resolve(config?.orgKey, config?.personKey);
  });
  /** list section: the configured group's name, so the form shows it instead of the key */
  protected readonly listGroupName = computed(() => {
    const section = this.formData();
    return section?.type === 'list' ? this.appStore.getGroup((section as ListSection).properties?.groupKey ?? '')?.name ?? '' : '';
  });
  /** vector section: the chosen drawing's key ('' for any other type or none chosen) */
  private readonly vectorDrawingKey = computed(() => {
    const section = this.formData();
    return !this.journalMode() && section?.type === 'vector' ? (section as VectorSection).properties?.drawingKey ?? '' : '';
  });
  /**
   * vector section: name and view role of the chosen drawing, read by key (a denied read, e.g. a drawing the user may
   * not see, counts as not found — its name is never shown). Read through FirestoreService, not the drawing libs:
   * those load only with the picker.
   */
  protected readonly vectorDrawing = toSignal(toObservable(this.vectorDrawingKey).pipe(
    switchMap((key) => (key
      ? this.appStore.firestoreService.readModel<DrawingModel>(DrawingCollection, key).pipe(
        map((d): VectorDrawingInfo => (d && !d.isArchived
          ? { found: true, name: d.name, roleNeeded: d.roleNeeded ?? 'registered' }
          : { found: false, name: '', roleNeeded: '' })),
        catchError(() => of<VectorDrawingInfo>({ found: false, name: '', roleNeeded: '' })))
      : of(undefined))),
  ), { initialValue: undefined });
  protected formValid = signal(true);
  protected showForm = signal(true);

  // derived signals
  protected headerTitle = computed(() => {
    const i18n = this.i18n();
    if (this.isReadOnly()) return i18n.view();
    return this.section().okey ? i18n.edit() : i18n.create();
  });
  protected tenantId = computed(() => this.appStore.tenantId());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n().cancel(), save: this.i18n().save()} as ChangeConfirmationI18n));

  constructor() {
    effect(() => {
      this.initialData.set(this.opened());
    });
    effect(() => {
      const current = this.formData();
      const initial = this.initialData();
      if (initial && !deepEqual(current, initial)) {
        this.formDirty.set(true);
      } else {
        this.formDirty.set(false);
      }
    });
  }

  /** translateAll needs an injection context and must not run inside the computed that asks for it */
  private getJournalI18n(): SectionI18n {
    this.journalI18n ??= untracked(() => runInInjectionContext(this.injector, () => this.i18nService.translateAll(SECTION_I18N_KEYS)));
    return this.journalI18n;
  }

  /******************************* actions *************************************** */
  public async save(): Promise<void> {
    // the journal records only title, text, feedback and its own properties, and never a display url
    const edited = this.formData();
    const result = this.journalMode() && edited ? journalSectionResult(this.section(), edited) : edited;
    await dismissOverlay(this.modalController, result, 'confirm');
  }

  public async cancel(): Promise<void> {
    this.formData.set(this.forEditor(this.opened()));  // reset the form
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number): void {
    this.formData.update(vm => vm ? { ...vm, [fieldName]: fieldValue } : vm);
  }

  /**
   * A copy of the section as it is opened, with the default image style filled in. Not for the journal's article canvas, which works on the
   * stored section: the filled style would be a change there, and adding a photo would write it into an old article.
   */
  private opened(): SectionModel | undefined {
    const section = safeStructuredClone(this.section());
    return this.isJournalArticle() ? section : withImageStyleDefaults(section);
  }

  /** what the button editor edits: a former emergency button as one (`withLegacyEmergency`); any other section as it is */
  private forEditor<T extends SectionModel | undefined>(section: T): T {
    return section && this.isButtonEditor() ? withLegacyEmergency(section as ButtonSection) as T : section;
  }

  /**
   * vector section: picks a drawing or creates one (spec 1.239 §8.1). A new drawing takes over the section's
   * `roleNeeded` and `editRoleNeeded`. The picker lives in the drawing feature and is loaded on demand: the drawing
   * libs have no business in the section editor's chunk.
   */
  protected async pickDrawing(): Promise<void> {
    const section = this.formData();
    if (this.isReadOnly() || section?.type !== 'vector') return;
    const { openDrawingPicker } = await import('@okr/instruments-vectordraw-feature');
    const picked = await openDrawingPicker(this.modalController, { roleNeeded: section.roleNeeded, editRoleNeeded: effectiveEditRole(section) });
    if (!picked) return;
    this.formData.update((vm) => vm?.type === 'vector'
      ? { ...vm, properties: { ...(vm as VectorSection).properties, drawingKey: picked.drawingKey } } as VectorSection
      : vm);
  }

  protected onFormDataChange(formData: SectionModel): void {
    this.formData.set(formData);
  }
}
