// The ways a lanes report is read: as text in a terminal and as Markdown in a
// pull-request comment. Both are views of the report and add nothing to it --
// no score, no risk rating. JSON is the report itself.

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
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim()) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Everything in a report that is a path or a lane name, for marking up free text (notes). */
function knownNames(report) {
  const names = new Set();
  for (const lane of report.lanes) {
    names.add(lane.name);
    for (const file of lane.changed) names.add(file);
  }
  for (const pair of report.pairs) {
    for (const file of [...pair.overlap, ...pair.conflicts, ...pair.notRead]) names.add(file);
    for (const link of pair.coupling) for (const name of [link.importer, link.imported]) names.add(name);
  }
  for (const hub of report.hubs) names.add(hub.path);
  for (const gap of report.gaps) if (gap.path) names.add(gap.path);
  return [...names].filter(Boolean).sort((x, y) => y.length - x.length || (x < y ? -1 : 1));
}

/** Free text from the report, with every known path and lane name as a code span and nothing else left to chance. */
function markUp(text, report) {
  const names = knownNames(report);
  if (!names.length) return String(text);
  const pattern = new RegExp(`(?<![\\w./@-])(?:${names.map(escapeRegExp).join('|')})(?![\\w/@-])`, 'g');
  return String(text).replace(pattern, (match) => codeSpan(match));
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

/** One line per run: what ran, or what did not and why. */
function runLine(run) {
  const states = run.states.join(', ');
  if (run.ran) {
    return `  ran \`${run.command}\` in the ${run.checkout} for ${states}: ${run.outcome}${run.exitCode === null ? '' : ` (exit ${run.exitCode})`}`;
  }
  if (run.outcome === 'setup-failed' && run.setup?.ran) {
    const how = run.setup.exitCode === null ? 'did not finish' : `failed (exit ${run.setup.exitCode})`;
    return `  setup \`${run.setup.command}\` ${how} in the ${run.checkout} for ${states}; \`${run.command}\` not run`;
  }
  return `  did not run for ${states}: ${run.tail[0] ?? run.outcome}`;
}

/** Runs whose output the reader needs: the last lines of a failure. */
const failedRuns = (report) => report.proof.runs.filter((run) => SHOWS_TAIL.has(run.outcome) && run.tail.length);

/** The commands actually run, where, and what each said. */
function proofLines(report) {
  const { proof } = report;
  const lines = [`Proof: ${proof.command}${proof.setup ? `  (setup: ${proof.setup})` : ''}  timeout ${proof.timeoutSeconds}s`];
  if (proof.share.length) lines.push(`  shared into each checkout: ${proof.share.join(', ')}`);
  for (const run of proof.runs) {
    lines.push(runLine(run));
  }
  return lines;
}

/** One line per finding of a pair, each with its citation. */
/** @param {any} pair @param {(value: any) => string} [p] @param {(value: any) => string} [mark] */
function pairFindings(pair, p = (value) => String(value), mark = (value) => String(value)) {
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

function headline(report) {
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
    const findings = pairFindings(pair, codeSpan, (text) => markUp(text, report));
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
    for (const line of proofLines(report).slice(1)) lines.push(`- ${markUp(line.trim(), report)}`);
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
    lines.push(markUp(report.notes[lane.name], report));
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
        : `- ${codeSpan(gap.path ?? '—')}: ${markUp(gap.reason, report)}${gap.cite ? ` (${codeSpan(citeOf(gap.cite))})` : ''}${gap.because ? ` — acknowledged: ${markUp(gap.because, report)}` : ''}`);
    }
    lines.push('');
  }
  lines.push(`<sub>${report.claim}</sub>`);
  return lines.join(NEWLINE);
}
