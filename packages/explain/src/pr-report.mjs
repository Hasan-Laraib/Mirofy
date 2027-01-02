// The pull-request report the GitHub Action posts (row 6.27).
//
// One comment, edited in place on every push, that says two things: what the
// evidence says differently between the base and the head (drift, from
// drift.mjs), and how the head fares against the repository's architecture
// rules (assert.mjs).
//
// The two are deliberately unequal. Drift is information: a fact appeared,
// vanished or moved, and a reviewer can go and look. It never counts toward
// failure -- a check that went red because a fact changed would go red on
// every pull request that does any work. A VIOLATED rule is the only thing
// counted in `violations`, and it is the action, not this module, that decides
// whether a violation fails the build (`fail-on`).
//
// Rules keep their three outcomes. An UNPROVEN rule found no violation over a
// scan that could not read every file. It is not a violation, so it is not
// counted, and it is not a pass, so it is never shown as one. Absence is said
// out loud too: with no rule file the report says rules were not checked,
// because a comment silent about rules reads as "the rules passed".
//
// WHICH rules gate is a security question, not a convenience. Rules read from
// the pull request's own head can be deleted or loosened by the pull request
// they are meant to judge, which disarms the gate. So the gating evaluation
// uses the BASE's rule file (against the head's model), and a head that
// changes the file gets its rules evaluated as well, shown as proposed and
// never counted.
//
// A baseline (row 6.60) changes what counts, not what is shown. A violation
// the gating baseline lists is shown as known and not counted; a new one is
// counted; one the baseline lists that is gone is shown for pruning. The
// baseline gates from the base for the same reason the rules do: a pull
// request that could add its own violations to the baseline would disarm the
// gate as surely as one that deleted the rule.
//
// Everything printed here that came from the repository under review is
// pull-request-controlled text, posted under the bot's name. It goes through
// `code()` or `text()`, which keep it from closing a code span, opening a
// link, pinging a user or injecting HTML.

import { OUTCOMES } from './assert.mjs';
import { deltaChanged, deltaMermaid, STATUS_MARK } from './repo-delta.mjs';
import { BASELINE_STATES } from './baseline.mjs';
import { visible, visibleKeepingEmoji } from './autorun.mjs';

/** The first line of every report. The action finds its own comment by it. */
export const PR_REPORT_MARKER = '<!-- mirofy:pr-report -->';

// GitHub rejects a comment body over 65,536 characters. The report is
// re-rendered with shorter lists until it fits, so a cut never lands inside a
// code span or an open <details>.
export const MAX_BODY = 60000;
const LIMITS = [20, 10, 5, 2, 1, 0];
// One scanned name can be arbitrarily long; no single value may eat the budget.
const MAX_VALUE = 300;

const asArray = (value) => (Array.isArray(value) ? value : []);
/** `1 import`, `2 imports`. */
const importsWord = (n) => `${n} ${Number(n) === 1 ? 'import' : 'imports'}`;

// Control characters other than tab and the line breaks clip makes spaces:
// written `\u{XXXX}`, as visible() writes invisible ones, so an escape
// sequence or a right-to-left override in a scanned name is shown, not obeyed.
// What an emoji is made of is kept (visibleKeepingEmoji); the autorun rows
// arrive already through visible(), so nothing in them is kept.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const clip = (value, max = MAX_VALUE) => {
  const flat = String(value ?? '').replace(/[\r\n]+/g, ' ');
  // Cut first, then escape, so the cut never lands inside an escape; a value
  // escaped before it got here (an autorun row) loses a half-cut escape whole.
  const cut = flat.length > max ? `${flat.slice(0, max).replace(/\\u\{[0-9A-F]{0,6}$/, '')}…` : flat;
  return visibleKeepingEmoji(cut)
    .replace(CONTROL, (character) => `\\u{${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`);
};

/**
 * A scanned name as inline code.
 *
 * Nothing inside a code span is markdown or HTML, so the only escape is the
 * span itself: a backtick would close it, so it is replaced. Inside a table a
 * pipe still splits the cell even within a code span, so it is escaped there.
 */
