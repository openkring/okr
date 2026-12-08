import { Component, computed, input, output } from '@angular/core';
import { IonAccordion, IonAccordionGroup, IonCard, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonRow } from '@ionic/angular';

import { PROSPECT_MILESTONE_KINDS, ProspectMilestone, ProspectMilestoneKind } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import {
  Checkbox, CheckboxI18n, DateInput, DateInputI18n, ErrorNote, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n,
} from '@okr/shared-ui';
import { coerceBoolean, fill } from '@okr/shared-util-core';

import { ProspectI18n, milestoneKindLabel, toggleMilestone, totalEffort } from '@okr/business-prospect-util';

interface MilestoneRow { kind: ProspectMilestoneKind; label: string; milestone: ProspectMilestone | undefined }

/**
 * The «Meilensteine» accordion of the prospect form (spec 1.209 §4.7): one row per kind in delivery
 * order, a toggle to add or remove it, then effort, due date and done date, and, in the platform tenant
 * only, the tenant the milestone concerns. A dumb sub-form: the parent form owns the model and runs the
 * Vest suite, this component receives its errors through `errorsOf`.
 */
@Component({
  selector: 'okr-prospect-milestones-form',
  standalone: true,
  imports: [
    SvgIconPipe, Checkbox, NumberInput, DateInput, StringSelect, ErrorNote,
    IonAccordionGroup, IonAccordion, IonItem, IonLabel, IonIcon, IonCard, IonGrid, IonRow, IonCol,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } } .header-icon { font-size: 20px; margin-inline-end: 10px; } .total { padding: 0 16px 8px; }`],
  template: `
    <ion-card>
      <ion-accordion-group>
        <ion-accordion toggle-icon-slot="start" value="milestones">
          <ion-item slot="header" color="primary">
            <ion-icon class="header-icon" src="{{ 'flag' | svgIcon }}" />
            <ion-label>{{ i18n().milestone_title() }}</ion-label>
          </ion-item>
          <div slot="content">
            <ion-grid>
              @for (row of rows(); track row.kind) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox [i18n]="kindI18n()[row.kind]" [checked]="!!row.milestone" [readOnly]="isReadOnly()"
                      (checkedChange)="onToggle(row.kind, $event)" />
                  </ion-col>
                </ion-row>
                @if (row.milestone; as m) {
                  <ion-row>
                    <ion-col size="12" size-md="3">
                      <okr-number-input [i18n]="effortI18n()" [value]="m.effortDays" [min]="0" [readOnly]="isReadOnly()"
                        (valueChange)="onEffort(row.kind, $event)" />
                      <okr-error-note [errors]="errorsOf()('milestone.' + row.kind + '.effortDays')" />
                    </ion-col>
                    <ion-col size="12" size-md="3">
                      <okr-date-input [i18n]="dueI18n()" [storeDate]="m.dueDate" [readOnly]="isReadOnly()"
                        (storeDateChange)="onChange(row.kind, { dueDate: $event })" />
                      <okr-error-note [errors]="errorsOf()('milestone.' + row.kind + '.dueDate')" />
                    </ion-col>
                    <ion-col size="12" size-md="3">
                      <okr-date-input [i18n]="doneI18n()" [storeDate]="m.doneDate" [readOnly]="isReadOnly()"
                        (storeDateChange)="onChange(row.kind, { doneDate: $event })" />
                      <okr-error-note [errors]="errorsOf()('milestone.' + row.kind + '.doneDate')" />
                    </ion-col>
                    @if (isPlatform()) {
                      <ion-col size="12" size-md="3">
                        <okr-string-select [i18n]="tenantI18n()" [stringList]="tenantValues(m)" [labels]="tenantLabels(m)"
                          [selectedString]="m.tenantId" [readOnly]="isReadOnly()"
                          (selectedStringChange)="onChange(row.kind, { tenantId: $event })" />
                      </ion-col>
                    }
                  </ion-row>
                }
              }
            </ion-grid>
            <p class="total">{{ totalText() }}</p>
          </div>
        </ion-accordion>
      </ion-accordion-group>
    </ion-card>
  `,
})
export class ProspectMilestonesForm {
  public readonly i18n = input.required<ProspectI18n>();
  public readonly milestones = input.required<ProspectMilestone[]>();
  /** true in the platform tenant: only there the tenant select shows */
  public readonly isPlatform = input(false);
  /** the tenant ids that have an app-config, for the tenant select */
  public readonly tenantIds = input<string[]>([]);
  public readonly readOnly = input(true);
  /** the errors of one suite key, from the parent form's single Vest run */
  public readonly errorsOf = input<(key: string) => string[]>(() => []);

  /** the whole list, in delivery order, after every change */
  public readonly milestonesChange = output<ProspectMilestone[]>();

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected readonly rows = computed<MilestoneRow[]>(() => {
    const list = this.milestones() ?? [];
    return PROSPECT_MILESTONE_KINDS.map((kind) => ({ kind, label: this.kindLabel(kind), milestone: list.find((m) => m.kind === kind) }));
  });

  protected readonly totalText = computed(() =>
    fill(this.i18n().milestone_total(), { days: String(totalEffort(this.milestones() ?? [])) }));

  protected kindLabel(kind: ProspectMilestoneKind): string {
    return milestoneKindLabel(this.i18n(), kind);
  }

  protected readonly kindI18n = computed(() => Object.fromEntries(PROSPECT_MILESTONE_KINDS.map((kind) =>
    [kind, { name: `milestone-${kind}`, label: this.kindLabel(kind), helper: '' }])) as Record<ProspectMilestoneKind, CheckboxI18n>);
  protected readonly effortI18n = computed<NumberInputI18n>(() => ({ name: 'effortDays', label: this.i18n().milestone_effort(), placeholder: '', helper: '' }));
  protected readonly dueI18n = computed<DateInputI18n>(() => ({ name: 'dueDate', label: this.i18n().milestone_due(), placeholder: '' }));
  protected readonly doneI18n = computed<DateInputI18n>(() => ({ name: 'doneDate', label: this.i18n().milestone_done_date(), placeholder: '' }));
  protected readonly tenantI18n = computed<StringSelectI18n>(() => ({ name: 'tenantId', label: this.i18n().milestone_tenant() }));

  /** '' = none, then the app-config tenants; a stored tenant the list no longer names stays selectable */
  protected tenantValues(m: ProspectMilestone): string[] {
    const ids = this.tenantIds();
    return ['', ...(m.tenantId && !ids.includes(m.tenantId) ? [...ids, m.tenantId] : ids)];
  }
  protected tenantLabels(m: ProspectMilestone): string[] {
    return this.tenantValues(m).map((id) => id || this.i18n().milestone_tenant_none());
  }

  protected onToggle(kind: ProspectMilestoneKind, on: boolean): void {
    const has = this.milestones().some((m) => m.kind === kind);
    if (on !== has) this.milestonesChange.emit(toggleMilestone(this.milestones(), kind));
  }

  /** a cleared field reads as null at runtime: that is «not estimated» (0) */
  protected onEffort(kind: ProspectMilestoneKind, days: number): void {
    this.onChange(kind, { effortDays: Number.isFinite(days) ? days : 0 });
  }

  protected onChange(kind: ProspectMilestoneKind, patch: Partial<ProspectMilestone>): void {
    this.milestonesChange.emit(this.milestones().map((m) => (m.kind === kind ? { ...m, ...patch } : m)));
  }
}
