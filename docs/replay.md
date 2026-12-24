# Replay: what Lanes flags beyond a same-file check

- Run: 2026-12-24T05:34:32.155Z
- Window: pull requests merged in the last 6 months
- Repositories: h3js/h3, honojs/hono, pmndrs/zustand

## Counts

| Repository | Not on the default branch | Pairs attempted | Pairs replayed | Skipped | Errors | Same-file flags | Lanes flags | Lanes flags with no same-file flag | Unproven | Reworked | Reworked, same-file flagged | Reworked, Lanes flagged | Reworked, only Lanes flagged | Reworked, same-file flagged, Lanes unproven |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| h3js/h3 | 3 | 160 | 10 | 150 | 0 | 1 | 9 | 8 | 1 | 3 | 0 | 3 | 3 | 0 |
| honojs/hono | 73 | 40 | 40 | 0 | 0 | 3 | 15 | 12 | 25 | 3 | 3 | 3 | 0 | 0 |
| pmndrs/zustand | 6 | 31 | 31 | 0 | 0 | 4 | 4 | 0 | 0 | 2 | 2 | 2 | 0 | 0 |
| **Total** | 82 | 231 | 81 | 150 | 0 | 8 | 28 | 20 | 26 | 8 | 5 | 8 | 3 | 0 |

Repositories that failed: 0. Ground truth B (tests): not run.

## Definitions

- **Merged pull request:** a pull request with a merge time inside the window.
- **Overlapping pair:** two merged pull requests P and Q where each was opened before the other merged. `earlier` merged first (ties by lower number).
- **Changed files:** `git diff --name-only` from the merge base to the head, in a scratch clone.
- **Same-file flag:** the two sets of changed files intersect. The later pull request is read as it stood when the earlier one merged.
- **Lanes flag:** the Lanes verdict is `conflict`, `breaks-together` or `coupled`. `unproven` is counted separately and is never a flag.
- **Rework (ground truth A):** A1 holds when the later pull request has a non-merge commit authored after the earlier one merged that touches a file the earlier one changed. A2 holds when the default branch has a non-merge commit within 7 days after the later one merged that touches a file changed by each pull request (the squash commits of the two pull requests themselves are excluded). A pair is reworked when A1 or A2 holds.
- **Ground truth B:** the tests run on the merged state. Replay does not run it: it is always reported as not run.
- **Known limit:** A1 is built from shared files. A shared file makes a pair at least `coupled`, so A1 credits both detectors whenever Lanes is not `unproven`; only A2 can separate them.
- **Known limit:** A2 dates default-branch commits by commit date, over all commits reachable from the default branch, so "within 7 days" is approximate for commits that arrived through a merge commit.
- **Known limit:** only pull requests whose base is the default branch are paired; the others are counted per repository and not replayed.
- **Known limit:** when a pull request merged the default branch into itself, its changes are counted from that merge-in onward.
- **Known limit:** For a pull request merged by rebase, only its last rebased commit is excluded from the follow-up check, so its other commits can count as follow-up rework.

## What this shows

Across 81 replayed pairs in 3 repositories, a same-file check flagged 8 and Lanes flagged 28. Lanes flagged 20 pairs that a same-file check missed; 3 of those 20 were reworked. 17 of those 20 were not reworked. 8 pairs were reworked. The same-file check flagged 5 of those 8; Lanes flagged 8 of those 8. 0 reworked pairs were flagged by the same-file check while Lanes left them unproven. 26 pairs were unproven and are not counted as flags. 231 pairs were attempted; 150 were skipped and 0 ended in an error. Ground truth B (running the tests on the merged state) was not run.

## Reworked pairs

8 pairs were reworked, each listed with its evidence.

