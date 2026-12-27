import { Component, computed, effect, input, model, output, Signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { CaseInsensitiveWordMask, LatitudeMask, LongitudeMask, What3WordMask } from '@okr/shared-config';
import { BaseProperty, CategoryListModel, LocationModel, RoleName, UserModel } from '@okr/shared-models';
import { CategorySelect, Chips, ErrorNote, LeafletMap, GeoCoordinates, MapMarker, TextareaInput, TextareaInputI18n, NumberInput, NumberInputI18n, PropertyKeyOption, PropertyList, PropertyListI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean, hasRole, LOCATION_PROPERTY_BFS_STATUS } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';

import { isSharedPlace, locationValidations } from '@okr/location-util';
import { DESCRIPTION_LENGTH, NAME_LENGTH, SHARED_PLACE_PROPERTY_KEYS, SHORT_NAME_LENGTH } from '@okr/shared-constants';

export interface LocationFormI18n {
  okey_label:           Signal<string>;
  okey_placeholder:     Signal<string>;
  okey_helper:          Signal<string>;
  name_label:           Signal<string>;
  name_placeholder:     Signal<string>;
  name_helper:          Signal<string>;
  latitude_label:       Signal<string>;
  latitude_placeholder: Signal<string>;
  latitude_helper:      Signal<string>;
  longitude_label:       Signal<string>;
  longitude_placeholder: Signal<string>;
  longitude_helper:      Signal<string>;
  placeId_label:        Signal<string>;
  placeId_placeholder:  Signal<string>;
  placeId_helper:       Signal<string>;
  what3words_label:       Signal<string>;
  what3words_placeholder: Signal<string>;
  what3words_helper:      Signal<string>;
  seaLevel_label:         Signal<string>;
  seaLevel_placeholder:   Signal<string>;
  seaLevel_helper:        Signal<string>;
  speed_label:            Signal<string>;
  speed_placeholder:      Signal<string>;
  speed_helper:           Signal<string>;
  direction_label:        Signal<string>;
  direction_placeholder:  Signal<string>;
  direction_helper:       Signal<string>;
  distance_label:         Signal<string>;
  distance_placeholder:   Signal<string>;
  distance_helper:        Signal<string>;
  notes_label:            Signal<string>;
  notes_placeholder:      Signal<string>;
  properties_title:       Signal<string>;
  properties_empty:       Signal<string>;
  properties_key:         Signal<string>;
  properties_value:       Signal<string>;
  properties_add:         Signal<string>;
  properties_bfsStatus:   Signal<string>;
  map_hint:               Signal<string>;
  shared_note:            Signal<string>;
  property_wikidata: Signal<string>;
  property_bfsNr: Signal<string>;
  property_bfsDistrictNr: Signal<string>;
  property_ags: Signal<string>;
  property_gkz: Signal<string>;
  property_geonameid: Signal<string>;
  property_iso3166_1: Signal<string>;
  property_iso3166_2: Signal<string>;
  property_liNr: Signal<string>;
  property_canton: Signal<string>;
  property_population: Signal<string>;
  property_plz: Signal<string>;
  property_officialName: Signal<string>;
}

@Component({
  selector: 'okr-location-form',
  standalone: true,
  imports: [
    CategorySelect, LeafletMap, TextInput, NumberInput, Chips, TextareaInput, ErrorNote, PropertyList,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent
  ],
  styles: [`.map-box { height: 240px; } .map-hint { margin: 8px 16px 0; font-size: 0.875rem; color: var(--ion-color-medium); } @media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>

        <ion-card>
          <ion-card-content class="ion-no-padding">
            @if (!isReadOnly()) {
              <p class="map-hint">{{ i18n().map_hint() }}</p>
            }
            <div class="map-box">
              <okr-leaflet-map
                [markers]="markers()"
                [zoom]="15"
                [draggable]="!isReadOnly()"
                [emptyView]="swissView"
                (pinMove)="onPinMove($event)"
                (mapClick)="onPinMove($event)" />
            </div>
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              @if(hasRole('admin')) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                  </ion-col>
                </ion-row>
              }
              <!---------------------------------------------------
                Latitude, Longitude, PlaceId, What3Words, Height, Speed, Direction
                --------------------------------------------------->
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)" [autofocus]="true" [copyable]="true" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-cat-select [category]="types()!" [selectedItemName]="locationType()" (selectedItemNameChange)="onFieldChange('type', $event)" [readOnly]="isReadOnly()" [withAll]=false />
                  <okr-error-note [errors]="typeErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="latitudeI18n()" [value]="latitude()" (valueChange)="onFieldChange('latitude', $event)" [mask]="latitudeMask" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="latitudeErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="longitudeI18n()" [value]="longitude()" (valueChange)="onFieldChange('longitude', $event)" [mask]="longitudeMask" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="longitudeErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="placeIdI18n()" [value]="placeId()" (valueChange)="onFieldChange('placeId', $event)" [copyable]="true" [mask]="caseInsensitiveWordMask" [readOnly]="isReadOnly()" [showHelper]=true />
                  <okr-error-note [errors]="placeIdErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="what3wordsI18n()" [value]="what3words()" (valueChange)="onFieldChange('what3words', $event)" [copyable]="true" [mask]="what3wordMask" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" [showHelper]=true />
                  <okr-error-note [errors]="what3wordsErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="seaLevelI18n()" [value]="seaLevel()" (valueChange)="onFieldChange('seaLevel', $event)" [maxLength]=4 [showHelper]=true [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="seaLevelErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="speedI18n()" [value]="speed()" (valueChange)="onFieldChange('speed', $event)" [maxLength]=5 [showHelper]=true [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="speedErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="directionI18n()" [value]="direction()" (valueChange)="onFieldChange('direction', $event)" [maxLength]=4 [readOnly]="isReadOnly()" [showHelper]=true />
                  <okr-error-note [errors]="directionErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="distanceI18n()" [value]="distance()" (valueChange)="onFieldChange('distance', $event)" [maxLength]=6 [readOnly]="isReadOnly()" [showHelper]=true />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <!---------------------------------------------------
          PROPERTIES: general key/value data, e.g. the BFS number of a municipality (spec 1.136)
          --------------------------------------------------->
        <okr-property-list
          [properties]="properties()"
          (propertiesChange)="onFieldChange('properties', $event)"
          [i18n]="propertiesI18n()"
          [keyOptions]="propertyKeys()"
          [readOnly]="isReadOnly()"
          [reorderable]="false" />

        <!---------------------------------------------------
          TAG, NOTES
          --------------------------------------------------->
        @if(hasRole('privileged')) {
          <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
        }

        @if(hasRole('admin')) {
          <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="notesErrors()" />
        }
      </form>
    }
`
})
export class LocationForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly nameLength = NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  // inputs
  public readonly formData = model.required<LocationModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  public readonly types = input.required<CategoryListModel>();
  public readonly allTags = input.required<string>();
  public readonly tenantId = input.required<string>();
  public readonly readOnly = input(true);
  public readonly i18n = input.required<LocationFormI18n>();
  /** a shared place (municipality, city, region …) is a `system` doc: read-only for every user, operators included */
  protected isShared = computed(() => { const l = this.formData(); return !!l?.tenants && isSharedPlace(l); });
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()) || this.isShared());

 // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();

  // The suite needs the tenant id and the tags, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: LocationModel) =>
    locationValidations(model, this.tenantId(), this.allTags());
  protected readonly locationForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));

  constructor() { effect(() => this.valid.emit(this.locationForm().valid())); }

  // validation and errors
  private readonly validationResult = vestErrors(this.locationForm);
  protected typeErrors = computed(() => this.validationResult().getErrors('type'));
  protected seaLevelErrors = computed(() => this.validationResult().getErrors('seaLevel'));
  protected speedErrors = computed(() => this.validationResult().getErrors('speed'));
  protected directionErrors = computed(() => this.validationResult().getErrors('direction'));
  protected latitudeErrors = computed(() => this.validationResult().getErrors('latitude'));
  protected longitudeErrors = computed(() => this.validationResult().getErrors('longitude'));
  protected notesErrors = computed(() => this.validationResult().getErrors('notes'));
  protected placeIdErrors = computed(() => this.validationResult().getErrors('placeId'));
  protected what3wordsErrors = computed(() => this.validationResult().getErrors('what3words'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));

  // fields
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly locationType = computed(() => this.formData()?.type ?? 'geomarker');
  protected readonly latitude = computed(() => this.formData()?.latitude + '');
  protected readonly longitude = computed(() => this.formData()?.longitude + '');
  protected readonly placeId = computed(() => this.formData()?.placeId ?? '');
  protected readonly what3words = computed(() => this.formData()?.what3words ?? '');
  protected readonly seaLevel = computed(() => this.formData()?.seaLevel ?? 0);
  protected readonly speed = computed(() => this.formData()?.speed ?? 0);
  protected readonly direction = computed(() => this.formData()?.direction ?? 0);
  protected readonly distance = computed(() => this.formData()?.distance ?? 0);
  protected readonly tags = computed(() => this.formData()?.tags ?? '');
  protected readonly notes = computed(() => this.formData()?.notes ?? '');
  // legacy documents have no `properties` (Firestore reads skip model defaults)
  protected readonly properties = computed(() => this.formData()?.properties ?? []);
  protected okey = computed(() => this.formData().okey ?? '');

  // one pin, unless both coordinates are 0 (a location that was never placed)
  protected readonly markers = computed((): MapMarker[] => {
    const lat = Number(this.formData()?.latitude ?? 0);
    const lng = Number(this.formData()?.longitude ?? 0);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return [];
    return [{ lat, lng }];
  });
  protected readonly swissView = { lat: 46.8, lng: 8.23, zoom: 7 };

  // passing constants to template
  protected what3wordMask = What3WordMask;
  protected longitudeMask = LongitudeMask;
  protected latitudeMask = LatitudeMask;
  protected caseInsensitiveWordMask = CaseInsensitiveWordMask;

  // i18n computed getters
  protected okeyI18n = computed(() => ({
    name: 'okey',
    label: this.i18n().okey_label(),
    placeholder: this.i18n().okey_placeholder(),
    helper: this.i18n().okey_helper()
  } as TextInputI18n));

  protected nameI18n = computed(() => ({
    name: 'name',
    label: this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper: this.i18n().name_helper()
  } as TextInputI18n));

  protected latitudeI18n = computed(() => ({
    name: 'latitude',
    label: this.i18n().latitude_label(),
    placeholder: this.i18n().latitude_placeholder(),
    helper: this.i18n().latitude_helper()
  } as TextInputI18n));

  protected longitudeI18n = computed(() => ({
    name: 'longitude',
    label: this.i18n().longitude_label(),
    placeholder: this.i18n().longitude_placeholder(),
    helper: this.i18n().longitude_helper()
  } as TextInputI18n));

  protected placeIdI18n = computed(() => ({
    name: 'placeId',
    label: this.i18n().placeId_label(),
    placeholder: this.i18n().placeId_placeholder(),
    helper: this.i18n().placeId_helper()
  } as TextInputI18n));

  protected what3wordsI18n = computed(() => ({
    name: 'what3words',
    label: this.i18n().what3words_label(),
    placeholder: this.i18n().what3words_placeholder(),
    helper: this.i18n().what3words_helper()
  } as TextInputI18n));

  protected seaLevelI18n = computed(() => ({
    name: 'seaLevel',
    label: this.i18n().seaLevel_label(),
    placeholder: this.i18n().seaLevel_placeholder(),
    helper: this.i18n().seaLevel_helper()
  } as NumberInputI18n));

  protected speedI18n = computed(() => ({
    name: 'speed',
    label: this.i18n().speed_label(),
    placeholder: this.i18n().speed_placeholder(),
    helper: this.i18n().speed_helper()
  } as NumberInputI18n));

  protected directionI18n = computed(() => ({
    name: 'direction',
    label: this.i18n().direction_label(),
    placeholder: this.i18n().direction_placeholder(),
    helper: this.i18n().direction_helper()
  } as NumberInputI18n));

  protected distanceI18n = computed(() => ({
    name: 'distance',
    label: this.i18n().distance_label(),
    placeholder: this.i18n().distance_placeholder(),
    helper: this.i18n().distance_helper()
  } as NumberInputI18n));

  protected notesI18n = computed(() => ({
    name: 'notes',
    label: this.i18n().notes_label(),
    placeholder: this.i18n().notes_placeholder()
  } as TextareaInputI18n));

  protected propertiesI18n = computed(() => ({
    title: this.i18n().properties_title(),
    empty: this.i18n().properties_empty(),
    keyLabel: this.i18n().properties_key(),
    valueLabel: this.i18n().properties_value(),
    add: this.i18n().properties_add()
  } as PropertyListI18n));

  // the key is picked, never typed: the free key field would mask it to lowercase and could not produce bfsNr
  protected propertyKeys = computed((): PropertyKeyOption[] => [
    ...SHARED_PLACE_PROPERTY_KEYS.map((key) => ({ key, label: this.i18n()[`property_${key}`]() })),
    { key: LOCATION_PROPERTY_BFS_STATUS, label: this.i18n().properties_bfsStatus() }
  ]);

  /******************************* actions *************************************** */
  protected onFieldChange(fieldName: string, fieldValue: string | number | boolean | BaseProperty[]): void {
    this.dirty.emit(true);
    if (fieldName === 'what3words') {
      const value = fieldValue as string;
      if (value.startsWith('///')) {
        fieldValue = value.substring(3); // strip the leading ///
      }
    }
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected onPinMove(at: GeoCoordinates): void {
    if (this.isReadOnly()) return;
    this.onFieldChange('latitude', at.lat);
    this.onFieldChange('longitude', at.lng);
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
