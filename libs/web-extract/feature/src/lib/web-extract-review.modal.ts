import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import {
  IonAccordion, IonAccordionGroup, IonBadge, IonCheckbox, IonContent, IonIcon, IonItem, IonItemDivider, IonLabel, IonList, IonNote,
  IonSelect, IonSelectOption, ModalController,
} from '@ionic/angular';

import { I18nService, WITHOUT_AI_CONSENT_I18N_KEY, WITHOUT_AI_I18N_KEY } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ChangeConfirmation, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';
import { fill } from '@okr/vcard-util';
import {
  createsPerson, hasSelection, MatchChoice, postalLine, ReviewField, ReviewHint, ReviewMatch, ReviewPerson, ReviewRelation, ReviewSubject,
  StoredData, WEB_EXTRACT_I18N_KEYS, WebExtractI18n, WebExtractReview, withPersonChoice,
} from '@okr/web-extract-util';

import type { LoadImage } from './web-extract-save.service';

/** A picture as shown in the review: no url = none of the candidates could be loaded. */
interface Preview { isLoading: boolean; url: string }

/**
 * Review step of «Daten extrahieren» (spec 1.230 §6): what the website says beyond the stored data, as rows to tick.
 * Nothing is saved here; the ticked review goes back to `WebExtractService`.
 *
 * `review` is the proposed starting point and `state` the user's copy. It is seeded exactly once, so a later emission of
 * the input cannot wipe out choices already made.
 */
