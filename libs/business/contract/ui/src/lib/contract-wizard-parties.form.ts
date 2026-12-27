import { Component, computed, input, output } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonItem, IonNote } from '@ionic/angular';

import { AvatarInfo } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { fill, getAvatarName } from '@okr/shared-util-core';

import { AvatarLabel, AvatarSelect } from '@okr/avatar-ui';
import { ContractPeopleDraft, ContractWizardI18n, MAX_SIGNERS_PER_SIDE } from '@okr/business-contract-util';

/** What the form asks its parent to pick. The recipient and the sender are a person or an organisation each. */
export type WizardSelectTarget = 'recipientPerson' | 'recipientOrg' | 'contact' | 'senderPerson' | 'senderOrg' | 'ours' | 'theirs';

/** Step 2 of the contract wizard (spec 1.246): who concludes the contract and who signs it. The parent picks and presets. */
@Component({
  selector: 'okr-contract-wizard-parties-form',
  standalone: true,
  imports: [AvatarLabel, AvatarSelect, SvgIconPipe, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonItem, IonNote],
  styles: [`
    .person { display: flex; align-items: center; }
    .person okr-avatar-label { flex: 1; min-width: 0; }
  `],
  template: `
    <form novalidate>
      <ion-card>
        <ion-card-header><ion-card-title>{{ i18n().wizard_recipient_label() }}</ion-card-title></ion-card-header>
        <ion-card-content>
          @if (people().recipient; as recipient) {
            <okr-avatar-label [key]="avatarKey(recipient)" [label]="avatarName(recipient)" />
          }
          <ion-item lines="none"><ion-note>{{ i18n().wizard_recipient_note() }}</ion-note></ion-item>
          <ion-button fill="clear" color="secondary" size="small" (click)="selectClicked.emit('recipientPerson')">
            <ion-icon slot="start" src="{{ 'person' | svgIcon:'models' }}" />
            {{ i18n().parties_addPerson() }}
          </ion-button>
          <ion-button fill="clear" color="secondary" size="small" (click)="selectClicked.emit('recipientOrg')">
            <ion-icon slot="start" src="{{ 'org' | svgIcon:'models' }}" />
            {{ i18n().parties_addOrg() }}
          </ion-button>
        </ion-card-content>
      </ion-card>

      <!-- a person needs no contact person -->
      @if (people().recipient?.modelType === 'org') {
        <okr-avatar-select name="contact" [avatar]="people().contact" [title]="i18n().wizard_contact_label()"
          [note]="i18n().wizard_contact_note()" [selectLabel]="i18n().select()" [readOnly]="false"
          (selectClicked)="selectClicked.emit('contact')" />
      }

      @for (side of sides(); track side.id) {
        <ion-card>
          <ion-card-header><ion-card-title>{{ side.label }}</ion-card-title></ion-card-header>
          <ion-card-content>
            @for (person of side.people; track person.key) {
              <div class="person">
                <okr-avatar-label [key]="avatarKey(person)" [label]="avatarName(person)" />
                <ion-button fill="clear" color="danger" [attr.aria-label]="removeLabel(person)" (click)="removeClicked.emit({ side: side.id, person })">
                  <ion-icon slot="icon-only" src="{{ 'cancel' | svgIcon }}" />
                </ion-button>
              </div>
            }
            @if (side.people.length < maxSigners) {
              <ion-button fill="clear" color="secondary" size="small" (click)="selectClicked.emit(side.id)">
                <ion-icon slot="start" src="{{ 'add' | svgIcon }}" />
                {{ i18n().wizard_signer_add() }}
              </ion-button>
            } @else {
              <ion-item lines="none"><ion-note>{{ maxText() }}</ion-note></ion-item>
            }
          </ion-card-content>
        </ion-card>
        @if (side.id === 'theirs') {
          <ion-card>
            <ion-card-header><ion-card-title>{{ i18n().wizard_sender_label() }}</ion-card-title></ion-card-header>
            <ion-card-content>
              @if (people().sender; as sender) {
                <okr-avatar-label [key]="avatarKey(sender)" [label]="avatarName(sender)" />
              }
              <ion-item lines="none"><ion-note>{{ i18n().wizard_sender_note() }}</ion-note></ion-item>
              <ion-button fill="clear" color="secondary" size="small" (click)="selectClicked.emit('senderPerson')">
                <ion-icon slot="start" src="{{ 'person' | svgIcon:'models' }}" />
                {{ i18n().parties_addPerson() }}
              </ion-button>
              <ion-button fill="clear" color="secondary" size="small" (click)="selectClicked.emit('senderOrg')">
                <ion-icon slot="start" src="{{ 'org' | svgIcon:'models' }}" />
                {{ i18n().parties_addOrg() }}
              </ion-button>
            </ion-card-content>
          </ion-card>
        }
      }
    </form>
  `,
})
export class ContractWizardPartiesForm {
  protected readonly maxSigners = MAX_SIGNERS_PER_SIDE;

  // inputs
  public readonly i18n = input.required<ContractWizardI18n>();
  public readonly people = input.required<ContractPeopleDraft>();

  // outputs
  public readonly selectClicked = output<WizardSelectTarget>();
  public readonly removeClicked = output<{ side: 'ours' | 'theirs'; person: AvatarInfo }>();

  protected readonly sides = computed(() => [
    { id: 'theirs' as const, label: this.i18n().wizard_signersTheirs_label(), people: this.signersOf('theirs') },
    { id: 'ours' as const, label: this.i18n().wizard_signersOurs_label(), people: this.signersOf('ours') },
  ]);
  protected readonly maxText = computed(() => fill(this.i18n().wizard_signer_max(), { max: MAX_SIGNERS_PER_SIDE }));

  protected avatarKey(avatar: AvatarInfo): string {
    return `${avatar.modelType}.${avatar.key}`;
  }

  protected avatarName(avatar: AvatarInfo): string {
    return getAvatarName(avatar);
  }

  protected removeLabel(person: AvatarInfo): string {
    return fill(this.i18n().wizard_signer_remove(), { name: getAvatarName(person) });
  }

  private signersOf(side: 'ours' | 'theirs'): AvatarInfo[] {
    return (this.people().signers ?? []).filter((signer) => signer.side === side).map((signer) => signer.person);
  }
}
