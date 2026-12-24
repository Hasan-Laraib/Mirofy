# Replay: what Lanes flags beyond a same-file check

- Run: 2026-12-24T04:42:40.871Z
- Window: pull requests merged in the last 6 months
- Repositories: honojs/hono, pmndrs/zustand, unjs/h3

## Counts

| Repository | Pairs attempted | Pairs replayed | Skipped | Errors | Same-file flags | Lanes flags | Lanes flags with no same-file flag | Unproven | Reworked | Reworked, same-file flagged | Reworked, Lanes flagged | Reworked, only Lanes flagged |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| honojs/hono | 40 | 40 | 0 | 0 | 7 | 10 | 5 | 30 | 5 | 5 | 4 | 0 |
| pmndrs/zustand | 31 | 31 | 0 | 0 | 4 | 4 | 0 | 0 | 2 | 2 | 2 | 0 |
| unjs/h3 | 160 | 10 | 150 | 0 | 1 | 9 | 8 | 1 | 3 | 0 | 3 | 3 |
| **Total** | 231 | 81 | 150 | 0 | 12 | 23 | 13 | 31 | 10 | 7 | 9 | 3 |

Repositories that failed: 0. Ground truth B (tests): not run.

## Definitions

- **Merged pull request:** a pull request with a merge time inside the window.
- **Overlapping pair:** two merged pull requests P and Q where each was opened before the other merged. `earlier` merged first (ties by lower number).
- **Changed files:** `git diff --name-only` from the merge base to the head, in a scratch clone.
- **Same-file flag:** the two sets of changed files intersect. The later pull request is read as it stood when the earlier one merged.
- **Lanes flag:** the Lanes verdict is `conflict`, `breaks-together` or `coupled`. `unproven` is counted separately and is never a flag.
- **Rework (ground truth A):** A1 holds when the later pull request has a non-merge commit authored after the earlier one merged that touches a file the earlier one changed. A2 holds when the default branch has a non-merge commit within 7 days after the later one merged that touches a file changed by each pull request (the squash commits of the two pull requests themselves are excluded). A pair is reworked when A1 or A2 holds.
- **Ground truth B:** the tests run on the merged state. Replay does not run it: it is always reported as not run.
- **Known limit:** A1 is built from shared files, so it favours the same-file check, never Lanes.
- **Known limit:** when a pull request merged the default branch into itself, its changes are counted from that merge-in onward.
- **Known limit:** For a pull request merged by rebase, only its last rebased commit is excluded from the follow-up check, so its other commits can count as follow-up rework.

## What this shows

Across 81 replayed pairs in 3 repositories, a same-file check flagged 12 and Lanes flagged 23. Lanes flagged 13 pairs that a same-file check missed; 3 of those 13 were reworked. 10 pairs were reworked. The same-file check flagged 7 of those 10; Lanes flagged 9 of those 10. 31 pairs were unproven and are not counted as flags. 231 pairs were attempted; 150 were skipped and 0 ended in an error. Ground truth B (running the tests on the merged state) was not run.

## Hand-review sheet

Up to 30 flagged pairs (same-file or Lanes flag), sorted by repository then pair key, every k-th. 25 listed. Fill the last two columns by reading both pull requests.

