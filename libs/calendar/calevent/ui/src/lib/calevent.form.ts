import { Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonList, IonNote, IonRow } from '@ionic/angular';

import { ChFutureDate, LowercaseWordMask } from '@okr/shared-config';
import { DEFAULT_CALENDARS, DEFAULT_CALEVENT_TYPE, DEFAULT_DATE, DEFAULT_LABEL, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PERIODICITY, DEFAULT_TAGS, DEFAULT_TIME, DEFAULT_URL, MAX_DATES_PER_SERIES, NAME_LENGTH, DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { AvatarInfo, CalEventModel, CategoryListModel, COMMENT_NOTIFY_VALUES, LocationModel, RoleName, UserModel } from '@okr/shared-models';
import { AddChip, CategorySelect, Checkbox, CheckboxI18n, Chips, DateInput, DateInputI18n, ErrorNote, TextareaInput, TextareaInputI18n, NumberInput, NumberInputI18n, StringList, StringSelect, StringSelectI18n, TextInput, TextInputI18n, TimeInput, TimeInputI18n, UrlInput, UrlInputI18n } from '@okr/shared-ui';
import { MODEL_SELECTOR, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, convertDateFormatToString, DateFormat, fill, freeTextLocationAvatar, getEventLocationName, hasRole, locationToAvatar } from '@okr/shared-util-core';
import { SvgIconPipe } from '@okr/shared-pipes';

import { Avatars } from '@okr/avatar-ui';
import { CaleventI18n, calEventValidations, formatDurationLabel, getWeekdayIndex, isPersonalCalevent, isPublicCalendar, isTripCalevent, ORGANISER_REMINDER_DEFAULT_DAYS, previewSeries, setPublicCalendar } from '@okr/calendar-calevent-util';

const MAX_LOCATION_SUGGESTIONS = 8;
/** the periodicity a freshly switched-on series starts with; the user picks another one right below */
const DEFAULT_RECURRING_PERIODICITY = 'weekly';

@Component({
  selector: 'okr-calevent-form',
  standalone: true,
  imports: [
    CategorySelect, Chips, TextareaInput, DateInput, TimeInput, NumberInput,
    TextInput, ErrorNote, StringList, StringSelect, Avatars, Checkbox, UrlInput, AddChip,
    SvgIconPipe,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonList, IonItem, IonLabel, IonNote, IonIcon
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    ion-note.poll-series { display: block; padding: 0 16px 8px; font-size: 12px; }
    /* the weekday of the chosen start date, right under the field */
    ion-note.weekday { display: block; padding: 0 16px 8px; font-size: 12px; }
    /* the section heading of a card ('Was', 'Wann', ...) — a label, not a field */
    .section-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px 0; }
    .section-row ion-icon { font-size: 16px; color: var(--ion-color-medium, #6d7683); }
    /* a block that only appears on request keeps a tinted ground, so it reads as revealed.
       --ion-item-background cascades into the field primitives, whose ion-items would
       otherwise paint white rectangles on top of that ground. */
    .revealed {
      background: var(--ion-color-light, #f6f8fa);
      --ion-item-background: transparent;
    }
    /* the plain-text result of the series settings */
    .series-preview {
      display: block;
      margin: 0 8px 8px;
      padding: 8px 12px;
      border-radius: 4px;
      background: rgba(var(--ion-color-success-rgb), 0.14);
      color: var(--ion-color-success-shade);
      font-size: 13px;
      line-height: 1.45;
    }
    /* an empty or oversized range is not a result to celebrate */
    .series-preview.invalid {
      background: rgba(var(--ion-color-warning-rgb), 0.18);
      color: var(--ion-color-warning-shade);
    }
    ion-label.section {
      display: block;
      padding: 0;
      font-size: 12px;
      font-weight: 500;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: var(--ion-color-medium, #6d7683);
    }
  `],
  template: `
  @if (showForm()) {
  <form novalidate>

    <!-- WAS: the two fields that identify the event. Everything a plain organiser needs is on
         screen; the toolbar toggle (showAdvanced) only ever ADDS organisational fields. -->
    <ion-card>
      <ion-card-content class="ion-no-padding">
        <ion-grid>
          <ion-row>
            <ion-col size="12">
              <div class="section-row">
                <ion-icon src="{{ 'info-circle' | svgIcon }}" />
                <ion-label class="section">{{ i18n().form_section_what() }}</ion-label>
              </div>
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col size="12">
              <okr-cat-select [category]="types()!" [selectedItemName]="type()" (selectedItemNameChange)="onFieldChange('type', $event)" [withAll]="false" [fieldStyle]="true" [label]="i18n().type_label()" [readOnly]="isReadOnly()" />
              <okr-error-note [errors]="typeErrors()" />
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col size="12">
              <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [autofocus]="true" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
              <okr-error-note [errors]="nameErrors()" />
            </ion-col>
          </ion-row>
          @if((hasRole('admin') && !isPersonal()) || isTrip()) {
            <ion-row>
              <ion-col size="12">
                <!-- the description is part of what the event IS: same card, no card of its own -->
                <okr-textarea-input [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)" [rows]="3" [maxLength]="descriptionLength" [clearable]="true" [copyable]="true" [readOnly]="isReadOnly()" />
              </ion-col>
            </ion-row>
          }
        </ion-grid>
      </ion-card-content>
    </ion-card>

    <!-- WANN: date/time first, then the two switches. The series configuration (periodicity +
         repeatUntilDate) stays out of the way until 'Wiederholt sich' asks for it. -->
    <ion-card>
      <ion-card-content class="ion-no-padding">
        <ion-grid>
          <ion-row>
            <ion-col size="12">
              <div class="section-row">
                <ion-icon src="{{ 'calendar' | svgIcon }}" />
                <ion-label class="section">{{ i18n().form_section_when() }}</ion-label>
              </div>
            </ion-col>
          </ion-row>
          @if(!fullDay()) {
            <ion-row>
              <ion-col size="12" size-md="6" size-lg="4">
                <okr-date-input [i18n]="startDateI18n()" [storeDate]="startDate()" (storeDateChange)="onFieldChange('startDate', $event)" [locale]="locale()" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="startDateErrors()" />
                @if (startWeekday()) { <ion-note class="weekday">{{ startWeekday() }}</ion-note> }
              </ion-col>
              <ion-col size="12" size-md="6" size-lg="4">
                <okr-time-input [i18n]="startTimeI18n()" [value]="startTime()" (valueChange)="onFieldChange('startTime', $event)" [locale]="locale()" [readOnly]="isReadOnly()" />
              </ion-col>
              <ion-col size="12" size-md="6" size-lg="4">
                <!-- the field keeps the duration in minutes; the helper spells it out ('1 h 30 min') -->
                <okr-number-input [i18n]="durationMinutesI18n()" [value]="durationMinutes()" (valueChange)="onFieldChange('durationMinutes', $event)" [showHelper]="true" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="durationMinutesErrors()" />
              </ion-col>
            </ion-row>
          } @else {
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="startDateI18n()" [storeDate]="startDate()" (storeDateChange)="onFieldChange('startDate', $event)" [locale]="locale()" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="startDateErrors()" />
                @if (startWeekday()) { <ion-note class="weekday">{{ startWeekday() }}</ion-note> }
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-date-input [i18n]="endDateI18n()" [storeDate]="endDate()" (storeDateChange)="onFieldChange('endDate', $event)" [locale]="locale()" [readOnly]="isReadOnly()" />
              </ion-col>
            </ion-row>
          }
          <!-- personal events support a reduced feature set: no fullDay, no series, no location, no url -->
          @if(!isPersonal()) {
            <ion-row>
              <ion-col size="12">
                <okr-checkbox [i18n]="fullDayI18n()" [checked]="fullDay()" (checkedChange)="onFullDayChange($event)" [toggle]="true" iconName="calendar" labelPlacement="start" justify="space-between" [readOnly]="isReadOnly()" />
              </ion-col>
            </ion-row>
            <ion-row>
              <ion-col size="12">
                <okr-checkbox [i18n]="recurringI18n()" [checked]="isRecurring()" (checkedChange)="onRecurringChange($event)" [toggle]="true" iconName="repeat" labelPlacement="start" justify="space-between" [readOnly]="isReadOnly() || isPollSeries()" />
                @if (isPollSeries()) { <ion-note class="poll-series">{{ i18n().poll_series_helper() }}</ion-note> }
              </ion-col>
            </ion-row>
            @if(isRecurring()) {
              <ion-row class="revealed">
                <ion-col size="12" size-md="6">
                  <okr-cat-select [category]="periodicities()!" [selectedItemName]="periodicity()" (selectedItemNameChange)="onFieldChange('periodicity', $event)" [readOnly]="isReadOnly() || isPollSeries()" [withAll]="false" [fieldStyle]="true" [label]="i18n().periodicity_label()" />
                  <okr-error-note [errors]="periodicityErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="repeatUntilDateI18n()" [storeDate]="repeatUntilDate()" (storeDateChange)="onFieldChange('repeatUntilDate', $event)" [locale]="locale()" [mask]="chFutureDate" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="repeatUntilDateErrors()" />
                </ion-col>
                @if(seriesPreview().length > 0) {
                  <ion-col size="12">
                    <span class="series-preview" [class.invalid]="seriesPreviewInvalid()">{{ seriesPreview() }}</span>
                  </ion-col>
                }
              </ion-row>
            }
          }
        </ion-grid>
      </ion-card-content>
    </ion-card>

    <!-- WO: location stays gated on the editor roles and is unavailable on a personal event
         (no calendar to place it in), except on a trip event (type 'travel', spec 1.162), which
         always shows it, personal or not; the link pair is always offered, personal events included,
         and only earns its rows once a url is set or the advanced toggle is on. -->
    @if((!isPersonal() && canExpert()) || isPersonal() || isTrip()) {
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              <ion-col size="12">
              <div class="section-row">
                <ion-icon src="{{ 'location' | svgIcon }}" />
                <ion-label class="section">{{ i18n().form_section_where() }}</ion-label>
              </div>
            </ion-col>
            </ion-row>
            @if((canExpert() && !isPersonal()) || isTrip()) {
              <ion-row>
                <ion-col size="12">
                  <!-- typing filters the known locations; picking one stores its avatar,
                       otherwise the typed text is kept as a free-text location -->
                  <okr-text-input [i18n]="locationKeyI18n()" [value]="locationLabel()" (valueChange)="onLocationInput($event)" [readOnly]="isReadOnly()" />
                  @if(locationSuggestions().length > 0) {
                    <ion-list lines="inset">
                      @for(loc of locationSuggestions(); track loc.okey) {
                        <ion-item button (click)="selectLocation(loc)">
                          <ion-label>{{ loc.name }}</ion-label>
                        </ion-item>
                      }
                    </ion-list>
                  }
                </ion-col>
              </ion-row>
            }
            <!-- an existing link always shows; an empty one costs a chip instead of two empty fields -->
            @if(showLinkFields()) {
              <ion-row class="revealed">
                <ion-col size="12" size-md="6">
                  <okr-url [i18n]="urlI18n()" [value]="url()" (valueChange)="onFieldChange('url', $event)" [readOnly]="isReadOnly()" [openable]="true" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="urlLabelI18n()" [value]="urlLabel()" (valueChange)="onFieldChange('urlLabel', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12">
                  <okr-add-chip [label]="i18n().form_link_remove()" iconName="cancel" [readOnly]="isReadOnly()" (addClicked)="removeLink()" />
                </ion-col>
              </ion-row>
            } @else {
              <ion-row>
                <ion-col size="12">
                  <okr-add-chip [label]="i18n().form_link_add()" iconName="link" [readOnly]="isReadOnly()" (addClicked)="addLink()" />
                </ion-col>
              </ion-row>
            }
          </ion-grid>
        </ion-card-content>
      </ion-card>
    }

    <!-- WER -->
    @if(currentUser(); as currentUser) {
      <!-- the organiser is the creator; only eventAdmin/privileged (and never on a personal event) may change it -->
      <okr-avatars name="responsiblePersons"
        [avatars]="responsiblePersons()" (avatarsChange)="onFieldChange('responsiblePersons', $event)"
        (selectClicked)="selectPerson()"
        [currentUser]="currentUser"
        [readOnly]="isReadOnly() || isPersonal() || !canExpert()"
        [title]="i18n().form_section_who()"
        [sectionStyle]="true"
        titleIcon="people"
        [addLabel]="i18n().form_person_add()"
        [description]="i18n().responsible_description()"
      />
      <!-- spec 1.226: same gate as the organiser picker above; a personal event has no organiser features -->
      @if(!isPersonal()) {
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              @if(isRecurring() || seriesId()) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox [i18n]="showOrganiserOnSeriesI18n()" [checked]="showOrganiserOnSeries()" (checkedChange)="onFieldChange('showOrganiserOnSeries', $event)" [toggle]="true" iconName="people" labelPlacement="start" justify="space-between" [showHelper]="true" [readOnly]="organiserReadOnly()" />
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12" [attr.size-md]="organiserReminderOn() ? 6 : 12">
                  <okr-checkbox [i18n]="organiserReminderI18n()" [checked]="organiserReminderOn()" (checkedChange)="onOrganiserReminderToggle($event)" [toggle]="true" iconName="alarm" labelPlacement="start" justify="space-between" [showHelper]="true" [readOnly]="organiserReadOnly()" />
                </ion-col>
                @if(organiserReminderOn()) {
                  <ion-col size="12" size-md="6">
                    <okr-number-input [i18n]="organiserReminderDaysI18n()" [value]="organiserReminderDays()" (valueChange)="onFieldChange('organiserReminderDays', $event)" [showHelper]="true" [readOnly]="organiserReadOnly()" />
                    <okr-error-note [errors]="organiserReminderDaysErrors()" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      }
    }

    <!-- ANMELDUNG: jeder Anlass hat eine Teilnehmerliste, die begrenzt werden kann. Der Schalter
         offen/geschlossen ist 2026-09 entfallen — wer den Anlass sieht, entscheidet der Kalender.
         Ein persoenlicher Anlass hat keine Anmeldung, wohl aber Einladungen: der Schalter fuer die
         Benachrichtigung gilt deshalb fuer beide. -->
    <ion-card>
      <ion-card-content class="ion-no-padding">
        <ion-grid>
          @if(!isPersonal()) {
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-number-input [i18n]="maxAttendeesI18n()" [value]="maxAttendees()" (valueChange)="onFieldChange('maxAttendees', $event)" [showHelper]="true" [readOnly]="isReadOnly()" />
                <okr-error-note [errors]="maxAttendeesErrors()" />
              </ion-col>
            </ion-row>
          }
          @if(!isPersonal()) {
            <ion-row>
              <ion-col size="12">
                <!-- spec 1.165 EV5: the website shows the events of the public calendar -->
                <okr-checkbox [i18n]="onWebsiteI18n()" [checked]="onWebsite()" (checkedChange)="onWebsiteChange($event)" [toggle]="true" iconName="globe" labelPlacement="start" justify="space-between" [showHelper]="true" [readOnly]="isReadOnly()" />
              </ion-col>
            </ion-row>
          }
          @if (videoEnabled()) {
            <ion-row>
              <ion-col size="12">
                <!-- spec 1.184: members of the event can join by video from 15 minutes before the start -->
                <okr-checkbox [i18n]="isOnlineMeetingI18n()" [checked]="isOnlineMeeting()" (checkedChange)="onFieldChange('isOnlineMeeting', $event)" [toggle]="true" iconName="video" labelPlacement="start" justify="space-between" [showHelper]="true" [readOnly]="isReadOnly()" />
              </ion-col>
            </ion-row>
          }
          <ion-row>
            <ion-col size="12">
              <okr-checkbox [i18n]="notifyOnAnswerI18n()" [checked]="notifyOnAnswer()" (checkedChange)="onFieldChange('notifyOnAnswer', $event)" [toggle]="true" iconName="email" labelPlacement="start" justify="space-between" [showHelper]="true" [readOnly]="isReadOnly()" />
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col size="12">
              <okr-string-select [i18n]="commentNotifyI18n()" [stringList]="commentNotifyValues" [labels]="commentNotifyLabels()"
                [selectedString]="commentNotify()" (selectedStringChange)="onFieldChange('commentNotify', $event)" [readOnly]="isReadOnly()" />
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>

    <!---------------------------------------------------
      ORGANISATION: calendars and tags are internal organisation data — behind the toolbar toggle
      --------------------------------------------------->
    @if(expertMode() && !isPersonal()) {
    <okr-strings
      [strings]="calendars()"
      (stringsChange)="onFieldChange('calendars', $event)"
      [mask]="calendarMask"
      [maxLength]="nameLength"
      [readOnly]="isReadOnly()"
      inputStyle="select" (selectClicked)="calendarSelectClicked.emit()"
      [title]="i18n().calendar_title()"
      [add]="i18n().calendar_add()"
      [selectLabel]="i18n().calendar_select()"
    />
    }

    @if(expertMode() && !isPersonal()) {
      <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
      <okr-error-note [errors]="tagsErrors()" />
    }

    <!-- the technical keys: last, and only with the advanced toggle on -->
    @if(expertMode()) {
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="seriesIdI18n()" [value]="seriesId()" [readOnly]="true" [copyable]="true" />
              </ion-col>
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>
    }

    <!-- Catch-all. A field this form does not render (or that a plain registered user cannot see)
         can still fail validation, and the only symptom is the missing change-confirmation bar.
         Surfacing it here turns a silent dead end into a readable message. -->
    <okr-error-note [errors]="unrenderedErrors()" />
  </form>
  }
`
})
export class CalEventForm {
  private readonly modelSelectService = inject(MODEL_SELECTOR);

  // inputs
  public readonly i18n = input.required<CaleventI18n>();
  public formData = model.required<CalEventModel>();
  public readonly currentUser = input.required<UserModel>();
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  /** two-way with the parent modal: the toolbar toggle that reveals the organisational fields */
  public readonly showAdvanced = model(false);
  public readonly allTags = input.required<string>();
  public readonly tenantId = input.required<string>();
  public readonly types = input.required<CategoryListModel>();
  public readonly periodicities = input.required<CategoryListModel>();
  public readonly locale = input.required<string>();
  /** known locations of the tenant, offered as suggestions for the location field */
  public readonly locations = input<LocationModel[]>([]);
  /** spec 1.184: the tenant has the video block → the «Online-Sitzung» toggle is offered */
  public readonly videoEnabled = input(false);
  public readonly readOnly = input(true);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

 // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();
  public calendarSelectClicked = output<void>();

  constructor() { effect(() => this.valid.emit(this.caleventForm().valid())); }

  // The suite needs tenantId and tags, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: CalEventModel) =>
    calEventValidations(model, this.tenantId(), this.allTags());
  protected readonly caleventForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));

  // per-field errors for the notes under each field (and the catch-all)
  private readonly validationResult = vestErrors(this.caleventForm);
  protected periodicityErrors = computed(() => this.validationResult().getErrors('periodicity'));
  protected startDateErrors = computed(() => this.validationResult().getErrors('startDate'));
  protected typeErrors = computed(() => this.validationResult().getErrors('type'));
  protected durationMinutesErrors = computed(() => this.validationResult().getErrors('durationMinutes'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected repeatUntilDateErrors = computed(() => this.validationResult().getErrors('repeatUntilDate'));
  // stringArrayValidations files a bad tag under 'tags[0]', not 'tags' — collect both
  protected tagsErrors = computed(() => this.errorsFor('tags'));
  protected maxAttendeesErrors = computed(() => this.validationResult().getErrors('maxAttendees'));
  protected organiserReminderDaysErrors = computed(() => this.validationResult().getErrors('organiserReminderDays'));
  /**
   * The fields that currently show their own okr-error-note. Computed, not a constant: whether
   * location/tags are on screen depends on expertMode, so a registered user's hidden tag error
   * must still reach the catch-all note.
   */
  private readonly fieldsWithOwnErrorNote = computed(() => {
    const fields = ['name'];
    if (!this.isPersonal() && this.isRecurring()) fields.push('repeatUntilDate');
    if (this.expertMode() && !this.isPersonal()) fields.push('tags');
    if (!this.isPersonal()) fields.push('maxAttendees');
    if (!this.isPersonal() && this.organiserReminderOn()) fields.push('organiserReminderDays');
    return fields;
  });
  protected unrenderedErrors = computed(() => {
    const shown = this.fieldsWithOwnErrorNote();
    const all = this.validationResult().getErrors() as Record<string, string[]>;
    return Object.entries(all)
      .filter(([field]) => !shown.some(f => this.matchesField(field, f)))
      .flatMap(([, errors]) => errors);
  });

  /** Vest indexes array-item failures as 'tags[0]'; treat those as belonging to 'tags'. */
  private matchesField(errorField: string, field: string): boolean {
    return errorField === field || errorField.startsWith(`${field}[`);
  }

  private errorsFor(field: string): string[] {
    const all = this.validationResult().getErrors() as Record<string, string[]>;
    return Object.entries(all)
      .filter(([errorField]) => this.matchesField(errorField, field))
      .flatMap(([, errors]) => errors);
  }

  // fields
  protected okey = computed(() => this.formData().okey ?? '');
  protected seriesId = computed(() => this.formData().seriesId ?? '');
  protected type = computed(() => this.formData().type ?? DEFAULT_CALEVENT_TYPE);
  protected name = computed(() => this.formData().name ?? DEFAULT_NAME);
  protected fullDay = computed(() => this.formData().fullDay ?? false);
  // ?? 0: every event written before maxAttendees existed reads back undefined
  protected maxAttendees = computed(() => this.formData().maxAttendees ?? 0);
  protected startDate = computed(() => this.formData().startDate ?? DEFAULT_DATE);
  protected startTime = computed(() => this.formData().startTime ?? DEFAULT_TIME);
  protected endDate = computed(() => this.formData().endDate ?? this.startDate());
  protected durationMinutes = computed(() => this.formData().durationMinutes);
  protected periodicity = computed(() => this.formData().periodicity ?? DEFAULT_PERIODICITY);
  protected isRecurring = computed(() => !!this.periodicity() && this.periodicity() !== DEFAULT_PERIODICITY);
  /**
   * A poll-born series: the organizer confirmed several dates of a Terminumfrage. Those dates are
   * irregular, so no periodicity describes them — turning it into a rule-based series would let
   * planSeriesReconcile archive every sibling date as surplus. The field is locked here; the Vest
   * suite (caleventPollSeriesPeriodicityLocked) and the store are the backstops.
   */
  /**
   * Spells out what the current series settings produce ('Ergibt 11 Termine, der letzte am
   * 26.06.2026.'). Without it the number of dates only surfaces when the Vest suite rejects a
   * series of more than MAX_DATES_PER_SERIES.
   */
  protected seriesPreview = computed(() => {
    if (!this.isRecurring()) return '';
    const until = this.repeatUntilDate();
    if (this.startDate().length !== 8 || until.length !== 8) return '';
    const preview = previewSeries(this.startDate(), until, this.periodicity());
    if (preview.isEmpty) return this.i18n().series_preview_empty();
    if (preview.exceedsMax) return fill(this.i18n().series_preview_max(), { count: preview.count, max: MAX_DATES_PER_SERIES });
    return fill(this.i18n().series_preview(), {
      count: preview.count,
      first: this.withWeekday(preview.firstDate),
      last: this.withWeekday(preview.lastDate),
    });
  });
  /** The preview is a warning as soon as the range is unusable — green would read as 'fine'. */
  protected seriesPreviewInvalid = computed(() => {
    if (!this.isRecurring()) return false;
    const until = this.repeatUntilDate();
    if (this.startDate().length !== 8 || until.length !== 8) return false;
    const preview = previewSeries(this.startDate(), until, this.periodicity());
    return preview.isEmpty || preview.exceedsMax;
  });

  /**
   * 'Di 16.06.2026'. The weekday is the point: a series named '4X-Dienstag' whose first occurrence
   * fell on a Saturday was created on 2026-06-10 and nothing on screen contradicted it.
   */
  protected withWeekday(storeDate: string): string {
    const date = convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.ViewDate, false);
    const weekday = this.weekdayLabel(storeDate);
    return weekday ? `${weekday} ${date}` : date;
  }

  /** The localised weekday abbreviation of a StoreDate, '' when the date is not usable yet. */
  protected weekdayLabel(storeDate: string): string {
    const i18n = this.i18n();
    switch (getWeekdayIndex(storeDate)) {
      case 1: return i18n.weekday_1();
      case 2: return i18n.weekday_2();
      case 3: return i18n.weekday_3();
      case 4: return i18n.weekday_4();
      case 5: return i18n.weekday_5();
      case 6: return i18n.weekday_6();
      case 7: return i18n.weekday_7();
      default: return '';
    }
  }

  /** Shown right under the start-date field, for single events as well as series. */
  protected startWeekday = computed(() => this.weekdayLabel(this.startDate()));
  protected isPollSeries = computed(() => this.formData().pollMultiSelect === true);
  protected notifyOnAnswer = computed(() => this.formData().notifyOnAnswer ?? false);
  protected isOnlineMeeting = computed(() => this.formData().isOnlineMeeting ?? false);
  // spec 1.226 — legacy events lack the organiser fields: ?? false / ?? 0
  protected showOrganiserOnSeries = computed(() => this.formData().showOrganiserOnSeries ?? false);
  protected organiserReminderDays = computed(() => this.formData().organiserReminderDays ?? 0);
  protected organiserReminderOn = computed(() => this.organiserReminderDays() > 0);
  protected onWebsite = computed(() => isPublicCalendar(this.formData().calendars));
  /** spec 1.147 — legacy events lack the field, which reads as 'default' («Automatisch») */
  protected commentNotify = computed(() => this.formData().commentNotify ?? 'default');
  protected readonly commentNotifyValues: string[] = COMMENT_NOTIFY_VALUES;
  protected readonly commentNotifyLabels = computed(() => [
    this.i18n().commentNotify_default(), this.i18n().commentNotify_all(),
    this.i18n().commentNotify_organisers(), this.i18n().commentNotify_none(),
  ]);
  protected repeatUntilDate = computed(() => this.formData().repeatUntilDate ?? DEFAULT_DATE);
  protected url = computed(() => this.formData().url ?? DEFAULT_URL);
  protected urlLabel = computed(() => this.formData().urlLabel ?? DEFAULT_LABEL);
  protected locationLabel = computed(() => getEventLocationName(this.formData()));
  /** the url/urlLabel pair is revealed by the add-chip; a link that is already set shows anyway */
  private linkRequested = signal(false);
  protected showLinkFields = computed(() => this.linkRequested() || this.url().length > 0);
  private locationSuggestOpen = signal(false);
  protected locationSuggestions = computed(() => {
    if (!this.locationSuggestOpen()) return [];
    const term = this.locationLabel().trim().toLowerCase();
    if (term.length === 0) return [];
    return this.locations().filter(loc => loc.name.toLowerCase().includes(term)).slice(0, MAX_LOCATION_SUGGESTIONS);
  });
  protected tags = computed(() => this.formData().tags ?? DEFAULT_TAGS);
  protected description = computed(() => this.formData().description ?? DEFAULT_NOTES);
  protected calendars = computed(() => this.formData().calendars ?? DEFAULT_CALENDARS);
  protected responsiblePersons = computed(() => {
  const raw = this.formData().responsiblePersons ?? [];
  return raw.map(p => ({
    key: p.key ?? '',
    label: p.label ?? p.name1 ?? '',
    modelType: p.modelType ?? 'person',
    name1: p.name1 ?? '',
    name2: p.name2 ?? ''
  } as AvatarInfo));
});
  // same rule as CaleventList.canChange(): whoever may edit an event may also see its
  // location, calendars and tags — gating these on 'admin' hid them from eventAdmin/privileged editors.
  // canExpert is the ROLE gate (who is offered the advanced fields at all), expertMode adds the
  // toolbar toggle on top (whether they are currently shown). Location and the organiser stay on
  // canExpert: they are part of the event itself, not organisational extras.
  protected canExpert = computed(() => this.hasRole('eventAdmin') || this.hasRole('privileged'));
  protected expertMode = computed(() => this.canExpert() && this.showAdvanced());
  /** spec 1.226: the organiser options follow the organiser picker's gate */
  protected organiserReadOnly = computed(() => this.isReadOnly() || this.isPersonal() || !this.canExpert());
  /** A personal event (no calendar) supports a reduced feature set — see isPersonalCalevent(). */
  protected isPersonal = computed(() => isPersonalCalevent(this.formData()));
  /** A trip saved from the timetable keeps its legs (description) and destination (locations[0]) editable, whoever edits and whether personal or not. */
  protected isTrip = computed(() => isTripCalevent(this.formData()));

  // passing constants to template
  protected chFutureDate = ChFutureDate;
  protected calendarMask = LowercaseWordMask;
  protected nameLength = NAME_LENGTH;
  protected readonly descriptionLength = DESCRIPTION_LENGTH;

  protected okeyI18n = computed(() => ({
    name: 'okey',
    label: this.i18n().okey_label(),
    placeholder: this.i18n().okey_placeholder(),
    helper: this.i18n().okey_helper()
  } as TextInputI18n));

  protected seriesIdI18n = computed(() => ({
    name: 'seriesId',
    label: this.i18n().seriesId_label(),
    placeholder: this.i18n().seriesId_placeholder(),
    helper: this.i18n().seriesId_helper()
  } as TextInputI18n));

  protected nameI18n = computed(() => ({
    name: 'name',
    label: this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper: this.i18n().name_helper()
  } as TextInputI18n));

  protected urlI18n = computed(() => ({
    name: 'url',
    label: this.i18n().url(),
    placeholder: this.i18n().url_placeholder(),
    helper: ''   // UrlInput renders any non-empty helper; the form shows no helper texts
  } as UrlInputI18n));

  protected urlLabelI18n = computed(() => ({
    name: 'urlLabel',
    label: this.i18n().urlLabel_label(),
    placeholder: this.i18n().urlLabel_placeholder(),
    helper: this.i18n().urlLabel_helper()
  } as TextInputI18n));

  protected locationKeyI18n = computed(() => ({
    name: 'location',
    label: this.i18n().locationKey_label(),
    placeholder: this.i18n().locationKey_placeholder(),
    helper: this.i18n().locationKey_helper()
  } as TextInputI18n));

  /** the helper shows the entered minutes as a readable duration ('90' -> '1 h 30 min') */
  protected durationMinutesI18n = computed(() => ({
    name: 'durationMinutes',
    label: this.i18n().durationMinutes(),
    placeholder: this.i18n().durationMinutes_placeholder(),
    helper: formatDurationLabel(this.durationMinutes()) || this.i18n().durationMinutes_helper()
  } as NumberInputI18n));

  protected descriptionI18n = computed(() => ({
    name: 'description', label: this.i18n().description(), placeholder: this.i18n().description_placeholder()
  } as TextareaInputI18n));

  protected startDateI18n = computed(() => ({
    name: 'startDate',
    label: this.i18n().date_start(),
    placeholder: this.i18n().date_start_placeholder(),
    helper: this.i18n().date_start_helper()
  } as DateInputI18n));

  protected endDateI18n = computed(() => ({
    name: 'endDate',
    label: this.i18n().date_end(),
    placeholder: this.i18n().date_end_placeholder(),
    helper: this.i18n().date_end_helper()
  } as DateInputI18n));

  protected repeatUntilDateI18n = computed(() => ({
    name: 'repeatUntilDate',
    label: this.i18n().date_repeatUntil_label(),
    placeholder: this.i18n().date_repeatUntil_placeholder(),
    helper: this.i18n().date_repeatUntil_helper()
  } as DateInputI18n));

  protected startTimeI18n = computed(() => ({
    name: 'startTime',
    label: this.i18n().startTime_label(),
    placeholder: this.i18n().startTime_placeholder(),
  } as TimeInputI18n));

  protected fullDayI18n = computed(() => ({
    name: 'fullDay',
    label: this.i18n().fullDay_label(),
    helper: this.i18n().fullDay_helper(),
  } as CheckboxI18n));

  protected recurringI18n = computed(() => ({
    name: 'isRecurring',
    label: this.i18n().recurring_label(),
    helper: this.i18n().recurring_helper(),
  } as CheckboxI18n));

  protected commentNotifyI18n = computed(() => ({
    name: 'commentNotify',
    label: this.i18n().commentNotify_label(),
    helper: this.i18n().commentNotify_helper(),
  } as StringSelectI18n));
  protected onWebsiteI18n = computed(() => ({
    name: 'onWebsite',
    label: this.i18n().onWebsite_label(),
    helper: this.i18n().onWebsite_helper(),
  } as CheckboxI18n));
  protected isOnlineMeetingI18n = computed(() => ({
    name: 'isOnlineMeeting',
    label: this.i18n().isOnlineMeeting_label(),
    helper: this.i18n().isOnlineMeeting_helper(),
  } as CheckboxI18n));
  protected notifyOnAnswerI18n = computed(() => ({
    name: 'notifyOnAnswer',
    label: this.i18n().notifyOnAnswer_label(),
    helper: this.i18n().notifyOnAnswer_helper(),
  } as CheckboxI18n));


  protected maxAttendeesI18n = computed(() => ({
    name: 'maxAttendees',
    label: this.i18n().maxAttendees(),
    placeholder: this.i18n().maxAttendees_placeholder(),
    helper: this.i18n().maxAttendees_helper(),
  } as NumberInputI18n));

  protected showOrganiserOnSeriesI18n = computed(() => ({
    name: 'showOrganiserOnSeries',
    label: this.i18n().organiser_showOnSeries_label(),
    helper: this.i18n().organiser_showOnSeries_helper(),
  } as CheckboxI18n));
  protected organiserReminderI18n = computed(() => ({
    name: 'organiserReminder',
    label: this.i18n().organiser_reminder_label(),
    helper: this.i18n().organiser_reminder_helper(),
  } as CheckboxI18n));
  protected organiserReminderDaysI18n = computed(() => ({
    name: 'organiserReminderDays',
    label: this.i18n().organiser_reminderDays_label(),
    placeholder: this.i18n().organiser_reminderDays_placeholder(),
    helper: this.i18n().organiser_reminderDays_helper(),
  } as NumberInputI18n));

  /** On: the default lead time; off: 0, which is «no reminder». */
  protected onOrganiserReminderToggle(on: boolean): void {
    this.onFieldChange('organiserReminderDays', on ? ORGANISER_REMINDER_DEFAULT_DAYS : 0);
  }

  /******************************* actions *************************************** */
  public async selectPerson(): Promise<void> {
    const avatar = await this.modelSelectService.selectPersonAvatar('', DEFAULT_LABEL);
    if (avatar) {
        // a new array: responsiblePersons() is a computed mirror of formData and must not be mutated
        this.onFieldChange('responsiblePersons', [...this.responsiblePersons(), avatar]);
    }
  }

  protected onFullDayChange(isFullDay: boolean): void {
    if (isFullDay) {
      this.formData.update(vm => ({
        ...vm,
        fullDay: true,
        durationMinutes: 1440,
        startTime: ''
      }));
    } else {
      this.formData.update(vm => ({
        ...vm,
        fullDay: false,
        endDate: vm.startDate
      }));
    }
    this.dirty.emit(true);
  }

  /** the add-chip: reveal the url/urlLabel pair without writing anything to the model yet */
  protected addLink(): void {
    this.linkRequested.set(true);
  }

  /** the remove-chip: clear both link fields and fold the block back into the chip */
  protected removeLink(): void {
    this.linkRequested.set(false);
    this.formData.update(vm => ({ ...vm, url: DEFAULT_URL, urlLabel: DEFAULT_LABEL }));
    this.dirty.emit(true);
  }

  /**
   * The 'Wiederholt sich' switch drives the periodicity: switching it on seeds a weekly series
   * (the user picks another periodicity right below), switching it off returns the event to a
   * single date and clears the now meaningless repeatUntilDate.
   */
  protected onRecurringChange(isRecurring: boolean): void {
    if (isRecurring) {
      this.formData.update(vm => ({ ...vm, periodicity: DEFAULT_RECURRING_PERIODICITY }));
    } else {
      this.formData.update(vm => ({ ...vm, periodicity: DEFAULT_PERIODICITY, repeatUntilDate: DEFAULT_DATE }));
    }
    this.dirty.emit(true);
  }

  /** free text: kept as-is, so an unknown location stays a plain label */
  // the label is a computed mirror of formData.locations: writing locations updates it
  protected onLocationInput(value: string): void {
    this.locationSuggestOpen.set(true);
    this.onFieldChange('locations', value ? [freeTextLocationAvatar(value)] : []);
  }

  protected selectLocation(location: LocationModel): void {
    this.locationSuggestOpen.set(false);
    this.onFieldChange('locations', [locationToAvatar(location)]);
  }

  /** spec 1.165 EV5: toggles the public calendar, the other calendars stay */
  protected onWebsiteChange(on: boolean): void {
    this.onFieldChange('calendars', setPublicCalendar(this.formData().calendars, on));
  }

  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number | boolean | AvatarInfo[]): void {
    this.dirty.emit(true);
    switch(fieldName) {
      case 'responsiblePersons':
        this.formData.update(vm => ({ ...vm, responsiblePersons: fieldValue as AvatarInfo[] }));
        break;
      case 'calendars':
        this.formData.update(vm => ({ ...vm, calendars: fieldValue as string[] }));
        break;
      default:
        this.formData.update(vm => ({ ...vm, [fieldName]: fieldValue }));
    }
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
