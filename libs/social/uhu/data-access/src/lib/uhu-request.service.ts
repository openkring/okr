import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuRequestCollection, UhuRequestContact, UhuRequestContactPath, UhuRequestModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { applyUhuTransition } from '@okr/social-uhu-util';

/** Help requests (`uhu-requests`); `accept` and `send` are callables, see UhuCallablesService. */
@Injectable({ providedIn: 'root' })
export class UhuRequestService {
  private readonly firestoreService = inject(FirestoreService);

  public listAsRequester(personKey: string): Observable<UhuRequestModel[]> {
    return this.firestoreService.searchData<UhuRequestModel>(
      UhuRequestCollection,
      [{ key: 'requesterPersonKey', operator: '==', value: personKey }],
      'createdAt',
      'desc',
    );
  }

  public listAsHelper(personKey: string): Observable<UhuRequestModel[]> {
    return this.firestoreService.searchData<UhuRequestModel>(
      UhuRequestCollection,
      [{ key: 'helperPersonKey', operator: '==', value: personKey }],
      'createdAt',
      'desc',
    );
  }

  public read(key: string | undefined): Observable<UhuRequestModel | undefined> {
    return this.firestoreService.readModel<UhuRequestModel>(UhuRequestCollection, key);
  }

  /** The client-side state changes: decline, cancel, done. Only the changed fields are written. */
  public async transition(request: UhuRequestModel, action: 'decline' | 'cancel' | 'done'): Promise<string | undefined> {
    const next = applyUhuTransition(request, action, zurichStoreDateTime());
    const fields: Record<string, unknown> = { state: next.state };
    if (action === 'decline') fields['answeredAt'] = next.answeredAt;
    if (action === 'done') fields['doneAt'] = next.doneAt;
    return this.firestoreService.updateFields(UhuRequestCollection, request.okey, fields);
  }

  public readContact(key: string): Observable<UhuRequestContact | undefined> {
    return this.firestoreService.readObjectQuiet<UhuRequestContact>(`${UhuRequestCollection}/${key}/${UhuRequestContactPath}`);
  }

  public writeContact(key: string, contact: UhuRequestContact): Promise<string | undefined> {
    return this.firestoreService.createObject(`${UhuRequestCollection}/${key}/private`, 'contact', contact);
  }
}
