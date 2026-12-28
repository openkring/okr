import { Component, computed, inject, input, OnInit, signal } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonContent, IonItem, IonLabel, IonList, IonNote, ModalController } from '@ionic/angular';

import { I18nService, WITHOUT_AI_CONSENT_I18N_KEY, WITHOUT_AI_I18N_KEY } from '@okr/shared-i18n';
import { ProspectModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Checkbox, Header, Spinner, TextareaInput } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

import {
  AgentDraft, AgentEnrichment, AgentFollowUp, AgentNewsletter, AgentSummary, EnrichmentRow, NEWSLETTER_HINT_MAX, NEWSLETTER_MAX_ARTICLES,
  NewsletterArticleOption, PROSPECT_I18N_KEYS, ProspectI18n, canDraftNewsletter, enrichmentChoice, enrichmentRows,
} from '@okr/business-prospect-util';

export type AgentResultMode = 'summary' | 'followUp' | 'website' | 'newsletter';

/**
 * The sheet of one marketing-agent action (spec 1.192 §6.5): a spinner while the callable runs,
 * then the draft with «Übernehmen» on the confirmation bar (follow-up: «Im Mail-Editor öffnen»).
 * Closing it is «Verwerfen». Nothing is written here: the accepted draft goes back through
 * `dismiss(data, 'confirm')` and the opener persists it.
 *
 * Not an edit modal: it changes no record by itself and has no form — a review step for a draft.
 * `run` must reject with an `Error` whose message is already the plain text to show.
 *
 * Newsletter (no prospect): the sheet first lists the tenant's latest articles to tick and a hint; «Entwurf
 * erstellen» runs `runNewsletter`, which spends a request; the draft then shows with «Im Mail-Editor öffnen».
 * A failed draft keeps the picker and its selection, with the error above it, so the user can try again.
 *
 * Model text is never trusted as markup: the summary renders as text, the follow-up body (escaped
 * `<p>` html from the server) goes through Angular's sanitising `[innerHTML]`.
 */
