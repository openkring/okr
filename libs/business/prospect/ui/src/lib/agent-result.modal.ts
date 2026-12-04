import { Component, computed, inject, input, OnInit, signal } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonContent, IonItem, IonLabel, IonList, IonNote, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ProspectModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Checkbox, Header, Spinner } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

import {
  AgentDraft, AgentEnrichment, AgentFollowUp, AgentSummary, EnrichmentRow, PROSPECT_I18N_KEYS, ProspectI18n,
  enrichmentChoice, enrichmentRows,
} from '@okr/business-prospect-util';

export type AgentResultMode = 'summary' | 'followUp' | 'website';

/**
 * The sheet of one marketing-agent action (spec 1.192 §6.5): a spinner while the callable runs,
 * then the draft with «Übernehmen» on the confirmation bar (follow-up: «Im Mail-Editor öffnen»).
 * Closing it is «Verwerfen». Nothing is written here: the accepted draft goes back through
 * `dismiss(data, 'confirm')` and the opener persists it.
 *
 * Not an edit modal: it changes no record by itself and has no form — a review step for a draft.
 * `run` must reject with an `Error` whose message is already the plain text to show.
 *
 * Model text is never trusted as markup: the summary renders as text, the follow-up body (escaped
 * `<p>` html from the server) goes through Angular's sanitising `[innerHTML]`.
 */