export function code(value, { inTable = false } = {}) {
  let inner = clip(value).replace(/`/g, "'");
  if (inTable) inner = inner.replace(/\|/g, '\\|');
  return `\`${inner}\``;
}

/**
 * Pull-request-controlled prose, made inert.
 *
 * Entity-escapes `& < >` (no raw HTML), backslash-escapes the markdown
 * punctuation that builds links and emphasis (`[ ] * _ \` plus backtick and
 * pipe), and breaks `@` mentions with a zero-width joiner, so a rule reason or
 * an error message cannot ping a user or a team from the bot's account.
 */
export function text(value) {
  return clip(value, 500)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\[\]*_`|]/g, (ch) => `\\${ch}`)
    .replace(/@/g, '@\u200D');
}

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : '?');

/**
 * A `no-new-autorun` violation in Markdown: its file and line, kind, event,
 * name and command, each a code span, and `×n` for more than one copy.
 *
 * @param {Record<string, any>} violation
 */
export function autorunMarkdown(violation) {
  const given = (value) => value !== null && value !== undefined;
  // Repository text: invisible characters made visible, then a code span.
  const shown = (value) => code(visible(value));
  return `${shown(`${violation.path}:${violation.line}`)} ${shown(violation.trigger)}`
    + `${given(violation.event) ? ` ${shown(violation.event)}` : ''}${given(violation.name) ? ` (${shown(violation.name)})` : ''}`
    + `: ${shown(violation.command ?? violation.detail ?? '-')}`
    + `${Number(violation.count) > 1 ? ` \u00D7${number(violation.count)}` : ''}`
    + `${violation.baselineCount !== undefined ? `, baseline \u00D7${number(violation.baselineCount)}` : ''}`;
}

function describeViolation(violation) {
  if (violation.trigger) return autorunMarkdown(violation);
  if (violation.cycle) {
    const among = Array.isArray(violation.members) ? ` among ${violation.members.map((id) => code(id)).join(', ')}` : '';
    return `cycle${among}: ${asArray(violation.cycle).map((id) => code(id)).join(' → ')}`;
  }
  if (violation.missing) return `${code(violation.from)} reaches nothing matching ${code(violation.to)}`;
  if (violation.component) return `${code(violation.component)}: ${number(violation.degree)} > ${number(violation.limit)}`;
  const imports = Number.isFinite(Number(violation.imports)) && violation.imports
    ? ` (${importsWord(number(violation.imports))}${violation.baselineImports !== undefined ? `, baseline ${number(violation.baselineImports)}` : ''})` : '';
  return `${code(violation.from)} → ${code(violation.to)}${imports}`;
}

/** A rule whose every violation the baseline already lists. */
const knownOnly = (result) => result.outcome === OUTCOMES.FAIL && result.newViolations === 0;

/**
 * Rules that count toward `violations`. Without a baseline, every violated
 * rule; with one, only a rule with a violation the baseline does not list (or
 * a listed fan-in or fan-out that has grown).
 */
const gating = (assertResult) => asArray(assertResult?.results)
  .filter((r) => r.outcome === OUTCOMES.FAIL && !(assertResult.baseline && knownOnly(r)));

const STATE_LABEL = {
  [BASELINE_STATES.NEW]: '**new**',
  [BASELINE_STATES.UPDATED]: '**grown**',
  [BASELINE_STATES.UNCHANGED]: 'known',
};

function outcomeLabel(result) {
  if (knownOnly(result)) return 'known violations only (baseline)';
  if (result.outcome === OUTCOMES.FAIL) return '**violated**';
  if (result.outcome === OUTCOMES.UNPROVEN) return '**unproven**';
  const resting = Number(result.restsOnAcknowledgements) || 0;
  return resting > 0 ? `pass (rests on ${resting} acknowledged gap(s))` : 'pass';
}

const counted = (assertResult, outcome) => asArray(assertResult?.results).filter((r) => r.outcome === outcome).length;

/** Lines for one evaluated rule set: the table, the violations, the unproven note. */
function ruleLines(assertResult, limit) {
  const results = asArray(assertResult.results);
  const lines = ['| Rule | Result | Detail |', '|---|---|---|'];
  const rows = limit * 10;
  for (const result of results.slice(0, rows)) {
    lines.push(`| ${code(result.id, { inTable: true })} | ${outcomeLabel(result)} | ${text(result.reason)} |`);
  }
  if (results.length > rows) lines.push(`| …and ${results.length - rows} more rule(s) | | |`);

  for (const result of results.filter((r) => r.outcome === OUTCOMES.FAIL)) {
    // New ones first: they are what a reviewer has to act on.
    const violations = [...asArray(result.violations)].sort((a, b) =>
      Number(a.baselineState === BASELINE_STATES.UNCHANGED) - Number(b.baselineState === BASELINE_STATES.UNCHANGED));
    const shown = Math.min(limit, 10);
    lines.push('', `**${code(result.id)}**`, '');
    for (const violation of violations.slice(0, shown)) {
      const sites = asArray(violation.sites);
      const evidence = (sites.length ? sites.map(cite) : asArray(violation.evidence).map(cite)).slice(0, 3);
      const state = violation.baselineState ? `${STATE_LABEL[violation.baselineState] ?? ''} ` : '';
      // An autorun violation's file names are repository text too: invisible characters made visible.
      const quoted = (e) => code(violation.trigger ? visible(e) : e);
      lines.push(`- ${state}${describeViolation(violation)}${evidence.length ? ` — evidence: ${evidence.map(quoted).join(', ')}` : ''}`);
    }
    if (violations.length > shown) lines.push(`- …and ${violations.length - shown} more`);
  }

  if (counted(assertResult, OUTCOMES.UNPROVEN) > 0) {
    lines.push('', '> An unproven rule is not a passing rule. No violation was found, but the scan could not '
      + 'read every file, and a violation could be in one it missed. It is not counted as a violation either.'
      + `${assertResult.baseline ? ' A baseline does not cover it: it accepts violations, not missing evidence.' : ''}`);
  }
  if (assertResult.baseline) lines.push('', ...baselineLines(assertResult.baseline, limit));
  return lines;
}

/** A citation as text: `path:line`, or the path alone when no line was read. */
function cite(ref) {
  if (typeof ref === 'string') return ref;
  if (ref && Number.isInteger(ref.startLine)) {
    return `${ref.path}:${ref.startLine}${ref.endLine && ref.endLine !== ref.startLine ? `-${ref.endLine}` : ''}`;
  }
  if (ref && Array.isArray(ref.lines)) return `${ref.path}:${ref.lines[0]}`;
  return String(ref?.path ?? ref?.document ?? '?');
}

function baselineLines(baseline, limit) {
  const fixed = asArray(baseline.fixed);
  const confirmed = fixed.filter((entry) => entry.confirmed).length;
  const lines = [`**Baseline** ${code(baseline.path ?? 'baseline')}: ${number(baseline.new)} new, `
    + `${number(baseline.updated)} grown, ${number(baseline.unchanged)} known, ${fixed.length} no longer found`
    + `${fixed.length ? ` (${confirmed} confirmed fixed)` : ''}. Only new and grown violations count.`];
  if (fixed.length) {
    lines.push('', `<details><summary>No longer found (${fixed.length})</summary>`, '');
    for (const entry of fixed.slice(0, limit)) {
      lines.push(`- ${code(entry.fingerprint)} — ${entry.confirmed ? 'fixed; prune it with `mirofy assert --update-baseline`'
        : 'not confirmed: the scan has unread files'}`);
    }
    if (fixed.length > limit) lines.push(`- …and ${fixed.length - limit} more`);
    lines.push('', '</details>');
  }
  for (const warning of asArray(baseline.warnings).slice(0, Math.max(limit, 1))) lines.push('', `> **Baseline warning:** ${text(warning)}`);
  return lines;
}

function summaryOf(assertResult) {
  const total = asArray(assertResult.results).length;
  const known = assertResult.baseline ? asArray(assertResult.results).filter(knownOnly).length : 0;
  return `${gating(assertResult).length} violated, ${counted(assertResult, OUTCOMES.UNPROVEN)} unproven, `
    + `${known ? `${known} with known violations only, ` : ''}`
    + `${counted(assertResult, OUTCOMES.PASS)} passed of ${total}`;
}

function rulesSection({ assertResult, hasRules, rulesError, rulesPath, rulesFrom, failOn, proposed }, limit) {
  const lines = ['### Rules', ''];
  let summary;

  if (rulesFrom === 'head' && failOn === 'rule-violation') {
    lines.push('> **Warning:** the gate reads its rules from this pull request\'s head (`rules-from: head`), '
      + 'so this pull request can loosen or delete the rules that judge it.', '');
  }

  if (!hasRules) {
    lines.push(`No ${code(rulesPath)} — rules not checked.`);
    summary = 'not checked';
  } else if (rulesError || !assertResult) {
    lines.push(`Rules could not be evaluated: ${text(rulesError ?? 'no result')}`, '',
      'Nothing about the rules is known from this run, so none is shown as holding.');
    summary = 'could not be evaluated';
  } else {
    lines.push(...ruleLines(assertResult, limit));
    summary = summaryOf(assertResult);
  }

  if (proposed) {
    lines.push('', '#### Proposed rules (not gating)', '');
    if (proposed.deleted) {
      lines.push(`This PR deletes ${code(rulesPath)}; the gate used the base version.`);
    } else {
      lines.push(hasRules
        ? `This PR changes ${code(rulesPath)}; the gate used the base version.`
        : `This PR adds ${code(rulesPath)}; the base has none, so no rule gates this PR.`, '');
      if (proposed.rulesError || !proposed.assertResult) {
        lines.push(`The proposed rules could not be evaluated: ${text(proposed.rulesError ?? 'no result')}`);
      } else {
        lines.push(`${summaryOf(proposed.assertResult)}. None of these count toward \`violations\`.`, '',
          ...ruleLines(proposed.assertResult, limit));
      }
    }
  }
  return { lines, summary };
}

