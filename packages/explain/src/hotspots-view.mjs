// The two ways a hotspot report is read: as text in a terminal (and by an
// agent over MCP), and as an architecture diagram in one offline HTML file.
//
// Both are views of the report and add nothing to it. The diagram in
// particular is built with the existing architecture type and its existing
// dashed connection variant, rather than a new overlay in the viewer: a new
// visual vocabulary would need its own contrast proof in both themes, and the
// one already proved (conformance row 4.18) says everything this needs.

import { viewToDocument } from '../../layout/src/document.mjs';

const NEWLINE = String.fromCharCode(10);
const short = (sha) => String(sha ?? '').slice(0, 7);
const pad = (value, width) => String(value).padStart(width);
const fixed = (value) => Number(value).toFixed(4);

const LINK_WORDS = {
  file: 'imports',
  'same-package': 'same package',
  package: 'package import',
  component: 'via components',
  unknown: 'unknown',
  none: 'HIDDEN',
};

/**
 * A plain-text report: the window, the formula, the ranking, the coupling and
 * every gap. The formula is printed every time, because a score nobody can
 * recompute is a score nobody should act on.
 *
 * @param {ReturnType<import('./hotspots.mjs').analyseHotspots>} report
 * @param {{top?: number}} [options]
 */
export function renderHotspotsText(report, { top = 10 } = {}) {
  const lines = [];
  const { window } = report;
  lines.push(`hotspots at ${short(report.revision)}: ${window.commits} commit(s) in the window`
    + (window.range ? ` ${window.oldest.date.slice(0, 10)} .. ${window.newest.date.slice(0, 10)} (${window.range})` : '')
    + `, --since ${window.since}${window.cutoff ? ` = after ${window.cutoff.slice(0, 10)}, counted back from the revision` : ''}`);
  lines.push('');
  lines.push(`score = churn × complexity × reach, each relative to the highest ranked item`);
  lines.push(`  churn      ${report.formula.churn}`);
  lines.push(`  complexity ${report.formula.complexity}`);
  lines.push(`             ${report.formula.whitespaceComplexity}`);
  lines.push(`  reach      ${report.formula.reach}`);
  lines.push('');

  if (window.commits === 0) {
    lines.push('No commits in the window, so nothing changed and nothing is ranked. Widen --since.');
  }

  if (report.files.length) {
    lines.push(`Files: ${Math.min(top, report.files.length)} of ${report.files.length} ranked `
      + `(${report.scope.sourceFiles} source file(s) in scope)`);
    lines.push(' rank   score  revs   +lines   -lines  complexity    loc  fan-in  file  [commits counted]');
    for (const item of report.files.slice(0, top)) {
      lines.push(`${pad(item.rank, 5)}  ${fixed(item.score)}  ${pad(item.revisions, 4)}  ${pad(item.linesAdded, 7)}  `
        + `${pad(item.linesDeleted, 7)}  ${pad(item.complexity, 10)}  ${pad(item.loc, 5)}  ${pad(item.fanIn, 6)}  `
        + `${item.path}  [${short(item.firstCommit)}..${short(item.lastCommit)}]`);
    }
    lines.push('');
  }

  if (report.components.length) {
    lines.push(`Components: ${Math.min(top, report.components.length)} of ${report.components.length} ranked`);
    lines.push(' rank   score  revs  complexity  fan-in  files  component');
    for (const item of report.components.slice(0, top)) {
      lines.push(`${pad(item.rank, 5)}  ${fixed(item.score)}  ${pad(item.revisions, 4)}  ${pad(item.complexity, 10)}  `
        + `${pad(item.fanIn, 6)}  ${pad(item.filesChanged, 5)}  ${item.id}`);
    }
    lines.push('');
  }

  const t = report.thresholds;
  const coupled = report.coupling.files;
  const hidden = coupled.filter((pair) => pair.hidden);
  lines.push(`Change coupling: ${coupled.length} file pair(s), ${hidden.length} with no direct dependency the scan could have seen (HIDDEN). `
    + `At least ${t.minSharedRevisions} shared commits, ${t.minCouplingRevisions} revisions each, ${t.minCouplingDegree}% degree; `
    + `commits over ${t.maxChangeset} files ignored.`);
  if (coupled.length) {
    lines.push(' degree  shared  link            pair');
    // Hidden pairs first: they are the finding a dependency graph cannot give.
    const ordered = [...hidden, ...coupled.filter((pair) => !pair.hidden)].slice(0, top);
    for (const pair of ordered) {
      lines.push(`${pad(`${pair.degree}%`, 7)}  ${pad(pair.shared, 6)}  ${LINK_WORDS[pair.staticLink].padEnd(14)}  `
        + `${pair.a} <-> ${pair.b}${pair.crossesComponents ? `  (crosses ${pair.componentA ?? 'no component'} | ${pair.componentB ?? 'no component'})` : ''}`);
    }
  }
  const componentPairs = report.coupling.components;
  if (componentPairs.length) {
    lines.push('');
    lines.push(`Component coupling: ${componentPairs.length} pair(s)`);
    for (const pair of componentPairs.slice(0, top)) {
      lines.push(`${pad(`${pair.degree}%`, 7)}  ${pad(pair.shared, 6)}  ${(pair.staticLink === 'component' ? 'imports' : LINK_WORDS[pair.staticLink]).padEnd(14)}  ${pair.a} <-> ${pair.b}`);
    }
  }
  lines.push('');

  if (report.gaps.length) {
    lines.push(`Gaps (${report.gaps.length}): what this could not establish, or chose not to count`);
    for (const gap of report.gaps) lines.push(`  ${gap.kind}: ${gap.reason}`);
    lines.push('  Every path behind these counts is listed in --format json.');
    lines.push('');
  }
  lines.push(report.claim);
  return lines.join(NEWLINE);
}

