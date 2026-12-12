import { Component, computed, effect, inject, input } from '@angular/core';
import {
  IonAccordionGroup, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonChip, IonContent, IonIcon, IonNote,
} from '@ionic/angular';

import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Header, Spinner } from '@okr/shared-ui';
import { fill, hasRole } from '@okr/shared-util-core';

import { CommentsCard } from '@okr/comment-feature';
import { AddressesAccordion } from '@okr/subject-address-feature';
import { isAgentAllowed, isDue, isStageChangeable, milestonesOf, prospectStage, totalEffort } from '@okr/business-prospect-util';

import { ProspectFilesAccordion } from './prospect-files.accordion';
import { ProspectMilestoneCard } from './prospect-milestone.card';
import { ProspectStore } from './prospect.store';

/**
 * One prospect in full (spec 1.192 §5.5), at `prospect/:prospectKey`: header (name, segment, stage),
 * the contact data from `addresses` (`parentKey = 'prospect.<okey>'`, admins read the vault), the
 * website, the accepted summary, the next step, and the timeline (comments, newest first) with
 * «Notiz / Anruf / Demo erfassen».
 *
 * A page rather than a modal: a lead is worked over weeks and linked to by URL.
 *
 * A withdrawn or archived lead is shown read-only: no agent actions, no edit, no Versand
 * (`isAgentAllowed`).
 */
