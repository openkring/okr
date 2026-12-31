// The save path of the absence editor (no rendering).
import { createEnvironmentInjector, EnvironmentInjector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-ui', () => ({ ChangeConfirmation: class {}, Header: class {} }));
vi.mock('@okr/relationship-absence-data-access', () => ({ AbsenceService: class AbsenceService {} }));
vi.mock('@okr/relationship-absence-ui', () => ({ AbsenceForm: class {} }));
vi.mock('./absence-decline.service', () => ({ AbsenceDeclineService: class AbsenceDeclineService {} }));
vi.mock('./absence-decline.modal', () => ({ AbsenceDeclineModal: class AbsenceDeclineModal {} }));

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel, AvatarInfo, CalEventModel, UserModel } from '@okr/shared-models';

import { AbsenceService } from '@okr/relationship-absence-data-access';
import { AbsenceFormModel, DeclineItem, DeclinePlan } from '@okr/relationship-absence-util';

import { AbsenceDeclineService } from './absence-decline.service';
import { AbsenceEditModal } from './absence-edit.modal';

type Editor = {
  save: () => Promise<void>; isSaving: () => boolean; personName: () => string; busyText: () => string; formDirty: { (): boolean; set: (dirty: boolean) => void };
  formData: () => AbsenceFormModel; onFormDataChange: (form: AbsenceFormModel) => void;
};

const item = (okey: string, name = okey): DeclineItem => ({ event: { ...new CalEventModel('scs'), okey, name, startDate: '20270103' } });
const plan = (groups: Partial<DeclinePlan>): DeclinePlan => ({ open: [], locked: [], organising: [], ...groups });