function factLine(entry) {
  return `- ${code(entry.subject)} **${text(entry.predicate)}** ${code(entry.object)}`
    + `${entry.path ? ` — ${code(entry.path)}` : ''}`;
}

function driftSection(drift, limit) {
  const counts = drift?.counts ?? { added: 0, removed: 0, moved: 0, base: 0, head: 0 };
  const lines = ['### Architecture drift', ''];
  const changed = counts.added + counts.removed + counts.moved;

  if (changed === 0) {
    lines.push(`No architecture facts changed. ${number(counts.head)} fact(s) in both scans.`);
  } else {
    lines.push('| | facts |', '|---|---|',
      `| added | ${number(counts.added)} |`, `| removed | ${number(counts.removed)} |`, `| moved | ${number(counts.moved)} |`,
      '', `${number(counts.base)} fact(s) in the base, ${number(counts.head)} in the head.`);

    // Collapsed: the counts are the summary, and a long list open by default
    // pushes the rules off the screen.
    /** @type {Array<{heading: string, entries: Array<any>, render: (entry: any) => string}>} */
    const groups = [
      { heading: 'Added', entries: asArray(drift.added), render: factLine },
      { heading: 'Removed', entries: asArray(drift.removed), render: factLine },
      {
        heading: 'Moved',
        entries: asArray(drift.moved),
        render: (entry) => `${factLine({ ...entry, path: null })} — ${code(entry.from)} → ${code(entry.to)}`,
      },
    ];
    for (const { heading, entries, render } of groups) {
      if (entries.length === 0) continue;
      lines.push('', `<details><summary>${heading} (${entries.length})</summary>`, '');
      for (const entry of entries.slice(0, limit)) lines.push(render(entry));
      if (entries.length > limit) lines.push(`- …and ${entries.length - limit} more`);
      lines.push('', '</details>');
    }
  }

  // Both are written by drift.mjs from counts, not from scanned text.
  if (drift?.caveat) lines.push('', `> ${drift.caveat}`);
  if (drift?.claim) lines.push('', `> ${drift.claim}`);
  return { lines, summary: changed === 0 ? 'no change' : `+${counts.added} −${counts.removed} ~${counts.moved}` };
}

