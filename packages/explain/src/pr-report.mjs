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

import { OUTCOMES } from './assert.mjs';

/** The first line of every report. The action finds its own comment by it. */
export const PR_REPORT_MARKER = '<!-- mirofy:pr-report -->';

// GitHub rejects a comment body over 65,536 characters. Lists are capped well
// below that; this is the backstop for a report that is long anyway.
const MAX_BODY = 60000;
const LIST_LIMIT = 20;
const VIOLATION_LIMIT = 10;

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * A scanned name as inline code.
 *
 * Subjects and objects come from the repository under review, which on a pull
 * request is the author's to choose. A backtick would close the code span and
 * let the rest render as markdown in a comment posted by the bot, so it is
 * replaced; a newline would break the list or table it sits in.
 */
function code(value) {
  return `\`${String(value ?? '').replace(/`/g, "'").replace(/[\r\n]+/g, ' ')}\``;
}

/** Text inside a table cell: a pipe would start a new column. */
const cell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

function describeViolation(violation) {
  if (violation.cycle) return `cycle ${asArray(violation.cycle).map(code).join(' → ')}`;
  if (violation.missing) return `${code(violation.from)} reaches nothing matching ${code(violation.to)}`;
  if (violation.component) return `${code(violation.component)}: ${violation.degree} > ${violation.limit}`;
  return `${code(violation.from)} → ${code(violation.to)}`;
}

function outcomeLabel(result) {
  if (result.outcome === OUTCOMES.FAIL) return '**violated**';
  if (result.outcome === OUTCOMES.UNPROVEN) return '**unproven**';
  const resting = result.restsOnAcknowledgements ?? 0;
  return resting > 0 ? `pass (rests on ${resting} acknowledged gap(s))` : 'pass';
}

function rulesSection({ assertResult, hasRules, rulesError, rulesPath }) {
  const lines = ['### Rules', ''];
  if (!hasRules) {
    lines.push(`No ${code(rulesPath)} — rules not checked.`);
    return { lines, summary: 'not checked' };
  }
  if (rulesError || !assertResult) {
    lines.push(`Rules could not be evaluated: ${cell(rulesError ?? 'no result')}`, '',
      'Nothing about the rules is known from this run, so none is shown as holding.');
    return { lines, summary: 'could not be evaluated' };
  }

  const { results = [], failed = 0, unproven = 0, passed = 0, total = results.length } = assertResult;
  lines.push('| Rule | Result | Detail |', '|---|---|---|');
  for (const result of results) {
    lines.push(`| ${code(result.id)} | ${outcomeLabel(result)} | ${cell(result.reason)} |`);
  }

  for (const result of results.filter((r) => r.outcome === OUTCOMES.FAIL)) {
    lines.push('', `**${code(result.id)}**`, '');
    for (const violation of asArray(result.violations).slice(0, VIOLATION_LIMIT)) {
      const evidence = asArray(violation.evidence).slice(0, 3);
      lines.push(`- ${describeViolation(violation)}${evidence.length ? ` — evidence: ${evidence.map(code).join(', ')}` : ''}`);
    }
    if (result.violations.length > VIOLATION_LIMIT) {
      lines.push(`- …and ${result.violations.length - VIOLATION_LIMIT} more`);
    }
  }

  if (unproven > 0) {
    lines.push('', '> An unproven rule is not a passing rule. No violation was found, but the scan could not '
      + 'read every file, and a violation could be in one it missed. It is not counted as a violation either.');
  }
  return { lines, summary: `${failed} violated, ${unproven} unproven, ${passed} passed of ${total}` };
}

function factLine(entry) {
  return `- ${code(entry.subject)} **${cell(entry.predicate)}** ${code(entry.object)}`
    + `${entry.path ? ` — ${code(entry.path)}` : ''}`;
}

function driftSection(drift) {
  const counts = drift?.counts ?? { added: 0, removed: 0, moved: 0, base: 0, head: 0 };
  const lines = ['### Architecture drift', ''];
  const changed = counts.added + counts.removed + counts.moved;

  if (changed === 0) {
    lines.push(`No architecture facts changed. ${counts.head} fact(s) in both scans.`);
  } else {
    lines.push('| | facts |', '|---|---|',
      `| added | ${counts.added} |`, `| removed | ${counts.removed} |`, `| moved | ${counts.moved} |`,
      '', `${counts.base} fact(s) in the base, ${counts.head} in the head.`);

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
      for (const entry of entries.slice(0, LIST_LIMIT)) lines.push(render(entry));
      if (entries.length > LIST_LIMIT) lines.push(`- …and ${entries.length - LIST_LIMIT} more`);
      lines.push('', '</details>');
    }
  }

  if (drift?.caveat) lines.push('', `> ${drift.caveat}`);
  if (drift?.claim) lines.push('', `> ${drift.claim}`);
  return { lines, summary: changed === 0 ? 'no change' : `+${counts.added} −${counts.removed} ~${counts.moved}` };
}

/**
 * Build the pull-request report.
 *
 * @param {object} options
 * @param {object} options.drift what evidenceDrift() returns
 * @param {object} [options.assertResult] what assertRules() returns
 * @param {boolean} options.hasRules whether a rule file was found
 * @param {string} [options.rulesError] why the rule file could not be evaluated
 * @param {string} [options.rulesPath] the rule file's name, as the reader knows it
 * @param {string} [options.artifactUrl] where the rendered head diagram was uploaded
 * @returns {{markdown: string, violations: number, unproven: number, rulesError: boolean}}
 */
export function prReport({
  drift, assertResult, hasRules, rulesError = null, rulesPath = 'architecture-rules.json', artifactUrl = null,
}) {
  const rules = rulesSection({ assertResult, hasRules, rulesError, rulesPath });
  const changes = driftSection(drift);
  const evaluated = hasRules && !rulesError && assertResult;
  const violations = evaluated ? asArray(assertResult.results).filter((r) => r.outcome === OUTCOMES.FAIL).length : 0;
  const unproven = evaluated ? asArray(assertResult.results).filter((r) => r.outcome === OUTCOMES.UNPROVEN).length : 0;

  const lines = [
    PR_REPORT_MARKER,
    '## Mirofy architecture report',
    '',
    `**Rules:** ${rules.summary} · **Drift:** ${changes.summary}`,
  ];
  if (artifactUrl) lines.push('', `[Rendered head diagram](${artifactUrl}) (workflow artifact)`);
  lines.push('', ...rules.lines, '', ...changes.lines, '', '---',
    '<sub>Drift never fails a build. Only a violated rule can, and only with `fail-on: rule-violation`.</sub>');

  let markdown = lines.join('\n');
  if (markdown.length > MAX_BODY) {
    markdown = `${markdown.slice(0, MAX_BODY)}\n\n…report cut at ${MAX_BODY} characters, the most a pull-request comment holds.`;
  }
  return { markdown, violations, unproven, rulesError: Boolean(hasRules && (rulesError || !assertResult)) };
}
