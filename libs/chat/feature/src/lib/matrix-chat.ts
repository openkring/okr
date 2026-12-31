import { Component, DestroyRef, ElementRef, PLATFORM_ID, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { IonCard, IonCardContent, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonBadge, IonSearchbar, IonText, IonList, IonListHeader, IonItem, IonLabel, IonNote, ActionSheetController, ModalController } from '@ionic/angular';
import { captureMessage } from '@sentry/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { ImageLightboxModal, LightboxImage, Spinner } from '@okr/shared-ui';
import { debugMessage, fileSizeUnit, fill, hasRole, hiddenGroupKey, isChatBlockedError, isHiddenGroupKey, isKioskOnly, warn } from '@okr/shared-util-core';
import { AlertService, createActionSheetButton, createActionSheetOptions, downloadFile, isBrowser, isNativePlatform, navigateByUrl, saveFile } from '@okr/shared-util-angular';
import { MatrixMessage, PersonModelName, RoleName } from '@okr/shared-models';

import { MenuService } from '@okr/cms-menu-data-access';
import { ChatStatusService } from '@okr/shared-data-access';
import { VideoUrlService } from '@okr/content-document-data-access';
import { videoDocKeyOf, videoLink } from '@okr/content-document-util';

import { CHAT_LOCATION_PICKER, MatrixMessageInput, MatrixMessageList, MatrixRoomList, MessageActionsSheet, PinBanner, PollDetailModal, ReactionDetailsModal, ReminderPicker } from '@okr/chat-ui';
import { MatrixPollData } from '@okr/chat-data-access';
import { buildMessageActionLabels, buildMessageActionsCtx } from './message-actions.feature';
import { fileTransferCardOf, getGalleryMessages, isAttachedVideo, isFileReadable, isOversizeChatVideo, localpartOf, buildEditedPollAnswers, canEditPoll, parsePollContent, convertHeicToJpeg, groupRoomAliasLocalpart, shouldDeferAskRoom, isSupportedImageFile, isUploadTooLargeError, filterRoomsByName, resolveInitialRoomId, readBookmark, isTrustedBookmarkEntry, ChatBookmark, resolvePermalinkTarget, shouldSendReceipt, MessageDraft, UploadTooLargeError, availablePresets, reminderDueAt, ReminderPreset, getMessageActions, MessageActionId, verifiedForwardedNames } from '@okr/chat-util';

import { ModelSelectService } from '@okr/shared-feature';
import { AbsenceService } from '@okr/relationship-absence-data-access';
import { AbsenceHint } from '@okr/relationship-absence-ui';
import { MatrixChatStore } from './matrix-chat.store';
import { PollCreateModal } from './poll-create.modal';
import { ChatHelpModal } from './chat-help.modal';

/** The reasons of the rejected settlements, in order — the failures of a Promise.allSettled batch. */
function rejectionReasons(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason);
}

