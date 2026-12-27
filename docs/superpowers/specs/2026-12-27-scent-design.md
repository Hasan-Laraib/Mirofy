# Scent: marks that fade, left on the map from what agents actually did

Status: proposed. This is the assessment and design for step 11 of `2026-12-23-mirofy-proof-design.md`. Nothing here is built yet.

## Intent

Several coding agents now work in one repository at once. Each runs in its own worktree or session and forgets everything when the session ends. Two problems follow:

- **Repeated failures.** One agent fails where another already failed, and nothing tells it.
- **Late collisions.** Two agents change parts of the code that depend on each other and find out only at merge time.

Scent makes each agent's work leave marks on Mirofy's map as a side effect. The next agent reads those marks before it edits. Every mark cites what happened (a commit, a revert, the exit code of a test run) and fades on a schedule, so old information disappears by itself.

## What the 26 December study claimed, checked again on 27 December

The study (`mirofy-reports/2026-12-26-weird-ideas-study.html`) rated Scent "empty: nothing found". That rating no longer holds. Since then, searches turned up the following:

| Project | What it records | Fades? | Written how | Attached to | Evidence |
|---|---|---|---|---|---|
| Happyarch/stigmergy (LGPL, 2 stars) | free-text memories, file and directory claims, a mailbox | claims lapse on a 15-minute TTL; memories don't fade | explicit MCP calls (31 tools); hooks enforce claims | paths | none |
| Foremerge (Apache-2.0, 414 stars, v1.0.0) | declared intents and scopes, leased advisory claims, validation runs | leases expire | explicit; the agent declares its scope | declared semantic scopes | yes: argv, exit status, fingerprint, git refs |
| A commercial agent platform's "stigmergy swarm" (documentation only) | pheromones: urgency, claim, warning, readiness | exponential decay | deposited by agents | jobs, files, regions | none |
| "Gotanda Style" article (May 2026) | signals with `half_life_days` per location | yes | written by workers, fed from Sentry and Datadog | file locations | telemetry only |

So the metaphor (marks that fade) is taken, and so is the coordination job (claims, intents, leases). Foremerge does that job better than Scent would, with a working benchmark: 68 of 72 merges broke without it and 2 of 72 with it, by its own small run.

None of these combines all four of the following:

1. Marks written automatically from hook events and git history, so the agent never has to cooperate.
2. Marks placed on the import graph, so a mark on `token.ts` reaches the files that import it.
3. Every mark cited to evidence the tool observed itself, not text an agent wrote.
4. Marks feeding Lanes' collision prediction while the work is still happening.

That combination is what is left to claim. It is narrower than the study's pitch, and the launch story has to change with it. "Everyone is building chat rooms for agents; ants don't talk" now needs care, because a project called "stigmergy" already exists.

## How powerful, and how needed: the verdict

**Build a smaller, evidence-first Scent, after steps 8 and 9.** Lead with the *alarm* mark, which is the part nobody else has. Don't present Scent as Mirofy's headline.

| Mark | Value | Unique? | Keep? |
|---|---|---|---|
| **alarm**: the same failure seen 3 times at one spot, or a change that was later reverted | High. It stops the repeat failures the evidence describes, and it works for a single agent too. | Yes. No tool above derives alarms from observed failures and reverts. | **Keep, first.** |
| **occupied**: an agent is editing this file now | Medium. It overlaps Foremerge and stigmergy claims. | Only in feeding Lanes (`lanes --from-scent`) to predict collisions through imports. | **Keep, minimal.** A short lease that only feeds Lanes. Advisory; never a lock. |
| **trail**: a test passed after an edit here | Low to medium. A "this route worked" note is weak guidance and easy to over-trust. | Partly. Foremerge records validation results. | **Later**, and only when it follows a check that passed. |
| **trace**: an agent read this file | Low, and noisy. | No. | **Drop.** |

Why it matters for Mirofy: Lanes compares branches that already exist, and Receipts proves one change after it's made. Scent covers the gap between them: work still in progress, across sessions. It turns Mirofy from a tool you run into something running agents read continuously.

Why it is not the top priority:

- It adds state that lives on the machine, and Mirofy's other evidence lives in the repository. The two must stay apart.
- Its benefit is unproven until the paired study runs.
- The parts that are cheap and certain to work (steps 8 and 9) should land first.

## Goals

- Marks appear with no effort from the agent or the user. They come from hooks and git history, never from an agent's own notes.
- Every mark cites its evidence:
  - a failure mark cites the command's program name, a hash of the command, the first line of the error and the time;
  - a revert mark cites the commit that was reverted and the commit that reverted it.
