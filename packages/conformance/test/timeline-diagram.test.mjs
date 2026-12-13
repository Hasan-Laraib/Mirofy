// Row 1.22. The timeline diagram type: dated events and spans on a derived
// time axis, and the way out of it. (timeline.test.mjs is row 6.20, the
// cited-file churn report -- a different thing with an older claim on the name.)
//
// The layout's own rules (tick choice, label collisions, leaders) are asserted
// in packages/core/test/timeline-layout.test.mjs. What this row adds is the
// contract with everything downstream of the renderer: the reference example
// renders and carries its kinds and commit evidence into the artifact, Mermaid
// gets its own `timeline` grammar in time order, and the shape exporters keep
// time as position instead of a grid that would throw it away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXPORTERS } from '../../export/src/index.mjs';
import { MERMAID_GRAMMARS, diagramType } from '../../core/renderers/shared/diagram-types.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const examples = path.join(repoRoot, 'packages/core/examples');
const mirofy = path.join(repoRoot, 'packages/core/bin/mirofy.mjs');
const read = (name) => JSON.parse(fs.readFileSync(path.join(examples, name), 'utf8'));

test('[1.22] a timeline renders its kinds and commits, and exports to Mermaid timeline grammar in time order', () => {
  assert.ok(MERMAID_GRAMMARS.includes('timeline'));
  assert.equal(diagramType('timeline').mermaid, 'timeline');

  // The artifact: every event is a focusable node carrying its kind, and a
  // commit an event was read from travels with it.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-timeline-row-'));
  try {
    const out = path.join(tmp, 'pm.html');
    execFileSync(process.execPath, [path.join(repoRoot, 'packages/core/renderers/timeline/render-timeline.mjs'),
      path.join(examples, 'checkout-outage-postmortem.timeline.json'), out], { stdio: 'ignore' });
    const html = fs.readFileSync(out, 'utf8');
    const doc = read('checkout-outage-postmortem.timeline.json');
    for (const event of doc.events) {
      assert.match(html, new RegExp(`data-node-id="${event.id}"[^>]*data-node-kind="${event.kind}"`), event.id);
    }
    assert.match(html, /data-node-tag="[^"]*commit 4f2a9c1/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Mermaid: `timeline`, a title, then `period : event [: event]` lines.
  // Date-times carry colons, the grammar's event separator.
  const timed = EXPORTERS.mermaid(read('checkout-outage-postmortem.timeline.json'), 'timeline').content;
  assert.ok(timed.includes('2024-03-14T09#58;04Z : Pool size 50 → 10 deployed'), timed);
  const doc = read('product-releases.timeline.json');
  // Reverse the document order: the export must still be in time order.
  doc.events.reverse();
  const { content, dropped } = EXPORTERS.mermaid(doc, 'timeline');
  const body = content.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('%%'));
  assert.equal(body[0], 'timeline');
  assert.equal(body[1], 'title Ledger Release History');
  const periods = body.slice(2);
  for (const line of periods) {
    const parts = line.split(' : ');
    assert.ok(parts.length >= 2, `not a period line: ${line}`);
    // A raw colon anywhere but the separators would start an event nobody
    // wrote; every one inside a value is escaped.
    for (const part of parts) assert.ok(!part.includes(':'), `unescaped colon in ${line}`);
  }
  const starts = periods.map((line) => Date.parse(line.split(' ')[0]));
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b), 'periods are not in time order');
  assert.ok(periods.includes('2023-11-07 : v1.0 general availability'));
  assert.ok(periods.includes('2023-02-01 to 2023-06-15 : Private beta'));
  assert.ok(dropped.some((line) => /3 relationship\(s\)/.test(line)), dropped.join('\n'));
  assert.ok(dropped.some((line) => /lose their kind/.test(line)), dropped.join('\n'));

  // draw.io: every event and span is a shape, placed by time, not on a grid.
  const drawio = EXPORTERS.drawio(read('product-releases.timeline.json'), 'timeline');
  const x = (id) => Number(new RegExp(`id="${id}"[^>]*>\\s*<mxGeometry x="([\\d.-]+)"`).exec(drawio.content)?.[1]);
  for (const id of ['kickoff', 'v1-0', 'v2-0', 'beta', 'eu-rollout']) assert.ok(Number.isFinite(x(id)), `${id} is not exported`);
  assert.ok(x('kickoff') < x('v1-0') && x('v1-0') < x('v2-0'), 'events are not placed in time order');
  assert.ok(drawio.dropped.some((line) => /rectangles coloured by kind/.test(line)));
});

