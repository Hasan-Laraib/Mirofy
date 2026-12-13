// Every exporter must account for every kind of element a document holds.
//
// An exporter either carries a kind (the type's nodes and relationships, which
// every target draws) or names it in `dropped`. draw.io and Excalidraw once
// dropped cards, lanes, phases, stages, segments and activations without a
// word while Mermaid and the deck reported them; this walks every example and
// every exporter so a kind added later cannot go quiet the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPORTERS } from '../../export/src/index.mjs';
import { diagramType as describeType } from '../../core/renderers/shared/diagram-types.mjs';

const EXAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../core/examples');

// How `dropped` names each kind that is not one of the type's own nodes or
// relationships. A kind missing from this table fails the test, on purpose.
const NAMED = {
  lanes: /\blane/, stages: /\bstage/, phases: /\bphase/, groups: /\bgroup/,
  segments: /\bsegment/, activations: /\bactivation/, cards: /\bcard/,
  boundaries: /\bboundar/, services: /\bservice/, mainPath: /\bmain path/,
};

for (const file of fs.readdirSync(EXAMPLES).filter((name) => name.endsWith('.json')).sort()) {
  const document = JSON.parse(fs.readFileSync(path.join(EXAMPLES, file), 'utf8'));
  const type = document.diagram_type;
  const entry = describeType(type);
  const carried = new Set([entry.nodes, entry.relationships]);
  if (type === 'timeline') carried.add('spans');
  const kinds = Object.keys(document).filter((key) => key !== 'meta' && Array.isArray(document[key]) && document[key].length);
  for (const [format, exporter] of Object.entries(EXPORTERS)) {
    test(`[6.25] ${format} accounts for every element kind in ${file}`, async () => {
      const { dropped } = await exporter(document, type);
      for (const kind of kinds.filter((k) => !carried.has(k))) {
        assert.ok(NAMED[kind], `${file} holds ${kind}, which this test has no name for`);
        assert.ok(dropped.some((line) => NAMED[kind].test(line)),
          `${format} drops ${kind} from ${file} without saying so: ${JSON.stringify(dropped)}`);
      }
    });
  }
}

// No class example carries cards, but the schema allows them; the class path
// of each exporter returns early, so it is checked on its own.
test('[6.25] every exporter names cards it drops from a class diagram', async () => {
  const document = JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'payments-domain.class.json'), 'utf8'));
  document.cards = [{ id: 'note', title: 'Note', body: 'x' }];
  for (const [format, exporter] of Object.entries(EXPORTERS)) {
    const { dropped } = await exporter(document, 'class');
    assert.ok(dropped.some((line) => /\bcard/.test(line)), `${format}: ${JSON.stringify(dropped)}`);
  }
});
