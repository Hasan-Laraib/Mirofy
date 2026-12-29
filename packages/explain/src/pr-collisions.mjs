// Collisions with other open pull requests into the same base: Lanes on this
// head and each other head, within a count budget and a time budget.
//
// The list of open pull requests is given as data (the REST API's shape); this
// module never touches the network. The Action lists them and fetches their
// heads, so a head this clone does not hold is a stated reason here. Titles,
// logins and branch names stay raw in the data: the renderers make them inert.
// Every way a comparison cannot happen is a stated reason, never an omission.

import { isShallowRepository, resolveCommit } from './git-history.mjs';
import { jsonQuote } from './autorun.mjs';
import { scrubScratchPaths } from './scratch-paths.mjs';
import { lanesForRepository } from './lanes-repo.mjs';

export const COLLISIONS_LIMIT = 20;
export const COLLISIONS_MAX_LIMIT = 50;
export const COLLISIONS_SECONDS = 300;
export const COLLISIONS_MAX_SECONDS = 3600;
/** The name this pull request has in every lanes pair; the other is `#<number>`. */
export const SELF_NAME = 'this pull request';

const VERDICT_ORDER = ['conflict', 'breaks-together', 'coupled', 'unproven', 'independent'];
const SHA = /^[0-9a-fA-F]{40}$/;
const WHOLE = /^[1-9][0-9]{0,8}$/;

/**
 * What compares two heads: Lanes, or a stand-in with its shape (tests). Only `report.pairs`, `notes` and `gaps` are read.
 * @typedef {(dir: string, options: {refs: string[], names: string[], base: string, rulesPath: string|null,
 *   scans: Map<string, any>}) => Promise<{report: {pairs: any[], notes?: Record<string, string>, gaps?: any[]}}>} LanesOf
 */

/**
 * One pull request compared with this one. `pair` is the Lanes pair, its lanes named SELF_NAME and `#<number>`;
 * `note` is Lanes' note for the other lane (null when the report has none); `gaps` counts the report's
 * acknowledged gaps.
 * @typedef {{number: number, title: string, author: string|null, headRef: string|null, headSha: string, draft: boolean,
 *   verdict: string, pair: any, note: string|null, gaps: number}} Collision
 */

/**
 * The collisions part: compared, or a stated reason. Not checked, it is exactly `{checked: false, reason}`; checked,
 * `reason` is null and every other field is there. `notCompared` names every pull request that was listed and not
 * compared; the ones cut by the count budget are `truncated` instead.
 * @typedef {{checked: boolean, reason: string|null, base?: {sha: string, ref: string}, limit?: number, seconds?: number,
 *   truncated?: boolean, compared?: Collision[], notCompared?: Array<{number: number|null, title: string, reason: string}>}} Collisions
 */

/** The list of open pull requests is not what the API gives. */
export class PrFactsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PrFactsError';
  }
}

/**
 * A budget input: a whole number from 1 to `max`, given as a number or as the
 * text an Action input holds; `fallback` when not given at all.
 *
 * @param {unknown} value
 * @param {{name: string, max: number, fallback: number}} settings
 * @returns {{value: number} | {reason: string}}
 */
export function checkedBudget(value, { name, max, fallback }) {
  if (value === undefined || value === null) return { value: fallback };
  const text = typeof value === 'number' || typeof value === 'string' ? String(value) : null;
  const number = text !== null && WHOLE.test(text) ? Number(text) : NaN;
  if (Number.isInteger(number) && number >= 1 && number <= max) return { value: number };
  return { reason: `${name} must be a whole number from 1 to ${max}, not ${jsonQuote(value)}` };
}

const textOr = (value, fallback) => (typeof value === 'string' ? value : fallback);
const objectOr = (value) => (value !== null && typeof value === 'object' ? value : {});
const timeOf = (updatedAt) => {
  const time = typeof updatedAt === 'string' ? Date.parse(updatedAt) : NaN;
  return Number.isNaN(time) ? -Infinity : time;
};

/**
 * @typedef {{number: number, title: string, author: string|null, headRef: string|null, headSha: string, draft: boolean,
 *   updatedAt: string|null}} Pull
 * @typedef {{number: number|null, title: string, reason: string}} Skipped
 */

/**
 * The open pull requests to compare: every entry but this pull request, most
 * recently updated first (ties by the higher number), cut at `limit`. An entry
 * without a number or a head commit, listed again under the same number (the
 * most recently updated is kept) or into another base than `base` is skipped
 * with the reason; the cut is `truncated`. `refspecs` are what the Action
 * fetches, one per selected pull request, with no destination. Text stays raw.
 *
 * @param {unknown} json the REST API's list
 * @param {{self?: number|null, limit?: unknown, base?: string|null}} settings `base` is the branch the pull requests
 *   must target; null compares every entry
 * @returns {{selected: Pull[], skipped: Skipped[], truncated: boolean, refspecs: string[]}}
 * @throws {PrFactsError} when the limit is not a whole number from 1 to 50, or the list is not an array
 */
