import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ActionSheetController, IonCard, IonCardContent, IonIcon, IonItem, IonItemOption, IonItemOptions, IonItemSliding, IonLabel, IonList, IonButton, IonListHeader } from '@ionic/angular';

import { ListItemModel, ListSection } from '@okr/shared-models';
import { EmptyList, ErrorNote, OptionalCardHeader, Spinner, TextInput } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';

import { ListStore } from './list-section.store';

/**
 * A shared checklist for the members of a group (spec 1.195): add entries, tick them off, rename or
 * delete them, clear the ticked ones. The entries live in `listItems`, keyed by this section's okey.
 * In the page's edit mode it is read-only.
 */
@Component({
  selector: 'okr-list-section',
  standalone: true,
  providers: [ListStore],
  imports: [
    NgTemplateOutlet, SvgIconPipe, OptionalCardHeader, Spinner, EmptyList, TextInput, ErrorNote,
    IonCard, IonCardContent, IonIcon, IonItem, IonItemOption, IonItemOptions, IonItemSliding, IonLabel, IonList, IonButton, IonListHeader,
  ],
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
    .add-row { display: flex; align-items: center; gap: 4px; }
    .add-row okr-text-input { flex: 1; }
    ion-item ion-icon.check { font-size: 24px; margin-inline-end: 12px; cursor: pointer; }
    ion-item.done ion-label .name { text-decoration: line-through; color: var(--ion-color-medium); }
    ion-item.done ion-note, .by { font-size: 0.8em; color: var(--ion-color-medium); }
    .count { padding: 8px 16px 0; text-align: end; font-size: 0.9em; font-variant-numeric: tabular-nums; color: var(--ion-color-medium); }
    .clear { display: flex; justify-content: center; }
  `],
  template: `
    @if (section(); as section) {
      <ion-card>
        <okr-optional-card-header [intro]="section.intro" [introPosition]="section.introPosition" [title]="section.title" [subTitle]="section.subTitle" />
        <ion-card-content>
          @if (!store.canUse()) {
            <okr-empty-list [message]="store.i18n.list_members_only()" />
          } @else {
            @if (store.total() > 0) {
              <div class="count" aria-live="polite">{{ store.doneCount() }} / {{ store.total() }}</div>
            }
            <div class="add-row">
              <okr-text-input
                [(value)]="newName"
                [i18n]="addI18n()"
                [readOnly]="editMode()"
                [maxLength]="store.nameMaxLength()"
                [clearInput]="false"
                (keydown.enter)="add()" />
              <ion-button fill="clear" [disabled]="editMode() || !canAdd()" [attr.aria-label]="store.i18n.list_add_button()" (click)="add()">
                <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
              </ion-button>
            </div>
            @if (newName().length > 0) {
              <okr-error-note [errors]="newNameErrors()" />
            }

            @if (store.isLoading()) {
              <okr-spinner />
            } @else if (store.total() === 0) {
              <okr-empty-list [message]="store.i18n.list_empty()" />
            } @else {
              <ion-list lines="inset">
                @for (item of store.open(); track item.okey) {
                  <ng-container *ngTemplateOutlet="entry; context: { $implicit: item }" />
                }
                @if (store.done().length > 0) {
                  <ion-list-header>{{ store.i18n.list_done_header() }}</ion-list-header>
                  @for (item of store.done(); track item.okey) {
                    <ng-container *ngTemplateOutlet="entry; context: { $implicit: item }" />
                  }
                }
              </ion-list>
              @if (store.config().allowClear !== false && store.doneCount() > 0) {
                <div class="clear">
                  <ion-button fill="clear" [disabled]="editMode()" (click)="store.clearCompleted()">{{ store.i18n.list_clear() }}</ion-button>
                </div>
              }
            }
          }
        </ion-card-content>
      </ion-card>
    }

    <ng-template #entry let-item>
      <ion-item-sliding [disabled]="editMode()">
        <ion-item [class.done]="!!item.completedAt" [button]="!editMode()" [detail]="false" (click)="toggle(item)">
          <ion-icon class="check" slot="start" [attr.aria-label]="store.i18n.list_toggle()" src="{{ (item.completedAt ? 'checkbox-circle' : 'radio-button-off') | svgIcon }}" />
          <ion-label>
            <span class="name">{{ item.name }}</span>
            @if (item.completedAt) {
              <div class="by">{{ doneBy(item) }}</div>
            }
          </ion-label>
          <ion-button slot="end" fill="clear" [disabled]="editMode()" [attr.aria-label]="store.i18n.list_more()" (click)="showActions(item); $event.stopPropagation()">
            <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
          </ion-button>
        </ion-item>
        <ion-item-options side="end">
          <ion-item-option color="danger" (click)="store.remove(item)">
            <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
          </ion-item-option>
        </ion-item-options>
      </ion-item-sliding>
    </ng-template>
  `,
})
export class ListSectionComponent {
  protected readonly store = inject(ListStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  // inputs
  public section = input<ListSection>();
  public editMode = input<boolean>(false);

  protected readonly newName = signal('');
  protected readonly addI18n = computed(() => ({
    name: this.store.i18n.list_add_name(),
    label: this.store.i18n.list_add_label(),
    placeholder: this.store.i18n.list_add_placeholder(),
    helper: this.store.i18n.list_add_helper(),
  }));
  protected readonly newNameErrors = computed(() => this.store.errorsOf(this.newName().trim()));
  protected readonly canAdd = computed(() => this.newName().trim().length > 0 && this.newNameErrors().length === 0);

  constructor() {
    effect(() => {
      const section = this.section();
      if (!section) return;
      this.store.setConfig(section.okey, section.properties, this.editMode());
    });
  }

  protected async add(): Promise<void> {
    if (!this.canAdd()) return;
    // keep the text until the write succeeded, so a failed add loses nothing
    const name = this.newName();
    if (await this.store.add(name) && this.newName() === name) this.newName.set('');
  }

  protected async toggle(item: ListItemModel): Promise<void> {
    await this.store.toggle(item);
  }

  /** «Anna · 10:42» */
  protected doneBy(item: ListItemModel): string {
    const time = item.completedAt ? new Date(item.completedAt) : undefined;
    const hhmm = time && !isNaN(time.getTime())
      ? time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
      : '';
    return [item.completedBy?.name1, hhmm].filter(Boolean).join(' · ');
  }

  protected async showActions(item: ListItemModel): Promise<void> {
    if (this.editMode()) return;
    const options = createActionSheetOptions(item.name);
    options.buttons.push(
      createActionSheetButton('list.rename', this.store.i18n.list_rename(), this.imgixBaseUrl, 'edit'),
      createActionSheetButton('list.delete', this.store.i18n.list_delete(), this.imgixBaseUrl, 'trash'),
      createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'),
    );
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    switch (data?.action) {
      case 'list.rename': await this.store.promptRename(item); break;
      case 'list.delete': await this.store.remove(item); break;
    }
  }
}
