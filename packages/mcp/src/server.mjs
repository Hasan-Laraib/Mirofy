// MCP server — the system model as agent context (row 6.18).
//
// An agent asked to change a codebase has to answer questions first. What
// calls this? What is downstream of it? Which components touch the payment
// data? Today it answers those with grep, which finds strings and cannot tell
// a call from a comment, and it has no way to know what it missed.
//
// This exposes the same query engine `explain` uses over the Model Context
// Protocol, so the answers an agent gets are the answers the CLI gives: built
// from the evidence graph, carrying their citations, and -- the part that
// matters most for an agent -- carrying what they could be WRONG about.
//
// That last point is the whole reason this is worth building. An agent that
// reads "nothing calls PaymentService" and deletes it has done real damage if
// six files failed to parse. Every tool result here carries the unread files
// that could change the answer, and says in words that an empty result means
// "not found" rather than "does not exist". An agent can act on that
// distinction; it cannot act on a distinction nobody told it about.
//
// The protocol is implemented directly rather than pulled from a package,
// because row 6.9 keeps this repository at zero runtime dependencies and MCP
// over stdio is newline-delimited JSON-RPC 2.0 -- small enough to own.
//
// Two revisions are served from the one process: the 2024-11-05 handshake and
// the stateless 2026-07-28, told apart request by request (protocol.mjs).
//
// Everything here is a pure function of (message, context). The stdio wiring
// lives in bin/mcp.mjs and does nothing but read lines and write lines, so the
// protocol can be tested without spawning anything.

import { Buffer } from 'node:buffer';
import { explain, VERBS, indexModel, incompletenessFor } from '../../explain/src/query.mjs';
import { assertRules, OUTCOMES } from '../../explain/src/assert.mjs';
import { applyBaseline, readBaseline } from '../../explain/src/baseline.mjs';
import { autorunFromGraph, describeAutorunViolation, inert } from '../../explain/src/autorun.mjs';
import { buildTimeline } from '../../explain/src/timeline.mjs';
import { renderHotspotsText } from '../../explain/src/hotspots-view.mjs';
import { renderImpactText } from '../../explain/src/impact-view.mjs';
import { MAX_LANES } from '../../explain/src/lanes.mjs';
import { MAX_GLOB_LENGTH } from '../../explain/src/impact.mjs';
import { renderLanesText } from '../../explain/src/lanes-view.mjs';
import { CLAIM_KINDS, MAX_CLAIMS, checkClaims } from '../../explain/src/claims.mjs';
import { renderClaimsAnswer } from '../../explain/src/claims-view.mjs';
import { revisionOfGraph } from '../../explain/src/sarif.mjs';
import { RECEIPT_NO_COMMANDS, renderReceiptMarkdown, renderReceiptText } from '../../explain/src/receipt-view.mjs';
import { text as markdownText } from '../../explain/src/pr-report.mjs';
import { verifyDiagram, DEFAULT_DEPTH } from '../../explain/src/verify.mjs';
import { readMapping, VerifyError } from '../../explain/src/verify-match.mjs';
import { renderVerifyText } from '../../explain/src/verify-view.mjs';
import { MAX_HOPS } from '../../explain/src/claims.mjs';
import { scentJsonText, scentText } from '../../explain/src/scent-view.mjs';
import { inertJson, renderAutorunMarkdown, renderAutorunText } from '../../explain/src/autorun-view.mjs';
import { gateJson, gateText } from '../../explain/src/gate-view.mjs';
import { APP_MIME, MODERN_VERSION, UI_EXTENSION, decorate, requestEra, supportsUi } from './protocol.mjs';
import { PAGE_META_KEY, VIEWER_RESOURCE, VIEWER_URI, viewerHtml } from './app-view.mjs';
// inertJson: the assert and receipt reports carry autorun commands, so their JSON item is written as the autorun one is.

/** The MCP revision `initialize` answers with; the stateless one is MODERN_VERSION. */
export const PROTOCOL_VERSION = '2024-11-05';

const NEWLINE = String.fromCharCode(10);

/** The tools whose result a host that supports MCP Apps shows as a page. */
export const UI_TOOLS = Object.freeze(['lanes', 'lanes_plan', 'receipt', 'autorun']);

/** The largest page attached to a result, in UTF-8 bytes. */
export const PAGE_LIMIT_BYTES = 4 * 1024 * 1024;

// What a UI tool rendered as text, kept on its answer for `pageFor`. A symbol
// that is not enumerable: nothing copies it, and no response ever carries it.
const PAGE_VALUE = Symbol('page value');

/** The answer, with the value its page is drawn from attached out of sight. */
function withPageValue(answer, value) {
  Object.defineProperty(answer, PAGE_VALUE, { value });
  return answer;
}

const JSONRPC = '2.0';

/** JSON-RPC error codes this server can return. */
export const ERRORS = Object.freeze({
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  UNSUPPORTED_VERSION: -32022,
});

/** What `server/discover` tells a client this server is for. */
const INSTRUCTIONS = "Mirofy answers questions about this repository's architecture from a scanned evidence graph: "
  + 'what calls or depends on a component, what a change reaches, whether rules and claims hold, and what runs '
  + 'automatically. Every answer cites file:line and names what it could not read, so an empty result means '
  + '"not found", not "does not exist".';

const componentArg = {
  type: 'object',
  properties: { id: { type: 'string', description: 'Component id, exactly as it appears in the model.' } },
  required: ['id'],
};

/**
 * The tools this server offers.
 *
 * Descriptions are written for the agent that will read them, and each one
 * states its limit as plainly as its purpose. A tool description that oversold
 * `impact` as "what will break" would produce exactly the confident wrong
 * action this design exists to prevent.
 */
