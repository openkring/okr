import { Component, computed, ErrorHandler, inject, Injector, input, signal } from '@angular/core';
import { IonAccordion, IonButton, IonIcon, IonItem, IonLabel, IonList, IonListHeader } from '@ionic/angular';

import { AbsenceService } from '@okr/relationship-absence-data-access';
import type { AbsenceStore } from '@okr/relationship-absence-feature';
import { loadAbsenceStore } from '@okr/relationship-absence-feature';
import { ABSENCE_I18N_KEYS, AbsenceI18n, isPastAbsence } from '@okr/relationship-absence-util';
import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { prettyFormatDate } from '@okr/shared-util-core';

type LoadedStore = InstanceType<typeof AbsenceStore>;

/**
 * «Abwesenheit» in the profile: the person's current and future absences, the past ones greyed out below. A tap on a
 * row changes it.
 *
 * `AbsenceStore` (and with it the edit modal and its form) lives in the absence feature lib and is loaded on demand,
 * so the profile chunk does not pull them into the eager bundle. The `import type` above is erased at compile time and
 * is no binding edge.
 */
@Component({
  selector: 'okr-absences-accordion',
  standalone: true,
  imports: [SvgIconPipe, IonAccordion, IonItem, IonLabel, IonButton, IonIcon, IonList, IonListHeader],
  styles: [`.inactive { opacity: 0.5; }`],
  template: `
    <ion-accordion toggle-icon-slot="start" value="absences">
      <ion-item slot="header" [color]="color()">
        <ion-label>{{ i18n.details_title() }}</ion-label>
      </ion-item>
      <div slot="content">
        <ion-list lines="inset">
          @for (row of rows(); track row.absence.okey) {
            @if (row.isFirstPast) {
              <ion-list-header>
                <ion-label>{{ i18n.past() }}</ion-label>
              </ion-list-header>
            }
            <ion-item button [detail]="false" [class.inactive]="row.isPast" (click)="edit(row.absence)">
              <ion-label class="ion-text-wrap">
                <h3>{{ row.period }}</h3>
                <p>{{ row.absence.reason }}</p>
              </ion-label>
              <ion-button slot="end" fill="clear" color="danger" [attr.aria-label]="i18n.delete()"
                (click)="$event.stopPropagation(); remove(row.absence)">
                <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" aria-hidden="true" />
              </ion-button>
            </ion-item>
          } @empty {
            @if (store()) {
              <ion-item lines="none"><ion-label class="ion-text-wrap">{{ i18n.empty() }}</ion-label></ion-item>
            }
          }
          <ion-item lines="none">
            <ion-button fill="clear" [disabled]="busy()" (click)="add()">
              <ion-icon slot="start" src="{{ 'vacation' | svgIcon }}" aria-hidden="true" />
              {{ i18n.add() }}
            </ion-button>
          </ion-item>
        </ion-list>
      </div>
    </ion-accordion>
  `,
})
export class AbsencesAccordion {
  private readonly absenceService = inject(AbsenceService);
  private readonly errorHandler = inject(ErrorHandler);
  private readonly injector = inject(Injector);
  protected readonly i18n = inject(I18nService).translateAll(ABSENCE_I18N_KEYS) as AbsenceI18n;

  public readonly color = input('primary');

  protected readonly busy = signal(false);
  /** set once the absence feature lib has loaded */
  protected readonly store = signal<LoadedStore | undefined>(undefined);

  /** `own` lists the past ones last, so the first past row starts that part */
  protected readonly rows = computed(() => {
    const today = this.absenceService.today();
    return (this.store()?.own() ?? []).map((absence, index, own) => {
      const isPast = isPastAbsence(absence, today);
      return {
        absence,
        isPast,
        isFirstPast: isPast && (index === 0 || !isPastAbsence(own[index - 1], today)),
        period: `${prettyFormatDate(absence.fromDate)} – ${prettyFormatDate(absence.toDate)}`,
      };
    });
  });

  constructor() {
    // a tap on a button tries again, and reports it if it fails there as well
    this.loadStore().catch((error) => console.warn('AbsencesAccordion: the store could not be loaded', error));
  }

  private async loadStore(): Promise<LoadedStore> {
    const loaded = this.store();
    if (loaded) return loaded;
    const store = this.injector.get(await loadAbsenceStore());
    this.store.set(store);
    return store;
  }

  /******************************* actions *************************************** */

  protected add(): Promise<void> {
    return this.run((store) => store.add());
  }

  protected edit(absence: AbsenceModel): Promise<void> {
    return this.run((store) => store.edit(absence));
  }

  protected remove(absence: AbsenceModel): Promise<void> {
    return this.run((store) => store.remove(absence));
  }

  private async run(action: (store: LoadedStore) => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action(await this.loadStore());
    } catch (error) {
      console.warn('AbsencesAccordion:', error);
      // the app's handler reloads once for the chunk of an older version, and reports anything else; offline no reload brings the chunk
      if (navigator.onLine !== false) this.errorHandler.handleError(error);
    } finally {
      this.busy.set(false);
    }
  }
}
