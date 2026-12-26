import { afterEach, describe, expect, it } from 'vitest';

import { findFirstField, isFocusTaken, isTypingElsewhere } from './autofocus.util';

describe('isTypingElsewhere', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  function setup(): { modal: Element; host: Element } {
    document.body.innerHTML = '<input id="outside"><div id="modal" tabindex="-1"><p id="host"><input id="own"></p><input id="other"><button id="close"></button></div>';
    return { modal: document.querySelector('#modal') as Element, host: document.querySelector('#host') as Element };
  }

  it.each([
    ['other', true],
    ['own', false],
    ['close', false],
    ['modal', false],
    ['outside', false],
  ])('focus on #%s -> %s', (id, expected) => {
    const { modal, host } = setup();
    (document.getElementById(id) as HTMLElement).focus();
    expect(isTypingElsewhere(modal, host)).toBe(expected);
  });
});

describe('findFirstField', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  function first(html: string, visible = true): string | undefined {
    document.body.innerHTML = html;
    return findFirstField(document.body, () => visible)?.id;
  }

  it('skips read-only and disabled fields, toggles and plain buttons', () => {
    document.body.innerHTML = '<form><ion-toggle></ion-toggle><ion-button></ion-button><ion-input id="ro"></ion-input><ion-select id="off"></ion-select><ion-textarea id="a"></ion-textarea></form>';
    Object.assign(document.getElementById('ro') as HTMLElement, { readonly: true });
    Object.assign(document.getElementById('off') as HTMLElement, { disabled: true });
    expect(findFirstField(document.body, () => true)?.id).toBe('a');
  });

  it('takes the opener of a select, but not the row of its read-only variant', () => {
    document.body.innerHTML = '<form><okr-cat-select><ion-item id="ro"></ion-item></okr-cat-select><okr-cat-select><ion-item id="a"></ion-item></okr-cat-select></form>';
    Object.assign(document.getElementById('a') as HTMLElement, { button: true });
    expect(findFirstField(document.body, () => true)?.id).toBe('a');
  });

  it('looks into a form component without a form element, never outside a form', () => {
    expect(first('<ion-input id="x"></ion-input><okr-section-form><ion-input id="a"></ion-input></okr-section-form>')).toBe('a');
    expect(first('<okr-comments><ion-textarea id="x"></ion-textarea></okr-comments>')).toBeUndefined();
  });

  it('ignores what is not visible, e.g. in a closed accordion', () => {
    expect(first('<form><ion-input id="a"></ion-input></form>', false)).toBeUndefined();
  });
});

describe('isFocusTaken', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it.each([
    ['modal', false],
    ['menu', false],
    ['inside', true],
    ['search', true],
    ['popover', true],
  ])('focus on #%s -> %s', (id, expected) => {
    document.body.innerHTML = '<button id="menu"></button><input id="search"><ion-modal id="modal" tabindex="-1"><button id="inside"></button></ion-modal><ion-popover><button id="popover"></button></ion-popover>';
    (document.getElementById(id) as HTMLElement).focus();
    expect(isFocusTaken(document.getElementById('modal') as HTMLElement)).toBe(expected);
  });
});
