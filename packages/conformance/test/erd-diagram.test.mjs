// Row 1.22. The entity-relationship diagram, the sixth type.
//
// An ERD is only worth drawing if a reader can trust which column joins: a
// line that ends somewhere on a table says "these are related", a line that
// ends on `orders.customer_id` says how. So the row's core test does not stop
// at "it rendered". It reads the SVG back and checks that every crow's-foot
// glyph sits on the edge of the very row the foreign key is declared on, on
// the side the route leaves from, with the notation the cardinality and the
// key's nullability imply.
//
// The rest pins the parts that fail quietly when they fail: a key that points
// at a table or column nobody declared must be an error with a code (never a
// line silently left out); one table and no relationships must still render;
// the layout must be the same bytes twice; and the Mermaid export must be the
// erDiagram grammar, since the importer cannot read it back yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { coreRoot } from '../src/render.mjs';
import { layoutErd, erdModel, ERD_METRICS } from '../../core/renderers/shared/erd-layout.mjs';
import { toMermaid } from '../../export/src/mermaid.mjs';
import { toDrawio, toExcalidraw } from '../../export/src/drawio.mjs';
import { toPptx } from '../../export/src/pptx.mjs';

const renderer = path.join(coreRoot, 'renderers/erd/render-erd.mjs');
const examples = ['saas-billing.erd.json', 'ecommerce.erd.json'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-erd-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const example = (name) => JSON.parse(fs.readFileSync(path.join(coreRoot, 'examples', name), 'utf8'));

function render(document, name) {
  const input = path.join(tmp, `${name}.json`);
  const output = path.join(tmp, `${name}.html`);
  const copy = { ...document, meta: { ...document.meta } };
  delete copy.meta.output;
  fs.writeFileSync(input, JSON.stringify(copy));
  const result = spawnSync(process.execPath, [renderer, input, output], {
    encoding: 'utf8',
    env: { ...process.env, MIROFY_DIAGNOSTIC_FORMAT: 'json' },
  });
  return { ...result, html: result.status === 0 ? fs.readFileSync(output, 'utf8') : '' };
}

function diagnosticsOf(result) {
  const line = result.stderr.trim().split('\n').reverse().find((entry) => entry.startsWith('{'));
  return line ? JSON.parse(line).diagnostics : [];
}

/** The rect of each entity card, read from the SVG. */
function cardRects(html) {
  const rects = new Map();
  const re = /<g id="node-([^"]+)"[\s\S]*?<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g;
  for (const match of html.matchAll(re)) {
    rects.set(match[1], { x: Number(match[2]), y: Number(match[3]), width: Number(match[4]), height: Number(match[5]) });
  }
  return rects;
}

