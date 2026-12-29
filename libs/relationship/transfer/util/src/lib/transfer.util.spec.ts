import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AvatarInfo, OrgModel, OrgModelName, PersonModel, PersonModelName, ResourceModel, ResourceModelName, TransferModel } from '@okr/shared-models';
import * as coreUtils from '@okr/shared-util-core';

import { DEFAULT_GENDER, DEFAULT_ORG_TYPE, DEFAULT_RESOURCE_TYPE } from '@okr/shared-constants';

import { addTransferAvatar, isTransfer, getName, getTransferIndexInfo, getTransferIndex, getTransferResourceName, newTransfer } from './transfer.util';

// Mock shared utility functions
vi.mock('@okr/shared-util-core', async importOriginal => {
  const actual = await importOriginal<typeof coreUtils>();
  return {
    ...actual,
    isType: vi.fn(),
    getTodayStr: vi.fn().mockReturnValue('20250904'),
    getAvatarInfoArray: vi.fn(),
    getAvatarNames: vi.fn(),
    getAvatarKeys: vi.fn(),
    addIndexElement: (index: string, key: string, value: string) => `${index} ${key}:${value}`.trim(),
  };
});

// Proactively mock shared-i18n to prevent Angular compiler errors
vi.mock('@okr/shared-i18n', () => ({
  okrTranslate: vi.fn(),
}));

describe('Transfer Utils', () => {
  const mockIsType = vi.mocked(coreUtils.isType);
  const mockGetAvatarNames = vi.mocked(coreUtils.getAvatarNames);
  const mockGetAvatarKeys = vi.mocked(coreUtils.getAvatarKeys);

  const tenantId = 'tenant-1';
  let transfer: TransferModel;
  let person: PersonModel;
  let org: OrgModel;
  let resource: ResourceModel;
  let subjectAvatar: AvatarInfo[];
  let objectAvatar: AvatarInfo[];
  let resourceInfo: AvatarInfo;

  beforeEach(() => {
    vi.clearAllMocks();

    person = new PersonModel(tenantId);
    org = new OrgModel(tenantId);
    resource = new ResourceModel(tenantId);
    resource.okey = 'res-1';
    resource.name = 'Test Resource';

    subjectAvatar = [{ key: 'person-1', name1: '', name2: 'Subject Person', modelType: PersonModelName, type: DEFAULT_GENDER, subType: '', label: ''   }];
    objectAvatar = [{ key: 'org-1', name1: '', name2: 'Object Org', modelType: OrgModelName, type: DEFAULT_ORG_TYPE, subType: '', label: '' }];
    resourceInfo = { key: 'res-1', name1: '', name2: 'Test Resource', modelType: ResourceModelName, type: DEFAULT_RESOURCE_TYPE, subType: '', label: '' };

    transfer = new TransferModel(tenantId);
    transfer.okey = 'transfer-1';
    transfer.name = 'Initial Transfer';
    transfer.subjects = subjectAvatar;
    transfer.objects = objectAvatar;
    transfer.resource = resourceInfo;
    transfer.dateOfTransfer = '20240101';
  });

  describe('isTransfer', () => {
    it('should call isType with the correct parameters', () => {
      isTransfer({}, tenantId);
      expect(mockIsType).toHaveBeenCalledWith({}, expect.any(TransferModel));
    });
  });

  describe('getName', () => {
    it('should return "name1 name2" for a person', () => {
      expect(getName(PersonModelName, 'John', 'Doe')).toBe('John Doe');
    });

    it('should return "name2" for an org', () => {
      expect(getName(OrgModelName, '', 'The Org')).toBe('The Org');
    });
  });

  describe('Search Index functions', () => {
    it('getTransferSearchIndex should return a formatted index string', () => {
      mockGetAvatarNames.mockReturnValueOnce('Subject Person').mockReturnValueOnce('Object Org');
      mockGetAvatarKeys.mockReturnValueOnce('person-1').mockReturnValueOnce('org-1');

      const index = getTransferIndex(transfer);

      expect(index).toBe('sn:Subject Person sk:person-1 on:Object Org ok:org-1 rn:Test Resource rk:res-1');
    });

    it('getTransferSearchIndexInfo should return the info string', () => {
      expect(getTransferIndexInfo()).toBe('sn:subjectName sk:subjectKey ok:objectKey on:objectName rk:resourceKey rn:resourceName');
    });
  });

  describe('newTransfer', () => {
    beforeEach(() => vi.mocked(coreUtils.getAvatarInfoArray).mockReturnValue(subjectAvatar));

    it('works for a tenant without a default resource', () => {
      const result = newTransfer(tenantId, person);
      expect(result.subjects).toEqual(subjectAvatar);
      expect(result.objects).toEqual(subjectAvatar);
      expect(result.resource).toEqual(new TransferModel(tenantId).resource);
      expect(result.dateOfTransfer).toBe('20250904');
    });

    it('takes the default resource', () => {
      expect(newTransfer(tenantId, person, resource).resource).toMatchObject({ key: 'res-1', name2: 'Test Resource', modelType: 'resource' });
    });
  });

  describe('addTransferAvatar', () => {
    it.each(['subjects', 'objects'] as const)('adds to %s with a new array reference and leaves the input untouched', (field) => {
      const before = transfer[field];
      const result = addTransferAvatar(transfer, field, resourceInfo);
      expect(result).not.toBe(transfer);
      expect(result[field]).not.toBe(before);
      expect(result[field].map(a => a.key)).toEqual([before[0].key, 'res-1']);
      expect(before).toHaveLength(1);
    });

    it('starts a list on a legacy transfer without one', () => {
      const legacy = { ...transfer, subjects: undefined } as unknown as TransferModel;
      expect(addTransferAvatar(legacy, 'subjects', resourceInfo).subjects).toEqual([resourceInfo]);
    });
  });

  describe('getTransferResourceName', () => {
    it('reads a selected resource and imported free text', () => {
      expect(getTransferResourceName(resourceInfo)).toBe('Test Resource');
      expect(getTransferResourceName({ ...resourceInfo, key: '', name1: 'Buch', name2: '' })).toBe('Buch');
      expect(getTransferResourceName(undefined)).toBe('');
    });
  });
});