/**
 * The architecture delta: the change drawn on the diagram, as Mermaid.
 *
 * GitHub renders a mermaid block in a comment with nothing hosted and nothing
 * fetched, so the picture needs no permission the comment does not already
 * have. Every state carries a mark in its label and a line style, never colour
 * alone. Each listed change names the file it rests on, at the revision it
 * came from; the full citations are in the delta artifact.
 *
 * @param {object} delta what repositoryDelta() returns
 * @param {number} [limit] list entries per group
 */
export function deltaSection(delta, limit = 20) {
  const lines = ['### Architecture delta', ''];
  if (!delta) return { lines: [], summary: null };
  const { components: c, relationships: r } = delta.summary;
  const summary = `components +${c.added} −${c.removed} ~${c.changed}, relationships +${r.added} −${r.removed} ~${r.changed}`;
  if (!deltaChanged(delta)) {
    lines.push(`No component or relationship changed. ${number(delta.head.components)} component(s) in both revisions.`);
    return { lines, summary: 'no change' };
  }
  lines.push('| | added | removed | changed | unchanged |', '|---|---|---|---|---|',
    `| components | ${c.added} | ${c.removed} | ${c.changed} | ${c.unchanged} |`,
    `| relationships | ${r.added} | ${r.removed} | ${r.changed} | ${r.unchanged} |`);
  if (limit > 0) {
    lines.push('', '```mermaid', deltaMermaid(delta), '```',
      '', '<sub>`+` added (heavy line) · `−` removed (dashed) · `~` changed (dotted)</sub>');
  }
  const changed = [
    ...asArray(delta.components).filter((entry) => entry.status !== 'unchanged'),
    ...asArray(delta.relationships).filter((entry) => entry.status !== 'unchanged'),
  ];
  const cited = (entry) => {
    const side = entry.status === 'removed' ? entry.base : entry.head;
    const first = asArray(side?.evidence)[0];
    return first ? ` — ${code(first.ref)}` : '';
  };
  const what = (entry) => asArray(entry.changes).map((change) => change.field).join(', ');
  lines.push('', `<details><summary>Changes (${changed.length})</summary>`, '');
  for (const entry of changed.slice(0, limit)) {
    const name = entry.from !== undefined ? `${code(entry.from)} → ${code(entry.to)}` : code(entry.id);
    lines.push(`- ${STATUS_MARK[entry.status]} ${entry.status} ${name}${entry.status === 'changed' ? ` (${text(what(entry))})` : ''}${cited(entry)}`);
  }
  if (changed.length > limit) lines.push(`- …and ${changed.length - limit} more`);
  lines.push('', '</details>');
  for (const gap of asArray(delta.gaps)) lines.push('', `> ${code(gap.code)} ${text(gap.message)}`);
  return { lines, summary };
}

