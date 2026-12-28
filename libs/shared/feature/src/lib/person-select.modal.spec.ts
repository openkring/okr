import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OrgSelectStore } from './org-select.store';
import { PersonSelectModal } from './person-select.modal';
import { PersonSelectStore } from './person-select.store';

const anna = { okey: 'a' };
const beat = { okey: 'b' };
const acme = { okey: 'a', name: 'Acme' };   // same okey as anna: persons and orgs must not collide
const zeta = { okey: 'z', name: 'Zeta' };

describe('PersonSelectModal: persons and orgs', () => {
  const dismiss = vi.fn().mockResolvedValue(true);
  const filteredOrgs = signal([acme, zeta]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let modal: any;

  function setup(withOrgs: boolean): void {
    const i18n = {
      recipient_select: signal('recipients'), person_select: signal('person'), person_select_multi: signal('persons'),
      person_confirm: signal('ok'), person_clear: signal('clear'),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: ModalController, useValue: { dismiss } },
        {
          provide: PersonSelectStore, useValue: {
            i18n, appStore: { getCategoryIcon: () => '', allGroups: signal([]) },
            searchTerm: signal(''), selectedTag: signal(''), groupKey: signal(''),
            memberSection: signal([]), otherSection: signal([anna, beat]), persons: signal([anna, beat]),
          },
        },
        { provide: OrgSelectStore, useValue: { orgs: signal([acme, zeta]), filteredOrgs } },
      ],
    });
    modal = TestBed.runInInjectionContext(() => new PersonSelectModal());
    modal.multiple = signal(true);
    modal.withOrgs = signal(withOrgs);
  }

  beforeEach(() => {
    dismiss.mockClear();
    filteredOrgs.set([acme, zeta]);
  });

  it('returns persons and orgs checked together, also when they share an okey', async () => {
    setup(true);
    modal.toggle('b', true);
    modal.segment.set('org');
    modal.toggle(modal.orgKey(acme), true);
    expect(modal.checkedCount()).toBe(2);
    await modal.confirmMulti();
    expect(dismiss).toHaveBeenCalledWith({ kind: 'multi', persons: [beat], orgs: [acme] }, 'confirm');
  });

  it('select-all acts on the shown segment only and keeps the checks of the other', () => {
    setup(true);
    modal.toggle('a', true);
    modal.segment.set('org');
    expect(modal.isIndeterminate()).toBe(false);
    filteredOrgs.set([zeta]);
    modal.toggleAll(true);
    expect(modal.isAllSelected()).toBe(true);
    expect([...modal.checkedKeys()]).toEqual(['a', 'org.z']);
    modal.toggleAll(false);
    expect([...modal.checkedKeys()]).toEqual(['a']);
  });

  it('stays a pure person picker without withOrgs', async () => {
    setup(false);
    expect(modal.hasOrgSegment()).toBe(false);
    expect(modal.headerTitle()).toBe('persons');
    modal.toggle('a', true);
    await modal.confirmMulti();
    expect(dismiss).toHaveBeenCalledWith({ kind: 'multi', persons: [anna] }, 'confirm');
  });
});
