// The ways a lanes report is read: as text in a terminal and as Markdown in a
// pull-request comment. Both are views of the report and add nothing to it --
// no score, no risk rating. JSON is the report itself.

import { noteFor, sharedFilesOf } from './lanes.mjs';

const NEWLINE = String.fromCharCode(10);
const short = (sha) => String(sha).slice(0, 12);
const citeOf = (cite) => (cite ? String(cite).replace(/@([0-9a-f]{12})[0-9a-f]+$/, '@$1') : null);
const escapeCell = (text) => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/**
 * Markdown view: a value (path, lane name, ref) as an inline code span whose
 * backtick fence is longer than any run of backticks inside it, so it cannot
 * break out of the span; inside a span nothing becomes a mention or markup.
 */
export function codeSpan(value) {
  const text = String(value).replace(/\r?\n/g, ' ');
  if (text === '') return '`""`';
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim()) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** The Markdown note for a lane, built from the report's own data: no text is searched, every name is placed by codeSpan. */
function noteMarkdown(lane, report) {
  const stored = report.notes[lane.name];
  const names = report.lanes.map((l) => l.name);
  if (stored === `lane ${lane.name} has no changes relative to ${report.baseRef}, so it cannot collide with anything.`) {
    return `lane ${codeSpan(lane.name)} has no changes relative to ${codeSpan(report.baseRef)}, so it cannot collide with anything.`;
  }
  const links = report.pairs.flatMap((pair) => pair.coupling).filter((link) => link.from === lane.name || link.to === lane.name);
  return noteFor(lane.name, links, sharedFilesOf(lane.name, report.pairs, names), codeSpan);
}

/** A proof state ("lane x", "merge of a + b") rendered by looking it up among the report's own lanes and pairs. */
function stateMarkdown(state, report) {
  for (const lane of report.lanes) if (state === `lane ${lane.name}`) return `lane ${codeSpan(lane.name)}`;
  for (const pair of report.pairs) if (state === `merge of ${pair.a} + ${pair.b}`) return `merge of ${codeSpan(pair.a)} + ${codeSpan(pair.b)}`;
  return codeSpan(state);
}

const VERDICT_LABEL = {
  independent: 'independent', coupled: 'coupled', unproven: 'unproven',
  'breaks-together': 'breaks together', conflict: 'conflict',
};

const outcomeOf = (side, why = 'no clean merge') => (side ? side.outcome : `not run (${why})`);
const matrixOf = (proof, report) => {
  const why = `does not land on ${report.baseRef}`;
  return { A: outcomeOf(proof.a, why), B: outcomeOf(proof.b, why), merge: outcomeOf(proof.merge) };
};

/**
 * How a lane stands against the base when it is not simply its own commit:
 * judged merged onto the base, already in it, or not landing cleanly. Null for a lane
 * that already contains the base (and for planned scopes).
 */
function landingOf(lane) {
  if (lane.landed === null) {
    return { landed: false, conflicts: lane.landingConflicts ?? [] };
  }
  if (lane.landed && lane.landed !== lane.sha) return { landed: true, sha: lane.sha, fork: lane.fork, at: lane.landed };
  return null;
}
const landingText = (landing, report) => (landing.landed && landing.fork === landing.sha
  ? `already in ${report.baseRef}, so it lands as @${short(landing.at)}`
  : landing.landed ? `forks at @${short(landing.fork)}, judged merged onto ${report.baseRef} as @${short(landing.at)}`
  : `does not land cleanly on ${report.baseRef} (text conflict in ${landing.conflicts.join(', ')}); its pairs were not merged`);
const landingMarkdown = (name, landing, report) => (landing.landed && landing.fork === landing.sha
  ? `- ${codeSpan(name)} is already in ${codeSpan(report.baseRef)}, so it lands as ${short(landing.at)}.`
  : landing.landed ? `- ${codeSpan(name)} forks at ${short(landing.fork)}; it is judged merged onto ${codeSpan(report.baseRef)} as ${short(landing.at)}.`
  : `- ${codeSpan(name)} does not land cleanly on ${codeSpan(report.baseRef)} (text conflict in ${landing.conflicts.map(codeSpan).join(', ')}); its pairs were not merged.`);

