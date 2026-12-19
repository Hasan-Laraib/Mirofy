// Row 6.30. The long image -- the whole diagram as one PNG, JPG or WebP --
// is decided by four pure functions in the viewer: how far it shrinks to
// fit the browser's canvas, what the file is called, what format the bytes
// really are, and what its caption cites. They are extracted from the BUILT
// template between the long-image:pure markers and run here without a
// browser, so a template that drifts from viewer/src fails too. The render
// itself (a non-blank canvas of the expected size) is driven in Chrome by
// viewer.browser.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { TEMPLATE_PATH } from '../../viewer/build.mjs';
import { SUPPORTED_LOCALES, translateMessage } from '../../core/renderers/shared/i18n.mjs';

const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');

function pure() {
  const start = template.indexOf('/* long-image:pure:start */');
  const end = template.indexOf('/* long-image:pure:end */');
  assert.ok(start >= 0 && end > start, 'the template carries one extractable long-image block');
  const context = {};
  vm.runInNewContext(`${template.slice(start, end)}
    this.api = { fitLongImage, nextLongImageFit, alphasRefused, longImageFilename, longImageOutcome, longImageCaption, pixelsVary,
      LONG_IMAGE_MAX_SIDE, LONG_IMAGE_AREA_BUDGETS, LONG_IMAGE_MIN_SCALE, LONG_IMAGE_MIN_WIDTH };`, context);
  return context.api;
}

test('[6.30] the long image shrinks only to fit its canvas budget, refuses an illegible one, and names, types and cites the file honestly', () => {
  const api = pure();
  const side = api.LONG_IMAGE_MAX_SIDE;
  const area = api.LONG_IMAGE_AREA_BUDGETS[0];
  const min = api.LONG_IMAGE_MIN_SCALE;

  // An ordinary diagram keeps the full 4x scale.
  const small = api.fitLongImage(1000, 736, 4, side, area, min);
  assert.deepEqual({ ...small }, { ok: true, reason: null, scale: 4, width: 4000, height: 2944, reduced: false });

  // A tall diagram is limited by the side cap, and says it was reduced.
  const tall = api.fitLongImage(1200, 9000, 4, side, area * 8, min);
  assert.equal(tall.ok, true);
  assert.equal(tall.reduced, true);
  assert.ok(tall.height <= side && tall.width <= side, JSON.stringify(tall));
  assert.equal(tall.scale, Math.floor((side / 9000) * 100) / 100);

  // An area-limited one never lands one pixel over the budget.
  for (const [w, h] of [[3000, 3038], [4321, 1777], [16383, 1], [2048, 2048]]) {
    const fit = api.fitLongImage(w, h, 4, side, area, min);
    assert.equal(fit.ok, true, `${w}x${h}`);
    assert.ok(fit.width * fit.height <= area && fit.width <= side && fit.height <= side, `${w}x${h}: ${JSON.stringify(fit)}`);
  }

  // Too large to stay legible is a refusal with a reason, not a 5px image.
  const huge = api.fitLongImage(20000, 20056, 4, side, area, min);
  assert.equal(huge.ok, false);
  assert.equal(huge.reason, 'too-large');
  assert.equal(api.fitLongImage(0, 100, 4, side, area, min).reason, 'geometry');
  assert.equal(api.fitLongImage(NaN, 100, 4, side, area, min).ok, false);
  assert.ok(api.LONG_IMAGE_AREA_BUDGETS.every((budget, i, all) => i === 0 || budget < all[i - 1]),
    'each retry budget is smaller than the last');

  // Retries: a budget whose scale equals the refused attempt's is skipped,
  // because it would repeat the same render. A narrow, tall diagram is
  // side-bound under the first two budgets, so the retry jumps to the third,
  // and after that refusal it is reported blank.
  const first = api.nextLongImageFit(300, 16000, 4, 0, 0);
  assert.equal(first.fit.scale, Math.floor((side / 16000) * 100) / 100);
  const retry = api.nextLongImageFit(300, 16000, 4, first.budget, first.fit.scale);
  assert.equal(retry.budget, 3, 'the second budget repeats the first scale and is skipped');
  assert.ok(retry.fit.scale < first.fit.scale);
  const again = api.nextLongImageFit(300, 16000, 4, retry.budget, retry.fit.scale);
  assert.equal(again.fit, null);
  assert.equal(again.error, 'viewer.export.error.longImageBlank');
  // An area-bound one does get a smaller retry.
  const wide = api.nextLongImageFit(3000, 3000, 4, 0, 0);
  const smaller = api.nextLongImageFit(3000, 3000, 4, wide.budget, wide.fit.scale);
  assert.ok(smaller.fit && smaller.fit.scale < wide.fit.scale, JSON.stringify(smaller));
  assert.equal(api.nextLongImageFit(20000, 20056, 4, 0, 0).error, 'viewer.export.error.longImageTooLarge');

  // Filenames: title, then type unless the title already says it, then the
  // real extension. Unicode titles survive; reserved characters do not.
  assert.equal(api.longImageFilename('Cache Miss Request', 'sequence', 'png'), 'cache-miss-request-sequence.png');
  assert.equal(api.longImageFilename('Cache Miss Request Sequence', 'sequence', 'jpeg'), 'cache-miss-request-sequence.jpg');
  assert.equal(api.longImageFilename('Checkout Diagram', 'architecture', 'webp'), 'checkout-architecture.webp');
  assert.equal(api.longImageFilename('a/b\\c:d*e?"f"<g>|h', 'workflow', 'png'), 'a-b-c-d-e-f-g-h-workflow.png');
  assert.equal(api.longImageFilename('支付 平台', 'dataflow', 'png'), '支付-平台-dataflow.png');
  // Combining marks are part of the word: a vowel sign or virama is not a
  // separator.
  assert.equal(api.longImageFilename('हिन्दी आर्किटेक्चर', 'architecture', 'png'), 'हिन्दी-आर्किटेक्चर-architecture.png');
  assert.equal(api.longImageFilename('ระบบชำระเงิน', 'sequence', 'png'), 'ระบบชำระเงิน-sequence.png');
  assert.equal(api.longImageFilename('', '', 'png'), 'diagram.png');
  assert.equal(api.longImageFilename('CON', '', 'png'), 'con-diagram.png');
  assert.equal(api.longImageFilename('../../etc/passwd', 'tree', 'png'), 'etc-passwd-tree.png');
  assert.ok(Array.from(api.longImageFilename('x'.repeat(300), 'class', 'png')).length <= 80 + '-class.png'.length);

  // A browser that encodes PNG when WebP was asked is named for what it did.
  assert.deepEqual({ ...api.longImageOutcome('webp', 'image/webp') }, { ok: true, format: 'webp', extension: 'webp', fallback: false });
  assert.deepEqual({ ...api.longImageOutcome('webp', 'image/png') }, { ok: true, format: 'png', extension: 'png', fallback: true });
  assert.deepEqual({ ...api.longImageOutcome('jpeg', 'image/jpeg') }, { ok: true, format: 'jpeg', extension: 'jpg', fallback: false });
  assert.equal(api.longImageOutcome('jpeg', 'image/png').fallback, true);
  assert.equal(api.longImageOutcome('png', '').ok, false);

  // The caption cites repository@revision only from a verified citation,
  // in full, and always carries attribution.
  const text = (key, values) => translateMessage('en', key, values);
  const revision = 'a'.repeat(40);
  const cited = api.longImageCaption('  Checkout\n platform ', { name: 'acme/widgets', revision }, text);
  assert.equal(cited.title, 'Checkout platform');
  assert.equal(cited.evidence, `Evidence: acme/widgets @ ${revision}`);
  assert.equal(cited.attribution, 'Made with Mirofy');
  const uncited = api.longImageCaption('Checkout', null, text);
  assert.equal(uncited.evidence, null);
  assert.ok(uncited.height < cited.height, 'no evidence line, no space reserved for one');
  assert.equal(api.longImageCaption('x', { name: 'acme/widgets', revision: '' }, text).evidence, null);

  // Blank detection. Primary: any non-opaque sample on a canvas whose
  // background was painted opaque is a refused canvas.
  assert.equal(api.alphasRefused([255, 255, 255, 255, 255]), false);
  assert.equal(api.alphasRefused([255, 0, 255]), true);
  assert.equal(api.alphasRefused([]), false);
  // Secondary: one flat colour, or nothing, is not a diagram.
  assert.equal(api.pixelsVary(new Uint8ClampedArray(64 * 4).fill(0)), false);
  const flat = new Uint8ClampedArray(64 * 4);
  for (let i = 0; i < flat.length; i += 4) flat.set([15, 23, 42, 255], i);
  assert.equal(api.pixelsVary(flat), false);
  flat.set([200, 200, 200, 255], 40);
  assert.equal(api.pixelsVary(flat), true);
});