export function selectPulls(json, { self = null, limit, base = null }) {
  const count = checkedBudget(limit, { name: 'collisions-limit', max: COLLISIONS_MAX_LIMIT, fallback: COLLISIONS_LIMIT });
  if ('reason' in count) throw new PrFactsError(count.reason);
  if (!Array.isArray(json)) throw new PrFactsError('the list of open pull requests could not be read: not a JSON array');
  const own = self === null || self === undefined ? null : Number(self);
  /** @type {Skipped[]} */
  const skipped = [];
  /** @type {Map<number, any>} the most recently updated entry for each number; the first listed on a tie */
  const latest = new Map();
  for (const entry of json) {
    const item = objectOr(entry);
    const title = textOr(item.title, '');
    const number = Number.isSafeInteger(item.number) && item.number > 0 ? item.number : null;
    if (number === null) { skipped.push({ number: null, title, reason: 'the API gave no pull request number' }); continue; }
    if (number === own) continue;
    const held = latest.get(number);
    const again = { number, title: '', reason: 'the API listed this pull request more than once' };
    if (!held) latest.set(number, item);
    else if (timeOf(item.updated_at) > timeOf(held.updated_at)) {
      skipped.push({ ...again, title: textOr(held.title, '') });
      latest.set(number, item);
    } else skipped.push({ ...again, title });
  }
  /** @type {Pull[]} */
  const candidates = [];
  for (const [number, item] of latest) {
    const title = textOr(item.title, '');
    const target = objectOr(item.base).ref;
    if (base !== null && base !== undefined && typeof target === 'string' && target !== base) {
      skipped.push({ number, title, reason: `it targets ${target}, not ${base}` });
      continue;
    }
    const head = objectOr(item.head);
    if (typeof head.sha !== 'string' || !SHA.test(head.sha)) { skipped.push({ number, title, reason: 'the API gave no head commit' }); continue; }
    candidates.push({
      number, title, author: textOr(objectOr(item.user).login, null), headRef: textOr(head.ref, null),
      headSha: head.sha.toLowerCase(), draft: item.draft === true, updatedAt: textOr(item.updated_at, null),
    });
  }
  candidates.sort((x, y) => timeOf(y.updatedAt) - timeOf(x.updatedAt) || y.number - x.number);
  const selected = candidates.slice(0, count.value);
  return {
    selected, skipped, truncated: candidates.length > count.value,
    refspecs: selected.map((pull) => `refs/pull/${pull.number}/head`),
  };
}

const firstLine = (error) => scrubScratchPaths(String(error?.message ?? error).split('\n')[0]);
/** By number; an entry the API gave no number keeps its place after every numbered one. */
const byNumber = (x, y) => (x.number === null ? 1 : 0) - (y.number === null ? 1 : 0) || (x.number ?? 0) - (y.number ?? 0);

/**
 * Lanes' note for the other lane, or null when the report has none. Lanes was given the base by sha, so its
 * "no changes relative to" note names the base by its ref instead.
 */
function noteOf(report, name, base) {
  const note = report.notes?.[name];
  if (typeof note !== 'string') return null;
  const bySha = `lane ${name} has no changes relative to ${base.sha}, so it cannot collide with anything.`;
  return note === bySha && base.ref ? `lane ${name} has no changes relative to ${base.ref}, so it cannot collide with anything.` : note;
}

/**
 * The report's acknowledged gaps, each counted once: Lanes lists a gap both lanes share once per lane, cited at
 * each lane's commit, so the count is of distinct path, reason and acknowledgement, whatever the cite or lanes.
 */
function acknowledgedGaps(report) {
  if (!Array.isArray(report.gaps)) return 0;
  return new Set(report.gaps.filter((gap) => gap?.kind === 'acknowledged')
    .map((gap) => [gap.path ?? '', gap.reason, gap.because].join(String.fromCharCode(0)))).size;
}

/** Whether this clone holds the commit; a sha it lacks is not a ref anyone named wrongly. */
function holds(dir, sha) {
  try { return resolveCommit(dir, sha) === sha; } catch { return false; }
}