const SHOWS_TAIL = new Set(['fail', 'timeout', 'setup-failed']);
const REBASE = 'merge one, rebase the other, re-run';
const HUB_ADVICE = 'merge last or give to a single owner';
const needsRebase = (report) => report.pairs.filter((pair) => pair.verdict === 'conflict' || pair.verdict === 'breaks-together');

/** @typedef {{cmd: (v: any) => string, state: (v: any) => string, out: (v: any) => string}} RunFormat */
/** @type {RunFormat} */
const PLAIN_RUNS = { cmd: (c) => `\`${c}\``, state: (v) => String(v), out: (v) => String(v) };

/** One line per run: what ran, or what did not and why. `fmt` places each command, state and output line (Markdown: code spans). */
/** @param {any} run @param {RunFormat} [fmt] */
function runLine(run, fmt = PLAIN_RUNS) {
  const states = run.states.map(fmt.state).join(', ');
  if (run.ran) {
    return `  ran ${fmt.cmd(run.command)} in the ${run.checkout} for ${states}: ${run.outcome}${run.exitCode === null ? '' : ` (exit ${run.exitCode})`}`;
  }
  if (run.outcome === 'setup-failed' && run.setup?.ran) {
    const how = run.setup.exitCode === null ? 'did not finish' : `failed (exit ${run.setup.exitCode})`;
    return `  setup ${fmt.cmd(run.setup.command)} ${how} in the ${run.checkout} for ${states}; ${fmt.cmd(run.command)} not run`;
  }
  return `  did not run for ${states}: ${fmt.out(run.tail[0] ?? run.outcome)}`;
}

const mdRuns = (report) => ({ cmd: codeSpan, state: (state) => stateMarkdown(state, report), out: codeSpan });

/** Runs whose output the reader needs: the last lines of a failure. */
const failedRuns = (report) => report.proof.runs.filter((run) => SHOWS_TAIL.has(run.outcome) && run.tail.length);

/** The commands actually run, where, and what each said. */
/** @param {any} report @param {RunFormat} [fmt] */
function proofLines(report, fmt = PLAIN_RUNS) {
  const { proof } = report;
  const lines = [`Proof: ${proof.command}${proof.setup ? `  (setup: ${proof.setup})` : ''}  timeout ${proof.timeoutSeconds}s`];
  if (proof.share.length) lines.push(`  shared into each checkout: ${proof.share.map(fmt.out).join(', ')}`);
  for (const run of proof.runs) {
    lines.push(runLine(run, fmt));
  }
  return lines;
}

/** One line per finding of a pair, each with its citation. */
/** @param {any} pair @param {(value: any) => string} [p] @param {(value: any) => string} [mark] */
export function pairFindings(pair, p = (value) => String(value), mark = (value) => String(value)) {
  const lines = [];
  const list = (files) => files.map(p).join(', ');
  if (pair.verdict === 'conflict') {
    const files = pair.conflicts.length ? pair.conflicts : pair.overlap;
    lines.push(`both change ${list(files) || 'the same file'}${pair.reason ? ` (${mark(pair.reason)})` : ''}`);
  } else if (pair.overlap.length) {
    lines.push(`both change ${list(pair.overlap)}${pair.coupling.length ? '' : ' (no import links them)'}`);
  }
  const together = pair.together;
  if (together) {
    for (const item of together.unresolved) {
      lines.push(`only together: import of "${p(item.specifier)}" in ${p(`${item.path}:${item.line}`)} resolves to no file (${p(citeOf(item.cite))})`);
    }
    for (const cycle of together.cycles) {
      lines.push(`only together: import cycle ${cycle.files.map(p).join(' <-> ')} (${p(citeOf(cycle.cite))})`);
    }
    for (const rule of together.rules) {
      lines.push(`only together: rule ${p(rule.id)} passes on each side and fails in the merge`);
    }
  }
  if (pair.proof && pair.together?.proof) lines.push('proven by running the command: each side passes alone and the merge fails');
  for (const link of pair.coupling) {
    lines.push(`${p(`${link.importer}:${link.chain[0]?.line ?? '?'}`)} (${p(link.from)}) imports ${p(link.imported)}, which ${p(link.to)} changes (${p(citeOf(link.cite))})`);
  }
  for (const gap of pair.unproven) {
    lines.push(`unproven${gap.path ? `: ${p(gap.path)}` : ''}: ${mark(gap.reason)}${gap.cite ? ` (${p(citeOf(gap.cite))})` : ''}`);
  }
  if (pair.notRead.length) lines.push(`not read by any adapter, so not checked for imports: ${list(pair.notRead)}`);
  return lines;
}