@Component({
  selector: 'okr-matrix-chat-overview',
  standalone: true,
  // The message input's `!!` quick entry: the picker is a shared-feature modal, so it is wired here.
  providers: [{
    provide: CHAT_LOCATION_PICKER,
    useFactory: () => {
      const modelSelectService = inject(ModelSelectService);
      return async () => {
        const result = await modelSelectService.selectLocation('', true, false);
        return result?.kind === 'predefined' ? result.location.name : undefined;
      };
    },
  }],
  imports: [
    SvgIconPipe, RouterLink,
    Spinner, MatrixRoomList, MatrixMessageList, MatrixMessageInput, PinBanner, AbsenceHint,
    IonCard, IonCardContent, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonBadge, IonSearchbar, IonText, IonList, IonListHeader, IonItem, IonLabel, IonNote
  ],
  styles: [`
    :host {
      display: block;
      /* iOS does not shrink the layout viewport when the soft keyboard opens, so a plain
         height:100% leaves the composer's button row hidden behind it (a rotate happened to
         fix it only because it forced a re-layout). --okr-keyboard-inset is kept in sync with
         window.visualViewport — see trackKeyboardInset(). */
      height: calc(100% - var(--okr-keyboard-inset, 0px));
      overflow: hidden;   /* stop browser scroll-into-view from escaping */
    }

    ion-card-content {
      padding: 0px;
      flex: 1;
      min-height: 0;      /* flex child must shrink below its content height */
      overflow: hidden;
    }

    ion-card {
      padding: 0px;
      margin: 0px;
      border: 0px;
      box-shadow: none !important;
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .chat-container {
      display: flex;
      height: 100%;
      overflow: hidden;
    }

    .room-list-column {
      flex-shrink: 0;
      width: 280px;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
      border-right: 1px solid var(--ion-border-color, #dedede);
      transition: width 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                  border-right-color 0.3s ease;
    }

    .room-list-column.collapsed {
      width: 0;
      border-right-color: transparent;
    }

    /* Narrow screens: the room list slides in over the messages instead of pushing them aside
       (a flex sibling reflows the message list on every toggle, which WebKit animates visibly). */
    @media (max-width: 767px) {
      .chat-container {
        position: relative;
      }

      .room-list-column {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        z-index: 40;
        width: min(280px, 85%);
        background: var(--ion-background-color, #fff);
        box-shadow: 2px 0 8px rgba(0, 0, 0, 0.15);
      }

      .room-list-column.collapsed {
        width: 0;
        box-shadow: none;
      }
    }

    .messages-column {
      display: flex;
      flex-direction: column;
      overflow: hidden;
      flex: 1;
      min-height: 0;
    }

    /* Message list fills remaining space; input is pushed to bottom */
    okr-matrix-message-list {
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }

    okr-matrix-message-input {
      flex-shrink: 0;
    }

    .read-only-bar {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 16px;
    }

    .room-header {
      border-bottom: 1px solid var(--ion-border-color, #dedede);
      /* These headers sit inside the page's ion-content, below the page toolbar that already
         clears the notch. Ionic pads the first toolbar of every ion-header with the safe-area
         inset, which only exists on a real iOS device — hence the extra whitespace there only. */
      --ion-safe-area-top: 0px;
    }

    /* The room name is a button: it opens the Chat-Details page. */
    .room-title-button {
      all: unset;
      cursor: pointer;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .room-title-button:focus-visible {
      outline: 2px solid var(--ion-color-primary);
      outline-offset: 2px;
    }

    .empty-state {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100%;
      color: var(--ion-color-medium);
      flex-direction: column;
      gap: 16px;
      padding: 32px;
      text-align: center;
    }

    .exempt-banner {
      display: block;
      padding: 6px 8px;
      text-align: center;
      font-size: 0.875rem;
      font-weight: normal;
      background: var(--ion-color-warning-tint);
      color: var(--ion-color-warning-contrast);
    }

    .sync-status {
      padding: 8px;
      text-align: center;
      font-size: 0.875rem;
      background: var(--ion-color-light);
      color: var(--ion-color-medium);
    }

    /* The call overlay is deliberately theme-independent: a fullscreen video
       surface stays black with white-on-black labels in light and dark mode
       alike. Do not map these to --ion-background-color / --ion-text-color. */
    .video-call-overlay {
      --okr-call-surface: #000;
      --okr-call-on-surface: #fff;
      position: absolute;
      inset: 0;
      background: var(--okr-call-surface);
      z-index: 100;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .remote-video {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .local-video {
      position: absolute;
      bottom: 88px;
      right: 16px;
      width: 120px;
      border-radius: 12px;
      object-fit: cover;
      border: 2px solid color-mix(in srgb, var(--okr-call-on-surface) 40%, transparent);
    }

    .call-status-label {
      position: absolute;
      top: 24px;
      left: 0; right: 0;
      text-align: center;
      color: var(--okr-call-on-surface);
      font-size: 1rem;
      font-weight: 600;
      text-shadow: 0 1px 4px rgba(0,0,0,0.6);
    }

    .call-controls {
      position: absolute;
      bottom: 24px;
      left: 0; right: 0;
      display: flex;
      justify-content: center;
      gap: 24px;
    }

    .call-fab {
      --border-radius: 50%;
      width: 56px;
      height: 56px;
    }

    .messages-loading {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .thread-panel {
      width: 360px;
      min-width: 0;
      border-left: 1px solid var(--ion-border-color, #dedede);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background: var(--ion-background-color, #fff);
      transition: width 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                  border-left-color 0.3s ease;
    }

    .thread-panel.collapsed {
      width: 0;
      border-left-color: transparent;
    }

    @media (max-width: 767px) {
      .thread-panel {
        position: absolute;
        inset: 0;
        z-index: 50;
        width: 100%;
        background: var(--ion-background-color, #fff);
        transition: none;
      }

      .thread-panel.collapsed {
        width: 0;
      }
    }

    .thread-root-message {
      padding: 12px 16px;
      background: var(--ion-color-light);
      border-bottom: 2px solid var(--ion-border-color, #dedede);
      font-size: 0.9rem;
    }

    .thread-root-sender {
      font-weight: 600;
      color: var(--ion-color-primary);
      font-size: 0.75rem;
      margin-bottom: 4px;
    }

    .thread-root-body {
      color: var(--ion-color-dark);
      white-space: pre-wrap;
      word-break: break-word;
    }

    .thread-empty {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--ion-color-medium);
      font-size: 0.875rem;
      padding: 24px;
      text-align: center;
    }

    .messages-column {
      position: relative;
    }

    .thread-panel {
      position: relative;
    }

    .drop-overlay {
      position: absolute;
      inset: 0;
      background: rgba(var(--ion-color-primary-rgb, 56, 128, 255), 0.12);
      border: 2px dashed var(--ion-color-primary, #3880ff);
      border-radius: 8px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      z-index: 20;
      pointer-events: none;
      color: var(--ion-color-primary, #3880ff);
      font-size: 1rem;
      font-weight: 600;
    }
  `],
  template: `
    @if (isMatrixReady()) {
      <ion-card style="position:relative">
        <!-- Sync status indicator - only show for non-ready states -->
        @if (syncState() !== 'PREPARED' && syncState() !== 'SYNCING') {
          <div class="sync-status">
            @switch (syncState()) {
              @case ('RECONNECTING') { 
                <ion-badge color="warning">{{ store.i18n.reconnecting() }}</ion-badge>
              }
              @case ('ERROR') { 
                <ion-badge color="danger">{{ store.i18n.connectionError() }}</ion-badge>
              }
              @default { 
                <ion-badge color="medium">{{ store.i18n.connecting() }}</ion-badge>
              }
            }
          </div>
        }

        <!-- 1.107: chat is blocked for everyone else, this person is an exempt tester -->
        @if (showExemptBanner()) {
          <ion-note class="exempt-banner">{{ store.i18n.exempt_banner() }}</ion-note>
        }

        <ion-card-content class="ion-no-padding">
          <div class="chat-container">
            <!-- Room List (always in DOM; CSS width animates it in/out) -->
            <div class="room-list-column" [class.collapsed]="!showRoomList()">
              <ion-header class="room-header">
                <ion-toolbar>
                  <ion-buttons slot="start">
                    <ion-button [attr.aria-label]="store.i18n.toggle_room_list()" (click)="toggleRoomList()" [disabled]="!currentRoom()">
                      <ion-icon src="{{ (showRoomList() ? 'chevron-back' : 'chevron-forward') | svgIcon }}"></ion-icon>
                    </ion-button>
                  </ion-buttons>
                  <ion-title>{{ store.i18n.rooms() }}</ion-title>
                  <!-- Ad-hoc-Chat eroeffnen: fuer jede angemeldete Person, nicht nur fuer Admins
                       (planning/specs/2026-09-01-adhoc-chats-spec.md) -->
                  <ion-buttons slot="end">
                    <!-- «Alle Chats stummschalten» of this tenant app (spec 1.109 §9); not on kiosk devices -->
                    @if (store.canMuteAll()) {
                      <ion-button [attr.aria-label]="store.i18n.mute_all()" [attr.aria-pressed]="store.isAllRoomsMuted()"
                        [color]="store.isAllRoomsMuted() ? 'primary' : 'medium'" (click)="store.pickAllMute()">
                        <ion-icon slot="icon-only" src="{{ (store.isAllRoomsMuted() ? 'notifications-off' : 'notifications-on') | svgIcon }}"></ion-icon>
                      </ion-button>
                    }
                    <ion-button [attr.aria-label]="store.i18n.adhoc_new_action()" (click)="store.createAdhocChat()">
                      <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}"></ion-icon>
                    </ion-button>
                  </ion-buttons>
                </ion-toolbar>
              </ion-header>

              @if (store.visibleRooms().length > 20) {
                <ion-searchbar
                  [placeholder]="store.i18n.room_search_placeholder()"
                  [debounce]="150"
                  [value]="roomFilter()"
                  (ionInput)="onRoomFilterChange($event)"
                />
              }

              @if (store.availablePinboards().length > 0) {
                <ion-list class="available-pinboards" lines="full">
                  <ion-list-header><ion-label>{{ store.i18n.pinboard_available_title() }}</ion-label></ion-list-header>
                  @for (pb of store.availablePinboards(); track pb.groupKey) {
                    <ion-item>
                      <ion-label class="ion-text-wrap">
                        <h3>{{ pb.name }}</h3>
                        @if (pb.description) { <p>{{ pb.description }}</p> }
                      </ion-label>
                      <ion-button slot="end" fill="outline" size="small" (click)="store.joinPinboard(pb.groupKey)">{{ store.i18n.pinboard_join() }}</ion-button>
                    </ion-item>
                  }
                </ion-list>
              }

              <okr-matrix-room-list
                [rooms]="filteredRooms()"
                [selectedRoomId]="currentRoomId()"
                [i18n]="store.i18n"
                [notesOwner]="store.notesOwner()"
                [showNotesPlaceholder]="store.showNotesPlaceholder()"
                [mutedRoomIds]="store.mutedRoomIds()"
                [hiddenRooms]="store.hiddenRooms()"
                (roomUnhidden)="store.unhideRoom($event)"
                [bridgedRooms]="store.bridgedRooms()"
                (bridgedRoomShown)="store.showBridgedRoomHere($event)"
                (roomSelected)="onRoomSelected($event)"
                (notesPlaceholderSelected)="onNotesPlaceholderSelected()"
              />
            </div>

            <!-- Messages Area -->
            <div class="messages-column"
              (click)="onMessagesColumnClicked()"
              (dragover)="onDragOver($event)"
              (dragleave)="onDragLeave($event)"
              (drop)="onDrop($event)"
            >
              @if(isDragOver()) {
                <div class="drop-overlay">
                  <ion-icon src="{{'upload' | svgIcon}}"></ion-icon>
                  <span>{{ store.i18n.drop_files() }}</span>
                </div>
              }
              @if (currentRoom()) {
                <!-- Room Header — suppressed in group view, where the info icon is hoisted to the group toolbar -->
                @if (!isGroupView()) {
                  <ion-header class="room-header">
                    <ion-toolbar>
                      @if (!showRoomList()) {
                        <ion-buttons slot="start">
                          <ion-button [attr.aria-label]="store.i18n.toggle_room_list()" (click)="toggleRoomList(); $event.stopPropagation()">
                            <ion-icon src="{{ (showRoomList() ? 'chevron-back' : 'chevron-forward') | svgIcon }}"></ion-icon>
                          </ion-button>
                        </ion-buttons>
                      }

                      <!-- Tap on the room name opens the Chat-Details page (spec 1.109 §8) -->
                      <ion-title>
                        <button type="button" class="room-title-button" [attr.aria-label]="store.i18n.details_title()" (click)="store.openRoomDetails(); $event.stopPropagation()">
                          {{ isNotesRoomOpen() ? store.i18n.notes_room_name() : currentRoom()?.name }}
                        </button>
                      </ion-title>
                    </ion-toolbar>
                  </ion-header>
                }

                <!-- Pinned messages (spec 1.109 §6): the newest active pin, shared before personal -->
                @if (store.currentPins()[0]; as pin) {
                  <okr-pin-banner
                    [pin]="pin"
                    [index]="1"
                    [count]="store.currentPins().length"
                    [senderName]="store.bannerPreview().senderName"
                    [snippet]="store.bannerPreview().snippet"
                    [i18n]="store.i18n"
                    (jump)="store.jumpToPin()"
                    (menu)="store.openPinMenu()"
                  />
                }

                <!-- Message List or Loading Spinner -->
                @if (isMessagesLoading()) {
                  <div class="messages-loading">
                    <okr-spinner />
                  </div>
                } @else {
                  <okr-matrix-message-list
                    [linkOrigins]="store.appStore.appLinkOrigins()"
                    [messages]="messages()"
                    [currentUserId]="matrixUserId()"
                    [hasMoreHistory]="store.hasMoreHistory()"
                    [typingUsers]="typingUsers()"
                    [threadReplyCounts]="store.currentPinboard() ? emptyThreadCounts : threadReplyCounts()"
                    [receiptsByEventId]="receiptsByEventId()"
                    [forwardedNames]="forwardedNames()"
                    [i18n]="store.i18n"
                    (loadOlder)="onLoadOlder()"
                    [highlightEventId]="store.jumpTarget()"
                    [unreadDividerEventId]="store.unreadDividerEventId()"
                    [isJumped]="store.isJumped()"
                    [newMessagesCount]="store.jumpNewCount()"
                    (loadNewer)="onLoadNewer()"
                    (latestClicked)="store.returnToLive()"
                    (messageClicked)="onMessageClicked($event)"
                    (bookmarkClicked)="onBookmarkClicked($event)"
                    (permalinkClicked)="openPermalink($event)"
                    [serverName]="store.homeServer()"
                    [isNotesRoom]="store.isCurrentRoomNotes()"
                    [reminders]="reminderTimes()"
                    [failedMediaIds]="store.failedMediaIds()"
                    (mediaClicked)="onMediaClicked($event, messages())"
                    (mediaRetry)="store.retryMedia($event)"
                    (reactionClicked)="onReactionClicked($event)"
                    (threadClicked)="onThreadClicked($event)"
                    (pollVoteClicked)="onPollVoteClicked($event)"
                    (emergencyCall)="store.answerEmergency($event, 'call')"
                    (emergencyTakeOver)="store.answerEmergency($event, 'takeOver')"
                    (personSelected)="onPersonSelected($event)"
                    [videoCards]="videoCards()"
                    [videoUnavailableLabel]="store.i18n.video_unavailable()"
                    [fileTransferCards]="store.fileTransferCards()"
                    (fileTransferOpened)="store.openTransferFile($event.transferKey, $event.event)"
                  />
                }

                <!-- the counterpart of a direct chat is away today; a group room shows nothing -->
                @if (store.isCurrentRoomDirect()) {
                  <okr-absence-hint [absence]="directAbsence()" text="until" />
                }

                <!-- Message Input -->
                @if (store.isCurrentRoomReadOnly()) {
                  <div class="read-only-bar">
                    <ion-text color="medium">{{ store.i18n.readOnly_hint() }}</ion-text>
                    @if (askMenuItem(); as item) {
                      <ion-button fill="clear" size="small" [routerLink]="item.url">
                        {{ store.i18n.readOnly_ask() }}
                      </ion-button>
                    }
                  </div>
                } @else {
                  <okr-matrix-message-input
                    [i18n]="store.i18n"
                    [roomId]="currentRoomId()"
                    [mentionCandidates]="store.mentionCandidates()"
                    [isDirectRoom]="store.isCurrentRoomDirect()"
                    [canSendTransfer]="store.canSendTransfer()"
                    (transferRequested)="store.sendAsTransfer()"
                    [typingUsers]="typingUsers()"
                    [replyToMessage]="replyToMessage()"
                    [confirmSend]="pinboardConfirm()"
                    [pendingImages]="pendingImages()"
                    (messageSent)="onMessageSent($event)"
                    (fileSent)="onFileSent($event)"
                    (filesPicked)="onFilesPicked($event)"
                    (oversizeVideosPicked)="store.offerVideosAsTransfer($event.readable, $event.unreadable)"
                    (fileQueued)="onFileQueued($event)"
                    (removeImage)="onRemoveImage($event)"
                    (filesSent)="onFilesSent($event)"
                    (locationSent)="onLocationSent()"
                    (surveyRequested)="onSurveyRequested()"
                    [showVideoCall]="store.videoCallMode() !== 'none'"
                    (videoCallStarted)="onVideoCallStarted()"
                    (typing)="onTyping($event)"
                    (cancelReplyClicked)="onCancelReply()"
                  />
                }
              } @else if (pendingAskGroup()) {
                <!-- 'ask' group, no room yet: the room is created by the first send, not by
                     opening this tab. The hint names the REACH, because that is what a person
                     writing to Notfall or Support needs to know before they type. -->
                <div class="empty-state pending-ask">
                  <ion-icon src="{{'chatbubbles' | svgIcon}}" size="large"></ion-icon>
                  <p>{{ pendingAskHint() }}</p>
                </div>
                <okr-matrix-message-input
                  [i18n]="store.i18n"
                  [roomId]="undefined"
                  [mentionCandidates]="store.mentionCandidates()"
                  [isDirectRoom]="false"
                  [typingUsers]="[]"
                  [replyToMessage]="undefined"
                  [pendingImages]="pendingImages()"
                  (messageSent)="onMessageSent($event)"
                  (fileSent)="onFileSent($event)"
                    (filesPicked)="onFilesPicked($event)"
                    (oversizeVideosPicked)="store.offerVideosAsTransfer($event.readable, $event.unreadable)"
                  (fileQueued)="onFileQueued($event)"
                  (removeImage)="onRemoveImage($event)"
                  (filesSent)="onFilesSent($event)"
                  (locationSent)="onLocationSent()"
                />
              } @else if (roomAccessDenied()) {
                <!-- The deep-linked group room exists but this person may not enter it
                     (chatMode 'members'). Say so where the chat would be: the access toast
                     is gone in seconds, and an unexplained blank pane reads as a defect. -->
                <div class="empty-state">
                  <ion-icon src="{{'chatbubbles' | svgIcon}}" size="large"></ion-icon>
                  <p>{{ store.i18n.roomAccessDenied() }}</p>
                </div>
              } @else {
                @if (rooms().length === 0) {
                  <div class="empty-state">
                    <ion-icon src="{{'chatbubbles' | svgIcon}}" size="large"></ion-icon>
                    <div>
                      <p>{{ store.i18n.noRoomsError() }}</p>
                      <ion-button (click)="store.createAdhocChat()">{{ store.i18n.adhoc_new_action() }}</ion-button>
                    </div>
                  </div>
                }
              }
            </div>

            @if (!store.currentPinboard()) {
            <!-- Thread Panel (always in DOM; CSS width animates it in/out). Not in a pinboard: no threads. -->
            <div class="thread-panel"
              [class.collapsed]="!selectedThreadId()"
              (dragover)="onThreadDragOver($event)"
              (dragleave)="onThreadDragLeave($event)"
              (drop)="onThreadDrop($event)"
            >
              @if(isThreadDragOver()) {
                <div class="drop-overlay">
                  <ion-icon src="{{'upload' | svgIcon}}"></ion-icon>
                  <span>{{ store.i18n.drop_files() }}</span>
                </div>
              }
                <ion-header class="room-header">
                  <ion-toolbar>
                    <ion-title>{{ store.i18n.thread_title() }}</ion-title>
                    <ion-buttons slot="end">
                      <ion-button [attr.aria-label]="store.i18n.thread_close()" (click)="onCloseThread()">
                        <ion-icon src="{{'cancel' | svgIcon}}"></ion-icon>
                      </ion-button>
                    </ion-buttons>
                  </ion-toolbar>
                </ion-header>

                @if (threadRootMessage(); as root) {
                  <div class="thread-root-message">
                    <div class="thread-root-sender">{{ root.senderName }}</div>
                    <div class="thread-root-body">{{ root.body }}</div>
                  </div>
                }

                @if (threadMessages().length === 0) {
                  <div class="thread-empty">{{ store.i18n.thread_empty() }}</div>
                } @else {
                  <okr-matrix-message-list
                    [linkOrigins]="store.appStore.appLinkOrigins()"
                    [highlightEventId]="store.threadJumpTarget()"
                    [unreadDividerEventId]="store.unreadDividerEventId()"
                    [messages]="threadMessages()"
                    [forwardedNames]="forwardedNames()"
                    [currentUserId]="matrixUserId()"
                    [typingUsers]="[]"
                    [i18n]="store.i18n"
                    [videoCards]="videoCards()"
                    [videoUnavailableLabel]="store.i18n.video_unavailable()"
                    [fileTransferCards]="store.fileTransferCards()"
                    (fileTransferOpened)="store.openTransferFile($event.transferKey, $event.event)"
                    (messageClicked)="onMessageClicked($event)"
                    (bookmarkClicked)="onBookmarkClicked($event)"
                    (permalinkClicked)="openPermalink($event)"
                    [serverName]="store.homeServer()"
                    [isNotesRoom]="store.isCurrentRoomNotes()"
                    [reminders]="reminderTimes()"
                    [failedMediaIds]="store.failedMediaIds()"
                    (mediaClicked)="onMediaClicked($event, threadMessages())"
                    (mediaRetry)="store.retryMedia($event)"
                    (reactionClicked)="onReactionClicked($event)"
                    (threadClicked)="onThreadClicked($event)"
                    (pollVoteClicked)="onPollVoteClicked($event)"
                    (emergencyCall)="store.answerEmergency($event, 'call')"
                    (emergencyTakeOver)="store.answerEmergency($event, 'takeOver')"
                    (personSelected)="onPersonSelected($event)"
                  />
                }

                <okr-matrix-message-input
                  [i18n]="store.i18n"
                  [typingUsers]="[]"
                  [mentionCandidates]="store.mentionCandidates()"
                  [isDirectRoom]="store.isCurrentRoomDirect()"
                  (messageSent)="onThreadMessageSent($event)"
                  (fileSent)="onThreadFileSent($event)"
                  (filesPicked)="onThreadFilesPicked($event)"
                  (oversizeVideosPicked)="store.offerVideosAsTransfer($event.readable, $event.unreadable)"
                  (fileQueued)="onThreadFileQueued($event)"
                  (typing)="onTyping($event)"
                  (surveyRequested)="onSurveyRequested()"
                />
            </div>
            }
          </div>
        </ion-card-content>
        <!-- Matrix call overlay (spec 1.187 §8): the admin side of a kiosk call (the button in a kiosk call room,
             «Support anrufen» ringing in) — permanent. Chat calls in other rooms run on Jitsi and never reach it;
             until the 1.187 minVersion it also answers an old client's non-kiosk Matrix call (moot afterwards,
             nothing to remove). -->
        @if (isInCall()) {
          <div class="video-call-overlay">
            <video #remoteVideo autoplay playsinline class="remote-video"></video>
            <video #localVideo autoplay playsinline muted class="local-video"></video>

            @if (callState() === 'ringing') {
              <div class="call-status-label">{{ store.i18n.video_incoming() }}</div>
              <div class="call-controls">
                <ion-button class="call-fab" color="success" [attr.aria-label]="store.i18n.call_answer()" (click)="answerCall()">
                  <ion-icon slot="icon-only" src="{{'video' | svgIcon}}"></ion-icon>
                </ion-button>
                <ion-button class="call-fab" color="danger" [attr.aria-label]="store.i18n.call_hangup()" (click)="hangupCall()">
                  <ion-icon slot="icon-only" src="{{'cancel' | svgIcon}}"></ion-icon>
                </ion-button>
              </div>
            } @else {
              @if (callState() !== 'connected') {
                <div class="call-status-label">{{ store.i18n.video_connecting() }}</div>
              }
              <div class="call-controls">
                <ion-button class="call-fab" color="danger" [attr.aria-label]="store.i18n.call_hangup()" (click)="hangupCall()">
                  <ion-icon slot="icon-only" src="{{'cancel' | svgIcon}}"></ion-icon>
                </ion-button>
              </div>
            }
          </div>
        }
      </ion-card>
    } @else {
      <okr-spinner />
    }
  `
})
export class MatrixChat {
  protected readonly store = inject(MatrixChatStore);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly hostRef = inject(ElementRef<HTMLElement>);
  private readonly destroyRef = inject(DestroyRef);
  private readonly alertService = inject(AlertService);
  private actionSheetController = inject(ActionSheetController);
  private readonly modalController = inject(ModalController);
  private readonly router = inject(Router);
  private readonly menuService = inject(MenuService);
  private readonly chatStatus = inject(ChatStatusService);

