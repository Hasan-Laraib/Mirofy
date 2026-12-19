// The architecture delta between two revisions of one repository (row 6.40).
//
// Drift (row 6.17) answers "which FACTS changed". A reviewer reads a pull
// request as a picture, though, and a list of facts does not say where on the
// diagram the change sits. This merges the base and head models into one
// diagram where every component and relationship is added, removed, changed or
// unchanged -- and every one of those states cites the evidence that caused it,
// at the revision it came from: a removal cites the base, an addition the head,
// a change both.
//
// IDENTITY IS NEVER GUESSED. A component is the same component on both sides
// only when its id is: a package name, or a module's directory. Nothing is
// matched on similarity. A package renamed in place is shown as one removal and
// one addition, and when the two cite the same file that is recorded as a Gap
// saying so -- Mirofy states the coincidence and does not claim the rename. A
// relationship's identity is its endpoints, so a relationship whose endpoint
// moved is, equally, one removal and one addition.
//
// What "changed" means is narrow on purpose. A label, a kind, or the SET OF
// FILES that evidence the thing. Line numbers are cited but not compared: every
// edit above an import moves its line, and reporting each of those as a change
// would bury the one that matters. The citations still carry the exact lines on
// each side, so nothing is hidden by not comparing them.
//
// Like drift, this states and does not judge: no score, no risk label, no
// merge recommendation.

const asArray = (value) => (Array.isArray(value) ? value : []);
const codepoint = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const byId = (left, right) => codepoint(String(left.id), String(right.id));

export const DELTA_STATUSES = Object.freeze(['added', 'removed', 'changed', 'unchanged']);

export const DELTA_CLAIM = 'What the evidence says differently between two revisions, drawn on one diagram. '
  + 'This is not a risk score, not a merge recommendation, and not a claim that anything is safe.';

/** The first twelve characters of a revision, for display. The JSON keeps all of it. */
export const shortRevision = (revision) => String(revision ?? '').slice(0, 12);

/**
 * One citation, pinned to the side it came from.
 *
 * @param {{path?: string, line?: number, end_line?: number, lines?: number[]}} ref
 * @param {'base'|'head'} side
 * @param {string|null} revision
 */
function cite(ref, side, revision) {
  const line = Array.isArray(ref.lines) ? ref.lines[0] : ref.line;
  const endLine = Array.isArray(ref.lines) ? ref.lines[1] : ref.end_line;
  const at = revision ? `@${shortRevision(revision)}` : '';
  return {
    path: ref.path,
    ...(Number.isInteger(line) ? { line } : {}),
    ...(Number.isInteger(endLine) && endLine !== line ? { endLine } : {}),
    side,
    revision: revision ?? null,
    ref: `${ref.path}${Number.isInteger(line) ? `:${line}` : ''}${at}`,
  };
}

