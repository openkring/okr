import { Component, computed, effect, inject, input, model, output, untracked } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { AvatarInfo, CategoryItemModel, CategoryListModel, LocationModel, ResourceModel, RoleName, TripModel, UserModel } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, DateInput, DateInputI18n, ErrorNote, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n, TimeInput, TimeInputI18n } from '@okr/shared-ui';
import { boatHasCox, debugFormModel, getDurationLabel, hasRole } from '@okr/shared-util-core';
import { validateVestTree, vestErrors, VoiceSearchService } from '@okr/shared-util-angular';
import { DEFAULT_NOTES } from '@okr/shared-constants';
import { SvgIconPipe } from '@okr/shared-pipes';

import { Avatars } from '@okr/avatar-ui';
import { formatTripTime, isCoxOptional, isTrainingCrewBoat, MAX_TRIP_DISTANCE_KM, TripI18n, tripValidationSuite } from '@okr/trip-util';


@Component({
  selector: 'okr-trip-edit-form',
  standalone: true,
  imports: [
    SvgIconPipe,
    IonItem, IonLabel, IonNote, IonGrid, IonRow, IonCol, IonIcon, IonCard, IonCardContent, IonButton,
    Avatars, NumberInput, DateInput, TimeInput, ErrorNote, Checkbox, StringSelect
  ],
  styles: [`
    ion-thumbnail { width: 30px; height: 30px; }
    ion-avatar { width: 30px; height: 30px; }
    .title { font-size: 1.25rem; font-weight: 500; margin-left: 0; }
    .boat-alert { display: block; white-space: pre-line; } /* inner span: .ion-text-wrap forces white-space: normal !important on the label */
    .mic-button { width: 44px; min-height: 44px; margin: 0; --padding-start: 0; --padding-end: 0; } /* a full finger-sized target */
    .mic-button ion-icon { font-size: 22px; }
    .notes-button { text-transform: none; max-width: 100%; }
    .notes-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  `],
  template: `
    <form novalidate>
      <!-- the selected boat's notice (ResourceModel.tripAlert), maintained in the boat's edit form -->
      @if(boatAlert(); as boatAlert) {
        <ion-item color="warning" lines="none">
          <ion-icon slot="start" src="{{ 'alert-circle' | svgIcon }}" />
          <ion-label class="ion-text-wrap"><span class="boat-alert">{{ boatAlert }}</span></ion-label>
        </ion-item>
      }

      <ion-card>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <!-- date/time: not shown for a new trip (it starts when saved); read-only for the kiosk,
                 editable for a tripAdmin/admin correcting a trip -->
            @if(isNewTrip()) {
              <!-- nothing: start date/time are set on save, the end when the trip is closed -->
            } @else if(hasRole('tripAdmin')) {
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="startDateI18n()" [storeDate]="startDate()"
                    (storeDateChange)="onFieldChange('startDate', $event)" [locale]="locale()" [readOnly]="false" />
                  <okr-error-note [errors]="startDateErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-time-input [i18n]="startTimeI18n()" [value]="startTime()"
                    (valueChange)="onFieldChange('startTime', $event)" [locale]="locale()" [readOnly]="false" />
                  <okr-error-note [errors]="startTimeErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="endDateI18n()" [storeDate]="endDate()"
                    (storeDateChange)="onFieldChange('endDate', $event)" [locale]="locale()" [readOnly]="false" />
                  <okr-error-note [errors]="endDateErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-time-input [i18n]="endTimeI18n()" [value]="endTime()"
                    (valueChange)="onFieldChange('endTime', $event)" [locale]="locale()" [readOnly]="false" />
                  <okr-error-note [errors]="endTimeErrors()" />
                </ion-col>
                <ion-col size="12">
                  <ion-item lines="none">
                    <ion-label>{{ duration() }}</ion-label>
                  </ion-item>
                </ion-col>
              </ion-row>
            } @else {
              <ion-row>
                <ion-col size="6">
                  <ion-item lines="none">
                    <ion-label>{{ i18n().date() }}</ion-label>
                  </ion-item>
                </ion-col>
                <ion-col size="6">
                  <ion-item lines="none">
                    <ion-label>{{ duration() }}</ion-label>
                  </ion-item>
                </ion-col>
              </ion-row>
            }

            <!-- boat; on a phone the control column is wider: the select button and its mic need the room -->
            <ion-row>
              <ion-col size="4" size-sm="6">
                <ion-item lines="none">
                  <ion-label>{{ i18n().boat() }}</ion-label>
                </ion-item>
              </ion-col>
              <ion-col size="8" size-sm="6">
                <ion-item lines="none">
                  @if(formData().resource; as boat) {
                    <ion-icon slot="start" src="{{ getIcon(boat) | svgIcon }}" />
                    <ion-label>{{ boat.name2 }} {{ riggingLabel(boat) }}</ion-label>
                    <ion-icon slot="end" src="{{'cancel-circle' | svgIcon }}" (click)="clearBoat()" />
                  } @else {
                    <ion-button (click)="boatSelectClicked.emit()">
                      <ion-icon slot="start" src="{{'boat' | svgIcon }}" />
                      {{ i18n().select_boat_add() }}
                    </ion-button>
                    @if(voiceSupported) {
                      <ion-button class="mic-button" fill="clear" [title]="i18n().voice_select()" [attr.aria-label]="i18n().voice_select()" (click)="boatVoiceClicked.emit()">
                        <ion-icon slot="icon-only" src="{{ 'mic' | svgIcon }}" />
                      </ion-button>
                    }
                  }
                </ion-item>
              </ion-col>
            </ion-row>

            <!-- cox: only for an 8x with a cox seat (ResourceModel.hasCox); a stored cox stays visible so it can be removed -->
            @if(showCox()) {
              <ion-row>
                <ion-col size="4" size-sm="6">
                  <ion-item lines="none">
                    <ion-label>{{ i18n().cox() }}</ion-label>
                  </ion-item>
                </ion-col>
                <ion-col size="8" size-sm="6">
                  <ion-item lines="none">
                    @if(formData().cox; as cox) {
                      <ion-label>{{ cox.name1 }} {{ cox.name2 }}</ion-label>
                      <ion-icon slot="end" src="{{'cancel-circle' | svgIcon }}" (click)="clearCox()" />
                    } @else {
                      <ion-button (click)="coxSelectClicked.emit()">
                        <ion-icon slot="start" src="{{'person' | svgIcon }}" />
                        {{ i18n().select_cox_add() }}
                      </ion-button>
                      @if(voiceSupported) {
                        <ion-button class="mic-button" fill="clear" [title]="i18n().voice_select()" [attr.aria-label]="i18n().voice_select()" (click)="coxVoiceClicked.emit()">
                          <ion-icon slot="icon-only" src="{{ 'mic' | svgIcon }}" />
                        </ion-button>
                      }
                    }
                  </ion-item>
                </ion-col>
              </ion-row>
            }

            <!-- location -->
            <ion-row>
              <ion-col size="4" size-sm="6">
                <ion-item lines="none">
                  <ion-label>{{ i18n().location() }}</ion-label>
                </ion-item>
              </ion-col>
              <ion-col size="8" size-sm="6">
                <ion-item lines="none">
                  @if(formData().locations.length > 0) {
                    <ion-label>{{ formData().locations[0]?.name2 }}</ion-label>
                    <ion-icon slot="end" src="{{'cancel-circle' | svgIcon }}" (click)="clearLocation()" />
                  } @else if(formData().customLocationLabel) {
                    <ion-label>{{ formData().customLocationLabel }}</ion-label>
                    <ion-icon slot="end" src="{{'cancel-circle' | svgIcon }}" (click)="clearLocation()" />
                  } @else {
                    <ion-button (click)="locationSelectClicked.emit()">
                      <ion-icon slot="start" src="{{'location' | svgIcon }}" />
                      {{ i18n().select_location_add() }}
                    </ion-button>
                    @if(voiceSupported) {
                      <ion-button class="mic-button" fill="clear" [title]="i18n().voice_select()" [attr.aria-label]="i18n().voice_select()" (click)="locationVoiceClicked.emit()">
                        <ion-icon slot="icon-only" src="{{ 'mic' | svgIcon }}" />
                      </ion-button>
                    }
                  }
                </ion-item>
              </ion-col>
            </ion-row>

            <!-- distance -->
            @if(formData().locations.length > 0 || formData().customLocationLabel) {
              <ion-row>
                <!-- offset 6: the distance lines up under the boat/location controls, not under their labels -->
                <ion-col size="8" size-sm="6" offset="4" offset-sm="6">
                  <okr-number-input [i18n]="distanceI18n()" [value]="distance()" (valueChange)="onDistanceChange($event)"
                    [readOnly]="false" [min]="1" [max]="maxDistance" [integer]="true" />
                </ion-col>
              </ion-row>
            }

          </ion-grid>
        </ion-card-content>
      </ion-card>

      <!-- participants -->
      @if(currentUser(); as currentUser) {
        <okr-avatars (selectClicked)="personSelectClicked.emit()"
          [voiceLabel]="voiceSupported ? i18n().voice_select() : ''" (voiceClicked)="personVoiceClicked.emit()"
          [avatars]="participants()"
          (avatarsChange)="onFieldChange('participants', $event)"
          [readOnly]="false"
          [currentUser]="currentUser"
          [title]="i18n().select_participant_add()"
          [label]="personLabel()"
          [showButton]="true"
          [sortable]="false"
        />
        @if(showTrainingButton()) {
          <ion-item lines="none">
            <ion-button (click)="trainingSelectClicked.emit()">
              <ion-icon slot="start" src="{{'people' | svgIcon }}" />
              {{ i18n().select_training_add() }}
            </ion-button>
          </ion-item>
        }
      }

      <!-- third card: the recording request (add mode only: one crew member records the route on their iPhone), then the notes -->
      <ion-card>
        <ion-card-content class="ion-no-padding">
          @if(mode() === 'add') {
            <okr-checkbox [i18n]="trackRequestI18n()" [checked]="trackRequested()" (checkedChange)="onTrackRequestToggle($event)"
              [readOnly]="false" [toggle]="true" />
            @if(trackRequested() && soloCarrier()) {
              <ion-item lines="none"><ion-note>{{ i18n().track_solo_hint() }}</ion-note></ion-item>
              <okr-error-note [errors]="trackRequestErrors()" />
            } @else if(trackRequested()) {
              <okr-string-select [i18n]="trackCarrierI18n()" [stringList]="carrierKeys()" [labels]="carrierLabels()"
                [selectedString]="carrierKey()" (selectedStringChange)="onCarrierChange($event)" [readOnly]="false" />
              <okr-error-note [errors]="trackRequestErrors()" />
            }
          }
          <ion-grid>
            <!-- notes: a button that opens a text prompt, not an inline textarea — on the kiosk iPad an inline
                 field eats the room the crew list needs. -->
            <ion-row>
              <ion-col size="6">
                <ion-item lines="none">
                  <ion-label>{{ i18n().notes_label() }}</ion-label>
                </ion-item>
              </ion-col>
              <ion-col size="6">
                <ion-item lines="none">
                  <ion-button class="notes-button" (click)="notesClicked.emit()">
                    <ion-icon slot="start" src="{{ 'text' | svgIcon }}" />
                    <span class="notes-text">{{ notesPreview() || i18n().notes_placeholder() }}</span>
                  </ion-button>
                </ion-item>
              </ion-col>
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>

  `,
})
export class TripEditForm {
  /** false: the browser has no speech recognition, so there are no mic buttons */
  protected readonly voiceSupported = inject(VoiceSearchService).supported;

