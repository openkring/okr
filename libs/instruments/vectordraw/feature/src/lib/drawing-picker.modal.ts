import { Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonSearchbar, IonToolbar, ModalController } from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DrawingModel, RoleName } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Header } from '@okr/shared-ui';
import { AlertService, dismissOverlay } from '@okr/shared-util-angular';
import { nameMatches } from '@okr/shared-util-core';

import { DrawingService } from '@okr/instruments-vectordraw-data-access';
import { canViewDrawing, mayCreateDrawing } from '@okr/instruments-vectordraw-util';

import { DRAWING_FEATURE_I18N_KEYS, DrawingFeatureI18n } from './drawing-feature-i18n';

/** Rights a new drawing takes over from its consumer (section, board) — spec 1.239 §4.1. */
export interface DrawingInherit {
  roleNeeded: RoleName;
  editRoleNeeded: RoleName;
}

/** What `DrawingPickerModal` dismisses with (role 'confirm'); undefined when cancelled. */
export type DrawingPickerResult = { drawingKey: string } | undefined;

/**
 * Picks an existing drawing or creates a new one (spec 1.239 §8.1/§8.2). A picker, not an edit dialog: it changes
 * no record except creating the new drawing, which takes the consumer's rights (`inherit`). «Neue Zeichnung»
 * appears only when the user may give those rights (`mayCreateDrawing`): the inherited `editRoleNeeded` held, and
 * content manager rights for a public `roleNeeded` (spec 1.239 R5; the rules deny the rest), and the inherited
 * `roleNeeded` readable by the user — no drawing its author cannot open (R23).
 * Open it with `openDrawingPicker`.
 */
@Component({
  selector: 'okr-drawing-picker-modal',
  standalone: true,
  imports: [Header, EmptyList, SvgIconPipe, IonContent, IonToolbar, IonSearchbar, IonList, IonItem, IonLabel, IonButton, IonIcon],
  template: `
    <okr-header [i18n]="{ title: i18n.picker_title() }" [isModal]="true" />
    <ion-toolbar color="light">
      <ion-searchbar [placeholder]="i18n.picker_search()" [debounce]="200" (ionInput)="searchTerm.set($any($event).detail.value ?? '')" />
    </ion-toolbar>
    <ion-content class="ion-no-padding">
      @if (mayCreate()) {
        <ion-button expand="block" fill="clear" (click)="create()">
          <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />
          {{ i18n.picker_new() }}
        </ion-button>
      }
      @if (filtered().length === 0) {
        <okr-empty-list [message]="i18n.picker_empty()" />
      } @else {
        <ion-list lines="inset">
          @for (drawing of filtered(); track drawing.okey) {
            <ion-item button [detail]="false" (click)="pick(drawing.okey)">
              <ion-label>{{ drawing.name }}</ion-label>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class DrawingPickerModal {
  private readonly modalController = inject(ModalController);
  private readonly drawingService = inject(DrawingService);
  private readonly appStore = inject(AppStore);
  private readonly alertService = inject(AlertService);
  protected readonly i18n = inject(I18nService).translateAll(DRAWING_FEATURE_I18N_KEYS) as DrawingFeatureI18n;

  // inputs
  /** the rights of the consumer: a new drawing takes them over */
  public readonly inherit = input<DrawingInherit>({ roleNeeded: 'registered', editRoleNeeded: 'contentAdmin' });

  protected readonly searchTerm = signal('');
  /** the drawings the user may read: a member sends the provable roleNeeded query (a tenant query would be denied) */
  private readonly drawingsResource = rxResource({
    params: () => ({ currentUser: this.appStore.currentUser() }),
    stream: ({ params }) => this.drawingService.list(params.currentUser),
  });
  protected readonly filtered = computed(() => (this.drawingsResource.value() ?? [] as DrawingModel[])
    .filter((d) => canViewDrawing(d, this.appStore.currentUser()))
    .filter((d) => nameMatches(d.index, this.searchTerm())));
  protected readonly mayCreate = computed(() => mayCreateDrawing(this.inherit(), this.appStore.currentUser()));

  protected async pick(drawingKey: string): Promise<void> {
    await dismissOverlay(this.modalController, { drawingKey }, 'confirm');
  }

  protected async create(): Promise<void> {
    if (!this.mayCreate()) return;
    const name = (await this.alertService.okrPrompt(this.i18n.picker_newName(), this.i18n.picker_new()))?.trim();
    if (!name) return;
    const drawing = new DrawingModel(this.appStore.tenantId());
    drawing.name = name;
    drawing.roleNeeded = this.inherit().roleNeeded;
    drawing.editRoleNeeded = this.inherit().editRoleNeeded;
    const key = await this.drawingService.create(drawing, this.appStore.currentUser());
    if (key) await this.pick(key);
  }
}

/** Opens the picker; resolves to the chosen or created drawing, or undefined when cancelled. */
export async function openDrawingPicker(modalController: ModalController, inherit: DrawingInherit): Promise<DrawingPickerResult> {
  const modal = await modalController.create({
    component: DrawingPickerModal,
    cssClass: 'modal-fixed-height',
    componentProps: { inherit },
  });
  await modal.present();
  const { data, role } = await modal.onDidDismiss<{ drawingKey: string }>();
  return role === 'confirm' && data?.drawingKey ? data : undefined;
}