| Repository | Earlier pull request | Later pull request | Replayed at (earlier / later) | Lanes verdict | Same file | Real collision? | Why |
| --- | --- | --- | --- | --- | --- | --- | --- |
| honojs/hono | https://github.com/honojs/hono/pull/5385 | https://github.com/honojs/hono/pull/5558 | `a85e0393994bc89cead0e4a80a421b2358e0ea79` / `cb9c97a0adcddb0e02380363aee47b713940b81c` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5393 | https://github.com/honojs/hono/pull/5558 | `2527c1e8f24ee45ec39badf6a39d6cb212969c49` / `cb9c97a0adcddb0e02380363aee47b713940b81c` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5423 | https://github.com/honojs/hono/pull/5558 | `5b849eae41b628767d86338630dceaceaef69190` / `cb9c97a0adcddb0e02380363aee47b713940b81c` | unproven | src/router/common.case.test.ts |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5558 | https://github.com/honojs/hono/pull/5686 | `c2d2bbcce8b336b2b6de6f075a5f3a08e4b3ccbc` / `a4d0d15414156e08a1cf64681baf32497c43f506` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5558 | https://github.com/honojs/hono/pull/5687 | `c2d2bbcce8b336b2b6de6f075a5f3a08e4b3ccbc` / `cbbc13ecdbe45ba5757a05f14ee68e923146f145` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5558 | https://github.com/honojs/hono/pull/5693 | `c2d2bbcce8b336b2b6de6f075a5f3a08e4b3ccbc` / `a7cab4f8f94e9e4f6b662df392ca2f9482241731` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5686 | https://github.com/honojs/hono/pull/5687 | `a4d0d15414156e08a1cf64681baf32497c43f506` / `cbbc13ecdbe45ba5757a05f14ee68e923146f145` | coupled | src/helper/factory/define-handler.test.ts, src/helper/factory/define-handler.ts |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5686 | https://github.com/honojs/hono/pull/5693 | `a4d0d15414156e08a1cf64681baf32497c43f506` / `a7cab4f8f94e9e4f6b662df392ca2f9482241731` | conflict | src/helper/factory/define-handler.test.ts, src/helper/factory/define-handler.ts |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5687 | https://github.com/honojs/hono/pull/5693 | `cbbc13ecdbe45ba5757a05f14ee68e923146f145` / `a7cab4f8f94e9e4f6b662df392ca2f9482241731` | unproven | src/helper/factory/define-handler.test.ts, src/helper/factory/define-handler.ts |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5735 | https://github.com/honojs/hono/pull/5736 | `642f098a1f996cb6ac1119b16c6a734a144ca0f0` / `b71629377bd788e12aaa0a392e80e619aa42f506` | coupled | src/router/linear-router/router.test.ts, src/router/linear-router/router.ts |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5745 | https://github.com/honojs/hono/pull/5746 | `81214d2f53bd069177ec4b1f6e1d364a1711808f` / `cac25558776c85fe5d47432f0c009d0878792730` | conflict | src/hono.test.ts, src/router/pattern-router/router.test.ts, src/router/pattern-router/router.ts, src/router/reg-exp-router/router.test.ts |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5749 | https://github.com/honojs/hono/pull/5750 | `48bb009eafcd52576593acd12e1a61472c98dfdc` / `b3e80ef6dbc14e50ba6a29670e8c7eb29ac6342d` | coupled | adapters/aws-lambda/src/handler.ts |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3568 | https://github.com/pmndrs/zustand/pull/3580 | `34b4c426d2a9b4df8cef369938d59f2156bbdd94` / `5b3ae418540608060d06582151da9ef1ea515ff0` | coupled | src/middleware/devtools.ts, tests/devtools.test.tsx |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3568 | https://github.com/pmndrs/zustand/pull/3592 | `34b4c426d2a9b4df8cef369938d59f2156bbdd94` / `d14523f83e9d3277b167279e40e339b899cdeaa7` | coupled | tests/devtools.test.tsx |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3580 | https://github.com/pmndrs/zustand/pull/3592 | `5b3ae418540608060d06582151da9ef1ea515ff0` / `d14523f83e9d3277b167279e40e339b899cdeaa7` | coupled | tests/devtools.test.tsx |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3592 | https://github.com/pmndrs/zustand/pull/3583 | `d14523f83e9d3277b167279e40e339b899cdeaa7` / `8fb5d8ef0e74b128c22cf64d0a5e69a17e1d6dfc` | coupled | src/middleware/persist.ts |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1626 | https://github.com/h3js/h3/pull/1725 | `6abae291c3887709d0eadb75277397d0118515e2` / `c3a13fdc83046a1b79e61ab1cef7fb289e585495` | coupled | no |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1726 | https://github.com/h3js/h3/pull/1626 | `b72fc70d49b3e9a74dc8be6e38ff2a26519a19ff` / `6abae291c3887709d0eadb75277397d0118515e2` | coupled | no |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1726 | https://github.com/h3js/h3/pull/1725 | `b72fc70d49b3e9a74dc8be6e38ff2a26519a19ff` / `c3a13fdc83046a1b79e61ab1cef7fb289e585495` | coupled | test/utils.test.ts |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1726 | https://github.com/h3js/h3/pull/1727 | `b72fc70d49b3e9a74dc8be6e38ff2a26519a19ff` / `44edd285509466a34fcb32c05e59dbae7c4c6ede` | coupled | no |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1727 | https://github.com/h3js/h3/pull/1626 | `44edd285509466a34fcb32c05e59dbae7c4c6ede` / `6abae291c3887709d0eadb75277397d0118515e2` | coupled | no |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1727 | https://github.com/h3js/h3/pull/1725 | `44edd285509466a34fcb32c05e59dbae7c4c6ede` / `c3a13fdc83046a1b79e61ab1cef7fb289e585495` | coupled | no |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1738 | https://github.com/h3js/h3/pull/1740 | `bd843532474868c07dc4386dca98d742227d6769` / `9e93af186d9702c94a3235da52f98b352a68934d` | coupled | no |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1739 | https://github.com/h3js/h3/pull/1738 | `47be2d38100cc97d74ee0f2e1807d4ae054491bb` / `bd843532474868c07dc4386dca98d742227d6769` | coupled | no |  |  |
| unjs/h3 | https://github.com/h3js/h3/pull/1739 | https://github.com/h3js/h3/pull/1740 | `47be2d38100cc97d74ee0f2e1807d4ae054491bb` / `9e93af186d9702c94a3235da52f98b352a68934d` | coupled | no |  |  |