  // inputs
  public readonly i18n = input.required<TripI18n>();
  public readonly formData = model.required<TripModel>();
  protected readonly currentUser = input<UserModel | undefined>();
  public readonly tenantId = input.required<string>();
  public readonly boats = input.required<ResourceModel[]>();
  public readonly locations = input.required<LocationModel[]>();
  public readonly category = input.required<CategoryListModel>();
  public readonly locale = input.required<string>();
  /** the recording request is only offered when a trip is entered ('add'); a copy, edit or end never touches it */
  public readonly mode = input<'add' | 'copy' | 'edit' | 'end'>('edit');
  /** rower seats of the selected boat (0 = no boat / unknown): the '(x/y)' behind the person label */
  public readonly seats = input(0);

  // outputs
  public dirty = output<boolean>();
  public valid = output<boolean>();
  public personSelectClicked = output<void>();
  public boatSelectClicked = output<void>();
  public locationSelectClicked = output<void>();
  public trainingSelectClicked = output<void>();
  public coxSelectClicked = output<void>();
  // the mic buttons: the same pickers, searched by voice
  public personVoiceClicked = output<void>();
  public boatVoiceClicked = output<void>();
  public locationVoiceClicked = output<void>();
  public coxVoiceClicked = output<void>();
  public notesClicked = output<void>();

