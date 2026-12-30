import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonNote, ModalController
} from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { dismissOverlay } from '@okr/shared-util-angular';
import { isRenderableStoreDate, ReportAction, ReportFinding, ReportKind, ReportResult } from '@okr/shared-util-core';

import { ChangeConfirmation } from './change-confirmation';
import { Chips } from './chips';
import { DateInput, DateInputI18n } from './date-input';
import { Header } from './header';
import { PFX } from './scope';

/**
 * Shared result modal of the domain checks (spec 1.101, phase 2): a kind badge, an explanation,
 * the findings (a tap on a finding with a `url` navigates there, an action button returns the
 * action to the caller), the time of the run and an optional «apply» action on the change-confirmation bar.
 * A finding with `chips` shows an editable chip list; each change goes to `onChipsChange` while the
 * modal stays open. With a `refDate` a date field sits above the findings, and picking another date
 * recomputes them in place. The date is a view filter, nothing is stored. Has no form, so it is not a form modal.
 */
@Component({
  selector: 'okr-report-modal',
  standalone: true,
  imports: [
    DatePipe, SvgIconPipe, Header, Chips, ChangeConfirmation, DateInput,
    IonContent, IonList, IonItem, IonLabel, IonNote, IonButton, IonIcon
  ],
  styles: [`
    .badge { display: inline-block; margin: 0 0 8px 0; padding: 2px 10px; border-radius: 12px;
      background: var(--ion-color-medium); color: var(--ion-color-medium-contrast); font-size: 0.8rem; }
    .explanation { margin: 0 0 12px 0; white-space: pre-line; }
    .empty { margin: 16px 0; }
    .detail { white-space: pre-line; }
    .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
    .ran-at { display: block; margin-top: 12px; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (applyLabel(); as applyLabel) {
      <okr-change-confirmation [i18n]="{ cancel: '', save: applyLabel }" [showCancel]="false" (saveClicked)="apply()" />
    }
    <ion-content class="ion-padding">
      <span class="badge">{{ kindLabel() }}</span>
      <p class="explanation">{{ explanation() }}</p>
      @if (refDate(); as refDate) {
        <okr-date-input [i18n]="refDate.i18n" [storeDate]="refDateValue()" (storeDateChange)="refDateChanged($event)"
          [readOnly]="false" [clearInput]="false" />
      }
      @if (shownFindings().length === 0) {
        <p class="empty">{{ labels.empty() }}</p>
      } @else {
        <ion-list lines="full">
          @for (finding of shownFindings(); track finding.id) {
            <ion-item [button]="!!finding.url" [detail]="!!finding.url" (click)="open(finding)">
              <ion-label class="ion-text-wrap">
                <h3>{{ finding.title }}</h3>
                @if (finding.detail) { <p class="detail">{{ finding.detail }}</p> }
                @if (finding.chips; as chips) {
                  <okr-chips [chipName]="chips.name" [storedChips]="shownChips()[finding.id] ?? chips.value" [allChips]="chips.all"
                    [readOnly]="!onChipsChange()" (storedChipsChange)="chipsChanged(finding, $event)" />
                }
                @if (finding.actions?.length) {
                  <div class="actions">
                    @for (action of finding.actions; track action.id) {
                      <ion-button size="small" fill="outline" [color]="action.danger ? 'danger' : 'primary'"
                        (click)="act($event, finding, action)">
                        @if (action.icon) { <ion-icon slot="start" src="{{ action.icon | svgIcon }}" /> }
                        {{ action.label }}
                      </ion-button>
                    }
                  </div>
                }
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }
      <ion-note class="ran-at">{{ labels.ranAt() }}: {{ ranAt() | date: 'dd.MM.yyyy HH:mm' }}</ion-note>
    </ion-content>
  `,
})
export class ReportModal {
  private readonly modalController = inject(ModalController);
  private readonly router = inject(Router);

  public readonly title = input.required<string>();
  public readonly kind = input.required<ReportKind>();
  public readonly explanation = input.required<string>();
  public readonly findings = input.required<ReportFinding[]>();
  public readonly ranAt = input.required<Date>();
  public readonly applyLabel = input<string | undefined>(undefined);
  public readonly onChipsChange = input<OpenReportOptions['onChipsChange']>(undefined);
  public readonly refDate = input<ReportRefDate | undefined>(undefined);

  /** the last complete date; starts with the caller's default */
  protected readonly refDateValue = linkedSignal(() => this.refDate()?.value ?? '');
  protected readonly shownFindings = computed(() => this.refDate()?.findingsAt(this.refDateValue()) ?? this.findings());

  /** the chips as edited, by finding id */
  protected readonly shownChips = signal<Record<string, string>>({});
  private saving: Promise<void> = Promise.resolve();
  private changes = 0;

  // fixed labels come from the shared-ui bundle (@shared/ui.report.*)
  protected readonly labels = inject(I18nService).translateAll({
    report: PFX + 'report.kind.report',
    check: PFX + 'report.kind.check',
    operation: PFX + 'report.kind.operation',
    migration: PFX + 'report.kind.migration',
    empty: PFX + 'report.empty',
    ranAt: PFX + 'report.ranAt',
  });
  protected readonly kindLabel = computed(() => this.labels[this.kind()]());

  /** An incomplete or emptied date keeps the findings of the last complete one. */
  protected refDateChanged(storeDate: string): void {
    if (isRenderableStoreDate(storeDate)) this.refDateValue.set(storeDate);
  }

  protected async open(finding: ReportFinding): Promise<void> {
    if (!finding.url) return;
    await dismissOverlay(this.modalController, undefined, 'navigate');
    await this.router.navigateByUrl(finding.url);
  }

  protected act(event: Event, finding: ReportFinding, action: ReportAction): void {
    event.stopPropagation(); // the item itself navigates
    const result: ReportResult = { kind: 'action', findingId: finding.id, actionId: action.id };
    void dismissOverlay(this.modalController, result, 'action');
  }

  protected chipsChanged(finding: ReportFinding, value: string): void {
    this.showChips(finding.id, value);
    const change = ++this.changes;
    // one after the other; an answer to an older change must not undo a newer one on screen
    this.saving = this.saving.then(async () => {
      const shown = await this.onChipsChange()?.(finding.id, value);
      if (shown !== undefined && change === this.changes) this.showChips(finding.id, shown);
    }).catch((ex: unknown) => console.error('ReportModal.chipsChanged', ex));
  }

  private showChips(findingId: string, value: string): void {
    this.shownChips.update((all) => ({ ...all, [findingId]: value }));
  }

  protected apply(): void {
    const result: ReportResult = { kind: 'apply' };
    void dismissOverlay(this.modalController, result, 'apply');
  }
}

/** A reference date the user can change inside the report. */
export interface ReportRefDate {
  /** the default (StoreDate) */
  value: string;
  i18n: DateInputI18n;
  /** the findings as of `storeDate`; replaces `findings` */
  findingsAt: (storeDate: string) => ReportFinding[];
}

export interface OpenReportOptions {
  title: string;
  kind: ReportKind;
  explanation: string;
  findings: ReportFinding[];
  ranAt: Date;
  applyLabel?: string;
  /** shows a date field; its `findingsAt` then supplies the findings instead of `findings` */
  refDate?: ReportRefDate;
  /** saves a finding's edited chips (comma-separated) and may return the chips to show instead; without it chips are read-only */
  onChipsChange?: (findingId: string, value: string) => Promise<string | undefined> | undefined;
}

/** Opens the report modal and resolves with the chosen action / apply, or undefined when closed or navigated away. */
export async function openReport(modalController: ModalController, opts: OpenReportOptions): Promise<ReportResult> {
  const modal = await modalController.create({
    component: ReportModal,
    componentProps: { ...opts },
  });
  await modal.present();
  const { data } = await modal.onWillDismiss<ReportResult>();
  return data;
}
