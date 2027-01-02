// `gate` against a real repository: choose the change as `receipt` does (the
// working tree, the index, or a range from its merge base), read the policy
// from the base side, run every check, and hand them to the pure verdict in
// gate.mjs.
//
// Everything the caller passed is validated before anything is read: a bad
// range, a bad test pattern, unreadable claims or an invalid policy costs no
// scan. Nothing from the repository is run. The registry is the only network
// access, and only with `registry: true`. Nothing here touches the user's
// branches, index, working tree or worktree list; a side that is not on disk
// is read from git or from a temporary checkout that is always removed.

import fs from 'node:fs';
import path from 'node:path';
import { readAutorun } from '../../scanner/src/adapters/autorun.mjs';
import {
  ChangeSetError, blobsAt, canonicalPath, diffLines, filesOfState, gitRunner, isIgnoredByGit, mergeBase, repositoryTop, resolveCommit,
  storedText, withIndexCheckout, withRevisionCheckout, workingTreeChanges,
} from './git-history.mjs';
import { compileGlob } from './impact.mjs';
import { readClaims } from './claims.mjs';
import { parseRange } from './receipt.mjs';
import { receiptForRepository } from './receipt-repo.mjs';
import { redFlags } from './pr-facts.mjs';
import { actionInputsLoosened, weakening } from './weakening.mjs';
import { newDependencies, packageChecks, readPrivateRegistries, registryCheck } from './packages-check.mjs';
import { GATE_CHECKS, POLICY_FILE, bodyChecks, protectedPaths, readPolicy } from './gate-policy.mjs';
import { scrubScratchPaths } from './scratch-paths.mjs';
import { assembleGate } from './gate.mjs';

/** The most of a pull request's text the checks read. */
export const MAX_BODY_CHARACTERS = 64 * 1024;

const RULE_FILE = 'architecture-rules.json';
const LOCKFILE_NAMES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'poetry.lock', 'uv.lock']);
const REGISTRY_CONFIGS = new Set(['.npmrc', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', 'uv.toml', 'pip.conf', 'pip.ini', 'pyproject.toml']);
const REQUIREMENTS = /^requirements.*\.txt$/;

const asArray = (value) => (Array.isArray(value) ? value : []);
const message = (error) => scrubScratchPaths(String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]);
const baseName = (file) => file.slice(file.lastIndexOf('/') + 1);
const dirName = (file) => file.slice(0, file.lastIndexOf('/') + 1);
const isManifest = (file) => {
  const name = baseName(file);
  return name === 'package.json' || name === 'pyproject.toml' || REQUIREMENTS.test(name);
};
const result = (id, items, extra = {}) => ({ id, checked: true, applicable: true, reason: null, items, ...extra });
const inapplicable = (id, reason) => ({ id, checked: true, applicable: false, reason, items: [] });
const undecided = (id, reason, items = []) => ({ id, checked: false, applicable: true, reason, items });

const within = (relative) => relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);

/**
 * Where a file that defines the gate is (the policy, the rule file), found
 * lexically: only the repository's top and `dir` are made canonical, never
 * the file, so a link at that path is the link, not the file it points to. A
 * change that turns the policy into a link to a looser file then changes the
 * path's blob, and is the change editing its own gate.
 *
 * @returns {{shown: string, fromTop: string|null, full: string}}
 */
export function gateFileLocation(dir, given) {
  const text = String(given);
  const top = repositoryTop(dir);
  const from = canonicalPath(dir);
  let full = path.isAbsolute(text) ? path.resolve(text) : path.resolve(from, text);
  // An absolute path spelled through another name for the same directory: its directory, never the file, made canonical.
  if (top !== null && path.isAbsolute(text) && !within(path.relative(top, full))) full = path.join(canonicalPath(path.dirname(full)), path.basename(full));
  const fromTop = top === null ? null : path.relative(top, full);
  if (fromTop === null || !within(fromTop)) return { shown: text.split('\\').join('/'), fromTop: null, full };
  return { shown: path.relative(from, full).split(path.sep).join('/'), fromTop: fromTop.split(path.sep).join('/'), full };
}

