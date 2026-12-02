import { Component, computed, inject, input, signal } from '@angular/core';
import { IonAccordion, IonAccordionGroup, IonAvatar, IonCheckbox, IonContent, IonItem, IonLabel, IonList, IonNote, ModalController } from '@ionic/angular';

import { AvatarInfo } from '@okr/shared-models';
import { FullNamePipe } from '@okr/shared-pipes';
import { ChangeConfirmation, Header, ImgDirective } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { AvatarPipe } from '@okr/avatar-ui';
import { AttendeeEmailCategory } from '@okr/calendar-calevent-util';

/** One accordion of the picker: a non-empty attendee category with its translated name. */
export type AttendeeEmailGroup = { key: AttendeeEmailCategory; label: string; persons: AvatarInfo[] };

export type AttendeeEmailSelectI18n = { title: string; intro: string; next: string; cancel: string };

/**
 * Picker for «Email Adressen kopieren»: whose addresses to copy. One accordion per non-empty
 * attendee category (participants, waiting list, undecided, declined); the checkbox in a header
 * selects or clears the whole category, the opened accordion shows its people with avatars to pick
 * one by one. Confirming dismisses with the chosen person keys (role `confirm`). The modal does not
 * inject the store; the caller hands in the groups and the labels.
 */
@Component({
  selector: 'okr-attendee-email-select-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, ImgDirective, AvatarPipe, FullNamePipe,
    IonContent, IonAccordionGroup, IonAccordion, IonItem, IonLabel, IonList, IonNote, IonCheckbox, IonAvatar,
  ],
  styles: [`
    ion-avatar { width: 30px; height: 30px; background-color: var(--ion-color-light); }
    ion-accordion.accordion-expanded > ion-item[slot="header"] ion-label { font-weight: 600; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n().title }" [isModal]="true" />
    @if (selected().size > 0) {
      <okr-change-confirmation [i18n]="{ cancel: i18n().cancel, save: nextLabel() }"
        (saveClicked)="confirm()" (cancelClicked)="resetSelection()" />
    }
    <ion-content>
      <ion-item lines="none">
        <ion-label class="ion-text-wrap">{{ i18n().intro }}</ion-label>
      </ion-item>
      <ion-accordion-group [multiple]="true">
        @for (group of groups(); track group.key) {
          <ion-accordion [value]="group.key" toggle-icon-slot="end">
            <ion-item slot="header">
              <ion-checkbox slot="start" aria-label="{{ group.label }}"
                [checked]="stateOf(group) === 'all'" [indeterminate]="stateOf(group) === 'some'"
                (click)="$event.stopPropagation()" (ionChange)="toggleGroup(group)" />
              <ion-label>{{ group.label }}</ion-label>
              <ion-note slot="end">{{ countOf(group) }}/{{ group.persons.length }}</ion-note>
            </ion-item>
            <ion-list slot="content" lines="inset">
              @for (person of group.persons; track person.key) {
                <ion-item button (click)="toggle(person.key)">
                  <ion-checkbox slot="start" aria-label="{{ person.name1 | fullName:person.name2 }}"
                    [checked]="selected().has(person.key)"
                    (click)="$event.stopPropagation()" (ionChange)="toggle(person.key)" />
                  <ion-avatar slot="start">
                    <img okrImg src="{{ 'person.' + person.key | avatar:'person' }}" alt="avatar" />
                  </ion-avatar>
                  <ion-label>{{ person.name1 | fullName:person.name2 }}</ion-label>
                </ion-item>
              }
            </ion-list>
          </ion-accordion>
        }
      </ion-accordion-group>
    </ion-content>
  `,
})
export class AttendeeEmailSelectModal {
  private readonly modalController = inject(ModalController);

  /** The non-empty categories, in display order. */
  public readonly groups = input.required<AttendeeEmailGroup[]>();
  public readonly i18n = input.required<AttendeeEmailSelectI18n>();

  protected readonly selected = signal<ReadonlySet<string>>(new Set<string>());
  protected readonly nextLabel = computed(() => fill(this.i18n().next, { n: this.selected().size }));

  protected countOf(group: AttendeeEmailGroup): number {
    return group.persons.filter(p => this.selected().has(p.key)).length;
  }

  protected stateOf(group: AttendeeEmailGroup): 'all' | 'some' | 'none' {
    const n = this.countOf(group);
    return n === 0 ? 'none' : n === group.persons.length ? 'all' : 'some';
  }

  /** header checkbox: a fully selected category is cleared, any other is selected completely */
  protected toggleGroup(group: AttendeeEmailGroup): void {
    const next = new Set(this.selected());
    const clear = this.stateOf(group) === 'all';
    for (const p of group.persons) {
      if (clear) next.delete(p.key); else next.add(p.key);
    }
    this.selected.set(next);
  }

  protected toggle(personKey: string): void {
    const next = new Set(this.selected());
    if (!next.delete(personKey)) next.add(personKey);
    this.selected.set(next);
  }

  /** the change-confirmation's cancel: drop the selection, stay in the picker */
  protected resetSelection(): void {
    this.selected.set(new Set<string>());
  }

  protected async confirm(): Promise<void> {
    if (this.selected().size === 0) return;
    await dismissOverlay(this.modalController, [...this.selected()], 'confirm');
  }
}
