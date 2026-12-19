// The ways an impact report is read: as text in a terminal (and by an agent
// over MCP), as Markdown in a pull-request comment, and as an architecture
// diagram in one offline HTML file.
//
// All three are views of the report and add nothing to it -- no score, no
// "risk", no colour that means danger. The diagram is an ordinary
// architecture document: changed and reached components are named by their
// tag and sublabel, and the one connection variant it uses (dashed, for a
// component edge the file-level walk did not confirm) is the variant row 4.18
// already proves in both themes.

import { viewToDocument } from '../../layout/src/document.mjs';

const NEWLINE = String.fromCharCode(10);
const STATUS_LETTER = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C', 'type-changed': 'T', unmerged: 'U', given: '·' };
const shortLabel = (label) => (/^[0-9a-f]{40,64}$/.test(String(label)) ? String(label).slice(0, 12) : String(label));

/** `a.mjs:4 → b.mjs:9 → changed.mjs`: each link is the file and line of one import. */
function chainText(chain) {
  if (!chain.length) return '';
  return [...chain.map((edge) => `${edge.from}:${edge.line ?? '?'}`), chain[chain.length - 1].to].join(' → ');
}

function rangeText(report) {
  const range = report.range ?? {};
  const at = shortLabel(report.head.label);
  if (range.mode === 'refs') {
    return `${String(range.mergeBase).slice(0, 12)}..${String(range.headSha).slice(0, 12)} `
      + `(merge-base of ${range.base}${range.baseDefaulted ? ', the default branch,' : ''} and ${range.head})`;
  }
  if (range.mode === 'staged') return `the index against HEAD ${String(range.baseSha).slice(0, 12)}`;
  if (range.mode === 'working-tree') return `the working tree against HEAD ${String(range.baseSha).slice(0, 12)}`;
  return `${report.changed.length} named file(s) at ${at}`;
}

/**
 * A plain-text report, ranked by depth then path.
 *
 * @param {ReturnType<import('./impact.mjs').analyseImpact>} report
 * @param {{top?: number}} [options] how many items each list shows; JSON has them all
 */
