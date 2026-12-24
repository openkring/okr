import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { boatHasCox, DateFormat, debugFormModel, fill, getCurrentTime, getTodayStr, hasRole, safeStructuredClone } from '@okr/shared-util-core';
import { AlertService, dismissOverlay, VoiceSearchService } from '@okr/shared-util-angular';
import { AvatarInfo, ResourceModel, TripModel, UserModel } from '@okr/shared-models';

import { TripEditForm } from '@okr/trip-ui';
import { TripStore } from './trip.store';
import { DEFAULT_TRIP_DISTANCE_KM, getBoatSeats, getTripIndex, hasParticipant, newTripName, uniqueParticipants } from '@okr/trip-util';
import { TripService } from '@okr/trip-data-access';

@Component({
  selector: 'okr-trip-edit-modal',
  standalone: true,
  imports: [
    Header, TripEditForm, ChangeConfirmation,
    IonContent
  ],
  providers: [TripStore],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content>
      @if (formData(); as formData) {
        <okr-trip-edit-form
          [formData]="formData" (formDataChange)="onTripChange($event)"
          [currentUser]="currentUser()"
          [tenantId]="tenantId()"
          [boats]="boats()"
          [category]="category()"
          [locations]="store.locations()"
          [locale]="locale()"
          [mode]="mode()"
          [seats]="maxParticipants()"
          [i18n]="store.i18n"
          (personSelectClicked)="addPerson()"
          (boatSelectClicked)="addBoat()"
          (trainingSelectClicked)="addCrewFromTraining()"
          (coxSelectClicked)="addCox()"
          (locationSelectClicked)="addLocation()"
          (personVoiceClicked)="addPerson(true)"
          (boatVoiceClicked)="addBoat(true)"
          (coxVoiceClicked)="addCox(true)"
          (locationVoiceClicked)="addLocation(true)"
          (notesClicked)="editNotes()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class TripEditModal {
  private readonly modalController = inject(ModalController);
  private readonly tripService = inject(TripService);
  private readonly alertService = inject(AlertService);
  private readonly voiceSearch = inject(VoiceSearchService);
  protected readonly store = inject(TripStore);

  // inputs
  public readonly trip = input.required<TripModel>();
  public readonly mode = input.required<'add' | 'copy' | 'edit' | 'end'>();

  // signals
  // 'end' and 'copy' start dirty so the change-confirmation toolbar shows immediately and the trip
  // can be saved right away — a copy is already fully filled in, nothing needs to be touched
  protected formDirty = linkedSignal(() => this.mode() === 'end' || this.mode() === 'copy');
  protected formValid = signal(false);

  // derived
  protected currentUser = computed(() => this.store.currentUser());
  protected tenantId = computed(() => this.store.tenantId());
  protected locale = computed(() => this.store.appStore.appConfig().locale);
  protected showConfirmation = computed(() => {
    return this.formValid() && this.formDirty() 
  });
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save()} as ChangeConfirmationI18n));
  protected boats = computed(() =>
    (this.store.appStore.allResources() ?? []).filter((r: ResourceModel) => r.type === 'rboat')
  );
  protected category = computed(() => this.store.appStore.getCategory('rboat_type'));
  /** Crew size the selected boat allows (see seatsOf); 0 = no limit. */
  protected maxParticipants = computed(() => this.seatsOf(this.formData()?.resource));
  /**
   * 'end' prefills the end with now, so the form shows the date and time the trip is closed with
   * (an admin may still correct them). Only empty fields are filled — a stored end stays.
   */
  public formData = linkedSignal(() => {
    const trip = safeStructuredClone(this.trip());
    if (trip && this.mode() === 'end') {
      trip.endDate = trip.endDate || getTodayStr(DateFormat.StoreDate);
      trip.endTime = trip.endTime || getCurrentTime();
    }
    return trip;
  });

  protected headerTitle = computed(() => {
    switch (this.mode()) {
      case 'add':  return this.store.i18n.create();
      case 'copy': return this.store.i18n.copy();
      case 'edit': return this.store.i18n.update();
      case 'end':  return this.store.i18n.end();
    }
  });

  /******************************* actions *************************************** */

  protected onTripChange(trip: TripModel): void {
    this.formData.set(trip);
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.trip()));
  }

  public async save(): Promise<void> {
    const trip = this.formData();
    if (!trip) return;
    trip.name = newTripName(trip);
    trip.index = getTripIndex(trip);

    switch (this.mode()) {
      // a copy is saved exactly like a new trip — it only differs in how the form was prefilled
      // the form does not show the start for a new trip: it starts when it is saved, not when the form was opened
      case 'add':
      case 'copy':
        trip.startDate = getTodayStr(DateFormat.StoreDate);
        trip.startTime = getCurrentTime();
        trip.state = 'open';
        await this.tripService.create(trip, this.store.currentUser());
        break;
      case 'edit':
        await this.tripService.update(trip, this.store.currentUser());
        break;
      case 'end':
        // a tripAdmin may have corrected the prefilled end in the form; for everybody else the
        // fields are read-only, so the trip ends when it is saved, not when the form was opened
        if (!hasRole('tripAdmin', this.store.currentUser())) {
          trip.endDate = getTodayStr(DateFormat.StoreDate);
          trip.endTime = getCurrentTime();
        }
        trip.endDate = trip.endDate || getTodayStr(DateFormat.StoreDate);
        trip.endTime = trip.endTime || getCurrentTime();
        trip.state = 'closed';
        await this.tripService.update(trip, this.store.currentUser());
        break;
    }

    // update() merges: a cox removed in the form must be deleted explicitly
    if ((this.mode() === 'edit' || this.mode() === 'end') && this.trip().cox && !trip.cox && trip.okey) {
      await this.tripService.removeCox(trip.okey);
    }

    if (this.mode() === 'add' || this.mode() === 'copy' || this.mode() === 'edit') {
      const reasons = this.store.checkSuspiciousActivity(trip);
      if (reasons.length > 0) {
        await this.store.recordSuspiciousActivity(trip, reasons);
      }
    }

    // save() awaits Firestore writes first, so the user may have closed the modal meanwhile —
    // the controller would then reject with 'overlay does not exist' (SCS-5G).
    await dismissOverlay(this.modalController, null, 'confirm');
  }

  protected async addPerson(voice = false): Promise<void> {
    const participants = this.formData()?.participants;
    if (!participants) return;
    // the boat sets the ceiling: never offer the picker for a seat that does not exist
    const max = this.maxParticipants();
    if (max > 0 && participants.length >= max) {
      await this.alertService.showToast(fill(this.store.i18n.warning_max_participants(), { count: max }));
      return;
    }
    if (voice) this.startListening();
    const person = await this.store.selectPersonAvatar(voice);
    if (!person) return;
    // every person sits in the boat at most once
    if (hasParticipant(participants, person)) {
      await this.alertService.showToast(fill(this.store.i18n.warning_participant_duplicate(), { name: `${person.name1} ${person.name2}`.trim() }));
      return;
    }
    // the cox does not row: picking them as a rower too would count them twice
    if (this.isCox(person)) {
      await this.alertService.showToast(fill(this.store.i18n.warning_participant_duplicate(), { name: `${person.name1} ${person.name2}`.trim() }));
      return;
    }
    // a new array: pushing into the old one keeps its reference, and the crew list (a signal input)
    // would not see the change
    this.onFieldChange('participants', [...participants, person]);
  }

  /** Within the tap, before the picker is loaded: a browser opens the microphone only on a user gesture. */
  private startListening(): void {
    this.voiceSearch.listen(this.store.i18nService.getActiveLang());
  }

  /** Notes are entered in a text prompt (the form shows only a button, to keep the kiosk screen free). */
  protected async editNotes(): Promise<void> {
    const notes = await this.alertService.okrPrompt(this.store.i18n.notes_label(), this.store.i18n.notes_placeholder(), this.formData()?.notes ?? '');
    if (notes === undefined || notes === (this.formData()?.notes ?? '')) return;
    this.onFieldChange('notes', notes);
  }

  /** The cox of an 8x with a cox seat: an extra person beside the rowers, never one of them. */
  protected async addCox(voice = false): Promise<void> {
    if (voice) this.startListening();
    const person = await this.store.selectPersonAvatar(voice);
    if (!person) return;
    if (hasParticipant(this.formData()?.participants ?? [], person)) {
      await this.alertService.showToast(fill(this.store.i18n.warning_participant_duplicate(), { name: `${person.name1} ${person.name2}`.trim() }));
      return;
    }
    this.onFieldChange('cox', person);
  }

  private isCox(person: AvatarInfo): boolean {
    const cox = this.formData()?.cox;
    return !!cox && hasParticipant([cox], person);
  }

  /**
   * Takes the crew of one of the day's trainings into the boat. It REPLACES the participants: the
   * button is pressed to fill an empty boat, and a half-entered crew would otherwise silently
   * push a training attendee out of the seat limit.
   */
  protected async addCrewFromTraining(): Promise<void> {
    const trip = this.formData();
    if (!trip) return;
    const crew = await this.store.selectTrainingCrew(trip.startDate, this.maxParticipants());
    if (!crew) return;
    // a training attendee already chosen as cox stays on the cox seat
    this.onFieldChange('participants', uniqueParticipants(crew).filter((p) => !this.isCox(p)));
  }

  protected async addBoat(voice = false): Promise<void> {
    if (voice) this.startListening();
    const boat = await this.store.selectResourceAvatar(this.trip().okey, voice);
    if (!boat) return;
    // the crew may have been entered first: a boat with fewer seats than people is refused
    const seats = this.seatsOf(boat);
    const count = this.formData()?.participants?.length ?? 0;
    if (seats > 0 && count > seats) {
      await this.alertService.showToast(fill(this.store.i18n.warning_boat_too_small(), { boat: boat.name2 || boat.name1, seats, count }));
      return;
    }
    this.onFieldChange('resource', boat);
    // a boat without a cox seat drops a cox chosen for the previous boat
    if (this.formData()?.cox && !boatHasCox(this.boats().find(b => b.okey === boat.key))) {
      this.formData.update((vm) => {
        if (!vm) return vm;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { cox: _removed, ...rest } = vm;
        return rest as TripModel;
      });
    }
  }

  /**
   * Crew size a boat allows — a 1x takes one person, a 4x four. Derived from the boat's
   * rboat_type subType (the trip stores the resolved rigging), falling back to the resource's own
   * `seats` field for a subType the pattern does not know. 0 = no boat, an ad-hoc boat or no limit.
   */
  private seatsOf(boat: AvatarInfo | undefined): number {
    if (!boat?.key) return 0;
    return getBoatSeats(boat.subType) || (this.boats().find(b => b.okey === boat.key)?.seats ?? 0);
  }

  protected async addLocation(voice = false): Promise<void> {
    if (voice) this.startListening();
    const result = await this.store.selectLocationForTrip(voice);
    if (!result) return;
    if (result.kind === 'predefined') {
      const locations = this.formData()?.locations;
      if (!locations) return;
      const locationAvatar: AvatarInfo = {
        key: result.location.okey,
        name1: result.location.distance + '',
        name2: result.location.name,
        label: '',
        modelType: 'location',
        type: result.location.type,
        subType: '',
      };
      locations.push(locationAvatar);
      this.onFieldChange('locations', locations);
      this.onFieldChange('distance', result.location.distance);
      this.onFieldChange('customLocationLabel', '');
    } else if (result.kind === 'custom') {
      this.onFieldChange('customLocationLabel', result.label);
      this.onFieldChange('locations', []);
      this.onFieldChange('distance', DEFAULT_TRIP_DISTANCE_KM);
    }
  }

  private onFieldChange(fieldName: string, fieldValue: string | string[] | number | boolean | AvatarInfo | AvatarInfo[]): void {
    this.formDirty.set(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue } as TripModel));
    debugFormModel<TripModel>('TripEditModal', this.formData()!, this.currentUser());
  }
}