export const TOOLS = Object.freeze([
  {
    name: 'callers',
    description: 'What points at this component. Directed: these depend on it, not the other way round. '
      + 'Every result carries its citations and an incompleteness report.',
    inputSchema: componentArg,
  },
  {
    name: 'dependencies',
    description: 'What this component points at. The inverse of callers.',
    inputSchema: componentArg,
  },
  {
    name: 'downstream',
    description: 'What this component depends on, transitively, to a bounded depth: its outgoing edges. This is '
      + 'REACHABILITY in the model, not a prediction of breakage. For what a change to it affects, use upstream '
      + '(components) or change_impact (files, from a git change).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Component id.' },
        depth: { type: 'number', description: 'Maximum hops to follow. Defaults to 3.' },
      },
      required: ['id'],
    },
  },
  {
    // Kept so no client breaks; it answers exactly as downstream does.
    name: 'impact',
    description: 'DEPRECATED alias of downstream: what this component depends on, to a bounded depth. REACHABILITY, '
      + 'not a prediction of breakage, and not what a change to it affects: for that, use upstream (components) or '
      + 'change_impact (files, from a git change).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Component id.' },
        depth: { type: 'number', description: 'Maximum hops to follow. Defaults to 3.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'upstream',
    description: 'What can reach this component, to a bounded depth.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        depth: { type: 'number' },
      },
      required: ['id'],
    },
  },
  {
    name: 'path',
    description: 'A directed route between two components, if the model records one.',
    inputSchema: {
      type: 'object',
      properties: { from: { type: 'string' }, to: { type: 'string' } },
      required: ['from', 'to'],
    },
  },
  {
    name: 'find',
    description: 'Components whose id, label, kind or metadata contain a term. Use this to answer questions '
      + 'like "which components touch PII" when the model records that as a label or tag.',
    inputSchema: {
      type: 'object',
      properties: { term: { type: 'string' } },
      required: ['term'],
    },
  },
  {
    name: 'orphans',
    description: 'Components nothing connects to in either direction.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'gaps',
    description: 'Files the scanner could not analyse. Read this before concluding that something does not exist.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'summary',
    description: 'The shape of the model: component, relationship and boundary counts, and provenance mix.',
    inputSchema: { type: 'object', properties: {} },
  },
  // The two below do not go through the query engine. They are here because
  // they answer the questions an agent asks WHILE changing code -- "is this
  // change allowed" and "what has been moving here" -- and an agent that has
  // to shell out to answer them will not ask at all.
  //
  // `drift` is deliberately NOT offered. It compares two scans, which is a
  // pull-request question rather than a query, and inventing a second graph
  // for this session to diff against would be a made-up answer.
  {
    name: 'assert',
    description: 'Check architecture rules against the model. THREE outcomes, not two: pass, fail, and '
      + 'unproven — a rule that found no violation in a scan with unread files has not been shown to '
      + 'hold. Never read unproven as passing. Rules come from the repository unless you pass your own.',
    inputSchema: {
      type: 'object',
      properties: {
        rules: {
          type: 'array',
          description: 'Rules to check. Omit to use the repository\'s architecture-rules.json. '
            + 'Each is {id, kind, ...}; kind is one of forbid-dependency, require-dependency, '
            + 'no-cycles, max-fan-in, max-fan-out, no-new-autorun (every automatic trigger or permission grant '
            + 'is a violation, optionally only in `lanes` from open, install, commit-push, ci, agent, on-request, '
            + 'permission; unproven unless the scan read them with --autorun).',
        },
        baseline: {
          type: 'object',
          description: 'Optional known-violations baseline, the JSON that `mirofy assert --update-baseline` '
            + 'writes ({schemaVersion: 1, violations: [...]}). With it, each violation is marked new, '
            + 'unchanged or updated, and only new or updated ones fail. It never covers an unproven rule.',
        },
      },
    },
  },
  {
    name: 'timeline',
    description: 'How often each component\'s cited files have changed, from git history. This is '
      + 'CITED-FILE CHURN: a commit here touched a file the component is cited to, which is not the '
      + 'same as the component changing shape or meaning. Components with no citations are reported '
      + 'separately rather than as unchanged.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Most recent commits to keep per component. Defaults to 5.' },
      },
    },
  },
  {
    name: 'hotspots',
    description: 'Where change and complexity meet, from git history: files and components ranked by '
      + 'churn × whitespace complexity × fan-in (the formula is in the answer), and pairs that change in '
      + 'the same commits. A HIDDEN pair has no recorded dependency between its two files, so the '
      + 'architecture diagram cannot show it. A hotspot is a place to look first, not a defect, and '
      + 'coupling says two files changed together, not why. Gaps (shallow clone, merges, large commits, '
      + 'unranked files) are listed in the answer.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'string', description: 'Window, counted back from the scanned revision: all, '
          + '<n>.days, <n>.weeks, <n>.months, <n>.years or an ISO date. Defaults to 12.months.' },
        top: { type: 'number', description: 'How many items to list in the text. Defaults to 10.' },
        maxCommits: { type: 'number', description: 'Most recent commits to read. Defaults to 5000, so '
          + 'since: all on a long history stays bounded; a cut window is reported as a gap.' },
      },
    },
  },
  {
    name: 'change_impact',
    description: 'What a CHANGE reaches by imports: the files that import a changed file, directly or through '
      + 'others, with depth and the cited chain (file:line@revision) that leads there; their components; the '
      + 'tests among them; import cycles through a changed file; and the architecture rules that select a '
      + 'touched component, with their outcome before and after. Give `files`, or `base` (and optionally '
      + '`head`) to diff two commits. This is import reachability, not breakage, and tests listed are not '
      + 'coverage. No risk score. Imports the scan could not resolve are listed as may-also-affect, not '
      + 'proven.',
    inputSchema: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: 'Changed files, relative to the '
          + 'repository root, read at `head`. Omit to use base/head.' },
        base: { type: 'string', description: 'The ref the change starts from; its merge-base with head is used. '
          + 'Defaults to the remote default branch when that is known.' },
        head: { type: 'string', description: 'The ref the change ends at. Defaults to HEAD.' },
        depth: { type: 'number', description: 'Most import hops to follow. Defaults to no limit.' },
        maxFiles: { type: 'number', description: 'Most files to reach before stopping. Defaults to 2000 here; '
          + 'a stop is reported as a gap.' },
        top: { type: 'number', description: 'How many items each list shows in the text. Defaults to 40.' },
      },
    },
  },
  {
    name: 'lanes',
    description: 'Which parallel branches collide, before they merge: each pair is a conflict, breaks together, '
      + 'coupled, unproven or independent, every finding cited path:line@sha, with a merge order. This is import '
      + 'reachability, not behaviour. An unproven pair (something either side changed could not be read) is not '
      + 'independent. This tool never runs a command: tests run only when the user types '
      + '`mirofy lanes <refs> --prove "<command>"` in a terminal.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        refs: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: MAX_LANES,
          description: `Branches, tags or commits to compare, between 2 and ${MAX_LANES}.` },
        base: { type: 'string', description: 'The ref the branches started from. Defaults to the remote default branch when known.' },
        testPatterns: { type: 'array', items: { type: 'string', maxLength: MAX_GLOB_LENGTH }, description: 'Globs naming test files, in place of the defaults.' },
      },
      required: ['refs'],
    },
  },
  {
    name: 'check_claims',
    description: 'Check structured claims about the architecture against the scan: ' + CLAIM_KINDS.join(', ')
      + '. Each claim is answered pass, fail or unproven, every pass cited path:line@sha, every fail and unproven explained '
      + '(an unproven answer names the gaps that stand in the way). Unproven is not true: '
      + 'the scan could not show the claim either way (an unread file, a route the reader cannot see), so do not '
      + 'act on it as if it held. `calls` is never checked: Mirofy has no call graph, so it is always unproven. '
      + 'A claim naming a component or file that does not exist is an error, not a pass. This is import '
      + 'reachability, not behaviour. No claim runs a command.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        claims: { type: 'array', minItems: 1, maxItems: MAX_CLAIMS, items: { type: 'object' },
          description: `Between 1 and ${MAX_CLAIMS} claims, each {kind, ...}: ${CLAIM_KINDS.join(', ')}. `
            + 'Endpoints are a component id, kind:<kind>, label:<label>, * or file:<path-or-glob>.' },
      },
      required: ['claims'],
    },
  },
  {
    name: 'lanes_plan',
    description: 'Planned work before branches exist: name each lane and the globs it will change, and see which '
      + 'lanes would collide. No merge is built, so "independent" means only that no file is shared and no import '
      + 'links the scopes at the base; it is import reachability, not behaviour. This tool never runs a command: '
      + 'tests run only when the user types `mirofy lanes <refs> --prove "<command>"` in a terminal.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scopes: { type: 'object', minProperties: 2, maxProperties: MAX_LANES,
          additionalProperties: { type: 'array', items: { type: 'string', maxLength: MAX_GLOB_LENGTH }, minItems: 1 },
          description: `Lane name to the globs it will change, between 2 and ${MAX_LANES} lanes.` },
        base: { type: 'string', description: 'The ref the work starts from. Defaults to the remote default branch when known.' },
        testPatterns: { type: 'array', items: { type: 'string', maxLength: MAX_GLOB_LENGTH }, description: 'Globs naming test files, in place of the defaults.' },
      },
      required: ['scopes'],
    },
  },
  {
    name: 'receipt',
    description: 'One receipt for one change: the working tree against HEAD (untracked files included), the index '
      + '(`staged`), or a range `base..head` (from their merge base). It holds the architecture delta between the two '
      + 'sides, what the change reaches by imports (files, components, tests), the architecture rules it crossed '
      + '(the head\'s rule file on both sides, the baseline beside it applied and named), and the claims you pass, '
      + 'checked at the head, every item cited path:line@sha. This is import reachability, not behaviour: no risk '
      + 'score and no merge recommendation. This tool never runs a command: Proof runs only when the user types '
      + '`mirofy receipt --prove "<command>"` in a terminal.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        staged: { type: 'boolean', description: 'The index against HEAD, instead of the working tree. Not with `range`.' },
        range: { type: 'string', maxLength: MAX_GLOB_LENGTH, description: 'base..head (or base...head): from their merge base to the head.' },
        claims: { type: 'array', maxItems: MAX_CLAIMS, items: { type: 'object' },
          description: `Up to ${MAX_CLAIMS} claims to check at the head, as check_claims takes them.` },
        format: { enum: ['text', 'markdown'], description: 'text (default), or markdown for a pull-request description.' },
        top: { type: 'number', description: 'How many items each list shows in the text. Defaults to 40.' },
        testPatterns: { type: 'array', items: { type: 'string', maxLength: MAX_GLOB_LENGTH }, description: 'Globs naming test files, in place of the defaults.' },
      },
    },
  },
  {
    name: 'autorun',
    description: 'What the repository says runs by itself, and when, read without running anything: agent hooks and MCP '
      + 'servers, editor tasks, dev container commands, install scripts, git hooks, CI events and steps and permission '
      + 'grants, in seven lanes (open, install, commit-push, ci, agent, on-request, permission), each cited '
      + 'path:line@sha and attributed by git blame to the commit that added it, plus hidden Unicode in instruction files. '
      + 'Every line is a statement of the file it cites, not a judgement of it. This tool never runs anything.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        format: { enum: ['text', 'markdown'], description: 'text (default), or markdown for a pull-request description.' },
      },
    },
  },
  {
    name: 'gate',
    description: 'Check a change against the repository\'s gate policy before saying it is done. One verdict, pass, '
      + 'block or unproven, for the working tree against HEAD (untracked files included), the index (`staged`) or a '
      + 'range `base..head`, under the repository\'s mirofy-gate.json (read from the base side, so a change cannot '
      + 'loosen the policy that judges it): skipped tests, removed assertions, silenced checks, loosened CI, scripts '
      + 'and config, look-alike or unlocked packages, new automatic triggers, hidden Unicode, protected paths, '
      + 'architecture rules, and the linked issue and disclosure the pull-request text in `body` owes, each item cited with a fix. Unproven is not a pass: a check '
      + 'that could not read its input. This tool reads files and git; it never runs anything from the repository, and '
      + 'it reads the npm and PyPI registries only with `registry: true` on a server started with --allow-network.',
    annotations: { title: 'Gate a change', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        directory: { type: 'string', maxLength: 1024,
          description: 'A directory inside the repository, relative to where the server was started, with no .. segment. Defaults to it.' },
        staged: { type: 'boolean', description: 'The index against HEAD, instead of the working tree. Not with `range`.' },
        range: { type: 'string', maxLength: MAX_GLOB_LENGTH, description: 'base..head (or base...head): from their merge base to the head.' },
        body: { type: 'string', description: 'The pull-request text the change will be described with, for the linked-issue and '
          + 'disclosure checks. Without it those checks are not applicable.' },
        policy: { type: 'string', maxLength: 1024,
          description: 'The policy file, relative to `directory`, with no .. segment. Defaults to mirofy-gate.json.' },
        registry: { type: 'boolean', description: 'Read npm and PyPI for each new package name. Refused unless the server '
          + 'was started with --allow-network.' },
      },
    },
  },
  {
    name: 'verify_diagram',
    description: 'Check a Mermaid flowchart or graph against the session\'s scan. Each directed arrow is read as a '
      + 'dependency claim, "the box at the tail depends on the box at the head", and is judged by a path of imports or '
      + 'model relationships within `depth` hops (default 1). Three verdicts: proven (a path, with a citation per hop), '
      + 'contradicted (both boxes match code and no path exists at any length) and unproven (with its reason); unproven '
      + 'is not true. Undirected links are listed and not judged. Boxes match components by the mapping, then id, name '
      + 'and path. Every diagram string comes back escaped. This tool reads the session\'s scan; it never runs or writes anything.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mermaid: { type: 'string', minLength: 1, maxLength: 200000,
          description: 'The Mermaid text: one diagram, or a Markdown file holding fenced mermaid blocks with `markdown` true.' },
        markdown: { type: 'boolean', description: 'Read `mermaid` as Markdown and verify every mermaid block in it.' },
        depth: { type: 'integer', minimum: 1, maximum: MAX_HOPS, description: `Hops an arrow may span and still be proven. Defaults to ${DEFAULT_DEPTH}.` },
        mapping: { type: 'object', additionalProperties: { type: ['string', 'null'] },
          description: 'Box node id or label to component id, or null for a box outside the code.' },
      },
      required: ['mermaid'],
    },
  },
  {
    name: 'scent_smell',
    description: 'Read the marks left by reverts of commits that changed these files (phase 1: reverts only). Each mark '
      + 'is cited by the reverting commit and the reverted commit, and fades with a 30-day half-life; a mark on a file '
      + 'reaches the files that import it at half strength, unless `spread` is false. A mark is a fact about history, not '
      + 'a judgement. This tool never writes, never runs a command and never backfills; `mirofy scent backfill` fills the '
      + 'store. Paths are relative to the repository top, with no .. segment.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        paths: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 1024 },
          description: 'Files to read marks for, relative to the repository top.' },
        spread: { type: 'boolean', description: 'Also show marks on the files each path imports, at half strength. Defaults to true.' },
      },
      required: ['paths'],
    },
  },
]);

