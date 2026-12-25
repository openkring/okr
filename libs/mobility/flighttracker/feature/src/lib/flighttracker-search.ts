import { Component, inject, signal } from '@angular/core';
import {
  IonButtons, IonContent, IonHeader, IonLabel, IonMenuButton, IonSegment, IonSegmentButton, IonTitle, IonToolbar
} from '@ionic/angular';

import { FlightTrackerTracking } from './flighttracker-tracking';
import { FlightTrackerTraffic } from './flighttracker-traffic';
import { FlightTrackerStore } from './flighttracker.store';

type FlightTrackerView = 'traffic' | 'tracking';

/** The flight tracker page: all air traffic on a map, or one flight followed by its number. */
@Component({
  selector: 'okr-flighttracker-search',
  standalone: true,
  providers: [FlightTrackerStore],
  imports: [
    FlightTrackerTracking, FlightTrackerTraffic,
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
        <okr-flighttracker-traffic [active]="inFront()" />
      } @else {
        <okr-flighttracker-tracking />
      }
    </ion-content>
  `
})
export class FlightTrackerSearch {
  protected readonly store = inject(FlightTrackerStore);
  protected readonly view = signal<FlightTrackerView>('traffic');
  /** false while another page covers this one: Ionic keeps it alive, and the map must not go on asking for positions */
  protected readonly inFront = signal(true);

  public ionViewWillEnter(): void {
    this.inFront.set(true);
  }

  public ionViewWillLeave(): void {
    this.inFront.set(false);
  }

  protected onViewChange(event: CustomEvent): void {
    this.view.set(event.detail.value === 'tracking' ? 'tracking' : 'traffic');
  }
}
