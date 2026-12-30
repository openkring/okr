import { inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { signalStore, withMethods, withProps } from '@ngrx/signals';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CONGRATS_VARIANTS, CongratsTemplateModel, CongratsVariant } from '@okr/shared-models';
import { AlertService, resourceParams } from '@okr/shared-util-angular';

import { CongratsTemplateService } from '@okr/social-congrats-data-access';
import { CONGRATS_I18N_KEYS, congratsFileType } from '@okr/social-congrats-util';

import type { CongratsTemplateEdit } from './congrats-template-edit.modal';

/** The card templates of the app (spec 1.251 §9). So far there is one: the birthday card. */
export const CongratsTemplateStore = signalStore(
  withProps(() => ({
    appStore: inject(AppStore),
    templateService: inject(CongratsTemplateService),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    i18n: inject(I18nService).translateAll(CONGRATS_I18N_KEYS),
  })),
  withProps((store) => ({
    /** undefined = not created yet */
    templateResource: rxResource({
      params: resourceParams(() => ({ tenantId: store.appStore.tenantId() })),
      stream: ({ params }) => store.templateService.template(params.tenantId),
    }),
  })),
  withMethods((store) => ({
    async edit(): Promise<void> {
      const stored = store.templateResource.value();
      const template = stored ?? { ...new CongratsTemplateModel(store.appStore.tenantId()), senderName: store.appStore.appConfig().appName };
      const { CongratsTemplateEditModal } = await import('./congrats-template-edit.modal');
      const modal = await store.modalController.create({ component: CongratsTemplateEditModal, componentProps: { template } });
      await modal.present();
      const { data, role } = await modal.onDidDismiss<CongratsTemplateEdit>();
      if (role !== 'confirm' || !data) return;
      try {
        // the switch comes last: no card goes out while a drawing is missing
        if (!stored) await store.templateService.save({ ...data.template, isActive: false }, true);
        for (const variant of CONGRATS_VARIANTS) {
          const file = data.files[variant];
          if (file) await store.templateService.uploadFile(template.okey, variant, file, congratsFileType(file));
          else if (file === null && stored?.files?.[variant]) await store.templateService.removeFile(template.okey, variant);
        }
        await store.templateService.save(data.template, false);
        void store.alertService.showToast(store.i18n.template_save_conf());
      } catch (e) {
        console.error('CongratsTemplateStore.edit', e);
        void store.alertService.showToast(store.i18n.template_save_error());
      }
    },

    async sendTest(template: CongratsTemplateModel, variant: CongratsVariant): Promise<void> {
      try {
        await store.templateService.sendTest(template.okey, variant);
        void store.alertService.showToast(store.i18n.template_test_conf());
      } catch (e) {
        console.error('CongratsTemplateStore.sendTest', e);
        void store.alertService.showToast(store.i18n.template_test_error());
      }
    },
  })),
);