export function renderImpactText(report, { top = 40 } = {}) {
  const lines = [];
  const at = shortLabel(report.head.label);
  const s = report.summary;
  const more = (shown, total, what) => (total > shown ? [`  … ${total - shown} more ${what} in --format json`] : []);
  lines.push(`impact of ${rangeText(report)}`);
  lines.push(`  head scanned at ${at}${report.base ? `, base at ${shortLabel(report.base.label)}` : ''}; every link below is file:line of an import, at the side named`);
  lines.push(`  ${s.changed} changed, ${s.reached} file(s) reached${s.maxDepth ? ` (depth ≤ ${s.maxDepth})` : ''}, `
    + `${s.impactedComponents} component(s) reached beyond the ${s.changedComponents} changed, ${s.tests} test(s), `
    + `${s.cycles} cycle(s), ${s.mayAlsoAffect} may-also-affect, ${s.gaps} gap(s)`);
  lines.push('');

  if (!report.changed.length) {
    lines.push('No changed files, so nothing is reached.');
    lines.push('');
  } else {
    lines.push(`Changed (${report.changed.length}):`);
    for (const entry of report.changed.slice(0, top)) {
      const name = entry.from ? `${entry.from} -> ${entry.path}${entry.similarity !== undefined ? ` (${entry.similarity}%)` : ''}` : entry.path;
      lines.push(`  ${STATUS_LETTER[entry.status] ?? '?'}  ${name}${entry.component ? `  [${entry.component}]` : ''}${entry.test ? '  (test)' : ''}`
        + `${entry.analysed || entry.status === 'deleted' ? '' : '  (not read by any adapter)'}`);
    }
    lines.push(...more(Math.min(top, report.changed.length), report.changed.length, 'changed file(s)'));
    lines.push('');
  }

  const c = report.components;
  if (c.changed.length || c.impacted.length || c.componentOnly.length) {
    lines.push('Components:');
    if (c.changed.length) lines.push(`  changed   ${c.changed.join(', ')}`);
    for (const entry of c.impacted.slice(0, top)) {
      lines.push(`  depth ${entry.depth}   ${entry.id}  (${entry.files} file(s) reached; first: ${entry.firstFile})`);
    }
    for (const entry of c.componentOnly.slice(0, top)) {
      lines.push(`  edge ${entry.depth}   ${entry.id}  (component edge only) imports a changed component, but no file of it reaches a changed file: `
        + entry.chain.map((link) => `${link.from} -> ${link.to}${link.cite ? ` (${shortCite(link.cite)})` : ''}`).join(', '));
    }
    lines.push('');
  }

  if (report.files.length) {
    lines.push(`Files reached by imports (${report.files.length}), @${at}:`);
    for (const file of report.files.slice(0, top)) {
      lines.push(`  d${file.depth}  ${file.path}${file.component ? `  [${file.component}]` : ''}`);
      lines.push(`       ${chainText(file.chain)}`);
    }
    lines.push(...more(Math.min(top, report.files.length), report.files.length, 'file(s)'));
    lines.push('');
  }

  if (report.removedReach.length) {
    lines.push(`Imported a deleted or renamed-away file at the base (${report.removedReach.length}), @${shortLabel(report.base.label)}:`);
    for (const file of report.removedReach.slice(0, top)) {
      lines.push(`  d${file.depth}  ${file.path}  (at the head: ${file.atHead})`);
      lines.push(`       ${chainText(file.chain)}`);
    }
    lines.push(...more(Math.min(top, report.removedReach.length), report.removedReach.length, 'file(s)'));
    lines.push('');
  }

  if (report.danglingImports.length) {
    lines.push(`Imports at the head that still name a deleted file (${report.danglingImports.length}):`);
    for (const entry of report.danglingImports.slice(0, top)) {
      lines.push(`  ${entry.path}:${entry.line}  ${JSON.stringify(entry.specifier)} -> ${entry.named} (deleted)`);
    }
    lines.push('');
  }

  lines.push(`Tests that reach a changed file by imports (${report.tests.length}) -- import reachability, not coverage:`);
  if (!report.tests.length) lines.push(`  none matched the test patterns (${report.testPatterns.length} pattern(s); see --format json)`);
  for (const test of report.tests.slice(0, top)) {
    lines.push(`  d${test.depth}  ${test.path}${test.side === 'base' ? '  (at the base)' : ''}${test.depth === 0 ? '  (changed)' : ''}`);
  }
  lines.push(...more(Math.min(top, report.tests.length), report.tests.length, 'test(s)'));
  lines.push('');

  if (report.cycles.length) {
    lines.push(`Import cycles through a changed file (${report.cycles.length}):`);
    for (const cycle of report.cycles.slice(0, top)) lines.push(`  ${chainText(cycle.chain)}`);
    lines.push('');
  }

  if (report.rules) {
    lines.push(`Rules in ${report.rules.path} that select a changed or reached component (${report.rules.touched.length} of ${report.rules.total}):`);
    for (const rule of report.rules.touched) {
      const outcome = rule.base ? `${rule.base.outcome} at the base -> ${rule.head.outcome} at the head${rule.outcomeChanged ? '  OUTCOME CHANGED' : ''}`
        : `${rule.head?.outcome ?? 'not evaluated'} at the head`;
      lines.push(`  ${rule.id} (${rule.kind}): ${outcome}`);
      if (rule.selectsChanged.length) lines.push(`      selects changed: ${rule.selectsChanged.join(', ')}`);
      if (rule.selectsImpacted.length) lines.push(`      selects reached: ${rule.selectsImpacted.join(', ')}`);
      for (const problem of rule.selectorProblems ?? []) lines.push(`      ${problem}`);
    }
    lines.push('');
  } else {
    lines.push('Rules: no rule file in the scanned head, so no rule is checked.');
    lines.push('');
  }

  if (report.mayAlsoAffect.length) {
    lines.push(`May also be affected -- not proven (${report.mayAlsoAffect.length} import(s) the scan could not resolve):`);
    for (const entry of report.mayAlsoAffect.slice(0, top)) lines.push(`  ${entry.path}:${entry.line ?? '?'}  ${entry.reason}${entry.specifier !== undefined ? `: ${JSON.stringify(entry.specifier)}` : ''}`);
    lines.push(...more(Math.min(top, report.mayAlsoAffect.length), report.mayAlsoAffect.length, 'entries'));
    lines.push('');
  }

  if (report.gaps.length) {
    lines.push(`Gaps (${report.gaps.length}): what this could not establish`);
    for (const gap of report.gaps) lines.push(`  ${gap.kind}: ${gap.reason}`);
    lines.push('');
  }
  for (const warning of report.warnings ?? []) lines.push(`warning: ${warning}`);
  lines.push(report.claim);
  return lines.join(NEWLINE);
}

