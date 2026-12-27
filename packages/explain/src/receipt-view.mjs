// The ways a change receipt is read: as text in a terminal, as Markdown in a
// pull-request description, and, for a CI gate, as the list of reasons it
// should stop. JSON is the receipt itself. No view adds anything to the
// receipt: no score, no risk label, no recommendation.
//
// Almost every string here came from the repository or from a claim: paths,
// component ids, rule reasons, a claim's id, the tail of the user's own
// command. In text each such value is either plain (a conservative character
// set) or JSON-quoted, and never carries a control character, nor an invisible
// one (a bidi control, a tag character), which is written `\u{XXXX}`. In Markdown each
// goes through pr-report's code() or text(), so none is markup, HTML or a
// mention, and the body is re-rendered with shorter lists until it fits a
// pull-request description, as the pull-request report is.

import { MAX_BODY, autorunMarkdown, code, deltaSection, text } from './pr-report.mjs';
import { describeAutorunViolation, inertJson, jsonQuote, visible, visibleKeepingEmoji } from './autorun.mjs';
import { STATUS_MARK, deltaChanged } from './repo-delta.mjs';
import { CLAIMS_UNPROVEN_LINE, claimsSummary, renderClaimsMarkdown, renderClaimsText } from './claims-view.mjs';
import { proofNotRunReason } from './receipt.mjs';

/** The first line of every Markdown receipt, so a tool can find its own description. */
export const RECEIPT_MARKER = '<!-- mirofy:receipt -->';

/** The line every receipt answered over MCP ends with. */
export const RECEIPT_NO_COMMANDS = 'No command was run. To run your tests on the change, run mirofy receipt --prove "<command>" yourself.';

const NEWLINE = String.fromCharCode(10);
// Shorter and shorter lists until the body fits; 0 leaves only the counts.
const LIMITS = [20, 10, 5, 2, 1, 0];
// The receipt writes outcomes as its page does: a glyph and a word, never colour.
const OUTCOME_WORDS = Object.freeze({ pass: '\u2713 pass', fail: '\u2717 fail', unproven: '? unproven' });
const STATUS_LETTER = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C', 'type-changed': 'T', unmerged: 'U', given: '·' };
const STATE_WORD = { new: 'new', updated: 'grown', unchanged: 'known' };
const FAILED_RUN = new Set(['fail', 'timeout', 'setup-failed']);
// Why a run was skipped, as runProof records it: the state reaches no test file.
const NO_TESTS = 'no-tests';

