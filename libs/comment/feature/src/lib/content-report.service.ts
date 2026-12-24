import { inject, Injectable, Injector } from '@angular/core';
import { Router } from '@angular/router';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService, lazyService } from '@okr/shared-util-angular';

import { REPORT_I18N_KEYS } from '@okr/comment-util';

export type ReportedContent = {
  kind: 'comment' | 'picture' | 'listing';
  /** what was reported, quoted in the report (comment text, listing title, picture name) */
  text: string;
  /** the record it belongs to, e.g. `listing.<okey>` or a document key */
  reference: string;
};

/**
 * Report member content to the tenant's support room, as the chat's «Melden» does.
 * The room is always resolved by the server from the group key `<tenantId>_support`:
 * a room found by its name could be anybody's, and reports are confidential.
 */
@Injectable({ providedIn: 'root' })
export class ContentReportService {
  private readonly appStore = inject(AppStore);
  private readonly alertService = inject(AlertService);
  private readonly router = inject(Router);
  // Lazy: a static import here would drag matrix-js-sdk into every screen with comments.
  private readonly matrixService = lazyService(inject(Injector), () => import('@okr/chat-data-access').then((m) => m.MatrixChatService));

  public readonly i18n = inject(I18nService).translateAll(REPORT_I18N_KEYS);

  /** Ask for a reason and send the report. True when it was sent. */
  public async report(content: ReportedContent): Promise<boolean> {
    const reason = await this.alertService.okrPrompt(this.i18n.header(), this.i18n.placeholder());
    if (!reason?.trim()) return false;

    let matrix;
    let roomId: string;
    try {
      matrix = await this.matrixService();
      await matrix.ensureInitialized();
      const groupId = `${this.appStore.tenantId()}_support`;
      roomId = (await matrix.requestGroupRoomAccess(groupId)).roomId;
      matrix.registerPendingRoom(roomId, groupId);
    } catch (error) {
      console.warn('ContentReportService.report: no support room:', error);
      await this.alertService.showToast(this.i18n.noChannel());
      return false;
    }

    const user = this.appStore.currentUser();
    const lines = [
      `🚨 ${this.i18n.from()} ${user ? `${user.firstName} ${user.lastName}` : ''}`,
      `${this.i18n[content.kind]()}: „${content.text}“`,
      `${this.i18n.reason()}: ${reason.trim()}`,
      `${content.reference} · ${this.appStore.appOrigin()}${this.router.url}`,
    ];
    try {
      await matrix.sendHtmlMessage(roomId, lines.join('\n'), lines.map(escape).join('<br>'));
    } catch (error) {
      console.error('ContentReportService.report: sending failed:', error);
      await this.alertService.showToast(this.i18n.error());
      return false;
    }
    await this.alertService.showToast(this.i18n.conf());
    return true;
  }
}

function escape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