/** A citation with its revision shortened to twelve characters, which is how the rest of a comment names it. */
const shortCite = (cite) => String(cite).replace(/@([0-9a-f]{40,64})$/, (match, sha) => `@${sha.slice(0, 12)}`);
// Everything from the repository is text a pull-request comment must not
// interpret. Outside code: HTML is escaped (a specifier "</details>" closed a
// fold), "@" is broken with a zero-width space (a scoped package name was a
// live team mention), and backticks and pipes are escaped. Inside code spans
// GitHub renders neither HTML nor mentions; a pipe still splits a table cell,
// so it is escaped there too, and a backtick cannot end the span early.
const ZWSP = String.fromCharCode(0x200b);
const cell = (value) => String(value).replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/[\\`|*_[\]]/g, (ch) => `\\${ch}`).replace(/@/g, `@${ZWSP}`);
const code = (value) => `\`${String(value).replace(/[\r\n]+/g, ' ').replace(/`/g, 'ˋ').replace(/\|/g, '\\|')}\``;

/**
 * Markdown for a pull-request comment: the summary and components up front,
 * the long lists folded, and the claim and gaps always visible -- a comment
 * that hid its gaps in a fold would read as cleaner than it is.
 *
 * @param {ReturnType<import('./impact.mjs').analyseImpact>} report
 * @param {{top?: number}} [options]
 */