/**
 * An architecture document: the ranked components as boxes, their imports as
 * plain arrows, and their change coupling as dashed, labelled arrows.
 *
 * @param {ReturnType<import('./hotspots.mjs').analyseHotspots>} report
 * @param {{repository?: {url: string, revision: string}|null, manifests?: Map<string, string>,
 *          componentDependencies?: Array<{from: string, to: string}>, title?: string, maxComponents?: number, top?: number}} [options]
 */
export function hotspotsDocument(report, {
  repository = null, manifests = new Map(), componentDependencies = [], title, maxComponents = 12, top = 10,
} = {}) {
  const ranked = report.components.slice(0, maxComponents);
  const drawn = new Set(ranked.map((item) => item.id));
  const nodes = ranked.map((item) => ({
    id: item.id,
    label: item.id.replace(/^@[^/]+\//, ''),
    kind: 'module',
    ...(manifests.get(item.id) ? { evidenceRefs: [{ path: manifests.get(item.id) }] } : {}),
  }));
  const imports = componentDependencies
    .filter((edge) => drawn.has(edge.from) && drawn.has(edge.to) && edge.from !== edge.to)
    .map((edge) => ({ from: edge.from, to: edge.to, label: 'imports' }));
  const coupling = report.coupling.components
    .filter((pair) => drawn.has(pair.a) && drawn.has(pair.b))
    .map((pair) => ({ from: pair.a, to: pair.b,
      label: `${pair.hidden ? 'hidden ' : ''}co-change ${pair.degree}%` }));
  const view = { type: 'architecture', nodes, edges: [...imports, ...coupling] };
  const { document } = viewToDocument(view, {
    repository,
    title: title ?? `Hotspots at ${short(report.revision)}`,
  });

  // The layout keeps edge order, so the coupling arrows are the tail of the list.
  document.connections.forEach((connection, index) => {
    if (index >= imports.length) {
      connection.variant = 'dashed';
      connection.label = coupling[index - imports.length].label;
    } else {
      // Said once, in the subtitle: every solid arrow is an import.
      delete connection.label;
    }
  });
  const byId = new Map(ranked.map((item) => [item.id, item]));
  for (const [index, component] of document.components.entries()) {
    const item = byId.get(nodes[index].id);
    component.sublabel = `${item.revisions} commits · score ${fixed(item.score)}`;
    component.tag = `hotspot #${item.rank}`;
  }

  const window = report.window;
  document.meta.subtitle = `${window.commits} commits ${window.range ?? ''}; solid arrows: imports; dashed: changed together`;
  // Kept short on purpose: the page has to fit a laptop screen, and the full
  // lists -- every ranked file, every pair, every path behind a gap -- are in
  // hotspots.json beside it and in `--format text`.
  const CARD_ITEMS = Math.min(5, top);
  const basename = (file) => file.slice(file.lastIndexOf('/') + 1);
  document.cards = [
    {
      dot: 'rose',
      title: 'Top file hotspots',
      items: report.files.slice(0, CARD_ITEMS).map((item) => `#${item.rank} ${basename(item.path)}: `
        + `${item.revisions} commits, fan-in ${item.fanIn}, score ${fixed(item.score)}`),
    },
    {
      dot: 'amber',
      title: 'Hidden coupling',
      items: report.coupling.files.filter((pair) => pair.hidden).slice(0, CARD_ITEMS)
        .map((pair) => `${basename(pair.a)} ⇄ ${basename(pair.b)}: ${pair.shared} commits, ${pair.degree}%`),
    },
    {
      dot: 'slate',
      title: 'How it is computed',
      items: ['score = churn × complexity × reach', 'complexity: indentation, not cyclomatic',
        `${report.gaps.length} gap(s) listed in hotspots.json`],
    },
  ].filter((card) => card.items.length > 0);
  return document;
}
