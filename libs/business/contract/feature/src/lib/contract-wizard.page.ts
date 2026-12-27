import { Component, computed, effect, inject, input, OnInit, untracked, viewChild } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { Router } from '@angular/router';
import {
  IonButton, IonButtons, IonContent, IonFooter, IonIcon, IonItem, IonLabel, IonList, IonNote, IonSpinner, IonToolbar,
} from '@ionic/angular';

import { ContractWizardDetailsForm, ContractWizardPartiesForm, WizardSelectTarget } from '@okr/business-contract-ui';
import { historyAfterSave, TemplateEntry, WIZARD_STEPS } from '@okr/business-contract-util';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Header, Spinner } from '@okr/shared-ui';
import { AlertService, AppNavigationService } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

import { ContractWizardStore } from './contract-wizard.store';

/**
 * `/contract/new` (spec 1.246): template, parties, details, preview; then the contract is saved as a draft.
 * `/contract/new-version/:contractKey` is the same page for a new version, which it does not offer yet.
 */
@Component({
  selector: 'okr-contract-wizard-page',
  standalone: true,
  imports: [
    ContractWizardDetailsForm, ContractWizardPartiesForm, EmptyList, Header, Spinner, SvgIconPipe,
    IonButton, IonButtons, IonContent, IonFooter, IonIcon, IonItem, IonLabel, IonList, IonNote, IonSpinner, IonToolbar,
  ],
  providers: [ContractWizardStore],
  styles: [`
    .progress { margin: 0; padding: 12px 16px 4px; color: var(--ion-color-medium-shade); }
    .note { display: block; padding: 8px 16px; }
    .status { display: flex; align-items: center; gap: 12px; padding: 16px; }
    .preview-frame { display: block; width: 100%; height: calc(100vh - 260px); min-height: 320px; border: none; }
  `],
  template: `
    <okr-header [i18n]="headerI18n()" />

    <ion-content class="ion-no-padding">
      @if (store.isNewVersion()) {
        <okr-empty-list [message]="i18n.wizard_newVersion()" />
      } @else {
        <p class="progress" aria-live="polite">{{ progress() }}</p>
        @if (store.templateText(); as text) { <ion-note class="note">{{ text }}</ion-note> }
        @if (store.problemText(); as problem) {
          <ion-note class="note" color="danger" role="alert">{{ problem }}</ion-note>
          @if (store.problem()?.kind === 'alreadySaved') {
            <ion-button class="ion-margin-start" size="small" (click)="openSavedContract()">{{ i18n.wizard_openContract() }}</ion-button>
          }
        }

        @switch (store.step()) {
          @case ('template') {
            @if (store.templateList().state === 'loading') {
              <okr-spinner />
            } @else if (store.templateList().hasFailed) {
              <ion-note class="note" color="danger" role="alert">{{ i18n.wizard_template_failed() }}</ion-note>
              <ion-button fill="clear" (click)="store.reloadTemplates()">{{ i18n.wizard_retry() }}</ion-button>
            } @else if (store.templateList().state === 'none') {
              <okr-empty-list [message]="i18n.wizard_template_none()" />
              @if (store.canManageTemplates()) {
                <ion-button fill="clear" (click)="openTemplates()">{{ i18n.wizard_template_manage() }}</ion-button>
              }
            }
            @if (store.templates().length > 0) {
              <ion-list lines="full">
                @for (entry of store.templates(); track entry.template.okey) {
                  <ion-item button detail (click)="store.chooseTemplate(entry)" [attr.aria-current]="isChosen(entry) ? 'true' : null">
                    <ion-icon slot="start" src="{{ 'document' | svgIcon }}" [color]="isChosen(entry) ? 'primary' : undefined" />
                    <ion-label>
                      <h2>{{ entry.template.name }}</h2>
                      @if (entry.template.description) { <p>{{ entry.template.description }}</p> }
                    </ion-label>
                  </ion-item>
                }
              </ion-list>
            }
          }
          @case ('parties') {
            <okr-contract-wizard-parties-form [i18n]="i18n" [people]="store.people()"
              (selectClicked)="select($event)" (removeClicked)="store.removeSigner($event.side, $event.person)" />
          }
          @case ('details') {
            <okr-contract-wizard-details-form [i18n]="i18n" [formData]="store.standard()" (formDataChange)="store.setStandard($event)"
              [definition]="store.definition()" [answers]="store.answers().answers" [categories]="store.appStore.allCategories()"
              [choices]="store.choices()" [otherI18n]="store.otherI18n()" [pickI18n]="store.pickI18n()"
              (answersChange)="store.setAnswers($event)" (answersValid)="store.setAnswersValid($event)" />
          }
          @case ('preview') {
            @if (store.missingAddressText(); as text) { <ion-note class="note" color="warning">{{ text }}</ion-note> }
            @if (store.accessText(); as text) { <ion-note class="note">{{ text }}</ion-note> }
            @if (store.isPreviewLoading()) {
              <div class="status" role="status"><ion-spinner /> {{ i18n.wizard_preview_loading() }}</div>
            } @else if (previewUrl(); as url) {
              <iframe [src]="url" class="preview-frame" [title]="i18n.wizard_preview_frame()"></iframe>
            } @else {
              <ion-button fill="clear" [disabled]="store.isSaving()" (click)="store.loadPreview()">{{ i18n.wizard_retry() }}</ion-button>
            }
          }
        }
      }
    </ion-content>

    @if (!store.isNewVersion()) {
      <ion-footer>
        <!-- next to the button it explains, also when the step is longer than the screen -->
        @for (hint of store.hints(); track hint) {
          <ion-note class="note" color="medium">{{ hint }}</ion-note>
        }
        @if (store.isSaving()) {
          <div class="status" role="status"><ion-spinner /> {{ i18n.wizard_saving() }}</div>
        }
        <ion-toolbar>
          @if (store.step() !== 'template') {
            <ion-buttons slot="start">
              <ion-button [disabled]="store.isSaving()" (click)="store.back()">{{ i18n.wizard_back() }}</ion-button>
            </ion-buttons>
          }
          <ion-buttons slot="end">
            @if (store.step() === 'preview') {
              <ion-button fill="solid" color="primary" [disabled]="!store.canSave()" (click)="save()">{{ i18n.wizard_save() }}</ion-button>
            } @else {
              <ion-button fill="solid" color="primary" [disabled]="!store.canGoOn()" (click)="store.next()">{{ i18n.wizard_next() }}</ion-button>
            }
          </ion-buttons>
        </ion-toolbar>
      </ion-footer>
    }
  `,
})
export class ContractWizardPage implements OnInit {
  protected readonly store = inject(ContractWizardStore);
  private readonly alertService = inject(AlertService);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);

  /** route param of `contract/new-version/:contractKey`; undefined for a new contract */
  public readonly contractKey = input<string | undefined>();

  private readonly content = viewChild(IonContent);
  /** the page was left; Ionic may keep it and show it again */
  private hasLeft = false;

  protected readonly i18n = this.store.i18n;
  protected readonly headerI18n = computed(() => ({ title: this.i18n.wizard_title() }));
  protected readonly progress = computed(() => {
    const step = this.store.step();
    return fill(this.i18n.wizard_progress(), { step: WIZARD_STEPS.indexOf(step) + 1, count: WIZARD_STEPS.length, name: this.i18n[`wizard_step_${step}`]() });
  });
  /** computed, so that the frame loads again only for another link */
  protected readonly previewUrl = computed<SafeResourceUrl | undefined>(() => {
    const url = this.store.previewUrl();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : undefined;
  });

  public constructor() {
    // every step starts at its top, also a refusal that is shown there
    effect(() => {
      this.store.step();
      this.store.problem();
      untracked(() => void this.content()?.scrollToTop?.());
    });
  }

  public ngOnInit(): void {
    this.store.open(this.contractKey());
  }

  /** What was left behind is saved or given up: the wizard starts anew. */
  public ionViewWillEnter(): void {
    if (this.hasLeft) this.store.open(this.contractKey());
    this.hasLeft = false;
  }

  public ionViewDidLeave(): void {
    this.hasLeft = true;
    this.store.dropPreview();
  }

  /** Asked by `contractWizardLeaveGuard`. */
  public async canLeave(): Promise<boolean> {
    if (!this.store.hasUnsaved()) return true;
    // the contract may well be stored after the page is left
    const question = this.store.isSaving() ? this.i18n.wizard_leaveSaving() : this.i18n.wizard_leave();
    if (await this.alertService.confirm(question, true)) return true;
    // the close button has taken this page from the history already
    this.rememberThisPage();
    return false;
  }

  protected isChosen(entry: TemplateEntry): boolean {
    return this.store.chosen()?.template.okey === entry.template.okey;
  }

  protected select(target: WizardSelectTarget): void {
    if (target === 'recipientOrg' || target === 'sender') void this.store.selectOrg(target);
    else void this.store.selectPerson(target);
  }

  protected async save(): Promise<void> {
    if (!await this.store.save()) return;
    void this.alertService.showToast(this.i18n.wizard_saved());
    if (!this.hasLeft) await this.openContract();
  }

  protected async openSavedContract(): Promise<void> {
    this.store.markSaved();
    await this.openContract();
  }

  protected async openTemplates(): Promise<void> {
    this.rememberThisPage();
    this.appNavigationService.pushLink('/templates');
    await this.router.navigateByUrl('/templates');
  }

  /** The contract takes the place of the wizard, so that «back» does not return to it. */
  private async openContract(): Promise<void> {
    const url = `/contract/detail/${this.store.contractKey()}`;
    const history = historyAfterSave(this.appNavigationService.getLinkHistory(), url);
    this.appNavigationService.resetLinkHistory();
    history.forEach((link) => this.appNavigationService.pushLink(link));
    await this.router.navigateByUrl(url, { replaceUrl: true });
  }

  private rememberThisPage(): void {
    const url = this.router.url;
    if (this.appNavigationService.getLinkHistory().at(-1) !== url) this.appNavigationService.pushLink(url);
  }
}
