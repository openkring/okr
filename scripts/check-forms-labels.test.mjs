import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyLabelControls } from './check-forms-labels.logic.mjs';

const count = (src) => emptyLabelControls(src).length;

test('flags a tight interpolation, also behind an arrow or a > in an attribute', () => {
  assert.equal(count('<ion-toggle [checked]="a()">{{ i18n.x() }}</ion-toggle>'), 1);
  assert.equal(count('<ion-toggle [disabled]="a() > 1">{{ i18n.x() }}</ion-toggle>'), 1);
  assert.equal(count('<ion-radio value="a">{{ i18n.x() }}</ion-radio>'), 1);
});
test('flags interpolations in tight child elements, however the elements are laid out', () => {
  assert.equal(count('<ion-toggle>\n  <span>{{ a() }}</span><br />\n  <ion-note>{{ b() }}</ion-note>\n</ion-toggle>'), 1);
});
test('accepts whitespace or static text around the interpolation', () => {
  assert.equal(count('<ion-toggle>\n  {{ i18n.x() }}\n</ion-toggle>'), 0);
  assert.equal(count('<ion-toggle>MWST {{ i18n.x() }}</ion-toggle>'), 0);
});
test('accepts a label that waits for its text', () => {
  assert.equal(count('@if (i18n.x(); as label) { <ion-toggle>{{ label }}</ion-toggle> }'), 0);
  assert.equal(count('@if (name(); as label) { <ion-toggle><span>{{ label }}</span><p>{{ b() }}</p></ion-toggle> }'), 0);
});
test('an alias declared later does not count', () => {
  assert.equal(count('<ion-toggle>{{ label }}</ion-toggle> @if (x(); as label) { }'), 1);
});
test('ignores checkboxes and controls without any label', () => {
  assert.equal(count('<ion-checkbox>{{ i18n.x() }}</ion-checkbox>'), 0);
  assert.equal(count('<ion-toggle aria-label="x"></ion-toggle>'), 0);
});
