// `lanes` -- which parallel changes collide, and in what order to merge them
// (rows 6.80-6.86).
//
// Two branches can each pass review and still break together: one renames a
// file the other starts importing; each adds half of an import cycle. A
// same-file check sees neither. This reads every pair of lanes at three
// states -- each side alone and the merge git would make of them -- and says,
// with a citation for every claim:
//
//   * conflict         git cannot merge the text;
//   * breaks-together  something holds on each side and fails only in the
//                      merge: an import that resolves to no file, an import
//                      cycle, an architecture rule;
//   * coupled          one lane's files import what the other changes, so the
//                      producer merges first;
//   * unproven         something either side changed could not be read, so
//                      "independent" would be a guess;
//   * independent      none of the above.
//
// A pure function of already-scanned sides; reading git and scanning live in
// lanes-repo.mjs. Every array is sorted, so the same input gives the same
// report byte for byte.

import { analyseImpact, hidesImports, lineOfReason, ruleOutcomes, unresolvedImportOf } from './impact.mjs';
import { partitionGaps } from './assert.mjs';

const asArray = (value) => (Array.isArray(value) ? value : []);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const NUL = String.fromCharCode(0);

/** A path changed by two lanes and touched by at least this share of recent commits is a hub. */
export const HUB_SHARE = 0.2;
/** Pairs grow with the square of the lanes; eight is 28 merges to build and scan. */
export const MAX_LANES = 8;
/** A heads-up note is read in a pull-request comment; longer than this, it is skipped. */
export const NOTE_MAX_WORDS = 130;

const NOT_MERGED = 'the two sides do not merge cleanly, so the merged state was not scanned';
const NOT_SCANNED = 'the merge was built but not scanned';
/** A lane that does not land on the base by itself: the pair's merge was never built. */
const notLandedReason = (lane, baseName) => `lane ${lane.name} does not land cleanly on ${baseName}`
  + `${asArray(lane.landingConflicts).length ? ` (text conflict in ${[...lane.landingConflicts].sort(byText).join(', ')})` : ''}`
  + ', so the merge of the pair was not built';

/**
 * Impact gap kinds that are not, by themselves, "unproven" for a lane:
 * `not-analysed` files hold no imports and are listed as notRead;
 * `may-also-affect` is taken entry by entry, so each can be acknowledged;
 * `changed-file-gaps` restates the scan gaps on changed files, read directly.
 * Every other kind, including any added later, counts.
 */
const NOT_COUNTED = new Set(['not-analysed', 'may-also-affect', 'changed-file-gaps']);

export const CLAIM = 'Import evidence, read from the scan of each lane, of the base and of the merge git builds for each '
  + 'pair. A pair is independent when git merges its text, no import, import cycle or architecture rule fails only in '
  + 'the merge, neither lane\'s files import what the other changes, and no scan gap sits on a changed file or on the '
  + 'imports that could reach one. Changed '
  + 'files no code adapter reads (documentation, data, configuration) are listed as notRead: they hold no imports, so '
  + 'they neither couple nor break a pair by import, but a program that reads them at run time is not seen. A scan '
  + 'gap that the lane\'s rule file acknowledges, naming the path, quoting the reason and giving its own, does not '
  + 'make a pair unproven; it is listed under gaps with that reason. Coupling is import reachability, not behaviour: '
  + 'no call graph is read, and whether the code still runs is not established here.';

const wordsOf = (text) => text.split(/\s+/).filter(Boolean).length;
/** `a`, `a and b`, `a, b and c`. */
const listed = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** Every path a lane's changes name: new paths, and the old path of a rename. */
function changedPaths(changes) {
  const paths = new Set();
  for (const change of asArray(changes)) {
    paths.add(change.path);
    if (change.status === 'renamed' && change.from) paths.add(change.from);
  }
  return [...paths].sort(byText);
}

/** `path:line@label`, with `?` for a line the gap does not name; null for a gap with no path. */
const citeAt = (file, line, label) => (file ? `${file}:${line ?? '?'}@${label}` : null);

/**
 * An impact report's gaps that count against "independent", one per path,
 * before acknowledgement, each cited at the state the walk ran in.
 */
