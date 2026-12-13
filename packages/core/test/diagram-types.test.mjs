// The diagram-type registry is the one place a type is declared. Every other
// list -- the CLI's accepted types, the library's DIAGRAM_TYPES, the golden
// matrix, the validator generator -- is read from it. So this file is what a
// new type leans on: register it, and these assertions say which of its own
// files are still missing, instead of a renderer failing three commands later.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as validators from '../renderers/shared/generated-validators.mjs';
import {
  DIAGRAM_TYPES,
  DIAGRAM_TYPE_DESCRIPTORS,
  MERMAID_GRAMMARS,
  diagramType,
  isDiagramType,
} from '../renderers/shared/diagram-types.mjs';
import { DIAGRAM_TYPES as API_TYPES } from '../api.mjs';

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(coreRoot, rel), 'utf8'));

test('registry: ids are unique, ordered, frozen, and match the descriptors', () => {
  assert.ok(DIAGRAM_TYPES.length > 0);
  assert.equal(new Set(DIAGRAM_TYPES).size, DIAGRAM_TYPES.length, 'a type is registered twice');
  assert.deepEqual([...DIAGRAM_TYPES], DIAGRAM_TYPE_DESCRIPTORS.map((entry) => entry.id));
  assert.ok(Object.isFrozen(DIAGRAM_TYPES));
  assert.ok(Object.isFrozen(DIAGRAM_TYPE_DESCRIPTORS));
  for (const entry of DIAGRAM_TYPE_DESCRIPTORS) {
    assert.ok(Object.isFrozen(entry), `${entry.id} descriptor is mutable`);
    assert.match(entry.id, /^[a-z][a-z0-9]*$/, `${entry.id} is not a usable file-name stem`);
    assert.equal(diagramType(entry.id), entry);
    assert.equal(isDiagramType(entry.id), true);
  }
  assert.equal(diagramType('pie-chart'), undefined);
  assert.equal(isDiagramType('pie-chart'), false);
  // Object.prototype keys must not read as registered types.
  assert.equal(isDiagramType('toString'), false);
});

test('registry: the library publishes the registry, not a copy of it', () => {
  assert.equal(API_TYPES, DIAGRAM_TYPES);
});

for (const entry of DIAGRAM_TYPE_DESCRIPTORS) {
  test(`registry: ${entry.id} has a schema that names it and declares its collections`, () => {
    assert.equal(entry.schema, `schemas/${entry.id}.schema.json`);
    assert.ok(fs.existsSync(path.join(coreRoot, entry.schema)), `${entry.schema} is missing`);
    const schema = readJson(entry.schema);
    assert.ok(schema.$id.endsWith(`/${entry.id}.schema.json`), `${entry.schema} has $id ${schema.$id}`);
    assert.deepEqual(schema.properties?.diagram_type, { const: entry.id });
    assert.ok(schema.properties?.[entry.nodes], `${entry.schema} has no "${entry.nodes}" collection`);
    assert.ok(schema.properties?.[entry.relationships],
      `${entry.schema} has no "${entry.relationships}" collection`);
  });

  test(`registry: ${entry.id} has a generated standalone validator`, () => {
    // `npm run generate:validators` builds one per registered type; a type
    // registered without regenerating has none, and every render would refuse.
    assert.equal(typeof validators[entry.id], 'function', `generated-validators.mjs exports no ${entry.id}`);
  });

  test(`registry: ${entry.id} has a renderer that writes its own type`, () => {
    // Renderers are CLI scripts, not importable modules: importing one runs
    // it against process.argv. Their contract with the shared tail is the
    // writeDiagram call, which refuses any type the registry does not hold,
    // so that is the function each renderer is required to reach.
    assert.equal(entry.renderer, `renderers/${entry.id}/render-${entry.id}.mjs`);
    const file = path.join(coreRoot, entry.renderer);
    assert.ok(fs.existsSync(file), `${entry.renderer} is missing`);
    const source = fs.readFileSync(file, 'utf8');
    assert.match(source, /import\s*\{[^}]*\bwriteDiagram\b[^}]*\}\s*from\s*'\.\.\/shared\/cli\.mjs'/,
      `${entry.renderer} does not import writeDiagram from the shared CLI tail`);
    assert.match(source, new RegExp(`writeDiagram\\(\\{[\\s\\S]*?diagramType:\\s*'${entry.id}'`),
      `${entry.renderer} never calls writeDiagram with diagramType '${entry.id}'`);
  });

  test(`registry: ${entry.id} has an example that validates and renders`, () => {
    const rel = `examples/${entry.example}`;
    assert.ok(entry.example.endsWith(`.${entry.id}.json`), `${entry.example} does not end in .${entry.id}.json`);
    assert.ok(fs.existsSync(path.join(coreRoot, rel)), `${rel} is missing`);
    const document = readJson(rel);
    assert.equal(document.diagram_type, entry.id);
    assert.equal(validators[entry.id](document), true,
      `${rel} fails its schema: ${JSON.stringify(validators[entry.id].errors)}`);
    assert.ok(Array.isArray(document[entry.nodes]) && document[entry.nodes].length > 0,
      `${rel} has no ${entry.nodes}`);

    const out = fs.mkdtempSync(path.join(os.tmpdir(), `mirofy-registry-${entry.id}-`));
    try {
      const html = path.join(out, `${entry.id}.html`);
      const result = spawnSync(process.execPath, [path.join(coreRoot, entry.renderer), path.join(coreRoot, rel), html],
        { encoding: 'utf8' });
      assert.equal(result.status, 0, `${entry.renderer} failed on ${rel}:\n${result.stderr}`);
      const written = fs.readFileSync(html, 'utf8');
      assert.match(written, /<svg\b/, `${entry.renderer} wrote no SVG`);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  test(`registry: ${entry.id} declares how it exports and whether it carries evidence`, () => {
    assert.ok(MERMAID_GRAMMARS.includes(entry.mermaid),
      `${entry.id} names unknown Mermaid grammar ${JSON.stringify(entry.mermaid)}`);
    assert.equal(typeof entry.evidence, 'boolean', `${entry.id} must say whether it carries repository evidence`);
  });
}
