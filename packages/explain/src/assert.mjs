// `assert` — architecture rules as CI checks (row 3.15).
//
// A diagram tells you what the architecture looked like when someone drew it.
// A rule tells you what it is allowed to become. "Nothing but the API may talk
// to the database", "the payments boundary must not depend on analytics",
// "no cycles" -- these are the constraints teams agree on in a meeting and
// then discover were broken six months later.
//
// The interesting design question is not how to detect a violation. It is what
// to say when the scan could not read everything.
//
// A rule has THREE outcomes here, not two: pass, fail, and unproven. A rule
// that found no violations in a scan with six unread files has not been shown
// to hold -- the violation could be in one of those files. Reporting that as a
// pass would turn an honest gap into a green check, which is the precise
// failure this project exists to avoid. So `unproven` is its own outcome, it
// is never counted as passing, and by default it fails the command.
//
// The rules themselves are declarative and evidence-backed: a violation
// reports the components involved and the citations behind them, so the
// reader can go and look rather than take this on trust.

/** Rule kinds `assert` understands. */
export const RULE_KINDS = Object.freeze([
  'forbid-dependency', 'require-dependency', 'no-cycles', 'max-fan-in', 'max-fan-out', 'no-new-autorun',
]);

/** Outcomes. `unproven` is deliberately not a synonym for either of the others. */
export const OUTCOMES = Object.freeze({ PASS: 'pass', FAIL: 'fail', UNPROVEN: 'unproven' });

import { fingerprintViolation } from './baseline.mjs';
import { AUTORUN_NOT_SCANNED, autorunSubject } from './autorun.mjs';
import { AUTORUN_LANES, lanesOfAutorunFile } from '../../scanner/src/adapters/autorun.mjs';

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * Resolve a selector to component ids.
 *
 * Selectors are deliberately small: an exact id, a `kind:` prefix, or a
 * `label:` substring. A pattern language here would be a second thing to
 * specify, test and get wrong, and these three cover the rules people actually
 * write.
 *
 * A selector that matches NOTHING is an error, not an empty set. A rule about
 * a component that does not exist silently passes forever, and the day someone
 * renames the component is the day the rule stops protecting anything.
 */
export function resolveSelector(selector, index) {
  const text = String(selector ?? '');
  let matched;
  if (text.startsWith('kind:')) {
    const kind = text.slice(5);
    matched = [...index.components.values()].filter((c) => c.kind === kind).map((c) => c.id);
  } else if (text.startsWith('label:')) {
    const needle = text.slice(6).toLowerCase();
    matched = [...index.components.values()]
      .filter((c) => asArray(c.labels).some((l) => String(l).toLowerCase().includes(needle)))
      .map((c) => c.id);
  } else if (text === '*') {
    matched = [...index.components.keys()];
  } else {
    matched = index.components.has(text) ? [text] : [];
  }
  if (matched.length === 0) {
    throw new TypeError(`assert: selector ${JSON.stringify(text)} matches no component. `
      + 'A rule about something that does not exist passes forever and protects nothing.');
  }
  return matched;
}

/**
 * Narrow the relationships a rule looks at.
 *
 * The model merges every diagram type, and that matters more than it sounds.
 * A sequence diagram records `api -> auth` and `auth -> api` because a request
 * gets a reply; read as a dependency graph that is a cycle, and a no-cycles
 * rule over the merged model reports six of them in a repository that has
 * none. The rule was not wrong -- the scope was.
 *
 * `scope: { diagramType: 'architecture' }` restricts a rule to relationships
 * that came from architecture documents, which is what a dependency rule
 * means. With no scope, everything is considered.
 */
export function scopedRelationships(model, scope) {
  const all = asArray(model.relationships);
  if (!scope || !scope.diagramType) return all;
  return all.filter((relationship) => asArray(relationship.sources)
    .some((source) => source.diagramType === scope.diagramType));
}

/** Rebuild the adjacency maps for one rule's scope. */
function scopedIndex(index, scope) {
  if (!scope || !scope.diagramType) return index;
  const relationships = scopedRelationships(index.model, scope);
  const outgoing = new Map();
  const incoming = new Map();
  for (const relationship of relationships) {
    if (!outgoing.has(relationship.from)) outgoing.set(relationship.from, []);
    if (!incoming.has(relationship.to)) incoming.set(relationship.to, []);
    outgoing.get(relationship.from).push(relationship);
    incoming.get(relationship.to).push(relationship);
  }
  return { ...index, outgoing, incoming, model: { ...index.model, relationships } };
}

