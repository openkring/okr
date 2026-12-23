import { Component, inject, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import {
  IonButtons, IonContent, IonHeader, IonLabel, IonMenuButton, IonSegment, IonSegmentButton, IonTitle, IonToolbar
} from '@ionic/angular';

import { FlightTrackerTracking } from './flighttracker-tracking';
import { FlightTrackerStore } from './flighttracker.store';

type FlightTrackerView = 'traffic' | 'tracking';

/**
 * The live map of adsb.lol over Switzerland, without its side panel. The host must be in the app's `frame-src` (firebase.json).
 * OpenSky's own map cannot be framed (X-Frame-Options: DENY).
 */
const TRAFFIC_MAP_URL = 'https://adsb.lol/?lat=46.8&lon=8.2&zoom=8&hideSidebar';

/** The flight tracker page: all air traffic on an embedded map, or one flight followed by its number. */
@Component({
  selector: 'okr-flighttracker-search',
  standalone: true,
  providers: [FlightTrackerStore],
  styles: [`
    iframe { display: block; width: 100%; height: 100%; border: none; }
  `],
  imports: [
    FlightTrackerTracking,
    IonHeader, IonToolbar, IonTitle, IonButtons, IonMenuButton, IonSegment, IonSegmentButton, IonLabel, IonContent
  ],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.i18n.title() }}</ion-title>
      </ion-toolbar>
      <ion-toolbar color="light">
        <ion-segment [value]="view()" (ionChange)="onViewChange($event)">
          <ion-segment-button value="traffic"><ion-label>{{ store.i18n.traffic() }}</ion-label></ion-segment-button>
          <ion-segment-button value="tracking"><ion-label>{{ store.i18n.tracking() }}</ion-label></ion-segment-button>
        </ion-segment>
      </ion-toolbar>
    </ion-header>

    <ion-content [scrollY]="view() === 'tracking'">
      @if (view() === 'traffic') {
        <iframe
          [src]="trafficMapUrl"
          [title]="store.i18n.traffic()"
          sandbox="allow-scripts allow-same-origin allow-popups"
          referrerpolicy="no-referrer"
          allow="fullscreen">
        </iframe>
      } @else {
        <okr-flighttracker-tracking />
      }
    </ion-content>
  `
})
export class FlightTrackerSearch {
  protected readonly store = inject(FlightTrackerStore);
  protected readonly view = signal<FlightTrackerView>('traffic');
  /** a constant of this file, never user input */
  protected readonly trafficMapUrl = inject(DomSanitizer).bypassSecurityTrustResourceUrl(TRAFFIC_MAP_URL);

  protected onViewChange(event: CustomEvent): void {
    this.view.set(event.detail.value === 'tracking' ? 'tracking' : 'traffic');
  }
}
