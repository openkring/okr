import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { CongratsTemplateCollection, CongratsTemplateModel, CongratsVariant } from '@okr/shared-models';

import { CardFile } from '@okr/social-congrats-util';

import { callCongratsFile, cardFileOf, fileToBase64 } from './congrats.service';

/** The gateway for the birthday card of an app (spec 1.251 §9). `files` and `lastRun` are written by the server only. */
@Injectable({ providedIn: 'root' })
export class CongratsTemplateService {
  private readonly firestoreService = inject(FirestoreService);

  /** undefined = this app has no template yet */
  public template(tenantId: string): Observable<CongratsTemplateModel | undefined> {
    const { okey } = new CongratsTemplateModel(tenantId);
    return this.firestoreService.readObjectQuiet<CongratsTemplateModel>(`${CongratsTemplateCollection}/${okey}`)
      .pipe(map(template => template && { ...template, okey }));
  }

  /** Rejects when the template could not be saved. */
  public async save(template: CongratsTemplateModel, isNew: boolean): Promise<void> {
    if (isNew) {
      const key = await this.firestoreService.createModel<CongratsTemplateModel>(CongratsTemplateCollection, { ...template, files: {}, lastRun: '' },
        undefined, undefined, undefined, true);
      if (!key) throw new Error('CongratsTemplateService.save: the template was not created');
      return;
    }
    const { isActive, senderName, title, text, design, sound, linkUrl, linkLabel } = template;
    await this.firestoreService.updateObjectStrict(CongratsTemplateCollection, template.okey,
      { isActive, senderName, title, text, design, sound, linkUrl, linkLabel });
  }

  public async readFile(key: string, variant: CongratsVariant): Promise<CardFile | undefined> {
    const { fileType, data } = await callCongratsFile({ op: 'templateRead', key, variant });
    return data ? cardFileOf(fileType, data) : undefined;
  }

  public async uploadFile(key: string, variant: CongratsVariant, file: File, fileType: string): Promise<void> {
    await callCongratsFile({ op: 'templateUpload', key, variant, fileName: file.name, fileType, data: await fileToBase64(file) });
  }

  public async removeFile(key: string, variant: CongratsVariant): Promise<void> {
    await callCongratsFile({ op: 'templateRemoveFile', key, variant });
  }

  /** Sends the caller a card as this kind of person would get it. */
  public async sendTest(key: string, variant: CongratsVariant): Promise<void> {
    await callCongratsFile({ op: 'templateTest', key, variant });
  }
}
