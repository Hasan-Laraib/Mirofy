// Row 5.21. Collapsing a tree's subtree in the viewer, by keyboard, with the
// change announced.
//
// Proved in a real browser because every part of it is runtime: the toggles
// are drawn by the viewer script, not the renderer, and "hidden" means the
// browser stopped painting the cards and dropped them from the tab order.
// A static parse of the artifact would find no toggles at all -- which is
// correct, and is why this cannot be checked any other way.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderFixture, coreRoot } from '../src/render.mjs';
import { chromeAvailable, launch } from './helpers/browser.mjs';

const skip = chromeAvailable() ? false : 'set MIROFY_CHROME to run the real browser regression';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-tree-browser-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

let browser;
let evaluate;
let navigate;
let fileUrl;

before(async () => {
  if (!chromeAvailable()) return;
  const out = path.join(tmp, 'tree.html');
  renderFixture('tree', path.join(coreRoot, 'examples/service-org.tree.json'), out);
  fileUrl = pathToFileURL(out).href;
  ({ browser, evaluate, navigate } = await launch());
});

after(async () => {
  if (browser) await browser.close();
});

const shown = (id) => `(function () {
  var node = document.querySelector('[data-node-id="${id}"]');
  return getComputedStyle(node).display !== 'none' && node.getAttribute('tabindex') === '0';
})()`;

test('[5.21] a tree subtree collapses and expands from the keyboard, leaves the tab order, and is announced', { skip }, async () => {
  await navigate(fileUrl);
  const toggles = await evaluate(`document.querySelectorAll('[data-tree-toggle]').length`);
  // One toggle per card with children: platform, its four groups, and payments.
  assert.equal(toggles, 6);
  assert.equal(await evaluate(shown('stripe')), true);

  // Keyboard: focus the "Checkout & payments" toggle and press Enter.
  await evaluate(`(function () {
    var toggle = document.querySelector('[data-tree-toggle="checkout"]');
    toggle.focus();
    toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  for (const id of ['cart', 'payments', 'ledger-db', 'stripe']) {
    assert.equal(await evaluate(shown(id)), false, `${id} should be folded away`);
  }
  assert.equal(await evaluate(shown('checkout')), true, 'the collapsed card itself stays');
  assert.equal(await evaluate(shown('web')), true, 'a sibling subtree is untouched');
  assert.equal(await evaluate(`document.querySelector('[data-edge-to="stripe"]').hasAttribute('data-tree-hidden')`), true,
    'the connectors into a folded subtree go with it');
  assert.equal(await evaluate(`document.querySelector('[data-tree-toggle="checkout"]').getAttribute('aria-expanded')`), 'false');
  assert.equal(await evaluate(`document.querySelector('[data-tree-toggle="payments"]').getAttribute('tabindex')`), '-1',
    'a folded-away toggle leaves the tab order');
  assert.equal(await evaluate(`document.getElementById('tree-collapse-status').textContent`),
    'Checkout & payments collapsed: 4 nodes hidden');

  // Space expands it again, and says so.
  await evaluate(`document.querySelector('[data-tree-toggle="checkout"]').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))`);
  for (const id of ['cart', 'payments', 'ledger-db', 'stripe']) {
    assert.equal(await evaluate(shown(id)), true, `${id} should be back`);
  }
  assert.equal(await evaluate(`document.getElementById('tree-collapse-status').textContent`),
    'Checkout & payments expanded: 4 nodes shown');

  // A nested fold survives its parent's round trip, and the finder's reveal
  // unfolds every ancestor of the card it lands on.
  await evaluate(`Mirofy.tree.collapse('payments'); Mirofy.tree.collapse('checkout'); Mirofy.tree.expand('checkout')`);
  assert.equal(await evaluate(shown('cart')), true);
  assert.equal(await evaluate(shown('stripe')), false, 'stripe stays under its still-folded parent');
  // Only what actually came back is announced as shown: cart, payments and
  // ledger-db, not stripe, still folded under payments.
  assert.equal(await evaluate(`document.getElementById('tree-collapse-status').textContent`),
    'Checkout & payments expanded: 3 nodes shown');
  await evaluate(`Mirofy.tree.collapse('platform'); Mirofy.tree.reveal('stripe')`);
  assert.equal(await evaluate(shown('stripe')), true);
  assert.deepEqual(await evaluate(`Mirofy.tree.collapsed()`), []);

  // Tab order: each toggle comes straight after its own card, and names the
  // cards it controls.
  const order = await evaluate(`(function () {
    var toggle = document.querySelector('[data-tree-toggle="checkout"]');
    var previous = toggle.previousElementSibling;
    var controls = toggle.getAttribute('aria-controls').split(' ').map(function (id) {
      return document.getElementById(id).getAttribute('data-node-id');
    });
    return { previous: previous && previous.getAttribute('data-node-id'), controls: controls };
  })()`);
  assert.deepEqual(order, { previous: 'checkout', controls: ['cart', 'payments', 'ledger-db'] });

  // A selection inside a subtree that folds moves to the folded card, so the
  // inspector never describes a card the reader cannot see.
  const moved = await evaluate(`(function () {
    Mirofy.focus.set('stripe');
    Mirofy.tree.collapse('checkout');
    var active = Mirofy.focus.active();
    Mirofy.tree.expand('checkout');
    Mirofy.focus.clear();
    return active;
  })()`);
  assert.equal(moved, 'checkout');

  // The export clone carries none of it: no toggles, no runtime ids, no
  // folded-away cards.
  const exported = await evaluate(`(async function () {
    Mirofy.tree.collapse('checkout');
    var originalCreateObjectURL = URL.createObjectURL;
    var originalAnchorClick = HTMLAnchorElement.prototype.click;
    var captured;
    URL.createObjectURL = function (blob) { captured = blob.text(); return 'blob:mirofy-tree-export'; };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      await Mirofy.exportMenu.run('svg');
      var doc = new DOMParser().parseFromString(await captured, 'image/svg+xml').documentElement;
      return {
        toggles: doc.querySelectorAll('[data-tree-toggle], [data-tree-toggle-overlay]').length,
        runtimeIds: doc.querySelectorAll('[data-tree-runtime-id]').length,
        hidden: doc.querySelectorAll('[data-tree-hidden]').length,
        stripe: doc.querySelectorAll('[data-node-id="stripe"]').length
      };
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      HTMLAnchorElement.prototype.click = originalAnchorClick;
      Mirofy.tree.expand('checkout');
    }
  })()`);
  assert.deepEqual(exported, { toggles: 0, runtimeIds: 0, hidden: 0, stripe: 1 });
});