const result = (id, value) => ({ jsonrpc: JSONRPC, id, result: value });
const failure = (id, code, message, data) => ({
  jsonrpc: JSONRPC, id, error: { code, message, ...(data ? { data } : {}) },
});

/**
 * Turn one query answer into MCP tool content.
 *
 * The incompleteness block is rendered into the TEXT, not only into the
 * structured payload. An agent that reads only the prose still learns that the
 * answer may be short, which is the reader most likely to act on it.
 */
export function toolContent(answer) {
  const lines = [];
  if (answer.subject) lines.push(`${answer.verb} of ${answer.subject.label} (${answer.subject.id}):`);
  if (typeof answer.count === 'number') lines.push(`${answer.count} result(s).`);
  if (answer.claim) lines.push(answer.claim);
  if (answer.deprecated) lines.push(`DEPRECATED: ${answer.deprecated}`);

  const { incompleteness } = answer;
  if (incompleteness.complete) {
    lines.push('Scan complete: no unanalysed files, so this covers everything scanned.');
  } else {
    lines.push(`INCOMPLETE: ${incompleteness.note}`);
    for (const gap of incompleteness.gaps.slice(0, 5)) lines.push(`  unread: ${gap.path} — ${gap.reason}`);
  }

  return {
    content: [
      { type: 'text', text: lines.join('\n') },
      { type: 'text', text: JSON.stringify(answer, null, 2) },
    ],
    // Surfaced as structured data too, so a caller does not have to parse prose.
    isError: false,
  };
}

