import { Signal } from '@angular/core';

const PFX = '@geo/location/feature.';

export const LOCATION_I18N_KEYS = {
  location:                     PFX + 'singular',
  locations:                    PFX + 'plural',
  description:                  PFX + 'description',
  empty:                        PFX + 'empty',

  list_header_name:             PFX + 'list.header.name',
  list_header_type:             PFX + 'list.header.type',
  list_header_latitude:         PFX + 'list.header.latitude',
  list_header_longitude:        PFX + 'list.header.longitude',

  copy:                         PFX + 'copy.label',
  copy_conf:                    PFX + 'copy.conf',
  copy_error:                   PFX + 'copy.error',
  copy_coord:                   PFX + 'copy.coord',
  copy_w3w:                     PFX + 'copy.w3w',

  convert:                      PFX + 'convert.label',
  convert_error:                PFX + 'convert.error',

  create:                       PFX + 'create.label',
  create_conf:                  PFX + 'create.conf',
  create_error:                 PFX + 'create.error',

  delete:                       PFX + 'delete.label',
  delete_conf:                  PFX + 'delete.conf',
  delete_confirm:               PFX + 'delete.confirm',
  delete_error:                 PFX + 'delete.error',

  show:                         PFX + 'show.label',

  update:                       PFX + 'update.label',
  update_conf:                  PFX + 'update.conf',
  update_error:                 PFX + 'update.error',

  view:                         PFX + 'view.label',


  okey_label:           PFX + 'okey.label',
  okey_placeholder:     PFX + 'okey.placeholder',
  okey_helper:          PFX + 'okey.helper',

  name_label:           PFX + 'name.label',
  name_placeholder:     PFX + 'name.placeholder',
  name_helper:          PFX + 'name.helper',

  latitude_label:       PFX + 'latitude.label',
  latitude_placeholder: PFX + 'latitude.placeholder',
  latitude_helper:      PFX + 'latitude.helper',

  longitude_label:       PFX + 'longitude.label',
  longitude_placeholder: PFX + 'longitude.placeholder',
  longitude_helper:      PFX + 'longitude.helper',

  placeId_label:        PFX + 'placeId.label',
  placeId_placeholder:  PFX + 'placeId.placeholder',
  placeId_helper:       PFX + 'placeId.helper',

  what3words_label:       PFX + 'what3words.label',
  what3words_placeholder: PFX + 'what3words.placeholder',
  what3words_helper:      PFX + 'what3words.helper',

  seaLevel_label:         PFX + 'seaLevel.label',
  seaLevel_placeholder:   PFX + 'seaLevel.placeholder',
  seaLevel_helper:        PFX + 'seaLevel.helper',

  speed_label:            PFX + 'speed.label',
  speed_placeholder:      PFX + 'speed.placeholder',
  speed_helper:           PFX + 'speed.helper',

  direction_label:        PFX + 'direction.label',
  direction_placeholder:  PFX + 'direction.placeholder',
  direction_helper:       PFX + 'direction.helper',

  distance_label:         PFX + 'distance.label',
  distance_placeholder:   PFX + 'distance.placeholder',
  distance_helper:        PFX + 'distance.helper',

  notes_label:            PFX + 'notes.label',
  notes_placeholder:      PFX + 'notes.placeholder',

  properties_title:       PFX + 'properties.title',
  properties_empty:       PFX + 'properties.empty',
  properties_key:         PFX + 'properties.key',
  properties_value:       PFX + 'properties.value',
  properties_add:         PFX + 'properties.add',
  properties_bfsStatus:   PFX + 'properties.bfsStatus',

  map_hint:             PFX + 'map.hint',

  shared_note:          PFX + 'shared.note',
  shared_path:          PFX + 'shared.path',
  shared_children:      PFX + 'shared.children',
  shared_filter:        PFX + 'shared.filter',
  shared_up:            PFX + 'shared.up',

  property_wikidata: PFX + 'location_property.wikidata.label',
  property_bfsNr: PFX + 'location_property.bfsNr.label',
  property_bfsDistrictNr: PFX + 'location_property.bfsDistrictNr.label',
  property_ags: PFX + 'location_property.ags.label',
  property_gkz: PFX + 'location_property.gkz.label',
  property_geonameid: PFX + 'location_property.geonameid.label',
  property_iso3166_1: PFX + 'location_property.iso3166_1.label',
  property_iso3166_2: PFX + 'location_property.iso3166_2.label',
  property_liNr: PFX + 'location_property.liNr.label',
  property_canton: PFX + 'location_property.canton.label',
  property_population: PFX + 'location_property.population.label',
  property_plz: PFX + 'location_property.plz.label',
  property_officialName: PFX + 'location_property.officialName.label',

  name:                 '@name.label',
  type:                 '@type',
  as_title:             '@actionsheet.title',
  ok:                   '@ok',
  cancel:               '@cancel',
  save:                 '@save.label',

} satisfies Record<string, string>;

export type LocationI18n = { [K in keyof typeof LOCATION_I18N_KEYS]: Signal<string> };