  // Read-only rooms (announcement channels) show a way to still reach someone instead of the
  // composer. Resolves the 'chat-support' menu item; stays undefined if the tenant has none —
  // the template then renders the hint without a button rather than a dead one.
  protected readonly askMenuItem = toSignal(this.menuService.read('chat-support'), { initialValue: undefined });

  private isInitializing = false; // Guard flag to prevent multiple initializations
  private isRequestingRoomAccess = false;
  private readonly lastRoomAccessAttempt = new Map<string, number>(); // groupId → timestamp of last CF call
  private jumpedKey?: string;                                       // (room|event) deep-link jump already applied
  private resolvedRoomId?: string;                                    // room the deep-link alias resolved to
  private resolvedRoomAlias?: string;                                 // deep-link alias already applied once

  // inputs
  public isGroupView = input<boolean>(false);
  /**
   * If the selectedRoom starts with ! -> matrix room
   * else a personkey was given and a direct chat to this person requested
   */
  public selectedRoom = input<string | undefined>();
  /** The hidden group the «no club chat» toast was last shown for — one toast per deep link, not per re-run. */
  private noClubChatToastFor: string | undefined;
  /** Deep link to one message of `selectedRoom`. The router sets unbound inputs to undefined = no jump. */
  public eventId = input<string | undefined>();
  public contextMenuName = input<string>('contextMenuChat');

  /** 1.107: chat is blocked, but this person is on the exempt list (a tester). */
  protected readonly showExemptBanner = computed(() =>
    this.chatStatus.blocked() && this.chatStatus.isExempt(this.store.appStore.currentUser()?.personKey));

  // Whether the current user may manage rooms (add/edit) — read by the parent ChatPage,
  // which hosts the hoisted context menu on the main toolbar and delegates to onPopoverDismiss().
  public readonly canManageRooms = computed(() => this.hasRole('admin'));
  /**
   * Who may OPEN the chat context menu — everyone signed in, not just admins: `chat-room-pin`
   * is a `registered` row. The two room-management rows keep their own `admin` gate inside
   * `<okr-menu>`, so a member opens the same popover and sees only the pin toggle.
   */
  public readonly canOpenRoomMenu = computed(() => this.hasRole('registered'));
  /** Toggle state of the `chat-room-pin` row, keyed by the menu item's `url` (see Menu.toggleStates). */
  public readonly roomMenuToggleStates = computed<Record<string, boolean>>(() => ({
    togglePin: this.store.isCurrentRoomFavourite(),
  }));

  /** Menu rows to hide: `chat-room-settings` only belongs to the hidden groups (club chat, support), which have no group page. */
  public readonly roomMenuExcludeNames = computed<string[]>(() =>
    this.store.currentHiddenGroup() ? [] : ['chat-room-settings']);

  // Whether a room is currently open — read by the parent ChatPage to gate the hoisted info icon.
  public readonly hasCurrentRoom = computed(() => !!this.store.currentRoom());

  // Computed values from store
  protected readonly syncState = this.store.syncState;
  protected readonly rooms = this.store.rooms;
  protected readonly currentRoom = this.store.currentRoom;
  /** The open room is the personal «Notizen an mich» room. */
  protected readonly isNotesRoomOpen = computed(() => {
    const id = this.store.currentRoomId();
    return !!id && this.store.notesRoom()?.roomId === id;
  });
  protected readonly currentRoomId = computed(() => this.store.currentRoomId());
  private readonly absenceService = inject(AbsenceService);
  /** today's absence of the other person in a direct chat (the localpart is the person key) */
  protected readonly directAbsence = computed(() => this.absenceService.current(localpartOf(this.currentRoom()?.directUserId)));

  /**
   * The okey of an 'ask' group whose chat is open but whose room does not exist yet.
   * Set by the deep-link effect, cleared once the first send has created the room.
   */
  protected readonly pendingAskGroup = signal<string | undefined>(undefined);

  /**
   * The okey of a group whose room `requestGroupRoomAccess` refused (a 'members' group the
   * caller does not belong to). Drives the explanatory empty state; cleared as soon as any
   * deep link resolves, so it can never outlive the room it refers to.
   */
  protected readonly roomAccessDenied = signal<string | undefined>(undefined);

  /** Names the reach — who will read what the person is about to write. */
  protected readonly pendingAskHint = computed(() => {
    const key = this.pendingAskGroup();
    const group = key ? this.store.appStore.getGroup(key) : undefined;
    return fill(this.store.i18n.askRoom_hint(), { group: group?.name ?? key ?? '' });
  });

  /**
   * In-flight room creation, so a double-tap on send cannot start two.
   *
   * `M_ROOM_IN_USE` is unhandled on the CF create path (it throws), and a genuine race is the
   * only way to reach it — so the fix is to make it unreachable rather than to handle it.
   */
  private askRoomCreation?: Promise<string | undefined>;

