import { Component, computed, input, signal } from '@angular/core';
import { IonAvatar, IonContent, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { AvatarPipe } from '@okr/avatar-ui';
import { MembershipModel } from '@okr/shared-models';
import { PrettyDatePipe } from '@okr/shared-pipes';
import { DateInput, DateInputI18n, Header, ImgDirective, StringSelect } from '@okr/shared-ui';
import { fill, getTodayStr, getYear, isRenderableStoreDate } from '@okr/shared-util-core';
import {
  analyseMemberDates, DATE_ANALYSIS_KINDS, DateAnalysisKind, DateAnalysisSortField, sortDateAnalysis, type MembershipI18n
} from '@okr/relationship-membership-util';

/**
 * «Datumsanalyse» of the member list: the members whose date of birth, death, entry or exit lies between two dates.
 * The caller (`MembershipStore.dateAnalysis`) reads the data and checks the role; the choices here are only a filter, nothing is stored.
 */
@Component({
  selector: 'okr-membership-date-analysis-modal',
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
    <okr-header [i18n]="{ title: i18n().date_analysis_title() }" [isModal]="true" />
    <ion-content>
      <okr-date-input [i18n]="fromI18n()" [storeDate]="from()" (storeDateChange)="setDate('from', $event)"
        [readOnly]="false" [clearInput]="false" />
      <okr-date-input [i18n]="toI18n()" [storeDate]="to()" (storeDateChange)="setDate('to', $event)"
        [readOnly]="false" [clearInput]="false" />
      <okr-string-select [i18n]="{ name: 'kind', label: i18n().date_analysis_kind() }" [selectedString]="kind()"
        (selectedStringChange)="setKind($event)" [stringList]="kinds" [labels]="kindLabels()" [readOnly]="false" />
      <ion-note class="note">{{ hint() }}</ion-note>

      @if (from() > to()) {
        <ion-note class="note" color="danger" role="alert">{{ i18n().date_analysis_range_error() }}</ion-note>
      } @else {
        @if (rows().length === 0) {
          <p class="note">{{ i18n().date_analysis_empty() }}</p>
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
                  <img okrImg src="{{ 'person.' + row.personKey | avatar:'person' }}" alt="" />
                </ion-avatar>
                <ion-label>{{ row.firstName }}</ion-label>
                <ion-label>{{ row.lastName }}</ion-label>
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
export class MembershipDateAnalysisModal {
  public readonly i18n = input.required<MembershipI18n>();
  public readonly orgKey = input.required<string>();
  /** every membership of the org, past ones included */
  public readonly memberships = input.required<MembershipModel[]>();
  /** complete dates of birth and death by person key */
  public readonly birthDates = input.required<ReadonlyMap<string, string>>();
  public readonly deathDates = input.required<ReadonlyMap<string, string>>();

  protected readonly kinds: string[] = [...DATE_ANALYSIS_KINDS];
  protected readonly kind = signal<DateAnalysisKind>('birth');
  // starts with the current year
  protected readonly from = signal(`${getYear()}0101`);
  protected readonly to = signal(`${getYear()}1231`);
  private readonly sortField = signal<DateAnalysisSortField>('date');
  private readonly sortAscending = signal(true);

  protected readonly fromI18n = computed<DateInputI18n>(() => this.dateI18n('from', this.i18n().date_analysis_from()));
  protected readonly toI18n = computed<DateInputI18n>(() => this.dateI18n('to', this.i18n().date_analysis_to()));

  private readonly texts = computed(() => {
    const t = this.i18n();
    const texts: Record<DateAnalysisKind, { label: string; hint: string }> = {
      birth: { label: t.date_analysis_birth(), hint: t.date_analysis_hint_birth() },
      death: { label: t.date_analysis_death(), hint: t.date_analysis_hint_death() },
      entry: { label: t.date_analysis_entry(), hint: t.date_analysis_hint_entry() },
      exit: { label: t.date_analysis_exit(), hint: t.date_analysis_hint_exit() },
    };
    return texts;
  });
  protected readonly kindLabels = computed(() => DATE_ANALYSIS_KINDS.map((kind) => this.texts()[kind].label));
  protected readonly hint = computed(() => this.texts()[this.kind()].hint);
  protected readonly columns = computed<{ field: DateAnalysisSortField; label: string }[]>(() => [
    { field: 'firstName', label: this.i18n().date_analysis_first_name() },
    { field: 'lastName', label: this.i18n().date_analysis_last_name() },
    { field: 'date', label: this.texts()[this.kind()].label },
  ]);

  private readonly result = computed(() => analyseMemberDates(this.memberships(), this.orgKey(), this.kind(), this.from(), this.to(),
    this.kind() === 'death' ? this.deathDates() : this.birthDates(), getTodayStr()));
  protected readonly rows = computed(() => sortDateAnalysis(this.result().rows, this.sortField(), this.sortAscending()));
  protected readonly countLabel = computed(() => fill(this.i18n().date_analysis_count(), { count: this.rows().length }));
  protected readonly withoutDateLabel = computed(() => {
    const count = this.result().withoutDate;
    return count > 0 ? fill(this.i18n().date_analysis_without_date(), { count }) : '';
  });

  /** An incomplete or emptied date keeps the last complete one. */
  protected setDate(limit: 'from' | 'to', storeDate: string): void {
    if (isRenderableStoreDate(storeDate)) this[limit].set(storeDate);
  }

  protected setKind(value: string): void {
    const kind = DATE_ANALYSIS_KINDS.find((k) => k === value);
    if (kind) this.kind.set(kind);
  }

  protected setSort(field: DateAnalysisSortField): void {
    this.sortAscending.set(this.sortField() === field ? !this.sortAscending() : true);
    this.sortField.set(field);
  }

  protected sortIcon(field: DateAnalysisSortField): string {
    if (this.sortField() !== field) return '';
    return this.sortAscending() ? ' ↑' : ' ↓';
  }

  private dateI18n(name: string, label: string): DateInputI18n {
    return { name, label, placeholder: this.i18n().date_analysis_placeholder() };
  }
}
