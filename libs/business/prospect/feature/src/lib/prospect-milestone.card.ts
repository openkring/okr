import { Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonAccordionGroup, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonChip } from '@ionic/angular';
import { of } from 'rxjs';

import { ProspectMilestone, ProspectModel } from '@okr/shared-models';
import { PrettyDatePipe } from '@okr/shared-pipes';
import { I18nService } from '@okr/shared-i18n';
import { fill } from '@okr/shared-util-core';

import { CommentService } from '@okr/comment-data-access';
import { CommentsList } from '@okr/comment-ui';
import { PROSPECT_I18N_KEYS, ProspectI18n, hasMilestoneTag, milestoneKindLabel, milestoneTag } from '@okr/business-prospect-util';

import { ProspectFilesAccordion } from './prospect-files.accordion';

/**
 * One milestone of a prospect on its page (spec 1.209 §4.7): kind, open or done, effort, tenant, due and done
 * date, the comments written under it (`tags = milestone:<kind>`) and its private files (same tag).
 */
@Component({
  selector: 'okr-prospect-milestone-card',
  standalone: true,
  imports: [
    PrettyDatePipe, CommentsList, ProspectFilesAccordion,
    IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonChip, IonAccordionGroup,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } } .facts p { margin: 2px 0; }`],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ title() }}</ion-card-title>
        <ion-card-subtitle>{{ effortText() }}</ion-card-subtitle>
      </ion-card-header>
      <ion-card-content>
        <div class="facts">
          @if (milestone().doneDate) {
            <ion-chip color="success">{{ i18n.milestone_done() }}</ion-chip>
          } @else {
            <ion-chip color="warning">{{ i18n.milestone_open() }}</ion-chip>
          }
          @if (milestone().tenantId) { <p>{{ i18n.milestone_tenant() }}: {{ milestone().tenantId }}</p> }
          @if (milestone().dueDate) { <p>{{ i18n.milestone_due() }}: {{ milestone().dueDate | prettyDate }}</p> }
          @if (milestone().doneDate) { <p>{{ i18n.milestone_done_date() }}: {{ milestone().doneDate | prettyDate }}</p> }
        </div>
        @if (comments().length > 0) {
          <okr-comments-list [comments]="comments()" [empty]="''" />
        }
      </ion-card-content>
      <ion-accordion-group>
        <okr-prospect-files-accordion [prospect]="prospect()" [tag]="tag()" [readOnly]="readOnly()" />
      </ion-accordion-group>
    </ion-card>
  `,
})
export class ProspectMilestoneCard {
  private readonly commentService = inject(CommentService);
  protected readonly i18n = inject(I18nService).translateAll(PROSPECT_I18N_KEYS) as ProspectI18n;

  public readonly prospect = input.required<ProspectModel>();
  public readonly milestone = input.required<ProspectMilestone>();
  public readonly readOnly = input(true);

  protected readonly tag = computed(() => milestoneTag(this.milestone().kind));
  protected readonly title = computed(() => milestoneKindLabel(this.i18n, this.milestone().kind));
  protected readonly effortText = computed(() => fill(this.i18n.milestone_days(), { days: this.milestone().effortDays || 0 }));

  private readonly commentsResource = rxResource({
    params: () => this.prospect().okey,
    stream: ({ params }) => (params ? this.commentService.list(`prospect.${params}`) : of([])),
  });
  /** only the comments of this milestone, oldest first */
  protected readonly comments = computed(() => (this.commentsResource.value() ?? []).filter((c) => hasMilestoneTag(c.tags, this.milestone().kind)));
}
