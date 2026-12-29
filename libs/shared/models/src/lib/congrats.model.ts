import { DEFAULT_KEY, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel, PersistedModel } from './base.model';

/** The animated background of a card; 'none' = colours only. */
export const CONGRATS_DESIGNS = ['confetti', 'balloons', 'fireworks', 'hearts', 'snow', 'stars', 'none'] as const;
export type CongratsDesign = (typeof CONGRATS_DESIGNS)[number];

/** The melody that plays when the card is opened, synthesised in the browser. */
export const CONGRATS_SOUNDS = ['birthday', 'musicbox', 'fanfare', 'none'] as const;
export type CongratsSound = (typeof CONGRATS_SOUNDS)[number];

/**
 * A celebration card for one person (spec 1.251). Until `date` only the author can read it. The server then sets
 * `delivered`; from that moment the card belongs to the recipient, who alone decides who else may see it.
 */
export class CongratsModel implements OkrModel, PersistedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS; // exactly one: the app the card was written in
  public isArchived = false;

  public authorUid = '';     // UserModel.okey, the key of the access rule
  public authorKey = '';     // PersonModel.okey
  public authorName = '';
  public recipientKey = '';  // PersonModel.okey
  public recipientName = '';
  public date = '';          // StoreDate, Europe/Zurich: the first day the card is shown
  public createdAt = '';     // StoreDateTime

  public title = '';
  public text = '';
  public design: CongratsDesign = 'confetti';
  public sound: CongratsSound = 'birthday';
  public linkUrl = '';
  public linkLabel = '';

  // written by the server only (callable congratsFile, job congratsDelivery)
  public filePath = '';      // private bucket: tenant/{tenantId}/congrats/{okey}/{file}
  public fileName = '';
  public fileType = '';      // text/html = an animation, image/* = a picture, '' = no file
  public delivered = false;
  public shownAt = '';       // StoreDateTime of the first showing

  // written by the recipient only, after delivery
  public sharedWith: string[] = [];  // PersonModel.okey[]
  public sharedTenant = '';          // the app whose members may all see the card; '' = nobody

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const CongratsCollection = 'congrats';
export const CongratsModelName = 'congrats';