const asArray = (value) => (Array.isArray(value) ? value : []);
const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g;
/** Untrusted prose on one line: control characters become spaces, invisible ones `\u{XXXX}` (emoji parts kept). */
const flat = (value) => visibleKeepingEmoji(String(value ?? '').replace(CONTROL, ' '));
// A value that cannot be mistaken for anything but itself prints as it is;
// anything else prints JSON-quoted, so a quote, a backtick or markup is visibly
// data, with DEL and C1 controls as JSON escapes and invisible characters
// written `\u{XXXX}` (JSON leaves both be); what an emoji is made of is kept.
const PLAIN = /^[^\u0000-\u001f\u007f-\u009f"`<\\|]*$/;
const shown = (value) => {
  const string = String(value ?? '');
  return PLAIN.test(string) && visibleKeepingEmoji(string) === string ? string : visibleKeepingEmoji(jsonQuote(string));
};
const short = (value) => (/^[0-9a-f]{40,64}$/.test(String(value)) ? String(value).slice(0, 12) : String(value ?? ''));
const shortCite = (cite) => String(cite ?? '').replace(/@([0-9a-f]{40,64})$/, (match, sha) => `@${sha.slice(0, 12)}`);
const more = (total, shownCount) => (total > shownCount ? `…and ${total - shownCount} more` : null);
const IN_JSON = ' (all in the JSON)';
const exitText = (run) => (run.exitCode === null || run.exitCode === undefined ? '' : `, exit code ${run.exitCode}`);
const headRevision = (change) => change?.head?.sha ?? change?.head?.label ?? null;
const stateWord = (change) => (change?.mode === 'staged' ? 'the index' : 'the working tree');

/** The first citation of a delta entry, on the side it exists. */
function deltaCite(entry) {
  const side = entry.status === 'removed' ? entry.base : entry.head;
  return asArray(side?.evidence)[0]?.ref ?? null;
}

const changedDelta = (delta) => [
  ...asArray(delta?.components).filter((entry) => entry.status !== 'unchanged'),
  ...asArray(delta?.relationships).filter((entry) => entry.status !== 'unchanged'),
];

const deltaCounts = (delta) => {
  const c = delta?.summary?.components ?? {};
  const r = delta?.summary?.relationships ?? {};
  return `components +${count(c.added)} \u2212${count(c.removed)} ~${count(c.changed)}, `
    + `relationships +${count(r.added)} \u2212${count(r.removed)} ~${count(r.changed)}`;
};

const ruleTally = (side) => `${count(side?.passed)} pass, ${count(side?.failed)} fail, ${count(side?.unproven)} unproven`
  + `${count(side?.notEvaluable) ? `, ${count(side.notEvaluable)} not evaluable` : ''}`;

/** The sites of a violation as `path:line@revision`, lines first, each once. */
function siteCites(violation, revision) {
  const at = short(revision ?? '');
  const sites = asArray(violation.sites).length ? asArray(violation.sites) : asArray(violation.evidence);
  const lined = (site) => Number.isInteger(site?.startLine);
  const cites = [];
  for (const site of [...sites.filter(lined), ...sites.filter((site) => !lined(site))]) {
    const where = typeof site === 'string' ? site : site?.path;
    if (!where) continue;
    if (!lined(site) && cites.some((cite) => cite.startsWith(`${where}:`) || cite.startsWith(`${where}@`))) continue;
    const cite = `${where}${lined(site) ? `:${site.startLine}` : ''}${at ? `@${at}` : ''}`;
    if (!cites.includes(cite)) cites.push(cite);
  }
  return cites;
}

/**
 * What a violation is, its names passed through `name` (plain or quoted in
 * text, code in Markdown). An autorun violation is written by `autorun`:
 * describeAutorunViolation in text (inert), autorunMarkdown in Markdown.
 */
function violationWords(violation, name, autorun = describeAutorunViolation) {
  if (violation.trigger) {
    const before = Number.isFinite(Number(violation.baseCount)) && violation.baseCount !== undefined
      ? ` (${count(violation.baseCount)} at the base)` : '';
    return `${autorun(violation)}${before}`;
  }
  if (violation.cycle) {
    const members = asArray(violation.members);
    return `cycle${members.length ? ` among ${members.map(name).join(', ')}` : ''}: ${asArray(violation.cycle).map(name).join(' -> ')}`;
  }
  if (violation.missing) return `${name(violation.from)} reaches nothing matching ${name(violation.to)}`;
  // A violation that grew since the base says how large it was there.
  const was = (key) => (Number.isFinite(Number(violation[key])) && violation[key] !== undefined ? `${count(violation[key])} at the base` : null);
  if (violation.component) {
    const before = was('baseDegree');
    return `${name(violation.component)}: ${count(violation.degree)} > ${count(violation.limit)}${before ? ` (${before})` : ''}`;
  }
  const before = was('baseImports');
  const imports = Number(violation.imports) > 0
    ? ` (${count(violation.imports)} import${Number(violation.imports) === 1 ? '' : 's'}${before ? `, ${before}` : ''})` : '';
  return `${name(violation.from)} -> ${name(violation.to)}${imports}`;
}

/** Why Proof gave no verdict, when it ran at all. */
function notRunReason(proof) {
  const runs = asArray(proof?.runs);
  if (proof?.verdict !== 'not-run' || !runs.length) return null;
  return proofNotRunReason(runs.find((run) => run.state === 'base') ?? null, runs.find((run) => run.state === 'head') ?? null);
}

/**
 * Why a CI gate should stop on this receipt, one line each; empty when every
 * check holds. A failed claim; an unproven one unless allowed; a crossed rule
 * with a violation no baseline accepts, that fails with nothing listed to
 * accept, that crossed into unproven (unless allowed), or that no longer
 * applies at the head (nothing can accept that one); a head Proof run that
 * failed, timed out or whose setup failed; unless allowed, Proof asked for
 * with no result at the head (no run because no snapshot could be made, or
 * skipped for a test path the shell cannot take): the check the user asked
 * for never ran there, and that is not a pass; and, unless gate changes are
 * allowed, a change that edits its own gate (removes the rule file or a rule,
 * or edits the baseline applied at the head). A head run skipped because the
 * change reaches no test file does not stop it: there was nothing to run, and
 * the claims and rules still gate. Neither does a base side that did not
 * complete while the head passed: the check held at the head.
 *
 * @param {object} receipt
 * @param {{allowUnproven?: boolean, allowGateChanges?: boolean}} [options]
 * @returns {string[]}
 */
export function receiptFailures(receipt, { allowUnproven = false, allowGateChanges = false } = {}) {
  const out = [];
  if (!allowGateChanges) {
    for (const change of asArray(receipt?.gateChanges)) {
      if (change?.ci) out.push(`gate: ${flat(change.message)} (--allow-gate-changes accepts it)`);
    }
  }
  for (const result of asArray(receipt?.claims?.results)) {
    if (result.outcome === 'fail') out.push(`claim ${shown(result.id)} fails: ${flat(result.reason)}`);
    else if (result.outcome === 'unproven' && !allowUnproven) {
      out.push(`claim ${shown(result.id)} is unproven (--allow-unproven accepts it): ${flat(result.reason)}`);
    }
  }
  for (const rule of asArray(receipt?.rules?.crossed)) {
    const name = `rule ${shown(rule.id)}`;
    if (rule.head === 'not-evaluable') {
      out.push(`${name} no longer applies at the head: ${flat(rule.reason)}`);
      continue;
    }
    const violations = asArray(rule.violations);
    const fresh = violations.filter((violation) => violation.baselineState !== 'unchanged');
    if (fresh.length) {
      out.push(`${name} crossed ${flat(rule.base)} -> ${flat(rule.head)} with ${fresh.length} violation(s) no baseline accepts; `
        + `first: ${violationWords(fresh[0], shown)}`);
    } else if (rule.head === 'fail' && !violations.length) {
      out.push(`${name} crossed ${flat(rule.base)} -> fail: ${flat(rule.reason)}`);
    } else if (rule.head === 'unproven' && !allowUnproven) {
      out.push(`${name} crossed ${flat(rule.base)} -> unproven (--allow-unproven accepts it): ${flat(rule.reason)}`);
    }
  }
  const proof = receipt?.proof;
  if (proof) {
    const runs = asArray(proof.runs);
    const head = runs.find((run) => run.state === 'head');
    const command = shown(proof.command);
    if (head && FAILED_RUN.has(head.outcome)) {
      out.push(`Proof: ${command} at the head: ${head.outcome}${exitText(head)}`);
    } else if (head?.outcome === 'skipped' && head.skip === NO_TESTS) {
      // Nothing to run: the change reaches no test file. Reported as skipped, with the reason.
    } else if (head?.outcome !== 'pass' && !allowUnproven) {
      // No result at the head: never ran, or skipped. Say why, from the run or the warning.
      const why = head
        ? `${flat(head.outcome)}: ${flat(asArray(head.tail)[0] ?? proofNotRunReason(runs.find((run) => run.state === 'base') ?? null, head))}`
        : flat(asArray(receipt.warnings).find((warning) => String(warning).startsWith('Proof did not run: '))
          ?? proofNotRunReason(runs.find((run) => run.state === 'base') ?? null, null));
      out.push(`Proof: ${command} gave no result at the head (--allow-unproven accepts it): ${why}`);
    }
  }
  return out;
}

// ---- Text ----

/**
 * The text view. Lists stop at `top` with `…and N more`; JSON has everything.
 *
 * @param {object} receipt
 * @param {{top?: number}} [options]
 * @returns {string}
 */
export function renderReceiptText(receipt, { top = 40 } = {}) {
  const lines = [];
  const limit = Number.isInteger(top) && top > 0 ? top : 40;
  /** Up to `limit` entries, then how many more. */
  const cut = (list, render, indent = '    ') => {
    for (const entry of list.slice(0, limit)) lines.push(...[].concat(render(entry)));
    const rest = more(list.length, Math.min(list.length, limit));
    if (rest) lines.push(`${indent}${rest}${IN_JSON}`);
  };
  const { change, delta, reach, rules, claims, proof } = receipt;
  const revision = headRevision(change);

  // Header: the two sides, and what changed between them.
  lines.push(change?.mode === 'range'
    ? `receipt of ${shown(change.range)}: head ${short(change.head?.sha)} against ${short(change.base?.sha)}, the merge base with ${shown(change.base?.ref)}`
    : `receipt of ${stateWord(change)} against HEAD ${short(change?.base?.sha)}`);
  const files = change?.files ?? {};
  lines.push(`  ${count(files.changed)} changed file(s): ${count(files.untracked)} untracked, ${count(files.deleted)} deleted`);
  lines.push('');

  // The architecture delta.
  lines.push(`Architecture delta: ${deltaCounts(delta)}`);
  if (delta?.summary && !deltaChanged(delta)) {
    lines.push(`  No component or relationship changed (${count(delta.head?.components)} component(s) in both).`);
  }
  cut(changedDelta(delta), (entry) => {
    const name = entry.from !== undefined ? `${shown(entry.from)} -> ${shown(entry.to)}` : shown(entry.id);
    const fields = entry.status === 'changed' ? ` (${asArray(entry.changes).map((item) => flat(item.field)).join(', ')})` : '';
    const cite = deltaCite(entry);
    return `  ${STATUS_MARK[entry.status] ?? '?'} ${entry.status} ${name}${fields}${cite ? `  ${shown(cite)}` : ''}`;
  }, '  ');
  cut(asArray(delta?.gaps), (gap) => `  ${shown(gap.code)}: ${flat(gap.message)}`, '  ');
  lines.push('');

  // The reach: impact's report.
  const s = reach?.summary ?? {};
  lines.push(`Reach, by imports (not behaviour): ${count(s.changed)} changed, ${count(s.reached)} file(s) reached, `
    + `${count(s.impactedComponents)} component(s) reached beyond the ${count(s.changedComponents)} changed, ${count(s.tests)} test(s), `
    + `${count(s.mayAlsoAffect)} may-also-affect, ${count(s.gaps)} gap(s)`);
  const changed = asArray(reach?.changed);
  if (changed.length) {
    lines.push(`  Changed files (${changed.length}):`);
    cut(changed, (entry) => `    ${STATUS_LETTER[entry.status] ?? '?'}  ${entry.from ? `${shown(entry.from)} -> ` : ''}${shown(entry.path)}`
      + `${entry.component ? `  [${shown(entry.component)}]` : ''}${entry.untracked ? '  (untracked)' : ''}`);
  }
  const impacted = asArray(reach?.components?.impacted);
  if (impacted.length) {
    lines.push(`  Components reached (${impacted.length}):`);
    cut(impacted, (entry) => `    ${shown(entry.id)}  depth ${count(entry.depth)}, ${count(entry.files)} file(s) reached, first ${shown(entry.firstFile)}`);
  }
  const tests = asArray(reach?.tests);
  lines.push(`  Tests that reach a changed file by imports (${tests.length}), not coverage:`);
  if (!tests.length) lines.push('    none');
  cut(tests, (entry) => {
    const first = asArray(entry.chain)[0]?.cite;
    return `    ${shown(entry.path)}  d${count(entry.depth)}${entry.side === 'base' ? '  (at the base)' : ''}`
      + `${first ? `  ${shown(shortCite(first))}` : entry.depth === 0 ? '  (changed)' : ''}`;
  });
  const may = asArray(reach?.mayAlsoAffect);
  if (may.length) {
    lines.push(`  May also be affected, not proven (${may.length}):`);
    cut(may, (entry) => `    ${shown(shortCite(entry.cite ?? `${entry.path}:${entry.line ?? '?'}`))}  ${flat(entry.reason)}`
      + `${entry.specifier !== undefined ? `: ${JSON.stringify(String(entry.specifier))}` : ''}`);
  }
  lines.push('');

  // Rules: the head's rule file on both sides.
  if (!rules) {
    lines.push('Rules: no rule file at the head, so no rule is checked.');
  } else {
    lines.push(`Rules (${shown(rules.path ?? 'architecture-rules.json')}, ${count(rules.total)} rule(s)): `
      + `at the base ${ruleTally(rules.base)}; at the head ${ruleTally(rules.head)}`);
    lines.push(rules.baseline
      ? `  baseline applied at the head: ${shown(rules.baseline.path)} (${rules.baseline.source === 'given' ? 'given' : 'beside the rule file'})`
      : '  baseline: none applied');
    const crossed = asArray(rules.crossed);
    lines.push(`  Crossed (${crossed.length}):`);
    if (!crossed.length) lines.push('    none');
    cut(crossed, (rule) => {
      const out = [`    ${shown(rule.id)} (${flat(rule.kind)}): ${flat(rule.base)} -> ${flat(rule.head)}. ${flat(rule.reason)}`];
      const violations = asArray(rule.violations);
      for (const violation of violations.slice(0, 10)) {
        const state = violation.baselineState ? `${STATE_WORD[violation.baselineState] ?? flat(violation.baselineState)}  ` : '';
        // An autorun site is the autorun map's text: every invisible character spelled out, emoji parts too.
        const cites = siteCites(violation, revision).slice(0, 3).map((cite) => (violation.trigger ? visible(shown(cite)) : shown(cite)));
        out.push(`      ${state}${violationWords(violation, shown)}${cites.length ? `  ${cites.join(', ')}` : ''}`);
      }
      if (violations.length > 10) out.push(`      …and ${violations.length - 10} more`);
      return out;
    });
    const improved = asArray(rules.improved);
    if (improved.length) {
      lines.push(`  Improved (${improved.length}):`);
      cut(improved, (rule) => `    ${shown(rule.id)} (${flat(rule.kind)}): ${flat(rule.base)} -> ${flat(rule.head)}`);
    }
    cut(asArray(rules.notes), (note) => `  note: ${shown(note.id)}: ${flat(note.note)}`, '  ');
  }
  lines.push('');

  // Claims, at the head.
  if (claims) {
    const results = asArray(claims.results);
    lines.push(`Claims at the head (${results.length}):`);
    const body = renderClaimsText({ ...claims, results: results.slice(0, limit) });
    if (body) lines.push(...body.split(NEWLINE).map((line) => `  ${line}`));
    const rest = more(results.length, Math.min(results.length, limit));
    if (rest) lines.push(`  ${rest} claims${IN_JSON}`);
    lines.push(`  ${claimsSummary(claims)}`);
    if (count(claims.unproven) > 0) lines.push(`  ${CLAIMS_UNPROVEN_LINE}`);
    lines.push('');
  }

  // Proof, only when the user asked for it. No durations: those are in JSON.
  if (proof) {
    lines.push(`Proof: ${proof.verdict}, the outcome of ${shown(proof.command)} and nothing more`);
    if (proof.setup) lines.push(`  setup: ${shown(proof.setup)}`);
    const runs = asArray(proof.runs);
    if (!runs.length) lines.push('  no run: the head could not be made into a commit (see the warnings)');
    for (const run of runs) {
      const where = run.snapshot ? `  snapshot of ${stateWord(change)}` : '';
      lines.push(`  ${run.state}  ${short(run.sha)}${where}  ${flat(run.outcome)}${exitText(run)}`);
      // The output of a run that did not pass, and why one was skipped.
      if (FAILED_RUN.has(run.outcome) || run.outcome === 'skipped') for (const line of asArray(run.tail)) lines.push(`      | ${flat(line)}`);
    }
    const reason = notRunReason(proof);
    if (reason) lines.push(`  ${reason}.`);
    lines.push('');
  }

  // Gaps: what the reach could not establish.
  const gaps = asArray(reach?.gaps);
  if (gaps.length) {
    lines.push(`Gaps (${gaps.length}): what this could not establish`);
    cut(gaps, (gap) => `  ${flat(gap.kind)}: ${flat(gap.reason)}`, '  ');
    lines.push('');
  }
  lines.push(receipt.claim);
  return lines.join(NEWLINE);
}

// ---- Markdown ----

/** A fence longer than any run of backticks in `body`, so the body cannot close it. */
function fenceFor(body) {
  const longest = Math.max(0, ...(String(body).match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function reachSection(receipt, limit) {
  const { reach } = receipt;
  const s = reach?.summary ?? {};
  const lines = ['### Reach', '',
    `**${count(s.changed)}** changed · **${count(s.reached)}** file(s) reached by imports · `
    + `**${count(s.impactedComponents)}** component(s) reached beyond the ${count(s.changedComponents)} changed · `
    + `**${count(s.tests)}** test(s) · **${count(s.mayAlsoAffect)}** may-also-affect · **${count(s.gaps)}** gap(s). `
    + 'Import reachability, not behaviour; tests listed are not coverage.'];
  const fold = (summary, list, render) => {
    if (!list.length) return;
    lines.push('', `<details><summary>${summary} (${list.length})</summary>`, '');
    for (const entry of list.slice(0, limit)) lines.push(render(entry));
    const rest = more(list.length, Math.min(list.length, limit));
    if (rest) lines.push(`- ${rest}`);
    lines.push('', '</details>');
  };
  fold('Changed files', asArray(reach?.changed), (entry) => `- ${STATUS_LETTER[entry.status] ?? '?'} `
    + `${entry.from ? `${code(entry.from)} → ` : ''}${code(entry.path)}${entry.component ? ` (${code(entry.component)})` : ''}`
    + `${entry.untracked ? ' (untracked)' : ''}`);
  fold('Components reached beyond the changed', asArray(reach?.components?.impacted), (entry) => `- ${code(entry.id)} — depth `
    + `${count(entry.depth)}, ${count(entry.files)} file(s), first ${code(entry.firstFile)}`);
  fold('Tests that reach a changed file by imports', asArray(reach?.tests), (entry) => {
    const first = asArray(entry.chain)[0]?.cite;
    return `- ${code(entry.path)} d${count(entry.depth)}${entry.side === 'base' ? ' (at the base)' : ''}`
      + `${first ? ` — ${code(shortCite(first))}` : entry.depth === 0 ? ' (changed)' : ''}`;
  });
  fold('May also be affected — not proven', asArray(reach?.mayAlsoAffect), (entry) => '- '
    + `${code(shortCite(entry.cite ?? `${entry.path}:${entry.line ?? '?'}`))} ${text(entry.reason)}`
    + `${entry.specifier !== undefined ? `: ${code(entry.specifier)}` : ''}`);
  const gaps = asArray(reach?.gaps);
  if (gaps.length) {
    const room = Math.max(limit, 1);
    lines.push('', '**Gaps** — what this could not establish:', '');
    for (const gap of gaps.slice(0, room)) lines.push(`- ${code(gap.kind)}: ${text(gap.reason)}`);
    const rest = more(gaps.length, Math.min(gaps.length, room));
    if (rest) lines.push(`- ${rest}`);
  }
  return lines;
}

function rulesSection(receipt, limit) {
  const { rules, change } = receipt;
  const lines = ['### Rules crossed', ''];
  if (!rules) {
    lines.push('No rule file at the head — rules not checked.');
    return { lines, summary: 'not checked' };
  }
  const crossed = asArray(rules.crossed);
  const improved = asArray(rules.improved);
  lines.push(`${count(rules.total)} rule(s) in ${code(rules.path ?? 'architecture-rules.json')}, judged on both sides: `
    + `at the base ${ruleTally(rules.base)}; at the head ${ruleTally(rules.head)}.`);
  lines.push('', rules.baseline
    ? `**Baseline** ${code(rules.baseline.path)} applied at the head (${rules.baseline.source === 'given' ? 'given' : 'beside the rule file'}): `
      + 'a violation it lists is shown as known.'
    : '**Baseline:** none applied.');
  lines.push('');
  if (!crossed.length) lines.push('No rule crossed.');
  else {
    const rows = Math.max(limit * 10, 1);
    lines.push('| Rule | Base → head | Why |', '|---|---|---|');
    for (const rule of crossed.slice(0, rows)) {
      lines.push(`| ${code(rule.id, { inTable: true })} | ${text(rule.base)} → **${text(rule.head)}** | ${text(rule.reason)} |`);
    }
    if (crossed.length > rows) lines.push(`| …and ${crossed.length - rows} more rule(s) | | |`);
    const room = Math.min(limit, 10);
    for (const rule of crossed.slice(0, limit)) {
      const violations = asArray(rule.violations);
      if (!violations.length) continue;
      lines.push('', `**${code(rule.id)}**`, '');
      for (const violation of violations.slice(0, room)) {
        const word = STATE_WORD[violation.baselineState] ?? text(violation.baselineState);
        const state = violation.baselineState ? `${violation.baselineState === 'unchanged' ? word : `**${word}**`} ` : '';
        const cites = siteCites(violation, headRevision(change)).slice(0, 3)
          .map((cite) => code(violation.trigger ? visible(cite) : cite));
        lines.push(`- ${state}${violationWords(violation, (value) => code(value), autorunMarkdown)}${cites.length ? ` — ${cites.join(', ')}` : ''}`);
      }
      const rest = more(violations.length, Math.min(violations.length, room));
      if (rest) lines.push(`- ${rest}`);
    }
  }
  if (improved.length) {
    const room = Math.max(limit, 1);
    lines.push('', `**Improved** (${improved.length}): ${improved.slice(0, room)
      .map((rule) => `${code(rule.id)} ${text(rule.base)} → ${text(rule.head)}`).join(', ')}`
      + `${improved.length > room ? `, …and ${improved.length - room} more` : ''}`);
  }
  const notes = asArray(rules.notes);
  for (const note of notes.slice(0, limit)) lines.push('', `> ${code(note.id)}: ${text(note.note)}`);
  if (notes.length > limit) lines.push('', `> …and ${notes.length - limit} more note(s), all in the JSON receipt.`);
  return { lines, summary: `${crossed.length} crossed, ${improved.length} improved` };
}

function proofSection(receipt, limit) {
  const { proof, change } = receipt;
  const lines = ['### Proof', '', `**${text(proof.verdict)}** — the outcome of ${code(proof.command)}, nothing more.`];
  if (proof.setup) lines.push('', `Setup: ${code(proof.setup)}`);
  const runs = asArray(proof.runs);
  lines.push('');
  if (!runs.length) lines.push('No run: the head could not be made into a commit.');
  for (const run of runs) {
    const where = run.snapshot ? ` (snapshot of ${stateWord(change)})` : '';
    lines.push(`- ${text(run.state)} ${code(short(run.sha))}${where}: **${text(run.outcome)}**${exitText(run)}`);
  }
  const reason = notRunReason(proof);
  if (reason) lines.push('', `${text(reason)}.`);
  if (limit > 0) {
    // The output of runs that did not pass, as the text view shows it; a pass is its verdict.
    for (const run of runs.filter((entry) => entry.outcome !== 'pass')) {
      // The command's own output: a fenced block shows it as typed, whatever it holds.
      const tail = asArray(run.tail).slice(-limit * 2).map((line) => flat(line).replace(/\t/g, '  ').slice(0, 300));
      if (!tail.length) continue;
      const body = tail.join(NEWLINE);
      const fence = fenceFor(body);
      lines.push('', `<details><summary>${text(run.state)} run: the last ${tail.length} line(s) of output</summary>`, '',
        fence, body, fence, '', '</details>');
    }
  }
  return lines;
}

function renderMarkdown(receipt, limit) {
  const { change } = receipt;
  const files = change?.files ?? {};
  const delta = deltaSection(receipt.delta, limit);
  const rules = rulesSection(receipt, limit);
  const claims = receipt.claims ? renderClaimsMarkdown(receipt.claims, { limit, glyphs: OUTCOME_WORDS }) : null;
  const what = change?.mode === 'range'
    ? `${code(change.range)}: head ${code(short(change.head?.sha))} against ${code(short(change.base?.sha))}, the merge base with ${code(change.base?.ref)}`
    : `${stateWord(change)} against HEAD ${code(short(change?.base?.sha))}`;
  const lines = [
    RECEIPT_MARKER,
    '## Change receipt',
    '',
    `**Change:** ${what} · ${count(files.changed)} changed file(s), ${count(files.untracked)} untracked, ${count(files.deleted)} deleted`,
    '',
    `**Delta:** ${delta.summary ?? 'none'} · **Rules:** ${rules.summary}`
      + `${receipt.claims ? ` · **Claims:** ${claimsSummary(receipt.claims)}` : ''}`
      + `${receipt.proof ? ` · **Proof:** ${text(receipt.proof.verdict)}` : ''}`,
  ];
  const warnings = asArray(receipt.warnings);
  for (const warning of warnings.slice(0, limit)) lines.push('', `> **Warning:** ${text(warning)}`);
  if (warnings.length > limit) lines.push('', `> ${warnings.length - limit} more warning(s); see the text or JSON receipt.`);
  lines.push('', ...delta.lines, '', ...reachSection(receipt, limit), '', ...rules.lines);
  if (claims) {
    lines.push('', '### Claims', '', ...claims.lines, '', claims.summary);
    if (count(receipt.claims.unproven) > 0) lines.push('', `> ${text(CLAIMS_UNPROVEN_LINE)}`);
  }
  if (receipt.proof) lines.push('', ...proofSection(receipt, limit));
  lines.push('', '---', `> ${receipt.claim}`);
  return lines.join(NEWLINE);
}

/**
 * The receipt as a pull-request description: at most MAX_BODY characters,
 * re-rendered with shorter lists until it fits, so a cut never lands inside a
 * code span, a table or an open <details>.
 *
 * @param {object} receipt
 * @returns {string}
 */
export function renderReceiptMarkdown(receipt) {
  let markdown = renderMarkdown(receipt, LIMITS[0]);
  for (const limit of LIMITS.slice(1)) {
    if (markdown.length <= MAX_BODY) break;
    markdown = renderMarkdown(receipt, limit);
  }
  if (markdown.length <= MAX_BODY) return markdown;
  // Even the counts do not fit (thousands of crossed rules): say so rather
  // than post a body the forge would refuse.
  return [RECEIPT_MARKER, '## Change receipt', '',
    'This receipt is too large for a pull-request description even with every list cut to its count. '
    + 'Run `mirofy receipt --format json` for all of it.', '', '---', `> ${receipt.claim}`].join(NEWLINE);
}

/**
 * The receipt as JSON. It can carry autorun commands, so it is written as the
 * autorun map's JSON is: invisible characters, DEL and C1 controls as `\uXXXX`
 * escapes. It parses back to the same receipt.
 *
 * @param {object} receipt
 * @returns {string}
 */
export function renderReceiptJson(receipt) {
  return inertJson(receipt);
}
