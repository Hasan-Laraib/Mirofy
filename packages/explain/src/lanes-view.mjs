// The ways a lanes report is read: as text in a terminal and as Markdown in a
// pull-request comment. Both are views of the report and add nothing to it --
// no score, no risk rating. JSON is the report itself.

const NEWLINE = String.fromCharCode(10);
const short = (sha) => String(sha).slice(0, 12);
const citeOf = (cite) => (cite ? String(cite).replace(/@([0-9a-f]{12})[0-9a-f]+$/, '@$1') : null);
const escapeCell = (text) => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

const VERDICT_LABEL = {
  independent: 'independent', coupled: 'coupled', unproven: 'unproven',
  'breaks-together': 'breaks together', conflict: 'conflict',
};

const outcomeOf = (side) => (side ? side.outcome : 'not run (no clean merge)');
const matrixOf = (proof) => ({ A: outcomeOf(proof.a), B: outcomeOf(proof.b), merge: outcomeOf(proof.merge) });

/** The commands actually run, where, and what each said. */
function proofLines(report) {
  const { proof } = report;
  const lines = [`Proof: ${proof.command}${proof.setup ? `  (setup: ${proof.setup})` : ''}  timeout ${proof.timeoutSeconds}s`];
  if (proof.share.length) lines.push(`  shared into each checkout: ${proof.share.join(', ')}`);
  for (const run of proof.runs) {
    lines.push(run.ran
      ? `  ran \`${run.command}\` in the ${run.checkout} for ${run.states.join(', ')}: ${run.outcome}${run.exitCode === null ? '' : ` (exit ${run.exitCode})`}`
      : `  did not run for ${run.states.join(', ')}: ${run.tail[0] ?? run.outcome}`);
  }
  return lines;
}

/** One line per finding of a pair, each with its citation. */
function pairFindings(pair) {
  const lines = [];
  if (pair.verdict === 'conflict') {
    const files = pair.conflicts.length ? pair.conflicts : pair.overlap;
    lines.push(`both change ${files.join(', ') || 'the same file'}${pair.reason ? ` (${pair.reason})` : ''}`);
  }
  const together = pair.together;
  if (together) {
    for (const item of together.unresolved) {
      lines.push(`only together: import of "${item.specifier}" in ${item.path}:${item.line} resolves to no file (${citeOf(item.cite)})`);
    }
    for (const cycle of together.cycles) {
      lines.push(`only together: import cycle ${cycle.files.join(' <-> ')} (${citeOf(cycle.cite)})`);
    }
    for (const rule of together.rules) {
      lines.push(`only together: rule ${rule.id} passes on each side and fails in the merge`);
    }
  }
  if (pair.proof && pair.together?.proof) lines.push('proven by running the command: each side passes alone and the merge fails');
  for (const link of pair.coupling) {
    lines.push(`${link.importer}:${link.chain[0]?.line ?? '?'} (${link.from}) imports ${link.imported}, which ${link.to} changes (${citeOf(link.cite)})`);
  }
  for (const gap of pair.unproven) {
    lines.push(`unproven${gap.path ? `: ${gap.path}` : ''}: ${gap.reason}${gap.cite ? ` (${citeOf(gap.cite)})` : ''}`);
  }
  if (pair.notRead.length) lines.push(`not read by any adapter, so not checked for imports: ${pair.notRead.join(', ')}`);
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
  for (const lane of report.lanes) lines.push(`  ${lane.name}  ${lane.changed.length} file(s)${lane.sha ? `  @${short(lane.sha)}` : ''}`);
  lines.push('');
  lines.push('Pairs:');
  for (const pair of report.pairs) {
    lines.push(`  ${pair.a} + ${pair.b}: ${VERDICT_LABEL[pair.verdict] ?? pair.verdict}`);
    for (const finding of pairFindings(pair)) lines.push(`    ${finding}`);
    if (pair.proof) {
      const m = matrixOf(pair.proof);
      lines.push(`    proof  A: ${m.A}  B: ${m.B}  merge: ${m.merge}`);
    }
  }
  lines.push('');
  if (report.proof) {
    lines.push(...proofLines(report));
    lines.push('');
  }
  if (report.hubs.length) {
    lines.push('Hubs (changed by several lanes, often changed in recent history):');
    for (const hub of report.hubs) lines.push(`  ${hub.path}  ${hub.commits} commit(s), ${Math.round(hub.share * 100)}% of recent history  [${hub.lanes.join(', ')}]`);
    lines.push('');
  }
  lines.push(`Merge order: ${report.order.join(' -> ')}`);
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
  lines.push(`Against \`${report.baseRef}\` (${short(report.base.sha)}). ${report.mergeChecks}`);
  lines.push('');
  lines.push('| Pair | Verdict | Findings |');
  lines.push('| --- | --- | --- |');
  for (const pair of report.pairs) {
    const findings = pairFindings(pair);
    lines.push(`| ${escapeCell(pair.a)} + ${escapeCell(pair.b)} | ${VERDICT_LABEL[pair.verdict] ?? pair.verdict} | ${findings.map(escapeCell).join('<br>') || '—'} |`);
  }
  lines.push('');
  if (report.proof) {
    lines.push(`**Proof** — \`${report.proof.command}\`${report.proof.setup ? ` after \`${report.proof.setup}\`` : ''}, timeout ${report.proof.timeoutSeconds}s`);
    lines.push('');
    lines.push('| Pair | A | B | merge |');
    lines.push('| --- | --- | --- | --- |');
    for (const pair of report.pairs) {
      const m = matrixOf(pair.proof);
      lines.push(`| ${escapeCell(pair.a)} + ${escapeCell(pair.b)} | ${m.A} | ${m.B} | ${m.merge} |`);
    }
    lines.push('');
    for (const line of proofLines(report).slice(1)) lines.push(`- ${line.trim()}`);
    lines.push('');
  }
  if (report.hubs.length) {
    lines.push('**Hubs**');
    lines.push('');
    for (const hub of report.hubs) lines.push(`- \`${hub.path}\` — ${hub.commits} commit(s), ${Math.round(hub.share * 100)}% of recent history; changed by ${hub.lanes.join(', ')}`);
    lines.push('');
  }
  lines.push(`**Merge order:** ${report.order.map((name) => `\`${name}\``).join(' → ')}`);
  lines.push('');
  for (const lane of report.lanes) {
    lines.push('<details>');
    lines.push(`<summary>${escapeCell(lane.name)} — ${lane.changed.length} file(s)</summary>`);
    lines.push('');
    lines.push(report.notes[lane.name]);
    lines.push('');
    if (lane.changed.length) {
      for (const file of lane.changed) lines.push(`- \`${file}\``);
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
        ? `- order cycle among ${gap.lanes.join(', ')}`
        : `- \`${gap.path ?? '—'}\`: ${gap.reason}${gap.cite ? ` (${citeOf(gap.cite)})` : ''}${gap.because ? ` — acknowledged: ${gap.because}` : ''}`);
    }
    lines.push('');
  }
  lines.push(`<sub>${report.claim}</sub>`);
  return lines.join(NEWLINE);
}
