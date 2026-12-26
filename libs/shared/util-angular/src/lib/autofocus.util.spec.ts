import { afterEach, describe, expect, it } from 'vitest';

import { isTypingElsewhere } from './autofocus.util';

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