  // signal form — wraps formData with Vest validation
  protected readonly tripForm = form(this.formData, (path) =>
    validateVestTree(path, tripValidationSuite),
  );

  constructor() {
    effect(() => this.valid.emit(this.tripForm().valid()));
    // a single scull: its rower is the carrier, set whenever the request is on and the rower changes
    effect(() => {
      const solo = this.soloCarrier();
      if (!solo || !this.trackRequested()) return;
      untracked(() => {
        if (this.carrierKey() !== solo) this.formData.update((vm) => ({ ...vm, trackRequest: { personKey: solo } }));
      });
    });
  }

  /** 'add' and 'copy' create a trip that starts on save — its date/time fields are hidden */
  protected isNewTrip = computed(() => this.mode() === 'add' || this.mode() === 'copy');

  // date/time fields — only rendered for an admin, but computed unconditionally (cheap)
  // formatTripTime turns the legacy 'HHmm' storage form into the 'HH:mm' the input expects
  protected startDate = computed(() => this.formData().startDate ?? '');
  protected startTime = computed(() => formatTripTime(this.formData().startTime ?? ''));
  protected endDate = computed(() => this.formData().endDate ?? '');
  protected endTime = computed(() => formatTripTime(this.formData().endTime ?? ''));

  protected startDateI18n = computed(() => ({ name: 'startDate', label: this.i18n().start_date_label(), placeholder: this.i18n().start_date_placeholder() } as DateInputI18n));
  protected startTimeI18n = computed(() => ({ name: 'startTime', label: this.i18n().start_time_label(), placeholder: this.i18n().start_time_placeholder() } as TimeInputI18n));
  protected endDateI18n = computed(() => ({ name: 'endDate', label: this.i18n().end_date_label(), placeholder: this.i18n().end_date_placeholder() } as DateInputI18n));
  protected endTimeI18n = computed(() => ({ name: 'endTime', label: this.i18n().end_time_label(), placeholder: this.i18n().end_time_placeholder() } as TimeInputI18n));