/**
 * Build the pull-request report.
 *
 * @param {object} options
 * @param {object} options.drift what evidenceDrift() returns
 * @param {object} [options.assertResult] the GATING evaluation: what assertRules() returns
 * @param {boolean} options.hasRules whether the gating rule file exists
 * @param {string} [options.rulesError] why the gating rule file could not be evaluated
 * @param {string} [options.rulesPath] the rule file's name, as the reader knows it
 * @param {string} [options.rulesFrom] 'base' (default) or 'head': where the gating rules came from
 * @param {string} [options.failOn] the action's fail-on, for the rules-from-head warning
 * @param {{assertResult?: object, rulesError?: string, deleted?: boolean}} [options.proposed]
 *        the head's rules when they differ from the gating ones; shown, never counted
 * @param {string} [options.artifactUrl] where the rendered head diagram was uploaded
 * @param {object} [options.delta] what repositoryDelta() returns, when the delta was drawn
 * @param {string} [options.baselineNote] one line about the baseline file itself (missing, changed)
 * @param {Array<{label: string, render: (limit: number) => {lines: string[], summary: string}}>} [options.sections]
 *        more sections (pr-facts-view.mjs), shown after the rules and before the drift, each rendered at the
 *        same list limit as the rest; none given, the report is what it was without them
 * @param {{label: string, render: (limit: number) => {lines: string[], summary: string}}|null} [options.lead]
 *        a section shown before everything else (the gate verdict, gate-view.mjs), at the same list limit
 * @returns {{markdown: string, violations: number, unproven: number, baselined: number|string,
 *            fixed: number, rulesError: boolean}}
 */
