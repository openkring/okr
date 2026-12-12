import { Component, computed, input, output, signal } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonIcon, IonLabel, IonNote, IonSelect, IonSelectOption } from '@ionic/angular';

import { HeroConfig, LocationModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, NumberInput, NumberInputI18n } from '@okr/shared-ui';
import { applyHeroZoomLocation, getFieldErrors, HERO_ZOOM_RANGES, HeroEditorI18n, SectionErrors } from '@okr/cms-section-util';

type ZoomField = keyof typeof HERO_ZOOM_RANGES;
/** what the renderer takes while a setting is absent (shown as placeholder) */
const ZOOM_DEFAULTS: Record<ZoomField, string> = { zoom: '16.4', pitch: '62', bearing: '-25' };

/**
 * The settings of the zoom hero (spec 1.216), in the hero editor's cover panel while the variant «Zoom» is chosen: the location the
 * background flies to (picked from the tenant's locations, as the weather section does) and, behind «Für Fortgeschrittene», the final
 * zoom, tilt and rotation of the camera. Picking a location stores its key plus a snapshot of name and coordinates (`applyHeroZoomLocation`).
 */
@Component({
  selector: 'okr-hero-zoom-panel',
  standalone: true,
  imports: [SvgIconPipe, ErrorNote, NumberInput, IonButton, IonCard, IonCardContent, IonIcon, IonLabel, IonNote, IonSelect, IonSelectOption],
  styles: [`
    .note { display: block; margin-top: 6px; font-size: 0.85rem; }
    .custom { display: flex; align-items: center; justify-content: space-between; }
  `],
  template: `
    @let t = i18n();
    <ion-card>
      <ion-card-content>
        <ion-select [label]="t.hero_editor_zoom_location()" labelPlacement="stacked" [value]="locationKey()" [disabled]="readOnly()"
          [placeholder]="t.hero_editor_zoom_locationHelper()" (ionChange)="setLocation($event.detail.value)">
          @for (loc of locations(); track loc.okey) {
            <ion-select-option [value]="loc.okey">{{ loc.name }}</ion-select-option>
          }
        </ion-select>
        @if (locations().length === 0) { <ion-note class="note">{{ t.hero_editor_zoom_noLocations() }}</ion-note> }
        <okr-error-note [errors]="locationErrors()" />
        <ion-note class="note">{{ t.hero_editor_zoom_imageHint() }}</ion-note>
      </ion-card-content>
    </ion-card>

    @if (config().zoom) {
    <ion-card>
      <ion-card-content class="custom">
        <ion-label>
          <strong>{{ t.hero_editor_advanced_title() }}</strong>
          <ion-note class="note">{{ t.hero_editor_zoom_advancedHelper() }}</ion-note>
        </ion-label>
        <ion-button fill="clear" size="small" [attr.aria-expanded]="advancedShown()" [attr.aria-label]="t.hero_editor_advanced_title()" (click)="advancedOpen.set(!advancedShown())">
          <ion-icon slot="icon-only" src="{{ (advancedShown() ? 'chevron-up' : 'chevron-down') | svgIcon }}" aria-hidden="true" />
        </ion-button>
      </ion-card-content>
      @if (advancedShown()) {
        <ion-card-content>
          <okr-number-input [i18n]="zoomI18n()" [value]="zoom().zoom!" (valueChange)="setNumber('zoom', $event)"
            [maxLength]="4" [min]="ranges.zoom.min" [max]="ranges.zoom.max" [showHelper]="true" [readOnly]="readOnly()" />
          <okr-error-note [errors]="errorsFor('zoom.zoom')" />
          <okr-number-input [i18n]="pitchI18n()" [value]="zoom().pitch!" (valueChange)="setNumber('pitch', $event)"
            [maxLength]="3" [min]="ranges.pitch.min" [max]="ranges.pitch.max" [showHelper]="true" [readOnly]="readOnly()" />
          <okr-error-note [errors]="errorsFor('zoom.pitch')" />
          <okr-number-input [i18n]="bearingI18n()" [value]="zoom().bearing!" (valueChange)="setNumber('bearing', $event)"
            [maxLength]="4" [min]="ranges.bearing.min" [max]="ranges.bearing.max" [showHelper]="true" [readOnly]="readOnly()" />
          <okr-error-note [errors]="errorsFor('zoom.bearing')" />
        </ion-card-content>
      }
    </ion-card>
    }
  `,
})
export class HeroZoomPanel {
  // inputs
  public readonly config = input.required<HeroConfig>();
  /** the tenant's locations the hero can fly to */
  public readonly locations = input<LocationModel[]>([]);
  public readonly errors = input<SectionErrors>({});
  public readonly readOnly = input(false);
  public readonly i18n = input.required<HeroEditorI18n>();

  // outputs
  public readonly configChange = output<HeroConfig>();

  /** the inputs are bound to the ranges the Vest suite enforces */
  protected readonly ranges = HERO_ZOOM_RANGES;

  protected readonly zoom = computed(() => this.config().zoom ?? ({} as Partial<NonNullable<HeroConfig['zoom']>>));
  protected readonly locationKey = computed(() => this.config().zoom?.locationKey ?? '');
  protected readonly locationErrors = computed(() => ['zoom.locationKey', 'zoom.latitude', 'zoom.longitude'].flatMap((field) => this.errorsFor(field)));
  protected readonly advancedOpen = signal(false);
  /** open by itself while a setting is stored or one of the fields holds an error: what is set or wrong is never hidden */
  protected readonly advancedShown = computed(() => {
    const zoom = this.config().zoom;
    const set = zoom?.zoom !== undefined || zoom?.pitch !== undefined || zoom?.bearing !== undefined;
    return this.advancedOpen() || set || (['zoom.zoom', 'zoom.pitch', 'zoom.bearing'] as const).some((field) => this.errorsFor(field).length > 0);
  });

  protected readonly zoomI18n = computed(() => this.numberI18n('zoom', this.i18n().hero_editor_zoom_zoomLabel(), this.i18n().hero_editor_zoom_zoomHelper()));
  protected readonly pitchI18n = computed(() => this.numberI18n('pitch', this.i18n().hero_editor_zoom_pitchLabel(), this.i18n().hero_editor_zoom_pitchHelper()));
  protected readonly bearingI18n = computed(() => this.numberI18n('bearing', this.i18n().hero_editor_zoom_bearingLabel(), this.i18n().hero_editor_zoom_bearingHelper()));

  private numberI18n(name: ZoomField, label: string, helper: string): NumberInputI18n {
    return { name: `heroZoom-${name}`, label, placeholder: ZOOM_DEFAULTS[name], helper };
  }

  /************************************** changes *********************************************** */
  protected setLocation(key: unknown): void {
    const location = this.locations().find((l) => l.okey === key);
    if (location && location.okey !== this.locationKey()) this.configChange.emit(applyHeroZoomLocation(this.config(), location));
  }

  /** an emptied field removes the setting: the renderer takes its default again */
  protected setNumber(field: ZoomField, value: number | null | undefined): void {
    const zoom = this.config().zoom;
    if (!zoom) return;
    const next = typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    if (next === zoom[field]) return;
    const { [field]: _old, ...rest } = zoom;   // eslint-disable-line @typescript-eslint/no-unused-vars
    this.configChange.emit({ ...this.config(), zoom: next === undefined ? rest : { ...rest, [field]: next } as NonNullable<HeroConfig['zoom']> });
  }

  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }
}