/**
 * A tool that cannot run because the session was not given what it needs.
 *
 * This is content, not a protocol error, and it says which input is missing
 * rather than returning an empty answer. An agent that reads "0 rules failed"
 * from a session that had no rules has been misled; one that reads this can
 * ask the user for a rule file.
 */
const unavailable = (text) => ({ content: [{ type: 'text', text }], isError: true });

/** `assert` over the session's model, with the rules the caller or repository supplied. */
function assertTool(args, context) {
  const rules = Array.isArray(args.rules) && args.rules.length ? args.rules : context.rules;
  if (!Array.isArray(rules) || rules.length === 0) {
    return unavailable('assert: no architecture rules in this session. Pass `rules` with the call, '
      + 'or start the server in a repository that has an architecture-rules.json.');
  }
  let report = assertRules({
    index: indexModel(context.model),
    incompleteness: incompletenessFor(context.graph),
    rules,
    acknowledgements: context.acknowledgedGaps ?? [],
    // What runs automatically, when the session's scan read it.
    autorun: autorunFromGraph(context.graph),
    // Never silently tolerated over MCP. The caller sees `unproven` in the
    // result and decides; a server that quietly accepted it would be handing
    // an agent a green light it did not earn.
    allowUnproven: false,
  });
  if (args.baseline !== undefined) {
    try {
      report = applyBaseline(report, readBaseline(args.baseline), { path: null });
    } catch (error) {
      return unavailable(`assert: ${error.message}`);
    }
  }

  const lines = [`${report.passed} passed, ${report.failed} failed, ${report.unproven} unproven `
    + `of ${report.total}.`];
  if (report.baseline) {
    const b = report.baseline;
    lines.push(`Baseline: ${b.new} new, ${b.updated} grown, ${b.unchanged} known, ${b.fixed.length} no longer found. `
      + `Only new and grown violations fail; this check ${report.ok ? 'passes' : 'fails'}.`);
    for (const warning of b.warnings) lines.push(`warning: ${warning}`);
  }
  for (const outcome of report.results) {
    const mark = outcome.outcome === OUTCOMES.PASS ? 'pass'
      : outcome.outcome === OUTCOMES.FAIL ? 'FAIL' : 'UNPROVEN';
    lines.push(`[${mark}] ${outcome.id} — ${outcome.reason}`);
    for (const violation of outcome.violations.slice(0, 5)) {
      const state = violation.baselineState ? `(${violation.baselineState}) ` : '';
      if (violation.trigger) lines.push(`    ${state}${describeAutorunViolation(violation)}`);
      else if (violation.cycle) lines.push(`    ${state}cycle: ${violation.cycle.join(' -> ')}`);
      else if (violation.missing) lines.push(`    ${state}${violation.from} reaches nothing matching ${violation.to}`);
      else if (violation.component) lines.push(`    ${state}${violation.component}: ${violation.degree} > ${violation.limit}`);
      else lines.push(`    ${state}${violation.from} -> ${violation.to}`);
    }
  }
  if (report.unproven > 0) {
    lines.push('An unproven rule is not a passing rule: the violation could be in a file the scan '
      + 'could not read. Check `gaps` before treating this as clean.');
  }
  return {
    content: [
      { type: 'text', text: lines.join(NEWLINE) },
      { type: 'text', text: inertJson(report) },
    ],
    isError: false,
  };
}

/** `timeline` over the session's model, using the git reader the host supplied. */
function timelineTool(args, context) {
  if (typeof context.commitsFor !== 'function') {
    return unavailable('timeline: this session has no access to git history. Start the server from '
      + 'inside the repository the model was built from.');
  }
  const report = buildTimeline({
    model: context.model,
    commitsFor: context.commitsFor,
    limit: Number.isFinite(Number(args.limit)) ? Number(args.limit) : 5,
  });
  const lines = [`${report.measures} across ${report.components} cited component(s).`];
  for (const entry of report.entries.slice(0, 15)) {
    lines.push(`${String(entry.commitCount).padStart(4)} commit(s)  ${entry.label} (${entry.id})`);
  }
  if (report.uncitedComponents > 0) {
    lines.push(`${report.uncitedComponents} component(s) have no cited source paths, so history `
      + 'cannot speak to them. That is unknown, not unchanged.');
  }
  lines.push(report.claim);
  return {
    content: [
      { type: 'text', text: lines.join(NEWLINE) },
      { type: 'text', text: JSON.stringify(report, null, 2) },
    ],
    isError: false,
  };
}

/**
 * `hotspots` over the repository the host is standing in.
 *
 * The one tool that answers asynchronously: it reads git history and scans
 * the code, both of which the host supplies through `context.hotspotsFor`,
 * so this module still never touches a repository itself.
 */
/** The commit cap `hotspots` applies over MCP when the caller names none. */
export const MCP_MAX_COMMITS = 5000;

function hotspotsTool(args, context) {
  if (typeof context.hotspotsFor !== 'function') {
    return unavailable('hotspots: this session has no access to git history. Start the server from '
      + 'inside the repository the model was built from.');
  }
  const top = Number.isInteger(Number(args.top)) && Number(args.top) > 0 ? Number(args.top) : 10;
  // Capped by default: an agent asking for `since: all` on a decade of history
  // would otherwise hold the session for as long as git takes to print it.
  const maxCommits = Number.isInteger(Number(args.maxCommits)) && Number(args.maxCommits) > 0
    ? Number(args.maxCommits) : MCP_MAX_COMMITS;
  return Promise.resolve(context.hotspotsFor({ since: typeof args.since === 'string' ? args.since : '12.months', maxCommits }))
    .then((report) => ({
      content: [
        { type: 'text', text: renderHotspotsText(report, { top }) },
        { type: 'text', text: JSON.stringify(report, null, 2) },
      ],
      isError: false,
    }));
}

/** The file cap `change_impact` applies over MCP when the caller names none. */
export const MCP_MAX_IMPACT_FILES = 2000;

/**
 * `change_impact` over the repository the host is standing in, through
 * `context.impactFor`, which reads git and scans; this module never does.
 */
function changeImpactTool(args, context) {
  if (typeof context.impactFor !== 'function') {
    return unavailable('change_impact: this session has no access to the repository. Start the server from '
      + 'inside the repository the model was built from.');
  }
  const whole = (value) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
  const files = Array.isArray(args.files) ? args.files.map(String).filter(Boolean) : null;
  if (Array.isArray(args.files) && !files?.length) {
    return unavailable('change_impact: `files` is empty. Name at least one changed file, or pass base/head instead.');
  }
  const top = whole(args.top) ?? 40;
  return Promise.resolve(context.impactFor({
    files: files ?? undefined,
    base: typeof args.base === 'string' && args.base ? args.base : undefined,
    head: typeof args.head === 'string' && args.head ? args.head : undefined,
    depth: whole(args.depth),
    // Bounded by default: an agent asking about a change to a foundation
    // file of a large monorepo would otherwise hold the session for the walk.
    maxFiles: whole(args.maxFiles) ?? MCP_MAX_IMPACT_FILES,
  })).then((report) => ({
    content: [
      { type: 'text', text: renderImpactText(report, { top }) },
      { type: 'text', text: JSON.stringify(report, null, 2) },
    ],
    isError: false,
  }));
}

