// The ways a gate verdict is read: text in a terminal, Markdown in a
// pull-request comment, JSON (the verdict itself), SARIF for code scanning,
// and, for `--ci`, the list of reasons to stop. The HTML card lives in
// packages/core/gate/gate-view.mjs, beside the other offline pages.
//
// Almost every string here came from the repository or the pull request:
// paths, matched text, package names, a policy's `because`. In text each is
// plain (a conservative character set) or JSON-quoted, never carrying a
// control or invisible character; in Markdown each goes through pr-report's
// code() or text(); JSON and SARIF are written as the autorun map's JSON is.

import { MAX_BODY, code, text } from './pr-report.mjs';
import { inertJson, jsonQuote, visibleKeepingEmoji } from './autorun.mjs';
import { artifactUri, SARIF_SCHEMA } from './sarif.mjs';
import { CHECK_TITLES, FIX_HINTS, verdictLine } from './gate.mjs';

/** The first line of every Markdown verdict, so a tool can find its own comment. */
export const GATE_MARKER = '<!-- mirofy:gate -->';

const NEWLINE = String.fromCharCode(10);
const LIMITS = [20, 10, 5, 2, 1, 0];
const INFORMATION_URI = 'https://github.com/Hasan-Laraib/Mirofy';
const VERDICT_GLYPH = Object.freeze({ pass: '\u2713', block: '\u2717', unproven: '?' });

