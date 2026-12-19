import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ChromeVisualBrowser, findChrome } from '../bin/visual-check.mjs';

import {
  RTL_LOCALES,
  SUPPORTED_LOCALES,
  catalogKeys,
  localeDirection,
  translateCount,
  translateMessage,
} from '../renderers/shared/i18n.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '..');
const cli = path.join(skillRoot, 'bin/mirofy.mjs');
const templatePath = path.join(skillRoot, 'assets/template.html');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-i18n-'));
const chromePath = process.env.MIROFY_CHROME ? findChrome() : null;
let sequence = 0;

const EXAMPLES = {
  architecture: 'web-app.architecture.json',
  workflow: 'agent-tool-call.workflow.json',
  sequence: 'cache-miss-request.sequence.json',
  dataflow: 'product-analytics.dataflow.json',
  lifecycle: 'agent-run.lifecycle.json',
};

function example(type) {
  return JSON.parse(fs.readFileSync(path.join(skillRoot, 'examples', EXAMPLES[type]), 'utf8'));
}

const AUTHORED_TEXT_KEYS = new Set([
  'title',
  'subtitle',
  'label',
  'sublabel',
  'tag',
  'note',
  'context',
  'responsibility',
  'classification',
  'step',
]);

function authoredExample(type, locale) {
  const document = example(type);
  const authored = [];
  let authoredIndex = 0;
  const nextAuthoredText = () => {
    authoredIndex += 1;
    const value = locale === 'zh-CN'
      ? `文案${String(authoredIndex).padStart(2, '0')}`
      : `Copy${String(authoredIndex).padStart(2, '0')}`;
    authored.push(value);
    return value;
  };
  const rewrite = (value, path = []) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => rewrite(item, [...path, index]));
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string' && AUTHORED_TEXT_KEYS.has(key)) {
        value[key] = nextAuthoredText();
      } else if (key === 'items' && path.includes('cards') && Array.isArray(child)) {
        value[key] = child.map((item) => (typeof item === 'string' ? nextAuthoredText() : item));
      } else {
        rewrite(child, [...path, key]);
      }
    }
  };

  rewrite(document);
  document.meta.locale = locale;
  if (!document.meta.subtitle) document.meta.subtitle = nextAuthoredText();
  return { document, authored };
}

function run(type, document, command = 'render') {
  const id = sequence++;
  const input = path.join(tmp, `${id}-${type}.json`);
  const output = path.join(tmp, `${id}-${type}.html`);
  fs.writeFileSync(input, JSON.stringify(document));
  const args = command === 'render'
    ? [cli, 'render', type, input, output]
    : [cli, 'validate', type, input, '--json'];
  const result = spawnSync(process.execPath, args, { cwd: skillRoot, encoding: 'utf8' });
  return {
    ...result,
    output,
    html: result.status === 0 && command === 'render' ? fs.readFileSync(output, 'utf8') : '',
  };
}

async function evaluate(browser, sessionId, expression, awaitPromise = false) {
  const response = await browser.cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  }, sessionId);
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description
      || response.exceptionDetails.text
      || 'browser evaluation failed');
  }
  return response.result?.value;
}

async function loadArtifact(browser, artifactPath) {
  const sessionId = await browser.sessionPromise;
  await browser.cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  }, sessionId);
  const loaded = browser.cdp.waitFor('Page.loadEventFired', sessionId);
  const navigation = await browser.cdp.send('Page.navigate', {
    url: pathToFileURL(artifactPath).href,
  }, sessionId);
  if (navigation.errorText) throw new Error(`Chrome navigation failed: ${navigation.errorText}`);
  await loaded;
  await evaluate(browser, sessionId, `new Promise(function (resolve) {
    requestAnimationFrame(function () { requestAnimationFrame(function () { resolve(true); }); });
  })`, true);
  return sessionId;
}