test('the long-image menu items are labelled, keyboard-reachable and translated in every locale (6.30)', () => {
  for (const format of ['png', 'jpeg', 'webp']) {
    assert.match(template, new RegExp(`<button data-format="${format}" type="button" role="menuitem" tabindex="-1">`), format);
  }
  for (const key of ['viewer.export.longImage', 'viewer.export.longImage.group', 'viewer.export.longImage.png',
    'viewer.export.longImage.jpg', 'viewer.export.longImage.webp']) {
    assert.ok(template.includes(`{{i18n:${key}}}`), `${key} is not used by the menu`);
  }
  for (const key of ['viewer.export.longImage', 'viewer.export.longImage.png', 'viewer.export.longImage.reduced',
    'viewer.export.longImage.fallback', 'viewer.export.error.longImageTooLarge', 'viewer.export.error.longImageBlank']) {
    const english = translateMessage('en', key, { width: 1, height: 2, format: 'WEBP' });
    for (const locale of SUPPORTED_LOCALES.filter((entry) => entry !== 'en')) {
      const message = translateMessage(locale, key, { width: 1, height: 2, format: 'WEBP' });
      assert.ok(message && message !== key && message !== english, `${locale}: ${key} is not translated`);
    }
  }
  // The dispatcher downloads under the sanitised name and reports a
  // reduction or a format fallback instead of saving quietly.
  assert.match(template, /download\(result\.blob, longImageFilename\(diagramTitle\(\), diagramType\(\), result\.extension\)\)/);
  assert.match(template, /viewer\.export\.longImage\.fallback/);
  assert.match(template, /viewer\.export\.longImage\.reduced/);
  assert.match(template, /return fontsSettled\(\)\.then\(attempt\);/);
});