export function renderImpactMarkdown(report, { top = 40 } = {}) {
  const lines = [];
  const s = report.summary;
  const at = shortLabel(report.head.label);
  lines.push('### Mirofy impact');
  lines.push('');
  lines.push(`${cell(rangeText(report))}. Scanned at \`${at}\`${report.base ? `, base \`${shortLabel(report.base.label)}\`` : ''}.`);
  lines.push('');
  lines.push(`**${s.changed}** changed · **${s.reached}** file(s) reached by imports${s.maxDepth ? ` (depth ≤ ${s.maxDepth})` : ''} · `
    + `**${s.impactedComponents}** component(s) reached beyond the ${s.changedComponents} changed · **${s.tests}** test(s) · `
    + `**${s.cycles}** cycle(s) · **${s.mayAlsoAffect}** may-also-affect · **${s.gaps}** gap(s)`);
  lines.push('');

  const c = report.components;
  if (c.changed.length || c.impacted.length || c.componentOnly.length) {
    lines.push('| component | how | depth | evidence |');
    lines.push('|---|---|---|---|');
    for (const id of c.changed) lines.push(`| ${code(id)} | changed | 0 | ${report.changed.filter((entry) => entry.component === id).length} changed file(s) |`);
    for (const entry of c.impacted.slice(0, top)) {
      const first = report.files.find((file) => file.path === entry.firstFile) ?? report.removedReach.find((file) => file.path === entry.firstFile);
      lines.push(`| ${code(entry.id)} | reached by imports | ${entry.depth} | ${first ? code(shortCite(first.chain[0]?.cite ?? first.path)) : ''} (${entry.files} file(s)) |`);
    }
    for (const entry of c.componentOnly.slice(0, top)) {
      lines.push(`| ${code(entry.id)} | component edge only, not confirmed by file imports | ${entry.depth} | ${entry.chain[0]?.cite ? code(shortCite(entry.chain[0].cite)) : ''} |`);
    }
    lines.push('');
  }

  const details = (summary, body) => {
    if (!body.length) return;
    lines.push(`<details><summary>${summary}</summary>`);
    lines.push('');
    lines.push(...body);
    lines.push('');
    lines.push('</details>');
    lines.push('');
  };
  const capped = (list, render, what) => [
    ...list.slice(0, top).map(render),
    ...(list.length > top ? [`- … ${list.length - top} more ${what}; run \`mirofy impact --json\` for all`] : []),
  ];
  details(`Changed files (${report.changed.length})`, capped(report.changed,
    (entry) => `- ${STATUS_LETTER[entry.status] ?? '?'} ${entry.from ? `${code(entry.from)} → ` : ''}${code(entry.path)}${entry.component ? ` (${code(entry.component)})` : ''}`, 'file(s)'));
  details(`Files reached by imports (${report.files.length})`, capped(report.files,
    (file) => `- d${file.depth} ${code(file.path)} — ${file.chain.map((edge) => code(shortCite(edge.cite))).join(' → ')} → ${code(file.reaches)}`, 'file(s)'));
  details(`Imported a deleted or renamed-away file at the base (${report.removedReach.length})`, capped(report.removedReach,
    (file) => `- d${file.depth} ${code(file.path)} (at the head: ${file.atHead}) — ${file.chain.map((edge) => code(shortCite(edge.cite))).join(' → ')}`, 'file(s)'));
  if (report.danglingImports.length) {
    lines.push(`**Imports at the head that still name a deleted file (${report.danglingImports.length}):**`);
    for (const entry of report.danglingImports.slice(0, top)) lines.push(`- ${code(shortCite(entry.cite))} imports ${code(entry.specifier)} → ${code(entry.named)} (deleted)`);
    lines.push('');
  }
  details(`Tests that reach a changed file by imports (${report.tests.length}) — import reachability, not coverage`, capped(report.tests,
    (test) => `- d${test.depth} ${code(test.path)}${test.depth === 0 ? ' (changed)' : ''}${test.side === 'base' ? ' (at the base)' : ''}`, 'test(s)'));
  details(`Import cycles through a changed file (${report.cycles.length})`, capped(report.cycles,
    (cycle) => `- ${cycle.chain.map((edge) => code(shortCite(edge.cite))).join(' → ')}`, 'cycle(s)'));

  if (report.rules?.touched.length) {
    lines.push(`**Rules in ${code(report.rules.path)} that select a changed or reached component:**`);
    lines.push('');
    lines.push('| rule | kind | base | head |');
    lines.push('|---|---|---|---|');
    for (const rule of report.rules.touched) {
      lines.push(`| ${code(rule.id)} | ${cell(rule.kind)} | ${rule.base ? rule.base.outcome : '—'} | ${rule.head?.outcome ?? '—'}${rule.outcomeChanged ? ' **(changed)**' : ''} |`);
    }
    lines.push('');
  }
  details(`May also be affected — not proven (${report.mayAlsoAffect.length})`, capped(report.mayAlsoAffect,
    (entry) => `- ${code(shortCite(entry.cite))} ${cell(entry.reason)}${entry.specifier !== undefined ? `: ${code(entry.specifier)}` : ''}`, 'entries'));
  if (report.gaps.length) {
    lines.push('**Gaps** — what this could not establish:');
    lines.push('');
    for (const gap of report.gaps) lines.push(`- \`${gap.kind}\`: ${cell(gap.reason)}`);
    lines.push('');
  }
  lines.push(`_${report.claim}_`);
  return lines.join(NEWLINE);
}

/**
 * An architecture document: the changed components, the components the walk
 * reached, and the ones joined only by a component edge, with the component
 * imports among them.
 *
 * @param {ReturnType<import('./impact.mjs').analyseImpact>} report
 * @param {{repository?: {url: string, revision: string}|null, manifests?: Map<string, string>,
 *          relationships?: Array<{from: string, to: string}>, title?: string, maxComponents?: number}} [options]
 */