function countedGaps(impact) {
  const label = impact.head.label;
  const candidates = [];
  for (const gap of impact.gaps) {
    if (NOT_COUNTED.has(gap.kind)) continue;
    const paths = asArray(gap.paths);
    if (paths.length) for (const file of paths) candidates.push({ path: file, reason: gap.reason, cite: citeAt(file, null, label) });
    else candidates.push({ path: null, reason: gap.reason, cite: null });
  }
  for (const entry of impact.mayAlsoAffect) candidates.push({ path: entry.path, reason: entry.reason, cite: entry.cite });
  return candidates;
}

/** Split candidate gaps by a rule file's acknowledgements. */
function acknowledge(candidates, ruleFile) {
  const { acknowledged, outstanding } = partitionGaps(candidates, asArray(ruleFile?.acknowledgedGaps));
  return {
    outstanding: outstanding.map((gap) => ({ path: gap.path, reason: gap.reason, cite: gap.cite })),
    acknowledged: acknowledged.map(({ gap, by }) => ({ path: gap.path, reason: gap.reason, cite: gap.cite, because: String(by.because) })),
  };
}

/** The gaps a lane brings to every pair it is in, split by its rule file into outstanding and acknowledged. */
function laneEvidence(lane, base) {
  const present = [];
  const gone = [];
  for (const change of asArray(lane.changes)) {
    if (change.status === 'deleted') gone.push(change.path); else present.push(change.path);
    if (change.status === 'renamed' && change.from) gone.push(change.from);
  }
  const candidates = [];
  const notRead = [];
  const check = (paths, side) => {
    const analysed = new Set(side?.analysed ?? []);
    const gaps = asArray(side?.scanGaps);
    for (const file of paths) {
      const own = gaps.filter((gap) => gap.path === file);
      const hiding = own.filter((gap) => hidesImports(String(gap.reason ?? '')));
      for (const gap of hiding) {
        const reason = String(gap.reason ?? '');
        candidates.push({ path: file, reason, cite: citeAt(file, lineOfReason(reason), side.state.label) });
      }
      if (!hiding.length && !analysed.has(file)) notRead.push(file);
    }
  };
  check(present, lane.side);
  // A path the lane deletes that the base has also lost since the lane forked
  // is not there to read: it is neither a gap nor unread.
  const atBase = Array.isArray(base.side?.files) ? new Set(base.side.files) : null;
  check(atBase ? gone.filter((file) => atBase.has(file)) : gone, base.side);

  const impact = analyseImpact({ changes: asArray(lane.changes), head: lane.side, base: base.side });
  candidates.push(...countedGaps(impact));
  return {
    changed: changedPaths(lane.changes),
    notRead: [...new Set(notRead)].sort(byText),
    ...acknowledge(candidates, lane.ruleFile),
    cycles: impact.cycles,
    rules: ruleOutcomes(lane.side, lane.ruleFile ?? null),
  };
}

/** Entries unique by path, reason and citation, sorted the same way: the same gap met in two states is two entries. */
const gapKey = (entry) => [entry.path ?? '', entry.reason, entry.cite ?? ''].join(NUL);
function uniqueGaps(entries) {
  const held = new Map();
  for (const entry of entries) held.set(gapKey(entry), entry);
  return [...held.values()].sort((a, b) => byText(gapKey(a), gapKey(b)));
}

/** `import of "x" at line n resolves to no file` gaps of a side, keyed by path and specifier. */
function unresolvedOf(side) {
  const found = new Map();
  for (const gap of asArray(side?.scanGaps)) {
    const parsed = unresolvedImportOf(gap.reason);
    if (parsed && gap.path) found.set([gap.path, parsed.specifier].join(NUL), { path: gap.path, line: parsed.line, specifier: parsed.specifier });
  }
  return found;
}

const cycleKey = (cycle) => cycle.chain.map((edge) => edge.from).sort(byText).join(NUL);