// From code: `mirofy timeline --diagram` reads tags and commit subjects into a
// timeline document. Every event cites the commit it came from.
test('a history timeline turns tags into releases and revert/hotfix/incident subjects into incidents, each citing its commit', async () => {
  const { buildHistoryTimeline } = await import('../../explain/src/history-timeline.mjs');
  const { document: doc, gaps } = buildHistoryTimeline({
    tags: [{ name: 'v1.0.0', sha: 'a'.repeat(40), date: '2024-03-01T10:00:00+02:00' }],
    commits: [
      { sha: 'b'.repeat(40), date: '2024-03-02T09:00:00Z', subject: 'Hotfix: stop double charges' },
      { sha: 'c'.repeat(40), date: '2024-03-03T09:00:00Z', subject: 'Revert "Add cache"' },
      { sha: 'd'.repeat(40), date: '2024-03-04T09:00:00Z', subject: 'Add reverter tool' },
    ],
  });
  assert.deepEqual(doc.events.map((event) => [event.kind, event.at, event.commit[0]]), [
    ['release', '2024-03-01T08:00Z', 'a'],
    ['incident', '2024-03-02T09:00Z', 'b'],
    ['incident', '2024-03-03T09:00Z', 'c'],
  ]);
  // A tag is read straight from git; a keyword in a subject is a guess.
  assert.deepEqual(doc.events.map((event) => event.provenance), ['statically-derived', 'inferred', 'inferred']);
  assert.match(doc.events[0].detail, /^git tag v1\.0\.0 → release; date = /);
  assert.deepEqual(gaps, []);
  // Schema-valid: the renderer validates before it draws, so a render is the check.
  const renders = (document) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-history-render-'));
    try {
      const input = path.join(dir, 'h.json');
      fs.writeFileSync(input, JSON.stringify(document));
      execFileSync(process.execPath, [path.join(repoRoot, 'packages/core/renderers/timeline/render-timeline.mjs'), input, path.join(dir, 'h.html')],
        { stdio: 'pipe' });
      return true;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  assert.ok(renders(doc));

  // A real repository, end to end through the CLI.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-history-'));
  try {
    let when = '2024-03-01T10:00:00Z';
    const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', env: {
      ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
      GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), '1');
    git('add', '.');
    git('commit', '-q', '-m', 'Initial');
    git('tag', 'v1.0.0');
    when = '2024-03-02T10:00:00Z';
    fs.writeFileSync(path.join(repo, 'a.txt'), '2');
    git('commit', '-q', '-am', 'hotfix: guard the pool size');
    const sha = git('rev-parse', 'HEAD').toString().trim();
    const out = path.join(repo, 'history.timeline.json');
    execFileSync(process.execPath, [path.join(repoRoot, 'packages/core/bin/mirofy.mjs'), 'timeline', '--diagram', out],
      { cwd: repo, stdio: 'pipe' });
    const written = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(written.events.map((event) => event.kind), ['release', 'incident']);
    assert.equal(written.events[1].commit, sha);
    assert.ok(renders(written));
    assert.equal(written.events[1].provenance, 'inferred');

    // A count that is not a count is refused, not read as NaN events.
    const bad = spawnSync(process.execPath, [mirofy, 'timeline', '--diagram', out, '--events', 'lots'], { cwd: repo, encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--events must be a whole number/);

    // A shallow clone: the tag's commit is not there, and the gap is said --
    // on the console and in the document -- with the real reason.
    const shallow = `${repo}-shallow`;
    execFileSync('git', ['clone', '-q', '--depth', '1', '--no-local', repo, shallow], { stdio: 'pipe' });
    // A tag naming a commit the clone does not hold. git will not write such a
    // ref itself, so write the ref file; for-each-ref dies on it if asked for
    // a date, which is the failure this guards against.
    fs.mkdirSync(path.join(shallow, '.git', 'refs', 'tags'), { recursive: true });
    fs.writeFileSync(path.join(shallow, '.git', 'refs', 'tags', 'v0.9.0'), `${'1'.repeat(40)}\n`);
    const shallowOut = path.join(shallow, 'h.json');
    const run = spawnSync(process.execPath, [mirofy, 'timeline', '--diagram', shallowOut], { cwd: shallow, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /gap: shallow clone/);
    assert.match(run.stderr, /left out v0\.9\.0: its commit 111111111111 is not in this clone \(shallow history\)/);
    const shallowDoc = JSON.parse(fs.readFileSync(shallowOut, 'utf8'));
    assert.match(shallowDoc.meta.subtitle, /Gaps: shallow clone/);
    fs.rmSync(shallow, { recursive: true, force: true });

    // No tags at all: still written (there is an incident), and "no tags" is said.
    git('tag', '-d', 'v1.0.0');
    const untagged = spawnSync(process.execPath, [mirofy, 'timeline', '--diagram', out], { cwd: repo, encoding: 'utf8' });
    assert.equal(untagged.status, 0, untagged.stderr);
    assert.match(untagged.stderr, /gap: no tags/);
    assert.match(JSON.parse(fs.readFileSync(out, 'utf8')).meta.subtitle, /no tags/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }

  // Nothing to draw: refused with a non-zero exit, not an empty diagram.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-history-empty-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: empty });
    const none = spawnSync(process.execPath, [mirofy, 'timeline', '--diagram', path.join(empty, 'h.json')], { cwd: empty, encoding: 'utf8' });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /no events/);
    assert.equal(fs.existsSync(path.join(empty, 'h.json')), false);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('timeline refuses a flag whose value is missing or is the next flag', () => {
  // `--diagram --title x` once wrote the document to a file named --title.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-timeline-flags-'));
  try {
    for (const args of [['--diagram', '--title', 'x'], ['--diagram', 'h.json', '--title', '--events', '5'], ['--diagram', 'h.json', '--title']]) {
      const run = spawnSync(process.execPath, [mirofy, 'timeline', ...args], { cwd: dir, encoding: 'utf8' });
      assert.equal(run.status, 2, `${args.join(' ')}: ${run.stderr}`);
      assert.match(run.stderr, /timeline: --(diagram|title) needs a value/);
      assert.doesNotMatch(run.stderr, /\n\s+at /);
    }
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('history timeline ids stay unique when a numbered id is itself a tag', async () => {
  // v1.0 and v1/0 slug alike, so the second became tag-v1-0-2 -- the slug of
  // the tag v1-0-2, which then collided and failed schema validation.
  const { buildHistoryTimeline } = await import('../../explain/src/history-timeline.mjs');
  const { document: doc } = buildHistoryTimeline({
    tags: ['v1.0', 'v1/0', 'v1-0-2', 'v1-0'].map((name, index) => ({
      name, sha: String(index + 1).repeat(40), date: `2024-03-0${index + 1}T10:00:00Z`,
    })),
    commits: [],
  });
  const ids = doc.events.map((event) => event.id);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(', ')}`);
});

// A date-time with no offset is UTC to the renderer, so it must be UTC to the
// Mermaid exporter too, whatever zone the exporting machine is in -- and a date
// that does not exist must not be rolled into the next month to find a place.
test('the Mermaid timeline orders offset-less date-times as UTC on any machine, and places an impossible date last', () => {
  const script = `
    const { EXPORTERS } = await import(${JSON.stringify(new URL('../../export/src/index.mjs', import.meta.url).href)});
    const doc = { schema_version: 1, diagram_type: 'timeline', meta: { title: 't' }, events: [
      { id: 'c', label: 'C impossible', at: '2024-02-30', kind: 'note' },
      { id: 'b', label: 'B second', at: '2024-03-10T01:00', kind: 'note' },
      { id: 'a', label: 'A first', at: '2024-03-10T00:30Z', kind: 'note' },
      { id: 'd', label: 'D early March', at: '2024-03-02', kind: 'note' } ] };
    const out = await EXPORTERS.mermaid(doc, 'timeline');
    process.stdout.write(JSON.stringify(out));`;
  for (const TZ of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
    const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script],
      { env: { ...process.env, TZ }, encoding: 'utf8' }));
    const order = out.content.split('\n').filter((line) => line.includes(' : ')).map((line) => line.split(' : ')[1]);
    assert.deepEqual(order, ['D early March', 'A first', 'B second', 'C impossible'], TZ);
    assert.ok(out.dropped.some((line) => /1 date\(s\) could not be read/.test(line)), TZ);
  }
});

test('the shape exporters say what a timeline loses, including when it falls back to a grid', async () => {
  const doc = read('checkout-outage-postmortem.timeline.json');
  for (const format of ['drawio', 'excalidraw', 'pptx']) {
    const { dropped } = await EXPORTERS[format](doc, 'timeline');
    assert.ok(dropped.some((line) => /dates and span ranges are not written as text/.test(line)), format);
    assert.ok(dropped.some((line) => /cite a commit/.test(line)), format);
  }
  const { dropped: mermaidDropped } = await EXPORTERS.mermaid(doc, 'timeline');
  assert.ok(mermaidDropped.some((line) => /not as the localized dates/.test(line)));
  assert.ok(mermaidDropped.some((line) => /cite a commit/.test(line)));

  // A document the layout refuses still exports, on a grid -- and says so,
  // instead of claiming positions that mean "when".
  const broken = { ...doc, events: [...doc.events, { id: 'bad', label: 'Bad', at: '2024-02-30', kind: 'note' }] };
  const { dropped } = await EXPORTERS.drawio(broken, 'timeline');
  assert.ok(dropped.some((line) => /exported on a plain grid/.test(line)));
  assert.ok(!dropped.some((line) => /keep their positions on it/.test(line)));
});