describe('absence editor: save', () => {
  /** every step that matters, in the order it happened */
  let steps: string[];
  const find = vi.fn();
  const declineConfirmed = vi.fn();
  const create = vi.fn();
  const update = vi.fn();
  const createModal = vi.fn();
  const dismiss = vi.fn();
  let answerOfPreview: unknown;
  /** Ionic counts a modal as open until its leave animation is over: a dismiss meanwhile hits that one */
  let isPreviewOpen: boolean;
  /** destroying it is what closing the modal does */
  let injector: EnvironmentInjector;
  let absence: AbsenceModel;
  let editor: Editor;
  const user = { personKey: 'p1' } as UserModel;

  function open(canDecline = true, declineEvents = true, isNew = true): void {
    // the inputs are set by hand: nothing is rendered
    injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const component = runInInjectionContext(injector, () => new AbsenceEditModal());
    Object.assign(component, { absence: signal(absence), isNew: signal(isNew), canDecline: signal(canDecline) });
    editor = component as unknown as Editor;
    editor.onFormDataChange({ ...editor.formData(), toDate: '20270114', declineEvents });
    editor.formDirty.set(true);
  }

  beforeEach(() => {
    steps = [];
    answerOfPreview = 'decline';
    isPreviewOpen = false;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    absence = { ...new AbsenceModel('scs'), okey: 'stored', personKey: 'p1', fromDate: '20270102' };
    find.mockReset().mockImplementation(async () => { steps.push('find'); return plan({ open: [item('e1'), item('e2')], locked: [item('e3')] }); });
    declineConfirmed.mockReset().mockImplementation(async () => { steps.push('decline'); return []; });
    create.mockReset().mockImplementation(async () => { steps.push('create'); return 'a1'; });
    update.mockReset().mockImplementation(async () => { steps.push('update'); return 'stored'; });
    dismiss.mockReset().mockImplementation(async () => { if (isPreviewOpen) return false; steps.push('dismiss'); return true; });
    createModal.mockReset().mockImplementation(async () => ({
      present: async () => { steps.push('preview'); isPreviewOpen = true; },
      onWillDismiss: async () => ({ data: answerOfPreview }),
      onDidDismiss: async () => { isPreviewOpen = false; return { data: answerOfPreview }; },
    }));
    TestBed.configureTestingModule({ providers: [
      { provide: AppStore, useValue: { currentUser: () => user } },
      { provide: I18nService, useValue: { translateAll: (keys: object) => Object.fromEntries(Object.keys(keys).map((key) =>
        [key, () => key === 'declined' ? 'declined {count}' : key])) } },
      { provide: AbsenceService, useValue: { today: signal('20270101'), create, update } },
      { provide: AbsenceDeclineService, useValue: { find, declineConfirmed } },
      { provide: ModalController, useValue: { create: createModal, dismiss } },
      { provide: ToastController, useValue: { create: async ({ message }: { message: string }) => { steps.push(`toast ${message}`); return { present: () => undefined }; } } },
      { provide: AlertController, useValue: { create: async ({ message }: { message: string }) => {
        steps.push(`alert ${message}`);
        return { present: async () => undefined, onWillDismiss: async () => ({}) };
      } } },
    ] });
    open();
  });

  afterEach(() => vi.restoreAllMocks());

  it('finds, previews, saves, declines, closes and reports, in this order', async () => {
    await editor.save();
    expect(steps).toEqual(['find', 'preview', 'create', 'decline', 'dismiss', 'toast declined 2']);
    expect(find).toHaveBeenCalledExactlyOnceWith('p1', '20270102', '20270114');
    expect(declineConfirmed.mock.calls[0][0]).toMatchObject({ from: '20270102', to: '20270114' });
    expect(declineConfirmed.mock.calls[0][0].items.map((i: DeclineItem) => i.event.okey)).toEqual(['e1', 'e2']);
    expect(declineConfirmed.mock.calls[0][1]).toBe(user);
    expect(dismiss).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ okey: 'a1', toDate: '20270114' }), 'confirm');
  });

  it('names the person when the absence is not one\'s own', () => {
    expect(editor.personName()).toBe('');
    absence = { ...absence, personKey: 'p2', person: { key: 'p2', name1: 'Beat', name2: 'Muster', modelType: 'person' } as AvatarInfo };
    open(false, false);
    expect(editor.personName()).toBe('Beat Muster');
  });

  it('saves only, without a word about events, when the box is not ticked', async () => {
    open(true, false);
    await editor.save();
    expect(steps).toEqual(['create', 'dismiss']);
  });

  it('declines nothing for the absence of somebody else', async () => {
    open(false, true, false);
    await editor.save();
    expect(steps).toEqual(['update', 'dismiss']);
  });

  it('saves without declining on «Nur Abwesenheit speichern»', async () => {
    answerOfPreview = 'saveOnly';
    await editor.save();
    expect(steps).toEqual(['find', 'preview', 'create', 'dismiss']);
  });

  it.each([undefined, null])('saves nothing and stays open when the preview was closed (%s)', async (data) => {
    answerOfPreview = data;
    await editor.save();
    expect(steps).toEqual(['find', 'preview']);
    expect(editor.isSaving()).toBe(false);
    expect(editor.formData().declineEvents).toBe(true);
  });

  it('skips the preview and says so when there is no event', async () => {
    find.mockResolvedValue(plan({}));
    await editor.save();
    expect(steps).toEqual(['create', 'dismiss', 'toast declined_none']);
  });

  it('shows the preview when the person only organises', async () => {
    find.mockResolvedValue(plan({ organising: [item('e1')] }));
    answerOfPreview = 'saveOnly';
    await editor.save();
    expect(steps).toEqual(['preview', 'create', 'dismiss']);
  });

  it('saves nothing and stays open when the events cannot be read', async () => {
    find.mockRejectedValue(new Error('unavailable'));
    await editor.save();
    expect(steps).toEqual(['toast save_error']);
    expect(editor.isSaving()).toBe(false);
    expect(editor.busyText()).toBe('');
  });

  it('declines nothing and stays open when the absence was not saved', async () => {
    create.mockResolvedValue(undefined);
    await editor.save();
    expect(steps).toEqual(['find', 'preview']);
    expect(editor.isSaving()).toBe(false);
  });

  it('writes nothing offline, also when the connection went away during the preview', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await editor.save();
    expect(steps).toEqual(['toast save_offline']);
    steps = [];
    onLine.mockReturnValueOnce(true);
    await editor.save();
    expect(steps).toEqual(['find', 'preview', 'toast save_offline']);
  });

  it('lists the failed events with escaped names in one alert, without a toast', async () => {
    declineConfirmed.mockResolvedValue([item('e1', 'Fest <b>'), item('e2')]);
    await editor.save();
    expect(steps.slice(3)).toEqual(['dismiss', 'alert decline_failed<br><br>Fest &lt;b&gt;, 03.01.2027<br>e2, 03.01.2027']);
  });

  it('uses the singular for one event', async () => {
    find.mockResolvedValue(plan({ open: [item('e1')] }));
    await editor.save();
    expect(steps.at(-1)).toBe('toast declined_one');
  });

  it('saves nothing when it was closed during the search', async () => {
    find.mockImplementation(async () => { injector.destroy(); return plan({ open: [item('e1')] }); });
    await editor.save();
    expect(steps).toEqual([]);
  });

  it.each([['saving', create, 'a1'], ['declining', declineConfirmed, []]])('goes on declining and reports when it is closed while %s', async (_name, write, result) => {
    write.mockImplementation(async () => { injector.destroy(); return result; });
    await editor.save();
    expect(declineConfirmed).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled(); // would hit whatever is open now
    expect(steps.at(-1)).toBe('toast declined 2');
  });

  it('never creates a stored absence again when the modal could not be closed', async () => {
    open(true, false);
    dismiss.mockResolvedValueOnce(false);
    await editor.save();
    expect(editor.formDirty()).toBe(false); // hides the save bar
    expect(editor.formData()).toMatchObject({ toDate: '20270114', declineEvents: false });

    editor.onFormDataChange({ ...editor.formData(), toDate: '20270115' });
    await editor.save();
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ okey: 'a1', toDate: '20270115' }), 'save_error');
  });

  it('tells the service how old the search is and since when it has been saving', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
      find.mockImplementation(async () => { later(1_000); return plan({ open: [item('e1')] }); });
      create.mockImplementation(async () => { later(20_000); return 'a1'; });
      await editor.save();
      expect(declineConfirmed.mock.calls[0][0]).toMatchObject({ foundAt: 1_000_000, savingSince: 1_001_000 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('says what it is doing and ignores a second press', async () => {
    let found: (p: DeclinePlan) => void = () => undefined;
    find.mockReturnValue(new Promise<DeclinePlan>((resolve) => { found = resolve; }));
    let declined: (failed: DeclineItem[]) => void = () => undefined;
    declineConfirmed.mockReturnValue(new Promise<DeclineItem[]>((resolve) => { declined = resolve; }));

    const saving = editor.save();
    await vi.waitFor(() => expect(editor.busyText()).toBe('decline_searching'));
    await editor.save();
    expect(find).toHaveBeenCalledTimes(1);

    let stored: (okey: string) => void = () => undefined;
    create.mockReturnValue(new Promise<string>((resolve) => { stored = resolve; }));
    found(plan({ open: [item('e1')] }));
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(editor.busyText()).toBe('');
    stored('a1');
    await vi.waitFor(() => expect(declineConfirmed).toHaveBeenCalled());
    expect(editor.busyText()).toBe('decline_running');
    declined([]);
    await saving;
    expect(editor.busyText()).toBe('');
  });
});
