// Re-render every bundled example from its JSON IR. Installed skills keep HTML
// beside the JSON examples; the development script passes the golden directory.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DIAGRAM_TYPE_DESCRIPTORS } from '../renderers/shared/diagram-types.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '..');
const outputRoot = path.resolve(process.argv[2] || path.join(skillRoot, 'examples'));

// Two of the original examples were published under names that predate the
// `<type>-<example>.html` rule; installed skills and docs link to them, so they
// keep those names. Every other registered type follows the rule.
const LEGACY_OUTPUT = new Map([
  ['agent-tool-call.workflow.json', 'workflow-agent-tool-call-rendered.html'],
  ['web-app.architecture.json', 'web-app-rendered.html'],
]);

for (const entry of DIAGRAM_TYPE_DESCRIPTORS) {
  const output = LEGACY_OUTPUT.get(entry.example)
    ?? `${entry.id}-${entry.example.slice(0, -`.${entry.id}.json`.length)}.html`;
  execFileSync(process.execPath, [
    path.join(skillRoot, entry.renderer),
    path.join(skillRoot, 'examples', entry.example),
    path.join(outputRoot, output),
  ], { stdio: 'inherit' });
}