  // per-field errors: without them a mistyped date would silently hide the save banner
  private readonly validationResult = vestErrors(this.tripForm);
  protected startDateErrors = computed(() => this.validationResult().getErrors('startDate'));
  protected startTimeErrors = computed(() => this.validationResult().getErrors('startTime'));
  protected endDateErrors = computed(() => this.validationResult().getErrors('endDate'));
  protected endTimeErrors = computed(() => this.validationResult().getErrors('endTime'));
  protected trackRequestErrors = computed(() => this.validationResult().getErrors('trackRequest'));

  // recording request
  protected trackRequested = computed(() => !!this.formData().trackRequest);
  protected carrierKey = computed(() => this.formData().trackRequest?.personKey ?? '');
  // guests have no person key ('') - they have no app and cannot carry the phone
  private readonly carriers = computed(() => this.participants().filter((p) => p.key !== ''));
  protected carrierKeys = computed(() => this.carriers().map((p) => p.key));
  protected carrierLabels = computed(() => this.carriers().map((p) => `${p.name1} ${p.name2}`.trim()));
  /**
   * A single scull (one seat) with its one rower: the rower carries the phone, so nobody is asked; '' otherwise.
   */
  protected soloCarrier = computed(() => {
    const boatKey = this.formData().resource?.key;
    const seats = boatKey ? this.boats().find(b => b.okey === boatKey)?.seats ?? 0 : 0;
    const carriers = this.carrierKeys();
    return seats === 1 && carriers.length === 1 ? carriers[0] : '';
  });
  protected trackRequestI18n = computed(() => ({ name: 'trackRequest', label: this.i18n().track_request_label(), helper: '' } as CheckboxI18n));
  protected trackCarrierI18n = computed(() => ({ name: 'trackCarrier', label: this.i18n().track_carrier_label(), helper: this.i18n().track_carrier_helper() } as StringSelectI18n));

  // derived
  /** the selected boat's tripAlert; empty for no boat, an ad-hoc boat, or a legacy doc without the field */
  protected boatAlert = computed(() => {
    const boatKey = this.formData().resource?.key;
    if (!boatKey) return '';
    return (this.boats().find(b => b.okey === boatKey)?.tripAlert ?? '').trim();
  });
  /** the cox row: the selected boat is an 8x with a cox seat, or the trip already carries a cox */
  protected showCox = computed(() => {
    if (this.formData().cox) return true;
    const boatKey = this.formData().resource?.key;
    return !!boatKey && boatHasCox(this.boats().find(b => b.okey === boatKey));
  });
  protected duration = computed(() =>
    getDurationLabel(this.formData().startDate, this.formData().startTime, this.formData().endTime)
  );
  /**
   * The crew of a big boat is normally a training group: from four seats on, offer to take the
   * attendees of one of the day's trainings instead of picking every rower by hand.
   */
  protected showTrainingButton = computed(() => {
    const boat = this.formData().resource;
    if (!boat?.key) return false;
    return isTrainingCrewBoat(boat.subType, this.boats().find(b => b.okey === boat.key)?.seats ?? 0);
  });
  protected selectedLocationKey = computed(() => this.formData().locations?.[0] ?? '');
  /** the notes on one line for the notes button; the button opens the full text */
  protected notesPreview = computed(() => (this.formData().notes ?? DEFAULT_NOTES).replace(/\s+/g, ' ').trim());
  /** 'Person (3/4)': how many are entered and how many seats the boat has, so a missing rower stands out */
  protected personLabel = computed(() => {
    const count = this.participants().length;
    const seats = this.seats();
    return `${this.i18n().person()} (${seats > 0 ? `${count}/${seats}` : count})`;
  });
  protected participants = computed(() => this.formData()?.participants ?? []);
  // no `?? 0` fallback: a cleared field must stay empty instead of snapping back to a value
  protected distance = computed(() => this.formData().distance);