/** The line every lanes answer ends with. */
export const LANES_NO_COMMANDS = 'Structural only: no command was run. To run the tests each side reaches on each side and '
  + 'on the merge, run mirofy lanes <refs> --prove "<command>" yourself.';

const COMMAND_ARGUMENTS = ['prove', 'setup', 'share', 'timeout', 'command'];

/** The text of a lanes answer: warnings, the report, unproven count, the no-command line. */
export function lanesToolText(report, warnings) {
  const parts = warnings.map((warning) => `warning: ${warning}`);
  parts.push(renderLanesText(report));
  const unproven = report.pairs.filter((pair) => pair.verdict === 'unproven').length;
  if (unproven) parts.push(`${unproven} pair(s) unproven: something either side changed could not be read, so they are not independent.`);
  parts.push(LANES_NO_COMMANDS);
  return parts.join('\n');
}

function lanesAnswer(context, options) {
  return Promise.resolve(context.lanesFor(options)).then(({ report, warnings }) => withPageValue({
    content: [
      { type: 'text', text: lanesToolText(report, warnings ?? []) },
      { type: 'text', text: JSON.stringify(report, null, 2) },
    ],
    isError: false,
  }, { report, warnings: warnings ?? [] }));
}

/** Shared refusals of `lanes` and `lanes_plan`: no host function, or a command among the arguments. */
function lanesRefusal(tool, args, context) {
  if (typeof context.lanesFor !== 'function') {
    return unavailable(`${tool}: this session has no access to the repository. Start the server from inside the `
      + 'repository the model was built from.');
  }
  const sent = COMMAND_ARGUMENTS.filter((name) => Object.hasOwn(args, name));
  if (sent.length) {
    return unavailable(`${tool}: ${sent.join(', ')} not accepted. ${LANES_NO_COMMANDS} A command sent over MCP is not one the user typed.`);
  }
  return null;
}

const optionalLanes = (args) => ({
  base: typeof args.base === 'string' && args.base ? args.base : undefined,
  testPatterns: Array.isArray(args.testPatterns) ? args.testPatterns.map(String) : undefined,
});

/** A refusal when a glob an agent sent is longer than the engine compiles; null when every one fits. */
function longGlob(tool, globs) {
  const long = globs.map(String).find((glob) => glob.length > MAX_GLOB_LENGTH);
  return long === undefined ? null
    : unavailable(`${tool}: a glob is at most ${MAX_GLOB_LENGTH} characters; one has ${long.length}: ${JSON.stringify(long.slice(0, 40))}...`);
}
const definedOnly = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

/** `lanes` over the repository the host stands in, through `context.lanesFor`; structural only. */
function lanesTool(args, context) {
  const refused = lanesRefusal('lanes', args, context);
  if (refused) return refused;
  const { refs } = args;
  if (!Array.isArray(refs) || refs.length < 2 || refs.length > MAX_LANES || !refs.every((ref) => typeof ref === 'string' && ref)) {
    return unavailable(`lanes: \`refs\` must name between 2 and ${MAX_LANES} branches, tags or commits.`);
  }
  const options = optionalLanes(args);
  return longGlob('lanes', options.testPatterns ?? []) ?? lanesAnswer(context, definedOnly({ refs, ...options }));
}

/** `lanes_plan`: named globs as planned scopes, before branches exist; structural only. */
function lanesPlanTool(args, context) {
  const refused = lanesRefusal('lanes_plan', args, context);
  if (refused) return refused;
  const { scopes } = args;
  const entries = scopes && typeof scopes === 'object' && !Array.isArray(scopes) ? Object.entries(scopes) : [];
  if (entries.length < 2 || entries.length > MAX_LANES) {
    return unavailable(`lanes_plan: \`scopes\` must name between 2 and ${MAX_LANES} lanes, each with the globs it will change.`);
  }
  for (const [name, globs] of entries) {
    if (!name || !Array.isArray(globs) || !globs.length || !globs.every((glob) => typeof glob === 'string' && glob)) {
      return unavailable(`lanes_plan: scope ${JSON.stringify(name)} needs a non-empty array of glob strings.`);
    }
  }
  const options = optionalLanes(args);
  return longGlob('lanes_plan', [...entries.flatMap(([, globs]) => globs), ...(options.testPatterns ?? [])]) ?? lanesAnswer(context, definedOnly({
    scopes: entries.map(([name, globs]) => ({ name, globs })), ...options,
  }));
}

/** `check_claims` over the session's model and graph; unproven is never tolerated here. */
function checkClaimsTool(args, context) {
  const sent = COMMAND_ARGUMENTS.filter((name) => Object.hasOwn(args, name));
  if (sent.length) {
    return unavailable(`check_claims: ${sent.join(', ')} not accepted. No claim runs a command, and a command sent over `
      + 'MCP is not one the user typed.');
  }
  if (!context.graph) {
    return unavailable('check_claims: this session has no evidence graph, and claims are checked against its facts and '
      + 'gaps. Start the server beside a scan that has an evidence-graph.json.');
  }
  if (!Array.isArray(args.claims) || args.claims.length === 0) {
    return unavailable(`check_claims: \`claims\` must be an array of between 1 and ${MAX_CLAIMS} claims.`);
  }
  // A ClaimError (unknown field, unknown component, an overlong glob) is a TypeError:
  // handleMessage turns it into isError content naming the claim.
  const report = checkClaims({
    claims: args.claims,
    model: context.model,
    facts: context.graph.facts ?? [],
    gaps: context.graph.gaps ?? [],
    revision: revisionOfGraph(context.graph),
    files: Array.isArray(context.files) ? context.files : null,
    acknowledgements: context.acknowledgedGaps ?? [],
    allowUnproven: false,
  });
  return {
    content: [
      { type: 'text', text: renderClaimsAnswer(report) },
      { type: 'text', text: JSON.stringify(report, null, 2) },
    ],
    isError: false,
  };
}

const VERIFY_ARGUMENTS = new Set(['mermaid', 'markdown', 'depth', 'mapping']);
const MAX_MERMAID = 200000;