/** Every citation for a model entry, de-duplicated and in path-then-line order. */
function citationsOf(entry, side, revision) {
  const refs = asArray(entry?.evidenceRefs).length ? asArray(entry.evidenceRefs) : asArray(entry?.sources);
  const seen = new Set();
  const out = [];
  for (const ref of refs) {
    if (!ref || typeof ref.path !== 'string' || !ref.path) continue;
    const citation = cite(ref, side, revision);
    const key = `${citation.path}\u0000${citation.line ?? ''}\u0000${citation.endLine ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(citation);
  }
  return out.sort((left, right) => codepoint(left.path, right.path) || (left.line ?? 0) - (right.line ?? 0));
}

const filesOf = (citations) => [...new Set(citations.map((citation) => citation.path))].sort(codepoint);

const labelOf = (entry) => String(asArray(entry?.labels)[0] ?? entry?.label ?? entry?.id ?? '');

function sideOf(entry, side, revision, extra = {}) {
  if (!entry) return null;
  return {
    label: labelOf(entry),
    kind: entry.kind ?? null,
    ...extra,
    evidence: citationsOf(entry, side, revision),
  };
}

/**
 * What differs between two sides of one entity, field by field.
 *
 * @returns {Array<object>} empty when nothing the delta compares has changed
 */
function changesBetween(before, after, fields) {
  const changes = [];
  for (const field of fields) {
    // The repository-root module is labelled with the CHECKOUT's directory
    // name (model/bin/model.mjs), which is where the scan ran, not anything in
    // the repository. Two checkouts of one repository differ there for free.
    if (field === 'label' && before.repositoryRoot && after.repositoryRoot) continue;
    if (before[field] !== after[field]) changes.push({ field, base: before[field], head: after[field] });
  }
  const beforeFiles = filesOf(before.evidence);
  const afterFiles = filesOf(after.evidence);
  const gained = afterFiles.filter((file) => !beforeFiles.includes(file));
  const lost = beforeFiles.filter((file) => !afterFiles.includes(file));
  if (gained.length || lost.length) changes.push({ field: 'evidence', added: gained, removed: lost });
  return changes;
}

function compareSets(baseMap, headMap, describe, fields, revisions) {
  const entries = [];
  const ids = [...new Set([...baseMap.keys(), ...headMap.keys()])].sort(codepoint);
  for (const id of ids) {
    const before = describe(baseMap.get(id), 'base', revisions.base);
    const after = describe(headMap.get(id), 'head', revisions.head);
    const identity = baseMap.get(id) ?? headMap.get(id);
    const common = { id, ...(identity.from !== undefined ? { from: identity.from, to: identity.to } : {}) };
    if (!before) entries.push({ ...common, status: 'added', changes: [], base: null, head: after });
    else if (!after) entries.push({ ...common, status: 'removed', changes: [], base: before, head: null });
    else {
      const changes = changesBetween(before, after, fields);
      entries.push({ ...common, status: changes.length ? 'changed' : 'unchanged', changes, base: before, head: after });
    }
  }
  return entries;
}

function tally(entries) {
  const counts = Object.fromEntries(DELTA_STATUSES.map((status) => [status, 0]));
  for (const entry of entries) counts[entry.status] += 1;
  return counts;
}

/** Relationship identity: its endpoints. A moved endpoint is a new relationship. */
const relationshipKey = (relationship) => `${relationship.from} -> ${relationship.to}`;

function indexBy(entries, keyOf) {
  const map = new Map();
  const duplicates = [];
  for (const entry of asArray(entries)) {
    const key = keyOf(entry);
    if (map.has(key)) duplicates.push(key);
    else map.set(key, entry);
  }
  return { map, duplicates };
}

/**
 * The gaps a delta records instead of guessing.
 */
function deltaGaps({ components, relationships, baseComponents, headComponents, baseGaps, headGaps }) {
  /** @type {Array<{code: string, message: string, ids?: string[], paths?: string[]}>} */
  const gaps = [];

  // A repository with one package is modelled by module; with two or more, by
  // package (model/src/derive.mjs). Crossing that line between the revisions
  // changes what a component IS, so most of the diagram reads as removed and
  // added. That is the true answer, and it needs saying.
  const granularity = (map) => {
    const kinds = new Set([...map.values()].map((component) => component.kind).filter((kind) => kind !== 'external'));
    if (kinds.has('package') && !kinds.has('module')) return 'package';
    if (kinds.has('module') && !kinds.has('package')) return 'module';
    return kinds.size ? 'mixed' : 'empty';
  };
  const baseGranularity = granularity(baseComponents);
  const headGranularity = granularity(headComponents);
  // One side with no components at all is not a system that lost every part:
  // it is a model that drew nothing (no package manifest left to read, no
  // import between two modules). Calling everything on the other side removed
  // or added would claim what the evidence does not show.
  const emptySide = baseComponents.size === 0 && headComponents.size > 0 ? 'base'
    : headComponents.size === 0 && baseComponents.size > 0 ? 'head' : null;
  if (emptySide) {
    gaps.push({
      code: 'delta/side-empty',
      message: `The ${emptySide} model has no components, so every component on the other side shows as `
        + `${emptySide === 'head' ? 'removed' : 'added'}. That means the model of the ${emptySide} drew nothing, `
        + 'not that the code is gone: check that revision\'s scan before reading the changes as real.',
    });
  }
  if (baseGranularity !== headGranularity && baseGranularity !== 'empty' && headGranularity !== 'empty') {
    gaps.push({
      code: 'delta/granularity-changed',
      message: `The base is modelled by ${baseGranularity} and the head by ${headGranularity}, so components on the two `
        + 'sides are different kinds of thing. They are shown as removed and added, not matched.',
    });
  }

  // A removal and an addition citing the same file is what a rename looks
  // like, and also what two unrelated packages sharing a manifest look like.
  // Which one it is cannot be read off the evidence, so it is not decided.
  const removed = components.filter((entry) => entry.status === 'removed');
  const added = components.filter((entry) => entry.status === 'added');
  for (const gone of removed) {
    const goneFiles = filesOf(gone.base.evidence);
    for (const arrived of added) {
      const shared = filesOf(arrived.head.evidence).filter((file) => goneFiles.includes(file));
      if (!shared.length) continue;
      gaps.push({
        code: 'delta/unmatched-identity',
        message: `${gone.id} (base) and ${arrived.id} (head) both cite ${shared.join(', ')}. Their ids differ, so `
          + 'they are shown as one removal and one addition. Mirofy does not claim a rename.',
        ids: [gone.id, arrived.id],
        paths: shared,
      });
    }
  }

  // A removal, or a change that LOST evidence files, is what an unread file
  // looks like from the outside -- for a relationship most of all, since one
  // unreadable importing file is enough to make an edge vanish.
  const lostEvidence = (entry) => entry.status === 'changed'
    && entry.changes.some((change) => change.field === 'evidence' && change.removed.length > 0);
  const affected = [...components, ...relationships].filter((entry) => entry.status === 'removed' || lostEvidence(entry));
  if ((baseGaps > 0 || headGaps > 0) && affected.length > 0) {
    gaps.push({
      code: 'delta/unread-files',
      message: `The base scan recorded ${baseGaps} gap(s) and the head scan ${headGaps} gap(s). ${affected.length} removal(s) `
        + 'or loss(es) of evidence may be a file the scanner could not read rather than a real change.',
      ids: affected.map((entry) => entry.id).sort(codepoint),
    });
  }
  return gaps.sort((left, right) => codepoint(left.code, right.code) || codepoint(left.message, right.message));
}

/**
 * A remote URL with any credentials taken out. `https://user:token@host/o/r`
 * is what a CI checkout often leaves in .git/config, and the delta writes the
 * repository URL into JSON, HTML and markdown. Only the conventional `git`
 * ssh user survives, because forges name repositories by it and it is no secret.
 */
export function withoutCredentials(remote) {
  const raw = String(remote ?? '').trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let url;
    try { url = new URL(raw); } catch { return null; }
    url.password = '';
    if (!(url.protocol === 'ssh:' && url.username === 'git')) url.username = '';
    return url.href;
  }
  // scp-style: [user@]host:path. Anything before the last @ of the host part is
  // userinfo; keep it only when it is the plain `git` user.
  const scp = /^([^/:]+)@([^/:@]+):(.*)$/.exec(raw);
  if (scp) return scp[1] === 'git' ? raw : `${scp[2]}:${scp[3]}`;
  if (raw.includes('@')) return null;
  return raw;
}

/**
 * Compare two models of one repository.
 *
 * @param {{model: object, revision?: string|null, gaps?: number}} base
 * @param {{model: object, revision?: string|null, gaps?: number}} head
 * @param {{repository?: string|null}} [options]
 * @returns {object} the delta model; see docs/github-action.md for its shape
 */
export function repositoryDelta(base, head, { repository = null } = {}) {
  repository = withoutCredentials(repository);
  if (!base?.model || !head?.model) throw new TypeError('repositoryDelta: a base and a head model are required');
  const revisions = { base: base.revision ?? null, head: head.revision ?? null };

  const baseComponents = indexBy(base.model.components, (component) => component.id);
  const headComponents = indexBy(head.model.components, (component) => component.id);
  const baseRelationships = indexBy(base.model.relationships, relationshipKey);
  const headRelationships = indexBy(head.model.relationships, relationshipKey);

  const components = compareSets(baseComponents.map, headComponents.map,
    (entry, side, revision) => sideOf(entry, side, revision,
      entry?.metadata?.repositoryRoot ? { repositoryRoot: true } : {}), ['label', 'kind'], revisions);
  const relationships = compareSets(baseRelationships.map, headRelationships.map,
    (entry, side, revision) => sideOf(entry, side, revision,
      Number.isInteger(entry?.metadata?.importCount) ? { imports: entry.metadata.importCount } : {}),
    ['label', 'kind'], revisions);

  const baseGaps = Number(base.gaps) || 0;
  const headGaps = Number(head.gaps) || 0;
  const gaps = deltaGaps({
    components, relationships, baseComponents: baseComponents.map, headComponents: headComponents.map, baseGaps, headGaps,
  });
  for (const { side, index, what } of [
    { side: 'base', index: baseComponents, what: 'component id(s)' },
    { side: 'head', index: headComponents, what: 'component id(s)' },
    { side: 'base', index: baseRelationships, what: 'relationship endpoint pair(s)' },
    { side: 'head', index: headRelationships, what: 'relationship endpoint pair(s)' },
  ]) {
    if (index.duplicates.length) {
      gaps.push({
        code: 'delta/duplicate-id',
        message: `The ${side} model holds ${new Set(index.duplicates).size} duplicate ${what}; only the first of each is compared.`,
        ids: [...new Set(index.duplicates)].sort(codepoint),
      });
    }
  }
  gaps.sort((left, right) => codepoint(left.code, right.code) || codepoint(left.message, right.message));

  return {
    schemaVersion: 1,
    kind: 'architecture-delta',
    repository,
    base: {
      revision: revisions.base,
      components: baseComponents.map.size,
      relationships: baseRelationships.map.size,
      scanGaps: baseGaps,
    },
    head: {
      revision: revisions.head,
      components: headComponents.map.size,
      relationships: headRelationships.map.size,
      scanGaps: headGaps,
    },
    identity: {
      components: 'model component id (package name or module directory); never matched by similarity',
      relationships: 'endpoints (from -> to); a moved endpoint is a removal and an addition',
      changed: 'label, kind, or the set of files cited as evidence; line numbers are cited, not compared',
    },
    summary: { components: tally(components), relationships: tally(relationships) },
    components: components.sort(byId),
    relationships: relationships.sort(byId),
    gaps,
    claim: DELTA_CLAIM,
  };
}

/** Did anything change at all? */
export function deltaChanged(delta) {
  const moved = (counts) => counts.added + counts.removed + counts.changed;
  return moved(delta.summary.components) + moved(delta.summary.relationships) > 0;
}

/**
 * Choose what to draw.
 *
 * A delta of a large repository cannot draw everything, and the budget is a
 * cap. What changed is drawn first, then the endpoints of changed
 * relationships, then unchanged components by how connected they are inside
 * the system. Anything changed that the budget could not hold is returned in
 * `omitted` with its reason: the change list still names it, and says it is
 * not on the diagram.
 *
 * @param {object} delta what repositoryDelta returns
 * @param {{budget?: number}} [options]
 */
export function selectDrawn(delta, { budget = 24 } = {}) {
  const components = new Map(delta.components.map((entry) => [entry.id, entry]));
  const isExternal = (id) => {
    const entry = components.get(id);
    return (entry?.head ?? entry?.base)?.kind === 'external';
  };
  const degree = new Map();
  for (const relationship of delta.relationships) {
    if (isExternal(relationship.from) || isExternal(relationship.to)) continue;
    for (const id of [relationship.from, relationship.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
  }

  const order = [];
  const push = (id) => { if (components.has(id) && !order.includes(id)) order.push(id); };
  for (const entry of delta.components) if (entry.status !== 'unchanged') push(entry.id);
  for (const relationship of delta.relationships) {
    if (relationship.status === 'unchanged') continue;
    push(relationship.from);
    push(relationship.to);
  }
  const unchanged = delta.components
    .filter((entry) => entry.status === 'unchanged' && !isExternal(entry.id) && (degree.get(entry.id) ?? 0) > 0)
    .sort((left, right) => (degree.get(right.id) - degree.get(left.id)) || codepoint(left.id, right.id));
  for (const entry of unchanged) push(entry.id);

  const drawn = new Set(order.slice(0, Math.max(0, budget)));
  const omitted = [];
  for (const entry of delta.components) {
    if (entry.status !== 'unchanged' && !drawn.has(entry.id)) omitted.push({ kind: 'component', id: entry.id, reason: 'budget' });
  }
  const edges = delta.relationships.filter((relationship) => drawn.has(relationship.from) && drawn.has(relationship.to));
  for (const relationship of delta.relationships) {
    if (relationship.status !== 'unchanged' && !edges.includes(relationship)) {
      omitted.push({ kind: 'relationship', id: relationship.id, reason: 'budget' });
    }
  }
  return {
    budget,
    nodes: delta.components.filter((entry) => drawn.has(entry.id)),
    edges,
    omitted,
  };
}

/** The label a delta entry is drawn with: the head's, or the base's when it is gone. */
export const entryLabel = (entry) => (entry.head ?? entry.base)?.label ?? entry.id;

export const STATUS_MARK = Object.freeze({ added: '+', removed: '\u2212', changed: '~', unchanged: '' });

/**
 * A Mermaid flowchart of the delta, for a pull-request comment.
 *
 * GitHub renders a ```mermaid block in a comment with no image hosting, no
 * extra permission and nothing fetched, which is what makes it usable from an
 * Action whose token can only comment. Every state is said twice, by a mark in
 * the label and by line style, so colour is never the only cue.
 *
 * The text comes from the repository under review. Each label is quoted, and
 * letters, digits and marks in any script are kept as they are; every other
 * character outside a small inert set is written as a Mermaid entity code
 * (`#34;` for a quote), which Mermaid draws as the character but can never
 * read as syntax. So a label cannot close its box, start a `click`, carry a
 * URL or an `@` mention, and no name is mangled into underscores.
 *
 * @param {object} delta
 * @param {{budget?: number}} [options]
 */
export function deltaMermaid(delta, { budget = 24 } = {}) {
  const { nodes, edges } = selectDrawn(delta, { budget });
  const safe = (value) => [...String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')].slice(0, 60)
    .map((char) => (/^[\p{L}\p{M}\p{N} ._/+~=-]$/u.test(char) ? char : `#${char.codePointAt(0)};`)).join('');
  const ids = new Map(nodes.map((entry, index) => [entry.id, `n${index + 1}`]));
  const lines = ['flowchart LR'];
  for (const entry of nodes) {
    const mark = STATUS_MARK[entry.status];
    lines.push(`  ${ids.get(entry.id)}["${mark ? `${mark} ` : ''}${safe(entryLabel(entry))}"]`);
  }
  const linkStyles = [];
  edges.forEach((edge, index) => {
    const from = ids.get(edge.from);
    const to = ids.get(edge.to);
    const mark = STATUS_MARK[edge.status];
    const arrow = edge.status === 'removed' ? '-.->' : edge.status === 'added' ? '==>' : '-->';
    lines.push(`  ${from} ${arrow}${mark ? `|${mark}|` : ''} ${to}`);
    if (edge.status !== 'unchanged') linkStyles.push(`  linkStyle ${index} stroke:${MERMAID_COLOURS[edge.status]},stroke-width:3px${MERMAID_DASH[edge.status]}`);
  });
  lines.push(
    `  classDef added stroke:${MERMAID_COLOURS.added},stroke-width:3px`,
    `  classDef removed stroke:${MERMAID_COLOURS.removed},stroke-width:3px,stroke-dasharray:6 4`,
    `  classDef changed stroke:${MERMAID_COLOURS.changed},stroke-width:3px,stroke-dasharray:2 3`,
  );
  for (const status of ['added', 'removed', 'changed']) {
    const members = nodes.filter((entry) => entry.status === status).map((entry) => ids.get(entry.id));
    if (members.length) lines.push(`  class ${members.join(',')} ${status}`);
  }
  lines.push(...linkStyles);
  return lines.join('\n');
}

// Mid-tone hues that hold 3:1 against both GitHub's light and dark canvas
// (row 6.41 measures them); the mark in the label carries the meaning anyway.
// One line style per state, the same for boxes and arrows: heavy, dashed, dotted.
const MERMAID_DASH = Object.freeze({ added: '', removed: ',stroke-dasharray:6 4', changed: ',stroke-dasharray:2 3' });

export const MERMAID_COLOURS = Object.freeze({ added: '#1f883d', removed: '#cf222e', changed: '#9a6700' });