export function prReport({
  drift, assertResult, hasRules, rulesError = null, rulesPath = 'architecture-rules.json',
  rulesFrom = 'base', failOn = 'none', proposed = null, artifactUrl = null, delta = null, baselineNote = null,
  sections = [], lead = null,
}) {
  const evaluated = hasRules && !rulesError && assertResult;
  const violations = evaluated ? gating(assertResult).length : 0;
  const unproven = evaluated ? counted(assertResult, OUTCOMES.UNPROVEN) : 0;

  const render = (limit) => {
    const rules = rulesSection({ assertResult, hasRules, rulesError, rulesPath, rulesFrom, failOn, proposed }, limit);
    // Written by the bin from file names it was given, never from scanned text.
    if (baselineNote) rules.lines.push('', `> ${baselineNote}`);
    const changes = driftSection(drift, limit);
    const drawn = deltaSection(delta, limit);
    const extra = asArray(sections).map((section) => ({ label: section.label, ...section.render(limit) }));
    const first = lead ? lead.render(limit) : null;
    const lines = [
      PR_REPORT_MARKER,
      ...(first ? [...first.lines, ''] : []),
      '## Mirofy architecture report',
      '',
      `**Rules:** ${rules.summary} · **Drift:** ${changes.summary}${drawn.summary ? ` · **Delta:** ${drawn.summary}` : ''}`
        + extra.map((section) => ` · **${section.label}:** ${section.summary}`).join(''),
    ];
    if (artifactUrl) {
      lines.push('', `[Rendered head diagram](${encodeURI(String(artifactUrl))}) (workflow artifact)`
        + `${delta ? ', with the interactive Before / Delta / After page and light and dark SVGs of the delta' : ''}`);
    }
    lines.push('', ...rules.lines, ...extra.flatMap((section) => ['', ...section.lines]),
      '', ...changes.lines, ...(drawn.lines.length ? ['', ...drawn.lines] : []), '', '---',
      '<sub>Drift never fails a build. Only a violated rule can, and only with `fail-on: rule-violation`.'
      + `${extra.length ? ' Red flags, collisions, reach and hotspots never fail a build.' : ''}`
      + `${lead ? ' The gate fails a build only with `fail-on: gate-block`.' : ''}</sub>`);
    return lines.join('\n');
  };

  // The first render that fits is kept; when none fits, the shortest one is.
  let markdown = render(LIMITS[0]);
  for (const limit of LIMITS.slice(1)) {
    if (markdown.length <= MAX_BODY) break;
    const next = render(limit);
    if (next.length < markdown.length) markdown = next;
  }
  return {
    markdown,
    violations,
    unproven,
    baselined: evaluated && assertResult.baseline ? Number(assertResult.baseline.unchanged) || 0 : 0,
    fixed: evaluated && assertResult.baseline ? asArray(assertResult.baseline.fixed).length : 0,
    rulesError: Boolean(hasRules && (rulesError || !assertResult)),
  };
}