/** `verify_diagram` over the session's model and graph. Reads nothing else and writes nothing. */
function verifyDiagramTool(args, context) {
  const sent = COMMAND_ARGUMENTS.filter((name) => Object.hasOwn(args, name));
  if (sent.length) {
    return unavailable(`verify_diagram: ${sent.join(', ')} not accepted. verify_diagram never runs a command, and a command `
      + 'sent over MCP is not one the user typed.');
  }
  const unknown = Object.keys(args).filter((name) => !VERIFY_ARGUMENTS.has(name));
  if (unknown.length) {
    return unavailable(`verify_diagram: unknown argument(s) ${unknown.map((name) => JSON.stringify(name)).join(', ')}; it takes mermaid, markdown, depth and mapping.`);
  }
  if (!context.graph) {
    return unavailable('verify_diagram: this session has no evidence graph, and arrows are judged against its facts and '
      + 'gaps. Start the server beside a scan that has an evidence-graph.json.');
  }
  if (typeof args.mermaid !== 'string' || args.mermaid.length === 0 || args.mermaid.length > MAX_MERMAID) {
    return unavailable(`verify_diagram: \`mermaid\` must be a non-empty string of at most ${MAX_MERMAID} characters.`);
  }
  if (args.markdown !== undefined && typeof args.markdown !== 'boolean') {
    return unavailable('verify_diagram: `markdown` is true or false.');
  }
  if (args.depth !== undefined && !(Number.isInteger(args.depth) && args.depth >= 1 && args.depth <= MAX_HOPS)) {
    return unavailable(`verify_diagram: \`depth\` is a whole number from 1 to ${MAX_HOPS}.`);
  }
  try {
    const mapping = args.mapping === undefined ? null
      : readMapping({ schemaVersion: 1, boxes: args.mapping }, { model: context.model, path: 'mapping' });
    const report = verifyDiagram({
      text: args.mermaid,
      source: 'diagram',
      markdown: args.markdown === true,
      model: context.model,
      facts: context.graph.facts ?? [],
      gaps: context.graph.gaps ?? [],
      files: Array.isArray(context.files) ? context.files : null,
      revision: revisionOfGraph(context.graph),
      depth: args.depth ?? DEFAULT_DEPTH,
      mapping,
      mappingPath: mapping ? 'mapping' : null,
      acknowledgements: context.acknowledgedGaps ?? [],
    });
    return {
      content: [
        { type: 'text', text: renderVerifyText(report) },
        { type: 'text', text: inertJson(report) },
      ],
      isError: false,
    };
  } catch (error) {
    if (error instanceof VerifyError) return unavailable(error.message);
    throw error;
  }
}

const RECEIPT_ARGUMENTS = new Set(['staged', 'range', 'claims', 'format', 'top', 'testPatterns']);

/**
 * `receipt` over the repository the host stands in, through
 * `context.receiptFor`; structural only. Everything an agent sends is checked
 * here, before the host is called: a command is refused, never passed on.
 */
function receiptTool(args, context) {
  if (typeof context.receiptFor !== 'function') {
    return unavailable('receipt: this session has no access to the repository. Start the server from inside the '
      + 'repository the model was built from.');
  }
  const sent = COMMAND_ARGUMENTS.filter((name) => Object.hasOwn(args, name));
  if (sent.length) {
    return unavailable(`receipt: ${sent.join(', ')} not accepted. ${RECEIPT_NO_COMMANDS} A command sent over MCP is not one the user typed.`);
  }
  const unknown = Object.keys(args).filter((name) => !RECEIPT_ARGUMENTS.has(name));
  if (unknown.length) {
    return unavailable(`receipt: unknown argument(s) ${unknown.map((name) => JSON.stringify(name)).join(', ')}; it takes `
      + `${[...RECEIPT_ARGUMENTS].join(', ')}.`);
  }
  if (args.staged !== undefined && typeof args.staged !== 'boolean') return unavailable('receipt: `staged` is true or false.');
  if (args.range !== undefined && (typeof args.range !== 'string' || !args.range || args.range.length > MAX_GLOB_LENGTH)) {
    return unavailable(`receipt: \`range\` is base..head, a string of at most ${MAX_GLOB_LENGTH} characters.`);
  }
  if (args.staged === true && args.range !== undefined) {
    return unavailable('receipt: `staged` reads the index against HEAD and `range` reads history; give one, not both.');
  }
  if (args.claims !== undefined && (!Array.isArray(args.claims) || args.claims.length > MAX_CLAIMS)) {
    return unavailable(`receipt: \`claims\` must be an array of at most ${MAX_CLAIMS} claims.`);
  }
  if (args.format !== undefined && args.format !== 'text' && args.format !== 'markdown') {
    return unavailable('receipt: `format` is text or markdown.');
  }
  if (args.testPatterns !== undefined && (!Array.isArray(args.testPatterns) || !args.testPatterns.every((glob) => typeof glob === 'string'))) {
    return unavailable('receipt: `testPatterns` is an array of glob strings.');
  }
  const long = longGlob('receipt', args.testPatterns ?? []);
  if (long) return long;
  const top = Number.isInteger(Number(args.top)) && Number(args.top) > 0 ? Number(args.top) : 40;
  return Promise.resolve(context.receiptFor(definedOnly({
    staged: args.staged === true ? true : undefined,
    range: args.range,
    claims: args.claims,
    testPatterns: args.testPatterns,
    // Bounded as change_impact is: a range over years of history would otherwise hold the session.
    maxFiles: MCP_MAX_IMPACT_FILES,
  }))).then(({ receipt, warnings }) => {
    const body = args.format === 'markdown' ? renderReceiptMarkdown(receipt)
      : [...(warnings ?? []).map((warning) => `warning: ${warning}`), renderReceiptText(receipt, { top })].join('\n');
    return withPageValue({
      content: [
        { type: 'text', text: `${body}\n${RECEIPT_NO_COMMANDS}` },
        { type: 'text', text: inertJson(receipt) },
      ],
      isError: false,
    }, { receipt, warnings: warnings ?? [] });
  });
}

/**
 * `autorun` over the repository the host stands in, through
 * `context.autorunFor`. It reads files and asks git who wrote each line; no
 * command an agent sends is accepted, and nothing is run.
 */
function autorunTool(args, context) {
  const sent = COMMAND_ARGUMENTS.filter((name) => Object.hasOwn(args, name));
  if (sent.length) {
    return unavailable(`autorun: ${sent.join(', ')} not accepted. autorun never runs a command. A command sent over MCP is not one the user typed.`);
  }
  if (typeof context.autorunFor !== 'function') {
    return unavailable('autorun: this session has no access to the repository. Start the server from inside the '
      + 'repository the model was built from.');
  }
  const unknown = Object.keys(args).filter((name) => name !== 'format');
  if (unknown.length) return unavailable(`autorun: unknown argument(s) ${unknown.map((name) => JSON.stringify(name)).join(', ')}; it takes format.`);
  if (args.format !== undefined && args.format !== 'text' && args.format !== 'markdown') {
    return unavailable('autorun: `format` is text or markdown.');
  }
  return Promise.resolve(context.autorunFor()).then(({ report, warnings }) => withPageValue({
    content: [
      { type: 'text', text: args.format === 'markdown'
        ? [renderAutorunMarkdown(report), ...(warnings ?? []).map((warning) => `> warning: ${markdownText(warning)}`)].join('\n')
        : [...(warnings ?? []).map((warning) => `warning: ${warning}`), renderAutorunText(report)].join('\n') },
      // The report as JSON, with invisible characters as \uXXXX escapes: it parses to the same value.
      { type: 'text', text: inertJson(report) },
    ],
    isError: false,
  }, { report, warnings: warnings ?? [] }));
}

const GATE_ARGUMENTS = new Set(['directory', 'staged', 'range', 'body', 'policy', 'registry']);
/** A path relative to where the server stands, never leaving it: no absolute path, no drive, no .. segment. */
const insidePath = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && !/^([/\\]|[A-Za-z]:)/.test(value) && !value.split(/[/\\]/).includes('..') && !value.includes('\u0000');

/**
 * `gate` over the repository the host stands in, through `context.gateFor`.
 * Everything an agent sends is checked here, before the host is called; the
 * registry, the only network access, is refused unless the user started the
 * server with --allow-network (`context.allowNetwork`).
 */