@Component({
  selector: 'okr-prospect-page',
  standalone: true,
  imports: [
    SvgIconPipe, PrettyDatePipe,
    Header, Spinner, EmptyList, CommentsCard, AddressesAccordion, ProspectFilesAccordion, ProspectMilestoneCard,
    IonContent, IonAccordionGroup, IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonChip, IonButton, IonIcon, IonNote,
  ],
  providers: [ProspectStore],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .text { white-space: pre-line; }
    .actions { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 8px 8px; }
    .due { color: var(--ion-color-danger); }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" />
    <ion-content>
      @if(isLoading()) {
        <okr-spinner />
      } @else if(!prospect()) {
        <okr-empty-list [message]="store.i18n.page_not_found()" />
      } @else {
        @let p = prospect()!;
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ p.name }}</ion-card-title>
            <ion-card-subtitle>
              {{ store.segmentLabel(p.segment) }}@if(p.city) { · {{ p.city }} }@if(p.orgSize) { · {{ p.orgSize }} }
            </ion-card-subtitle>
          </ion-card-header>
          <ion-card-content>
            @if(store.isPlatform() && p.status === 'withdrawn') {
              <ion-chip color="medium">{{ store.statusLabel(p.status) }}</ion-chip>
              <p>{{ store.i18n.page_withdrawn() }}</p>
            } @else {
              <ion-chip color="primary">{{ stageLabel() }}</ion-chip>
            }
            @if(p.city) { <p>{{ store.i18n.form_location() }}: {{ p.city }}</p> }
            @if(store.isPlatform()) {
              <p>{{ store.i18n.page_newsletter() }}: {{ newsletterLabel() }}</p>
            }
            @if(p.contactName) {
              <p>{{ store.i18n.form_contact_name() }}:
                @if(p.personKey) {
                  <a href="javascript:void(0)" (click)="store.openPerson(p.personKey)">{{ p.contactName }}</a>
                } @else {
                  {{ p.contactName }}
                }
              </p>
            }
            @if(p.website) {
              <p>{{ store.i18n.page_website() }}: <a [href]="p.website" target="_blank" rel="noopener noreferrer">{{ p.website }}</a></p>
            }
          </ion-card-content>
          @if(isLive()) {
            <div class="actions">
              <ion-button size="small" fill="outline" (click)="store.edit(p)">
                <ion-icon slot="start" src="{{ 'edit' | svgIcon }}" />{{ store.i18n.as_edit() }}
              </ion-button>
              @if(canChangeStage()) {
                <ion-button size="small" fill="outline" (click)="store.chooseStage(p)">
                  <ion-icon slot="start" src="{{ 'flag' | svgIcon }}" />{{ store.i18n.as_stage() }}
                </ion-button>
              }
              @if(store.isPlatform()) {
                <ion-button size="small" fill="outline" (click)="store.summarize(p)">
                  <ion-icon slot="start" src="{{ 'sparkles' | svgIcon }}" />{{ store.i18n.as_summarize() }}
                </ion-button>
                <ion-button size="small" fill="outline" (click)="store.draftFollowUp(p)">
                  <ion-icon slot="start" src="{{ 'mail' | svgIcon }}" />{{ store.i18n.as_follow_up() }}
                </ion-button>
                <ion-button size="small" fill="outline" (click)="store.inviteToNewsletter(p)">
                  <ion-icon slot="start" src="{{ 'mail' | svgIcon }}" />{{ store.i18n.as_newsletter() }}
                </ion-button>
                <ion-button size="small" fill="outline" (click)="store.enrichFromWebsite(p)">
                  <ion-icon slot="start" src="{{ 'globe' | svgIcon }}" />{{ store.i18n.as_website() }}
                </ion-button>
              }
            </div>
          }
        </ion-card>

        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-accordion-group value="addresses" [multiple]="true">
              <okr-addresses-accordion [parentKey]="parentKey()" [readOnly]="!isLive()" [priv]="priv()"
                [label]="store.i18n.page_contact()" />
              <okr-prospect-files-accordion [prospect]="p" [readOnly]="!isLive()" />
            </ion-accordion-group>
          </ion-card-content>
        </ion-card>

        @if(milestones().length > 0) {
          <ion-card>
            <ion-card-header>
              <ion-card-subtitle>{{ store.i18n.milestone_title() }} · {{ totalText() }}</ion-card-subtitle>
            </ion-card-header>
          </ion-card>
          @for(m of milestones(); track m.kind) {
            <okr-prospect-milestone-card [prospect]="p" [milestone]="m" [readOnly]="!isLive()" />
          }
        }

        <ion-card>
          <ion-card-header>
            <ion-card-subtitle>{{ store.i18n.page_summary() }}</ion-card-subtitle>
          </ion-card-header>
          <ion-card-content>
            @if(p.summary) {
              <p class="text">{{ p.summary }}</p>
              @if(p.summaryAt) { <ion-note>{{ p.summaryAt | prettyDate }}</ion-note> }
            } @else {
              <p>{{ store.i18n.page_summary_empty() }}</p>
            }
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header>
            <ion-card-subtitle>{{ store.i18n.page_next_step() }}</ion-card-subtitle>
          </ion-card-header>
          <ion-card-content>
            @if(p.nextStep || p.nextStepDate) {
              <p [class.due]="due()">{{ p.nextStep }}@if(p.nextStepDate) { — {{ p.nextStepDate | prettyDate }} }</p>
            } @else {
              <p>{{ store.i18n.page_next_step_empty() }}</p>
            }
          </ion-card-content>
          @if(isLive()) {
            <div class="actions">
              <ion-button size="small" fill="outline" (click)="store.recordActivity(p, 'note')">
                <ion-icon slot="start" src="{{ 'note' | svgIcon }}" />{{ store.i18n.record_note() }}
              </ion-button>
              <ion-button size="small" fill="outline" (click)="store.recordActivity(p, 'call')">
                <ion-icon slot="start" src="{{ 'tel' | svgIcon }}" />{{ store.i18n.record_call() }}
              </ion-button>
              <ion-button size="small" fill="outline" (click)="store.recordActivity(p, 'demo')">
                <ion-icon slot="start" src="{{ 'video' | svgIcon }}" />{{ store.i18n.record_demo() }}
              </ion-button>
            </div>
          }
        </ion-card>

        <okr-comments-card [parentKey]="parentKey()" [readOnly]="!isLive()" />
      }
    </ion-content>
  `,
})
export class ProspectPage {
  protected readonly store = inject(ProspectStore);

  /** Route param — `/prospect/:prospectKey`. Unbound route inputs arrive as undefined, never as a default. */
  public readonly prospectKey = input<string | undefined>();

  protected readonly prospect = computed(() => this.store.prospect());
  protected readonly isLoading = computed(() => this.store.isProspectLoading() && !this.prospect());
  protected readonly parentKey = computed(() => `prospect.${this.prospectKey() ?? ''}`);
  protected readonly priv = computed(() => this.store.appStore.privacySettings());
  protected readonly isAdmin = computed(() => hasRole('admin', this.store.currentUser()));
  protected readonly isLive = computed(() => {
    const p = this.prospect();
    return !!p && this.isAdmin() && isAgentAllowed(p);
  });
  /** any live lead may change its stage by hand: no «Stufe» button only for a withdrawn or archived one */
  protected readonly canChangeStage = computed(() => {
    const p = this.prospect();
    return !!p && isStageChangeable(p);
  });
  protected readonly stageLabel = computed(() => {
    const p = this.prospect();
    return p ? this.store.stageLabels()[prospectStage(p)] : '';
  });
  protected readonly due = computed(() => {
    const p = this.prospect();
    return !!p && isDue(p);
  });
  protected readonly newsletterLabel = computed(() => {
    switch (this.store.newsletterState()) {
      case 'active': return this.store.i18n.page_newsletter_active();
      case 'ended': return this.store.i18n.page_newsletter_ended();
      default: return this.store.i18n.page_newsletter_none();
    }
  });
  protected readonly milestones = computed(() => {
    const p = this.prospect();
    return p ? milestonesOf(p) : [];
  });
  protected readonly totalText = computed(() =>
    fill(this.store.i18n.milestone_total(), { days: totalEffort(this.milestones()) }));
  protected readonly title = computed(() => this.prospect()?.name || this.store.i18n.as_title());

  constructor() {
    effect(() => this.store.setProspectKey(this.prospectKey() ?? ''));
  }

}
