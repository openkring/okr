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