function gateTool(args, context) {
  const sent = COMMAND_ARGUMENTS.filter((name) => Object.hasOwn(args, name));
  if (sent.length) {
    return unavailable(`gate: ${sent.join(', ')} not accepted. gate never runs a command. A command sent over MCP is not one the user typed.`);
  }
  if (typeof context.gateFor !== 'function') {
    return unavailable('gate: this session has no access to the repository. Start the server from inside the '
      + 'repository the model was built from.');
  }
  const unknown = Object.keys(args).filter((name) => !GATE_ARGUMENTS.has(name));
  if (unknown.length) {
    return unavailable(`gate: unknown argument(s) ${unknown.map((name) => inert(name)).join(', ')}; it takes ${[...GATE_ARGUMENTS].join(', ')}.`);
  }
  if (args.directory !== undefined && !insidePath(args.directory)) {
    return unavailable('gate: `directory` is relative to where the server was started, with no .. segment.');
  }
  if (args.policy !== undefined && !insidePath(args.policy)) {
    return unavailable('gate: `policy` is a file relative to `directory`, with no .. segment.');
  }
  if (args.staged !== undefined && typeof args.staged !== 'boolean') return unavailable('gate: `staged` is true or false.');
  if (args.range !== undefined && (typeof args.range !== 'string' || !args.range || args.range.length > MAX_GLOB_LENGTH)) {
    return unavailable(`gate: \`range\` is base..head, a string of at most ${MAX_GLOB_LENGTH} characters.`);
  }
  if (args.staged === true && args.range !== undefined) {
    return unavailable('gate: `staged` reads the index against HEAD and `range` reads history; give one, not both.');
  }
  if (args.body !== undefined && typeof args.body !== 'string') return unavailable('gate: `body` is the pull-request text, a string.');
  if (args.registry !== undefined && typeof args.registry !== 'boolean') return unavailable('gate: `registry` is true or false.');
  if (args.registry === true && context.allowNetwork !== true) {
    return unavailable('gate: `registry` reads npm and PyPI, and this server was not started with --allow-network, so it '
      + 'reaches no network. Ask the user to start it with `mirofy mcp --allow-network`, or leave `registry` out.');
  }
  return Promise.resolve(context.gateFor(definedOnly({
    directory: args.directory,
    staged: args.staged === true ? true : undefined,
    range: args.range,
    body: args.body,
    policy: args.policy,
    registry: args.registry === true ? true : undefined,
  }))).then(({ gate, warnings }) => ({
    content: [
      { type: 'text', text: [...(warnings ?? []).map((warning) => `note: ${inert(warning)}`), gateText(gate)].join('\n') },
      // The verdict as JSON, invisible characters and C1 controls as \uXXXX escapes: it parses to the same verdict.
      { type: 'text', text: gateJson(gate) },
    ],
    isError: false,
  }));
}

/**
 * `scent_smell` over the repository the host stands in, through
 * `context.scentFor`. It reads the store and, for the spread, the scan; it
 * never writes, backfills or runs anything.
 */
function scentSmellTool(args, context) {
  const sent = COMMAND_ARGUMENTS.filter((name) => Object.hasOwn(args, name));
  if (sent.length) {
    return unavailable(`scent_smell: ${sent.join(', ')} not accepted. scent_smell never runs a command. A command sent over MCP is not one the user typed.`);
  }
  if (typeof context.scentFor !== 'function') {
    return unavailable('scent_smell: this session has no access to the repository. Start the server from inside the '
      + 'repository the model was built from.');
  }
  const unknown = Object.keys(args).filter((name) => name !== 'paths' && name !== 'spread');
  if (unknown.length) return unavailable(`scent_smell: unknown argument(s) ${unknown.map((name) => inert(name)).join(', ')}; it takes paths and spread.`);
  const { paths, spread } = args;
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50
    || paths.some((p) => typeof p !== 'string' || p.length < 1 || p.length > 1024)) {
    return unavailable('scent_smell: `paths` is 1 to 50 non-empty strings of at most 1024 characters.');
  }
  if (spread !== undefined && typeof spread !== 'boolean') return unavailable('scent_smell: `spread` is true or false.');
  const outside = paths.some((p) => /^([/\\]|[A-Za-z]:)/.test(p) || p.split(/[/\\]/).includes('..'));
  if (outside) return unavailable('scent_smell: paths are relative to the repository top, with no .. segment.');
  return Promise.resolve().then(() => context.scentFor(paths, { spread: spread !== false })).then((result) => ({
    content: [
      { type: 'text', text: scentText(result, { limit: 8 }) },
      // scentJsonText is the only safe serialisation: invisible characters leave as \uXXXX escapes.
      { type: 'text', text: scentJsonText(result) },
    ],
    isError: false,
    // The raw message can hold an absolute path, so none of it is passed on.
  }), () => unavailable("scent_smell: could not read this repository's marks."));
}

/**
 * Run one tool and return MCP content.
 *
 * The nine query verbs share one shape and one formatter; `assert`,
 * `timeline`, `hotspots` and `change_impact` answer different questions and
 * carry their own. `hotspots` and `change_impact` return a promise;
 * everything else answers synchronously.
 */
export function callTool(name, args, context) {
  if (name === 'assert') return assertTool(args, context);
  if (name === 'timeline') return timelineTool(args, context);
  if (name === 'hotspots') return hotspotsTool(args, context);
  if (name === 'change_impact') return changeImpactTool(args, context);
  if (name === 'lanes') return lanesTool(args, context);
  if (name === 'lanes_plan') return lanesPlanTool(args, context);
  if (name === 'check_claims') return checkClaimsTool(args, context);
  if (name === 'receipt') return receiptTool(args, context);
  if (name === 'autorun') return autorunTool(args, context);
  if (name === 'gate') return gateTool(args, context);
  if (name === 'scent_smell') return scentSmellTool(args, context);
  if (name === 'verify_diagram') return verifyDiagramTool(args, context);
  return toolContent(runTool(name, args, context));
}

/** Map a tool call onto the query engine. */
function runTool(name, args, context) {
  const verbArgs = {
    callers: () => [String(args.id ?? '')],
    dependencies: () => [String(args.id ?? '')],
    downstream: () => [String(args.id ?? '')],
    impact: () => [String(args.id ?? '')],
    upstream: () => [String(args.id ?? '')],
    path: () => [String(args.from ?? ''), String(args.to ?? '')],
    find: () => [String(args.term ?? '')],
    orphans: () => [],
    gaps: () => [],
    summary: () => [],
  }[name];
  if (!verbArgs) throw new TypeError(`unknown tool ${JSON.stringify(name)}`);
  if (!VERBS.includes(name)) throw new TypeError(`tool ${name} has no matching query verb`);

  return explain({
    model: context.model,
    graph: context.graph,
    verb: name,
    args: verbArgs(),
    depth: Number.isFinite(Number(args.depth)) ? Number(args.depth) : 3,
  });
}

/** A copy of a UI tool that names the viewer; any other tool as it is. `TOOLS` is never changed. */
function withViewer(tool) {
  return UI_TOOLS.includes(tool.name) ? { ...tool, _meta: { ui: { resourceUri: VIEWER_URI } } } : tool;
}

/**
 * A UI tool's answer with its page in `_meta`, for a client that can show one.
 * The content is never changed except to say a page was too large to attach;
 * no page (no `pageFor`, null, a throw, a refusal) leaves the answer as it was.
 */