/** What fails only in the merge of A and B. */
function onlyTogether({ a, b, merge, evidence, baseRuleFile }) {
  const label = merge.side.state.label;
  const atA = unresolvedOf(a.side);
  const atB = unresolvedOf(b.side);
  const unresolved = [...unresolvedOf(merge.side)].filter(([key]) => !atA.has(key) && !atB.has(key))
    .map(([, entry]) => ({ ...entry, cite: `${entry.path}:${entry.line}@${label}` }))
    .sort((x, y) => byText(x.path, y.path) || x.line - y.line || byText(x.specifier, y.specifier));

  const union = new Map();
  for (const change of [...asArray(a.changes), ...asArray(b.changes)]) if (!union.has(change.path)) union.set(change.path, change);
  const alone = new Set([...evidence.get(a.name).cycles, ...evidence.get(b.name).cycles].map(cycleKey));
  const seen = new Set();
  const cycles = [];
  for (const cycle of analyseImpact({ changes: [...union.values()], head: merge.side }).cycles) {
    const key = cycleKey(cycle);
    if (alone.has(key) || seen.has(key)) continue;
    seen.add(key);
    cycles.push({ files: key.split(NUL), chain: cycle.chain, cite: cycle.chain[0]?.cite ?? null });
  }
  cycles.sort((x, y) => byText(x.files.join(NUL), y.files.join(NUL)));

  const atMerge = ruleOutcomes(merge.side, merge.ruleFile ?? baseRuleFile ?? null);
  const ruleA = evidence.get(a.name).rules;
  const ruleB = evidence.get(b.name).rules;
  const rules = [...atMerge.entries()]
    .filter(([id, outcome]) => outcome.outcome === 'fail' && ruleA.get(id)?.outcome === 'pass' && ruleB.get(id)?.outcome === 'pass')
    .map(([id, outcome]) => ({ id, outcomes: { a: ruleA.get(id).outcome, b: ruleB.get(id).outcome, merge: outcome.outcome } }))
    .sort((x, y) => byText(x.id, y.id));
  return { unresolved, cycles, rules };
}

/**
 * The producer's changes as they stand where the consumer's renames apply: a
 * file the producer edits and the consumer moves from P to Q carries the edit
 * at Q, in the merge and on the consumer's side alike.
 */
function throughRenames(changes, renamer) {
  const moved = new Map();
  for (const change of asArray(renamer.changes)) if (change.status === 'renamed' && change.from) moved.set(change.from, change.path);
  return asArray(changes).map((change) => (change.status !== 'deleted' && moved.has(change.path)
    ? { status: 'modified', path: moved.get(change.path) } : change));
}

/**
 * Files of `consumer` that import what `producer` changes, walked at `head`.
 * The consumer is the lane whose file starts the chain. The walk's own gaps
 * come back too: at the merge they count against the pair.
 */
function couplingInto({ producer, consumer, head, base, consumerChanged }) {
  const wanted = new Set(consumerChanged);
  const impact = analyseImpact({ changes: throughRenames(producer.changes, consumer), head, base });
  const links = impact.files.filter((file) => wanted.has(file.path))
    .map((file) => ({ from: consumer.name, to: producer.name, importer: file.path, imported: file.reaches,
      chain: file.chain, cite: file.chain[0]?.cite ?? null }));
  return { links, gaps: countedGaps(impact) };
}

/**
 * Producers before consumers; ties by fewer changed files, then name. When
 * every remaining lane waits on another, the lanes that wait on each other
 * form a strongly connected group; a group no lane outside it feeds is broken
 * at its smallest lane, and the group is noted. A lane that only consumes a
 * cycle is never the one placed to break it.
 */
