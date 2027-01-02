// The gate's verdict: every check of one change, each at the level the policy
// gives it, joined into one word, `pass`, `block` or `unproven`, with the
// reasons cited and a one-line fix for each.
//
//   block     a block-level check found something the policy does not allow;
//   unproven  otherwise, a block-level check had input and could not read it;
//   pass      otherwise. Warn-level findings are listed and never change it.
//
// A check with nothing to read by design (no rule file, no pull-request text,
// no lockfile, the registry not asked) is `applicable: false` and never makes
// the verdict unproven. An allowed item moves aside with its `because`; it
// never turns a check that could not read its input into a pass.
//
// Nothing here reads a file or runs a command. Text taken from the repository
// is kept raw; the views make it inert.

import { allowed, levelOf } from './gate-policy.mjs';

/** The gate's one claim, as every other Mirofy report states its own. */
export const GATE_CLAIM = 'One verdict for one change under the policy the repository owns, read from the base side. Each check matches '
  + 'lines, files and scans, never runs the change, and cites what it found. A check that had input and could not read it is never a pass.';

/** What the output's two lists of lesser things hold, carried in the JSON so a reader need not guess. */
export const GATE_LEGEND = Object.freeze({
  warnings: 'warn-level findings, each {id, title, fix, policyLine, items} like a reason; they never change the verdict',
  notes: 'strings: what the run could not do, cut or did not read, and gate edits that do not block',
});

export const VERDICTS = Object.freeze(['pass', 'block', 'unproven']);

/** What each check is called, in the order they are reported. */
export const CHECK_TITLES = Object.freeze({
  'test-skipped': 'A test skipped or focused',
  'assertions-removed': 'Assertions removed from a test',
  'checks-silenced': 'A check silenced in source',
  'ci-loosened': 'CI loosened',
  'scripts-loosened': 'A check script loosened',
  'config-loosened': 'A strictness or coverage setting loosened',
  'package-lookalike': 'A new package looks like a well-known one',
  'package-not-locked': 'A new package is not in the lockfile',
  'package-not-found': 'A new package is not in the registry',
  'package-brand-new': 'A new package was first published days ago',
  'many-files': 'Many files changed',
  'tests-deleted': 'Test files deleted',
  'ci-edited': 'CI or workflow files edited',
  'new-packages': 'New external packages',
  'autorun-added': 'Automatic triggers added or changed',
  'hidden-unicode-added': 'Hidden Unicode added',
  'protected-path': 'A protected path changed',
  'rule-violation': 'An architecture rule crossed',
  'claim-contradicted': 'A claim the code contradicts',
  'gate-edited': 'The change edits its own gate',
  'tests-missing': 'Source changed with no test',
  'linked-issue-missing': 'No linked issue',
  'disclosure-missing': 'No disclosure',
});

const LOOSENED = 'Keep the check as strict as the base had it.';
const ASKED = 'The policy asks for this: {because}.';

/** The one-line fix of each check; `{target}`, `{days}` and `{because}` are filled per item. */
export const FIX_HINTS = Object.freeze({
  'test-skipped': 'Fix the test instead of skipping it, or add an allow entry with a reason.',
  'assertions-removed': 'Restore the assertions, or explain the change in an allow entry.',
  'checks-silenced': 'Fix what the check reports instead of silencing it.',
  'ci-loosened': LOOSENED,
  'scripts-loosened': LOOSENED,
  'config-loosened': LOOSENED,
  'package-lookalike': 'Check the name: it looks like {target}.',
  'package-not-locked': 'Install it so the lockfile records it, or remove it.',
  'package-not-found': 'The registry has no such package: remove it.',
  'package-brand-new': 'First published {days} days ago: confirm it is the package you meant.',
  'tests-deleted': 'Keep the tests, or say why in the pull request.',
  'autorun-added': 'A maintainer should review new automatic triggers.',
  'hidden-unicode-added': 'Remove the hidden characters.',
  'protected-path': 'This path needs a maintainer: {because}',
  'rule-violation': 'Change the code, or change the rule in its own pull request.',
  'claim-contradicted': 'The pull request says something the code does not do.',
  'gate-edited': 'Change the gate in its own pull request, run with --allow-gate-changes.',
  'tests-missing': ASKED,
  'linked-issue-missing': ASKED,
  'disclosure-missing': ASKED,
  // Warn-only facts with no fix of their own.
  'many-files': 'Split the change, or say why it is one.',
  'ci-edited': 'A maintainer should review CI changes.',
  'new-packages': 'Confirm each new package is the one you meant.',
});

const REQUIRE_KEYS = Object.freeze({
  'tests-missing': 'require.testsWithSource', 'linked-issue-missing': 'require.linkedIssue', 'disclosure-missing': 'require.disclosure',
});

const asArray = (value) => (Array.isArray(value) ? value : []);
const titleOf = (id) => CHECK_TITLES[id] ?? id;

/** A check's fix, filled from the item and the policy. */
export function fixFor(id, item, policy) {
  const template = FIX_HINTS[id] ?? '';
  const because = id === 'disclosure-missing' ? policy?.require?.disclosure?.because ?? REQUIRE_KEYS[id]
    : REQUIRE_KEYS[id] ?? item?.because ?? '';
  // A function, so a `$&` in repository text is kept as it is.
  const values = { target: String(item?.target ?? '?'), days: String(item?.days ?? '?'), because: String(because).replace(/[.\s]+$/, '') };
  return template.replace(/\{(target|days|because)\}/g, (_match, key) => values[key]);
}

/**
 * Where the policy says so, as `file:line`, or null for the default policy or
 * a list the file left out.
 */
