import { Component, computed, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { switchMap } from 'rxjs';
import {
  AlertController, IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonListHeader, IonNote, ModalController,
} from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { LocationModel, UserCollection } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { AlertService, okrPrompt } from '@okr/shared-util-angular';
import { LocationService } from '@okr/location-data-access';
import { formatCoordinates, parseCoordinates } from '@okr/location-util';
import { WeatherPlaceService } from '@okr/weather-data-access';
import { MAX_WEATHER_PLACES, WEATHER_PAGE_I18N_KEYS, addWeatherPlace } from '@okr/weather-util';

const WEATHER_TAG = '@tag.weather';

/**
 * «Orte ändern» of the weather page: the user's places, each a segment of the page. A list manager,
 * not an edit form: every tap saves (`users/{uid}.weatherLocationKeys`), so there is no
 * change-confirmation. A place comes from the location selector, from typed or pasted coordinates,
 * or from a tap on the map; the last two create a location of the tenant. A new place is handed to
 * `addWeatherPlace`, which tags it for the forecast and fetches its weather at once.
 */
@Component({
  selector: 'okr-weather-places-modal',
  standalone: true,
  imports: [SvgIconPipe, Header, IonContent, IonList, IonListHeader, IonItem, IonLabel, IonButton, IonIcon, IonNote],
  styles: [`
    .hint { display: block; padding: 8px 16px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 16px 16px; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.places_title() }" [isModal]="true" />
    <ion-content>
      <ion-note class="hint">{{ i18n.places_hint() }}</ion-note>
      <ion-list lines="full">
        @for (place of places(); track place.key) {
          <ion-item>
            <ion-icon slot="start" src="{{ 'location' | svgIcon }}" />
            <ion-label>{{ place.label }}</ion-label>
            <ion-button slot="end" fill="clear" color="medium" [disabled]="busy()"
              [attr.aria-label]="i18n.places_remove()" (click)="remove(place.key)">
              <ion-icon slot="icon-only" src="{{ 'cancel-circle' | svgIcon }}" />
            </ion-button>
          </ion-item>
        } @empty {
          <ion-item><ion-label color="medium">{{ i18n.places_empty() }}</ion-label></ion-item>
        }
      </ion-list>
      <ion-list-header><ion-label>{{ i18n.places_add() }}</ion-label></ion-list-header>
      <div class="actions">
        <ion-button fill="outline" [disabled]="busy()" (click)="addFromList()">
          <ion-icon slot="start" src="{{ 'list' | svgIcon }}" />{{ i18n.from_list() }}
        </ion-button>
        <ion-button fill="outline" [disabled]="busy()" (click)="addFromCoordinates()">
          <ion-icon slot="start" src="{{ 'create_edit' | svgIcon }}" />{{ i18n.from_coordinates() }}
        </ion-button>
        <ion-button fill="outline" [disabled]="busy()" (click)="addFromMap()">
          <ion-icon slot="start" src="{{ 'map' | svgIcon }}" />{{ i18n.from_map() }}
        </ion-button>
      </div>
    </ion-content>
  `,
})
export class WeatherPlacesModal {
  private readonly appStore = inject(AppStore);
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly locationService = inject(LocationService);
  private readonly modelSelect = inject(ModelSelectService);
  private readonly placeService = inject(WeatherPlaceService);
  private readonly alertController = inject(AlertController);
  private readonly modalController = inject(ModalController);
  private readonly alertService = inject(AlertService);
  private readonly i18nService = inject(I18nService);

  /** The segments the page showed when the dialog opened. */
  public readonly initialKeys = input<string[]>([]);
  /** Told about every saved list, so the page's bar follows at once. */
  public readonly keysChanged = input<(keys: string[]) => void>(() => undefined);

  protected readonly i18n = this.i18nService.translateAll(WEATHER_PAGE_I18N_KEYS);
  protected readonly busy = signal(false);
  private readonly edited = signal<string[] | undefined>(undefined);
  protected readonly keys = computed(() => this.edited() ?? this.initialKeys());

  private readonly created = signal<LocationModel[]>([]);
  private readonly read = toSignal(toObservable(this.keys).pipe(
    switchMap((keys) => this.locationService.readMany(keys))), { initialValue: [] as LocationModel[] });
  protected readonly places = computed(() => this.keys().map((key) => ({
    key,
    label: [...this.read(), ...this.created()].find((l) => l.okey === key)?.name || key,
  })));

  protected async remove(key: string): Promise<void> {
    await this.save(this.keys().filter((k) => k !== key));
  }

  protected async addFromList(): Promise<void> {
    const result = await this.modelSelect.selectLocation('', true, false, false);
    if (result?.kind !== 'predefined' || !result.location.okey) return;
    await this.add(result.location.okey);
  }

  protected async addFromCoordinates(): Promise<void> {
    const text = await okrPrompt(this.alertController, this.i18n.coordinates_title(), this.i18n.coordinates_hint(),
      this.i18n.ok(), this.i18n.cancel(), undefined, 'text');
    if (text === undefined) return;
    const position = parseCoordinates(text);
    if (!position) { await this.alertService.showToast(this.i18n.coordinates_invalid()); return; }
    await this.createAndAdd(position.latitude, position.longitude);
  }

  protected async addFromMap(): Promise<void> {
    const { WeatherPlaceMapModal } = await import('./weather-place-map.modal');
    const modal = await this.modalController.create({
      component: WeatherPlaceMapModal,
      componentProps: { start: this.mapStart() },
      cssClass: 'modal-fullscreen',
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<{ latitude: number; longitude: number }>();
    if (role !== 'confirm' || !data) return;
    await this.createAndAdd(data.latitude, data.longitude);
  }

  /** The map opens on the first place with coordinates, else over Switzerland. */
  private mapStart(): { lat: number; lng: number; zoom: number } {
    const first = this.read().find((l) => l.latitude || l.longitude);
    return first ? { lat: first.latitude, lng: first.longitude, zoom: 9 } : { lat: 46.8, lng: 8.23, zoom: 7 };
  }

  /** Asks for a name and stores the coordinates as a weather place of the tenant. */
  private async createAndAdd(latitude: number, longitude: number): Promise<void> {
    if (this.isFull()) return;
    const coordinates = formatCoordinates(latitude, longitude);
    const name = (await okrPrompt(this.alertController, this.i18n.name_title(), this.i18n.name_placeholder(),
      this.i18n.ok(), this.i18n.cancel(), coordinates, 'text'))?.trim();
    if (name === undefined) return;
    const location = new LocationModel(this.env.tenantId);
    location.name = name || coordinates;
    location.latitude = latitude;
    location.longitude = longitude;
    location.tags = WEATHER_TAG;
    this.busy.set(true);
    try {
      const key = await this.locationService.create(location, this.appStore.currentUser(), true);
      if (!key) return;
      this.created.update((list) => [...list, { ...location, okey: key }]);
      await this.add(key);
    } finally {
      this.busy.set(false);
    }
  }

  private isFull(): boolean {
    if (this.keys().length < MAX_WEATHER_PLACES) return false;
    void this.alertService.showToast(this.i18n.full());
    return true;
  }

  /** Lets the server tag and fetch the place first: a place it refuses (a private address) is not added. */
  private async add(key: string): Promise<void> {
    if (this.keys().includes(key) || this.isFull()) return;
    this.busy.set(true);
    try {
      let status: string;
      try {
        status = await this.placeService.addPlace(key);
      } catch (error) {
        const code = (error as { code?: string })?.code ?? '';
        if (code.endsWith('failed-precondition') || code.endsWith('permission-denied') || code.endsWith('not-found')) {
          await this.alertService.showToast(this.i18n.not_shared());
          return;
        }
        status = 'failed';
      }
      await this.save(addWeatherPlace(this.keys(), key));
      if (status === 'failed') await this.alertService.showToast(this.i18n.fetch_error());
    } finally {
      this.busy.set(false);
    }
  }

  private async save(keys: string[]): Promise<void> {
    const uid = this.appStore.currentUser()?.okey;
    if (!uid) return;
    // updateFields shows the error itself and answers undefined
    if (!await this.firestoreService.updateFields(UserCollection, uid, { weatherLocationKeys: keys }, this.i18n.save_error())) return;
    this.edited.set(keys);
    this.keysChanged()(keys);
  }
}