function mergeOrder(lanes, evidence, links) {
  const size = (name) => evidence.get(name).changed.length;
  const rank = (x, y) => size(x) - size(y) || byText(x, y);
  const position = new Map(lanes.map((lane, index) => [lane.name, index]));
  const inLaneOrder = (x, y) => position.get(x) - position.get(y);
  /** consumer -> the lanes whose changes it imports */
  const producersOf = new Map(lanes.map((lane) => [lane.name, new Set()]));
  for (const link of links) if (link.from !== link.to) producersOf.get(link.from).add(link.to);
  const placed = [];
  const remaining = new Set(lanes.map((lane) => lane.name));
  const broken = [];
  const waitsOn = (name) => [...producersOf.get(name)].filter((other) => remaining.has(other)).sort(byText);
  const reachable = (from) => {
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length) for (const next of waitsOn(queue.shift())) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    return seen;
  };
  while (remaining.size) {
    const ready = [...remaining].filter((name) => !waitsOn(name).length).sort(rank);
    if (ready.length) {
      placed.push(ready[0]);
      remaining.delete(ready[0]);
      continue;
    }
    // Strongly connected groups over the remaining lanes; a source group
    // waits on nothing outside itself. One exists, and has two lanes or more,
    // because no lane is ready.
    const reach = new Map([...remaining].map((name) => [name, reachable(name)]));
    const groupOf = (name) => [...remaining].filter((other) => reach.get(name).has(other) && reach.get(other).has(name));
    const sources = [...remaining].map(groupOf)
      .filter((group) => group.every((name) => waitsOn(name).every((other) => group.includes(other))))
      .map((group) => group.sort(rank));
    sources.sort((x, y) => rank(x[0], y[0]));
    const group = sources[0];
    const next = group[0];
    // The shortest ring through the lane placed first, in import direction.
    const previous = new Map([[next, null]]);
    const queue = [next];
    let ring = [];
    while (queue.length && !ring.length) {
      const at = queue.shift();
      for (const other of waitsOn(at).filter((name) => group.includes(name))) {
        if (other === next) {
          for (let step = at; step !== null; step = previous.get(step)) ring.unshift(step);
          ring.push(next);
          break;
        }
        if (!previous.has(other)) { previous.set(other, at); queue.push(other); }
      }
    }
    const pairRing = ring.length === 3;
    const told = pairRing ? `${ring[0]} and ${ring[1]} each import what the other changes`
      : `${ring.join(' → ')} is a ring of lanes, each importing what the next one changes`;
    const relation = group.length === 2 ? `${told}, so neither can go first`
      : ring.length - 1 === group.length ? `${told}, so none of them can go first`
        : `${listed([...group].sort(inLaneOrder))} wait on one another (${told}), so none of them can go first`;
    const tied = group.filter((name) => size(name) === size(next));
    const why = tied.length > 1
      ? `${next} is placed first by name, since ${listed(tied)} each change ${size(next)} file(s)`
      : `${next} is placed first because it changes the fewest files (${size(next)})`;
    broken.push({ kind: 'order-cycle', path: null, lanes: [...group].sort(inLaneOrder),
      reason: `${relation}; ${why}. Merge one, rebase the others, re-run.` });
    placed.push(next);
    remaining.delete(next);
  }
  return { order: placed, broken };
}

/**
 * A heads-up for one lane: the other lanes' changed files it imports or is imported by, cited,
 * and the files another lane also changes. `p` renders each path or lane name (the Markdown
 * view passes a code-span function); the word limit is always counted on the plain text.
 * @param {string} name @param {any[]} links @param {any[]} [shared] @param {(value: any) => string} [p]
 */
export function noteFor(name, links, shared = [], p = (value) => String(value)) {
  const lineOf = (link) => link.chain[0]?.line ?? '?';
  const through = (link) => (link.chain.length > 1 ? ` through ${link.chain.length} imports` : '');
  const build = (q) => [
    ...links.filter((link) => link.from === name)
      .map((link) => `${q(`${link.importer}:${lineOf(link)}`)} imports ${q(link.imported)}${through(link)}, which ${q(link.to)} changes.`),
    ...links.filter((link) => link.to === name)
      .map((link) => `In ${q(link.from)}, ${q(`${link.importer}:${lineOf(link)}`)} imports ${q(link.imported)}${through(link)}, which this lane changes.`),
    ...shared.map((entry) => `${q(entry.other)} also changes ${entry.files.slice(0, 8).map(q).join(', ')}${entry.files.length > 8 ? ` and ${entry.files.length - 8} more files` : ''}.`),
  ];
  const sentences = build(String);
  const shown = build(p);
  if (!sentences.length) return 'No other lane imports what this lane changes, and this lane imports nothing the others change.';
  if (wordsOf(sentences.join(' ')) <= NOTE_MAX_WORDS) return shown.join(' ');
  const kept = [];
  // Three words are kept back for "and N more."
  for (const [index, sentence] of sentences.entries()) {
    if (wordsOf([...kept.map((i) => sentences[i]), sentence].join(' ')) > NOTE_MAX_WORDS - 3) break;
    kept.push(index);
  }
  return [...kept.map((i) => shown[i]), `and ${sentences.length - kept.length} more.`].join(' ');
}

/** The lanes a note is written for: shared files per other lane, in lane order. */
export function sharedFilesOf(name, pairs, names) {
  return pairs.filter((pair) => pair.overlap.length && (pair.a === name || pair.b === name))
    .map((pair) => ({ other: pair.a === name ? pair.b : pair.a, files: pair.overlap }))
    .sort((x, y) => names.indexOf(x.other) - names.indexOf(y.other));
}

