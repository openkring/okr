import { Injectable, inject } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { combineLatest, map, Observable } from 'rxjs';

import { activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { CongratsCollection, CongratsModel, CongratsVariant } from '@okr/shared-models';

import { CardFile, mergeCongrats } from '@okr/social-congrats-util';

type FileRequest =
  | { op: 'read' | 'seen' | 'removeFile'; key: string }
  | { op: 'upload'; key: string; fileName: string; fileType: string; data: string }
  | { op: 'templateRead' | 'templateRemoveFile' | 'templateTest'; key: string; variant: CongratsVariant }
  | { op: 'templateUpload'; key: string; variant: CongratsVariant; fileName: string; fileType: string; data: string };

/**
 * The gateway for the celebration cards (spec 1.251). Nothing here writes a comment or an activity entry: other
 * members can read both, and a card is a secret until its date.
 */
@Injectable({ providedIn: 'root' })
export class CongratsService {
  private readonly firestoreService = inject(FirestoreService);

  /** The delivered cards of a person, in every app. */
  public received(personKey: string): Observable<CongratsModel[]> {
    return this.list([
      { key: 'recipientKey', operator: '==', value: personKey },
      { key: 'delivered', operator: '==', value: true },
    ]);
  }

  /** The archive: own cards and those somebody else opened for this person or this app. One provable query per right. */
  public archive(personKey: string, tenantId: string): Observable<CongratsModel[]> {
    return combineLatest([
      this.received(personKey),
      this.list([{ key: 'sharedWith', operator: 'array-contains', value: personKey }]),
      this.list([{ key: 'sharedTenant', operator: '==', value: tenantId }]),
    ]).pipe(map(mergeCongrats));
  }

  public authored(uid: string): Observable<CongratsModel[]> {
    return this.list([{ key: 'authorUid', operator: '==', value: uid }]).pipe(map(cards => mergeCongrats([cards])));
  }

  public async create(card: CongratsModel, errorMessage: string): Promise<string | undefined> {
    // without the current user: createModel would write a comment about the card
    return this.firestoreService.createModel<CongratsModel>(CongratsCollection, card, undefined, errorMessage);
  }

  /** Saves what the author may change. Rejects when the card was delivered meanwhile. */
  public async update(card: CongratsModel): Promise<void> {
    const { recipientKey, recipientName, date, title, text, design, sound, linkUrl, linkLabel } = card;
    await this.firestoreService.updateObjectStrict(CongratsCollection, card.okey,
      { recipientKey, recipientName, date, title, text, design, sound, linkUrl, linkLabel });
  }

  /** The recipient decides who else may see the card. */
  public async share(key: string, sharedWith: string[], sharedTenant: string): Promise<void> {
    await this.firestoreService.updateObjectStrict(CongratsCollection, key, { sharedWith, sharedTenant });
  }

  public async delete(card: CongratsModel, confirmMessage: string, errorMessage: string): Promise<void> {
    await this.firestoreService.deleteModel<CongratsModel>(CongratsCollection, card, confirmMessage, errorMessage);
  }

  /** The picture or animation of a card; undefined when it has none. */
  public async readFile(card: CongratsModel): Promise<CardFile | undefined> {
    if (!card.filePath) return undefined;
    const { fileType, data } = await callCongratsFile({ op: 'read', key: card.okey });
    return data ? cardFileOf(fileType, data) : undefined;
  }

  public async uploadFile(key: string, file: File, fileType: string): Promise<void> {
    await callCongratsFile({ op: 'upload', key, fileName: file.name, fileType, data: await fileToBase64(file) });
  }

  public async removeFile(key: string): Promise<void> {
    await callCongratsFile({ op: 'removeFile', key });
  }

  public async markSeen(key: string): Promise<void> {
    await callCongratsFile({ op: 'seen', key });
  }

  private list(query: { key: string; operator: '==' | 'array-contains'; value: string | boolean }[]): Observable<CongratsModel[]> {
    return this.firestoreService.searchData<CongratsModel>(CongratsCollection, query, 'none');
  }
}

export async function callCongratsFile(request: FileRequest): Promise<{ fileType: string; data: string }> {
  const callable = httpsCallable<FileRequest, { fileType: string; data: string }>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'congratsFile');
  return (await callable(request)).data;
}

export async function fileToBase64(file: Blob): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

export function cardFileOf(fileType: string, base64: string): CardFile {
  if (fileType !== 'text/html') return { kind: 'image', dataUrl: `data:${fileType};base64,${base64}` };
  return { kind: 'animation', html: new TextDecoder().decode(Uint8Array.from(atob(base64), c => c.charCodeAt(0))) };
}
