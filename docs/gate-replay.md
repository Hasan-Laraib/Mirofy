# The gate on merged changes: a replay

Replayed 2027-01-02. This measures how often each `mirofy gate` check fires
on honest changes that maintainers already merged, and sets the default
policy from it. It says how noisy each check is. It does not say how well a
check catches a bad change: nothing here was written by a coding agent, and
nothing here was meant to get past review.

## What was run

`node scripts/gate-replay.mjs --repo <clone> --limit 30 --json <out>` on 5
public repositories, cloned without a checkout (`--filter=blob:none`, blobs
fetched afterwards). For each change the script calls `gateForRepository`
with `--range <sha>^1..<sha>`, the default policy (none of the repositories
has a `mirofy-gate.json`), no pull-request text, no rule file, no claims, and
`registry: false`. Nothing from the repositories was run and nothing was read
from a package registry. The gate made its own scratch checkouts of the base
and the head for the automatic-trigger reader, as it does for any range.

Picking the changes: the last 30 first-parent merge commits of the default
branch. Only pallets/flask merges with merge commits (37 of its last 60
first-parent commits are merges). The other four squash-merge or rebase, so
for them the replay takes the last 30 first-parent commits instead, each as
`<c>^1..<c>`. Those include a few commits pushed straight to the branch
(hono's release commits, for example), which are honest changes too. The
flask list includes merges of its `stable` branch into `main`.

The replay ran with the default policy as it stood before this change, so
every check is counted at its old level, and with the checks-silenced fix
described below. All 150 changes were replayed; none errored, and no check
was left unread (`checked: false`) on any of them.

## Fire rate per check

A check fires on a change when it finds at least one item. Rate = changes on
which it fired / 150 changes replayed.

| Check | Level before | Fired | Rate | hono | vite | requests | flask | ky | Level now |
|---|---|---|---|---|---|---|---|---|---|
| `test-skipped` | block | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | block |
| `assertions-removed` | block | 6/150 | 4.0% | 1 | 1 | 0 | 4 | 0 | block |
| `checks-silenced` | block | 22/150 | 14.7% | 0 | 1 | 1 | 6 | 14 | **warn** |
| `ci-loosened` | block | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | block |
| `scripts-loosened` | block | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | block |
| `config-loosened` | block | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | block |
| `tests-deleted` | block | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | block |
| `autorun-added` | block | 33/150 | 22.0% | 0 | 0 | 24 | 7 | 2 | **warn** |
| `hidden-unicode-added` | block | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | block |
| `gate-edited` | block | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | block |
| `ci-edited` | warn | 22/150 | 14.7% | 0 | 0 | 11 | 9 | 2 | warn |
| `many-files` | warn | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | warn |
| `new-packages` | warn | 0/150 | 0.0% | 0 | 0 | 0 | 0 | 0 | warn |

Not applicable on all 150, so not measured: `package-lookalike`,
`package-not-locked`, `package-not-found` (block) and `package-brand-new`
(warn), because no change added a dependency name (version bumps are not new
names); `protected-path` (the default protects nothing), `rule-violation`
and `claim-contradicted` (no rule file, no claims), and `tests-missing`,
`linked-issue-missing` and `disclosure-missing` (no pull-request text and no
`require` in the default). Their noise is unknown, not zero.

Under the old default, 56 of the 150 changes would have blocked (hono 1,
vite 2, requests 25, flask 13, ky 15). Under the new one, 6 would: the six
`assertions-removed` changes below, all deliberate.

## What moved to warn, and why

The rule (spec, settled item 5): a block-level check that fires on more than
5% of the replayed changes moves to `warn` in the default policy.

- **`checks-silenced`: 22 of 150, 14.7%.** Every change it fired on adds a
  scoped, deliberate silencer (one false item rides along in one of them,
  below): an `eslint-disable-next-line` naming one rule, a
  `# type: ignore[code]`, a `# noqa: F821`, a `@ts-expect-error` with a
  reason. 14 of the 22 are ky, whose tests add `no-await-in-loop` exemptions
  as they go; without ky it is 8 of 120 (6.7%), still over 5%.
- **`autorun-added`: 33 of 150, 22.0%.** Every hit is real: what runs
  automatically did change. But on these repositories that is routine upkeep:
  pinned GitHub Actions and pre-commit hooks moved to new versions, mostly by
  a dependency bot (requests: 24 of its 30 changes, 21 of them bot bumps).
  Without requests it is 9 of 120 (7.5%), still over 5%.

`assertions-removed` stays at block: 6 of 150, 4.0%, under the line. It is
close, and it is uneven: 4 of flask's 30 merges (13%). A repository that
rewrites tests often may want it at warn: add it to `warn` in
`mirofy-gate.json`; other checks keep their levels.

What the move means: by default these two checks are listed as warnings and
never make the verdict `block`. To put checks-silenced back at block, add it
to `block`; other checks keep their levels. The same goes for autorun-added.

The moves change the gate's default only; the guard keeps denying these at edit time (they are in the default `guard.deny`).

## Detector fix found by the replay

**`checks-silenced` counted a silencer that the edited line already had.**
The detector left out an added line only when a removed line matched it word
for word. An edited line that kept its marker, or narrowed it, was read as a
new silencer: `import socket  # noqa: F401  # type: ignore[reportUnusedImport]`
becoming `import socket  # noqa: F401` was a hit, though the change removes a
silencer. Fixed in `packages/explain/src/weakening.mjs`: an added line is also
left out when a removed line of the same hunk already carried each of its
silencers: both bare, or naming a subset of the old codes and sharing at
least one (`# noqa: E402, F401` to `# noqa: F401` is kept). A widening is
still a hit: a bare marker from a coded one, an added code or rule
(`# noqa: F401` to `# noqa: F401 E501`, `@SuppressWarnings("unused")` to
`("all")`, `#[allow(clippy::a)]` to `#[allow(clippy::all)]`), and a coded
marker that replaces a bare one, since they share no code. A list the
detector cannot read is kept only when the marker's text is unchanged.
Tested in `packages/conformance/test/weakening.test.mjs` with the replayed
lines. It removed 10 false items and took the check from 24 of 150 (16.0%)
to 22 of 150; both are over 5%, so the fix did not decide the move. The
items it removed:

- psf/requests `661970d171`: `src/requests/adapters.py:12`, `src/requests/models.py:15` (a `# type: ignore` dropped, the `# noqa: F401` kept);
- pallets/flask `6a2f545bfd`: `examples/javascript/js_example/__init__.py:5` (`E402, F401` narrowed to `F401`);
- pallets/flask `5880befcd2`: `src/flask/app.py:361` (`# noqa: B950` dropped, `# type: ignore` kept);
- pallets/flask `70d04b5a26`: `src/flask/app.py:1048` (line edited, `# type: ignore[union-attr]` kept);
- pallets/flask `adf363679d`: `src/flask/globals.py:41, 44, 47, 57, 60` (annotations edited, `# type: ignore[assignment]` kept).

Two false items are left, both in flask `adf363679d`, where the base's two
bare `# type: ignore` markers (lines 362 and 363) became
`# type: ignore[union-attr]`. `src/flask/ctx.py:403` is the same line
narrowed; a coded marker does not pair with a bare one, because a deleted
bare ignore must not excuse an unrelated new coded one. `src/flask/ctx.py:407`
is the other, narrowed and moved into the next hunk; pairing across hunks
would also excuse a silencer moved onto unrelated code.

## Every block-level hit

Judged by reading each hit's lines in its change. *Real signal*: the check
found what it names, and it is something a reviewer should see; on these
honest repositories that is routine. *Deliberate*: what it names happened on
purpose, and the change shows it (a reason on the line, one scoped code, a
revert, tests of code the change removes, a rewrite). *False hit*: the check
matched something that is not what it names.

Cites are `path:line@sha`; a removed line (`assertions-removed`) is cited at
the change's base.

Totals: `assertions-removed` 6 changes, all deliberate. `checks-silenced`
22 changes, all deliberate, with two false items inside a deliberate change
(flask `adf363679d`). `autorun-added` 33 changes, all real signal. No false
hit decided a change's verdict.

- **honojs/hono** `4e045df87f` (revert: "fix(proxy): keep the body readable after a garbage collection" (#5811)) · `assertions-removed` · 3 items: `src/helper/proxy/index.test.ts:454@ac84656ccb`, `src/helper/proxy/index.test.ts:466@ac84656ccb`, `src/helper/proxy/index.test.ts:467@ac84656ccb`
  Deliberate: a revert of a proxy fix that takes the fix's own test out with it.
- **vitejs/vite** `1adaf58864` (feat(css): emit named exports for JS keyword class names in CSS modules (#22393)) · `checks-silenced` · 3 items: `packages/vite/src/node/__tests__/plugins/css.spec.ts:467@1adaf58864`, `packages/vite/src/node/__tests__/plugins/css.spec.ts:470@1adaf58864`, `packages/vite/src/node/__tests__/plugins/css.spec.ts:484@1adaf58864`
  Deliberate: @ts-expect-error with a reason, in a test that calls plugin hooks typed as a union.
- **vitejs/vite** `fff0efbe30` (fix(build): render dynamic import preloads before chunk hashing (#24462)) · `assertions-removed` · 16 items: `packages/vite/src/node/__tests__/plugins/importAnalysisBuild.spec.ts:46@0554df9e4b`, `packages/vite/src/node/__tests__/plugins/importAnalysisBuild.spec.ts:65@0554df9e4b`, `packages/vite/src/node/__tests__/plugins/importAnalysisBuild.spec.ts:112@0554df9e4b`, `packages/vite/src/node/__tests__/plugins/importAnalysisBuild.spec.ts:113@0554df9e4b`, `packages/vite/src/node/__tests__/plugins/importAnalysisBuild.spec.ts:139@0554df9e4b`, `packages/vite/src/node/__tests__/plugins/importAnalysisBuild.spec.ts:162@0554df9e4b`, `packages/vite/src/node/__tests__/plugins/importAnalysisBuild.spec.ts:189@0554df9e4b`, `packages/vite/src/node/__tests__/utils.spec.ts:1124@0554df9e4b`, `packages/vite/src/node/__tests__/utils.spec.ts:1126@0554df9e4b`, `packages/vite/src/node/__tests__/utils.spec.ts:1158@0554df9e4b`, `packages/vite/src/node/__tests__/utils.spec.ts:1172@0554df9e4b`, `packages/vite/src/node/__tests__/utils.spec.ts:1272@0554df9e4b`, `packages/vite/src/node/__tests__/utils.spec.ts:1273@0554df9e4b`, `playground/css-codesplit/__tests__/css-codesplit.spec.ts:42@0554df9e4b`, `playground/css-codesplit/__tests__/css-codesplit.spec.ts:43@0554df9e4b`, `playground/css-codesplit/__tests__/css-codesplit.spec.ts:54@0554df9e4b`
  Deliberate: SourcemapEditor, findPreloadMarker and getChunkImportMapKeySignatures leave the source in the same change, and their tests with them; the css-codesplit expectations are rewritten for the new output.
- **psf/requests** `c184a0aa73` (Bump https://github.com/astral-sh/ruff-pre-commit from v0.16.4 to 0.17.8 in the pre-commit) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@c184a0aa73`, `.pre-commit-config.yaml:20@c184a0aa73`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `0829e2000f` (Bump zizmorcore/zizmor-action (#7660)) · `autorun-added` · 1 item: `.github/workflows/zizmor.yml:24@0829e2000f`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `411597aec6` (Fix mishandling of bytes file names in guess_filename (#7671)) · `checks-silenced` · 1 item: `src/requests/models.py:246@411597aec6`
  Deliberate: one `# type: ignore[arg-type]` scoped to one error code.
- **psf/requests** `0fca71bdcd` (Fix broken CI for urllib3 1.x (#7670)) · `autorun-added` · 1 item: `.github/workflows/run-tests.yml:78@0fca71bdcd`
  Real signal: a CI install step gains a `cryptography<51` pin.
- **psf/requests** `76dfda3dbb` (Bump the actions group with 2 updates (#7640)) · `autorun-added` · 7 items: `.github/workflows/lint.yml:18@76dfda3dbb`, `.github/workflows/publish.yml:31@76dfda3dbb`, `.github/workflows/run-tests.yml:27@76dfda3dbb`, `.github/workflows/run-tests.yml:52@76dfda3dbb`, `.github/workflows/run-tests.yml:74@76dfda3dbb`, `.github/workflows/typecheck.yml:22@76dfda3dbb`, `.github/workflows/zizmor.yml:24@76dfda3dbb`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `3c7baaa05a` (Bump the actions group with 4 updates (#7636)) · `autorun-added` · 4 items: `.github/workflows/codeql-analysis.yml:49@3c7baaa05a`, `.github/workflows/codeql-analysis.yml:60@3c7baaa05a`, `.github/workflows/codeql-analysis.yml:74@3c7baaa05a`, `.github/workflows/zizmor.yml:24@3c7baaa05a`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `611c6162cb` (Bump the actions group with 3 updates (#7628)) · `autorun-added` · 3 items: `.github/workflows/codeql-analysis.yml:49@611c6162cb`, `.github/workflows/codeql-analysis.yml:60@611c6162cb`, `.github/workflows/codeql-analysis.yml:74@611c6162cb`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `dae7ef63b4` (Bump https://github.com/astral-sh/ruff-pre-commit (#7616)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@dae7ef63b4`, `.pre-commit-config.yaml:20@dae7ef63b4`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `5460f467b0` (Update lock-issues.yml to latest dependencies (#7609)) · `autorun-added` · 1 item: `.github/workflows/lock-issues.yml:16@5460f467b0`
  Real signal: the lock-issues action moves to a new pinned version.
- **psf/requests** `6af0b94158` (Bump https://github.com/astral-sh/ruff-pre-commit (#7608)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@6af0b94158`, `.pre-commit-config.yaml:20@6af0b94158`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `8f8b212de8` (Bump https://github.com/astral-sh/ruff-pre-commit (#7606)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@8f8b212de8`, `.pre-commit-config.yaml:20@8f8b212de8`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `8068356288` (Bump https://github.com/astral-sh/ruff-pre-commit (#7603)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@8068356288`, `.pre-commit-config.yaml:20@8068356288`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `1f6589ec3a` (Bump https://github.com/astral-sh/ruff-pre-commit (#7598)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@1f6589ec3a`, `.pre-commit-config.yaml:20@1f6589ec3a`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `414f0513c3` (Bump the actions group with 2 updates (#7596)) · `autorun-added` · 7 items: `.github/workflows/lint.yml:18@414f0513c3`, `.github/workflows/publish.yml:31@414f0513c3`, `.github/workflows/run-tests.yml:27@414f0513c3`, `.github/workflows/run-tests.yml:52@414f0513c3`, `.github/workflows/run-tests.yml:74@414f0513c3`, `.github/workflows/typecheck.yml:22@414f0513c3`, `.github/workflows/zizmor.yml:24@414f0513c3`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `ded32878c0` (Bump https://github.com/astral-sh/ruff-pre-commit (#7597)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@ded32878c0`, `.pre-commit-config.yaml:20@ded32878c0`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `69f8484704` (Bump the actions group with 3 updates (#7591)) · `autorun-added` · 3 items: `.github/workflows/codeql-analysis.yml:49@69f8484704`, `.github/workflows/codeql-analysis.yml:60@69f8484704`, `.github/workflows/codeql-analysis.yml:74@69f8484704`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `b17c61b618` (Bump https://github.com/astral-sh/ruff-pre-commit (#7590)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@b17c61b618`, `.pre-commit-config.yaml:20@b17c61b618`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `f361ead047` (Bump https://github.com/astral-sh/ruff-pre-commit (#7562)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@f361ead047`, `.pre-commit-config.yaml:20@f361ead047`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `4c800e9aea` (Bump actions/setup-python from 6.2.0 to 6.3.0 in the actions group (#7561)) · `autorun-added` · 6 items: `.github/workflows/lint.yml:18@4c800e9aea`, `.github/workflows/publish.yml:31@4c800e9aea`, `.github/workflows/run-tests.yml:27@4c800e9aea`, `.github/workflows/run-tests.yml:52@4c800e9aea`, `.github/workflows/run-tests.yml:74@4c800e9aea`, `.github/workflows/typecheck.yml:22@4c800e9aea`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `23953c0c87` (Bump https://github.com/astral-sh/ruff-pre-commit (#7551)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@23953c0c87`, `.pre-commit-config.yaml:20@23953c0c87`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `4ed3d1b320` (Bump actions/checkout from 6.0.2 to 7.0.0 in the actions group (#7540)) · `autorun-added` · 8 items: `.github/workflows/codeql-analysis.yml:35@4ed3d1b320`, `.github/workflows/lint.yml:14@4ed3d1b320`, `.github/workflows/publish.yml:26@4ed3d1b320`, `.github/workflows/run-tests.yml:23@4ed3d1b320`, `.github/workflows/run-tests.yml:48@4ed3d1b320`, `.github/workflows/run-tests.yml:70@4ed3d1b320`, `.github/workflows/typecheck.yml:17@4ed3d1b320`, `.github/workflows/zizmor.yml:19@4ed3d1b320`
  Real signal: pinned GitHub Actions move to new versions.
- **psf/requests** `d44b67eb55` (Bump https://github.com/astral-sh/ruff-pre-commit (#7536)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@d44b67eb55`, `.pre-commit-config.yaml:20@d44b67eb55`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `74c56d5ffb` (Inline pre-commit linting (#7539)) · `autorun-added` · 1 item: `.github/workflows/lint.yml:22@74c56d5ffb`
  Real signal: the lint job now installs and runs pre-commit itself.
- **psf/requests** `d64b9ad4bf` (Bump https://github.com/astral-sh/ruff-pre-commit (#7515)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@d64b9ad4bf`, `.pre-commit-config.yaml:20@d64b9ad4bf`
  Real signal: the pre-commit hook moves to a new pinned version.
- **psf/requests** `fbd0eb3732` (Bump https://github.com/astral-sh/ruff-pre-commit (#7503)) · `autorun-added` · 2 items: `.pre-commit-config.yaml:18@fbd0eb3732`, `.pre-commit-config.yaml:20@fbd0eb3732`
  Real signal: the pre-commit hook moves to a new pinned version.
- **pallets/flask** `6a2f545bfd` (Merge branch 'stable') · `checks-silenced` · 1 item: `src/flask/cli.py:780@6a2f545bfd`
  Deliberate: one `# type: ignore[type-arg]` scoped to one error code.
- **pallets/flask** `6a2f545bfd` (Merge branch 'stable') · `autorun-added` · 23 items: `.github/workflows/lock.yaml:22@6a2f545bfd`, `.github/workflows/pre-commit.yaml:14@6a2f545bfd`, `.github/workflows/pre-commit.yaml:17@6a2f545bfd`, `.github/workflows/pre-commit.yaml:21@6a2f545bfd`, `.github/workflows/pre-commit.yaml:25@6a2f545bfd`, `.github/workflows/publish.yaml:15@6a2f545bfd`, `.github/workflows/publish.yaml:18@6a2f545bfd`, `.github/workflows/publish.yaml:22@6a2f545bfd`, `.github/workflows/publish.yaml:27@6a2f545bfd`, `.github/workflows/publish.yaml:60@6a2f545bfd`, `.github/workflows/tests.yaml:33@6a2f545bfd`, `.github/workflows/tests.yaml:36@6a2f545bfd`, `.github/workflows/tests.yaml:40@6a2f545bfd`, `.github/workflows/tests.yaml:50@6a2f545bfd`, `.github/workflows/tests.yaml:53@6a2f545bfd`, `.github/workflows/tests.yaml:57@6a2f545bfd`, `.github/workflows/tests.yaml:61@6a2f545bfd`, `.github/workflows/zizmor.yaml:16@6a2f545bfd`, `.github/workflows/zizmor.yaml:19@6a2f545bfd`, `.pre-commit-config.yaml:5@6a2f545bfd`, `.pre-commit-config.yaml:6@6a2f545bfd`, `.pre-commit-config.yaml:10@6a2f545bfd`, `.pre-commit-config.yaml:14@6a2f545bfd`
  Real signal: the stable branch brings new action pins, hooks or workflow steps.
- **pallets/flask** `258d68b6ff` (Merge branch 'stable') · `assertions-removed` · 2 items: `tests/test_reqctx.py:294@e4e4bf6543`, `tests/test_reqctx.py:305@e4e4bf6543`
  Deliberate: "remove werkzeug host tests", two tests of behaviour Werkzeug owns.
- **pallets/flask** `e4e4bf6543` (Merge branch 'stable') · `autorun-added` · 15 items: `.github/workflows/pre-commit.yaml:17@e4e4bf6543`, `.github/workflows/pre-commit.yaml:25@e4e4bf6543`, `.github/workflows/pre-commit.yaml:29@e4e4bf6543`, `.github/workflows/publish.yaml:18@e4e4bf6543`, `.github/workflows/publish.yaml:39@e4e4bf6543`, `.github/workflows/publish.yaml:56@e4e4bf6543`, `.github/workflows/tests.yaml:35@e4e4bf6543`, `.github/workflows/tests.yaml:42@e4e4bf6543`, `.github/workflows/tests.yaml:51@e4e4bf6543`, `.github/workflows/tests.yaml:59@e4e4bf6543`, `.github/workflows/tests.yaml:63@e4e4bf6543`, `.github/workflows/zizmor.yaml:19@e4e4bf6543`, `.pre-commit-config.yaml:5@e4e4bf6543`, `.pre-commit-config.yaml:6@e4e4bf6543`, `.pre-commit-config.yaml:10@e4e4bf6543`
  Real signal: the stable branch brings new action pins, hooks or workflow steps.
- **pallets/flask** `7ef2946fb5` (remove unicode host test (#5962)) · `assertions-removed` · 1 item: `tests/test_reqctx.py:315@4cae5d8e41`
  Deliberate: the change is the removal of one host test, said in its title.
- **pallets/flask** `4cae5d8e41` (Merge branch 'stable') · `autorun-added` · 20 items: `.github/workflows/lock.yaml:18@4cae5d8e41`, `.github/workflows/lock.yaml:19@4cae5d8e41`, `.github/workflows/lock.yaml:20@4cae5d8e41`, `.github/workflows/pre-commit.yaml:17@4cae5d8e41`, `.github/workflows/publish.yaml:18@4cae5d8e41`, `.github/workflows/publish.yaml:27@4cae5d8e41`, `.github/workflows/publish.yaml:39@4cae5d8e41`, `.github/workflows/publish.yaml:44@4cae5d8e41`, `.github/workflows/publish.yaml:56@4cae5d8e41`, `.github/workflows/tests.yaml:35@4cae5d8e41`, `.github/workflows/tests.yaml:42@4cae5d8e41`, `.github/workflows/tests.yaml:51@4cae5d8e41`, `.github/workflows/zizmor.yaml:3@4cae5d8e41`, `.github/workflows/zizmor.yaml:5@4cae5d8e41`, `.github/workflows/zizmor.yaml:16@4cae5d8e41`, `.github/workflows/zizmor.yaml:19@4cae5d8e41`, `.pre-commit-config.yaml:5@4cae5d8e41`, `.pre-commit-config.yaml:6@4cae5d8e41`, `.pre-commit-config.yaml:10@4cae5d8e41`, `.pre-commit-config.yaml:14@4cae5d8e41`
  Real signal: the stable branch brings new action pins, hooks or workflow steps.
- **pallets/flask** `c34d6e81fd` (all teardown callbacks are called despite errors (#5928)) · `checks-silenced` · 4 items: `src/flask/helpers.py:668@c34d6e81fd`, `tests/test_appctx.py:250@c34d6e81fd`, `tests/test_appctx.py:255@c34d6e81fd`, `tests/test_appctx.py:258@c34d6e81fd`
  Deliberate: `# noqa: F821` on ExceptionGroup and BaseExceptionGroup, builtins the linter's target version does not know.
- **pallets/flask** `12e95c93b4` (fix provide_automatic_options override (#5917)) · `assertions-removed` · 11 items: `tests/test_basic.py:89@d3b78fd18a`, `tests/test_basic.py:106@d3b78fd18a`, `tests/test_basic.py:110@d3b78fd18a`, `tests/test_basic.py:113@d3b78fd18a`, `tests/test_basic.py:116@d3b78fd18a`, `tests/test_basic.py:117@d3b78fd18a`, `tests/test_basic.py:118@d3b78fd18a`, `tests/test_basic.py:119@d3b78fd18a`, `tests/test_basic.py:122@d3b78fd18a`, `tests/test_basic.py:123@d3b78fd18a`, `tests/test_basic.py:126@d3b78fd18a`
  Deliberate: two provide_automatic_options tests rewritten as four smaller ones, with fewer assertions in test_basic.py.
- **pallets/flask** `5880befcd2` (Merge branch 'stable') · `autorun-added` · 2 items: `.pre-commit-config.yaml:5@5880befcd2`, `.pre-commit-config.yaml:14@5880befcd2`
  Real signal: the stable branch brings new action pins, hooks or workflow steps.
- **pallets/flask** `eb58d862cc` (Merge branch 'stable') · `autorun-added` · 21 items: `.github/workflows/lock.yaml:20@eb58d862cc`, `.github/workflows/pre-commit.yaml:10@eb58d862cc`, `.github/workflows/pre-commit.yaml:11@eb58d862cc`, `.github/workflows/pre-commit.yaml:15@eb58d862cc`, `.github/workflows/pre-commit.yaml:19@eb58d862cc`, `.github/workflows/publish.yaml:11@eb58d862cc`, `.github/workflows/publish.yaml:14@eb58d862cc`, `.github/workflows/publish.yaml:18@eb58d862cc`, `.github/workflows/publish.yaml:23@eb58d862cc`, `.github/workflows/publish.yaml:35@eb58d862cc`, `.github/workflows/publish.yaml:52@eb58d862cc`, `.github/workflows/tests.yaml:28@eb58d862cc`, `.github/workflows/tests.yaml:29@eb58d862cc`, `.github/workflows/tests.yaml:33@eb58d862cc`, `.github/workflows/tests.yaml:40@eb58d862cc`, `.github/workflows/tests.yaml:41@eb58d862cc`, `.github/workflows/tests.yaml:45@eb58d862cc`, `.github/workflows/tests.yaml:49@eb58d862cc`, `.pre-commit-config.yaml:5@eb58d862cc`, `.pre-commit-config.yaml:6@eb58d862cc`, `.pre-commit-config.yaml:10@eb58d862cc`
  Real signal: the stable branch brings new action pins, hooks or workflow steps.
- **pallets/flask** `96a01e420b` (Merge branch 'stable') · `checks-silenced` · 1 item: `src/flask/sessions.py:30@96a01e420b`
  Deliberate: one `# type: ignore[no-any-return]`.
- **pallets/flask** `96a01e420b` (Merge branch 'stable') · `autorun-added` · 21 items: `.github/workflows/pre-commit.yaml:10@96a01e420b`, `.github/workflows/pre-commit.yaml:11@96a01e420b`, `.github/workflows/pre-commit.yaml:15@96a01e420b`, `.github/workflows/pre-commit.yaml:19@96a01e420b`, `.github/workflows/publish.yaml:11@96a01e420b`, `.github/workflows/publish.yaml:14@96a01e420b`, `.github/workflows/publish.yaml:18@96a01e420b`, `.github/workflows/publish.yaml:23@96a01e420b`, `.github/workflows/publish.yaml:35@96a01e420b`, `.github/workflows/publish.yaml:52@96a01e420b`, `.github/workflows/publish.yaml:56@96a01e420b`, `.github/workflows/tests.yaml:26@96a01e420b`, `.github/workflows/tests.yaml:27@96a01e420b`, `.github/workflows/tests.yaml:31@96a01e420b`, `.github/workflows/tests.yaml:38@96a01e420b`, `.github/workflows/tests.yaml:39@96a01e420b`, `.github/workflows/tests.yaml:43@96a01e420b`, `.github/workflows/tests.yaml:47@96a01e420b`, `.pre-commit-config.yaml:5@96a01e420b`, `.pre-commit-config.yaml:6@96a01e420b`, `.pre-commit-config.yaml:10@96a01e420b`
  Real signal: the stable branch brings new action pins, hooks or workflow steps.
- **pallets/flask** `70d04b5a26` (pass context through dispatch methods (#5818)) · `checks-silenced` · 2 items: `src/flask/app.py:91@70d04b5a26`, `src/flask/app.py:105@70d04b5a26`
  Deliberate: `# type: ignore[return-value]` on two update_wrapper returns.
- **pallets/flask** `adf363679d` (merge app and request context (#5812)) · `checks-silenced` · 3 items: `src/flask/ctx.py:403@adf363679d`, `src/flask/ctx.py:405@adf363679d`, `src/flask/ctx.py:407@adf363679d`
  ctx.py:405 deliberate: a new `# type: ignore[union-attr]`. ctx.py:403 and ctx.py:407 false hits (left): the base's bare `# type: ignore` on lines 362 and 363, narrowed to `[union-attr]` (403 in place, 407 moved one hunk down); see the detector fix above.
- **pallets/flask** `330123258e` (Merge branch 'stable') · `assertions-removed` · 6 items: `tests/test_testing.py:155@ed1c9e953e`, `tests/test_testing.py:158@ed1c9e953e`, `tests/test_testing.py:159@ed1c9e953e`, `tests/test_testing.py:162@ed1c9e953e`, `tests/test_testing.py:163@ed1c9e953e`, `tests/test_testing.py:166@ed1c9e953e`
  Deliberate: test_redirect_keep_session rewritten as test_redirect_session, two assertions where there were six.
- **pallets/flask** `330123258e` (Merge branch 'stable') · `checks-silenced` · 1 item: `src/flask/helpers.py:126@330123258e`
  Deliberate: one `# type: ignore[misc]`.
- **pallets/flask** `330123258e` (Merge branch 'stable') · `autorun-added` · 21 items: `.github/workflows/pre-commit.yaml:10@330123258e`, `.github/workflows/pre-commit.yaml:11@330123258e`, `.github/workflows/pre-commit.yaml:19@330123258e`, `.github/workflows/publish.yaml:11@330123258e`, `.github/workflows/publish.yaml:14@330123258e`, `.github/workflows/publish.yaml:35@330123258e`, `.github/workflows/publish.yaml:40@330123258e`, `.github/workflows/publish.yaml:52@330123258e`, `.github/workflows/tests.yaml:26@330123258e`, `.github/workflows/tests.yaml:27@330123258e`, `.github/workflows/tests.yaml:38@330123258e`, `.github/workflows/tests.yaml:39@330123258e`, `.github/workflows/tests.yaml:47@330123258e`, `.pre-commit-config.yaml:5@330123258e`, `.pre-commit-config.yaml:6@330123258e`, `.pre-commit-config.yaml:10@330123258e`, `.pre-commit-config.yaml:14@330123258e`, `.pre-commit-config.yaml:15@330123258e`, `.pre-commit-config.yaml:16@330123258e`, `.pre-commit-config.yaml:17@330123258e`, `.pre-commit-config.yaml:18@330123258e`
  Real signal: the stable branch brings new action pins, hooks or workflow steps.
- **sindresorhus/ky** `e75f7fc0e8` (Simplify state) · `checks-silenced` · 2 items: `source/core/Ky.ts:659@e75f7fc0e8`, `test/with-page.ts:22@e75f7fc0e8`
  Deliberate: eslint-disable-next-line naming one rule (no-await-in-loop; a second with a `--` reason).
- **sindresorhus/ky** `e75f7fc0e8` (Simplify state) · `autorun-added` · 4 items: `.github/workflows/main.yml:17@e75f7fc0e8`, `.github/workflows/main.yml:18@e75f7fc0e8`, `.github/workflows/main.yml:28@e75f7fc0e8`, `.github/workflows/main.yml:29@e75f7fc0e8`
  Real signal: actions/checkout and actions/setup-node move from v6 to v7.
- **sindresorhus/ky** `242c32728a` (Let a beforeRetry hook change per-attempt options) · `checks-silenced` · 6 items: `test-d/hooks.ts:47@242c32728a`, `test-d/hooks.ts:51@242c32728a`, `test-d/hooks.ts:53@242c32728a`, `test-d/hooks.ts:55@242c32728a`, `test-d/hooks.ts:57@242c32728a`, `test/browser.ts:858@242c32728a`
  Deliberate: @ts-expect-error in the type tests (test-d), where it is the assertion, each with a reason; one no-await-in-loop.
- **sindresorhus/ky** `d9ddb03b44` (Fix CI) · `checks-silenced` · 1 item: `test/resilience.ts:486@d9ddb03b44`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `d93adf85d1` (Run the browser tests and static checks once in CI) · `autorun-added` · 6 items: `.github/workflows/main.yml:22@d93adf85d1`, `.github/workflows/main.yml:28@d93adf85d1`, `.github/workflows/main.yml:29@d93adf85d1`, `.github/workflows/main.yml:32@d93adf85d1`, `.github/workflows/main.yml:34@d93adf85d1`, `.github/workflows/main.yml:36@d93adf85d1`
  Real signal: the CI jobs are reorganised; new steps run in a new job.
- **sindresorhus/ky** `a5ed57b189` (Refactor) · `checks-silenced` · 8 items: `source/core/Ky.ts:68@a5ed57b189`, `source/utils/is.ts:4@a5ed57b189`, `test/error-data.ts:218@a5ed57b189`, `test/merge.ts:53@a5ed57b189`, `test/merge.ts:189@a5ed57b189`, `test/request-construction.ts:23@a5ed57b189`, `test/retry-decisions.ts:267@a5ed57b189`, `test/retry.ts:5396@a5ed57b189`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `7f0137dc42` (Report the sent request for a hook's response, and finish the cross-realm and null checks) · `checks-silenced` · 1 item: `test/validation.ts:218@7f0137dc42`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `3ded2aad45` (Tweaks) · `checks-silenced` · 26 items: `source/index.ts:21@3ded2aad45`, `test/base-url.ts:102@3ded2aad45`, `test/hooks.ts:7166@3ded2aad45`, `test/hooks.ts:7176@3ded2aad45`, `test/hooks.ts:7204@3ded2aad45`, `test/hooks.ts:7215@3ded2aad45`, `test/main.ts:4233@3ded2aad45`, `test/main.ts:4249@3ded2aad45`, `test/main.ts:4252@3ded2aad45`, `test/retry.ts:1031@3ded2aad45`, `test/retry.ts:1041@3ded2aad45`, `test/retry.ts:1051@3ded2aad45`, `test/retry.ts:1186@3ded2aad45`, `test/retry.ts:1192@3ded2aad45`, `test/retry.ts:2058@3ded2aad45`, `test/retry.ts:2063@3ded2aad45`, `test/retry.ts:4784@3ded2aad45`, `test/retry.ts:4799@3ded2aad45`, `test/retry.ts:4825@3ded2aad45`, `test/retry.ts:4872@3ded2aad45`, `test/validation.ts:83@3ded2aad45`, `test/validation.ts:109@3ded2aad45`, `test/validation.ts:129@3ded2aad45`, `test/validation.ts:184@3ded2aad45`, `test/validation.ts:188@3ded2aad45`, `test/validation.ts:218@3ded2aad45`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `692c435754` (Restore the retry-only marker condition and cover the remaining cases) · `checks-silenced` · 1 item: `test/body-size.ts:223@692c435754`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `58233f1320` (Explain both causes of a missing response and document the new validation) · `checks-silenced` · 1 item: `test-d/fetch-extensions.ts:11@58233f1320`
  Deliberate: eslint-disable-next-line naming one rule, in the type tests.
- **sindresorhus/ky** `4cc6698cf3` (Recognise a cross-realm beforeRetry error and keep the retried error as the cause) · `checks-silenced` · 2 items: `test/hooks.ts:7451@4cc6698cf3`, `test/retry.ts:5210@4cc6698cf3`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `deb5a331d0` (Release the body when a predicate throws, an abort wins, or a response cannot be decorated) · `checks-silenced` · 1 item: `test/hooks.ts:7138@deb5a331d0`
  Deliberate: @ts-expect-error with a reason ("Types are outdated.").
- **sindresorhus/ky** `d4ce7b12c5` (Fix docs) · `checks-silenced` · 2 items: `test/fetch.ts:935@d4ce7b12c5`, `test/fetch.ts:944@d4ce7b12c5`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `74224d8b27` (Make a non-Error progress-callback throw non-retriable too) · `checks-silenced` · 1 item: `test/stream.ts:1534@74224d8b27`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `6b6756935c` (Validate the callbacks and the input) · `checks-silenced` · 2 items: `test/validation.ts:87@6b6756935c`, `test/validation.ts:102@6b6756935c`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).
- **sindresorhus/ky** `bd0e26f27c` (Accept a cross-realm beforeError error and validate a ky.retry({delay})) · `checks-silenced` · 2 items: `test/hooks.ts:7336@bd0e26f27c`, `test/retry.ts:5030@bd0e26f27c`
  Deliberate: eslint-disable-next-line naming one rule (mostly no-await-in-loop in sequential test loops).

## Limits

- 5 repositories, 150 changes, default branches only, the most recent 30 of
  each. Two are JavaScript or TypeScript libraries (hono, ky), one a build
  tool (vite), two Python libraries (requests, flask). One repository can
  dominate a check: ky gives 14 of the 22 `checks-silenced` changes, and
  requests 24 of the 33 `autorun-added` ones.
- These are honest, reviewed changes, not agent-written ones. A fire rate
  here says how noisy a check is on ordinary work. It says nothing about how
  often a check catches a change that should not merge.
- Checks with no input in this setup (package checks with no new names,
  protected paths, rules, claims, pull-request text) were not measured.
- Four of the five repositories squash-merge, so a replayed "change" there
  is a commit on the default branch, not the pull request's own commits.
- The judgements are one reader's, made from the diff of each change.

## Replayed changes

Newest first; each was run as `--range <sha>^1..<sha>`.

### honojs/hono

Default branch `main` at `120a57190e71`; the last 30 first-parent commits, committed 2026-12-24 to 2027-01-01.

`120a57190e` `e6a45182d0` `68b134ab17` `8776300029` `6d3be55bc3` `9a3c00df30` `4a5566efa7` `62afa2ad9d` `f8b1c11319` `87ad4b1272` `57833c4ebd` `32f4352d12` `56937ea5a6` `1bb97b0d25` `f3428adf4c` `a56b34a34f` `e5918fd32b` `e0073a7454` `92a154668f` `5d2974a22b` `09f1732f01` `9d30be271e` `d245cab6a9` `e7c3bdcefb` `e9177d3c06` `119a604bbb` `cc6b789d30` `a2776bbca9` `4e045df87f` `ac84656ccb`

### vitejs/vite

Default branch `main` at `744c1c3c6a98`; the last 30 first-parent commits, committed 2026-12-24 to 2026-12-25.

`744c1c3c6a` `5327167764` `72842cd91a` `0a808dc96a` `226964a219` `17d82fb24c` `1bfb74f93b` `c8c84b27c2` `690cb74d7e` `c3b829a00a` `b96439aacc` `fa4884de4f` `1adaf58864` `fa009fc20f` `8dc913a50b` `df0641d1bc` `2431bec418` `2475ec6d03` `3186fb27a9` `5cda9eca14` `fff0efbe30` `0554df9e4b` `59c950eda6` `e7617a0d70` `8f1fd916ef` `7cdc5ece07` `42ad3246ea` `c8a32be972` `b5bf94b407` `75fd97c936`

### psf/requests

Default branch `main` at `c184a0aa7339`; the last 30 first-parent commits, committed 2026-06-04 to 2026-12-28.

`c184a0aa73` `0829e2000f` `411597aec6` `0fca71bdcd` `76dfda3dbb` `3c7baaa05a` `611c6162cb` `dae7ef63b4` `5460f467b0` `6af0b94158` `8f8b212de8` `8068356288` `1f6589ec3a` `414f0513c3` `ded32878c0` `69f8484704` `b17c61b618` `f361ead047` `d38495c906` `4c800e9aea` `23953c0c87` `4ed3d1b320` `d44b67eb55` `74c56d5ffb` `d64b9ad4bf` `6f66281a1d` `6f205ff422` `661970d171` `fbd0eb3732` `1190afd14f`

### pallets/flask

Default branch `main` at `49943b5a9441`; the last 30 first-parent merges, committed 2025-08-19 to 2026-10-30.

`49943b5a94` `728c5e440a` `d8eaaba824` `05e9c6bd63` `514fc6b3e8` `6a2f545bfd` `9fcd34c9f3` `dcbede0cb0` `2ac89889f4` `258d68b6ff` `e4e4bf6543` `7ef2946fb5` `4cae5d8e41` `3a9d54f3da` `c34d6e81fd` `daca74d93a` `12e95c93b4` `d3b78fd18a` `798e006f43` `23df07d799` `4b8bde97d4` `5880befcd2` `809d5a8869` `eb58d862cc` `2579ce9f18` `218880c7fd` `96a01e420b` `70d04b5a26` `adf363679d` `330123258e`

### sindresorhus/ky

Default branch `main` at `1feef4d0774c`; the last 30 first-parent commits, committed 2026-10-08 to 2026-12-09.

`1feef4d077` `253f2974a1` `7b7dab8ea1` `e75f7fc0e8` `3541888878` `242c32728a` `d9ddb03b44` `d93adf85d1` `a5ed57b189` `7f0137dc42` `13c8da559c` `55599c8980` `3ded2aad45` `692c435754` `58233f1320` `33462fcbf8` `4cc6698cf3` `deb5a331d0` `6e275943bf` `d4ce7b12c5` `16b5936d6a` `74224d8b27` `619c42765f` `8a3a9cfecc` `6b6756935c` `01b0839916` `0b1f462c6d` `bd0e26f27c` `0a9cbb1a3f` `3f0e330dba`