const asArray = (value) => (Array.isArray(value) ? value : []);
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g;
/** Untrusted prose on one line: control characters become spaces, invisible ones `\u{XXXX}`. */
const flat = (value) => visibleKeepingEmoji(String(value ?? '').replace(CONTROL, ' '));
const PLAIN = /^[^\u0000-\u001f\u007f-\u009f"`<\\|]*$/;
/** A value printed as it is when it cannot be mistaken for anything else, JSON-quoted otherwise. */
const shown = (value) => {
  const string = String(value ?? '');
  return PLAIN.test(string) && visibleKeepingEmoji(string) === string ? string : visibleKeepingEmoji(jsonQuote(string));
};
const shortCite = (cite) => String(cite ?? '').replace(/@([0-9a-f]{40,64})$/, (_match, sha) => `@${sha.slice(0, 12)}`);
const shortSha = (value) => (/^[0-9a-f]{40,64}$/.test(String(value ?? '')) ? String(value).slice(0, 12) : String(value ?? ''));

/** Where an item is: its cite, its path, or the pull-request text. */
export function itemWhere(item) {
  if (item?.cite) return shortCite(item.cite);
  if (item?.path) return `${item.path}${Number.isInteger(item.line) ? `:${item.line}` : ''}`;
  return '(pull-request text)';
}

/** What an item found, in a few words, or null. */
export function itemWhat(item) {
  if (!item) return null;
  if (item.matched) return `${item.side === 'base' ? 'removed ' : ''}${item.matched}`;
  if (item.trigger) return `${[item.trigger, item.event, item.name ? `(${item.name})` : null].filter(Boolean).join(' ')}${item.command ? `: ${item.command}` : ''}`;
  if (item.name && item.target) return `${item.name} looks like ${item.target}`;
  if (item.name && item.created) return `${item.name} first published ${item.created}`;
  if (item.name) return String(item.name);
  if (item.codePoints) return asArray(item.codePoints).join(' ');
  if (item.detail) return String(item.detail);
  if (item.status) return String(item.status);
  return null;
}

/** How the change was chosen, in one line. */
function changeWords(change) {
  if (!change) return 'change: unknown';
  if (change.mode === 'range') {
    return `change: range ${change.range ?? `${change.base?.ref ?? '?'}..${change.head?.ref ?? '?'}`} `
      + `(merge base ${shortSha(change.base?.sha)}, head ${shortSha(change.head?.sha)})`;
  }
  const state = change.mode === 'staged' ? 'the index' : 'the working tree';
  return `change: ${state} against HEAD ${shortSha(change.base?.sha)}`;
}

// ---- --ci ----

/**
 * Why `--ci` stops: each reason of a block, and, unless allowed, each check
 * that could not read its input.
 *
 * @param {any} gate
 * @param {{allowUnproven?: boolean}} [options]
 * @returns {string[]}
 */
export function gateFailures(gate, { allowUnproven = false } = {}) {
  const out = asArray(gate?.reasons).map((reason) => {
    const first = reason.items?.[0];
    const what = itemWhat(first);
    return `${reason.id}: ${reason.title}; ${reason.items.length} item(s), first ${shown(itemWhere(first))}${what ? ` ${shown(what)}` : ''}`;
  });
  if (!allowUnproven && gate?.verdict !== 'pass') {
    for (const entry of asArray(gate?.unproven)) out.push(`${entry.id} could not be checked (--allow-unproven accepts it): ${flat(entry.reason)}`);
  }
  return out;
}

// ---- Text ----

function textItems(items, top, { allowed = false } = {}) {
  const lines = items.slice(0, top).map((item) => {
    const what = itemWhat(item);
    const quoted = item.text !== undefined ? `  ${shown(String(item.text).trim())}` : '';
    const because = allowed ? `  because ${shown(item.because)}${item.policyLine ? ` [${item.policyLine}]` : ''}` : '';
    return `    ${shown(itemWhere(item))}${what ? `  ${shown(what)}` : ''}${quoted}${because}`;
  });
  if (items.length > top) lines.push(`    \u2026and ${items.length - top} more (all in the JSON)`);
  return lines;
}

/**
 * The text view: the verdict line first, then what was not applicable, the
 * reasons with their fixes, what could not be checked, the warnings, the
 * allowed items and the notes.
 *
 * @param {any} gate
 * @param {{top?: number}} [options]
 * @returns {string}
 */
export function gateText(gate, { top = 20 } = {}) {
  const lines = [verdictLine(gate), changeWords(gate.change)];
  const notApplicable = asArray(gate.notApplicable);
  if (notApplicable.length) lines.push(`not applicable: ${notApplicable.map((entry) => `${entry.id} (${flat(entry.reason)})`).join('; ')}`);
  const section = (title, findings, glyph) => {
    if (!findings.length) return;
    lines.push('', `${title}:`);
    for (const finding of findings) {
      lines.push(`${glyph} ${finding.id}: ${finding.title}${finding.policyLine ? `  [${finding.policyLine}]` : ''}`);
      lines.push(...textItems(finding.items, top));
      lines.push(`    fix: ${flat(finding.fix)}`);
    }
  };
  section('Reasons', asArray(gate.reasons), '\u2717');
  const unproven = asArray(gate.unproven);
  if (unproven.length) {
    lines.push('', 'Could not be checked (block level, so the verdict is not a pass):');
    for (const entry of unproven) lines.push(`? ${entry.id}: ${flat(entry.reason)}${entry.policyLine ? `  [${entry.policyLine}]` : ''}`);
  }
  section('Warnings', asArray(gate.warnings), '!');
  const notChecked = asArray(gate.notChecked);
  if (notChecked.length) {
    lines.push('', 'Not checked (warn level):');
    for (const entry of notChecked) lines.push(`  ${entry.id}: ${flat(entry.reason)}`);
  }
  const allowed = asArray(gate.allowedItems);
  if (allowed.length) {
    lines.push('', 'Allowed by the policy:');
    for (const entry of allowed) {
      lines.push(`  ${entry.id}: ${entry.title}`);
      lines.push(...textItems(entry.items, top, { allowed: true }));
    }
  }
  const notes = asArray(gate.notes);
  if (notes.length) {
    lines.push('', 'Notes:');
    for (const note of notes) lines.push(`  ${flat(note)}`);
  }
  return lines.join(NEWLINE);
}

// ---- Markdown ----

function markdownItems(items, limit, { allowed = false } = {}) {
  const lines = items.slice(0, limit).map((item) => {
    const what = itemWhat(item);
    const because = allowed ? ` because ${text(item.because)}${item.policyLine ? ` (${code(item.policyLine)})` : ''}` : '';
    return `  - ${code(itemWhere(item))}${what ? ` ${code(what)}` : ''}${because}`;
  });
  if (items.length > limit) lines.push(`  - \u2026and ${items.length - limit} more (all in the JSON)`);
  return lines;
}

function renderMarkdown(gate, limit) {
  const verdict = String(gate.verdict);
  const lines = [GATE_MARKER, `## ${VERDICT_GLYPH[verdict] ?? ''} Gate: ${verdict}`, '', code(verdictLine(gate)), ''];
  lines.push(text(changeWords(gate.change)));
  const notApplicable = asArray(gate.notApplicable);
  if (notApplicable.length) {
    lines.push('', `Not applicable: ${notApplicable.map((entry) => `${code(entry.id)} (${text(entry.reason)})`).join(', ')}`);
  }
  const section = (title, findings) => {
    if (!findings.length) return;
    lines.push('', `### ${title}`, '');
    for (const finding of findings) {
      lines.push(`- **${text(finding.title)}** (${code(finding.id)}${finding.policyLine ? `, ${code(finding.policyLine)}` : ''})`);
      lines.push(...markdownItems(finding.items, limit));
      lines.push(`  - Fix: ${text(finding.fix)}`);
    }
  };
  section('Reasons', asArray(gate.reasons));
  const unproven = asArray(gate.unproven);
  if (unproven.length) {
    lines.push('', '### Could not be checked', '');
    for (const entry of unproven) lines.push(`- ${code(entry.id)}: ${text(entry.reason)}`);
  }
  section('Warnings', asArray(gate.warnings));
  const allowed = asArray(gate.allowedItems);
  if (allowed.length) {
    lines.push('', '<details><summary>Allowed by the policy</summary>', '');
    for (const entry of allowed) {
      lines.push(`- ${code(entry.id)}`);
      lines.push(...markdownItems(entry.items, limit, { allowed: true }));
    }
    lines.push('', '</details>');
  }
  for (const note of asArray(gate.notes).slice(0, Math.max(limit, 1))) lines.push('', `> **Note:** ${text(note)}`);
  lines.push('', '---', `> ${text(gate.claim)}`);
  return lines.join(NEWLINE);
}

/**
 * The verdict as a pull-request comment, at most MAX_BODY characters:
 * re-rendered with shorter lists until it fits.
 *
 * @param {any} gate
 * @returns {string}
 */
export function gateMarkdown(gate) {
  let markdown = renderMarkdown(gate, LIMITS[0]);
  for (const limit of LIMITS.slice(1)) {
    if (markdown.length <= MAX_BODY) break;
    markdown = renderMarkdown(gate, limit);
  }
  if (markdown.length <= MAX_BODY) return markdown;
  return [GATE_MARKER, `## Gate: ${String(gate.verdict)}`, '', code(verdictLine(gate)), '',
    'The full verdict is too large for a comment. Run `mirofy gate --format json` for all of it.'].join(NEWLINE);
}

/**
 * The verdict as the first section of the Action's pull-request comment, in
 * the shape pr-report's sections take: rendered at the comment's list limit,
 * so the whole comment shrinks together.
 *
 * @param {any} gate
 * @returns {{label: string, render: (limit: number) => {lines: string[], summary: string}}}
 */
export function gateSection(gate) {
  return {
    label: 'Gate',
    // Without its own marker: the comment is found by pr-report's, and the
    // fork-safe comment workflow escapes every other HTML comment into text.
    render: (limit) => ({ lines: renderMarkdown(gate, limit).split(NEWLINE).filter((line) => line !== GATE_MARKER),
      summary: String(gate?.verdict ?? 'unknown') }),
  };
}

/**
 * The first section of the comment when no verdict could be read: it says
 * why, and is never a pass.
 *
 * @param {string} reason
 * @returns {{label: string, render: (limit: number) => {lines: string[], summary: string}}}
 */
export function gateNotRun(reason) {
  return {
    label: 'Gate',
    render: () => ({
      lines: ['## ? Gate: not run', '', `The gate gave no verdict: ${text(reason)}`, '',
        'This is not a pass. The rest of this report is unaffected.'],
      summary: 'not run',
    }),
  };
}

// ---- JSON ----

/** The verdict as JSON, invisible characters and C1 controls escaped; it parses back to the same verdict. */
export function gateJson(gate) {
  return inertJson(gate);
}

// ---- SARIF ----

function location(item, policyPath) {
  const where = item?.path ?? policyPath;
  if (!where) return [];
  const physical = { artifactLocation: { uri: artifactUri(where) } };
  if (item?.path && Number.isInteger(item.line) && item.line >= 1) physical.region = { startLine: item.line };
  return [{ physicalLocation: physical }];
}

/**
 * The verdict as SARIF 2.1.0: each reason's items as errors, each warning's as
 * warnings, each check that could not read as a note at the policy file. A
 * check in the policy that found nothing is still listed as a rule, so a
 * consumer can tell "checked and clean" from "not checked".
 *
 * @param {any} gate
 * @param {{toolVersion?: string|null}} [options]
 * @returns {string}
 */
export function gateSarif(gate, { toolVersion = null } = {}) {
  const live = asArray(gate.checks).filter((check) => check.level !== 'off');
  const index = new Map(live.map((check, at) => [check.id, at]));
  const rules = live.map((check) => ({
    id: check.id,
    name: check.id,
    shortDescription: { text: CHECK_TITLES[check.id] ?? check.id },
    fullDescription: { text: FIX_HINTS[check.id] ?? CHECK_TITLES[check.id] ?? check.id },
    helpUri: `${INFORMATION_URI}/blob/main/docs/gate.md`,
    defaultConfiguration: { level: check.level === 'block' ? 'error' : 'warning' },
    properties: { tags: ['gate'], level: check.level },
  }));
  const policyPath = gate.policy?.path ?? null;
  const results = [];
  const push = (finding, level) => {
    for (const item of finding.items) {
      const what = itemWhat(item);
      results.push({
        ruleId: finding.id, ruleIndex: index.get(finding.id), level,
        message: { text: `${finding.title}: ${flat(itemWhere(item))}${what ? ` ${flat(what)}` : ''}. ${flat(item.fix ?? finding.fix)}` },
        locations: location(item, policyPath),
        properties: { cite: item.cite ?? null, side: item.side ?? null },
      });
    }
  };
  for (const finding of asArray(gate.reasons)) push(finding, 'error');
  for (const finding of asArray(gate.warnings)) push(finding, 'warning');
  for (const entry of asArray(gate.unproven)) {
    results.push({
      ruleId: entry.id, ruleIndex: index.get(entry.id), level: 'note',
      message: { text: `${entry.title} could not be checked, so the verdict is not a pass: ${flat(entry.reason)}` },
      locations: location(null, policyPath),
      properties: { outcome: 'unproven' },
    });
  }
  const run = {
    tool: { driver: { name: 'Mirofy', informationUri: INFORMATION_URI, ...(toolVersion ? { semanticVersion: String(toolVersion) } : {}), rules } },
    invocations: [{ executionSuccessful: true }],
    columnKind: 'utf16CodeUnits',
    results,
    properties: {
      verdict: gate.verdict,
      policy: gate.policy,
      notApplicable: asArray(gate.notApplicable).map((entry) => entry.id),
      ...(gate.change?.head?.sha ? { revision: gate.change.head.sha } : {}),
    },
  };
  return inertJson({ $schema: SARIF_SCHEMA, version: '2.1.0', runs: [run] });
}