export function headline(report) {
  const counts = {};
  for (const pair of report.pairs) counts[pair.verdict] = (counts[pair.verdict] ?? 0) + 1;
  const parts = Object.keys(VERDICT_LABEL).filter((v) => counts[v]).map((v) => `${counts[v]} ${VERDICT_LABEL[v]}`);
  return `${report.lanes.length} lane(s), ${report.pairs.length} pair(s): ${parts.join(', ') || 'none'}`;
}

/**
 * @param {object} report from lanesForRepository
 */
export function renderLanesText(report) {
  const lines = [];
  lines.push(`lanes ${report.mode === 'scopes' ? 'over planned scopes' : 'over refs'}, against ${report.baseRef} (${short(report.base.sha)})`);
  lines.push(`  ${headline(report)}`);
  lines.push(`  ${report.mergeChecks}`);
  lines.push('');
  lines.push('Lanes:');
  for (const lane of report.lanes) {
    const landing = landingOf(lane);
    lines.push(`  ${lane.name}  ${lane.changed.length} file(s)${lane.sha ? `  @${short(lane.sha)}` : ''}${landing ? `  ${landingText(landing, report)}` : ''}`);
  }
  lines.push('');
  lines.push('Pairs:');
  for (const pair of report.pairs) {
    lines.push(`  ${pair.a} + ${pair.b}: ${VERDICT_LABEL[pair.verdict] ?? pair.verdict}`);
    for (const finding of pairFindings(pair)) lines.push(`    ${finding}`);
    if (pair.proof) {
      const m = matrixOf(pair.proof, report);
      lines.push(`    proof  A: ${m.A}  B: ${m.B}  merge: ${m.merge}`);
    }
  }
  lines.push('');
  if (report.proof) {
    lines.push(...proofLines(report));
    for (const run of failedRuns(report)) {
      lines.push(`  last ${run.tail.length} line(s) of output for ${run.states.join(', ')}:`);
      for (const line of run.tail) lines.push(`    | ${line}`);
    }
    lines.push('');
  }
  if (report.hubs.length) {
    lines.push(`Hubs (changed by several lanes, often changed in recent history; ${HUB_ADVICE}):`);
    for (const hub of report.hubs) lines.push(`  ${hub.path}  ${hub.commits} commit(s), ${Math.round(hub.share * 100)}% of recent history  [${hub.lanes.join(', ')}]`);
    lines.push('');
  }
  lines.push(`Merge order: ${report.order.join(' -> ')}`);
  for (const pair of needsRebase(report)) lines.push(`  ${pair.a} + ${pair.b} (${VERDICT_LABEL[pair.verdict]}): ${REBASE}`);
  lines.push('');
  lines.push('Notes:');
  for (const lane of report.lanes) lines.push(`  ${lane.name}: ${report.notes[lane.name]}`);
  if (report.gaps.length) {
    lines.push('');
    lines.push('Gaps:');
    for (const gap of report.gaps) {
      if (gap.kind === 'order-cycle') {
        lines.push(`  order cycle among ${gap.lanes.join(', ')}: ${gap.reason ?? 'no merge order satisfies every import'}`);
      } else {
        lines.push(`  ${gap.path ?? '(none)'}: ${gap.reason}${gap.cite ? ` (${citeOf(gap.cite)})` : ''}${gap.because ? `; acknowledged: ${gap.because}` : ''}`);
      }
    }
  }
  lines.push('');
  lines.push(report.claim);
  return lines.join(NEWLINE);
}