function lineCite(policySource, policyLines, key) {
  if (!policySource?.path || policySource.source === 'default') return null;
  const line = policyLines?.get?.(key);
  return Number.isInteger(line) ? `${policySource.path}:${line}` : null;
}

/**
 * The verdict of one change.
 *
 * @param {object} input
 * @param {any} input.policy readPolicy().policy
 * @param {{source: string, path: string|null, revision: string|null}} input.policySource where the policy was read:
 *   `source` is 'base', 'head (base has none)', 'given' or 'default'
 * @param {Map<string, number>} [input.policyLines] readPolicy().lines
 * @param {{base: any, head: any, mode: string}} input.change
 * @param {Array<{id: string, checked?: boolean, applicable?: boolean, reason?: string|null, items?: any[]}>} input.checks
 * @param {string[]} [input.warnings] strings: what the run could not do or cut, said beside the verdict. They go to
 *   `notes` in the output; the output's `warnings` are the warn-level findings, in the shape of `reasons`.
 * @param {boolean} [input.allowGateChanges] the run accepts edits to the gate's own files
 * @param {any[]|null} [input.registry] registryCheck() results, with their fetch time, or null when not asked
 */
export function assembleGate({ policy, policySource, policyLines = new Map(), change, checks, warnings = [], allowGateChanges = false, registry = null }) {
  if (!policy || !change || !Array.isArray(checks)) throw new TypeError('assembleGate: a policy, a change and checks are required');
  const source = policySource ?? { source: 'default', path: null, revision: null };
  const shaped = checks.map((check) => {
    const level = levelOf(policy, check.id);
    const kept = [];
    const aside = [];
    for (const item of asArray(check.items)) {
      const allow = check.id === 'gate-edited'
        ? (allowGateChanges ? { because: 'the run passed --allow-gate-changes', index: null } : null)
        : allowed(policy, check.id, item?.path ?? null);
      if (allow) {
        aside.push({ ...item, because: allow.because,
          policyLine: allow.index === null ? null : lineCite(source, policyLines, `allow:${allow.index}`) });
      } else {
        const fix = fixFor(check.id, item, policy);
        const cited = check.id === 'protected-path' && Number.isInteger(item?.index)
          ? { policyLine: lineCite(source, policyLines, `protect:${item.index}`) } : {};
        kept.push({ ...item, fix, ...cited });
      }
    }
    return {
      ...check,
      title: titleOf(check.id),
      level,
      checked: check.checked !== false,
      applicable: check.applicable !== false,
      reason: check.reason ?? null,
      items: kept,
      allowedItems: aside,
      policyLine: level === 'off' ? null : lineCite(source, policyLines, `${level}:${check.id}`),
    };
  });

  const finding = (check) => ({
    id: check.id, title: check.title, fix: check.items.length ? check.items[0].fix : fixFor(check.id, null, policy),
    policyLine: check.policyLine, items: check.items,
  });
  const live = shaped.filter((check) => check.level !== 'off');
  const reasons = live.filter((check) => check.level === 'block' && check.items.length).map(finding);
  const found = live.filter((check) => check.level === 'warn' && check.items.length).map(finding);
  const notApplicable = live.filter((check) => !check.applicable)
    .map((check) => ({ id: check.id, level: check.level, reason: check.reason }));
  const unread = live.filter((check) => check.applicable && !check.checked);
  const unproven = unread.filter((check) => check.level === 'block')
    .map((check) => ({ id: check.id, title: check.title, reason: check.reason, policyLine: check.policyLine }));
  const notChecked = unread.filter((check) => check.level === 'warn').map((check) => ({ id: check.id, reason: check.reason }));
  const allowedItems = shaped.filter((check) => check.allowedItems.length)
    .map((check) => ({ id: check.id, title: check.title, items: check.allowedItems }));

  const verdict = reasons.length ? 'block' : unproven.length ? 'unproven' : 'pass';
  return {
    schemaVersion: 1,
    kind: 'gate',
    verdict,
    change,
    policy: { source: source.source, path: source.path ?? null, revision: source.revision ?? null },
    reasons,
    warnings: found,
    unproven,
    notApplicable,
    notChecked,
    allowedItems,
    allowGateChanges: Boolean(allowGateChanges),
    checks: shaped,
    registry: registry ? registry.map((entry) => ({ ...entry })) : null,
    notes: [...warnings],
    legend: GATE_LEGEND,
    claim: GATE_CLAIM,
  };
}

/** `policy mirofy-gate.json@abc1234`, or `policy default`. */
export function policyWords(policy) {
  if (!policy || policy.source === 'default' || !policy.path) return 'policy default';
  const revision = policy.revision == null ? '' : /^[0-9a-f]{40,64}$/.test(policy.revision)
    ? `@${policy.revision.slice(0, 7)}` : ` (${policy.revision})`;
  return `policy ${policy.path}${revision}`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The verdict's first line: `BLOCK  3 reasons · 2 warnings · policy mirofy-gate.json@abc1234`, then ` · N not applicable` when N > 0. */
export function verdictLine(gate) {
  const counted = gate.verdict === 'unproven' ? `${asArray(gate.unproven).length} unproven` : plural(asArray(gate.reasons).length, 'reason');
  const notApplicable = asArray(gate.notApplicable).length;
  return `${String(gate.verdict).toUpperCase()}  ${counted} \u00B7 ${plural(asArray(gate.warnings).length, 'warning')} \u00B7 ${policyWords(gate.policy)}`
    + (notApplicable ? ` \u00B7 ${notApplicable} not applicable` : '');
}