/**
 * @typedef {import('./impact.mjs').ImpactSide} ImpactSide
 * @typedef {{status: string, path: string, from?: string}} Change
 * @typedef {{name: string, ref?: string, sha: string, changes: Change[], side: ImpactSide, ruleFile?: object|null,
 *   fork?: string, landed?: string|null, landingConflicts?: string[]}} LaneInput
 * @typedef {{a: string, b: string, clean: boolean, conflicts: string[], sha: string|null, side: ImpactSide|null,
 *   ruleFile?: object|null, notLanded?: string[]}} MergeInput
 */

/**
 * Compare every pair of lanes.
 *
 * `merges` holds at most one entry per pair, in either order of names. A pair
 * with no entry (planned scopes) has no merge checks and no merge-shaped gap.
 * A merge's own rule file is used when given, else the base's.
 *
 * A lane's `side` is the state it is judged at: the lane as it would land on
 * the base. A lane given `landed: null` does not land cleanly by itself; a
 * merge entry naming it in `notLanded` was never built, so its pair is
 * `unproven` whatever its coupling (the links are still listed and still
 * order the merges), and never a conflict. `fork`, `landed` and
 * `landingConflicts`, when given, are carried into the report's lanes.
 *
 * @param {object} input
 * @param {{sha: string, ref?: string, side: ImpactSide, ruleFile?: object|null}} input.base
 * @param {LaneInput[]} input.lanes
 * @param {MergeInput[]} [input.merges]
 * @param {{commits: number, touches: Map<string, number>}} [input.history]
 * @param {{hubShare?: number}} [input.options]
 */
