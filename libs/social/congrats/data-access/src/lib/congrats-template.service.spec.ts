import { describe, expect, it, vi } from 'vitest';

import { CongratsTemplateModel } from '@okr/shared-models';

import { CongratsTemplateService } from './congrats-template.service';

const template = (): CongratsTemplateModel => ({
  ...new CongratsTemplateModel('t1'), isActive: true, senderName: 'Seeclub', title: 'T', text: 'x',
  files: { default: { filePath: 'p', fileName: 'f', fileType: 'image/png' } }, lastRun: '20270109',
});
const setup = (created: string | undefined = 't1_birthday') => {
  const gateway = { createModel: vi.fn().mockResolvedValue(created), updateObjectStrict: vi.fn().mockResolvedValue(undefined), readObjectQuiet: vi.fn() };
  const service = Object.assign(Object.create(CongratsTemplateService.prototype) as CongratsTemplateService, { firestoreService: gateway });
  return { gateway, service };
};

describe('CongratsTemplateService.save', () => {
  it('leaves alone what belongs to the server', async () => {
    const { gateway, service } = setup();
    await service.save(template(), false);
    expect(gateway.updateObjectStrict).toHaveBeenCalledWith('congratsTemplates', 't1_birthday', {
      isActive: true, senderName: 'Seeclub', title: 'T', text: 'x', design: 'confetti', sound: 'birthday', linkUrl: '', linkLabel: '',
    });
  });
  it('creates the template under its fixed key without files, last run or a comment', async () => {
    const { gateway, service } = setup();
    await service.save(template(), true);
    const [collection, model, , , user] = gateway.createModel.mock.calls[0];
    expect(collection).toBe('congratsTemplates');
    expect(model).toMatchObject({ okey: 't1_birthday', files: {}, lastRun: '', isActive: true });
    expect(user).toBeUndefined();
  });
  it('rejects when the template was not created', async () => {
    const { gateway, service } = setup();
    gateway.createModel.mockResolvedValue(undefined);
    await expect(service.save(template(), true)).rejects.toThrow();
  });
});

describe('CongratsTemplateService.saveAll', () => {
  const file = new File(['x'], 'woman.html', { type: 'text/html' });
  const setupAll = (failing = '') => {
    const { service } = setup();
    const steps: string[] = [];
    const step = (name: string) => { steps.push(name); return name === failing ? Promise.reject(new Error(name)) : Promise.resolve(); };
    vi.spyOn(service, 'save').mockImplementation((t, isNew) => step(`${isNew ? 'create' : 'save'} ${t.isActive ? 'on' : 'off'}`));
    vi.spyOn(service, 'uploadFile').mockImplementation((_, variant) => step(`upload ${variant}`));
    vi.spyOn(service, 'removeFile').mockImplementation((_, variant) => step(`remove ${variant}`));
    return { service, steps };
  };
  const on = template();
  const off = { ...template(), isActive: false };

  it('switches a new template on after its drawings', async () => {
    const { service, steps } = setupAll();
    await service.saveAll(on, undefined, { female: file });
    expect(steps).toEqual(['create off', 'upload female', 'save on']);
  });
  it('writes a new template once when it stays off', async () => {
    const { service, steps } = setupAll();
    await service.saveAll(off, undefined, {});
    expect(steps).toEqual(['create off']);
  });
  it('switches off and keeps the text even when a drawing fails', async () => {
    const { service, steps } = setupAll('upload female');
    await expect(service.saveAll(off, on, { female: file })).rejects.toThrow();
    expect(steps).toEqual(['save off', 'upload female']);
  });
  it('stays off when a drawing fails while switching on', async () => {
    const { service, steps } = setupAll('upload female');
    await expect(service.saveAll(on, off, { female: file })).rejects.toThrow();
    expect(steps).toEqual(['save off', 'upload female']);
  });
  it('stays on while the drawings of an active template change', async () => {
    const { service, steps } = setupAll();
    await service.saveAll(on, on, { female: file, male: null, default: null });
    expect(steps).toEqual(['save on', 'upload female', 'remove default']);
  });
});