/** The root of a checkout made for the directory `inside` it, given the directory's path from the top. */
function rootOf(inside, prefix) {
  const depth = prefix.split('/').filter(Boolean).length;
  return depth ? path.resolve(inside, ...Array(depth).fill('..')) : inside;
}

/**
 * The gate's verdict on one change in a real repository.
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {object} [settings]
 * @param {boolean} [settings.staged] the index against HEAD
 * @param {string|null} [settings.range] `base..head`: from their merge base to the head
 * @param {string|null} [settings.body] the pull-request text, or null when none was given
 * @param {string} [settings.policyPath] the policy file, relative to `dir` (default mirofy-gate.json)
 * @param {string} [settings.rulesPath] the rule file, as receipt takes it
 * @param {string|false} [settings.baseline] as receipt takes it
 * @param {unknown} [settings.claims] a claims document, checked at the head
 * @param {string[]} [settings.testPatterns]
 * @param {boolean} [settings.registry] read the npm and PyPI registries for new names
 * @param {boolean} [settings.allowGateChanges]
 * @param {typeof globalThis.fetch} [settings.fetch] the registry's fetch (tests)
 * @param {number} [settings.now] the clock (tests)
 * @returns {Promise<{gate: any, warnings: string[]}>}
 */
export async function gateForRepository(dir, {
  staged = false, range = null, body = null, policyPath, rulesPath, baseline, claims = null, testPatterns = [],
  registry = false, allowGateChanges = false, fetch = globalThis.fetch, now = Date.now(),
} = {}) {
  // 1. Everything given, before anything is read.
  if (staged && range !== null && range !== undefined) {
    throw new ChangeSetError('--staged reads the index against HEAD and --range reads history; pick one');
  }
  const parsed = range === null || range === undefined ? null : parseRange(range);
  const patterns = asArray(testPatterns).map(String);
  for (const glob of patterns) {
    try { compileGlob(glob); } catch (error) { throw new ChangeSetError(`--test-pattern: ${message(error)}`); }
  }
  if (claims !== null && claims !== undefined) readClaims(claims);
  /** @type {string[]} */
  const notes = [];
  let text = body === null || body === undefined ? null : String(body);
  if (text !== null && text.length > MAX_BODY_CHARACTERS) {
    text = text.slice(0, MAX_BODY_CHARACTERS);
    notes.push(`the pull-request text is over 64 K characters; only its first ${MAX_BODY_CHARACTERS} were read`);
  }

  // 2. The two sides.
  let baseSha;
  let headSha = null;
  if (parsed) {
    const base = resolveCommit(dir, parsed.base);
    headSha = resolveCommit(dir, parsed.head);
    baseSha = mergeBase(dir, base, headSha);
    if (!baseSha) throw new ChangeSetError(`${parsed.base} and ${parsed.head} share no history, so there is no change between them to judge`);
  } else {
    baseSha = resolveCommit(dir, 'HEAD');
  }
  const mode = parsed ? 'range' : staged ? 'staged' : 'working-tree';
  const headLabel = parsed ? headSha : staged ? 'index' : 'working tree';
  const change = {
    mode,
    range: parsed ? String(range) : null,
    base: { ref: parsed ? parsed.base : 'HEAD', sha: baseSha },
    head: { ref: parsed ? parsed.head : null, sha: headSha, label: headLabel },
  };

  /** A file's text at the head, by its path from `dir`, or null when it is not there. */
  const headText = (file) => {
    if (parsed) return storedText(dir, `${headSha}:./${file}`);
    if (staged) return storedText(dir, `:./${file}`);
    try { return fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n'); } catch { return null; }
  };
  const baseText = (file) => storedText(dir, `${baseSha}:./${file}`);
  /**
   * A file that defines the gate, at the head, by its path from the top. In the
   * working tree a link is never followed: it is read as git would store it,
   * its target's path.
   */
  const gateFileAtHead = ({ fromTop, full }) => {
    if (parsed) return storedText(dir, `${headSha}:${fromTop}`);
    if (staged) return storedText(dir, `:${fromTop}`);
    let stat;
    try { stat = fs.lstatSync(full); } catch { return null; }
    if (stat.isSymbolicLink()) return fs.readlinkSync(full).split(path.sep).join('/');
    if (isIgnoredByGit(dir, full)) return storedText(dir, `${baseSha}:${fromTop}`);
    try { return fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n'); } catch { return null; }
  };

  /** Whether the policy judging this change is stored as a link (mode 120000) on the side it is read from. */
  const policyIsLink = (atBase) => {
    const { fromTop, full } = policyLocation;
    const treeMode = (revision) => {
      try {
        return gitRunner(dir)(['ls-tree', '--full-tree', revision, '--', fromTop]).split(/\s/)[0];
      } catch { return null; }
    };
    if (atBase) return treeMode(baseSha) === '120000';
    if (parsed) return treeMode(headSha) === '120000';
    if (staged) {
      try { return gitRunner(dir)(['ls-files', '-s', '--', `:/${fromTop}`]).startsWith('120000'); } catch { return false; }
    }
    try { return fs.lstatSync(full).isSymbolicLink(); } catch { return false; }
  };

  // 3. The policy, from the base side unless the base has none.
  const policyLocation = gateFileLocation(dir, policyPath ?? POLICY_FILE);
  let policyText = null;
  let policyHead = null;
  let policySource = { source: 'default', path: null, revision: null };
  let policyChange = null;
  if (policyLocation.fromTop === null) {
    // Outside the repository: one file, the same on both sides.
    try {
      policyText = fs.readFileSync(policyLocation.full, 'utf8');
    } catch (error) {
      throw new ChangeSetError(`could not read the policy ${policyLocation.shown}: ${message(error)}`);
    }
    policySource = { source: 'given', path: policyLocation.shown, revision: null };
  } else {
    const before = storedText(dir, `${baseSha}:${policyLocation.fromTop}`);
    policyHead = gateFileAtHead(policyLocation);
    if (before !== null) {
      policyText = before;
      policySource = { source: 'base', path: policyLocation.shown, revision: baseSha };
    } else if (policyHead !== null) {
      policyText = policyHead;
      policySource = { source: 'head (base has none)', path: policyLocation.shown, revision: headLabel };
    } else if (policyPath !== undefined && policyPath !== POLICY_FILE) {
      throw new ChangeSetError(`there is no policy ${policyLocation.shown} at the base or at the head`);
    }
    if (before !== policyHead) {
      const did = before === null ? 'adds' : policyHead === null ? 'removes' : 'edits';
      policyChange = { path: policyLocation.shown, line: null,
        detail: `the change ${did} the policy ${policyLocation.shown}; the ${before === null ? 'head' : 'base'}'s policy judges it` };
    }
  }
  if (policyLocation.fromTop !== null && policySource.source !== 'default' && policyIsLink(policySource.source === 'base')) {
    const where = policySource.source === 'base' ? 'the base' : 'the head';
    throw new ChangeSetError(`the policy ${policyLocation.shown} is a link at ${where}; a policy must be a regular file, never a link`);
  }
  const { policy, lines: policyLines } = readPolicy(policyText, policySource.path ?? POLICY_FILE);

  // 4. What changed, line by line. A file's patch over MAX_PATCH_BYTES is said, not read (diffLines).
  const files = parsed ? diffLines(dir, { from: baseSha, to: headSha }) : staged ? diffLines(dir, { cached: true }) : diffLines(dir, { worktree: true });
  const changes = files.map(({ path: file, from, status }) => ({ path: file, status, ...(from != null ? { from } : {}) }));

  /** @type {any[]} */
  const checks = [];
  checks.push(...weakening({ files, baseSha, headSha, testPatterns: patterns }));
  // A workflow that switches this Action's gate off, for the pull request that carries it.
  const ciLoosened = checks.find((check) => check.id === 'ci-loosened');
  for (const file of files) {
    if (file.unreadable) continue;
    const found = actionInputsLoosened({
      path: file.path, from: file.from ?? null, added: file.added, removed: file.removed, baseSha, headSha,
      before: file.status === 'added' ? null : baseText(file.from ?? file.path),
      after: file.status === 'deleted' ? null : headText(file.path),
    });
    if (found.length) ciLoosened.items.push(...found);
  }

  // 5. Red flags: package.json on each side and the automatic triggers on each side.
  const manifestsOf = (filter) => changes.filter((entry) => filter(entry.path) || (entry.from != null && filter(entry.from)))
    .map((entry) => ({
      path: entry.path,
      before: entry.status === 'added' ? null : baseText(entry.from ?? entry.path),
      after: entry.status === 'deleted' ? null : headText(entry.path),
    }));
  const packageJsons = manifestsOf((file) => baseName(file) === 'package.json');
  let autorun;
  try {
    const cleanup = [];
    const base = await withRevisionCheckout(dir, baseSha, async (_dir, root) => readAutorun(root), cleanup);
    let head;
    if (parsed) {
      const inPlace = resolveCommit(dir, 'HEAD') === headSha
        && (({ changed, deleted }) => changed.length === 0 && deleted.length === 0)(workingTreeChanges(dir));
      head = inPlace ? readAutorun(repositoryTop(dir) ?? dir)
        : await withRevisionCheckout(dir, headSha, async (_dir, root) => readAutorun(root), cleanup);
    } else if (staged) {
      const prefix = gitRunner(dir)(['rev-parse', '--show-prefix']).trim();
      head = await withIndexCheckout(dir, async (inside) => readAutorun(rootOf(inside, prefix)), cleanup);
    } else {
      head = readAutorun(repositoryTop(dir) ?? dir);
    }
    notes.push(...cleanup);
    autorun = { base, head };
  } catch (error) {
    autorun = { reason: `the automatic-trigger reader could not run: ${message(error)}` };
  }
  const flags = redFlags({ changes, baseSha, headSha, manifests: packageJsons, autorun, testPatterns: patterns });
  for (const flag of /** @type {any[]} */ (flags)) {
    let items = flag.found ? flag.items : [];
    // Every changed file is not a finding; the count is.
    if (flag.id === 'many-files' && flag.found) items = [{ path: null, line: null, detail: `${changes.length} files changed` }];
    checks.push({ id: flag.id, checked: flag.checked, applicable: true, reason: flag.reason, items,
      ...(flag.notRead?.length ? { notRead: flag.notRead } : {}) });
  }

  // 6. Package reality.
  const manifests = manifestsOf(isManifest);
  const found = newDependencies({ changes, manifests, headSha });
  let lockTexts = new Map();
  let declared = found.declared;
  let registryResults = null;
  if (found.deps.length) {
    // What every manifest already declared at the base, not only the changed ones.
    const baseFiles = filesOfState(dir, { revision: baseSha }).filter(isManifest);
    const stored = blobsAt(dir, baseSha, baseFiles);
    const all = newDependencies({ changes: [], manifests: baseFiles.map((file) => ({ path: file, before: stored.get(file) ?? null, after: null })) });
    declared = {
      npm: [...new Set([...found.declared.npm, ...all.declared.npm])].sort(),
      pypi: [...new Set([...found.declared.pypi, ...all.declared.pypi])].sort(),
    };
    const headFiles = parsed ? filesOfState(dir, { revision: headSha }) : staged ? filesOfState(dir, { index: true }) : filesOfState(dir, { worktree: true });
    lockTexts = new Map(headFiles.filter((file) => LOCKFILE_NAMES.has(baseName(file))).map((file) => [file, headText(file)]));
    if (registry) {
      const dirs = new Set(['', ...found.deps.flatMap((dep) => {
        const parts = dep.path.split('/').slice(0, -1);
        return parts.map((_part, index) => `${parts.slice(0, index + 1).join('/')}/`);
      })]);
      const configs = new Map(headFiles
        .filter((file) => (REGISTRY_CONFIGS.has(baseName(file)) || REQUIREMENTS.test(baseName(file))) && dirs.has(dirName(file)))
        .map((file) => [file, headText(file)]));
      const privateRegistries = readPrivateRegistries(configs, [...new Set(found.deps.filter((dep) => dep.ecosystem === 'npm').map((dep) => dep.path))]);
      registryResults = await registryCheck(found.deps, { fetch, now, privateRegistries });
    }
  } else if (registry) {
    registryResults = [];
  }
  const packageResults = packageChecks({ deps: found.deps, declared, gaps: found.gaps, lockTexts, registry: registryResults, now });
  for (const entry of packageResults) {
    if (entry.id === 'package-brand-new') {
      // Each name is dated against its own read.
      const fold = (dep) => `${dep.ecosystem}:${dep.ecosystem === 'pypi' ? dep.name.toLowerCase().replace(/[-_.]+/g, '-') : dep.name}`;
      const readAt = new Map(asArray(registryResults).map((read) => [fold(read), Date.parse(read.fetchedAt)]));
      entry.items = entry.items.map((item) => ({ ...item,
        days: Math.max(0, Math.floor(((readAt.get(fold(item)) ?? now) - Date.parse(item.created)) / 86_400_000)) }));
    }
    if (entry.id === 'package-lookalike' && found.notRead.length) entry.notRead = found.notRead;
    if (entry.id === 'package-not-found' && entry.notLookedUp?.length) {
      notes.push(`not looked up, because a private registry is configured for them and they are never sent: ${entry.notLookedUp.map((dep) => dep.name).join(', ')}`);
    }
    checks.push(entry);
  }
  if (found.notRead.length) notes.push(`dependencies not read (only package.json, requirements*.txt and pyproject.toml are): ${found.notRead.join(', ')}`);

  // 7. Protected paths and what the pull request must say.
  checks.push(protectedPaths({ policy, changes }));
  checks.push(...bodyChecks({ policy, body: text, changes, testPatterns: patterns }));

  // 8. Rules, claims and the rule file's own edits: the receipt, only when there is a rule file or a claim to read.
  const gateItems = policyChange ? [policyChange] : [];
  const rulesAt = gateFileLocation(dir, rulesPath ?? RULE_FILE);
  const rulesBefore = rulesAt.fromTop === null ? null : storedText(dir, `${baseSha}:${rulesAt.fromTop}`);
  const rulesAfter = rulesAt.fromTop === null ? null : gateFileAtHead(rulesAt);
  // The rule file's own edit, by its blob at that path: known whether or not its rules can be read, and never through a link.
  const rulesEdited = rulesBefore !== null && rulesBefore !== rulesAfter
    ? [{ path: rulesAt.shown, line: null, code: rulesAfter === null ? 'rule-file-removed' : 'rule-file-changed',
      detail: `the change ${rulesAfter === null ? 'removes' : 'edits'} the rule file ${rulesAt.shown}` }]
    : [];
  const rulesSomewhere = rulesAt.fromTop === null ? Boolean(rulesPath) : rulesBefore !== null || rulesAfter !== null;
  const hasClaims = claims !== null && claims !== undefined;
  let gateEdited = result('gate-edited', [...gateItems, ...rulesEdited]);
  if (!rulesSomewhere && !hasClaims) {
    checks.push(inapplicable('rule-violation', 'no rule file'), inapplicable('claim-contradicted', 'no claims given'));
  } else {
    try {
      const { receipt } = await receiptForRepository(dir, {
        staged, range: parsed ? range : null, claims: hasClaims ? claims : null, baseline, testPatterns: patterns, rulesPath,
      });
      checks.push(ruleCheck(receipt.rules), claimCheck(receipt.claims));
      const edits = asArray(receipt.gateChanges);
      // The rule file's own edit is read above, by path; the receipt adds what it knows besides (rules removed, the baseline).
      const own = new Set(['rule-file-changed', 'rule-file-removed']);
      const blocking = edits.filter((entry) => entry.ci && !own.has(entry.code));
      gateEdited = result('gate-edited', [...gateItems, ...rulesEdited,
        ...blocking.map((entry) => ({ path: null, line: null, code: entry.code, detail: entry.message }))]);
      for (const entry of edits) if (!blocking.includes(entry) && !own.has(entry.code)) notes.push(entry.message);
    } catch (error) {
      const why = `the rules and claims could not be read: ${message(error)}`;
      checks.push(rulesSomewhere ? undecided('rule-violation', why) : inapplicable('rule-violation', 'no rule file'),
        hasClaims ? undecided('claim-contradicted', why) : inapplicable('claim-contradicted', 'no claims given'));
      if (rulesSomewhere) gateEdited = undecided('gate-edited', why, [...gateItems, ...rulesEdited]);
    }
  }
  checks.push(gateEdited);

  const order = new Map(GATE_CHECKS.map((id, index) => [id, index]));
  checks.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  const gate = assembleGate({ policy, policySource, policyLines, change, checks, warnings: notes, allowGateChanges, registry: registryResults });
  return { gate, warnings: [...notes] };
}

/** The receipt's rules crossed, as the rule-violation check. */
function ruleCheck(rules) {
  if (!rules) return inapplicable('rule-violation', 'no rule file at the head');
  const items = [];
  const unsure = [];
  for (const rule of asArray(rules.crossed)) {
    if (rule.head === 'not-evaluable') {
      items.push({ path: rules.path ?? null, line: null, rule: rule.id, detail: `rule ${rule.id} no longer applies at the head: ${rule.reason}` });
      continue;
    }
    const fresh = asArray(rule.violations).filter((violation) => violation.baselineState !== 'unchanged');
    if (fresh.length) {
      for (const violation of fresh) {
        const site = asArray(violation.sites)[0];
        items.push({
          path: site?.path ?? null, line: Number.isInteger(site?.startLine) ? site.startLine : null, rule: rule.id,
          detail: `rule ${rule.id}: ${violation.from && violation.to ? `${violation.from} -> ${violation.to}` : rule.reason}`,
        });
      }
    } else if (rule.head === 'fail') {
      items.push({ path: rules.path ?? null, line: null, rule: rule.id, detail: `rule ${rule.id} crossed ${rule.base} -> fail: ${rule.reason}` });
    } else if (rule.head === 'unproven') {
      unsure.push(`rule ${rule.id} crossed ${rule.base} -> unproven: ${rule.reason}`);
    }
  }
  return unsure.length ? undecided('rule-violation', unsure.join('; '), items) : result('rule-violation', items);
}

/** The receipt's claims, as the claim-contradicted check. */
function claimCheck(claims) {
  if (!claims) return inapplicable('claim-contradicted', 'no claims given');
  const items = [];
  const unsure = [];
  for (const entry of asArray(claims.results)) {
    if (entry.outcome === 'fail') {
      const cited = asArray(entry.citations ?? entry.evidence)[0];
      items.push({ path: cited?.path ?? null, line: Number.isInteger(cited?.line) ? cited.line : null, claim: entry.id,
        detail: `claim ${entry.id}: ${entry.reason}` });
    } else if (entry.outcome === 'unproven') {
      unsure.push(`claim ${entry.id} is unproven: ${entry.reason}`);
    }
  }
  return unsure.length ? undecided('claim-contradicted', unsure.join('; '), items) : result('claim-contradicted', items);
}