@Component({
  selector: 'okr-web-extract-review-modal',
  standalone: true,
  imports: [
    NgTemplateOutlet, Header, ChangeConfirmation, SvgIconPipe, IonContent, IonList, IonItem, IonItemDivider, IonLabel, IonNote, IonBadge,
    IonCheckbox, IonSelect, IonSelectOption, IonAccordion, IonAccordionGroup, IonIcon,
  ],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    <!-- the proposal is a valid choice from the start, so it can be taken over without a change -->
    @if (canSave()) {
      <okr-change-confirmation [i18n]="{ cancel: i18n.reset(), save: i18n.save() }"
        [showCancel]="isDirty()" (saveClicked)="confirm()" (cancelClicked)="reset()" />
    }

    <ion-content class="ion-padding">
      @if (withoutAi()) {
        <ion-note class="ion-display-block ion-margin-bottom">{{ withoutAiNote() }}</ion-note>
      }
      <p>{{ i18n.intro() }}</p>
      @if (remindsToInform()) {
        <ion-note color="warning" class="ion-display-block ion-margin-bottom">
          <ion-icon src="{{ 'warning' | svgIcon }}" color="warning" />
          {{ i18n.inform() }}
        </ion-note>
      }

      @if (state(); as review) {
        @if (review.fields.length > 0 || review.hints.length > 0) {
          <ion-list lines="full">
            <ion-item-divider><ion-label>{{ subject().name }}</ion-label></ion-item-divider>
            <ng-container [ngTemplateOutlet]="rows" [ngTemplateOutletContext]="{ fields: review.fields, hints: review.hints, kind: subject().kind }" />
          </ion-list>
        }

        @if (review.relations.length > 0) {
          <ion-list lines="full">
            <ion-item-divider><ion-label>{{ i18n.section_relations() }}</ion-label></ion-item-divider>
            @for (relation of review.relations; track relation.id) {
              <ion-item>
                <ion-checkbox slot="start" [checked]="relation.checked" [disabled]="relation.match.choice === 'skip'"
                  [attr.aria-label]="relation.name" (ionChange)="toggleRelation(relation.id, $event.detail.checked)" />
                <ion-label class="ion-text-wrap">
                  <h3>{{ relation.name }}</h3>
                  <p>{{ relationLine(relation) }}</p>
                </ion-label>
                <ion-badge slot="end" [color]="matchColor(relation.match)">{{ matchLabel(relation.match) }}</ion-badge>
              </ion-item>
              @if (relation.match.certainty === 'uncertain') {
                <ng-container [ngTemplateOutlet]="choice"
                  [ngTemplateOutletContext]="{ match: relation.match, isOrg: relation.kind !== 'personal', id: relation.id, isPerson: false }" />
              }
            }
          </ion-list>
        }

        @if (review.persons.length > 0) {
          <ion-list lines="full">
            <ion-item-divider><ion-label>{{ i18n.section_persons() }}</ion-label></ion-item-divider>
            @if (review.personsCut > 0) {
              <ion-item><ion-note class="ion-text-wrap">{{ fill(i18n.section_personsCut(), { count: review.personsCut }) }}</ion-note></ion-item>
            }
          </ion-list>
          <ion-accordion-group [multiple]="true" (ionChange)="onExpanded($event.detail.value)">
            @for (person of review.persons; track person.id) {
              <ion-accordion [value]="person.id">
                <ion-item slot="header" lines="full">
                  <ion-checkbox slot="start" [checked]="person.checked" [disabled]="person.match.choice === 'skip'"
                    [attr.aria-label]="personName(person)" (click)="$event.stopPropagation()"
                    (ionChange)="togglePerson(person.id, $event.detail.checked)" />
                  <ion-label class="ion-text-wrap">
                    <h3>{{ personName(person) }}</h3>
                    @if (person.found.role) { <p>{{ person.found.role }}</p> }
                  </ion-label>
                  <ion-badge slot="end" [color]="matchColor(person.match)">{{ matchLabel(person.match) }}</ion-badge>
                </ion-item>
                <ion-list slot="content" lines="full" class="ion-padding-start">
                  @if (person.match.certainty === 'uncertain') {
                    <ng-container [ngTemplateOutlet]="choice"
                      [ngTemplateOutletContext]="{ match: person.match, isOrg: false, id: person.id, isPerson: true }" />
                  }
                  @if (person.work; as work) {
                    <ion-item>
                      <ion-checkbox labelPlacement="end" justify="start" [checked]="work.checked"
                        (ionChange)="togglePersonRelation(person.id, 'work', $event.detail.checked)">{{ withDetail(i18n.relation_work(), person.found.role) }}</ion-checkbox>
                    </ion-item>
                  }
                  @if (person.membership; as membership) {
                    <ion-item>
                      <ion-checkbox labelPlacement="end" justify="start" [checked]="membership.checked"
                        (ionChange)="togglePersonRelation(person.id, 'membership', $event.detail.checked)">{{ i18n.relation_membership() }}</ion-checkbox>
                    </ion-item>
                  }
                  <ng-container [ngTemplateOutlet]="rows" [ngTemplateOutletContext]="{ fields: person.fields, hints: person.hints, kind: 'person' }" />
                </ion-list>
              </ion-accordion>
            }
          </ion-accordion-group>
        }
      }
    </ion-content>

    <ng-template #rows let-fields="fields" let-hints="hints" let-kind="kind">
      @for (field of asFields(fields); track field.id) {
        <ion-item>
          <ion-checkbox slot="start" [checked]="field.checked" [disabled]="field.kind === 'image' && !previews()[field.id]?.url"
            [attr.aria-label]="fieldLabel(field, kind)" (ionChange)="toggleField(field.id, $event.detail.checked)" />
          <ion-label class="ion-text-wrap">
            <p>{{ fieldLabel(field, kind) }}</p>
            @if (field.kind === 'image') {
              @let preview = previews()[field.id];
              @if (preview?.url; as url) {
                <img [class.portrait]="kind === 'person'" class="preview" [src]="url" alt="" />
                @if (kind === 'person') { <ion-note>{{ i18n.image_rights() }}</ion-note> }
              } @else {
                <ion-note>{{ preview && !preview.isLoading ? i18n.image_failed() : i18n.image_loading() }}</ion-note>
              }
            } @else {
              <h3>{{ fieldValue(field) }}</h3>
            }
          </ion-label>
        </ion-item>
      }
      @for (hint of asHints(hints); track hint.kind) {
        <ion-item><ion-note class="ion-text-wrap">{{ hintLine(hint, kind) }}</ion-note></ion-item>
      }
    </ng-template>

    <ng-template #choice let-match="match" let-isOrg="isOrg" let-id="id" let-isPerson="isPerson">
      <ion-item>
        <ion-select interface="popover" labelPlacement="stacked" [label]="i18n.match_label()" [value]="choiceValue(match)"
          (ionChange)="choose(id, isPerson, $event.detail.value)">
          @for (candidate of asMatch(match).candidates; track candidate.key) {
            <ion-select-option [value]="'link:' + candidate.key">{{ candidateLabel(candidate, isOrg) }}</ion-select-option>
          }
          <ion-select-option value="create">{{ i18n.match_create() }}</ion-select-option>
          <ion-select-option value="skip">{{ i18n.match_skip() }}</ion-select-option>
        </ion-select>
      </ion-item>
    </ng-template>
  `,
  styles: [`
    .preview { display: block; max-width: 160px; max-height: 96px; object-fit: contain; margin: 8px 0; }
    .portrait { width: 96px; height: 96px; object-fit: cover; border-radius: 50%; }
  `],
})
export class WebExtractReviewModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nService = inject(I18nService);
  protected readonly i18n = this.i18nService.translateAll(WEB_EXTRACT_I18N_KEYS) as WebExtractI18n;
  private readonly withoutAiNotes = this.i18nService.translateAll({ off: WITHOUT_AI_I18N_KEY, notAllowed: WITHOUT_AI_CONSENT_I18N_KEY });
  protected readonly withoutAiNote = computed(() => this.aiAllowed() ? this.withoutAiNotes.off() : this.withoutAiNotes.notAllowed());

  public readonly review = input.required<WebExtractReview>();
  public readonly subject = input.required<ReviewSubject>();
  public readonly stored = input.required<StoredData>();
  public readonly loadImage = input.required<LoadImage>();
  /** The user's own consent to Google's AI: decides which note explains a result made without it. */
  public readonly aiAllowed = input(true);
  /** The page was read without the AI assistant (links and structured data only); an older server leaves it out. */
  public readonly withoutAi = input(false);

  protected readonly state = signal<WebExtractReview | undefined>(undefined);
  protected readonly isDirty = signal(false);
  /** by field id; the object URLs live as long as the modal */
  protected readonly previews = signal<Record<string, Preview>>({});

  protected readonly canSave = computed(() => {
    const review = this.state();
    return !!review && hasSelection(review);
  });
  protected readonly remindsToInform = computed(() => {
    const review = this.state();
    return !!review && createsPerson(review);
  });

  private seeded = false;
  private isDestroyed = false;

  public constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.isDestroyed = true;
      Object.values(this.previews()).forEach((p) => p.url && URL.revokeObjectURL(p.url));
    });
    effect(() => {
      const review = this.review();
      if (this.seeded) return;
      this.seeded = true;
      untracked(() => {
        this.state.set(review);
        this.showImages(review.fields);
      });
    });
  }

  /** Back to the proposal. Every change replaces the rows it touches, so the input is still untouched. */
  protected reset(): void {
    this.state.set(this.withoutFailedImages(this.review()));
    this.isDirty.set(false);
  }

  public async confirm(): Promise<void> {
    await dismissOverlay(this.modalController, this.state(), 'confirm');
  }

  /* ---------------------------------------------------------------- changes */

  private change(patch: (review: WebExtractReview) => WebExtractReview): void {
    this.state.update((review) => (review ? patch(review) : review));
    this.isDirty.set(true);
  }

  private changePerson(id: string, patch: (person: ReviewPerson) => ReviewPerson): void {
    this.change((review) => ({ ...review, persons: review.persons.map((p) => (p.id === id ? patch(p) : p)) }));
  }

  private changeRelation(id: string, patch: (relation: ReviewRelation) => ReviewRelation): void {
    this.change((review) => ({ ...review, relations: review.relations.map((r) => (r.id === id ? patch(r) : r)) }));
  }

  /** Field ids are unique across the subject and all listed persons. */
  protected toggleField(id: string, checked: boolean): void {
    const toggle = (fields: ReviewField[]): ReviewField[] => fields.map((f) => (f.id === id ? { ...f, checked } : f));
    this.change((review) => ({ ...review, fields: toggle(review.fields), persons: review.persons.map((p) => ({ ...p, fields: toggle(p.fields) })) }));
  }

  protected toggleRelation(id: string, checked: boolean): void {
    this.changeRelation(id, (r) => ({ ...r, checked }));
  }

  protected togglePerson(id: string, checked: boolean): void {
    this.changePerson(id, (p) => ({ ...p, checked }));
  }

  protected togglePersonRelation(id: string, kind: 'work' | 'membership', checked: boolean): void {
    this.changePerson(id, (p) => ({ ...p, [kind]: { checked } }));
  }

  protected choose(id: string, isPerson: boolean, value: unknown): void {
    if (typeof value !== 'string') return;
    const key = value.startsWith('link:') ? value.slice('link:'.length) : '';
    const choice: MatchChoice = key ? 'link' : value === 'create' ? 'create' : 'skip';
    if (isPerson) {
      this.changePerson(id, (p) => withPersonChoice(p, choice, key, this.subject(), this.stored()));
      this.showImages(this.state()?.persons.find((p) => p.id === id)?.fields ?? []);
    } else {
      this.changeRelation(id, (r) => ({ ...r, checked: choice !== 'skip', match: { ...r.match, choice, key } }));
    }
  }

  /* ---------------------------------------------------------------- pictures */

  /** Portraits are loaded only for the persons the user opens. */
  protected onExpanded(value: unknown): void {
    const open = new Set(Array.isArray(value) ? value : [value]);
    for (const person of this.state()?.persons ?? []) {
      if (open.has(person.id)) this.showImages(person.fields);
    }
  }

  private showImages(fields: ReviewField[]): void {
    for (const field of fields) {
      if (field.kind === 'image' && !this.previews()[field.id]) void this.showImage(field.id, field.imageUrls);
    }
  }

  private async showImage(id: string, imageUrls: string[]): Promise<void> {
    this.previews.update((all) => ({ ...all, [id]: { isLoading: true, url: '' } }));
    const image = await this.loadImage()(imageUrls);
    if (this.isDestroyed) return;
    this.previews.update((all) => ({ ...all, [id]: { isLoading: false, url: image ? URL.createObjectURL(image) : '' } }));
    if (!image) this.state.update((review) => review && this.withoutFailedImages(review));
  }

  /** A picture that could not be loaded must not stay ticked. */
  private withoutFailedImages(review: WebExtractReview): WebExtractReview {
    const untick = (fields: ReviewField[]): ReviewField[] => fields.map((f) => {
      const preview = this.previews()[f.id];
      return f.kind === 'image' && f.checked && preview && !preview.isLoading && !preview.url ? { ...f, checked: false } : f;
    });
    return { ...review, fields: untick(review.fields), persons: review.persons.map((p) => ({ ...p, fields: untick(p.fields) })) };
  }

  /* ---------------------------------------------------------------- texts */

  // a template outlet hands its context over untyped
  protected asFields(fields: unknown): ReviewField[] { return fields as ReviewField[]; }
  protected asHints(hints: unknown): ReviewHint[] { return hints as ReviewHint[]; }
  protected asMatch(match: unknown): ReviewMatch { return match as ReviewMatch; }

  protected fill(template: string, params: Record<string, unknown>): string {
    return fill(template, params);
  }

  protected withDetail(label: string, detail: string): string {
    return detail ? `${label}: ${detail}` : label;
  }

  protected personName(person: ReviewPerson): string {
    return `${person.found.firstName} ${person.found.lastName}`.trim();
  }

  protected relationLine(relation: ReviewRelation): string {
    const label = this.withDetail(this.i18n[`relation_${relation.kind}`](), relation.role);
    return relation.from ? `${label}, ${viewDate(relation.from)}` : label;
  }

  protected matchLabel(match: ReviewMatch): string {
    return this.i18n[`match_${match.certainty}`]();
  }

  protected matchColor(match: ReviewMatch): string {
    return match.certainty === 'certain' ? 'success' : match.certainty === 'new' ? 'primary' : 'warning';
  }

  protected choiceValue(match: ReviewMatch): string {
    return match.choice === 'link' ? `link:${match.key}` : match.choice;
  }

  /** Candidates share a name, so a person is shown with an email address to tell them apart. */
  protected candidateLabel(candidate: { key: string; name: string }, isOrg: boolean): string {
    if (isOrg) return fill(this.i18n.match_sameOrg(), { name: candidate.name });
    const email = this.stored().persons.find((p) => p.okey === candidate.key)?.emails[0];
    return fill(this.i18n.match_samePerson(), { name: email ? `${candidate.name}, ${email}` : candidate.name });
  }

  protected fieldLabel(field: ReviewField, kind: 'person' | 'org'): string {
    switch (field.kind) {
      case 'date': return this.dateLabel(kind);
      case 'image': return kind === 'person' ? this.i18n.field_portrait() : this.i18n.field_logo();
      case 'address': return this.i18n[`field_${field.address.channel}`]();
      default: return this.i18n[`field_${field.kind}`]();
    }
  }

  protected fieldValue(field: ReviewField): string {
    switch (field.kind) {
      case 'date': return viewDate(field.value);
      case 'address': return field.address.channel === 'postal' ? postalLine(field.address) : field.address.value;
      case 'image': return '';
      default: return field.value;
    }
  }

  protected hintLine(hint: ReviewHint, kind: 'person' | 'org'): string {
    const show = (value: string): string => (hint.kind === 'date' ? viewDate(value) : value);
    const label = hint.kind === 'date' ? this.dateLabel(kind) : this.i18n.field_postal();
    return fill(this.i18n.hint(), { label, found: show(hint.found), stored: show(hint.stored) });
  }

  private dateLabel(kind: 'person' | 'org'): string {
    return kind === 'person' ? this.i18n.field_dateOfBirth() : this.i18n.field_dateOfFoundation();
  }
}

const viewDate = (storeDate: string): string => convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.ViewDate, false);