function attachPage(name, answer, context) {
  if (!UI_TOOLS.includes(name) || typeof context.pageFor !== 'function' || !answer || answer.isError
    || answer[PAGE_VALUE] === undefined) return answer;
  return Promise.resolve()
    .then(() => context.pageFor(name, answer[PAGE_VALUE]))
    .then((page) => {
      if (typeof page !== 'string') return answer;
      const bytes = Buffer.byteLength(page, 'utf8');
      if (bytes > PAGE_LIMIT_BYTES) {
        return {
          ...answer,
          content: [...answer.content, { type: 'text', text: `The page was ${bytes} bytes, over the 4 MB an app view takes; `
            + 'run the command with --format html to write it.' }],
        };
      }
      return { ...answer, _meta: { ...answer._meta, [PAGE_META_KEY]: page } };
    }, () => answer);
}

/**
 * Handle one JSON-RPC message.
 *
 * `rules`, `acknowledgedGaps` and `commitsFor` are what the two non-query
 * tools need, and they arrive on the context rather than being read here: the
 * host supplies them, so this stays a pure function of (message, context) and
 * the tests drive it without a filesystem or a repository.
 *
 * A request naming 2026-07-28 in `params._meta` gets that revision's result
 * shape; any other is answered as a 2024-11-05 one. `session` is a plain
 * object the host keeps for the life of the process, where `initialize` notes
 * what the client can show.
 *
 * @param {any} message
 * @param {{model: object, graph: object|null, serverInfo?: object,
 *          rules?: Array<object>|null, acknowledgedGaps?: Array<object>,
 *          commitsFor?: (path: string) => Array<object>,
 *          hotspotsFor?: (options: {since: string, maxCommits: number}) => Promise<object>|object,
 *          impactFor?: (options: {files?: string[], base?: string, head?: string, depth: number|null,
 *            maxFiles: number}) => Promise<object>|object,
 *          lanesFor?: (options: {refs?: string[], scopes?: Array<{name: string, globs: string[]}>, base?: string,
 *            testPatterns?: string[]}) => Promise<{report: object, warnings: string[]}>,
 *          receiptFor?: (options: {staged?: boolean, range?: string, claims?: unknown[], testPatterns?: string[],
 *            maxFiles: number}) => Promise<{receipt: object, warnings: string[]}>,
 *          autorunFor?: () => Promise<{report: object, warnings: string[]}>,
 *          gateFor?: (options: {directory?: string, staged?: boolean, range?: string, body?: string, policy?: string,
 *            registry?: boolean}) => Promise<{gate: object, warnings: string[]}>,
 *          allowNetwork?: boolean,
 *          scentFor?: (paths: string[], options: {spread: boolean}) => Promise<object>,
 *          pageFor?: (tool: 'lanes'|'lanes_plan'|'receipt'|'autorun',
 *            value: {report?: object, receipt?: object, warnings?: string[]}) => Promise<string|null>|string|null,
 *          files?: string[]|null, session?: {ui?: boolean}}} context
 * @returns {object|null|Promise<object>} the response, null for a notification, or a
 *   promise of the response for a tool that answers asynchronously (`hotspots`)
 */
export function handleMessage(message, context) {
  if (!message || message.jsonrpc !== JSONRPC || typeof message.method !== 'string') {
    return failure(message?.id ?? null, ERRORS.INVALID_REQUEST, 'Expected a JSON-RPC 2.0 request with a method.');
  }

  // Notifications carry no id and must draw no response. Replying to one is a
  // protocol violation that clients report as a stray message.
  const isNotification = message.id === undefined || message.id === null;

  const era = requestEra(message);
  if (era.era === 'invalid') {
    return isNotification ? null : failure(message.id, era.code, era.message, era.data);
  }
  const modern = era.era === 'modern';
  if (modern && isNotification) return null;

  const serverInfo = context.serverInfo ?? { name: 'mirofy', version: '0.1.0' };
  const reply = (value, options) => result(message.id, modern ? decorate(value, serverInfo, options) : value);
  // Whether this client can show a page: said on each modern request, or once in a legacy `initialize`.
  const ui = modern ? supportsUi(era.capabilities) : context.session?.ui === true;

  switch (message.method) {
    case 'initialize':
      // Only a 2024-11-05 handshake is remembered: a 2026-07-28 client says what it can show on every request.
      if (context.session && !modern) context.session.ui = supportsUi(message.params?.capabilities);
      return reply({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false }, resources: {} },
        serverInfo,
      });

    case 'server/discover':
      if (!modern) {
        if (isNotification) return null;
        return failure(message.id, ERRORS.INVALID_PARAMS,
          'server/discover needs io.modelcontextprotocol/protocolVersion and clientCapabilities in params._meta.');
      }
      return reply({
        supportedVersions: [MODERN_VERSION],
        capabilities: {
          tools: { listChanged: false },
          resources: {},
          extensions: { [UI_EXTENSION]: { mimeTypes: [APP_MIME] } },
        },
        instructions: INSTRUCTIONS,
      }, { cacheable: true });

    case 'notifications/initialized':
    case 'initialized':
      return null;

    case 'tools/list':
      // The viewer is named only when this client can show it and this host can draw the page;
      // the list then varies by client, so no shared cache may keep it.
      return reply({ tools: ui && typeof context.pageFor === 'function' ? TOOLS.map(withViewer) : TOOLS },
        { cacheable: true, cacheScope: 'private' });

    case 'tools/call': {
      const { name, arguments: args = {} } = message.params ?? {};
      if (!name) return failure(message.id, ERRORS.INVALID_PARAMS, 'tools/call needs a tool name.');
      const asContent = (error) => reply({
        content: [{ type: 'text', text: String(error.message ?? error) }],
        isError: true,
      });
      try {
        const answer = /** @type {any} */ (callTool(name, args, context));
        // An asynchronous tool answers with a promise of the same response,
        // and its failure is tool content exactly like a synchronous one's.
        if (answer && typeof answer.then === 'function') {
          return answer.then((value) => (ui ? attachPage(name, value, context) : value))
            .then((value) => reply(value), asContent);
        }
        return reply(answer);
      } catch (error) {
        // A bad component id is the caller's mistake, not a server fault, and
        // it comes back as tool content rather than a protocol error: the
        // agent needs to read the message and correct itself, and a JSON-RPC
        // error is not shown to the model in most clients.
        return asContent(error);
      }
    }

    case 'resources/list':
      if (isNotification) return null;
      return reply({ resources: [VIEWER_RESOURCE] }, { cacheable: true });

    case 'resources/read': {
      if (isNotification) return null;
      const uri = message.params?.uri;
      if (uri !== VIEWER_URI) {
        // An empty `contents` would read as "this resource is empty"; the
        // caller asked for something that is not here, and is told so.
        const named = uri === undefined ? ': resources/read needs params.uri'
          : typeof uri === 'string' ? ` ${JSON.stringify(uri)}` : ': params.uri must be a string';
        return failure(message.id, ERRORS.INVALID_PARAMS, `Unknown resource${named}.`);
      }
      return reply({
        contents: [{ uri, mimeType: APP_MIME, text: viewerHtml(), _meta: { ui: { prefersBorder: true } } }],
      }, { cacheable: true });
    }

    case 'ping':
      return reply({});

    default:
      if (isNotification) return null;
      return failure(message.id, ERRORS.METHOD_NOT_FOUND, `Unknown method ${JSON.stringify(message.method)}.`);
  }
}

/**
 * Parse one line and handle it, converting a parse failure into a protocol error.
 *
 * @param {string} line
 * @param {object} context
 * @returns {object|null}
 */
export function handleLine(line, context) {
  const text = line.trim();
  if (text === '') return null;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return failure(null, ERRORS.PARSE, 'Message was not valid JSON.');
  }
  return handleMessage(message, context);
}