/** A pairs table, hubs, the merge order, then one collapsed section per lane with its note. */
export function renderLanesMarkdown(report) {
  const lines = [];
  lines.push(`## mirofy lanes — ${headline(report)}`);
  lines.push('');
  lines.push(`Against ${codeSpan(report.baseRef)} (${short(report.base.sha)}). ${report.mergeChecks}`);
  lines.push('');
  const landings = report.lanes.map((lane) => [lane.name, landingOf(lane)]).filter(([, landing]) => landing);
  for (const [name, landing] of landings) lines.push(landingMarkdown(name, landing, report));
  if (landings.length) lines.push('');
  lines.push('| Pair | Verdict | Findings |');
  lines.push('| --- | --- | --- |');
  for (const pair of report.pairs) {
    const findings = pairFindings(pair, codeSpan, codeSpan);
    lines.push(`| ${escapeCell(codeSpan(pair.a))} + ${escapeCell(codeSpan(pair.b))} | ${VERDICT_LABEL[pair.verdict] ?? pair.verdict} | ${findings.map(escapeCell).join('<br>') || '—'} |`);
  }
  lines.push('');
  if (report.proof) {
    lines.push(`**Proof** — ${codeSpan(report.proof.command)}${report.proof.setup ? ` after ${codeSpan(report.proof.setup)}` : ''}, timeout ${report.proof.timeoutSeconds}s`);
    lines.push('');
    lines.push('| Pair | A | B | merge |');
    lines.push('| --- | --- | --- | --- |');
    for (const pair of report.pairs) {
      const m = matrixOf(pair.proof, report);
      lines.push(`| ${escapeCell(codeSpan(pair.a))} + ${escapeCell(codeSpan(pair.b))} | ${m.A} | ${m.B} | ${m.merge} |`);
    }
    lines.push('');
    for (const line of proofLines(report, mdRuns(report)).slice(1)) lines.push(`- ${line.trim()}`);
    lines.push('');
    for (const run of failedRuns(report)) {
      const fence = '`'.repeat(Math.max(3, ...run.tail.map((line) => (line.match(/`+/g) ?? []).reduce((n, ticks) => Math.max(n, ticks.length + 1), 0))));
      lines.push('<details>');
      lines.push(`<summary>last ${run.tail.length} line(s) of output — ${escapeCell(run.states.join(', '))}: ${run.outcome}</summary>`);
      lines.push('');
      lines.push(fence);
      lines.push(...run.tail);
      lines.push(fence);
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }
  }
  if (report.hubs.length) {
    lines.push(`**Hubs** — ${HUB_ADVICE}`);
    lines.push('');
    for (const hub of report.hubs) lines.push(`- ${codeSpan(hub.path)} — ${hub.commits} commit(s), ${Math.round(hub.share * 100)}% of recent history; changed by ${hub.lanes.map(codeSpan).join(', ')}`);
    lines.push('');
  }
  lines.push(`**Merge order:** ${report.order.map(codeSpan).join(' → ')}`);
  lines.push('');
  for (const pair of needsRebase(report)) lines.push(`- ${codeSpan(pair.a)} + ${codeSpan(pair.b)} (${VERDICT_LABEL[pair.verdict]}): ${REBASE}`);
  if (needsRebase(report).length) lines.push('');
  for (const lane of report.lanes) {
    lines.push('<details>');
    lines.push(`<summary>${escapeCell(codeSpan(lane.name))} — ${lane.changed.length} file(s)</summary>`);
    lines.push('');
    lines.push(noteMarkdown(lane, report));
    lines.push('');
    if (lane.changed.length) {
      for (const file of lane.changed) lines.push(`- ${codeSpan(file)}`);
      lines.push('');
    }
    lines.push('</details>');
    lines.push('');
  }
  if (report.gaps.length) {
    lines.push('**Gaps**');
    lines.push('');
    for (const gap of report.gaps) {
      lines.push(gap.kind === 'order-cycle'
        ? `- order cycle among ${gap.lanes.map(codeSpan).join(', ')}`
        : `- ${codeSpan(gap.path ?? '—')}: ${codeSpan(gap.reason)}${gap.cite ? ` (${codeSpan(citeOf(gap.cite))})` : ''}${gap.because ? ` — acknowledged: ${codeSpan(gap.because)}` : ''}`);
    }
    lines.push('');
  }
  lines.push(`<sub>${report.claim}</sub>`);
  return lines.join(NEWLINE);
}