@Component({
  selector: 'okr-agent-result-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, Spinner, Checkbox,
    IonContent, IonCard, IonCardHeader, IonCardSubtitle, IonCardContent, IonList, IonItem, IonLabel, IonNote,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .text { white-space: pre-line; }
    .quota { display: block; padding: 8px 16px 16px; }
    .diff { padding-left: 56px; }
    .error { padding: 16px; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="discard()" (saveClicked)="accept()" />
    }
    <ion-content class="ion-no-padding">
      @if (isLoading()) {
        <okr-spinner />
        <ion-note class="quota">{{ i18n.agent_loading() }}</ion-note>
      } @else if (errorMessage()) {
        <ion-card><ion-card-content><p class="error">{{ errorMessage() }}</p></ion-card-content></ion-card>
      } @else {
        @switch (mode()) {
          @case ('summary') {
            <ion-card>
              <ion-card-content><p class="text">{{ summary() }}</p></ion-card-content>
            </ion-card>
          }
          @case ('followUp') {
            <ion-card>
              <ion-card-header><ion-card-subtitle>{{ i18n.agent_subject() }}: {{ followUp()?.subject }}</ion-card-subtitle></ion-card-header>
              <ion-card-content><div [innerHTML]="followUp()?.body ?? ''"></div></ion-card-content>
            </ion-card>
            @if (!hasEmail()) {
              <ion-note class="quota" color="warning">{{ i18n.agent_no_email() }}</ion-note>
            }
          }
          @case ('website') {
            @if (rows().length === 0) {
              <ion-card><ion-card-content><p>{{ i18n.agent_nothing_new() }}</p></ion-card-content></ion-card>
            } @else {
              <ion-card>
                <ion-card-header><ion-card-subtitle>{{ i18n.agent_hint() }}</ion-card-subtitle></ion-card-header>
                <ion-card-content class="ion-no-padding">
                  <ion-list lines="inset">
                    @for (row of rows(); track row.field) {
                      <okr-checkbox [checked]="selected().has(row.field)" (checkedChange)="toggle(row.field, $event)"
                        [i18n]="{ name: row.field, label: fieldLabel(row.field), helper: '' }" [readOnly]="false" />
                      <ion-item lines="none" class="diff">
                        <ion-label class="ion-text-wrap">
                          <p>{{ i18n.agent_old() }}: {{ displayValue(row.field, row.oldValue) || '–' }}</p>
                          <p><strong>{{ i18n.agent_new() }}: {{ displayValue(row.field, row.newValue) }}</strong></p>
                        </ion-label>
                      </ion-item>
                    }
                  </ion-list>
                </ion-card-content>
              </ion-card>
            }
          }
        }
      }
      @if (quotaLeft() !== undefined) {
        <ion-note class="quota">{{ quotaText() }}</ion-note>
      }
    </ion-content>
  `,
})
export class AgentResultModal implements OnInit {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal (see ProspectEditModal)
  protected readonly i18n = inject(I18nService).translateAll(PROSPECT_I18N_KEYS) as ProspectI18n;

  public readonly mode = input.required<AgentResultMode>();
  public readonly prospect = input.required<ProspectModel>();
  /** Runs the callable; rejects with an Error carrying the plain message to show. */
  public readonly run = input.required<() => Promise<AgentDraft>>();
  /** website: the prospect's stored e-mails / phones, so a known one is not offered again */
  public readonly knownEmails = input<string[]>([]);
  public readonly knownPhones = input<string[]>([]);
  /** followUp: the editor can only be opened when the prospect has an e-mail */
  public readonly hasEmail = input(false);

  protected readonly isLoading = signal(true);
  protected readonly errorMessage = signal('');
  protected readonly draft = signal<AgentDraft | undefined>(undefined);
  protected readonly rows = signal<EnrichmentRow[]>([]);
  protected readonly selected = signal<ReadonlySet<string>>(new Set());

  protected readonly summary = computed(() => (this.draft() as AgentSummary | undefined)?.summary ?? '');
  protected readonly followUp = computed(() => this.mode() === 'followUp' ? this.draft() as AgentFollowUp | undefined : undefined);
  protected readonly quotaLeft = computed(() => this.draft()?.quotaLeft);
  protected readonly quotaText = computed(() => fill(this.i18n.agent_quota_left(), { n: this.quotaLeft() ?? 0 }));

  protected readonly title = computed(() => {
    switch (this.mode()) {
      case 'followUp': return this.i18n.agent_title_follow_up();
      case 'website': return this.i18n.agent_title_website();
      default: return this.i18n.agent_title_summary();
    }
  });

  /** Prefilled with a draft: the bar shows as soon as there is something to accept. */
  protected readonly showConfirmation = computed(() => {
    if (this.isLoading() || this.errorMessage() || !this.draft()) return false;
    switch (this.mode()) {
      case 'followUp': return this.hasEmail();
      case 'website': return this.selected().size > 0;
      default: return this.summary().length > 0;
    }
  });

  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.agent_discard(),
    save: this.mode() === 'followUp' ? this.i18n.agent_open_editor() : this.i18n.agent_accept(),
  } as ChangeConfirmationI18n));

  public async ngOnInit(): Promise<void> {
    try {
      const draft = await this.run()();
      this.draft.set(draft);
      if (this.mode() === 'website') {
        const rows = enrichmentRows(this.prospect(), draft as AgentEnrichment, this.knownEmails(), this.knownPhones());
        this.rows.set(rows);
        this.selected.set(new Set(rows.map(r => r.field)));
      }
    } catch (error) {
      this.errorMessage.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.isLoading.set(false);
    }
  }

  protected toggle(field: string, checked: boolean): void {
    const next = new Set(this.selected());
    if (checked) next.add(field); else next.delete(field);
    this.selected.set(next);
  }

  protected fieldLabel(field: EnrichmentRow['field']): string {
    switch (field) {
      case 'name': return this.i18n.form_name();
      case 'segment': return this.i18n.form_segment();
      case 'city': return this.i18n.form_city();
      case 'orgSize': return this.i18n.form_org_size();
      case 'website': return this.i18n.form_website();
      case 'email': return this.i18n.field_email();
      case 'phone': return this.i18n.field_phone();
    }
  }

  protected displayValue(field: EnrichmentRow['field'], value: string): string {
    if (field !== 'segment' || !value) return value;
    const labels: Record<string, string> = {
      club: this.i18n.segment_club(), alumni: this.i18n.segment_alumni(), steg: this.i18n.segment_steg(),
      coop: this.i18n.segment_coop(), kmu: this.i18n.segment_kmu(),
    };
    return labels[value] ?? value;
  }

  public async accept(): Promise<void> {
    const draft = this.draft();
    if (!draft) return;
    switch (this.mode()) {
      case 'summary':
        await dismissOverlay(this.modalController, { summary: this.summary() }, 'confirm');
        break;
      case 'followUp': {
        const f = draft as AgentFollowUp;
        await dismissOverlay(this.modalController, { subject: f.subject, body: f.body }, 'confirm');
        break;
      }
      case 'website':
        await dismissOverlay(this.modalController,
          enrichmentChoice(this.rows().filter(r => this.selected().has(r.field))), 'confirm');
        break;
    }
  }

  public async discard(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'cancel');
  }
}