| Repository | Earlier pull request | Later pull request | Same file | Lanes verdict | A1 commits | A2 commits |
| --- | --- | --- | --- | --- | --- | --- |
| h3js/h3 | https://github.com/h3js/h3/pull/1626 | https://github.com/h3js/h3/pull/1725 | no | coupled | - | `6ba6005f3abd1e9202d11c8e0730e014fe82fb63` |
| h3js/h3 | https://github.com/h3js/h3/pull/1727 | https://github.com/h3js/h3/pull/1626 | no | coupled | - | `6ba6005f3abd1e9202d11c8e0730e014fe82fb63` |
| h3js/h3 | https://github.com/h3js/h3/pull/1727 | https://github.com/h3js/h3/pull/1725 | no | coupled | - | `6ba6005f3abd1e9202d11c8e0730e014fe82fb63` |
| honojs/hono | https://github.com/honojs/hono/pull/5735 | https://github.com/honojs/hono/pull/5736 | `src/router/linear-router/router.test.ts`, `src/router/linear-router/router.ts` | coupled | - | `408dd6b24538c3d4c58b25d8a1ce4347de6bc675`, `9ead0de624652381b9d2ecb2826f645b3bae3970` |
| honojs/hono | https://github.com/honojs/hono/pull/5745 | https://github.com/honojs/hono/pull/5746 | `src/hono.test.ts`, `src/router/pattern-router/router.test.ts`, `src/router/pattern-router/router.ts`, `src/router/reg-exp-router/router.test.ts` | conflict | `4978302b22e1bc8445ba1968e987b119143248f2`, `5dfe497e979a502e403bc8db872e5ea7b6f7e183`, `d4a864323c30033bf175209975f679187abd3630` | - |
| honojs/hono | https://github.com/honojs/hono/pull/5749 | https://github.com/honojs/hono/pull/5750 | `adapters/aws-lambda/src/handler.ts` | coupled | - | `dac2420fa00e7fdc586e739b9e31ad7ad0267896` |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3568 | https://github.com/pmndrs/zustand/pull/3580 | `src/middleware/devtools.ts`, `tests/devtools.test.tsx` | coupled | - | `da2706c3ed067679cde1e8fa362e678a8cdea93e` |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3592 | https://github.com/pmndrs/zustand/pull/3583 | `src/middleware/persist.ts` | coupled | `563c2fc13011ee332358f57df3f32ef35914e23c`, `7fa613ed118067fa17ca3976f6a1388256d20f59`, `a31fd7bcb9eee92b2d5ff241c350e0bd5ee841a1`, `ad405e3929590e8a8398d3f8f40bf92a974a6734`, `e625f4bb0f858440067492a3f82c32898473d455` | - |

## Skipped pairs

- h3js/h3
  - 150 x later pull request had no commits before the earlier one merged

Pairs that could be replayed are not a random sample, because a project that rebases pull requests contributes only the pairs that were not rebased.

## Hand-review sheet

Up to 30 flagged pairs (same-file or Lanes flag), sorted by repository then pair key, every k-th. 28 listed. Fill the last two columns by reading both pull requests.