- Every mark fades. Strength is `Σ deposit × 0.5^((now − t)/half_life)`, a pure function of the marks and `--now`. Below 0.05 a mark is removed at the next tidy-up.
- Any agent that can run a hook or call MCP can read the marks.

## Non-goals

- No free-text memory, no notes, no mailbox. Those are taken, and they rot.
- No locks and no blocking by default.
- No model anywhere in the path.
- No server and no cloud. Sharing between machines comes later, through git notes, or never.

## Anti-goals (failure even if it works)

- **Secrets leaking into marks.** Never store full commands, prompts or file contents.
- **Hidden text reaching agents.** Every string that reaches an agent goes through the autorun escaping helpers (`inert`, `inertJson`), because marks are fed straight into agent context.
- **Noise.** The note shown before an edit is at most 8 lines and appears only above a strength threshold.
- **Marks treated as repository evidence.** Marks never enter the evidence graph, rules, claims or receipts.
- **Claims of benefit before the study.** No claim like "saves N tokens" or "prevents X% of collisions" anywhere until the paired study is done.

## Design

1. **Store.** An append-only `$(git rev-parse --git-common-dir)/mirofy/scent.jsonl`, shared by every worktree on the machine and never committed. Records are bounded in size and tidied by strength.
2. **Day-one alarms, with no hooks.** `mirofy scent backfill` reads git history and turns reverts (`This reverts commit …`, and `git revert` trailers) into alarms on the reverted files, already faded by their age. It reuses `git-history.mjs`. It is deterministic and testable on fixture repositories.
3. **Hooks** (`mirofy scent hook`, set up by `mirofy scent init`, which writes only the hook settings). The facts below come from the official hook reference, checked on 27 December 2026:
   - **`PostToolUseFailure`** gives `tool_name`, `tool_input` and `error`. For Bash, the first line of `error` is `Exit code N`. A failure fingerprint is the program name, the hash of the command with digits and paths normalised, and the cleaned first error line. Three matching fingerprints on the same files make an alarm.
   - **`PostToolUse`** gives `tool_name`, `tool_input` (`file_path` for Edit and Write; `command` for Bash) and `tool_response`. A Bash call that reaches this event did not fail.
     - An Edit or Write call renews the *occupied* mark for its `file_path`.
     - A test command that succeeds after edits, matched by the project's test script, leaves a *trail*. This is in phase 3.
   - **`SessionStart`** puts the strongest alarms into the agent's context through `additionalContext`.
   - **`PreToolUse`** for Edit and Write returns `additionalContext` with the marks on that file and on the files it imports. It always allows the call; it never denies.
   - **Size limit.** The hook reference may cap injected text at 10,000 characters; that limit is unconfirmed. The note stays under 8 lines whatever the limit is.
   - **Other agent tools.** Other agent command-line tools document similar hooks: a `hooks.json` with PreToolUse and PostToolUse events, BeforeTool and AfterTool events, and a `.cursor/hooks.json` file. Each one is added only after its documentation has been read in full.
4. **Reading.** `mirofy scent --why <path>` lists every mark with its evidence and current strength. The MCP tools are `scent_smell` (read-only) and `scent_mark` (a failure or revert mark backed by evidence the tool checks; no free text).
5. **The graph.** A mark on a file reaches the files that import it, at half the strength, one hop only. Imports come from the existing evidence graph.
6. **Lanes.** `lanes --from-scent` turns active *occupied* marks into planned scopes. Lanes then reports possible collisions through imports while the agents are still working.
7. **Map.** An overlay on the one-file map: red halos for alarms, amber for occupied files. It follows the theme and size-budget rules the other pages use.

## Build order (step 11 of the proof spec)

1. Store, strength formula, tidy-up and `--now`, as pure functions with tests.
2. `scent backfill` (alarms from reverts), `scent --why`, and the read-only MCP `scent_smell`. This phase is useful with no hooks at all.
3. `scent hook` and `scent init` for the first agent tool: failure alarms, occupied leases, the session-start and pre-edit notes, and secret-safe storage.
4. `lanes --from-scent`.
5. The map overlay.
6. The paired study: fixed tasks on at least 3 repositories, including trap tasks and parallel tasks, with and without Scent, same model and same budget. First check that the comparison group behaves sensibly on its own. Report the result either way, as `docs/replay.md` does. The README may claim a benefit only after this.
7. Hooks for other agent tools, as their documentation allows.

## Left to the builder

- Half-lives: 7 days for alarms, 20 minutes for occupied, renewed while the agent works. Both are starting values to tune.
- The threshold for showing a mark.
- How a test command is recognised.
- How failure fingerprints are normalised.
