import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DIAGRAM_TYPE_DESCRIPTORS } from '../../core/renderers/shared/diagram-types.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../../..');
export const coreRoot = path.join(repoRoot, 'packages/core');
export const fixturesRoot = path.join(repoRoot, 'fixtures/sources');

// One golden/gallery/smoke mode per registered type, rendered from the
// fixtures/sources/ copy of that type's reference example. Derived rather than
// listed so a registered type cannot be left out of the golden matrix.
export const MODES = DIAGRAM_TYPE_DESCRIPTORS.map((entry) => ({ mode: entry.id, fixture: entry.example }));

export function renderFixture(mode, fixture, outPath) {
  const input = path.isAbsolute(fixture) ? fixture : path.join(fixturesRoot, fixture);
  execFileSync(process.execPath, [
    path.join(coreRoot, `renderers/${mode}/render-${mode}.mjs`),
    input,
    outPath,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
}

export function canonicalise(html) {
  return html.replace(/\r\n?/g, '\n');
}