  /**
   * Make sure there is a room to send into, creating the deferred ask room on first use.
   *
   * Returns false only when creation failed, in which case the caller must not send: the
   * message would go nowhere. A created-but-send-failed room is left standing on purpose —
   * the retry lands in the same room, and a delete path on the error branch is more dangerous
   * than an empty room.
   */
  private async ensureAskRoom(): Promise<boolean> {
    const groupId = this.pendingAskGroup();
    if (!groupId) return true;
    try {
      this.askRoomCreation ??= this.store.requestGroupRoomAccess(groupId).then(r => r.roomId);
      const roomId = await this.askRoomCreation;
      if (!roomId) return false;
      this.resolvedRoomAlias = groupId;   // the deep link is spent, as in requestRoomAccess
      this.store.setCurrentRoom(roomId);
      this.pendingAskGroup.set(undefined);
      return true;
    } catch (error) {
      console.error('MatrixChat: Failed to create ask room:', error);
      await this.alertService.showToast(this.store.i18n.room_create_error());
      return false;
    } finally {
      this.askRoomCreation = undefined;
    }
  }
  protected readonly totalUnreadCount = this.store.totalUnreadCount;
  protected readonly matrixUserId = computed(() => this.store.matrixUser()?.id);
  private readonly currentUser = computed(() => this.store.currentUser());

  // Local state
  protected readonly replyToMessage = computed(() => this.store.replyToMessage());
  // Hidden initially: a room is always auto-selected (see the auto-select effect below), so the view
  // opens straight to the conversation. The user reveals the room list via the chevron / chat-menu
  // toggle. In group view it stays hidden (the reopen button is suppressed there).
  protected showRoomList = signal(false);
  // «Ab hier ungelesen» left the room for the list: open no room by itself until the user picks one.
  private readonly holdRoomList = signal(false);
  protected isDragOver = signal(false);
  protected isThreadDragOver = signal(false);
  protected pendingImages = signal<File[]>([]);
  protected readonly roomFilter = signal('');
  /** The room list: hidden rooms sit in their own «Ausgeblendet» block (spec 1.109 §10.1). */
  protected readonly filteredRooms = computed(() => filterRoomsByName(this.store.visibleRooms(), this.roomFilter()));

  // Messages signal
  protected readonly messages = computed(() => this.store.messages());
  protected readonly forwardedNames = computed(() => verifiedForwardedNames(
    [...this.store.messages(), ...this.store.threadMessages()],
    (roomId, eventId) => this.store.matrixService.getEventSender(roomId, eventId)));
  protected readonly isMessagesLoading = computed(() => this.store.isMessagesLoading());
  protected readonly typingUsers = computed(() => this.store.typingUsers());
  protected readonly receiptsByEventId = computed(() => this.store.receiptsByEventId());

  // Thread signals
  protected readonly selectedThreadId = computed(() => this.store.selectedThreadId());
  protected readonly threadMessages = computed(() => this.store.threadMessages());
  protected readonly threadRootMessage = computed(() => this.store.threadRootMessage());
  protected readonly threadReplyCounts = computed(() => this.store.threadReplyCounts());
  /** In a pinboard there are no threads: the list gets no counters. */
  protected readonly emptyThreadCounts: ReturnType<typeof this.threadReplyCounts> = new Map();
  /** Pinboard: ask «{count} Mitglieder werden benachrichtigt» before each post; otherwise no check. */
  protected readonly pinboardConfirm = computed(() =>
    this.store.currentPinboard() ? () => this.store.confirmPinboardBroadcast() : undefined);

