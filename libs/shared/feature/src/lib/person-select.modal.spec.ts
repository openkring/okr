import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, Pipe, PipeTransform, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OrgSelectStore } from './org-select.store';
import { PersonSelectModal } from './person-select.modal';
import { PersonSelectStore } from './person-select.store';

const anna = { okey: 'a' };
const beat = { okey: 'b', firstName: 'Beat' };
const acme = { okey: 'a', name: 'Acme' };   // same okey as anna: persons and orgs must not collide
const zeta = { okey: 'z', name: 'Zeta' };

@Pipe({ name: 'fullName' }) class FullNameStub implements PipeTransform { transform = (first: string) => first; }
@Pipe({ name: 'avatar' }) class AvatarStub implements PipeTransform { transform = (key: string) => key; }
@Pipe({ name: 'svgIcon' }) class SvgIconStub implements PipeTransform { transform = (name: string) => name; }
@Pipe({ name: 'translate' }) class TranslateStub implements PipeTransform { transform = (key: string) => of(key); }

describe('PersonSelectModal: persons and orgs', () => {
  const dismiss = vi.fn().mockResolvedValue(true);
  const filteredOrgs = signal([acme, zeta]);
  const setWithContacts = vi.fn();
  const workrels = [
    { subjectModelType: 'person', subjectKey: 'b', objectKey: 'a', label: 'CEO', validFrom: '', validTo: '' },
    { subjectModelType: 'person', subjectKey: 'b', objectKey: 'z', label: 'Board', validFrom: '', validTo: '' },
  ];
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
            i18n, appStore: { getCategoryIcon: () => '', tryGetCategory: () => undefined, allGroups: signal([]) },
            searchTerm: signal(''), selectedTag: signal(''), groupKey: signal(''),
            memberSection: signal([]), otherSection: signal([anna, beat]), persons: signal([anna, beat]),
          },
        },
        { provide: OrgSelectStore, useValue: { orgs: signal([acme, zeta]), filteredOrgs, workrels: signal(workrels), setWithContacts } },
      ],
    });
    modal = TestBed.runInInjectionContext(() => new PersonSelectModal());
    modal.multiple = signal(true);
    modal.withOrgs = signal(withOrgs);
  }

  beforeEach(() => {
    dismiss.mockClear();
    setWithContacts.mockClear();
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

  it('returns a contact as a person, once, also when it works for two orgs', async () => {
    setup(true);
    modal.segment.set('org');
    const [ofAcme] = modal.orgContacts().get('a');
    const [ofZeta] = modal.orgContacts().get('z');
    modal.toggle(ofAcme.person.okey, true);
    modal.toggle(ofZeta.person.okey, true);
    expect(modal.contactCount(modal.orgContacts().get('z'))).toBe('1/1');
    // the org itself is a separate recipient
    expect(modal.checkedKeys().has(modal.orgKey(acme))).toBe(false);
    await modal.confirmMulti();
    expect(dismiss).toHaveBeenCalledWith({ kind: 'multi', persons: [beat], orgs: [] }, 'confirm');
  });

  it('select-all leaves the contacts alone', () => {
    setup(true);
    modal.segment.set('org');
    modal.toggleAll(true);
    expect([...modal.checkedKeys()]).toEqual(['org.a', 'org.z']);
  });

  it('stays a pure person picker without withOrgs', async () => {
    setup(false);
    expect(modal.hasOrgSegment()).toBe(false);
    expect(modal.orgContacts().size).toBe(0);
    expect(modal.headerTitle()).toBe('persons');
    modal.toggle('a', true);
    await modal.confirmMulti();
    expect(dismiss).toHaveBeenCalledWith({ kind: 'multi', persons: [anna] }, 'confirm');
  });

  it('shows the contacts below their org after a tap, with their function', () => {
    TestBed.configureTestingModule({ providers: [{ provide: ModalController, useValue: { dismiss } }] });
    const text = new Proxy({}, { get: () => signal('text') });
    TestBed.overrideComponent(PersonSelectModal, {
      set: {
        imports: [AsyncPipe, NgTemplateOutlet, FullNameStub, AvatarStub, SvgIconStub, TranslateStub],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        providers: [
          { provide: OrgSelectStore, useValue: { orgs: signal([acme]), filteredOrgs: signal([acme]), workrels: signal(workrels), setWithContacts, setSelectedTag: vi.fn() } },
          {
            provide: PersonSelectStore, useValue: new Proxy({
              i18n: text, appStore: { getCategoryIcon: () => '', tryGetCategory: () => undefined, allGroups: signal([]) },
              searchTerm: signal(''), selectedTag: signal(''), groupKey: signal(''), isLoading: signal(false),
              memberSection: signal([]), otherSection: signal([]), persons: signal([beat]), matchCount: signal(0),
              showCustomEntry: signal(false),
            } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (key.startsWith('set') ? vi.fn() : undefined) }),
          },
        ],
      },
    });
    const fixture = TestBed.createComponent(PersonSelectModal);
    // Vitest runs without the Angular compiler transform, so signal inputs cannot be bound: replace them
    Object.assign(fixture.componentInstance, {
      selectedTag: signal(''), currentUser: signal({}), multiple: signal(true), withOrgs: signal(true),
    });
    fixture.detectChanges();
    expect(setWithContacts).not.toHaveBeenCalled();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (fixture.componentInstance as any).segment.set('org');
    fixture.detectChanges();
    expect(setWithContacts).toHaveBeenCalledWith(true);

    const dom: HTMLElement = fixture.nativeElement;
    expect(dom.querySelector('.contact')).toBeNull();
    const toggle = dom.querySelector<HTMLElement>('.contacts-toggle');
    expect(toggle?.textContent).toContain('(1)');
    toggle?.click();
    fixture.detectChanges();
    expect(dom.querySelector('.contact')?.textContent).toContain('Beat');
    expect(dom.querySelector('.contact p')?.textContent).toBe('CEO');
    dom.querySelector('.contact ion-checkbox')?.dispatchEvent(new CustomEvent('ionChange', { detail: { checked: true } }));
    fixture.detectChanges();
    expect(toggle?.textContent).toContain('(1/1)');
  });
});
