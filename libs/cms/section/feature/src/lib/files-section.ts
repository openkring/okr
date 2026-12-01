import { Component, computed, input } from '@angular/core';
import { IonCard, IonCardContent } from '@ionic/angular';

import { FILES_CONFIG_SHAPE, FilesConfig, FilesSection, SectionModel } from '@okr/shared-models';
import { OptionalCardHeader } from '@okr/shared-ui';
import { DocumentList } from '@okr/content-document-feature';
import { filesConfigListId } from '@okr/content-document-util';

/**
 * A file view on a content page (spec 1.189 §3.6): the file browser at the section's start folder,
 * with its preset filters, embedded at a fixed height — no own context menu, no sidebar (the list
 * runs in its embedded mode, as in the group view). A saved view's own page (type `files`) renders
 * the same list full-height instead.
 */
@Component({
  selector: 'okr-files-section',
  standalone: true,
  imports: [DocumentList, OptionalCardHeader, IonCard, IonCardContent],
  styles: [`
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
    ion-card-content { padding: 0; }
    /* DocumentList is a page (header + content): it needs a box to fill */
    .browser { display: block; position: relative; height: 70vh; min-height: 360px; }
  `],
  template: `
    <ion-card>
      <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition" [title]="section()?.title" [subTitle]="section()?.subTitle" />
      <ion-card-content>
        <div class="browser">
          <okr-document-list [listId]="listId()" [config]="config()" contextMenuName="disable"
            color="light" [view]="config().view" [showMenuButton]="false" />
        </div>
      </ion-card-content>
    </ion-card>
  `,
})
export class FilesSectionComponent {
  public readonly section = input<SectionModel>();
  public readonly editMode = input(false);

  /** the stored config over the defaults: a field added later is undefined on older sections */
  protected readonly config = computed((): FilesConfig => ({ ...FILES_CONFIG_SHAPE, ...((this.section() as FilesSection | undefined)?.properties ?? {}) }));
  protected readonly listId = computed(() => filesConfigListId(this.config()));
}