@Component({
  selector: 'okr-agent-result-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, Spinner, Checkbox, TextareaInput,
    IonContent, IonCard, IonCardHeader, IonCardSubtitle, IonCardContent, IonList, IonItem, IonLabel, IonNote,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .text { white-space: pre-line; }
    .quota { display: block; padding: 8px 16px 16px; }
    .without-ai { padding-bottom: 0; }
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
        @if (withoutAi()) {
          <ion-note class="quota without-ai">{{ withoutAiNote() }}</ion-note>
        }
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
          @case ('newsletter') {
            @if (newsletter(); as draft) {
              <ion-card>
                <ion-card-header><ion-card-subtitle>{{ i18n.agent_subject() }}: {{ draft.subject }}</ion-card-subtitle></ion-card-header>
                <ion-card-content>
                  @for (block of draft.blocks; track $index) {
                    @if (block.title) { <h2>{{ block.title }}</h2> }
                    <div [innerHTML]="block.html"></div>
                  }
                </ion-card-content>
              </ion-card>
              <ion-note class="quota">{{ recipientsText() }}</ion-note>
            } @else {
              @if (newsletterError()) {
                <ion-card><ion-card-content><p class="error">{{ newsletterError() }}</p></ion-card-content></ion-card>
              }
              <ion-card>
                <ion-card-header><ion-card-subtitle>{{ articlesHint() }}</ion-card-subtitle></ion-card-header>
                <ion-card-content class="ion-no-padding">
                  @if (articles().length === 0) {
                    <p class="error">{{ i18n.newsletter_articles_empty() }}</p>
                  } @else {
                    <ion-list lines="inset">
                      @for (article of articles(); track article.key) {
                        <okr-checkbox [checked]="pickedArticles().has(article.key)" (checkedChange)="toggleArticle(article.key, $event)"
                          [i18n]="{ name: article.key, label: article.title, helper: '' }"
                          [readOnly]="!pickedArticles().has(article.key) && pickedArticles().size >= maxArticles" />
                      }
                    </ion-list>
                  }
                </ion-card-content>
              </ion-card>
              <ion-card>
                <ion-card-content>
                  <okr-textarea-input [(value)]="hint" [maxLength]="hintMax" [readOnly]="false"
                    [i18n]="{ name: 'hint', label: i18n.newsletter_hint_label(), placeholder: i18n.newsletter_hint_placeholder() }" />
                </ion-card-content>
              </ion-card>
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
  private readonly i18nService = inject(I18nService);
  protected readonly i18n = this.i18nService.translateAll(PROSPECT_I18N_KEYS) as ProspectI18n;
  private readonly withoutAiNotes = this.i18nService.translateAll({ off: WITHOUT_AI_I18N_KEY, notAllowed: WITHOUT_AI_CONSENT_I18N_KEY });
  protected readonly withoutAiNote = computed(() => this.aiAllowed() ? this.withoutAiNotes.off() : this.withoutAiNotes.notAllowed());

  public readonly mode = input.required<AgentResultMode>();
  /** The user's own consent to Google's AI: decides which note explains a result made without it. */
  public readonly aiAllowed = input(true);
  /** the lead of the action; absent for a newsletter */
  public readonly prospect = input<ProspectModel | undefined>(undefined);
  /** Runs the callable; rejects with an Error carrying the plain message to show. Not used by a newsletter. */
  public readonly run = input<() => Promise<AgentDraft>>(() => Promise.reject(new Error('')));
  /** website: the prospect's stored e-mails / phones, so a known one is not offered again */
  public readonly knownEmails = input<string[]>([]);
  public readonly knownPhones = input<string[]>([]);
  /** followUp: the editor can only be opened when the prospect has an e-mail */
  public readonly hasEmail = input(false);
  /** newsletter: the tenant's latest articles to pick from, its name, and the op (articles, hint) */
  public readonly articles = input<NewsletterArticleOption[]>([]);
  public readonly groupName = input('');
  public readonly runNewsletter = input<(articleKeys: string[], hint: string) => Promise<AgentNewsletter>>(
    () => Promise.reject(new Error('')));

  protected readonly maxArticles = NEWSLETTER_MAX_ARTICLES;
  protected readonly hintMax = NEWSLETTER_HINT_MAX;
  protected readonly pickedArticles = signal<ReadonlySet<string>>(new Set());
  protected readonly hint = signal('');
  /** newsletter: the last failed draft; the picker stays, with the selection, so the user can try again */
  protected readonly newsletterError = signal('');

  protected readonly isLoading = signal(true);
  protected readonly errorMessage = signal('');
  protected readonly draft = signal<AgentDraft | undefined>(undefined);
  protected readonly rows = signal<EnrichmentRow[]>([]);
  protected readonly selected = signal<ReadonlySet<string>>(new Set());

  protected readonly summary = computed(() => (this.draft() as AgentSummary | undefined)?.summary ?? '');
  protected readonly followUp = computed(() => this.mode() === 'followUp' ? this.draft() as AgentFollowUp | undefined : undefined);
  protected readonly newsletter = computed(() => this.mode() === 'newsletter' ? this.draft() as AgentNewsletter | undefined : undefined);
  protected readonly articlesHint = computed(() => fill(this.i18n.newsletter_articles_hint(), { n: this.maxArticles }));
  protected readonly recipientsText = computed(() => fill(this.i18n.newsletter_recipients(), { group: this.groupName() }));
  protected readonly quotaLeft = computed(() => this.draft()?.quotaLeft);
  /** the server made the draft without Gemini; an older server leaves the marker out */
  protected readonly withoutAi = computed(() => this.draft()?.withoutAi === true);
  protected readonly quotaText = computed(() => fill(this.i18n.agent_quota_left(), { n: this.quotaLeft() ?? 0 }));

  protected readonly title = computed(() => {
    switch (this.mode()) {
      case 'followUp': return this.i18n.agent_title_follow_up();
      case 'website': return this.i18n.agent_title_website();
      case 'newsletter': return this.i18n.agent_title_newsletter();
      default: return this.i18n.agent_title_summary();
    }
  });

  /** Prefilled with a draft: the bar shows as soon as there is something to accept. */
  protected readonly showConfirmation = computed(() => {
    if (this.isLoading() || this.errorMessage()) return false;
    // newsletter before its draft: «Entwurf erstellen» as soon as an article is ticked or a hint is written
    if (this.mode() === 'newsletter' && !this.draft()) return canDraftNewsletter([...this.pickedArticles()], this.hint());
    if (!this.draft()) return false;
    switch (this.mode()) {
      case 'followUp': return this.hasEmail();
      case 'website': return this.selected().size > 0;
      case 'newsletter': return true;
      default: return this.summary().length > 0;
    }
  });

  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.agent_discard(),
    save: this.saveLabel(),
  } as ChangeConfirmationI18n));

  private saveLabel(): string {
    if (this.mode() === 'newsletter') return this.draft() ? this.i18n.agent_open_editor() : this.i18n.newsletter_create();
    return this.mode() === 'followUp' ? this.i18n.agent_open_editor() : this.i18n.agent_accept();
  }

  public async ngOnInit(): Promise<void> {
    // a newsletter is drafted only once the articles and the hint are chosen (`accept`)
    if (this.mode() === 'newsletter') {
      this.isLoading.set(false);
      return;
    }
    try {
      const draft = await this.run()();
      this.draft.set(draft);
      const prospect = this.prospect();
      if (this.mode() === 'website' && prospect) {
        const rows = enrichmentRows(prospect, draft as AgentEnrichment, this.knownEmails(), this.knownPhones());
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

  protected toggleArticle(key: string, checked: boolean): void {
    const next = new Set(this.pickedArticles());
    if (checked) next.add(key); else next.delete(key);
    this.pickedArticles.set(next);
  }

  /** Newsletter: runs the op with the ticked articles and the hint; the sheet then shows the draft. */
  private async draftNewsletter(): Promise<void> {
    const articleKeys = [...this.pickedArticles()];
    if (!canDraftNewsletter(articleKeys, this.hint())) return;
    this.isLoading.set(true);
    this.newsletterError.set('');
    try {
      this.draft.set(await this.runNewsletter()(articleKeys, this.hint()));
    } catch (error) {
      this.newsletterError.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.isLoading.set(false);
    }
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
      coop: this.i18n.segment_coop(), kmu: this.i18n.segment_kmu(), foundation: this.i18n.segment_foundation(),
    };
    return labels[value] ?? value;
  }

  public async accept(): Promise<void> {
    const draft = this.draft();
    if (this.mode() === 'newsletter' && !draft) {
      await this.draftNewsletter();
      return;
    }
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
      case 'newsletter': {
        const n = draft as AgentNewsletter;
        await dismissOverlay(this.modalController, { subject: n.subject, blocks: n.blocks }, 'confirm');
        break;
      }
    }
  }

  public async discard(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'cancel');
  }
}