/**
 * Lanes on this head and each other open pull request into the same base, by
 * recency within the count budget and the time budget. The checks run in this
 * order, the first that fails being the stated reason: switched on, no gap
 * stated by the caller, the budgets, a full history, a list given, a list
 * that reads. A pull request not compared is named with its reason; the time
 * budget is read after each pair, so a pair already running always finishes.
 * `target` is the branch the listed pull requests must target (default `base.ref`; null compares every entry).
 * A pull request whose head is this head is not compared: there is nothing to compare.
 *
 * @param {string} dir
 * @param {{base: {sha: string, ref: string}, head: string, pulls: unknown, gap?: string|null, enabled?: unknown,
 *   self?: number|null, limit?: unknown, seconds?: unknown, rulesPath?: string|null, scans?: Map<string, any>|null,
 *   target?: string|null,
 *   lanesOf?: LanesOf, now?: () => number}} options
 * @returns {Promise<Collisions>}
 */
export async function collisionsForRepository(dir, {
  base, head, pulls = null, gap = null, enabled = 'true', self = null, limit, seconds, rulesPath = null, scans = null,
  target = base?.ref ?? null, lanesOf = lanesForRepository, now = () => Date.now(),
}) {
  /** @param {string} reason @returns {Collisions} */
  const unchecked = (reason) => ({ checked: false, reason });
  const on = String(enabled);
  if (on === 'false') return unchecked('collisions: false');
  if (on !== 'true') return unchecked(`collisions must be true or false, not ${jsonQuote(enabled)}`);
  if (gap !== null && gap !== undefined && gap !== '') return unchecked(String(gap));
  const count = checkedBudget(limit, { name: 'collisions-limit', max: COLLISIONS_MAX_LIMIT, fallback: COLLISIONS_LIMIT });
  if ('reason' in count) return unchecked(count.reason);
  const time = checkedBudget(seconds, { name: 'collisions-seconds', max: COLLISIONS_MAX_SECONDS, fallback: COLLISIONS_SECONDS });
  if ('reason' in time) return unchecked(time.reason);
  if (isShallowRepository(dir)) return unchecked('the clone is shallow; check out with fetch-depth: 0 to compare open pull requests');
  if (pulls === null || pulls === undefined) return unchecked('no list of open pull requests was given (--pulls)');
  let chosen;
  try {
    chosen = selectPulls(pulls, { self, limit: count.value, base: target });
  } catch (error) {
    if (error instanceof PrFactsError) return unchecked(error.message);
    throw error;
  }

  const shared = scans ?? new Map();
  const compared = [];
  const notCompared = chosen.skipped.map(({ number, title, reason }) => ({ number, title, reason }));
  const present = [];
  let headSha = String(head).toLowerCase();
  try { headSha = resolveCommit(dir, head); } catch { /* Lanes states it, pair by pair */ }
  for (const pull of chosen.selected) {
    if (pull.headSha === headSha) notCompared.push({ number: pull.number, title: pull.title, reason: 'not compared: its head is this pull request\'s head commit' });
    else if (holds(dir, pull.headSha)) present.push(pull);
    else notCompared.push({ number: pull.number, title: pull.title, reason: `head ${pull.headSha.slice(0, 12)} is not in this clone (pushed since it was listed, or the fetch failed)` });
  }
  const budgetMs = time.value * 1000;
  const started = now();
  let spent = false;
  for (const pull of present) {
    if (spent) {
      notCompared.push({ number: pull.number, title: pull.title, reason: `not compared: the ${time.value}-second budget was spent` });
      continue;
    }
    try {
      const { report } = await lanesOf(dir, {
        refs: [head, pull.headSha], names: [SELF_NAME, `#${pull.number}`], base: base.sha, rulesPath, scans: shared,
      });
      const [pair] = report.pairs;
      compared.push({
        number: pull.number, title: pull.title, author: pull.author, headRef: pull.headRef, headSha: pull.headSha,
        draft: pull.draft, verdict: pair.verdict, pair, note: noteOf(report, `#${pull.number}`, base),
        gaps: acknowledgedGaps(report),
      });
    } catch (error) {
      notCompared.push({ number: pull.number, title: pull.title, reason: `not compared: ${firstLine(error)}` });
    }
    spent = now() - started >= budgetMs;
  }
  const rank = (verdict) => {
    const at = VERDICT_ORDER.indexOf(verdict);
    return at < 0 ? VERDICT_ORDER.length : at;
  };
  compared.sort((x, y) => rank(x.verdict) - rank(y.verdict) || x.number - y.number);
  notCompared.sort(byNumber);
  return {
    checked: true, reason: null, base: { sha: base.sha, ref: base.ref }, limit: count.value, seconds: time.value,
    truncated: chosen.truncated, compared, notCompared,
  };
}