  // ─── album videos in messages (spec 1.82 §8) ─────────────────────────────────
  private readonly videoUrls = inject(VideoUrlService);
  /** docKeys of the album videos linked in the room and the open thread, sorted; equal by content. */
  private readonly visibleVideoKeys = computed(() => {
    const keys = new Set<string>();
    for (const m of [...this.messages(), ...this.threadMessages()]) {
      const key = this.albumVideoKeyOf(m);
      if (key) keys.add(key);
    }
    return [...keys].sort();
  }, { equal: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  /** Poster state per docKey for the message list: signed → poster, settled without signature → unavailable. */
  protected readonly videoCards = computed(() => {
    const signed = this.videoUrls.signed();
    const settled = this.videoUrls.settled();
    const cards: Record<string, { posterUrl: string; available: boolean; loading: boolean }> = {};
    for (const key of this.visibleVideoKeys()) {
      const video = signed[key];
      cards[key] = { posterUrl: video?.posterUrl ?? '', available: !!video, loading: !video && !settled.has(key) };
    }
    return cards;
  });

  // ─── quick file-transfer cards in messages (spec 1.115 §4.5) ─────────────────
  /** transferKeys of the transfer cards in the room and the open thread, sorted; equal by content. */
  private readonly visibleTransferKeys = computed(() => {
    const keys = new Set<string>();
    for (const m of [...this.messages(), ...this.threadMessages()]) {
      if (m.type !== 'm.text' || m.isRedacted) continue;
      // only the card bot's messages: a forged org.okr.fileTransfer field loads nothing
      const key = fileTransferCardOf(m, this.store.homeServer(), this.store.appStore.appLinkOrigins())?.transferKey;
      if (key) keys.add(key);
    }
    return [...keys].sort();
  }, { equal: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });

  // Ready state: true once the Matrix client exists; sync status shown via the banner
  protected readonly isMatrixReady = computed(() =>
    this.store.matrixUser() &&
    this.store.isMatrixInitialized()
  );

  // ─── video call ────────────────────────────────────────────────────────────
  protected readonly isInCall = computed(() => this.store.isInCall());
  protected readonly callState = computed(() => this.store.callState());
  private readonly callFeeds = computed(() => this.store.callFeeds());

  private readonly remoteVideoRef = viewChild<ElementRef>('remoteVideo');
  private readonly localVideoRef = viewChild<ElementRef>('localVideo');

  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  constructor() {
    this.trackKeyboardInset();

    // Sign the posters of the album videos in view. ensure() only asks for keys it has not
    // signed in the current window; a failure settles them as unavailable and is just logged.
    effect(() => {
      const keys = this.visibleVideoKeys();
      if (keys.length === 0) return;
      untracked(() => this.videoUrls.ensure(keys).catch(ex => warn(`MatrixChat: signing chat video posters failed: ${ex}`)));
    });

    // Load the transfer cards in view; the store asks the server once per key per session.
    effect(() => {
      const keys = this.visibleTransferKeys();
      if (keys.length === 0) return;
      untracked(() => this.store.ensureFileTransferCards(keys));
    });

    // Reactively initialize Matrix when matrixUser becomes available.
    // This handles the case where currentUser() is not yet loaded from Firestore
    // when ngOnInit fires (common on iOS where Firestore subscriptions resolve slower).
    effect(() => {
      const matrixUser = this.store.matrixUser();
      const isInitialized = this.store.isMatrixInitialized();
      if (matrixUser && !isInitialized && isBrowser(this.platformId)) {
        untracked(() => this.initializeMatrixIfNeeded());
      }
    });
    effect(() => {
      const url = this.store.imageUrl();
      if (url && this.store.isMatrixInitialized()) {
        this.store.setUserAvatarFromUrl(url).catch(err =>
          console.warn('MatrixChat: Avatar upload failed (non-critical):', err)
        );
      }
    });
    effect(() => {
      const roomAlias = this.selectedRoom();
      if (!roomAlias) return;
      // Resolve each alias exactly once. rooms() is a reactive dep and re-emits on every
      // sync (unread counts, new messages) — without this guard every re-emission would
      // re-apply the deep link and snap the user back off a room they just clicked.
      if (this.resolvedRoomAlias === roomAlias) {
        // same room, but the eventId may have arrived or changed since
        const current = untracked(() => this.store.currentRoomId());
        if (current && current === this.resolvedRoomId) this.applyDeepLinkEvent(current);
        return;
      }
      // rooms() is a reactive dep: when rooms load after sync, this re-runs and resolves the alias.
      // Also check the BehaviorSubject's current value synchronously — the rxResource may not have
      // processed the initial BehaviorSubject emission yet (it's async), which would cause a
      // transient "choose a chat room" flash for returning users even when rooms are available.
      const rooms = this.store.rooms();
      const syncRooms = rooms.length > 0 ? rooms : this.store.getRoomsSync();
      // Match by identity, never by display name: `MatrixRoom.topic` carries the canonical
      // alias, and a group room's alias is derived from the group okey — which is exactly what
      // `selectedRoom` holds here. The old `r.name === roomAlias` fallback only ever worked
      // because rooms used to be NAMED by their key; they now carry the group's display name
      // ("Kandidat:innen & Instrukt."), which no deep link will ever match.
      const wantedAlias = `#${groupRoomAliasLocalpart(roomAlias)}`;
      const match = syncRooms.find(r => r.roomId === roomAlias)
        ?? syncRooms.find(r => r.topic?.split(':')[0]?.toLowerCase() === wantedAlias);
      if (match) {
        this.resolvedRoomAlias = roomAlias;
        this.resolvedRoomId = match.roomId;
        this.roomAccessDenied.set(undefined);
        this.openDeepLinkRoom(match.roomId);
        return;
      }
      // Room not in joined-rooms list. Request access via Cloud Function.
      // Group views: fire as soon as Matrix is initialized (isMatrixInitialized is a reactive dep
      //   so the effect re-runs the moment initialization completes).
      // Other contexts: wait until sync is PREPARED/SYNCING to avoid premature CF calls.
      // In both cases a 15-second cooldown prevents spam while waiting for the join event.
      // A Matrix room ID (starts with '!') means the room was already created (e.g. a fresh DM).
      // Set it directly — the SDK has it even before the next sync cycle emits it via rooms$.
      // Never send a Matrix room ID through requestGroupRoomAccess (it would create a spurious room).
      if (roomAlias.startsWith('!')) {
        this.resolvedRoomAlias = roomAlias;
        this.resolvedRoomId = roomAlias;
        this.roomAccessDenied.set(undefined);
        this.openDeepLinkRoom(roomAlias);
        return;
      }
      // The wanted room is demonstrably NOT in this user's room list, so whatever
      // `currentRoomId` still holds belongs to some OTHER room — MatrixChatStore is
      // providedIn: 'root', so the selection survives every navigation. Leaving it in place
      // renders the previously opened chat under this group's heading, which is how a member
      // of '4er Dienstag' saw that conversation inside '4er Mittwoch' while the access toast
      // told them they are not a member. Showing nothing is the only honest state here; the
      // room is restored below the moment access is granted, or by the match branch above.
      // Guarded on a non-empty list: with no rooms loaded yet, absence proves nothing.
      if (syncRooms.length > 0 && this.store.currentRoomId()) {
        untracked(() => this.store.setCurrentRoom(undefined));
      }
      // An 'ask' group creates the requester's room on the CF call — so for those, opening
      // must not call at all: the room is created on the first SEND instead (spec
      // 2026-08-26-lazy-ask-rooms-spec.md §1). Before this, merely looking at the chat tab put
      // a permanent '<Gruppe> · <Name>' row into every group member's list; 22 of 28 such rooms
      // were empty, and six were read as incoming Notfall messages by people who got nothing.
      // The deep link is deliberately NOT marked resolved here: if the room shows up later
      // (another device, a slow sync), this effect re-runs and resolves it normally.
      // `topic` is where MatrixRoom carries the canonical alias (see the match above).
      const personKey = this.currentUser()?.personKey ?? '';
      const group = this.store.appStore.getGroup(roomAlias);
      if (shouldDeferAskRoom(group, syncRooms.map(r => ({ canonicalAlias: r.topic })), personKey)) {
        this.pendingAskGroup.set(roomAlias);
        return;
      }
      this.pendingAskGroup.set(undefined);

      // A hidden tenant group (`<tenant>_all`, 2.174) exists only where the tenant has it active:
      // the catalogue row is shown everywhere, so without this the CF would be asked for a room
      // of a group that does not exist. Decide only once the groups have loaded — an empty,
      // still-loading list proves nothing.
      const appStore = this.store.appStore;
      if (isHiddenGroupKey(roomAlias, appStore.tenantId())) {
        if (appStore.groupsResource.isLoading() || appStore.groupsResource.value() === undefined) return;
        if (!appStore.allGroupsAndChats().some(g => g.okey === roomAlias && !g.isArchived)) {
          // Only the club chat has wording for this; a missing support group just stays silent.
          if (roomAlias === hiddenGroupKey(appStore.tenantId(), 'all') && this.noClubChatToastFor !== roomAlias) {
            this.noClubChatToastFor = roomAlias;
            void this.alertService.showToast(this.store.i18n.noClubChat());
          }
          return;
        }
      }

      // Otherwise it's a group alias / person key → request access via CF.
      const isReady = this.isGroupView()
        ? this.store.isMatrixInitialized()
        : ['PREPARED', 'SYNCING'].includes(this.store.syncState());
      const lastAttempt = this.lastRoomAccessAttempt.get(roomAlias) ?? 0;
      if (isReady && !this.isRequestingRoomAccess && (Date.now() - lastAttempt) > 15_000) {
        untracked(() => this.requestRoomAccess(roomAlias));
      }
    });
    // Expired shared pins leave m.room.pinned_events (and Element) once per room and session
    // (spec 1.109 §6). Fire and forget — never blocks opening the room.
    effect(() => {
      const roomId = this.store.currentRoomId();
      if (!roomId || !this.store.isMatrixInitialized() || !this.store.currentRoom()) return;
      untracked(() => this.store.cleanupExpiredPins(roomId));
    });
    // Persist the last opened room so the next visit lands on it (browser only).
    effect(() => {
      const roomId = this.store.currentRoomId();
      if (roomId && isBrowser(this.platformId)) {
        localStorage.setItem('chat:lastRoomId', roomId);
      }
    });

    // Auto-select a room so "choose a chat room" is never shown.
    // Standalone chat view only (not group view) and only when no deep-link room is set.
    effect(() => {
      if (this.isGroupView() || this.selectedRoom()) return;
      if (this.store.currentRoomId()) return;                 // respect an existing selection
      if (this.holdRoomList() || this.store.roomListRequested()) return; // «Ab hier ungelesen» left for the list
      const rooms = this.store.rooms();
      const syncRooms = rooms.length > 0 ? rooms : this.store.getRoomsSync();
      if (syncRooms.length === 0) return;                     // truly no rooms → keep empty state
      const persisted = isBrowser(this.platformId)
        ? (localStorage.getItem('chat:lastRoomId') ?? undefined)
        : undefined;
      // Never open a room flagged «Ab hier ungelesen» by itself: opening clears the flag, so only
      // the user's own tap may do that (spec 1.104 §6.2). Only flagged rooms → show the list.
      // A hidden room (spec 1.109 §10.1) is never opened by itself either.
      const candidates = syncRooms.filter(r => !r.unreadFromEventId && !this.store.roomPrefs.isHidden(r.roomId));
      if (candidates.length === 0) {
        untracked(() => this.showRoomList.set(true));
        return;
      }
      const initial = resolveInitialRoomId(persisted, candidates);
      if (initial) untracked(() => this.store.setCurrentRoom(initial));
    });

    // «Ab hier ungelesen» left the room (spec 1.104 §6.2): show the room list and hold it until
    // the user picks a room. The group view has no list; it navigates to the chat page instead.
    effect(() => {
      if (this.isGroupView() || !this.store.roomListRequested()) return;
      untracked(() => {
        this.holdRoomList.set(true);
        this.showRoomList.set(true);
        this.store.consumeRoomListRequest();
      });
    });
    effect(() => {
      if (this.store.currentRoomId()) untracked(() => this.holdRoomList.set(false));
    });

    // Attach MediaStreams to <video> elements whenever feeds change
    effect(() => {
      const feeds = this.callFeeds();
      const remoteEl = this.remoteVideoRef()?.nativeElement as HTMLVideoElement | undefined;
      const localEl  = this.localVideoRef()?.nativeElement  as HTMLVideoElement | undefined;
      const localFeed  = feeds.find(f => f.isLocal);
      const remoteFeed = feeds.find(f => !f.isLocal);
      if (localEl  && localFeed?.stream)  localEl.srcObject  = localFeed.stream;
      if (remoteEl && remoteFeed?.stream) remoteEl.srcObject = remoteFeed.stream;
    });

    // Auto-mark the current room as read whenever it still has unread messages while being viewed.
    // This handles the sync-delay case: setCurrentRoom() calls markRoomAsRead() but the Matrix
    // client may not have the room yet (join via CF, room arrives in the next sync cycle).
    // When rooms() updates and the current room appears with unreadCount > 0, this re-sends
    // the receipt so the badge resets without requiring the user to re-select the room.
    //
    // Timeline-mode gate (spec 1.104 §4.4): no receipt while a jump is loading or a jumped
    // (non-live) timeline is on screen — landing on an old message would otherwise mark the
    // whole room read. A jumped timeline that reaches the live end is switched back to live
    // (MatrixMessageService.paginateForwards), so a jumped one is never at the live end; the
    // effect re-runs on that switch (and after «Zum neusten») and sends the receipt then.
    //
    // Gated on the SERVER count: `unreadCount` also carries the «Ab hier ungelesen» flag, which
    // a receipt cannot clear — gating on it would re-send a receipt on every room-list update.
    effect(() => {
      const room = this.store.currentRoom();
      if (!room || (room.serverUnreadCount ?? room.unreadCount) === 0) return;
      const isJumped = this.store.isJumped() || this.store.jumpPending();
      if (!shouldSendReceipt(isJumped, false)) return;
      untracked(() => this.store.markCurrentRoomAsRead());
    });

    // Pinnwand: Chat-Details (Regeln) beim ersten Besuch pro Geraet und Pinnwand oeffnen.
    effect(() => {
      const pinboard = this.store.currentPinboard();
      if (!pinboard) return;
      const key = `pinboard-seen:${pinboard.okey}`;
      let seen = false;
      try { seen = !!localStorage.getItem(key); } catch { seen = false; }
      if (seen) return;
      try { localStorage.setItem(key, '1'); } catch { /* storage unavailable */ }
      untracked(() => void this.store.openRoomDetails());
    });

    // Re-authenticate when the Matrix access token expires (M_UNKNOWN_TOKEN).
    // Fast path: component is mounted when STOPPED fires.
    this.store.matrixService.tokenExpired
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        console.warn('MatrixChat: Token expired — reconnecting');
        this.store.cleanup().then(() => this.initializeMatrixIfNeeded());
      });

    // The service evicted a room the server no longer knows (purged group room that was still
    // in the local store, SCS-AD). If the deep link had been resolved onto exactly that room,
    // release the "applied once" guard and clear the selection: the rooms$ emission that
    // follows the eviction re-runs the resolution above, which now misses locally and asks the
    // Cloud Function for the live room. Any other current room is left untouched.
    this.store.matrixService.roomGone
      .pipe(takeUntilDestroyed())
      .subscribe((roomId) => {
        if (this.store.currentRoomId() !== roomId) return;
        console.warn(`MatrixChat: current room ${roomId} was evicted — re-resolving ${this.selectedRoom() ?? 'no deep link'}`);
        this.resolvedRoomAlias = undefined;
        this.resolvedRoomId = undefined;
        this.jumpedKey = undefined;
        this.store.setCurrentRoom(undefined);
      });

    // When the user taps the chat menu item while already on the chat page,
    // toggle the room list so they can switch to another room.
    this.store.matrixService.roomListToggle
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.showRoomList.update(v => !v));