/** Every cardinality group: its ends, its rows, and the glyph strokes it drew. */
function cardinalityGroups(html) {
  const re = /<g data-edge-from="([^"]+)" data-edge-to="([^"]+)"[^>]*?data-erd-from-end="([^"]+)" data-erd-to-end="([^"]+)"([^>]*)>([\s\S]*?)<\/g>/g;
  return [...html.matchAll(re)].map((match) => ({
    from: match[1],
    to: match[2],
    fromEnd: match[3],
    toEnd: match[4],
    fromRow: /data-erd-from-row="(\d+)"/.exec(match[5])?.[1],
    toRow: /data-erd-to-row="(\d+)"/.exec(match[5])?.[1],
    body: match[6],
  }));
}

test('[1.22] ERD renders entities, columns and crow\'s-foot cardinality', () => {
  for (const name of examples) {
    const document = example(name);
    const result = render(document, name);
    assert.equal(result.status, 0, `${name} failed:\n${result.stderr}`);
    const { html } = result;
    const rects = cardRects(html);

    // Every entity is a card, and every column a row inside it, in order.
    for (const entity of document.entities) {
      const rect = rects.get(entity.id);
      assert.ok(rect, `${name}: no card for ${entity.id}`);
      assert.equal(rect.height, ERD_METRICS.headerH + entity.columns.length * ERD_METRICS.rowH + ERD_METRICS.bodyPadBottom,
        `${name}: ${entity.id} is not one row per column`);
      const card = html.slice(html.indexOf(`<g id="node-${entity.id}"`));
      const body = card.slice(0, card.indexOf('\n        </g>'));
      for (const [row, column] of entity.columns.entries()) {
        assert.match(body, new RegExp(`data-erd-column="${column.name}" data-erd-row="${row}"`),
          `${name}: ${entity.id}.${column.name} is not row ${row}`);
      }
      assert.equal((body.match(/>PK</g) ?? []).length, entity.columns.filter((c) => c.pk).length, `${name}: ${entity.id} PK badges`);
      assert.equal((body.match(/>FK</g) ?? []).length, entity.columns.filter((c) => c.fk).length, `${name}: ${entity.id} FK badges`);
    }

    // Every relationship drew both ends of its notation, at the rows it joins.
    const groups = cardinalityGroups(html);
    assert.equal(groups.length, document.relationships.length, `${name}: a relationship drew no cardinality`);
    const { model, cards, routes } = layoutErd(document);
    for (const [index, group] of groups.entries()) {
      const r = model.relationships[index];
      const rel = document.relationships[index];
      assert.equal(group.from, rel.from);
      assert.equal(group.to, rel.to);

      // The FK row, where there is one: on the referencing table, the row that
      // declares the key; on the referenced table, the row the key names.
      for (const [end, rowAttr] of [['from', group.fromRow], ['to', group.toRow]]) {
        const entity = document.entities.find((e) => e.id === rel[end]);
        const row = end === 'from' ? r.fromRow : r.toRow;
        if (row < 0) {
          assert.equal(rowAttr, undefined, `${name}: ${rel.id} ${end} names a row it does not join`);
          continue;
        }
        assert.equal(Number(rowAttr), row);
        const other = rel[end === 'from' ? 'to' : 'from'];
        const column = entity.columns[row];
        const otherEntity = document.entities.find((e) => e.id === other);
        const joins = column.fk?.entity === other
          || otherEntity.columns.some((c) => c.fk?.entity === entity.id && c.fk.column === column.name);
        assert.ok(joins, `${name}: ${rel.id} ${end} end sits on ${entity.id}.${column.name}, which is not a join column`);
      }

      // The glyph strokes start on the card's edge, at that row's height.
      const route = routes.get(index).points;
      /** @type {Array<[string, number[], string]>} */
      const routeEnds = [['from', route[0], routes.get(index).fromSide], ['to', route.at(-1), routes.get(index).toSide]];
      for (const [end, point, side] of routeEnds) {
        const card = cards.get(rel[end]);
        const edgeX = side === 'right' ? card.x + card.width : card.x;
        assert.equal(point[0], edgeX, `${name}: ${rel.id} ${end} does not meet the card edge`);
        const row = end === 'from' ? r.fromRow : r.toRow;
        const top = row >= 0 ? card.y + ERD_METRICS.headerH + row * ERD_METRICS.rowH : card.y;
        const bottom = row >= 0 ? top + ERD_METRICS.rowH : card.y + ERD_METRICS.headerH;
        assert.ok(point[1] > top && point[1] < bottom, `${name}: ${rel.id} ${end} attaches outside its row (${point[1]} not in ${top}..${bottom})`);
        assert.ok(group.body.includes(`M ${edgeX} `) || group.body.includes(`M ${edgeX + (side === 'right' ? 7 : -7)} `),
          `${name}: ${rel.id} ${end} glyph is not drawn at the card edge`);
      }

      // Notation: the many end is a crow's foot with a ring, the one end bars.
      const expected = {
        '1:N': ['one|zero-or-one', 'zero-or-many'],
        'N:1': ['zero-or-many', 'one|zero-or-one'],
        'N:M': ['zero-or-many', 'zero-or-many'],
        '1:1': ['one|zero-or-one', 'one|zero-or-one'],
      }[rel.cardinality];
      assert.match(group.fromEnd, new RegExp(`^(${expected[0]})$`), `${name}: ${rel.id} from end`);
      assert.match(group.toEnd, new RegExp(`^(${expected[1]})$`), `${name}: ${rel.id} to end`);
    }
    // A crow's foot is drawn for every many end, a ring for every optional end.
    const many = groups.flatMap((g) => [g.fromEnd, g.toEnd]).filter((end) => end === 'zero-or-many').length;
    const rings = groups.flatMap((g) => [g.fromEnd, g.toEnd]).filter((end) => end !== 'one').length;
    const body = groups.map((g) => g.body).join('');
    assert.equal((body.match(/<path d="M [\d.]+ [\d.]+ L [\d.]+ [\d.]+ L /g) ?? []).length, many, `${name}: crow's-foot count`);
    assert.equal((body.match(/r="3.6" class="c-mask"/g) ?? []).length, rings, `${name}: optionality ring count`);
  }
});

test('ERD: a nullable foreign key makes the referenced end zero-or-one', () => {
  const { relationships } = erdModel(example('ecommerce.erd.json'));
  const byId = new Map(relationships.map((r) => [r.rel.id, r]));
  assert.equal(byId.get('address-orders').fromEnd, 'zero-or-one');
  assert.equal(byId.get('customer-orders').fromEnd, 'one');
  assert.equal(byId.get('customer-orders').toEnd, 'zero-or-many');
  // 1:1: the key holder is the optional side.
  assert.equal(byId.get('product-inventory').fromEnd, 'one');
  assert.equal(byId.get('product-inventory').toEnd, 'zero-or-one');
  // No key at all (N:M through nothing declared): both ends many, header to header.
  assert.equal(byId.get('product-tags').fromRow, -1);
  assert.equal(byId.get('product-tags').toEnd, 'zero-or-many');
  // A self reference: the one end on the referenced row, the many end on the key.
  const refers = byId.get('customer-referrals');
  assert.equal(refers.fromRow, 0);
  assert.equal(refers.toRow, 3);
});

test('ERD: a foreign key or relationship naming something undeclared is a coded error, not a dropped line', () => {
  const document = example('saas-billing.erd.json');
  document.entities[2].columns[1].fk = { entity: 'tenants', column: 'id' };
  document.entities[3].columns[1].fk = { entity: 'subscriptions', column: 'sub_id' };
  document.relationships.push({ id: 'ghost', from: 'accounts', to: 'ledgers', cardinality: '1:N' });
  const result = render(document, 'broken');
  assert.notEqual(result.status, 0, 'a broken reference rendered');
  const codes = diagnosticsOf(result).map((d) => d.code).sort();
  assert.deepEqual(codes, ['erd/fk-unknown-column', 'erd/fk-unknown-entity', 'erd/relationship-unknown-entity']);
  const paths = diagnosticsOf(result).map((d) => d.subject.path).sort();
  assert.deepEqual(paths, ['/entities/2/columns/1/fk/entity', '/entities/3/columns/1/fk/column', '/relationships/5/to']);
});

test('ERD: one table and no relationships renders; no tables is a schema diagnostic', () => {
  const single = {
    schema_version: 1,
    diagram_type: 'erd',
    meta: { title: 'One table' },
    entities: [{ id: 'notes', label: '笔记 notes with a long CJK label 長いラベル', columns: [{ name: 'id', type: 'uuid', pk: true }] }],
    relationships: [],
  };
  const ok = render(single, 'single');
  assert.equal(ok.status, 0, ok.stderr);
  // The card grew to hold the wide label instead of letting it spill.
  const rect = cardRects(ok.html).get('notes');
  const needed = ERD_METRICS.padX * 2 + ERD_METRICS.sigilRoom;
  assert.ok(rect.width > needed + 200, `card ${rect.width}px is too narrow for its label`);

  const empty = render({ ...single, entities: [] }, 'empty');
  assert.notEqual(empty.status, 0);
  assert.ok(diagnosticsOf(empty).some((d) => d.code.startsWith('schema/')), empty.stderr);
});

test('ERD: the layout is deterministic and keeps every card clear of every other', () => {
  for (const name of examples) {
    const a = layoutErd(example(name));
    const b = layoutErd(example(name));
    const shape = (layout) => JSON.stringify({
      cards: [...layout.cards.values()].map(({ id, x, y, width, height }) => [id, x, y, width, height]),
      routes: [...layout.routes.entries()],
    });
    assert.equal(shape(a), shape(b));
    const list = [...a.cards.values()];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const [p, q] = [list[i], list[j]];
        const apart = p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y;
        assert.ok(apart, `${name}: ${p.id} overlaps ${q.id}`);
      }
    }
  }
});

test('ERD: Mermaid export writes the erDiagram grammar', () => {
  const { content, dropped } = toMermaid(example('ecommerce.erd.json'), 'erd');
  const lines = content.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('%%'));
  assert.equal(lines[0], 'erDiagram');
  // Attribute lines: type name [keys] ["comment"].
  assert.ok(lines.includes('bigint id PK'));
  assert.ok(lines.includes('bigint product_id PK, FK'));
  assert.ok(lines.includes('bigint shipping_address_id FK "nullable"'));
  assert.ok(lines.includes('citext email UK'));
  // Relationship lines: entity, left end, line, right end, entity, label.
  const shape = /^[A-Za-z_][\w-]* (\|\||\|o|\}o)(--|\.\.)(\|\||o\||o\{) [A-Za-z_][\w-]* : "[^"]*"$/;
  const relations = lines.filter((line) => line.includes(' : "'));
  assert.equal(relations.length, 10);
  for (const line of relations) assert.match(line, shape);
  assert.ok(relations.includes('customers ||..o{ orders : "places"'));
  assert.ok(relations.includes('addresses |o..o{ orders : "delivered to"'));
  assert.ok(relations.includes('orders ||--o{ order_items : "contains"'), 'a key inside the primary key is identifying');
  assert.ok(relations.includes('products }o..o{ tags : "tagged"'));
  // Braces balance: one block per entity.
  assert.equal(lines.filter((line) => line.endsWith(' {')).length, 8);
  assert.equal(lines.filter((line) => line === '}').length, 8);
  assert.ok(dropped.some((loss) => loss.includes('foreign key target')));
});

test('ERD: draw.io writes tables with row cells and binds edges to the joined rows', () => {
  const { content } = toDrawio(example('saas-billing.erd.json'), 'erd');
  assert.match(content, /id="subscriptions" value="subscriptions" style="swimlane;/);
  assert.match(content, /id="subscriptions__row1" value="FK account_id: uuid"[^>]*parent="subscriptions"/);
  assert.match(content, /id="account-subscriptions"[^>]*startArrow=ERmandOne;endArrow=ERzeroToMany;[^>]*source="accounts__row0" target="subscriptions__row1"/);

  const excalidraw = JSON.parse(toExcalidraw(example('saas-billing.erd.json'), 'erd').content);
  const rows = excalidraw.elements.filter((element) => element.groupIds?.includes('subscriptions-table'));
  assert.equal(rows.filter((element) => element.type === 'text').length, 1 + 5, 'header plus one text per column');

  const { dropped } = toPptx(example('saas-billing.erd.json'), 'erd');
  assert.ok(dropped.some((loss) => loss.includes("crow's-foot")), 'the deck says the notation became labels');
});