  protected distanceI18n = computed(() => ({
    name: 'distance',
    label: this.i18n().distance_label(),
    placeholder: this.i18n().distance_placeholder(),
    helper: this.i18n().distance_helper()
  } as NumberInputI18n));

  // constants
  protected formatTime = formatTripTime;
  protected readonly maxDistance = MAX_TRIP_DISTANCE_KM;

  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number | boolean | AvatarInfo | AvatarInfo[] | undefined): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
    debugFormModel<TripModel>('TripEditForm', this.formData(), this.currentUser());
  }

  /**
   * Caps the distance at MAX_TRIP_DISTANCE_KM silently — no validation warning, the value just
   * stops growing. Kilometres are whole numbers here, so a fraction is truncated as well.
   */
  protected onDistanceChange(distance: number): void {
    this.onFieldChange('distance', distance == null ? distance : Math.min(Math.trunc(distance), MAX_TRIP_DISTANCE_KM));
  }

  /** on: an empty carrier until one is chosen (the Vest suite flags it); off: the field is removed, never written as undefined */
  protected onTrackRequestToggle(on: boolean): void {
    if (on === this.trackRequested()) return;
    this.dirty.emit(true);
    this.formData.update((vm) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { trackRequest: _removed, ...rest } = vm;
      return (on ? { ...rest, trackRequest: { personKey: '' } } : rest) as TripModel;
    });
  }

  protected onCarrierChange(personKey: string): void {
    if (!this.trackRequested() || personKey === this.carrierKey()) return;
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, trackRequest: { personKey } }));
  }

  protected clearBoat(): void {
    this.onFieldChange('resource', undefined);
    this.clearCox(); // the cox sits in that boat
  }

  /** removes the key instead of writing undefined; the modal deletes a stored cox on save */
  protected clearCox(): void {
    if (!this.formData().cox) return;
    this.dirty.emit(true);
    this.formData.update((vm) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { cox: _removed, ...rest } = vm;
      return rest as TripModel;
    });
  }

  protected clearLocation(): void {
    this.onFieldChange('locations', []);
    this.onFieldChange('customLocationLabel', '');
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

  /**
   * '(Skull)' / '(Riemen)' behind the boat name — only for a convertible boat (rboat_type
   * 'b<seats>mx'), where the rigging was the crew's choice and the trip stores the decision.
   * An 8- taken out with a cox (the trip stores 'b8p') gets '(mit Cox)'.
   * Every other boat carries its rigging in its type already, so the suffix would be noise.
   */
  protected riggingLabel(boat: AvatarInfo): string {
    const resourceSubType = this.boats().find(b => b.okey === boat.key)?.subType ?? '';
    if (isCoxOptional(resourceSubType)) {
      return boat.subType !== resourceSubType ? `(${this.i18n().rigging_cox_with_short()})` : '';
    }
    if (!/^b\d+mx$/.test(resourceSubType)) return '';
    if (boat.subType.endsWith('x')) return `(${this.i18n().rigging_scull()})`;
    if (boat.subType.endsWith('m')) return `(${this.i18n().rigging_sweep()})`;
    return '';
  }

  protected getIcon(boat: AvatarInfo): string {
    // a boat entered ad hoc has no type to look up — fall back to the generic boat icon
    if (!boat.key) return 'boat';
    const itemName = boat.type === 'rboat' ? boat.subType : boat.type;
    return this.getCategoryItem(this.category(), itemName)?.icon ?? '';
  }

  protected getCategoryItem(cat: CategoryListModel, itemName?: string): CategoryItemModel | undefined {
    return cat ? cat.items.find(i => i.name === itemName) : undefined;
  }
}
