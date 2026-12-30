import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonAvatar, IonContent, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { PrettyDatePipe } from '@okr/shared-pipes';
import { DateInput, DateInputI18n, Header, ImgDirective, StringSelect } from '@okr/shared-ui';
import { DateAnalysisSortField, fill, filterByDateRange, getYear, isRenderableStoreDate, sortDateAnalysis } from '@okr/shared-util-core';

import { AvatarPipe } from './avatar.pipe';
import { DateAnalysisKind } from './open-date-analysis';
import { PFX } from './scope';

/**
 * «Datumsanalyse» of the member, person and org lists: the entries whose chosen date lies between two dates.
 * Open it with `openDateAnalysis`. The choices are only a filter, nothing is stored.
 */
@Component({
  selector: 'okr-date-analysis-modal',
  standalone: true,
  imports: [
    AvatarPipe, PrettyDatePipe, DateInput, Header, ImgDirective, StringSelect,
    IonAvatar, IonContent, IonItem, IonLabel, IonList, IonNote
  ],
  styles: [`
    ion-avatar { width: 30px; height: 30px; background-color: var(--ion-color-light); }
    .note { display: block; padding: 4px 16px; }
    .header-gap { width: 30px; }
    .sort { width: 100%; padding: 8px 0; border: 0; background: none; color: inherit; font: inherit; font-weight: 600; text-align: start; cursor: pointer; }
    .sort:focus-visible { outline: 2px solid var(--ion-color-primary); }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    <ion-content>
      <okr-date-input [i18n]="fromI18n()" [storeDate]="from()" (storeDateChange)="setDate('from', $event)"
        [readOnly]="false" [clearInput]="false" />
      <okr-date-input [i18n]="toI18n()" [storeDate]="to()" (storeDateChange)="setDate('to', $event)"
        [readOnly]="false" [clearInput]="false" />
      <okr-string-select [i18n]="{ name: 'kind', label: i18n.kind() }" [selectedString]="kindKey()"
        (selectedStringChange)="kindKey.set($event)" [stringList]="kindKeys()" [labels]="kindLabels()" [readOnly]="false" />
      <ion-note class="note">{{ kind().hint }}</ion-note>

      @if (from() > to()) {
        <ion-note class="note" color="danger" role="alert">{{ i18n.range_error() }}</ion-note>
      } @else {
        @if (rows().length === 0) {
          <p class="note">{{ i18n.empty() }}</p>
        } @else {
          <p class="note" aria-live="polite">{{ countLabel() }}</p>
          <ion-list lines="inset">
            <ion-item>
              <div slot="start" class="header-gap"></div>
              @for (column of columns(); track column.field) {
                <ion-label>
                  <button type="button" class="sort" (click)="setSort(column.field)">{{ column.label }}{{ sortIcon(column.field) }}</button>
                </ion-label>
              }
            </ion-item>
            @for (row of rows(); track row.id) {
              <ion-item>
                <ion-avatar slot="start">
                  <img okrImg src="{{ row.avatarKey | avatar:modelType() }}" alt="" />
                </ion-avatar>
                @if (modelType() === 'person') {
                  <ion-label>{{ row.firstName }}</ion-label>
                }
                <ion-label>{{ row.name }}</ion-label>
                <ion-label>{{ row.date | prettyDate }}</ion-label>
              </ion-item>
            }
          </ion-list>
        }
        @if (withoutDateLabel(); as label) {
          <ion-note class="note">{{ label }}</ion-note>
        }
      }
    </ion-content>
  `,
})
export class DateAnalysisModal {
  protected readonly i18n = inject(I18nService).translateAll({
    title: PFX + 'dateAnalysis.title',
    from: PFX + 'dateAnalysis.from',
    to: PFX + 'dateAnalysis.to',
    placeholder: PFX + 'dateAnalysis.placeholder',
    kind: PFX + 'dateAnalysis.kind',
    first_name: PFX + 'dateAnalysis.firstName',
    last_name: PFX + 'dateAnalysis.lastName',
    org_name: PFX + 'dateAnalysis.orgName',
    count: PFX + 'dateAnalysis.count',
    empty: PFX + 'dateAnalysis.empty',
    range_error: PFX + 'dateAnalysis.rangeError',
    without_date: PFX + 'dateAnalysis.withoutDate',
  });

  /** persons have a first and a last name, orgs one name */
  public readonly modelType = input.required<'person' | 'org'>();
  /** at least one; the first is chosen at the start */
  public readonly kinds = input.required<DateAnalysisKind[]>();

  protected readonly kindKeys = computed(() => this.kinds().map((kind) => kind.key));
  protected readonly kindLabels = computed(() => this.kinds().map((kind) => kind.label));
  protected readonly kindKey = linkedSignal(() => this.kinds()[0].key);
  protected readonly kind = computed(() => this.kinds().find((kind) => kind.key === this.kindKey()) ?? this.kinds()[0]);
  // starts with the current year
  protected readonly from = signal(`${getYear()}0101`);
  protected readonly to = signal(`${getYear()}1231`);
  private readonly sortField = signal<DateAnalysisSortField>('date');
  private readonly sortAscending = signal(true);

  protected readonly fromI18n = computed<DateInputI18n>(() => ({ name: 'from', label: this.i18n.from(), placeholder: this.i18n.placeholder() }));
  protected readonly toI18n = computed<DateInputI18n>(() => ({ name: 'to', label: this.i18n.to(), placeholder: this.i18n.placeholder() }));
  protected readonly columns = computed<{ field: DateAnalysisSortField; label: string }[]>(() => {
    const date = { field: 'date' as const, label: this.kind().label };
    return this.modelType() === 'org'
      ? [{ field: 'name', label: this.i18n.org_name() }, date]
      : [{ field: 'firstName', label: this.i18n.first_name() }, { field: 'name', label: this.i18n.last_name() }, date];
  });

  private readonly result = computed(() => filterByDateRange(this.kind().candidates, this.from(), this.to()));
  protected readonly rows = computed(() => sortDateAnalysis(this.result().rows, this.sortField(), this.sortAscending()));
  protected readonly countLabel = computed(() => fill(this.i18n.count(), { count: this.rows().length }));
  protected readonly withoutDateLabel = computed(() => {
    const count = this.result().withoutDate;
    return count > 0 ? fill(this.i18n.without_date(), { count }) : '';
  });

  /** An incomplete or emptied date keeps the last complete one. */
  protected setDate(limit: 'from' | 'to', storeDate: string): void {
    if (isRenderableStoreDate(storeDate)) this[limit].set(storeDate);
  }

  protected setSort(field: DateAnalysisSortField): void {
    this.sortAscending.set(this.sortField() === field ? !this.sortAscending() : true);
    this.sortField.set(field);
  }

  protected sortIcon(field: DateAnalysisSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAscending() ? ' ↑' : ' ↓';
  }
}
