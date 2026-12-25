import { staticSuite } from 'vest';

import { LONG_NAME_LENGTH } from '@okr/shared-constants';
import { AlbumSection, GalleryEffect, ImageActionType } from '@okr/shared-models';
import { booleanValidations, categoryValidations, stringValidations } from '@okr/shared-util-core';

import { baseSectionValidations } from './base-section.validations';


export const albumSectionValidations = staticSuite((model: AlbumSection) => {
  baseSectionValidations(model);

    stringValidations('folder', model.properties?.folder, LONG_NAME_LENGTH);
    stringValidations('albumStyle', model.properties?.albumStyle);
    // the show* flags are settings either way (the defaults show videos and PDFs): only their type is checked
    booleanValidations('showVideos', model.properties?.showVideos);
    booleanValidations('showStreamingVideos', model.properties?.showStreamingVideos);
    booleanValidations('showDocs', model.properties?.showDocs);
    booleanValidations('showPdfs', model.properties?.showPdfs);
    categoryValidations('effect', model.properties?.effect, GalleryEffect);
  
    // ImageStyle — guard with ?. as older stored sections may lack imageStyle
    stringValidations('imgIxParams', model.properties?.imageStyle?.imgIxParams);
    stringValidations('width', model.properties?.imageStyle?.width);
    stringValidations('height', model.properties?.imageStyle?.height);
    stringValidations('border', model.properties?.imageStyle?.border);
    stringValidations('borderRadius', model.properties?.imageStyle?.borderRadius);
    booleanValidations('isThumbnail', model.properties?.imageStyle?.isThumbnail);
    stringValidations('slot', model.properties?.imageStyle?.slot);   // tbd: validate against Slot enum
    categoryValidations('action', model.properties?.imageStyle?.action, ImageActionType);
});