test('zh-CN localizes renderer-owned output across all five modes without translating authored content', () => {
  assert.deepEqual(SUPPORTED_LOCALES, ['en', 'zh-CN', 'ja', 'ko', 'es', 'de', 'fr', 'pt-BR', 'ar', 'zh-TW', 'ru', 'th']);
  for (const type of Object.keys(EXAMPLES)) {
    const document = example(type);
    const authoredTitle = document.meta.title;
    document.meta.locale = 'zh-CN';
    delete document.meta.subtitle;

    const result = run(type, document);
    assert.equal(result.status, 0, `${type}: ${result.stderr || result.stdout}`);
    assert.match(result.html, /^<!DOCTYPE html>\n<html lang="zh-CN"/);
    assert.match(result.html, /<svg\b[^>]*\blang="zh-CN"/);
    assert.ok(result.html.includes(`<title>${authoredTitle}</title>`), `${type}: authored title changed`);
    assert.ok(result.html.includes(`<h1>${authoredTitle}</h1>`), `${type}: authored heading changed`);
    assert.match(result.html, /<text\b[^>]*>\u56fe\u4f8b<\/text>/);
    assert.match(result.html, /aria-label="\u805a\u7126/);
    assert.match(result.html, new RegExp(`<desc id="mirofy-diagram-description">\u7531 Mirofy \u751f\u6210\u7684`));
    assert.match(result.html, /"locale":"zh-CN"/);
    assert.match(result.html, />\u5bfc\u51fa\u56fe\u8868</);
    assert.doesNotMatch(result.html, /\{\{i18n:/);
  }
});

test('explicit en and zh-CN preserve complete authored field inventories across all five modes', () => {
  for (const type of Object.keys(EXAMPLES)) {
    const english = authoredExample(type, 'en');
    const chinese = authoredExample(type, 'zh-CN');
    assert.equal(english.authored.length, chinese.authored.length, `${type}: authored shapes differ`);
    assert.ok(english.authored.length >= 10, `${type}: authored inventory is unexpectedly small`);
    if (type === 'dataflow') {
      assert.ok(
        english.authored.includes(english.document.flows[0].classification),
        'dataflow: classification is missing from the authored inventory',
      );
    }
    if (type === 'lifecycle') {
      assert.ok(
        english.authored.includes(english.document.states[0].step),
        'lifecycle: step is missing from the authored inventory',
      );
    }

    for (const candidate of [english, chinese]) {
      const locale = candidate.document.meta.locale;
      const result = run(type, candidate.document);
      assert.equal(result.status, 0, `${type}/${locale}: ${result.stderr || result.stdout}`);
      assert.match(result.html, new RegExp(`^<!DOCTYPE html>\\n<html lang="${locale}"`));
      assert.match(result.html, new RegExp(`<svg\\b[^>]*\\blang="${locale}"`));
      assert.match(result.html, new RegExp(`"locale":"${locale}"`));
      for (const authoredText of candidate.authored) {
        assert.ok(result.html.includes(authoredText), `${type}/${locale}: lost authored text ${authoredText}`);
      }
      if (locale === 'zh-CN') {
        assert.ok(result.html.includes(`<title>${candidate.document.meta.title}</title>`), type);
        assert.match(result.html, />导出图表</);
      } else {
        assert.ok(result.html.includes(`<title>${candidate.document.meta.title} Diagram</title>`), type);
        assert.match(result.html, />Export diagram</);
      }
    }
  }
});

test('omitted locale preserves non-English authored content and the English Viewer contract in all five modes', () => {
  for (const type of Object.keys(EXAMPLES)) {
    const document = example(type);
    const authoredTitle = `作者内容-${type}`;
    document.meta.title = authoredTitle;
    delete document.meta.locale;
    delete document.meta.subtitle;

    const result = run(type, document);
    assert.equal(result.status, 0, `${type}: ${result.stderr || result.stdout}`);
    assert.match(result.html, /^<!DOCTYPE html>\n<html lang="en"/);
    assert.ok(result.html.includes(`<title>${authoredTitle} Diagram</title>`), `${type}: authored title changed`);
    assert.ok(result.html.includes(`<h1>${authoredTitle}</h1>`), `${type}: authored heading changed`);
    assert.match(result.html, /<svg\b[^>]*\blang="en"/);
    assert.match(result.html, /aria-label="Focus /);
    assert.match(result.html, /"locale":"en"/);
    assert.match(result.html, />Export diagram</);
  }
});

test('unsupported locale values fail schema validation in every mode', () => {
  for (const locale of ['it', 'zh-HK', 'pt', 'ar-EG']) {
    for (const type of Object.keys(EXAMPLES)) {
      const document = example(type);
      document.meta.locale = locale;
      const result = run(type, document, 'validate');
      assert.notEqual(result.status, 0, `${type}: unsupported locale ${locale} unexpectedly passed`);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.ok, false);
      assert.ok(payload.diagnostics.some((entry) => entry.subject?.path === '/meta/locale'), `${type}: ${locale}`);
    }
  }
});

test('real Chrome keeps zh-CN Finder, Route, Export, and accessibility UI localized in all five modes', {
  skip: chromePath ? false : 'Set MIROFY_CHROME to run the real browser localization regression.',
}, async () => {
  const browser = new ChromeVisualBrowser(chromePath);
  try {
    for (const type of Object.keys(EXAMPLES)) {
      const document = example(type);
      document.meta.locale = 'zh-CN';
      document.meta.title = `浏览器本地化-${type}`;
      const result = run(type, document);
      assert.equal(result.status, 0, `${type}: ${result.stderr || result.stdout}`);

      const sessionId = await loadArtifact(browser, result.output);
      const state = await evaluate(browser, sessionId, `(function () {
        var finderButton = document.getElementById('btn-node-finder');
        var routeButton = document.getElementById('btn-route-probe');
        var exportButton = document.getElementById('btn-export');
        finderButton.click();
        var finder = {
          hidden: document.getElementById('node-finder').hidden,
          title: document.getElementById('node-finder-title').textContent.trim(),
          searchLabel: document.getElementById('node-finder-input').getAttribute('aria-label')
        };
        document.getElementById('node-finder-close').click();
        routeButton.click();
        var route = {
          hidden: document.getElementById('route-probe').hidden,
          title: document.getElementById('route-probe-title').textContent.trim(),
          label: routeButton.getAttribute('aria-label')
        };
        routeButton.click();
        exportButton.click();
        var exportMenu = document.getElementById('export-menu');
        function pseudoContent(selector) {
          var content = getComputedStyle(document.querySelector(selector), '::after').content || '';
          return content.replace(/^["']|["']$/g, '');
        }
        var presetBadges = {};
        ['signal-flow', 'blueprint', 'editorial'].forEach(function (preset) {
          document.documentElement.setAttribute('data-preset', preset);
          presetBadges[preset] = {
            header: pseudoContent('.header-row'),
            plate: pseudoContent('.diagram-container')
          };
        });
        return {
          htmlLang: document.documentElement.lang,
          svgLang: document.querySelector('.diagram-container svg').getAttribute('lang'),
          toolbarLabel: document.querySelector('.diagram-nav').getAttribute('aria-label'),
          finder: finder,
          route: route,
          exportMenuOpen: exportMenu.classList.contains('open'),
          exportLabel: exportButton.getAttribute('aria-label'),
          exportMenuLabel: exportMenu.getAttribute('aria-label'),
          exportMenuText: exportMenu.textContent,
          presetBadges: presetBadges
        };
      })()`);

      assert.equal(state.htmlLang, 'zh-CN', type);
      assert.equal(state.svgLang, 'zh-CN', type);
      assert.equal(state.toolbarLabel, '图表视图控制', type);
      assert.deepEqual(state.finder, {
        hidden: false,
        title: '查找节点',
        searchLabel: '搜索图表节点',
      }, type);
      assert.deepEqual(state.route, {
        hidden: false,
        title: '选择起点节点',
        label: '清除已追踪路径',
      }, type);
      assert.equal(state.exportMenuOpen, true, type);
      assert.equal(state.exportLabel, '导出图表', type);
      assert.equal(state.exportMenuLabel, '导出', type);
      assert.match(state.exportMenuText, /分享卡片/, type);
      assert.deepEqual(state.presetBadges, {
        'signal-flow': { header: '信号流', plate: 'none' },
        blueprint: { header: '蓝图 / 修订 01', plate: '' },
        editorial: { header: '编辑风格 / 现场笔记', plate: 'MIROFY / 图版 04' },
      }, type);

      const shareCardFailure = await evaluate(browser, sessionId, `(async function () {
        var originalGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function () { return null; };
        try {
          await Mirofy.exportMenu.shareCard();
          return { rejected: false, message: '' };
        } catch (error) {
          return { rejected: true, message: String(error && error.message || error) };
        } finally {
          HTMLCanvasElement.prototype.getContext = originalGetContext;
        }
      })()`, true);
      assert.deepEqual(shareCardFailure, {
        rejected: true,
        message: '无法为分享卡片创建二维画布上下文',
      }, type);

      const visual = spawnSync(process.execPath, [cli, 'visual-check', result.output, '--json'], {
        cwd: skillRoot,
        encoding: 'utf8',
        env: { ...process.env, MIROFY_CHROME: chromePath },
      });
      assert.ok([0, 1].includes(visual.status), `${type}: ${visual.stderr || visual.stdout}`);
      const receipt = JSON.parse(visual.stdout);
      assert.equal(receipt.visualReview, 'pending', type);
      assert.equal(receipt.chrome.status, 'available', type);
      assert.equal(receipt.readability.status, 'pass', type);
      assert.equal(receipt.viewerChrome.status, 'pass', type);
      assert.equal(receipt.captures.status, 'pass', type);
      assert.equal(
        receipt.containment.viewports.every((viewport) => viewport.overflowX === false),
        true,
        `${type}: localized Viewer introduced horizontal overflow`,
      );
    }
  } finally {
    await browser.close();
  }
});

test('every Viewer message reference resolves through the shared catalog', () => {
  const template = fs.readFileSync(templatePath, 'utf8');
  const keys = new Set(catalogKeys());
  const references = new Set([
    ...[...template.matchAll(/\{\{i18n:([a-zA-Z0-9_.-]+)\}\}/g)].map((match) => match[1]),
    ...[...template.matchAll(/['"](viewer\.[a-zA-Z0-9_.-]+)['"]/g)].map((match) => match[1]),
  ]);
  const unresolved = [...references].filter((key) => (
    !key.endsWith('.') && !keys.has(key) && !(keys.has(`${key}.one`) && keys.has(`${key}.other`))
  ));
  assert.deepEqual(unresolved, []);
});

test('every supported catalog is complete and preserves interpolation variables', () => {
  const variables = (value) => [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)]
    .map((match) => match[1])
    .sort();
  for (const key of catalogKeys()) {
    const expected = variables(translateMessage('en', key));
    for (const locale of SUPPORTED_LOCALES) {
      const message = translateMessage(locale, key);
      assert.ok(message && message !== 'undefined', `${locale}: ${key}`);
      assert.deepEqual(variables(message), expected, `${locale}: ${key}`);
    }
  }
});

test('runtime labels stay localized after composition', () => {
  assert.equal(translateMessage('zh-CN', 'viewer.kind.backend'), '后端');
  assert.equal(translateMessage('zh-CN', 'viewer.kind.decision'), '决策');
  assert.equal(translateMessage('zh-CN', 'viewer.passport.relationship.connectsFrom'), '连接自');
  assert.equal(translateMessage('zh-CN', 'viewer.nav.level.auto'), '自动');

  const zhHops = translateCount('zh-CN', 'viewer.route.hop', 2);
  assert.equal(
    translateMessage('zh-CN', 'viewer.finder.result.routeTarget', { label: '终点', links: zhHops }),
    '选择终点作为路径终点，2 跳',
  );
  const enHop = translateCount('en', 'viewer.route.overview.hop', 1);
  const enNode = translateCount('en', 'viewer.route.overview.node', 2);
  assert.equal(
    translateMessage('en', 'viewer.route.overview.status', { nodes: enNode, hops: enHop }),
    '2 nodes · 1 directed hop · shortest authored route',
  );

});

test('Share Card and export failures use catalog messages instead of fixed English', () => {
  assert.equal(
    translateCount('zh-CN', 'viewer.export.card.routeSummary', 2, { source: '来源', target: '目标' }),
    '路径：来源 → 目标 · 2 个有向跳转',
  );
  assert.equal(
    translateMessage('zh-CN', 'viewer.export.error.toBlobNull', { label: '分享卡片' }),
    '分享卡片的 canvas.toBlob 未返回数据',
  );

  const template = fs.readFileSync(templatePath, 'utf8');
  for (const hardcoded of [
    "'Route: '",
    "'Share Card variants cannot be combined'",
    "canvas2dOrThrow(canvas, 'Share Card')",
    "'Share Card export could not remove temporary viewer state'",
    "'WebM motion export requires a trace animation and browser MediaRecorder support'",
  ]) {
    assert.ok(!template.includes(hardcoded), hardcoded);
  }
});

// Every locale has to reach a real render, not only the catalog: a locale the
// schema rejects, or one whose <html> carries the wrong lang, is a translation
// nobody can see.
test('every supported locale renders all five modes with its own lang and direction', () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const type of Object.keys(EXAMPLES)) {
      const document = example(type);
      document.meta.locale = locale;
      const result = run(type, document);
      assert.equal(result.status, 0, `${type}/${locale}: ${result.stderr || result.stdout}`);
      const rtl = RTL_LOCALES.includes(locale);
      const htmlTag = /^<!DOCTYPE html>\n(<html\b[^>]*>)/.exec(result.html)[1];
      assert.match(htmlTag, new RegExp(`\\blang="${locale}"`), `${type}/${locale}`);
      assert.equal(/\bdir="rtl"/.test(htmlTag), rtl, `${type}/${locale}: html dir`);
      const svgTag = /<svg\b[^>]*\brole="graphics-document"[^>]*>/.exec(result.html)[0];
      assert.match(svgTag, new RegExp(`\\blang="${locale}"`), `${type}/${locale}: svg lang`);
      // The diagram is data, not text: its left-to-right flow must not mirror.
      if (rtl) assert.match(svgTag, /\bdirection="ltr"/, `${type}/${locale}: svg must stay ltr`);
      assert.match(result.html, new RegExp(`"locale":"${locale}"`));
      assert.ok(result.html.includes(`>${translateMessage(locale, 'viewer.export.diagram')}<`), `${type}/${locale}: export label`);
      assert.doesNotMatch(result.html, /\{\{i18n:/);
    }
  }
});

test('locale direction is rtl only for Arabic', () => {
  assert.deepEqual(RTL_LOCALES, ['ar']);
  for (const locale of SUPPORTED_LOCALES) {
    assert.equal(localeDirection(locale), locale === 'ar' ? 'rtl' : 'ltr', locale);
  }
  assert.equal(localeDirection('xx'), 'ltr');
});

// A locale that is mostly English is a locale in name only. Product names,
// shortcut-only strings and pure placeholders legitimately match the source,
// so the bound is a small share rather than zero.
test('no new locale is an English copy in disguise', () => {
  const keys = catalogKeys();
  for (const locale of SUPPORTED_LOCALES.filter((entry) => entry !== 'en')) {
    const same = keys.filter((key) => translateMessage(locale, key) === translateMessage('en', key));
    assert.ok(same.length <= Math.ceil(keys.length * 0.05), `${locale}: ${same.length} untranslated: ${same.join(', ')}`);
  }
});

// Static half of the RTL contract. The chrome is positioned with logical
// properties, so it mirrors under dir="rtl" with no second stylesheet; panels
// whose side is chosen at runtime from measured geometry keep physical sides,
// because that measurement already accounts for where things actually are.
test('viewer chrome uses logical inline placement so dir="rtl" mirrors it', () => {
  const template = fs.readFileSync(templatePath, 'utf8');
  const rule = (selector) => {
    const at = template.indexOf(`\n    ${selector} {`);
    assert.ok(at >= 0, `missing rule ${selector}`);
    return template.slice(at, template.indexOf('}', at));
  };
  for (const [selector, property] of [
    ['.toolbar', 'inset-inline-end'],
    ['.diagram-nav', 'inset-inline-end'],
    ['.node-finder', 'inset-inline-start'],
    ['.route-probe', 'inset-inline-start'],
    ['.focus-chip', 'inset-inline-start'],
    ['.diagram-guide', 'inset-inline-end'],
    ['.semantic-lens', 'inset-inline-end'],
    ['.overview-map', 'inset-inline-end'],
  ]) {
    const body = rule(selector);
    assert.match(body, new RegExp(`\\b${property}:`), `${selector} should use ${property}`);
    assert.doesNotMatch(body, /(^|[\s;])(left|right):/, `${selector} still uses a physical side`);
  }
  assert.match(template, /\.attribution \{[^}]*inset-inline-start:/);
  assert.match(template, /\.header \{ margin-bottom: 1\.5rem; padding-inline-end: 29\.5rem; \}/);
  // Previous/next arrows point the reading direction, so they flip with it.
  assert.match(template, /html\[dir="rtl"\] #guided-view-prev/);
  assert.match(template, /html\[dir="rtl"\] #route-journey-next/);
});

test('CJK and Arabic chrome text has per-language system font fallbacks', () => {
  const template = fs.readFileSync(templatePath, 'utf8');
  for (const [lang, fonts] of [
    ['ja', ['Hiragino Sans', 'Yu Gothic', 'Noto Sans CJK JP']],
    ['ko', ['Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans CJK KR']],
    ['ar', ['Geeza Pro', 'Segoe UI', 'Noto Sans Arabic']],
    ['zh-TW', ['PingFang TC', 'Microsoft JhengHei', 'Noto Sans CJK TC']],
    ['th', ['Thonburi', 'Leelawadee UI', 'Noto Sans Thai']],
  ]) {
    const at = template.indexOf(`html:lang(${lang}) body {`);
    assert.ok(at >= 0, `no font stack for ${lang}`);
    const body = template.slice(at, template.indexOf('}', at));
    for (const font of fonts) assert.ok(body.includes(font), `${lang}: ${font}`);
    assert.match(body, /monospace;/, `${lang}: stack must end in a generic family`);
  }
  // The export path declares local()-only faces; what must never appear is a
  // font file shipped inside the artifact.
  assert.doesNotMatch(template, /\.woff2?\b|font\/woff|data:font\//, 'fonts must not be bundled');
});

test('real Chrome mirrors the Arabic chrome while the diagram stage stays left-to-right', {
  skip: chromePath ? false : 'Set MIROFY_CHROME to run the real browser RTL regression.',
}, async () => {
  const browser = new ChromeVisualBrowser(chromePath);
  const probe = `(function () {
    var width = window.innerWidth;
    function box(element) { var r = element.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; }
    var stage = document.querySelector('.diagram-container');
    var svg = stage.querySelector(':scope > svg');
    var node = svg.querySelector('g[data-node-id][role="button"]');
    document.getElementById('btn-node-finder').click();
    var finder = box(document.getElementById('node-finder'));
    document.getElementById('node-finder-close').click();
    return {
      width: width,
      htmlDir: document.documentElement.dir,
      chromeDirection: getComputedStyle(document.querySelector('.toolbar')).direction,
      svgDirection: getComputedStyle(svg).direction,
      toolbar: box(document.querySelector('.toolbar')),
      nav: box(document.querySelector('.diagram-nav')),
      finder: finder,
      // Offsets inside the stage, not the viewport: an rtl page may put the
      // page scrollbar on the left, which shifts everything equally and says
      // nothing about whether the diagram mirrored.
      svgInStage: svg.getBoundingClientRect().left - stage.getBoundingClientRect().left,
      // Fractions of the SVG width, so a stage a few pixels narrower (a
      // scrollbar on the other side) does not read as a moved node. Text is
      // what direction would actually move, so a label is measured too.
      nodeInSvg: node ? (node.getBoundingClientRect().left - svg.getBoundingClientRect().left) / svg.getBoundingClientRect().width : null,
      textInSvg: node && node.querySelector('text')
        ? (node.querySelector('text').getBoundingClientRect().left - svg.getBoundingClientRect().left) / svg.getBoundingClientRect().width
        : null
    };
  })()`;
  try {
    const shapes = {};
    for (const locale of ['en', 'ar']) {
      const document = example('architecture');
      document.meta.locale = locale;
      const result = run('architecture', document);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const sessionId = await loadArtifact(browser, result.output);
      shapes[locale] = await evaluate(browser, sessionId, probe);
    }
    const { en, ar } = shapes;
    assert.equal(en.htmlDir, '');
    assert.equal(ar.htmlDir, 'rtl');
    assert.equal(ar.chromeDirection, 'rtl');
    assert.equal(ar.svgDirection, 'ltr');
    const middle = (box) => box.left + box.width / 2;
    // Chrome swaps sides.
    assert.ok(middle(en.toolbar) > en.width / 2 && middle(ar.toolbar) < ar.width / 2, 'toolbar did not mirror');
    assert.ok(middle(en.nav) > en.width / 2 && middle(ar.nav) < ar.width / 2, 'navigation dock did not mirror');
    assert.ok(middle(en.finder) < en.width / 2 && middle(ar.finder) > ar.width / 2, 'node finder did not mirror');
    // The stage does not: the SVG and a node inside it keep their place.
    assert.ok(Math.abs(en.svgInStage - ar.svgInStage) < 1, `svg moved in the stage: ${en.svgInStage} vs ${ar.svgInStage}`);
    assert.ok(en.nodeInSvg !== null && ar.nodeInSvg !== null, 'no focusable node found in the architecture example');
    assert.ok(Math.abs(en.nodeInSvg - ar.nodeInSvg) < 0.002, `diagram node moved: ${en.nodeInSvg} vs ${ar.nodeInSvg}`);
    assert.ok(en.textInSvg !== null, 'the probed node has no label');
    assert.ok(Math.abs(en.textInSvg - ar.textInSvg) < 0.002, `diagram label moved: ${en.textInSvg} vs ${ar.textInSvg}`);
  } finally {
    await browser.close();
  }
});

// The Viewer concatenates some messages against each other ("Story beat 1 of
// 3: Gateway. " + the beat sentence; "Semantic camera active · " + a hint), so
// edge whitespace is part of the message. CJK sentences end in a full-width
// stop that needs no following space, which is the one allowed difference.
test('every translation keeps the edge whitespace of its English source', () => {
  const lead = (value) => /^\s*/.exec(value)[0];
  const trail = (value) => /\s*$/.exec(value)[0];
  for (const key of catalogKeys()) {
    const english = translateMessage('en', key);
    for (const locale of SUPPORTED_LOCALES) {
      const message = translateMessage(locale, key);
      assert.equal(lead(message), lead(english), `${locale}: ${key} leading whitespace`);
      const cjkStop = /[。：，]$/.test(message);
      if (!cjkStop) assert.equal(trail(message), trail(english), `${locale}: ${key} trailing whitespace`);
    }
  }
});

// WCAG 2.5.3, label in name: a control whose visible text differs from its
// accessible name must have a name that contains that text, or a speech user
// who says what they see cannot activate it. Pairs come from the template
// itself, plus the ones the runtime sets in script.
test('accessible names contain the visible label in every locale', () => {
  const template = fs.readFileSync(templatePath, 'utf8');
  const pairs = new Map([...template.matchAll(
    /aria-label="\{\{i18n:([a-zA-Z0-9_.-]+)\}\}"[^>]*>\{\{i18n:([a-zA-Z0-9_.-]+)\}\}</g,
  )].map((match) => [match[1], match[2]]));
  for (const [name, label] of [
    ['viewer.passport.copy.focus', 'viewer.passport.copy'],
    ['viewer.passport.copyPinned', 'viewer.passport.copyRelation'],
    ['viewer.passport.copySource', 'viewer.passport.copyNode'],
    ['viewer.route.copy.aria', 'viewer.route.copy'],
    ['viewer.route.start.find.aria', 'viewer.route.start.find'],
    ['viewer.route.destination.find.aria', 'viewer.route.destination.find'],
    ['viewer.lens.copy', 'viewer.common.copyLink'],
    ['viewer.radar.openFull', 'viewer.radar.open'],
  ]) pairs.set(name, label);
  assert.ok(pairs.size >= 9, `only ${pairs.size} label/name pairs found`);
  const normal = (value) => value.replace(/[\u2068\u2069]/g, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  for (const locale of SUPPORTED_LOCALES) {
    for (const [name, label] of pairs) {
      const accessible = normal(translateMessage(locale, name));
      const visible = normal(translateMessage(locale, label));
      assert.ok(accessible.includes(visible), `${locale}: "${accessible}" (${name}) does not contain "${visible}" (${label})`);
    }
  }
  // The MAP button's name changes at runtime; each name keeps the MAP label.
  const radarNames = [...template.matchAll(/trigger\.setAttribute\('aria-label', ([^;]+)\);/g)]
    .map((match) => match[1])
    .filter((expression) => /viewer\.(radar|nav\.radar)\./.test(expression));
  assert.ok(radarNames.length >= 3);
  for (const expression of radarNames) assert.match(expression, /^viewerText\('viewer\.nav\.radar\.short'\) \+ ': ' \+ /);
});

// In right-to-left text a neutral arrow between two Latin names joins them
// into one left-to-right run and reverses its meaning. Arabic isolates every
// label beside an arrow and points the arrow the reading way.
test('Arabic arrows point the reading direction across isolated labels', () => {
  let checked = 0;
  for (const key of catalogKeys()) {
    const message = translateMessage('ar', key);
    if (!/[→←⇄]/.test(message) || !/\{/.test(message)) continue;
    checked += 1;
    assert.doesNotMatch(message, /→/, `ar: ${key} uses a left-to-right arrow`);
    for (const match of message.matchAll(/(.)\{([a-zA-Z0-9_]+)\}(.)/g)) {
      if (!/[a-z]/.test(match[2]) || ['index', 'total', 'count', 'forward', 'reverse'].includes(match[2])) continue;
      assert.equal(match[1], '\u2068', `ar: ${key} {${match[2]}} is not isolated`);
      assert.equal(match[3], '\u2069', `ar: ${key} {${match[2]}} is not closed`);
    }
  }
  assert.ok(checked >= 10, `only ${checked} Arabic arrow messages checked`);
});

test('real Chrome scrolls and steps the Arabic viewer in reading order at a narrow width', {
  skip: chromePath ? false : 'Set MIROFY_CHROME to run the real browser RTL regression.',
}, async () => {
  const browser = new ChromeVisualBrowser(chromePath);
  try {
    const states = {};
    for (const locale of ['en', 'ar']) {
      const document = example('architecture');
      document.meta.locale = locale;
      const result = run('architecture', document);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const sessionId = await browser.sessionPromise;
      await browser.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
      }, sessionId);
      const loaded = browser.cdp.waitFor('Page.loadEventFired', sessionId);
      await browser.cdp.send('Page.navigate', { url: pathToFileURL(result.output).href }, sessionId);
      await loaded;
      states[locale] = await evaluate(browser, sessionId, `(async function () {
        function frames(n) { return new Promise(function (resolve) {
          (function step(left) { if (!left) return resolve(); requestAnimationFrame(function () { step(left - 1); }); })(n);
        }); }
        var stage = document.querySelector('.diagram-container');
        // The stage scrolls smoothly; wait until it stops moving.
        async function settled() {
          var last = NaN; var still = 0;
          for (var i = 0; i < 180 && still < 6; i += 1) {
            await frames(1);
            if (stage.scrollLeft === last) still += 1; else { still = 0; last = stage.scrollLeft; }
          }
        }
        await frames(4);
        await settled();
        var range = stage.scrollWidth - stage.clientWidth;
        function physical() { return getComputedStyle(stage).direction === 'rtl' ? stage.scrollLeft + range : stage.scrollLeft; }
        var opened = physical();
        var nodes = Array.prototype.slice.call(document.querySelectorAll('svg g[data-node-id][role="button"]'));
        var svgLeft = stage.querySelector(':scope > svg').getBoundingClientRect().left;
        nodes.sort(function (a, b) { return b.getBoundingClientRect().left - a.getBoundingClientRect().left; });
        var far = nodes[0].getAttribute('data-node-id');
        Mirofy.view.reveal([far], { instant: true });
        await settled();
        var revealed = physical();
        var farBox = nodes[0].getBoundingClientRect();
        var stageBox = stage.getBoundingClientRect();
        var chapters = Array.prototype.slice.call(document.querySelectorAll('#guided-view-chapters [data-guided-view-id]'));
        var strip = document.getElementById('guided-view-chapters');
        var stepped = null;
        var stripMoved = null;
        if (chapters.length > 1) {
          chapters[0].focus();
          var forward = getComputedStyle(strip).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
          chapters[0].dispatchEvent(new KeyboardEvent('keydown', { key: forward, bubbles: true }));
          stepped = chapters.indexOf(document.activeElement);
          var before = strip.scrollLeft;
          chapters[chapters.length - 1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
          await frames(4);
          stripMoved = strip.scrollWidth > strip.clientWidth ? strip.scrollLeft !== before : null;
        }
        return {
          range: range, opened: opened, revealed: revealed, svgLeft: svgLeft,
          farVisible: farBox.left >= stageBox.left - 1 && farBox.right <= stageBox.right + 1,
          stepped: stepped, stripMoved: stripMoved, chapters: chapters.length
        };
      })()`, true);
    }
    const { en, ar } = states;
    assert.ok(ar.range > 0, 'the narrow Arabic stage does not scroll, so this test proves nothing');
    // The stage opens at the diagram's left edge in both directions.
    assert.ok(Math.abs(ar.opened) < 1 && Math.abs(en.opened) < 1, `opened at ${en.opened} / ${ar.opened}`);
    // Revealing the rightmost node scrolls to it rather than clamping at the start.
    assert.ok(ar.revealed > 1, `Arabic reveal did not scroll (physical ${ar.revealed})`);
    assert.ok(Math.abs(ar.revealed - en.revealed) < 2, `reveal differs: ${en.revealed} vs ${ar.revealed}`);
    assert.equal(ar.farVisible, true, 'the revealed node is not inside the stage');
    // The chapter list's next item is the one in reading order.
    assert.ok(ar.chapters > 1, 'the example has no chapter list to step through');
    assert.equal(en.stepped, 1);
    assert.equal(ar.stepped, 1);
    if (ar.stripMoved !== null) assert.equal(ar.stripMoved, true, 'the Arabic chapter strip did not scroll to the last chapter');
  } finally {
    await browser.close();
  }
});
