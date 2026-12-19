import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const template = fs.readFileSync(path.resolve(__dirname, '../assets/template.html'), 'utf8');

// The toolbar used to be four or five independent floating pills, and this
// test forbade separators between them. That decision was reversed on purpose
// in the chrome design pass: the controls now sit in ONE grouped bar, with
// hairline separators between appearance, playback and output. Each control is
// still its own button with its own state; what changed is the surface.
const rule = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = template.match(new RegExp(`\\n    ${escaped} \\{([^}]*)\\}`));
  assert.ok(match, `no top-level rule for ${selector}`);
  return match[1];
};

test('toolbar is one grouped bar with separated groups and explicit open states', () => {
  const bar = rule('.toolbar');
  assert.match(bar, /position: fixed;/);
  assert.match(bar, /padding: 0\.25rem;/);
  assert.match(bar, /border: 1px solid /);
  assert.match(bar, /background: var\(--toolbar-bg\);/);
  assert.doesNotMatch(bar, /background: transparent;/);
  const button = rule('.toolbar button');
  assert.match(button, /background: transparent;/);
  assert.match(button, /box-shadow: none;/);
  assert.match(button, /min-height: 2\.75rem;/);
  // Exactly two separators: after the appearance group, before output.
  assert.match(template, /\.toolbar > \.preset-wrap::after,\s*\.toolbar > \.export-wrap::before \{[^}]*width: 1px;[^}]*content: "";/);
  assert.match(rule('.toolbar #btn-export'), /background: var\(--text\);[\s\S]*color: var\(--bg\);/);
  // One definition: the design layer must not restate the bar or its buttons.
  const design = template.slice(template.indexOf('DESIGN LAYER'));
  assert.doesNotMatch(design, /\n      \.toolbar \{/);
  assert.doesNotMatch(design, /\n      \.toolbar button \{/);
  assert.match(template, /button\[aria-expanded="true"\]/);
  assert.match(template, /<span id="theme-icon" class="toolbar-icon"/);
  assert.match(template, /<span id="present-icon" class="toolbar-icon"/);
  assert.doesNotMatch(template.match(/<div class="toolbar"[\s\S]*?<div class="container">/)?.[0] || '', /<svg\b/);
  assert.doesNotMatch(template, /icon\.textContent =/);
});

test('export menu has grouped, single-column rows and a zoom-safe width', () => {
  const sectionCss = template.match(/\.export-menu-section \{[\s\S]*?\}/)?.[0] || '';
  assert.match(template, /class="export-menu-section" role="group" aria-label="\{\{i18n:viewer\.export\.share\}\}"/);
  assert.match(template, /class="export-menu-section" role="group" aria-label="\{\{i18n:viewer\.export\.longImage\.group\}\}"/);
  assert.match(template, /class="export-menu-section" role="group" aria-label="\{\{i18n:viewer\.export\.vectorMotion\}\}"/);
  assert.match(template, /class="export-menu-header" role="presentation"/);
  assert.match(template, /\.toolbar \.export-menu \{[\s\S]*?width: 19rem;[\s\S]*?max-width: calc\(100vw - 2rem\);/);
  assert.match(template, /\.export-menu-section \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/);
  assert.doesNotMatch(sectionCss, /repeat\(2/);
  assert.match(template, /\.toolbar \.export-menu button \{[\s\S]*?grid-template-columns: 1\.15rem minmax\(0, 1fr\);[\s\S]*?white-space: nowrap;/);
  assert.match(template, /\.export-item-copy strong,[\s\S]*?\.export-item-copy small \{ display: block; \}/);
});

test('mobile menus share one viewport-safe placement and disabled exports remain explicit', () => {
  assert.match(template, /@media \(max-width: 720px\)[\s\S]*?\.toolbar \.preset-menu,[\s\S]*?\.toolbar \.export-menu \{[\s\S]*?position: fixed;/);
  assert.match(template, /\.toolbar \.export-menu button:disabled \{[\s\S]*?cursor: not-allowed;/);
  assert.doesNotMatch(template, /it\.style\.opacity = '0\.5'/);
});

test('diagram view dock stays compact on desktop and touch-safe on narrow screens', () => {
  const dock = rule('.diagram-nav');
  assert.match(dock, /padding: 0\.1875rem;/);
  assert.match(dock, /border-radius: 0\.625rem;/);
  const dockButton = rule('.diagram-nav button');
  assert.match(dockButton, /min-width: 2rem;[\s\S]*?height: 2rem;/);
  // 11px floor for the dock's words and its zoom read-out.
  assert.match(dockButton, /font-size: 0\.6875rem;/);
  assert.match(rule('.diagram-nav-detail'), /font-size: 0\.6875rem;/);
  assert.match(rule('.diagram-nav-percent'), /font-size: 0\.6875rem;/);
  const design = template.slice(template.indexOf('DESIGN LAYER'));
  assert.doesNotMatch(design, /\n      \.diagram-nav \{/);
  assert.doesNotMatch(design, /\n      \.diagram-nav button \{/);
  assert.match(template, /@media \(max-width: 720px\)[\s\S]*?\.diagram-nav button \{[\s\S]*?min-width: 2\.75rem;[\s\S]*?height: 2\.75rem;/);
  assert.match(template, /class="diagram-nav-icon find"/);
  assert.match(template, /class="diagram-nav-icon guide"/);
  assert.match(template, /class="diagram-nav-icon minus"/);
  assert.match(template, /class="diagram-nav-icon plus"/);
});

test('diagram view reset separates semantic detail from zoom percentage', () => {
  assert.match(template, /data-view="reset"[\s\S]*?data-view-detail hidden>\{\{i18n:viewer\.nav\.read\}\}<[\s\S]*?data-view-percent>100%</);
  assert.match(template, /var resolvedLevel = semantic \? viewerText\('viewer\.nav\.level\.auto'\) : levelLabel;/);
  assert.match(template, /var showDetailLevel = semantic \|\| detail !== 'read';/);
  assert.match(template, /resetDetailLabel\.hidden = !showDetailLevel/);
  assert.match(template, /resetPercentLabel\.textContent = percent/);
  assert.match(template, /resetBtn\.toggleAttribute\('data-detail-visible', showDetailLevel\)/);
});
