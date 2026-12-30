import { Component, DestroyRef, inject, input, signal } from '@angular/core';
import { IonButton, IonContent, IonIcon, IonItem, IonLabel } from '@ionic/angular';

import { isShareCancel } from '@okr/mobility-tracker-util';
import { ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header, Spinner } from '@okr/shared-ui';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { needsFreshTap, saveExportFile } from '@okr/shared-util-angular';

import { TripExportForm } from '@okr/trip-ui';
import { isConnectionError, newTripExportFormData, TRIP_EXPORT_I18N_KEYS, TripExportFormData, TripExportI18n } from '@okr/trip-util';

import { TripExportFile, TripExportService } from './trip-export.service';

/**
 * Choose what goes into the Logbuch export and download it (spec 1.252). A tool, not an edit dialog: nothing stored
 * changes, so there is no change confirmation. Does not provide TripStore, which would open its own trip listeners.
 */
@Component({
  selector: 'okr-trip-export-modal',
  standalone: true,
  imports: [SvgIconPipe, Header, Spinner, TripExportForm, IonContent, IonButton, IonIcon, IonItem, IonLabel],
  styles: [`
    .waiting { height: 200px; }
    .centered { text-align: center; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    <ion-content class="ion-no-padding">
      @switch (state()) {
        @case ('form') {
          <okr-trip-export-form [(formData)]="formData" [i18n]="i18n" [currentYear]="currentYear"
            (valid)="formValid.set($event)" (boatSelectClicked)="selectBoat()" (personSelectClicked)="selectPerson()" />
          @if (message(); as message) {
            <ion-item lines="none" role="alert">
              <ion-label color="danger" class="ion-text-wrap">{{ message }}</ion-label>
            </ion-item>
          }
          <div class="ion-padding">
            <ion-button expand="block" [disabled]="!formValid()" (click)="download()">
              <ion-icon slot="start" src="{{'download' | svgIcon }}" />
              {{ i18n.download() }}
            </ion-button>
          </div>
        }
        @case ('loading') {
          <div class="ion-padding centered" role="status">
            <div class="waiting"><okr-spinner /></div>
            <p>{{ i18n.preparing() }}</p>
          </div>
        }
        @case ('ready') {
          <div class="ion-padding centered">
            <p>{{ i18n.ready() }}</p>
            <ion-button expand="block" (click)="saveFile()">
              <ion-icon slot="start" src="{{'download' | svgIcon }}" />
              {{ i18n.save_file() }}
            </ion-button>
          </div>
        }
      }
    </ion-content>
  `
})
export class TripExportModal {
  private readonly tripExportService = inject(TripExportService);
  private readonly modelSelectService = inject(ModelSelectService);

  // inputs
  /** the Logbuch list that is open (a `trip_type` value) */
  public readonly listId = input.required<string>();

  protected readonly i18n = inject(I18nService).translateAll(TRIP_EXPORT_I18N_KEYS) as TripExportI18n;
  protected readonly currentYear = Number(getTodayStr(DateFormat.Year));

  // signals
  protected readonly state = signal<'form' | 'loading' | 'ready'>('form');
  protected readonly message = signal('');
  protected readonly formValid = signal(false);
  protected readonly formData = signal<TripExportFormData>(newTripExportFormData(this.currentYear));

  private file: TripExportFile | undefined;
  private isSaving = false;
  private isClosed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.isClosed = true));
  }

  /** The component lives on until the closing animation ends; a load that finishes meanwhile must not save a file. */
  public ionViewWillLeave(): void {
    this.isClosed = true;
  }

  /******************************* actions *************************************** */
  protected async download(): Promise<void> {
    if (!this.formValid() || this.state() !== 'form') return;
    this.message.set('');
    this.state.set('loading');
    try {
      const file = await this.tripExportService.build(this.formData(), this.listId(), this.i18n);
      if (this.isClosed) return;
      if (!file) {
        this.showForm(this.i18n.empty());
      } else if (needsFreshTap()) {
        // iOS opens the share sheet only from a fresh tap; the one on «Herunterladen» is too old by now
        this.file = file;
        this.state.set('ready');
      } else {
        await this.save(file);
      }
    } catch (error) {
      this.showError(error);
    }
  }

  protected async saveFile(): Promise<void> {
    const file = this.file;
    if (!file || this.isSaving) return;
    this.isSaving = true; // a second tap must not open a second share sheet
    try {
      // closed the share sheet: the file stays ready
      if (await this.save(file)) this.file = undefined;
    } catch (error) {
      if (isShareCancel(error)) return; // the native share sheet reports the same as an error
      this.file = undefined;
      this.showError(error);
    } finally {
      this.isSaving = false;
    }
  }

  protected async selectBoat(): Promise<void> {
    const boat = await this.modelSelectService.selectResourceAvatar('okBoat', undefined, this.i18n.select_boat());
    if (boat) this.formData.update((data) => ({ ...data, boat }));
  }

  protected async selectPerson(): Promise<void> {
    const person = await this.modelSelectService.selectPersonAvatar(undefined, undefined, false, true);
    if (person) this.formData.update((data) => ({ ...data, person }));
  }

  private async save(file: TripExportFile): Promise<boolean> {
    const isSaved = await saveExportFile(file.blob, file.fileName, file.kind, file.audit);
    if (isSaved) this.showForm('');
    return isSaved;
  }

  private showError(error: unknown): void {
    console.error('TripExportModal: the export failed:', error);
    this.showForm(isConnectionError(error, navigator.onLine) ? this.i18n.error() : this.i18n.failed());
  }

  private showForm(message: string): void {
    this.message.set(message);
    this.state.set('form');
  }
}