    // Slow path: component mounts AFTER the token expired (user was on another page).
    // The service clears stored credentials on M_UNKNOWN_TOKEN. If the client is
    // stopped, the store still thinks we're initialized, but credentials are gone.
    effect(() => {
      const syncState = this.store.syncState();
      const isInitialized = this.store.isMatrixInitialized();
      if (syncState === 'STOPPED' && isInitialized && !this.store.matrixService.getStoredCredentials()) {
        console.warn('MatrixChat: Token expired while unmounted — triggering re-auth');
        untracked(() => this.store.cleanup().then(() => this.initializeMatrixIfNeeded()));
      }
    });
  }

  private async requestRoomAccess(groupId: string): Promise<void> {
    if (this.isRequestingRoomAccess) return;
    this.isRequestingRoomAccess = true;
    this.lastRoomAccessAttempt.set(groupId, Date.now());
    try {
      debugMessage(`MatrixChat: Requesting access to group room for ${groupId}`, this.store.currentUser());
      const result = await this.store.requestGroupRoomAccess(groupId);
      debugMessage(`MatrixChat: Got room access, roomId=${result.roomId}`, this.store.currentUser());
      // The deep link is now spent — exactly as in the match branch above. Without this the
      // alias stays unresolved forever and every later `rooms()` emission (a sent message is
      // enough) re-applies it, yanking the user out of whatever room they have since selected.
      // An 'ask' group is the permanent case: its room carries `#ask_<group>_<person>`, never
      // the `#group_<key>` alias the deep link derives, so the match branch can never claim it.
      // Only on success: a failed request must stay retryable after the cooldown.
      this.resolvedRoomAlias = groupId;
      this.roomAccessDenied.set(undefined);
      this.resolvedRoomId = result.roomId;
      this.openDeepLinkRoom(result.roomId);
    } catch (error) {
      console.error('MatrixChat: Failed to request room access:', error);
      // Remember the refusal: the toast is gone in seconds, but the pane must keep saying
      // why it is empty for as long as the person looks at this group's chat.
      this.roomAccessDenied.set(groupId);
      const msg = error instanceof Error ? error.message : 'Room access failed';
      await this.alertService.showToast(msg);
    } finally {
      this.isRequestingRoomAccess = false;
    }
  }

  private async initializeMatrixIfNeeded() {
    if (this.isInitializing) return;

    // Capture signal values at the start to avoid reactive dependencies during async operations
    const matrixUser = this.store.matrixUser();
    const isInitialized = this.store.isMatrixInitialized();

    if (!matrixUser || isInitialized) return;

    this.isInitializing = true;

    try {
      debugMessage('MatrixChat: Ensuring Matrix is initialized', this.store.currentUser());

      // ARCH-1: single idempotent, promise-cached path (fetch credentials via CF +
      // start client). Shared with the early-init service so the two never race to
      // mint two tokens. Works for any Firebase auth method (email, phone, Google, …).
      await this.store.ensureInitialized();

      debugMessage('MatrixChat: Matrix initialized successfully', this.store.currentUser());
    } catch (error) {
      // 1.107: a blocked chat is not a credentials problem — keep them for the unblock, no error log
      if (isChatBlockedError(error, this.chatStatus.isEffectivelyBlocked(this.store.appStore.currentUser()?.personKey))) return;
      console.error('MatrixChat: Failed to initialize Matrix:', error);
      this.store.clearCredentials();
    } finally {
      this.isInitializing = false;
    }
  }

  /**
   * Keep `--okr-keyboard-inset` on the host equal to the part of the layout viewport that the
   * on-screen keyboard covers, so the flex column (message list + composer) lays out inside the
   * visible area instead of underneath the keyboard.
   *
   * `window.innerHeight - (visualViewport.height + visualViewport.offsetTop)` is 0 with no
   * keyboard and equals the keyboard height while it is up. `scroll` matters as well as
   * `resize`: iOS pans the visual viewport (changing offsetTop) without a resize event.
   */
  private trackKeyboardInset(): void {
    if (!isBrowser(this.platformId) || !window.visualViewport) return;
    const vv = window.visualViewport;
    const host = this.hostRef.nativeElement;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
      host.style.setProperty('--okr-keyboard-inset', `${Math.round(inset)}px`);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    this.destroyRef.onDestroy(() => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    });
  }

  // Event handlers
  onLoadOlder() {
    this.store.loadOlderMessages().catch(err =>
      console.warn('MatrixChat: loading older messages failed (non-critical):', err)
    );
  }

  protected onLoadNewer(): void {
    this.store.loadNewerMessages().catch(err =>
      console.warn('MatrixChat: loading newer messages failed (non-critical):', err)
    );
  }

  protected onRoomFilterChange(event: CustomEvent): void {
    this.roomFilter.set(((event.detail as { value?: string }).value ?? ''));
  }

  async onNotesPlaceholderSelected(): Promise<void> {
    await this.store.openNotesRoom();
    if (isBrowser(this.platformId) && window.innerWidth < 768) this.showRoomList.set(false);
  }

  onRoomSelected(roomId: string) {
    this.store.setCurrentRoom(roomId);
    if (isBrowser(this.platformId) && window.innerWidth < 768) {
      this.showRoomList.set(false);
    }
  }

  async onMessageSent(draft: MessageDraft) {
    try {
      if (!await this.ensureAskRoom()) return;
      await this.store.sendReply(draft.text, draft.mentions, draft.mentionRoom);
    } catch (error) {
      console.error('Failed to send message:', error);
      this.reportSilentFailure('onMessageSent', error);
    }
  }

  async onFileSent(file: File) {
    try {
      if (!await this.ensureAskRoom()) return;
      if (!await this.store.confirmPinboardBroadcast()) return;
      await this.store.sendFile(file);
    } catch (error) {
      if (await this.showUploadLimitToast([error])) return;
      console.error('Failed to send file:', error);
      this.reportSilentFailure('onFileSent', error);
      // SCS-M1: a voice message lost to a 504 left the user believing it was sent.
      await this.alertService.showToast(this.store.i18n.files_send_error());
    }
  }

  async onLocationSent() {
    if (!await this.ensureAskRoom()) return;
    if (!await this.store.confirmPinboardBroadcast()) return;
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        const lat = latitude.toFixed(5);
        const lon = longitude.toFixed(5);
        try {
          await this.store.sendLocation(
            `${lat}° N, ${lon}° E`,
            latitude,
            longitude
          );
        } catch (error) {
          console.error('Failed to send location:', error);
        }
      },
      (err) => console.error('Location error:', err),
      { enableHighAccuracy: true }
    );
  }

  async onSurveyRequested(): Promise<void> {
    const modal = await this.modalController.create({ component: PollCreateModal });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<MatrixPollData>();
    if (role === 'confirm' && data) {
      // Pinboard: ask only after the poll is composed, not before.
      if (!await this.store.confirmPinboardBroadcast()) return;
      try {
        await this.store.sendPoll(data);
      } catch (error) {
        console.error('MatrixChat: Failed to send poll:', error);
      }
    }
  }

  protected async onPollVoteClicked(e: { pollEventId: string; answerIds: string[] }): Promise<void> {
    try {
      await this.store.sendPollResponse(e.pollEventId, e.answerIds);
    } catch (error) {
      console.error('MatrixChat: Failed to send poll response:', error);
    }
  }

  protected async onPollEndClicked(e: { pollEventId: string }): Promise<void> {
    try {
      await this.store.endPoll(e.pollEventId);
    } catch (error) {
      console.error('MatrixChat: Failed to end poll:', error);
    }
  }

  async onTyping(isTyping: boolean) {
    await this.store.sendTyping(isTyping);
  }

  /**
   * A tap on a message opens the message sheet (spec 1.109 §3): reactions, tiles, the «Nachricht»
   * list and the red rows. `getMessageActions` decides what is shown; nothing applicable → no sheet.
   */
  protected async onMessageClicked(message: MatrixMessage): Promise<void> {
    const currentUserId = this.matrixUserId();
    const inNotes = this.store.isCurrentRoomNotes();
    const isBookmarkEntry = isTrustedBookmarkEntry(inNotes, message.sender, currentUserId) && !!readBookmark(message.content);
    const actions = getMessageActions(buildMessageActionsCtx({
      message,
      currentUserId,
      inNotes,
      isBookmarkEntry,
      pinboard: this.store.currentPinboard(),
      isKiosk: isKioskOnly(this.currentUser()),
      isBookmarked: this.store.bookmarkedMessageIds().has(message.eventId),
      isNative: isNativePlatform(),
      isPinned: this.store.canUnpinMessage(message.eventId),
    }));
    if (!actions.reactions && actions.tiles.length + actions.list.length + actions.danger.length === 0) return;
    const sheet = await this.modalController.create({
      component: MessageActionsSheet,
      componentProps: { actions, labels: buildMessageActionLabels(this.store.i18n) },
      breakpoints: [0, 1],
      initialBreakpoint: 1,
    });
    await sheet.present();
    const { role, data } = await sheet.onDidDismiss();
    await this.executeActions(message, role, data);
  }

  /**
   * A bookmark card (or its «Öffnen») was chosen: open the original message.
   */
  protected onBookmarkClicked(bookmark: ChatBookmark): void {
    this.openPermalink({ roomIdOrAlias: bookmark.roomId, eventId: bookmark.eventId });
  }

  /**
   * Open a room or message given by a permalink target (matrix.to tap or bookmark). A room this
   * client has joined is opened in place; an alias that is not joined yet goes through the
   * `selectedRoom` deep link so the alias/access resolution there is reused. A forged or unknown
   * room id does nothing.
   */
  protected openPermalink(target: { roomIdOrAlias: string; eventId?: string }): void {
    const { eventId } = target;
    const res = resolvePermalinkTarget(target.roomIdOrAlias, this.store.rooms(), this.store.appStore.allGroupsAndChats());
    if (res.kind === 'room') {
      if (eventId) void this.store.jumpToEvent(res.roomId, eventId);
      else this.store.setCurrentRoom(res.roomId);
    } else if (res.kind === 'group') {
      void navigateByUrl(this.router, '/private/chat/c-contentpage', eventId ? { selectedRoom: res.groupKey, eventId } : { selectedRoom: res.groupKey });
    } else {
      // A room we are not (or no longer) in, or an alias we cannot resolve: say so instead of
      // a tap that does nothing. A bookmark entry stays.
      void this.alertService.showToast(this.store.i18n.message_gone());
    }
  }

  /**
   * Open the room a deep link resolved to. With a not yet applied `eventId` the jump opens it,
   * so that opening sends no read receipt of its own (spec 1.104 §4.4).
   */
  private openDeepLinkRoom(roomId: string): void {
    const eventId = this.eventId();
    if (eventId && this.jumpedKey !== `${roomId}|${eventId}`) this.applyDeepLinkEvent(roomId);
    else this.store.setCurrentRoom(roomId);
  }

  /** Jump to the deep-link message once per distinct (room, event) pair. */
  private applyDeepLinkEvent(roomId: string): void {
    const eventId = this.eventId();
    if (!eventId) return;
    const key = `${roomId}|${eventId}`;
    if (this.jumpedKey === key) return;
    this.jumpedKey = key;
    void this.store.jumpToEvent(roomId, eventId);
  }

  /** Open an image or video full screen; the viewer pages through all of them in `messages` (chat or thread). */
  protected async onMediaClicked(message: MatrixMessage, messages: MatrixMessage[]): Promise<void> {
    const cards = this.videoCards();
    const gallery = getGalleryMessages(messages, m => !!cards[this.albumVideoKeyOf(m) ?? '']?.available);
    const initialIndex = gallery.findIndex(m => m.eventId === message.eventId);
    if (initialIndex < 0) return;
    const i18n = this.store.i18n;
    const modal = await this.modalController.create({
      component: ImageLightboxModal,
      componentProps: {
        images: gallery.map(m => this.toLightboxImage(m)),
        initialIndex,
        actionsLabel: i18n.sheet_section_message(),
        videoLabels: {
          download: i18n.video_download(),
          copyLink: i18n.video_copy_link(),
          linkCopied: i18n.video_link_copied(),
          error: i18n.video_error(),
        },
      },
      cssClass: 'modal-fullscreen',
    });
    await modal.present();
    // «⋯» in the lightbox: the message sheet of the item that was shown
    const { data, role } = await modal.onDidDismiss<number>();
    const shown = role === 'actions' && typeof data === 'number' ? gallery[data] : undefined;
    if (shown) await this.onMessageClicked(shown);
  }

  private toLightboxImage(message: MatrixMessage): LightboxImage {
    const docKey = this.albumVideoKeyOf(message);
    if (docKey) {
      return { mediaUrl: '', filename: this.store.i18n.video_card_title(), resolveVideo: () => this.resolveAlbumVideo(docKey) };
    }
    const mediaUrl = message.mediaUrl ?? '';
    if (isAttachedVideo(message)) {
      return { mediaUrl, filename: message.body, resolveVideo: async () => ({ playUrl: mediaUrl, downloadUrl: mediaUrl }) };
    }
    // The list shows a scaled preview of large photos; the lightbox opens on that preview at
    // once and swaps in the original (also what "download" saves) as soon as it has arrived.
    return { mediaUrl, filename: message.body, resolveFull: () => this.store.resolveOriginalMediaUrl(message) };
  }

  /** The album video a text message links to (spec 1.82 §8), if any. */
  private albumVideoKeyOf(message: MatrixMessage): string | undefined {
    if (message.type !== 'm.text' || message.isRedacted) return undefined;
    return videoDocKeyOf(message.content, message.body ?? '', this.store.appStore.appLinkOrigins());
  }

  /** Fresh signed URLs each time an album video is shown. */
  private async resolveAlbumVideo(docKey: string): ReturnType<NonNullable<LightboxImage['resolveVideo']>> {
    let signed;
    try {
      signed = await this.videoUrls.forPlayback(docKey);
    } catch (ex) {
      warn(`MatrixChat: signing video ${docKey} for playback failed: ${ex}`);   // network / App Check failure
    }
    if (!signed) return { error: this.store.i18n.video_unavailable() };
    return {
      playUrl: signed.playback.url,
      downloadUrl: signed.downloadUrl ?? '',
      // The canonical link, not the signed URL: it outlives the signing window and re-checks access.
      shareUrl: videoLink(this.store.appStore.appOrigin(), docKey),
    };
  }

  /** Share/download a file attachment. Invoked from the message action sheet (chat.message.share). */
  private async shareFile(message: MatrixMessage): Promise<void> {
    // message.content.url is an mxc:// URI that the browser cannot resolve, and Synapse
    // authenticated media needs a bearer header anyway. message.mediaUrl is the already
    // authenticated blob URL produced by MatrixChatService.resolveMediaUrl — share that.
    const url = message.mediaUrl ?? message.content.url;
    if (!url || url.startsWith('mxc://')) {
      await this.alertService.showToast(this.store.i18n.file_unavailable());
      return;
    }
    try {
      await downloadFile(url, message.body);
    } catch (error) {
      console.error('Failed to share chat attachment:', error);
      await this.alertService.showToast(this.store.i18n.file_share_error());
    }
  }

  /** Save a file attachment straight to disk (web only). Invoked from the action sheet (chat.message.download). */
  private async downloadFileToDisk(message: MatrixMessage): Promise<void> {
    const url = message.mediaUrl ?? message.content.url;
    if (!url || url.startsWith('mxc://')) {
      await this.alertService.showToast(this.store.i18n.file_unavailable());
      return;
    }
    try {
      await saveFile(url, message.body);
    } catch (error) {
      console.error('Failed to download chat attachment:', error);
      await this.alertService.showToast(this.store.i18n.file_download_error());
    }
  }

  protected async onFileQueued(file: File): Promise<void> {
    const normalized = await convertHeicToJpeg(file);
    this.pendingImages.update(prev => [...prev, normalized]);
  }

  protected onRemoveImage(index: number): void {
    this.pendingImages.update(prev => prev.filter((_, i) => i !== index));
  }

  protected async onFilesSent(files: File[]): Promise<void> {
    if (!await this.ensureAskRoom()) return;
    this.pendingImages.set([]);
    const results = await Promise.allSettled(files.map(f => this.store.sendFile(f)));
    const errors = rejectionReasons(results);
    if (errors.length > 0 && !(await this.showUploadLimitToast(errors))) {
      await this.alertService.showToast(`${errors.length} ${this.store.i18n.images_send_error()}`);
    }
  }

  protected async onThreadFileQueued(file: File): Promise<void> {
    const threadId = this.store.selectedThreadId();
    if (!threadId) return;
    try {
      await this.store.sendFile(file, threadId);
    } catch (error) {
      if (await this.showUploadLimitToast([error])) return;
      console.error('Failed to send thread image:', error);
      this.reportSilentFailure('onThreadFileQueued', error);
      await this.alertService.showToast(this.store.i18n.files_send_error());
    }
  }

  /** Chip tap: «who reacted» sheet; its dismiss role decides whether the own reaction is toggled. */
  async onReactionClicked(event: { messageId: string; emoji: string }) {
    try {
      const roomId = this.store.currentRoomId();
      if (!roomId) return;
      const rows = await this.store.matrixService.getReactionRows(roomId, event.messageId, event.emoji);
      const i18n = this.store.i18n;
      const modal = await this.modalController.create({
        component: ReactionDetailsModal,
        componentProps: {
          emoji: event.emoji,
          rows,
          currentUserId: this.matrixUserId(),
          peopleLabel: i18n.reactions_people(),
          alsoLabel: i18n.reactions_also(),
          closeLabel: i18n.video_close(),
          youLabel: i18n.adhoc_member_you(),
          removeLabel: i18n.msg_react_cancel(),
        },
        breakpoints: [0, 1],
        initialBreakpoint: 1,
      });
      await modal.present();
      const { role } = await modal.onDidDismiss();
      if (role !== 'remove' && role !== 'add') return;
      await this.store.sendReaction(event.messageId, event.emoji);
    } catch (error) {
      console.error('Failed to react to message:', error);
      this.reportSilentFailure('onReactionClicked', error);
    }
  }

  onThreadClicked(eventId: string) {
    this.store.setSelectedThread(eventId);
  }

  /**
   * A mention pill in a received message was clicked. `matrix-message-list` only knows
   * the (lowercased) Matrix-user-id localpart — it has no access to the person list, so
   * resolution happens here: match it case-insensitively against `PersonModel.okey`
   * (mirrors how `mentionCandidates` in the store matches room members to persons,
   * since Matrix user ids are always lowercased on creation but `okey` may not be).
   * A route param that doesn't match a real document id would 404, so if no person is
   * found we don't navigate.
   *
   * Instead of leaving the tap a dead click, an unresolvable mention (a bridged/bot
   * account, or a member no longer in the tenant person list) falls back to the normal
   * `onMessageClicked` action-sheet behaviour — the same thing tapping anywhere else on
   * the message bubble does. `matrix-message-list` hands the owning message along in the
   * event precisely so this fallback is possible from here, the only layer that knows
   * whether the localpart actually resolves.
   *
   * The person opens in a modal overlaid on the chat (not a `/person` route push): tapping a mention or
   * reply link should return here when the user closes it. A bare router navigation has no Ionic nav
   * stack to go "back" to, so the header back/cancel lands on the welcome page instead of the chat.
   */
  protected async onPersonSelected(event: { localpart: string; message: MatrixMessage }): Promise<void> {
    const person = this.store.appStore.allPersons().find(
      (p) => p.okey?.toLowerCase() === event.localpart.toLowerCase()
    );
    if (!person) {
      console.warn(`MatrixChat: Could not resolve mentioned user '${event.localpart}' to a person — falling back to the message action sheet`);
      this.onMessageClicked(event.message).catch((err) =>
        console.error('MatrixChat: Failed to open action sheet for unresolvable mention:', err)
      );
      return;
    }
    const { PersonEditModal } = await import('@okr/subject-person-feature');
    const modal = await this.modalController.create({
      component: PersonEditModal,
      componentProps: {
        person,
        currentUser: this.store.appStore.currentUser(),
        tagModel: PersonModelName,
        tenantId: this.store.appStore.tenantId(),
        genders: this.store.appStore.getCategory('gender'),
        readOnly: true,
      },
    });
    await modal.present();
    await modal.onDidDismiss();
  }

  onCloseThread() {
    this.store.setSelectedThread(undefined);
  }

  async onThreadMessageSent(draft: MessageDraft) {
    const threadId = this.store.selectedThreadId();
    if (!threadId) return;
    try {
      await this.store.sendMessage(draft.text, threadId, draft.mentions, draft.mentionRoom);
    } catch (error) {
      console.error('Failed to send thread message:', error);
      this.reportSilentFailure('onThreadMessageSent', error);
    }
  }

  async onThreadFileSent(file: File) {
    const threadId = this.store.selectedThreadId();
    if (!threadId) return;
    try {
      await this.store.sendFile(file, threadId);
    } catch (error) {
      console.error('Failed to send thread file:', error);
      this.reportSilentFailure('onThreadFileSent', error);
    }
  }

  // open the chat help modal (shortcuts + direct-vs-group explanation)
  // public so the parent ChatPage can trigger it from the hoisted info icon (group view)
  public async openChatHelp(): Promise<void> {
    const modal = await this.modalController.create({ component: ChatHelpModal });
    await modal.present();
  }

  onCancelReply() {
    this.store.setReplyToMessage(undefined);
  }

  protected onDragOver(event: DragEvent): void {
    if (!this.currentRoomId()) return;
    event.preventDefault();
    this.isDragOver.set(true);
  }

  protected onDragLeave(event: DragEvent): void {
    const host = event.currentTarget as HTMLElement;
    if (!host.contains(event.relatedTarget as Node | null)) {
      this.isDragOver.set(false);
    }
  }

  protected async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isDragOver.set(false);
    if (!this.currentRoomId()) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;

    const imageFiles = files.filter(f => isSupportedImageFile(f));
    const otherFiles = files.filter(f => !isSupportedImageFile(f));

    if (imageFiles.length > 0) {
      const normalized = await Promise.all(imageFiles.map(f => convertHeicToJpeg(f)));
      this.pendingImages.update(prev => [...prev, ...normalized]);
    }

    if (otherFiles.length > 0) await this.sendNonImageFiles(otherFiles);
  }

  /** Non-image files from the "Dateien hinzufügen" picker: same route as a drop (videos → room album). */
  protected async onFilesPicked(files: File[]): Promise<void> {
    if (!await this.ensureAskRoom()) return;
    await this.sendNonImageFiles(files);
  }

  /** Non-image files picked in the thread pane go into the selected thread. */
  protected async onThreadFilesPicked(files: File[]): Promise<void> {
    const threadId = this.store.selectedThreadId();
    if (!threadId) return;
    await this.sendNonImageFiles(files, threadId);
  }

  /**
   * Sends videos, documents and audio right away — store.sendFile picks the route per file
   * (mp4/mov/avi → room album, the rest → Synapse). One toast for all failures of the batch.
   */
  private async sendNonImageFiles(files: File[], threadId?: string): Promise<void> {
    // Videos over the chat cap (a drop; the composer splits its picks off itself): ONE transfer offer.
    const oversize = files.filter(f => isOversizeChatVideo(f));
    if (oversize.length > 0) {
      const readable = await Promise.all(oversize.map(f => isFileReadable(f)));
      await this.store.offerVideosAsTransfer(oversize.filter((_, i) => readable[i]), oversize.filter((_, i) => !readable[i]));
    }
    files = files.filter(f => !oversize.includes(f));
    if (files.length === 0) return;
    // One prompt per batch, only for posts to the room (threads do not exist in a pinboard).
    if (!threadId && !await this.store.confirmPinboardBroadcast()) return;
    const results = await Promise.allSettled(files.map(f => this.store.sendFile(f, threadId)));
    const errors = rejectionReasons(results);
    if (errors.length > 0 && !(await this.showUploadLimitToast(errors))) {
      await this.alertService.showToast(`${errors.length} ${this.store.i18n.files_send_error()}`);
    }
  }

  protected onThreadDragOver(event: DragEvent): void {
    if (!this.selectedThreadId()) return;
    event.preventDefault();
    this.isThreadDragOver.set(true);
  }

  protected onThreadDragLeave(event: DragEvent): void {
    const host = event.currentTarget as HTMLElement;
    if (!host.contains(event.relatedTarget as Node | null)) {
      this.isThreadDragOver.set(false);
    }
  }

  protected async onThreadDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isThreadDragOver.set(false);
    const threadId = this.selectedThreadId();
    if (!threadId) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    const results = await Promise.allSettled(files.map(f => this.store.sendFile(f, threadId)));
    const errors = rejectionReasons(results);
    if (errors.length > 0 && !(await this.showUploadLimitToast(errors))) {
      await this.alertService.showToast(`${errors.length} ${this.store.i18n.files_send_error()}`);
    }
  }

  toggleRoomList() {
    this.showRoomList.update(visible => !visible);
  }

  onMessagesColumnClicked() {
    if (this.showRoomList() && this.currentRoom()) {
      this.showRoomList.set(false);
    }
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    if (!$event.detail.data) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch ($event.detail.data) {
      case 'editRoom': {
        const room = this.currentRoom();
        if (room) await this.store.editRoom(room);
        break;
      }
      case 'editHiddenGroupChat':
        await this.store.editHiddenGroupChat();
        break;
      case 'togglePin':
        await this.store.toggleCurrentRoomFavourite();
        break;
      // dismissed without a selection → no-op
    }
  }

  /**
   * The video button (spec 1.187 §8): the Matrix call in a kiosk call room (Logbuch, free), the Jitsi call in every
   * other room while the `video` block is on. The Jitsi path shows its own toasts and never throws.
   */
  async onVideoCallStarted(): Promise<void> {
    switch (this.store.videoCallMode()) {
      case 'jitsi':
        await this.store.startJitsiCall();
        return;
      case 'matrix':
        try {
          await this.store.startKioskCall();
        } catch (error) {
          console.error('MatrixChat: Failed to start the kiosk call:', error);
          await this.alertService.showToast(this.store.i18n.video_call_error());
        }
        return;
      default:
        return;
    }
  }

  /** Matrix call overlay: kiosk calls, permanently (and old clients' non-kiosk calls until the 1.187 minVersion). */
  hangupCall(): void {
    this.store.hangupCall();
  }

  async answerCall(): Promise<void> {
    await this.store.answerCall();
  }

  /** Pending reminders as entry event id → due time, for the bell on the bookmark cards. */
  protected readonly reminderTimes = computed(() =>
    new Map([...this.store.remindersByEntry()].map(([entryId, r]) => [entryId, r.dueAt] as const)));

  /**
   * Ask when to be reminded: a sheet with the presets that still lie in the future (never a
   * past instant), «Datum und Zeit wählen…» (opens the picker) and, on a card that already has
   * a reminder, «Erinnerung entfernen».
   * @param existingDueAt due time of the card's current reminder, if it has one
   * @returns epoch ms; `null` = remove the reminder; `undefined` = cancelled
   */
  private async chooseReminder(existingDueAt?: number): Promise<number | null | undefined> {
    const hasReminder = existingDueAt !== undefined;
    const now = new Date();
    const i18n = this.store.i18n;
    const labels: Record<ReminderPreset, string> = {
      inOneHour: i18n.reminder_in_one_hour(),
      tonight: i18n.reminder_tonight(),
      tomorrowMorning: i18n.reminder_tomorrow(),
      nextMonday: i18n.reminder_next_monday(),
    };
    const options = createActionSheetOptions(i18n.reminder_header());
    for (const preset of availablePresets(now)) {
      options.buttons.push(createActionSheetButton(`reminder.${preset}`, labels[preset], this.imgixBaseUrl, 'alarm'));
    }
    options.buttons.push(createActionSheetButton('reminder.pick', i18n.reminder_pick(), this.imgixBaseUrl, 'calendar'));
    if (hasReminder) options.buttons.push(createActionSheetButton('reminder.remove', i18n.reminder_remove(), this.imgixBaseUrl, 'trash'));
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    const action: string | undefined = data?.action;
    if (!action || action === 'cancel') return undefined;
    if (action === 'reminder.remove') return null;
    if (action === 'reminder.pick') return this.pickReminderTime(existingDueAt);
    const preset = action.slice('reminder.'.length) as ReminderPreset;
    return reminderDueAt(preset, new Date());
  }

  /**
   * Programmatically opened picker, so there is no trigger element that could be missing.
   * Changing a reminder starts at its current due time (unless that already lies in the past).
   */
  private async pickReminderTime(existingDueAt?: number): Promise<number | undefined> {
    const i18n = this.store.i18n;
    const now = Date.now();
    const modal = await this.modalController.create({
      component: ReminderPicker,
      componentProps: {
        title: i18n.reminder_header(),
        confirmLabel: i18n.reminder_confirm(),
        cancelLabel: i18n.cancel(),
        earliest: now,
        initial: existingDueAt !== undefined && existingDueAt > now ? existingDueAt : now + 3_600_000,
      },
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<number>();
    return role === 'confirm' && typeof data === 'number' ? data : undefined;
  }

  /**
   * Runs what was chosen in the message sheet (spec 1.109 §3): a quick reaction (toggle), the full
   * emoji list, or one action id — each id has exactly one handler here.
   */
  private async executeActions(message: MatrixMessage, role: string | undefined, data: unknown): Promise<void> {
    if (role === 'react' && typeof data === 'string') {
      await this.store.sendReaction(message.eventId, data);
      return;
    }
    if (role === 'picker') {
      await this.store.reactToMessage(message);
      return;
    }
    if (role !== 'action') return;
    switch (data as MessageActionId) {
      case 'bookmark':
        await this.store.bookmarkMessage(message);
        break;
      case 'unreadFromHere':
        // The group view has no room list: go to the chat page, which shows it (roomListRequested).
        if (await this.store.markUnreadFromHere(message) && this.isGroupView()) {
          void navigateByUrl(this.router, '/private/chat/c-contentpage');
        }
        break;
      case 'bookmark.remind': {
        const dueAt = await this.chooseReminder();
        if (typeof dueAt === 'number') await this.store.bookmarkWithReminder(message, dueAt);
        break;
      }
      case 'bookmark.reminder': {
        if (!isTrustedBookmarkEntry(this.store.isCurrentRoomNotes(), message.sender, this.matrixUserId())) break;
        const dueAt = await this.chooseReminder(this.store.remindersByEntry().get(message.eventId)?.dueAt);
        if (dueAt === undefined) break; // cancelled
        await this.store.setReminder(message, dueAt ?? undefined);
        break;
      }
      case 'bookmark.open': {
        const bm = isTrustedBookmarkEntry(this.store.isCurrentRoomNotes(), message.sender, this.matrixUserId()) ? readBookmark(message.content) : undefined;
        if (bm) this.onBookmarkClicked(bm);
        break;
      }
      case 'reply':
      case 'reply.all': // pinboard «An alle antworten»: a normal reply in the pinboard room
        this.store.setReplyToMessage(message);
        break;
      case 'reply.private':
        await this.store.replyPrivately(message);
        break;
      case 'thread':
        await this.store.replyInThread(message);
        break;
      case 'forward':
        await this.store.forward(message);
        break;
      case 'pin':
        await this.store.pin(message);
        break;
      case 'unpin':
        await this.store.unpin(message);
        break;
      case 'report':
        await this.store.reportMessage(message);
        break;
      case 'block':
        await this.store.blockSender(message);
        break;
      case 'share':
        await this.shareFile(message);
        break;
      case 'download':
        await this.downloadFileToDisk(message);
        break;
      case 'copy':
        await this.store.copy(message);
        break;
      case 'info': {
        const emoji = await this.store.showMessageInfo(message);
        if (emoji) await this.onReactionClicked({ messageId: message.eventId, emoji });
        break;
      }
      case 'edit':
        await this.store.editMessage(message);
        break;
      case 'delete':
        await this.store.deleteMessage(message);
        break;
      case 'poll.results':
        await this.openPollDetail(message);
        break;
      case 'poll.edit':
        await this.openPollEdit(message);
        break;
      case 'poll.end':
        await this.onPollEndClicked({ pollEventId: message.eventId });
        break;
    }
  }

  /**
   * Let the author edit a running poll. Without votes everything may change; once somebody has
   * voted, the existing answers stay fixed (new ones can be added) and multiple choice stays
   * multiple choice — votes reference answers by id, see buildEditedPollAnswers.
   */
  private async openPollEdit(message: MatrixMessage): Promise<void> {
    const original = parsePollContent(message.content);
    const hasVotes = Object.values(message.pollVotes ?? {}).some(count => count > 0);
    const modal = await this.modalController.create({
      component: PollCreateModal,
      componentProps: {
        poll: { question: original.question, answers: original.answers.map(a => a.body), maxSelections: original.maxSelections },
        lockedAnswers: hasVotes ? original.answers.map(a => a.body) : [],
        lockMultiple: hasVotes && original.maxSelections > 1,
      },
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<MatrixPollData>();
    if (role !== 'confirm' || !data) return;
    const edited = {
      question: data.question,
      answers: buildEditedPollAnswers(original.answers, data.answers, hasVotes),
      maxSelections: data.maxSelections ?? 1,
    };
    if (!canEditPoll(original, edited, hasVotes)) return;
    try {
      await this.store.editPoll(message.eventId, edited);
    } catch (error) {
      console.error('MatrixChat: Failed to edit poll:', error);
    }
  }

  /** Open the read-only poll results modal (voters per answer). Invoked from the message action sheet. */
  private async openPollDetail(message: MatrixMessage): Promise<void> {
    const modal = await this.modalController.create({
      component: PollDetailModal,
      cssClass: 'modal-wide',
      componentProps: {
        pollAnswers: message.pollAnswers ?? [],
        pollVotes: message.pollVotes ?? {},
        pollVoters: message.pollVoters ?? {},
        i18n: this.store.i18n,
      },
    });
    await modal.present();
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }

  /**
   * Report a chat action that failed WITHOUT a user-facing toast.
   *
   * Mirrors FirestoreService.reportSilentWriteFailure: only the silent failures are
   * reported. The handlers that DO toast (onFilesSent, onDrop, onThreadDrop, the
   * attachment share/download) are deliberately left out — the user already sees those
   * and can report them, and mirroring every one into Sentry would drown the invisible
   * ones this exists for.
   *
   * Necessary because no app installs captureConsoleIntegration: a bare console.error
   * here reaches nobody once the tab closes.
   */
  /**
   * Show the "file too large" toast when that — and only that — is why a send failed.
   *
   * Returns true when it took responsibility for the failure, so the caller skips its own
   * generic toast AND the Sentry report: an oversized file is a user error with an
   * actionable message, not a silent failure worth a ticket. A batch that ALSO failed for
   * other reasons returns false and falls back to the counted toast, so real breakage is
   * never hidden behind a size warning.
   */
  private async showUploadLimitToast(errors: unknown[]): Promise<boolean> {
    if (errors.length === 0 || !errors.every(e => isUploadTooLargeError(e))) return false;
    const first = errors[0] as UploadTooLargeError;
    await this.alertService.showToast(fill(this.store.i18n.file_too_large(), {
      name: first.fileName,
      size: fileSizeUnit(first.size, 0),
      limit: fileSizeUnit(first.limit, 0),
    }));
    return true;
  }

  private reportSilentFailure(context: string, ex: unknown): void {
    captureMessage(`MatrixChat.${context} failed silently`, {
      level: 'warning',
      tags: { chatAction: context },
      extra: { detail: (ex as Error | null)?.message },
    });
  }
}