export function analyseLanes({ base, lanes, merges = [], history = { commits: 0, touches: new Map() }, options = {} }) {
  const names = asArray(lanes).map((lane) => lane.name);
  if (names.length < 2 || names.length > MAX_LANES) throw new TypeError(`lanes: between 2 and ${MAX_LANES} lanes are compared; got ${names.length}`);
  if (new Set(names).size !== names.length) throw new TypeError('lanes: every lane needs its own name');
  const hubShare = options.hubShare === undefined || options.hubShare === null ? HUB_SHARE : Number(options.hubShare);

  const evidence = new Map(lanes.map((lane) => [lane.name, laneEvidence(lane, base)]));
  const mergeOf = new Map();
  for (const merge of asArray(merges)) mergeOf.set([merge.a, merge.b].sort(byText).join(NUL), merge);
  const laneOf = new Map(lanes.map((lane) => [lane.name, lane]));
  const baseName = base.ref ?? String(base.sha).slice(0, 12);

  const pairs = [];
  const allLinks = [];
  /** @type {Array<{path: string|null, reason: string, because: string, lanes: string[]}>} */
  const mergeAcknowledged = [];
  for (let i = 0; i < lanes.length; i += 1) {
    for (let j = i + 1; j < lanes.length; j += 1) {
      const a = lanes[i];
      const b = lanes[j];
      const ea = evidence.get(a.name);
      const eb = evidence.get(b.name);
      const merge = mergeOf.get([a.name, b.name].sort(byText).join(NUL)) ?? null;
      const inB = new Set(eb.changed);
      const overlap = ea.changed.filter((file) => inB.has(file));
      const unproven = [...ea.outstanding, ...eb.outstanding];
      const notLanded = asArray(merge?.notLanded).filter((name) => laneOf.has(name)).sort(byText);
      const textConflict = Boolean(merge && !merge.clean && !notLanded.length);
      let together = null;
      if (notLanded.length) for (const name of notLanded) unproven.push({ path: null, reason: notLandedReason(laneOf.get(name), baseName), cite: null });
      else if (merge && !merge.clean) unproven.push({ path: null, reason: NOT_MERGED, cite: null });
      else if (merge && !merge.side) unproven.push({ path: null, reason: NOT_SCANNED, cite: null });
      else if (merge) together = onlyTogether({ a, b, merge, evidence, baseRuleFile: base.ruleFile });

      const mergedSide = merge?.clean ? merge.side : null;
      const intoB = couplingInto({ producer: a, consumer: b, head: mergedSide ?? b.side, base: base.side, consumerChanged: eb.changed });
      const intoA = couplingInto({ producer: b, consumer: a, head: mergedSide ?? a.side, base: base.side, consumerChanged: ea.changed });
      if (mergedSide) {
        // At a side's own state the other lane's files are not there, so only
        // the walk in the merge says anything about gaps on the way.
        const walked = acknowledge([...intoB.gaps, ...intoA.gaps], merge.ruleFile ?? base.ruleFile);
        unproven.push(...walked.outstanding);
        for (const entry of walked.acknowledged) mergeAcknowledged.push({ ...entry, lanes: [a.name, b.name] });
      }
      const coupling = [...intoB.links, ...intoA.links].sort((x, y) => names.indexOf(x.from) - names.indexOf(y.from) || byText(x.importer, y.importer) || byText(x.imported, y.imported));
      allLinks.push(...coupling);

      const breaks = together && (together.unresolved.length || together.cycles.length || together.rules.length);
      const gaps = uniqueGaps(unproven);
      // A lane that does not land leaves no merge to judge: its coupling was read at
      // its own commit, so it is listed but no verdict but `unproven` rests on it.
      // A file both lanes change is a link too: even a clean merge of one file needs an order.
      const verdict = textConflict ? 'conflict'
        : notLanded.length ? 'unproven'
        : breaks ? 'breaks-together'
          : coupling.length || overlap.length ? 'coupled'
            : gaps.length ? 'unproven' : 'independent';
      pairs.push({
        a: a.name,
        b: b.name,
        verdict,
        overlap,
        conflicts: textConflict ? [...asArray(merge.conflicts)].sort(byText) : [],
        together,
        coupling,
        unproven: gaps,
        notRead: [...new Set([...ea.notRead, ...eb.notRead])].sort(byText),
        proof: null,
      });
    }
  }

  // Hubs: changed by two or more lanes, and touched often in recent history.
  const touchedBy = new Map();
  for (const name of names) {
    for (const file of evidence.get(name).changed) {
      if (!touchedBy.has(file)) touchedBy.set(file, []);
      touchedBy.get(file).push(name);
    }
  }
  const hubs = [];
  for (const [file, owners] of [...touchedBy.entries()].sort(([x], [y]) => byText(x, y))) {
    if (owners.length < 2 || !history.commits) continue;
    const commits = history.touches.get(file) ?? 0;
    const share = Math.round((commits / history.commits) * 10000) / 10000;
    if (share >= hubShare) hubs.push({ path: file, share, commits, lanes: owners });
  }

  const { order, broken } = mergeOrder(lanes, evidence, allLinks);

  const notes = {};
  for (const name of names) {
    notes[name] = noteFor(name, allLinks.filter((link) => link.from === name || link.to === name), sharedFilesOf(name, pairs, names));
  }

  // Acknowledged gaps are never dropped: listed once, with the reason given and the lanes they came from.
  const acknowledged = new Map();
  const sources = [
    ...names.flatMap((name) => evidence.get(name).acknowledged.map((entry) => ({ ...entry, lanes: [name] }))),
    ...mergeAcknowledged,
  ];
  for (const { lanes: from, ...entry } of sources) {
    const key = [gapKey(entry), entry.because].join(NUL);
    if (!acknowledged.has(key)) acknowledged.set(key, { kind: 'acknowledged', ...entry, lanes: [] });
    const held = acknowledged.get(key);
    for (const name of from) if (!held.lanes.includes(name)) held.lanes.push(name);
  }
  for (const held of acknowledged.values()) held.lanes.sort((x, y) => names.indexOf(x) - names.indexOf(y));
  const gaps = [
    ...[...acknowledged.values()].sort((x, y) => byText(gapKey(x), gapKey(y))),
    ...broken,
  ];

  return {
    schemaVersion: 1,
    base: { sha: base.sha },
    lanes: lanes.map((lane) => ({
      name: lane.name, sha: lane.sha, changed: evidence.get(lane.name).changed,
      ...(lane.fork === undefined ? {} : { fork: lane.fork }),
      ...(lane.landed === undefined ? {} : { landed: lane.landed, landingConflicts: [...asArray(lane.landingConflicts)].sort(byText) }),
    })),
    hubs,
    pairs,
    order,
    notes,
    gaps,
    claim: CLAIM,
  };
}