/** Every cycle reachable in the relationship graph, as id lists. */
function findCycles(index) {
  const cycles = [];
  const colour = new Map();
  const stack = [];

  const visit = (id) => {
    colour.set(id, 'grey');
    stack.push(id);
    for (const relationship of index.outgoing.get(id) || []) {
      const next = relationship.to;
      if (colour.get(next) === 'grey') {
        // Report the cycle from where it closes, not the whole stack: the
        // prefix that led here is not part of the loop.
        cycles.push([...stack.slice(stack.indexOf(next)), next]);
      } else if (!colour.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    colour.set(id, 'black');
  };

  for (const id of index.components.keys()) if (!colour.has(id)) visit(id);
  return cycles;
}

/**
 * Strongly connected components that contain a cycle (two or more nodes, or
 * one with an edge to itself), each as a sorted id list, in sorted order.
 * Tarjan's algorithm, iterative so a long chain cannot overflow the stack.
 */
function stronglyConnected(index) {
  const order = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const found = [];
  let counter = 0;
  const successors = (id) => (index.outgoing.get(id) || []).map((r) => r.to).filter((to) => index.components.has(to));

  for (const root of index.components.keys()) {
    if (order.has(root)) continue;
    const work = [{ id: root, next: 0, succ: successors(root) }];
    order.set(root, counter); low.set(root, counter); counter += 1;
    stack.push(root); onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1];
      if (frame.next < frame.succ.length) {
        const to = frame.succ[frame.next];
        frame.next += 1;
        if (!order.has(to)) {
          order.set(to, counter); low.set(to, counter); counter += 1;
          stack.push(to); onStack.add(to);
          work.push({ id: to, next: 0, succ: successors(to) });
        } else if (onStack.has(to)) {
          low.set(frame.id, Math.min(low.get(frame.id), order.get(to)));
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].id;
        low.set(parent, Math.min(low.get(parent), low.get(frame.id)));
      }
      if (low.get(frame.id) === order.get(frame.id)) {
        const members = [];
        let node;
        do {
          node = stack.pop();
          onStack.delete(node);
          members.push(node);
        } while (node !== frame.id);
        const selfLoop = members.length === 1 && successors(members[0]).includes(members[0]);
        if (members.length > 1 || selfLoop) found.push(members.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
      }
    }
  }
  return found.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/** Citations for one component, so a violation can be checked rather than believed. */
function citations(index, id) {
  const component = index.components.get(id);
  return [
    ...asArray(component?.evidenceRefs),
    ...asArray(component?.sources).map((s) => s.path ?? s.document ?? null).filter(Boolean),
  ];
}

/**
 * Where a violation can be SEEN: the file and lines behind it.
 *
 * `evidence` cites the components a violation involves -- usually their
 * manifests. A forbidden dependency is better shown at the import that makes
 * it, so a relationship's own citations come first. Each site is
 * `{path, startLine?, endLine?}`; a citation without lines stays a path, never
 * a guessed line 1.
 */
function sitesOf(refs) {
  const sites = [];
  for (const ref of asArray(refs)) {
    if (!ref) continue;
    const file = typeof ref === 'string' ? ref : (ref.path ?? ref.document ?? null);
    if (!file) continue;
    const lines = typeof ref === 'string' ? null
      : Array.isArray(ref.lines) ? ref.lines : (Number.isInteger(ref.line) ? [ref.line, ref.line] : null);
    const site = { path: file };
    if (lines && Number.isInteger(lines[0]) && lines[0] >= 1) {
      site.startLine = lines[0];
      site.endLine = Number.isInteger(lines[1]) && lines[1] >= lines[0] ? lines[1] : lines[0];
    }
    if (!sites.some((s) => s.path === site.path && s.startLine === site.startLine && s.endLine === site.endLine)) sites.push(site);
  }
  return sites;
}

const relationshipRefs = (relationship) => [
  ...asArray(relationship?.evidenceRefs),
  ...asArray(relationship?.sources).filter((s) => s.path || s.document),
];

/**
 * Gaps a human has examined and judged unable to hide a violation.
 *
 * `unproven` is the right default: a rule that found nothing over a scan with
 * unread files has not been shown to hold. But a repository can have gaps that
 * are genuinely permanent -- this one has eight, every, one a dynamic import
 * whose base path is a variable, which no scanner can resolve without
 * guessing. Leaving every rule unproven forever teaches people to pass
 * --allow-unproven, and that switch turns off the distinction entirely.
 *
 * So a gap can be acknowledged, and the acknowledgement is deliberately hard
 * to abuse:
 *
 *   * it names ONE path -- there is no wildcard
 *   * it must quote part of the gap's reason, so an acknowledgement written
 *     for a dynamic import stops applying the day that file fails to parse
 *     for a different cause
 *   * it carries a written reason of its own, and the rule refuses one that
 *     does not
 *   * a rule that passes on the strength of one SAYS SO, and names how many
 *
 * That last point matters most. An acknowledged pass is a human judgement
 * standing in for evidence, and it should never be indistinguishable from a
 * clean one.
 */
export function partitionGaps(gaps, acknowledgements) {
  const acknowledged = [];
  const outstanding = [];
  for (const gap of asArray(gaps)) {
    const match = asArray(acknowledgements).find((entry) => {
      if (entry.path !== gap.path) return false;
      if (!entry.reasonContains) return false;
      return String(gap.reason ?? '').includes(entry.reasonContains);
    });
    if (match && String(match.because ?? '').trim().length > 20) acknowledged.push({ gap, by: match });
    else outstanding.push(gap);
  }
  return { acknowledged, outstanding };
}

/**
 * The lanes a `no-new-autorun` rule watches: every lane when it names none,
 * else the ones it names, each a lane autorun knows. An empty list, or a word
 * that is no lane, is refused: a rule watching nothing passes forever.
 *
 * @param {Record<string, any>} rule
 * @returns {string[]}
 */
function autorunLanesOf(rule) {
  if (rule.lanes === undefined || rule.lanes === null) return [...AUTORUN_LANES];
  const lanes = rule.lanes;
  const unknown = Array.isArray(lanes) ? lanes.find((lane) => !AUTORUN_LANES.includes(lane)) : lanes;
  if (!Array.isArray(lanes) || lanes.length === 0 || unknown !== undefined) {
    throw new TypeError(`assert: no-new-autorun lanes must name lanes from ${AUTORUN_LANES.join(', ')}; `
      + `got ${JSON.stringify(unknown === undefined ? lanes : unknown)}`);
  }
  return lanes;
}

/**
 * The violations of `no-new-autorun`: every autorun entry in the rule's
 * lanes, one violation per fingerprint subject (file, kind, event, name,
 * detail, command), `count` the entries that share it and `sites` every line
 * they stand on. The line is the first of them; it is never the identity.
 */
function autorunViolations(autorun, lanes) {
  const bySubject = new Map();
  for (const entry of asArray(autorun.entries)) {
    if (!lanes.includes(entry.lane)) continue;
    const subject = autorunSubject(entry);
    const site = { path: entry.path, startLine: entry.line, endLine: entry.line };
    const known = bySubject.get(subject);
    if (known) {
      known.count += 1;
      known.line = Math.min(known.line, entry.line);
      if (!known.sites.some((s) => s.startLine === site.startLine)) known.sites.push(site);
      continue;
    }
    bySubject.set(subject, {
      trigger: entry.object,
      lane: entry.lane,
      path: entry.path,
      line: entry.line,
      event: entry.event ?? null,
      name: entry.name ?? null,
      detail: entry.detail ?? null,
      command: entry.command ?? null,
      count: 1,
      sites: [site],
      evidence: [entry.path],
    });
  }
  const violations = [...bySubject.values()];
  for (const violation of violations) violation.sites.sort((a, b) => a.startLine - b.startLine);
  return violations;
}

/**
 * Evaluate one rule.
 *
 * Gaps the autorun reader left are read by `no-new-autorun` alone, and only
 * those in a file that can hold one of its lanes. Every other rule reads past
 * them: a workflow anchor autorun could not follow hides no import.
 *
 * @param {Array<object>} [acknowledgements] gaps a human has examined
 * @param {{inventory: string[], entries: object[], gaps: object[]}|null} [autorun]
 *   what the autorun reader read (autorunFromGraph); null when it did not run
 * @returns {{id: string, kind: string, outcome: string, violations: Array<object>,
 *            reason: string, restsOnAcknowledgements?: number, outstandingGaps?: number,
 *            gaps?: Array<{path: string|null, reason: string|null}>}}
 */
export function evaluateRule(rule, index, incompleteness, acknowledgements = [], autorun = null) {
  if (!RULE_KINDS.includes(rule.kind)) {
    throw new TypeError(`assert: unknown rule kind ${JSON.stringify(rule.kind)}; expected one of ${RULE_KINDS.join(', ')}`);
  }
  const id = rule.id ?? derivedRuleId(rule);
  const lanes = rule.kind === 'no-new-autorun' ? autorunLanesOf(rule) : null;
  if (lanes && !autorun) {
    // Nothing was read, so nothing was found: that is not a pass.
    return { id, kind: rule.kind, outcome: OUTCOMES.UNPROVEN, violations: [], reason: AUTORUN_NOT_SCANNED };
  }
  /** @type {Array<Record<string, any>>} */
  const violations = [];
  // Every rule reads through its own scope, so a dependency rule is not
  // confused by a sequence diagram's replies.
  index = scopedIndex(index, rule.scope);

  if (rule.kind === 'forbid-dependency') {
    const from = new Set(resolveSelector(rule.from, index));
    const to = new Set(resolveSelector(rule.to, index));
    const allowed = new Set(asArray(rule.except));
    // One violation per component pair, however many relationships the model
    // holds for it. `imports` counts the import sites behind the pair, so a
    // baseline that accepted `web -> db` with two imports fails on a third.
    const pairs = new Map();
    for (const relationship of index.model.relationships ?? []) {
      if (!from.has(relationship.from) || !to.has(relationship.to)) continue;
      if (allowed.has(relationship.from)) continue;
      const key = `${relationship.from}\u0000${relationship.to}`;
      const counted = Number(relationship.metadata?.importCount);
      const imports = Number.isInteger(counted) && counted > 0
        ? counted : Math.max(1, asArray(relationship.evidenceRefs).length);
      const pair = pairs.get(key);
      if (pair) {
        pair.imports += imports;
        pair.refs.push(...relationshipRefs(relationship));
        continue;
      }
      pairs.set(key, {
        from: relationship.from,
        to: relationship.to,
        via: relationship.id ?? null,
        imports,
        refs: relationshipRefs(relationship),
      });
    }
    for (const pair of pairs.values()) {
      violations.push({
        from: pair.from,
        to: pair.to,
        via: pair.via,
        imports: pair.imports,
        evidence: [...citations(index, pair.from), ...citations(index, pair.to)],
        sites: sitesOf([...pair.refs, ...citations(index, pair.from)]),
      });
    }
  } else if (rule.kind === 'require-dependency') {
    const from = resolveSelector(rule.from, index);
    const to = new Set(resolveSelector(rule.to, index));
    for (const source of from) {
      const reaches = (index.outgoing.get(source) || []).some((r) => to.has(r.to));
      if (!reaches) {
        violations.push({
          from: source, to: rule.to, missing: true, evidence: citations(index, source), sites: sitesOf(citations(index, source)),
        });
      }
    }
  } else if (rule.kind === 'no-cycles') {
    // One violation per strongly connected component, not per elementary
    // cycle. Which elementary cycles a depth-first search reports depends on
    // edge order: adding a -> b -> c beside a <-> c can hide a <-> c from it,
    // and removing b -> c brings it back. The component is the stable fact --
    // these nodes cannot be untangled from one another -- and one elementary
    // cycle inside it is kept as the evidence a reader can follow.
    const cycles = findCycles(index);
    for (const members of stronglyConnected(index)) {
      const inside = new Set(members);
      // DFS finds a back edge inside every component with a cycle, so this
      // always finds one; the fallback exists only so a broken invariant
      // throws below rather than printing a path nobody read.
      const cycle = cycles.find((c) => c.every((node) => inside.has(node)));
      if (!cycle) throw new Error(`assert: internal error: no cycle found inside component {${members.join(', ')}}`);
      const edges = cycle.slice(0, -1).map((node, i) => (index.outgoing.get(node) || [])
        .find((relationship) => relationship.to === cycle[i + 1]));
      // Every edge inside the component, cited, so a baseline that finds the
      // component GREW can show the new member's own edges first.
      const internal = members.flatMap((node) => (index.outgoing.get(node) || [])
        .filter((relationship) => inside.has(relationship.to))
        .map((relationship) => ({ from: node, to: relationship.to, sites: sitesOf(relationshipRefs(relationship)) })));
      violations.push({
        cycle,
        members,
        edges: internal,
        evidence: members.flatMap((node) => citations(index, node)),
        sites: sitesOf([...edges.flatMap(relationshipRefs), ...cycle.flatMap((node) => citations(index, node))]),
      });
    }
  } else if (rule.kind === 'no-new-autorun') {
    violations.push(...autorunViolations(autorun, lanes));
  } else if (rule.kind === 'max-fan-in' || rule.kind === 'max-fan-out') {
    const limit = Number(rule.limit);
    if (!Number.isFinite(limit)) throw new TypeError(`assert: ${rule.kind} needs a numeric limit`);
    const edges = rule.kind === 'max-fan-in' ? index.incoming : index.outgoing;
    for (const target of resolveSelector(rule.select ?? '*', index)) {
      const degree = (edges.get(target) || []).length;
      if (degree > limit) {
        violations.push({ component: target, degree, limit, evidence: citations(index, target), sites: sitesOf(citations(index, target)) });
      }
    }
  }

  // The gaps that could hide this rule's violation. For no-new-autorun, the
  // autorun reader's own, in a file that can hold one of its lanes; for every
  // other rule, the scan's gaps less the autorun reader's.
  let complete;
  let gaps;
  if (lanes) {
    gaps = asArray(autorun.gaps).filter((gap) => lanesOfAutorunFile(String(gap?.path ?? '')).some((lane) => lanes.includes(lane)));
    complete = gaps.length === 0;
  } else {
    const all = asArray(incompleteness.gaps);
    gaps = all.filter((gap) => gap?.adapter !== 'autorun');
    complete = incompleteness.complete || (all.length > 0 && gaps.length === 0);
  }
  const { acknowledged, outstanding } = complete ? { acknowledged: [], outstanding: [] } : partitionGaps(gaps, acknowledgements);
  // `outstandingGaps`, on every result: the unacknowledged gaps that could
  // hide THIS rule's violation. A baseline confirms a recorded violation of
  // this rule fixed only when it is 0, so a gap no other rule reads (an
  // autorun gap, for a dependency rule) never holds that back.

  if (violations.length > 0) {
    // A stable identity per violation, for baselines and code scanning. It
    // names what is violated, never a line, so an unrelated edit leaves it be.
    for (const violation of violations) violation.fingerprint = fingerprintViolation(id, rule.kind, violation);
    return { id, kind: rule.kind, outcome: OUTCOMES.FAIL, violations, reason: `${violations.length} violation(s)`,
      outstandingGaps: outstanding.length };
  }
  if (!complete) {
    if (outstanding.length > 0) {
      // The heart of this module. No violations found is not the same as no
      // violations, and the difference is exactly the unread files.
      return {
        id,
        kind: rule.kind,
        outcome: OUTCOMES.UNPROVEN,
        violations: [],
        reason: `No violation found, but ${outstanding.length} file(s) could not be analysed and are `
          + 'not acknowledged, so this rule has not been shown to hold.',
        outstandingGaps: outstanding.length,
        // Which ones: this rule's own (for no-new-autorun, the autorun gaps in
        // its lanes), so a reader such as SARIF points at them, not at the scan's.
        gaps: outstanding.map((gap) => ({ path: gap?.path ?? null, reason: gap?.reason ?? null })),
      };
    }
    // Every gap is acknowledged. This passes, and says what it rests on: a
    // human judgement standing in for evidence must never look like a clean
    // scan.
    return {
      id,
      kind: rule.kind,
      outcome: OUTCOMES.PASS,
      violations: [],
      restsOnAcknowledgements: acknowledged.length,
      reason: `No violation. ${acknowledged.length} unread file(s) are acknowledged as unable to hide `
        + 'one; this rests on that judgement, not on a complete scan.',
      outstandingGaps: 0,
    };
  }
  return { id, kind: rule.kind, outcome: OUTCOMES.PASS, violations: [], reason: 'No violation, over a complete scan.', outstandingGaps: 0 };
}

/**
 * The id a rule is known by when its file gives none, derived from what it
 * says rather than where it sits: `forbid-dependency:web->kind:database`,
 * `max-fan-out:kind:external`, `no-cycles` (plus `@<diagramType>` when
 * scoped), `no-new-autorun` or `no-new-autorun:ci,install` (its lanes,
 * sorted). Reordering the file never changes it, so a baseline keyed on it
 * survives a reorder. A rule file that never wrote ids keeps working: two
 * id-less rules of one kind are two ids, not a collision.
 *
 * @param {Record<string, any>} rule
 * @returns {string}
 */
export function derivedRuleId(rule) {
  const kind = String(rule?.kind ?? 'rule');
  const scope = rule?.scope?.diagramType ? `@${rule.scope.diagramType}` : '';
  const except = Array.isArray(rule?.except) && rule.except.length
    ? ` except ${[...rule.except].map(String).sort().join(',')}` : '';
  if (kind === 'forbid-dependency' || kind === 'require-dependency') {
    return `${kind}:${rule.from ?? '*'}->${rule.to ?? '*'}${except}${scope}`;
  }
  if (kind === 'max-fan-in' || kind === 'max-fan-out') return `${kind}:${rule.select ?? '*'}${scope}`;
  if (kind === 'no-new-autorun') {
    return Array.isArray(rule.lanes) && rule.lanes.length ? `${kind}:${[...rule.lanes].map(String).sort().join(',')}` : kind;
  }
  return `${kind}${scope}`;
}

/**
 * Every rule's id, in rule order.
 *
 * An id the file WROTE must be unique: two rules sharing one would share one
 * baseline namespace and one SARIF rule, so a baseline for one would silence
 * the other, and that is refused. An id-less rule gets derivedRuleId(); two
 * id-less rules that say exactly the same thing (or one that derives an id a
 * written id already uses) get `#2`, `#3` in file order -- the one place
 * order can matter, and only for rules that are otherwise identical.
 *
 * @param {Array<Record<string, any>>} rules
 * @returns {string[]}
 */
export function ruleIds(rules) {
  const written = new Set();
  for (const rule of rules) {
    if (rule?.id === undefined || rule?.id === null) continue;
    const id = String(rule.id);
    if (written.has(id)) {
      throw new TypeError(`assert: two rules share the id ${JSON.stringify(id)}; give each rule its own "id".`);
    }
    written.add(id);
  }
  const used = new Set(written);
  return rules.map((rule) => {
    if (rule?.id !== undefined && rule?.id !== null) return String(rule.id);
    const base = derivedRuleId(rule);
    let id = base;
    for (let n = 2; used.has(id); n += 1) id = `${base}#${n}`;
    used.add(id);
    return id;
  });
}

/**
 * Evaluate every rule against a model.
 *
 * @param {object} options
 * @param {object} options.index from indexModel(); it carries the model
 * @param {object} options.incompleteness from incompletenessFor()
 * @param {Array<object>} options.rules
 * @param {Array<object>} [options.acknowledgements] gaps a human has examined
 * @param {boolean} [options.allowUnproven] treat unproven as tolerable
 * @param {{inventory: string[], entries: object[], gaps: object[]}|null} [options.autorun] for no-new-autorun
 * @returns {object}
 */
export function assertRules({ index, incompleteness, rules, acknowledgements = [], allowUnproven = false, autorun = null }) {
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new TypeError('assert: at least one rule is required; a rule file with no rules asserts nothing');
  }
  const ids = ruleIds(rules);
  const results = rules.map((rule, i) => evaluateRule({ ...rule, id: ids[i] }, index, incompleteness, acknowledgements, autorun));
  const counted = (outcome) => results.filter((r) => r.outcome === outcome).length;
  const failed = counted(OUTCOMES.FAIL);
  const unproven = counted(OUTCOMES.UNPROVEN);

  return {
    schemaVersion: 1,
    total: rules.length,
    passed: counted(OUTCOMES.PASS),
    failed,
    unproven,
    // Unproven fails by default. Making it pass would let an unread file turn
    // an unchecked rule into a green check, and green checks are acted on.
    ok: failed === 0 && (allowUnproven || unproven === 0),
    allowUnproven,
    // Gaps no acknowledgement covers. A baseline reads it: a recorded
    // violation that is no longer found is confirmed fixed only when this is 0.
    outstandingGaps: incompleteness.complete ? 0
      : partitionGaps(incompleteness.gaps, acknowledgements).outstanding.length,
    // Counted in RULES, not gap-instances. Summing the gaps across rules gave
    // 16 for eight gaps and two rules, which is a number nobody can act on.
    acknowledged: results.filter((r) => (r.restsOnAcknowledgements ?? 0) > 0).length,
    incompleteness,
    results,
  };
}