| Repository | Earlier pull request | Later pull request | Replayed at (earlier / later) | Lanes verdict | Same file | Real collision? | Why |
| --- | --- | --- | --- | --- | --- | --- | --- |
| h3js/h3 | https://github.com/h3js/h3/pull/1626 | https://github.com/h3js/h3/pull/1725 | `6abae291c3887709d0eadb75277397d0118515e2` / `c3a13fdc83046a1b79e61ab1cef7fb289e585495` | coupled | no |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1726 | https://github.com/h3js/h3/pull/1626 | `b72fc70d49b3e9a74dc8be6e38ff2a26519a19ff` / `6abae291c3887709d0eadb75277397d0118515e2` | coupled | no |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1726 | https://github.com/h3js/h3/pull/1725 | `b72fc70d49b3e9a74dc8be6e38ff2a26519a19ff` / `c3a13fdc83046a1b79e61ab1cef7fb289e585495` | coupled | `test/utils.test.ts` |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1726 | https://github.com/h3js/h3/pull/1727 | `b72fc70d49b3e9a74dc8be6e38ff2a26519a19ff` / `44edd285509466a34fcb32c05e59dbae7c4c6ede` | coupled | no |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1727 | https://github.com/h3js/h3/pull/1626 | `44edd285509466a34fcb32c05e59dbae7c4c6ede` / `6abae291c3887709d0eadb75277397d0118515e2` | coupled | no |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1727 | https://github.com/h3js/h3/pull/1725 | `44edd285509466a34fcb32c05e59dbae7c4c6ede` / `c3a13fdc83046a1b79e61ab1cef7fb289e585495` | coupled | no |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1738 | https://github.com/h3js/h3/pull/1740 | `bd843532474868c07dc4386dca98d742227d6769` / `9e93af186d9702c94a3235da52f98b352a68934d` | coupled | no |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1739 | https://github.com/h3js/h3/pull/1738 | `47be2d38100cc97d74ee0f2e1807d4ae054491bb` / `bd843532474868c07dc4386dca98d742227d6769` | coupled | no |  |  |
| h3js/h3 | https://github.com/h3js/h3/pull/1739 | https://github.com/h3js/h3/pull/1740 | `47be2d38100cc97d74ee0f2e1807d4ae054491bb` / `9e93af186d9702c94a3235da52f98b352a68934d` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5409 | https://github.com/honojs/hono/pull/5639 | `89b7f1feda3a992ca848623a3d32b00b0283aacd` / `ae45ad5726e0d4d3f83108e5165aec7a22319eaf` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5645 | https://github.com/honojs/hono/pull/5639 | `943c7737714eff93454871c9d682fb5859fc3861` / `ae45ad5726e0d4d3f83108e5165aec7a22319eaf` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5656 | https://github.com/honojs/hono/pull/5660 | `6b0abc89551a3596d8343765c001018a74ce07c1` / `d497292d4d08bdfa4098fc52a44e10e7f518b5b6` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5658 | https://github.com/honojs/hono/pull/5656 | `28ec19e6369fd10d8b1fe7687c277f75541570b7` / `6b0abc89551a3596d8343765c001018a74ce07c1` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5675 | https://github.com/honojs/hono/pull/5676 | `3a3b476c0d53a8e43b2f8c8ccba63f3689c9edf3` / `3fb063b11681401406cb58944af32bcc17db66aa` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5675 | https://github.com/honojs/hono/pull/5677 | `3a3b476c0d53a8e43b2f8c8ccba63f3689c9edf3` / `a7b79694ca792d696c963a16584039ec62c6e157` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5675 | https://github.com/honojs/hono/pull/5678 | `3a3b476c0d53a8e43b2f8c8ccba63f3689c9edf3` / `ba12919842c91ff255896f107e56fbed8927fbe0` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5675 | https://github.com/honojs/hono/pull/5679 | `3a3b476c0d53a8e43b2f8c8ccba63f3689c9edf3` / `7cde3d3667a149f12c534efe1476d5f48ea591f4` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5676 | https://github.com/honojs/hono/pull/5677 | `3fb063b11681401406cb58944af32bcc17db66aa` / `a7b79694ca792d696c963a16584039ec62c6e157` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5677 | https://github.com/honojs/hono/pull/5678 | `a7b79694ca792d696c963a16584039ec62c6e157` / `ba12919842c91ff255896f107e56fbed8927fbe0` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5677 | https://github.com/honojs/hono/pull/5679 | `a7b79694ca792d696c963a16584039ec62c6e157` / `7cde3d3667a149f12c534efe1476d5f48ea591f4` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5678 | https://github.com/honojs/hono/pull/5679 | `ba12919842c91ff255896f107e56fbed8927fbe0` / `7cde3d3667a149f12c534efe1476d5f48ea591f4` | coupled | no |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5735 | https://github.com/honojs/hono/pull/5736 | `642f098a1f996cb6ac1119b16c6a734a144ca0f0` / `b71629377bd788e12aaa0a392e80e619aa42f506` | coupled | `src/router/linear-router/router.test.ts`, `src/router/linear-router/router.ts` |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5745 | https://github.com/honojs/hono/pull/5746 | `81214d2f53bd069177ec4b1f6e1d364a1711808f` / `cac25558776c85fe5d47432f0c009d0878792730` | conflict | `src/hono.test.ts`, `src/router/pattern-router/router.test.ts`, `src/router/pattern-router/router.ts`, `src/router/reg-exp-router/router.test.ts` |  |  |
| honojs/hono | https://github.com/honojs/hono/pull/5749 | https://github.com/honojs/hono/pull/5750 | `48bb009eafcd52576593acd12e1a61472c98dfdc` / `b3e80ef6dbc14e50ba6a29670e8c7eb29ac6342d` | coupled | `adapters/aws-lambda/src/handler.ts` |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3568 | https://github.com/pmndrs/zustand/pull/3580 | `34b4c426d2a9b4df8cef369938d59f2156bbdd94` / `5b3ae418540608060d06582151da9ef1ea515ff0` | coupled | `src/middleware/devtools.ts`, `tests/devtools.test.tsx` |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3568 | https://github.com/pmndrs/zustand/pull/3592 | `34b4c426d2a9b4df8cef369938d59f2156bbdd94` / `d14523f83e9d3277b167279e40e339b899cdeaa7` | coupled | `tests/devtools.test.tsx` |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3580 | https://github.com/pmndrs/zustand/pull/3592 | `5b3ae418540608060d06582151da9ef1ea515ff0` / `d14523f83e9d3277b167279e40e339b899cdeaa7` | coupled | `tests/devtools.test.tsx` |  |  |
| pmndrs/zustand | https://github.com/pmndrs/zustand/pull/3592 | https://github.com/pmndrs/zustand/pull/3583 | `d14523f83e9d3277b167279e40e339b899cdeaa7` / `8fb5d8ef0e74b128c22cf64d0a5e69a17e1d6dfc` | coupled | `src/middleware/persist.ts` |  |  |
