import { afterNextRender, Component, DestroyRef, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { IonButton, IonSpinner, ModalController } from '@ionic/angular';

import { dismissOverlay } from '@okr/shared-util-angular';
import { JournalI18n, Map3dCamera, map3dCameras, Map3dPoint, Map3dStop, map3dTour } from '@okr/travel-journal-util';

import { Google3dMap, loadGoogle3d } from './journal-google3d';

const FLY_MS = 6000;
const STAY_MS = 1500;

/**
 * The journal in Google's photorealistic 3D map (spec 1.126 §7.4), opened as a full-screen modal: the travelled line, a marker
 * per footprint and a flight from stop to stop. Google is contacted only when somebody opens it, and every opening is
 * one billed map load. Needs the network; nothing is stored.
 */
@Component({
  selector: 'okr-journal-map3d',
  imports: [IonButton, IonSpinner],
  styles: [`
    :host { display: block; position: relative; width: 100%; height: 100%; background: #0b1d33; }
    .map { position: absolute; inset: 0; }
    /* Google's own buttons sit on the right, its logo at the bottom left: both stay free */
    .bar { position: absolute; top: calc(8px + env(safe-area-inset-top)); left: calc(10px + env(safe-area-inset-left)); right: 72px;
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px; pointer-events: none; }
    .bar ion-button { pointer-events: auto; }
    .title { flex-basis: 100%; color: #fff; font-size: 1.1rem; text-shadow: 0 1px 4px rgba(0,0,0,.9); }
    .message { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
      padding: 24px; color: #fff; text-align: center; pointer-events: none; }
  `],
  template: `
    <div class="map" #map></div>
    @if (state() !== 'ready') {
      <div class="message" role="status">
        @if (state() === 'loading') { <ion-spinner color="light" /> }
        {{ state() === 'loading' ? i18n().map3d_loading() : i18n().map3d_error() }}
      </div>
    }
    <div class="bar">
      <ion-button size="small" color="light" (click)="close()">{{ i18n().map3d_close() }}</ion-button>
      @if (state() === 'ready') {
        @if (tour().length > 1) {
          <ion-button size="small" (click)="playing() ? stop() : play()">{{ playing() ? i18n().map3d_stop() : i18n().map3d_play() }}</ion-button>
        }
        <ion-button size="small" color="light" [attr.aria-pressed]="names()" (click)="toggleNames()">
          {{ names() ? i18n().map3d_names_off() : i18n().map3d_names_on() }}
        </ion-button>
      }
      <div class="title" aria-live="polite">{{ caption() }}</div>
    </div>
  `,
})
export class JournalMap3d {
  private readonly modalController = inject(ModalController);
  private readonly container = viewChild.required<ElementRef<HTMLElement>>('map');

  /** At least one; in travel order. */
  public readonly stops = input.required<Map3dStop[]>();
  public readonly path = input<Map3dPoint[]>([]);
  public readonly apiKey = input.required<string>();
  public readonly language = input('de');
  /** Ground heights of the stops; never rejects, unknown ones are null. */
  public readonly heights = input.required<() => Promise<(number | null)[]>>();
  public readonly i18n = input.required<JournalI18n>();

  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly playing = signal(false);
  protected readonly names = signal(false);
  protected readonly caption = signal('');
  protected readonly tour = signal<number[]>([]);

  private map?: Google3dMap;
  private cameras: Map3dCamera[] = [];
  private current = 0;
  private destroyed = false;
  /** Every new flight or stop makes the running one outdated. */
  private flight = 0;

  public constructor() {
    afterNextRender(() => void this.start());
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.flight++;
      this.map?.remove();
      this.map = undefined;
    });
  }

  protected async close(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'close');
  }

  protected toggleNames(): void {
    this.names.update((on) => !on);
    if (this.map) this.map.mode = this.names() ? 'HYBRID' : 'SATELLITE';
  }

  protected stop(): void {
    this.flight++;
    this.playing.set(false);
    this.map?.stopCameraAnimation();
  }

  /** From the current stop on; at the last one from the beginning. */
  protected async play(): Promise<void> {
    const tour = this.tour();
    const flight = ++this.flight;
    this.playing.set(true);
    const rest = tour.filter((i) => i > this.current);
    for (const index of rest.length > 0 ? rest : tour) {
      this.flyTo(index);
      await new Promise((resolve) => setTimeout(resolve, FLY_MS + STAY_MS));
      if (flight !== this.flight) return;
    }
    this.playing.set(false);
  }

  private flyTo(index: number): void {
    this.current = index;
    this.caption.set(this.stops()[index].title);
    this.map?.flyCameraTo({ endCamera: this.cameras[index], durationMillis: FLY_MS });
  }

  private async start(): Promise<void> {
    const stops = this.stops();
    try {
      const [lib, heights] = await Promise.all([loadGoogle3d(this.apiKey(), this.language()), this.heights()()]);
      if (this.destroyed) return;
      this.cameras = map3dCameras(stops, heights);
      this.tour.set(map3dTour(stops));
      const map = new lib.Map3DElement({ ...this.cameras[0], mode: 'SATELLITE' });
      map.style.cssText = 'display:block;width:100%;height:100%';
      map.addEventListener('gmp-error', () => this.fail());
      // whoever moves the map takes over from the flight
      map.addEventListener('pointerdown', () => { if (this.playing()) this.stop(); });
      map.addEventListener('wheel', () => { if (this.playing()) this.stop(); }, { passive: true });
      if (this.path().length > 1) {
        map.append(new lib.Polyline3DElement({
          path: this.path(), strokeColor: '#ff7a3d', outerColor: '#ffffff', strokeWidth: 8, outerWidth: 0.3,
          altitudeMode: 'CLAMP_TO_GROUND', drawsOccludedSegments: true, geodesic: true,
        }));
      }
      stops.forEach((stop, index) => {
        const marker = new lib.Marker3DInteractiveElement({
          position: { lat: stop.lat, lng: stop.lng, altitude: 60 }, altitudeMode: 'RELATIVE_TO_GROUND', extruded: true, label: stop.title,
        });
        marker.addEventListener('gmp-click', () => {
          this.stop();
          this.flyTo(index);
        });
        map.append(marker);
      });
      this.map = map;
      this.container().nativeElement.append(map);
      this.caption.set(stops[0].title);
      this.state.set('ready');
    } catch (error) {
      console.warn('JournalMap3d: the 3D map did not start', error);
      if (!this.destroyed) this.fail();
    }
  }

  private fail(): void {
    this.stop();
    this.map?.remove();
    this.map = undefined;
    this.caption.set('');
    this.state.set('error');
  }
}