export function impactDocument(report, { repository = null, manifests = new Map(), relationships = [], title, maxComponents = 16 } = {}) {
  const c = report.components;
  /** @type {Array<{id: string, how: string, depth: number, files?: number, firstFile?: string}>} */
  const all = [
    ...c.changed.map((id) => ({ id, how: 'changed', depth: 0 })),
    ...c.impacted.map((entry) => ({ id: entry.id, how: 'reached', depth: entry.depth, files: entry.files, firstFile: entry.firstFile })),
    ...c.componentOnly.map((entry) => ({ id: entry.id, how: 'edge', depth: entry.depth })),
  ];
  const entries = all.slice(0, maxComponents);
  const drawn = new Set(entries.map((entry) => entry.id));
  const reachedFiles = new Map([...report.files, ...report.removedReach].map((file) => [file.path, file]));
  const nodes = entries.map((entry) => {
    const first = entry.firstFile ? reachedFiles.get(entry.firstFile)?.chain?.[0] : null;
    const ref = first ? { path: first.from, lines: [first.line ?? 1, first.line ?? 1] }
      : manifests.get(entry.id) ? { path: manifests.get(entry.id) } : null;
    return {
      id: entry.id,
      label: entry.id.replace(/^@[^/]+\//, ''),
      kind: 'module',
      ...(ref ? { evidenceRefs: [ref] } : {}),
    };
  });
  const confirmed = new Set([...c.changed, ...c.impacted.map((entry) => entry.id)]);
  const edges = relationships
    .filter((edge) => drawn.has(edge.from) && drawn.has(edge.to) && edge.from !== edge.to)
    .map((edge) => ({ from: edge.from, to: edge.to, label: 'imports', dashed: !(confirmed.has(edge.from) && confirmed.has(edge.to)) }));
  const { document } = viewToDocument({ type: 'architecture', nodes, edges }, {
    repository,
    title: title ?? `Impact at ${shortLabel(report.head.label)}`,
  });
  document.connections.forEach((connection, index) => {
    delete connection.label;
    if (edges[index]?.dashed) connection.variant = 'dashed';
  });
  for (const [index, component] of document.components.entries()) {
    const entry = entries[index];
    if (entry.how === 'changed') {
      component.tag = 'changed';
      component.sublabel = `${report.changed.filter((file) => file.component === entry.id).length} changed file(s)`;
    } else if (entry.how === 'reached') {
      component.tag = `reached · depth ${entry.depth}`;
      component.sublabel = `${entry.files} file(s) import the change`;
    } else {
      component.tag = 'component edge only';
      component.sublabel = 'no file import confirmed';
    }
  }
  const s = report.summary;
  // A bounded page says it is bounded: the components past the cap are in impact.json, not gone.
  const shown = all.length > entries.length ? `; showing ${entries.length} of ${all.length} components, all in impact.json` : '';
  document.meta.subtitle = `${s.changed} changed file(s), ${s.reached} reached by imports; arrows: imports; dashed: to or from a component no file import reached${shown}`;
  const basename = (file) => file.slice(file.lastIndexOf('/') + 1);
  document.cards = [
    {
      dot: 'cyan',
      title: 'Reached first',
      items: report.files.slice(0, 5).map((file) => `d${file.depth} ${basename(file.path)} → ${basename(file.reaches ?? '')}`),
    },
    {
      dot: 'emerald',
      title: 'Tests that import the change',
      items: report.tests.slice(0, 5).map((test) => `d${test.depth} ${basename(test.path)}`),
    },
    {
      dot: 'slate',
      title: 'How to read it',
      items: ['import reachability, not breakage', 'tests: imports, not coverage',
        `${report.gaps.length} gap(s), ${s.mayAlsoAffect} may-also-affect: see impact.json`],
    },
  ].filter((card) => card.items.length > 0);
  return document;
}
