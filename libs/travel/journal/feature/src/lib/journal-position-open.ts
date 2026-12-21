import { ActionSheetController, AlertController, ModalController, ToastController } from '@ionic/angular';

import { ModelSelectService } from '@okr/shared-feature';
import { okrPrompt } from '@okr/shared-util-angular';
import { JournalPositionPickModal } from '@okr/travel-journal-ui';
import {
  formatCoordinates, FootprintView, JournalTileSource, mainPhotoPosition, parseCoordinates, PlanPosition, sectionImageKeys,
} from '@okr/travel-journal-util';

import { showJournalError } from './journal-errors';
import { JournalStore } from './journal.store';

type Store = InstanceType<typeof JournalStore>;
type Position = { latitude: number; longitude: number };

/**
 * The map pickers' tiles (1.234): the chosen base layer unless it is Google (a MapLibre map cannot draw the logo and
 * copyright Google requires), else the downloaded tiles, the live swisstopo layer or the world map.
 */
export function pickTiles(store: Store, journalKey: string): JournalTileSource[] {
  const options = store.baseLayerOptionsFor(journalKey, undefined).filter((o) => o.kind !== 'google');
  const id = store.selectedBaseLayerFor(journalKey, undefined);
  const chosen = options.find((o) => o.id === id) ?? options.find((o) => o.kind === 'offline') ?? options.find((o) => o.kind === 'live') ?? options[0];
  return chosen?.sources ?? [];
}

export interface PositionControllers {
  actionSheet: ActionSheetController;
  alert: AlertController;
  modal: ModalController;
  toast: ToastController;
  modelSelect: ModelSelectService;
}

/**
 * «Position festlegen» (1.234): where a footprint sits on the map. Four ways, the main photo's GPS first; all but the
 * existing locations (a Firestore query) work offline — the photos are local, the map uses the downloaded tiles.
 * The sheet has no icons: they would load from imgix.
 */
export async function chooseFootprintPosition(c: PositionControllers, store: Store, fp: FootprintView): Promise<void> {
  const i18n = store.i18n;
  const online = store.online();
  const sheet = await c.actionSheet.create({
    header: i18n.position_title(),
    buttons: [
      { text: i18n.position_photo(), data: 'photo' },
      { text: online ? i18n.position_location() : i18n.position_location_offline(), data: 'location', disabled: !online },
      { text: i18n.position_coordinates(), data: 'coordinates' },
      { text: i18n.position_map(), data: 'map' },
      { text: i18n.cancel(), role: 'cancel' },
    ],
  });
  await sheet.present();
  const { data } = await sheet.onDidDismiss<'photo' | 'location' | 'coordinates' | 'map'>();
  let position: Position | undefined;
  try {
    switch (data) {
      case 'photo': position = await fromPhoto(c, store, fp); break;
      case 'location': position = await fromLocation(c, store); break;
      case 'coordinates': position = await fromCoordinates(c, store, fp); break;
      case 'map': position = await fromMap(c, store, fp); break;
      default: return;
    }
    if (position) await store.setFootprint(fp.key, position);
  } catch (error) {
    await showJournalError(c.toast, i18n, error);
  }
}

async function fromPhoto(c: PositionControllers, store: Store, fp: FootprintView): Promise<Position | undefined> {
  const keys = fp.sections.flatMap((s) => sectionImageKeys(s));
  const position = mainPhotoPosition(keys, store.images(fp.journalKey));
  if (!position) await toast(c, store.i18n.position_no_photo());
  return position;
}

async function fromLocation(c: PositionControllers, store: Store): Promise<Position | undefined> {
  // checked again: the connection can drop while the sheet is open
  if (!store.online()) { await toast(c, store.i18n.position_location_offline()); return undefined; }
  const result = await c.modelSelect.selectLocation('', true, false, true);
  if (result?.kind === 'predefined') return { latitude: result.location.latitude, longitude: result.location.longitude };
  if (result?.kind === 'current') return { latitude: result.latitude, longitude: result.longitude };
  return undefined;
}

async function fromCoordinates(c: PositionControllers, store: Store, fp: FootprintView): Promise<Position | undefined> {
  const i18n = store.i18n;
  const current = fp.latitude !== undefined && fp.longitude !== undefined ? formatCoordinates(fp.latitude, fp.longitude) : '';
  const text = await okrPrompt(c.alert, i18n.position_coordinates(), i18n.position_coordinates_ph(), i18n.save(), i18n.cancel(), current, 'text');
  if (text === undefined || text.trim() === current) return undefined;
  const position = parseCoordinates(text);
  if (!position) await toast(c, i18n.position_invalid());
  return position;
}

async function fromMap(c: PositionControllers, store: Store, fp: FootprintView): Promise<Position | undefined> {
  const others = store.footprints(fp.journalKey)
    .filter((f) => f.key !== fp.key && f.latitude !== undefined && f.longitude !== undefined)
    .map((f) => ({ lat: f.latitude as number, lng: f.longitude as number }));
  const modal = await c.modal.create({
    component: JournalPositionPickModal,
    cssClass: ['modal-wide', 'modal-fixed-height'],
    componentProps: {
      i18n: store.i18n, tiles: pickTiles(store, fp.journalKey), placeName: fp.title || fp.placeName,
      position: fp.latitude !== undefined && fp.longitude !== undefined ? { lat: fp.latitude, lng: fp.longitude } : undefined,
      others, hint: store.i18n.position_map_hint(),
    },
  });
  await modal.present();
  const { data, role } = await modal.onWillDismiss<PlanPosition>();
  return role === 'confirm' && data ? { latitude: data.lat, longitude: data.lng } : undefined;
}

async function toast(c: PositionControllers, message: string): Promise<void> {
  const t = await c.toast.create({ message, duration: 3000, position: 'middle' });
  await t.present();
}
