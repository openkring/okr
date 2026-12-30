import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { CONGRATS_VARIANTS, CongratsTemplateCollection, CongratsTemplateModel, CongratsVariant } from '@okr/shared-models';

import { CardFile, congratsFileType } from '@okr/social-congrats-util';

import { callCongratsFile, cardFileOf, fileToBase64 } from './congrats.service';

/** The chosen drawings: null = remove the stored one, missing = leave it as it is. */
export type CongratsTemplateFiles = Partial<Record<CongratsVariant, File | null>>;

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

  /**
   * Saves texts, drawings and the switch. The texts go first, so a failed upload loses none of them and switching off
   * works at once; switching on goes last, so no card goes out while a drawing is missing.
   * @param stored the template as it was, undefined = not created yet
   */
  public async saveAll(template: CongratsTemplateModel, stored: CongratsTemplateModel | undefined, files: CongratsTemplateFiles): Promise<void> {
    const staysActive = template.isActive && stored?.isActive === true;
    await this.save({ ...template, isActive: staysActive }, !stored);
    for (const variant of CONGRATS_VARIANTS) {
      const file = files[variant];
      if (file) await this.uploadFile(template.okey, variant, file, congratsFileType(file));
      else if (file === null && stored?.files?.[variant]) await this.removeFile(template.okey, variant);
    }
    if (template.isActive && !staysActive) await this.save(template, false);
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
