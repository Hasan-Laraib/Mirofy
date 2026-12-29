// One entry per imported (H) row in analysis/future/32-PARITY-AND-FEATURE-MATRIX.md,
// as extracted mechanically into
// .superpowers/sdd/2026-08-29-p0-foundation/imported-rows.md: 55 pure-H rows,
// plus row 3.1b (added post-P0 to close the mislabelled-row-plus-coverage-gap
// residual recorded in the build ledger) -- 56 rows total.
// Row 1.10 is H->R (rebuilt in P1) and is intentionally absent from this list.
//
// `proof` names the test file (or script) that guarantees the row.
// `browser: true` means the proof runs only in the CI browser job (Task 9),
// against packages/conformance/test/viewer.browser.test.mjs. Such rows are
// never counted as passing by scripts/conformance.mjs until MIROFY_CHROME
// is set.
// `proof: null` marks a row P0 genuinely cannot prove yet; `note` says why.
// A row with no real proof is never silently listed as covered.
//
// `testTitle`: the exact node:test title (or array of titles, all of which
// must pass) of the test(s) in `proof` that assert THIS row's mechanism.
// scripts/conformance.mjs runs that suite once with --test-reporter=tap and
// requires a passing (non-skipped) `ok` line matching each named title
// before counting the row as proved -- it is not enough for the file to
// exit 0.
//
// History: fix-round-1 (Task 9) added this for the 14 browser rows after
// file-level accounting let all 14 read "proved" once MIROFY_CHROME was
// set, though only 4 had a real assertion (see viewer.browser.test.mjs's
// header comment). fix-round-2 extended it to the remaining 40 rows after
// the coordinator proved the same defect at file scale: deleting
// validation-gates.test.mjs's "showcase validation reports exactly the
// nine artifact checks" test left `npm test` and the conformance tally
// both green, because none of that file's 21 rows were individually
// falsifiable. Every row below now either names a real, individually
// verified test, is explicitly `proof: null` (UNPROVEN, with a reason), or
// -- for the one row backed by a script rather than a node:test file --
// stays file-level with that exemption spelled out in its own comment.
//
// A shared `testTitle` across two rows is legitimate when the same test
// genuinely asserts both (e.g. 1.1/4.1: one smoke test proves both "five
// typed domains" and "five typed renderers" by rendering all five). It is
// never used to paper over a row with no real, distinct coverage.
export const IMPORTED_ROWS = [
  // Phase 1 — Authoring surface
  {
    id: '1.1',
    name: 'Five typed diagram domains',
    proof: 'render-smoke.test.mjs',
    // Shared with 4.1: the one smoke test renders all five domains through
    // all five renderers in the same loop -- there is no separate test
    // that isolates "domain" from "renderer" and none is needed to prove
    // this row honestly.
    testTitle: 'all five diagram modes render from their v1-baseline fixture',
  },
  {
    id: '1.2',
    name: 'Typed IR, additionalProperties:false',
    proof: 'validation-gates.test.mjs',
    testTitle: 'the IR schema rejects any additional top-level property (1.2)',
  },
  {
    id: '1.3',
    name: 'JSON schemas + pre-generated validators',
    proof: 'validation-gates.test.mjs',
    testTitle: 'pre-generated AJV-standalone validators exist for all five types and reject drift (1.3)',
  },
  {
    id: '1.4',
    name: 'Grid placement (row/col)',
    proof: 'validation-gates.test.mjs',
    testTitle: 'layout.mode "grid" places components deterministically by row/col (1.4)',
  },
  {
    id: '1.5',
    name: 'Structural placement (lane/col/stage)',
    proof: 'validation-gates.test.mjs',
    // Two distinct diagram types share this row (workflow lane/col,
    // dataflow stage/row) and each has its own dedicated test; both must
    // pass for the row's full claim to hold.
    testTitle: [
      'workflow lane order drives vertical stacking and col drives horizontal order (1.5)',
      'dataflow stage/row drives a left-to-right, top-to-bottom grid (1.5)',
    ],
  },
  {
    id: '1.6',
    name: 'Guided views / chapters (≤5)',
    proof: 'validation-gates.test.mjs',
    testTitle: 'guided views round-trip into the rendered artifact and are capped at 5 (1.6)',
  },
  {
    id: '1.7',
    name: 'quality_profile standard/showcase',
    proof: 'validation-gates.test.mjs',
    // The first test only proves the flag is echoed back; the second
    // proves it actually changes enforcement (warning under standard,
    // error under showcase, same real violation both times). Both are
    // required -- echoing alone proves nothing about behaviour.
    testTitle: [
      'the --quality flag is echoed as the reported composition profile on a clean fixture (1.7)',
      'quality_profile actually escalates a real violation from warning to error, not just an echoed label (1.7)',
    ],
  },
  {
    id: '1.8',
    name: 'Brand marks (107, digest-pinned)',
    proof: 'validation-gates.test.mjs',
    testTitle: 'exactly 107 brand marks are catalogued and pinned to one Simple Icons version (1.8)',
  },
  {
    id: '1.9',
    name: 'Legend modes (auto/all/hidden)',
    proof: 'validation-gates.test.mjs',
    // Shared with 4.9: this one test is also the legend half of "text
    // fitting + legend".
    testTitle: 'legend mode "hidden" omits the legend; "all" includes kinds absent from the diagram (1.9, 4.9)',
  },

  // Phase 2 — Evidence
  {
    id: '2.1',
    name: 'Repository evidence (revision-pinned)',
    proof: 'validation-gates.test.mjs',
    // This proves the pinned-revision verification and the embedded
    // evidence payload the Verified Source Beacon (2.2) reads at runtime --
    // it does not touch the beacon's own on-screen affordance. See 2.2
    // below, which used to (wrongly) claim this same test covered it too:
    // the beacon is a runtime-installed SVG element (installBeacons() in
    // template.html, gated on real getBBox() layout), so it needs an
    // actual browser and has its own dedicated browser test now.
    testTitle: 'repository evidence verifies a pinned 40-char revision against a real repo and embeds it (2.1, 2.2)',
  },
  {
    id: '2.2',
    name: 'Verified Source Beacon (SRC n)',
    proof: 'viewer.browser.test.mjs',
    // Previously shared 2.1's title with a comment claiming the on-screen
    // affordance was covered by row 5.3 -- it was not: 5.3 is Focus +
    // Semantic Passport, which never touches `.source-evidence-beacon` or
    // asserts anything about it. That was an unproved affordance
    // misdescribed as proved. It now has its own real, browser-verified
    // assertion: navigates to an artifact rendered with real repository
    // evidence and checks the runtime-installed beacon's marker text
    // ("SRC 1"), its absence on a node with no sources, and the aria-label
    // update -- see viewer.browser.test.mjs's "[2.2]" test.
    browser: true,
    testTitle: '[2.2] Verified Source Beacon renders "SRC n" on a node and on a relationship with verified repository evidence, and stays off ones without it',
  },

  {
    id: '2.4',
    name: 'Evidence on relationships (all five diagram types)',
    // Evidence could be attached to architecture COMPONENTS since P0, and to
    // nothing else. A relationship -- the claim that two things are connected
    // -- could not answer "why do I believe this?" in any of the five types.
    // The `sources` shape is now a single $defs in common.schema.json,
    // referenced from six sites, so components and relationships cannot drift
    // apart into two subtly different evidence shapes.
    //
    // Proved per diagram type on purpose: support existed for exactly one of
    // the five before this task, so a single-type test would have passed
    // while four types silently had no support at all. Each test also asserts
    // the REJECTION of a source with no `path`, because evidence that is
    // silently dropped is worse than evidence never claimed.
    origin: 'N',
    phase: 'P1b',
    proof: 'evidence.test.mjs',
    testTitle: '[2.4] architecture accepts sources on its connections and rejects a malformed entry',
  },

  {
    id: '2.5',
    name: 'Six-class evidence provenance',
    // The vocabulary that says what KIND of knowledge stands behind a node or
    // a relationship: authored, source-backed, statically-derived,
    // config-derived, runtime-observed, inferred. Optional in the schema on
    // purpose -- a document that claims no class is not malformed, it
    // resolves to `authored`, which is the truthful description of a
    // hand-written document rather than a flattering one.
    //
    // The row's testTitle pins the ORDER, which is the published display
    // order for the legend and Passport and is NOT a confidence ranking:
    // `authored` leads the list while being the weakest of the six. Sorting
    // it "properly" would silently reorder the legend, so the test asserts
    // the sequence rather than the set.
    origin: 'N',
    phase: 'P1b',
    proof: 'evidence.test.mjs',
    testTitle: '[2.5] the six provenance classes are exactly these six, in the published order',
  },

  {
    id: '2.6',
    name: 'Multi-repo evidence identity',
    // A system rarely lives in one repository. With a single
    // /meta/repository every citation was implicitly "in that repo", so a
    // component whose code lives elsewhere either cited a path that does not
    // exist or went uncited. Both are worse than naming the repository.
    //
    // /meta/repositories declares several, each with its own url and
    // revision, and a source names which one it belongs to. That decides BOTH
    // the checkout it is verified against and the link it produces --
    // verifying against "a" repository rather than the right one is how a
    // path that exists in a sibling repo passes as evidence for this one, and
    // the gate was observed failing on exactly that shortcut.
    //
    // The single-repository form keeps working untouched; a migration nobody
    // asked for is a bug. Declaring both is refused rather than silently
    // preferring one, because whichever a reader assumed would be right half
    // the time.
    origin: 'N',
    phase: 'P2',
    proof: 'multi-repo-evidence.test.mjs',
    testTitle: '[2.6] evidence is verified against the right repository, not merely a repository',
  },

  {
    id: '2.3',
    name: 'Host-agnostic evidence (GitHub, GitLab, Bitbucket, Gitea, Gitee, Azure DevOps)',
    // Verification was never host-bound -- it runs `git` against a real
    // checkout, and git does not care where the remote lives. FIVE things
    // were: the slug regex, an outright rejection of anything not on
    // github.com, the blob-URL builder, the viewer's repository link, and the
    // schema's url pattern. All five now go through hosts.mjs.
    //
    // The blob URL shapes are asserted as exact strings per forge, because
    // they genuinely disagree -- GitLab omits the second "L", Bitbucket uses
    // #lines-a:b, Azure addresses files by query string. A test that only
    // checked "a URL was produced" would pass every wrong template, and a
    // wrong template is the worst failure available here: a confident,
    // clickable link to nothing.
    //
    // An unrecognised host is refused BY NAME rather than guessed at, and the
    // rejection lists the supported forges -- an author cannot guess which
    // are understood from a refusal that does not say.
    origin: 'N',
    phase: 'P1b',
    proof: 'evidence.test.mjs',
    testTitle: '[2.3] github repository URLs resolve to the right slug and blob URL',
  },

  {
    id: '2.7',
    name: 'Evidence graph store + query',
    // 31-V1-ARCHITECTURE.md's contract verbatim: "append-only per revision. A
    // fact is never edited, only superseded." Enforced structurally -- no
    // update or delete method exists, stored facts are frozen copies, and
    // supersede marks the old fact rather than touching it. The tests
    // exercise every observable mutation route and expect a dead end.
    origin: 'N',
    phase: 'P1c',
    proof: 'evidence-graph.test.mjs',
    testTitle: 'a fact appends and is queryable by subject, predicate and provenance (2.7)',
  },
  {
    id: '2.8',
    name: 'Scanner: TS/JS imports',
    // A tokenizer-level extractor, dependency-free (row 6.9). The honesty
    // line is exactly where the scanner rule draws it: literal specifier ->
    // fact with its line; computed specifier -> Gap with its line;
    // unresolvable literal -> Gap, never a fabricated path. Against this
    // repository at registration: 181 files, ~900 facts, every gap verified
    // genuine by hand.
    origin: 'N',
    phase: 'P1c',
    proof: 'scanners.test.mjs',
    testTitle: '[2.8] import scanner reports static, re-export, require and literal dynamic imports with exact lines',
  },
  {
    id: '2.18',
    name: 'Scanner: Go imports',
    // Third language. Go states its own resolution rule in the repository:
    // go.mod declares the module path, so an import beginning with it is this
    // repository's own package and resolves to the directory it names -- and
    // only because that directory holds Go files. The standard library is
    // decided the way the toolchain decides it, by whether the first path
    // segment contains a dot, rather than by a list that would go stale.
    //
    // An import inside this module naming a directory that is not there is a
    // Gap. Recording it as a third-party module would say the repository
    // depends on a published copy of itself.
    origin: 'N',
    phase: 'P1c',
    proof: 'go-scanner.test.mjs',
    testTitle: '[2.18] go imports resolve against the module path go.mod declares',
  },
  {
    id: '2.19',
    name: 'Scanner: Java imports',
    // Fourth language, and the largest single gap this tool had:
    // spring-projects/spring-boot has 81,000 stars and Mirofy drew nothing.
    //
    // The index is built from the `package` statements files DECLARE rather
    // than from directory layout. Maven convention puts com.acme.store under
    // src/main/java/com/acme/store, and convention is not always -- generated
    // sources, multi-module builds and src/test/java all break the mapping,
    // while the declaration is what the compiler reads.
    //
    // A third-party import names a package and not an artifact, so external
    // names are grouped at three segments. That is a stated convention for
    // the box, not a claim about which jar it came from.
    origin: 'N',
    phase: 'P1c',
    proof: 'java-scanner.test.mjs',
    testTitle: '[2.19] the index is built from what files DECLARE, not from directory layout',
  },
  {
    id: '2.20',
    name: 'Scanner: Rust imports',
    // Fifth language, and the largest unread group this tool ever reported:
    // 1,038 .rs files in vercel/next.js, a whole toolchain inside a
    // TypeScript project and invisible.
    //
    // A module is a file or a directory with mod.rs, and `use crate::a::b::C`
    // does not say which of a, b or C is the file. Resolution peels from the
    // right until a real file appears -- with the crate root floored out for
    // anything deeper than one name, because lib.rs always exists and would
    // otherwise answer every unresolvable import.
    //
    // Cargo names are not code names: Cargo.toml says `next-build` and the
    // code says `next_build`, so an index keyed on the manifest spelling
    // records every internal crate-to-crate edge as a third-party dependency.
    origin: 'N',
    phase: 'P1c',
    proof: 'rust-scanner.test.mjs',
    testTitle: '[2.20] crate, super and self resolve against the files that are there',
  },
  {
    id: '2.21',
    name: 'Scanner: Kotlin imports',
    // Sixth language. spring-projects/spring-boot has 437 Kotlin files, and
    // the coverage report named every one of them as unread while the Java
    // adapter read the other 8,623.
    //
    // Two things are not like Java. A Kotlin file need not be named after the
    // type it declares and may declare several, so the type index is read from
    // the declarations rather than from the file name. And an import may name
    // a top-level function, which is a lowercase tail where Java would only
    // ever have a type.
    //
    // Both JVM adapters share one declaration index, because Java and Kotlin
    // compile to one namespace and import each other freely -- an index of one
    // extension reports a real edge to the other as a missing type, which is
    // 112 of spring-boot`s gaps before they shared.
    origin: 'N',
    phase: 'P1c',
    proof: 'kotlin-scanner.test.mjs',
    testTitle: '[2.21] a type is found by its DECLARATION, not by the file name',
  },
  {
    id: '2.22',
    name: 'Scanner: C and C++ includes',
    // Seventh language, and the first whose resolution rule is not in the
    // source: where `#include "x.h"` lands is decided by -I flags. So lookup
    // is pinned to what the repository itself states -- the including file's
    // directory for the quoted form, then the include directories that
    // CMakeLists.txt and compile_commands.json name as literal paths.
    //
    // An angle-bracket header no include directory holds is system or
    // third-party by the language's own lookup rule, and is named rather than
    // drawn. A quoted include found nowhere is a Gap: the quotes say the
    // author expected a file they control. A computed `#include MACRO` is a
    // Gap, because the header is whatever the preprocessor makes of it.
    origin: 'N',
    phase: 'P1c',
    proof: 'cpp-scanner.test.mjs',
    testTitle: '[2.22] a quoted include resolves to a file that is there, or it is a Gap',
  },
  {
    id: '2.23',
    name: 'Scanner: C# usings and project references',
    // A `using` names a NAMESPACE, and any file may declare any namespace, so
    // the index is read from `namespace X.Y { }` and `namespace X.Y;` rather
    // than from directory layout, which the compiler does not read. A using
    // resolves to every file declaring what it names, one fact per file.
    //
    // A namespace this repository declares always wins. Otherwise System and
    // Microsoft are the runtime and the SDK, named as dotnet and not drawn;
    // anything else is a fetched package. A static using of a type its
    // declared namespace does not hold is a Gap, and so is a ProjectReference
    // to a .csproj that is not there.
    origin: 'N',
    phase: 'P1c',
    proof: 'csharp-scanner.test.mjs',
    testTitle: '[2.23] a using resolves to the files that DECLARE that namespace',
  },
  {
    id: '2.24',
    name: 'Scanner: PHP uses and includes',
    // PHP writes its resolution rule into the repository: composer.json maps
    // namespace prefixes to directories (PSR-4), and a `use` names a class by
    // its fully qualified name. A name under a declared prefix resolves to the
    // file the map places it at, or it is a Gap -- the prefix says this
    // repository owns it. With a map, the map alone says which namespaces are
    // ours: a declaration outside it (a committed IDE stub) is a Gap, never an
    // edge. Without one, what the files declare stands in. Anything else is a
    // dependency grouped at vendor\package; an unqualified name nothing here
    // declares is the language's own.
    //
    // `require` and `include` are edges only when the path is a literal,
    // `__DIR__ . '/x.php'` or a bare string; anything else is a computed
    // include and a Gap, because the path is decided when the program runs.
    origin: 'N',
    phase: 'P1c',
    proof: 'php-scanner.test.mjs',
    testTitle: '[2.24] a use resolves through the composer autoload map',
  },
  {
    id: '2.25',
    name: 'Scanner: Ruby requires',
    // Two lookups, and only one is in the source. `require_relative` is
    // relative to the requiring file, so it resolves or it is a Gap. `require`
    // walks $LOAD_PATH, which is run-time state, so it is resolved only against
    // the directories the repository declares: `lib`, every gemspec's literal
    // require_paths, `.rspec` -I and Rake::TestTask libs, and the conventional
    // `spec` and `test`. Found in two of them, it is a Gap naming both.
    //
    // A name on none of them is `package:gem:<top segment>`, an external
    // package; the `gem:` keeps `net` and `http` from reading as Node
    // builtins. Ruby's standard library is not split out: json and set are
    // also gems, and which loads depends on the Gemfile, so a list here would
    // be a guess. A non-literal argument is a Gap, except File.expand_path
    // against __dir__ or __FILE__, whose answer the source states. A literal
    // that never closes is a Gap too, so a misread cannot silently end a file.
    origin: 'N',
    phase: 'P1c',
    proof: 'ruby-scanner.test.mjs',
    testTitle: '[2.25] require_relative resolves against the file, require against the load path',
  },
  {
    id: '2.9',
    name: 'Scanner: workspace/package topology',
    // package.json workspaces -> contains-package and depends-on facts,
    // config-derived. One malformed manifest is a Gap naming the parse error
    // while every other package is still analysed; a workspace pattern
    // fancier than <dir>/* is a Gap rather than a half-implemented matcher
    // quietly missing packages.
    origin: 'N',
    phase: 'P1c',
    proof: 'scanners.test.mjs',
    testTitle: '[2.9] workspace scanner reports packages and their dependencies as config-derived facts',
  },
  {
    id: '2.10',
    name: 'Scanner: HTTP routes',
    // Express/Fastify registrations are statically-derived; Next.js
    // file-based routes are config-derived, because the path on disk IS the
    // route. A computed path is a Gap, never a guessed route. Conservative
    // receiver list on purpose: a missed exotic receiver is invisible noise,
    // a false route is a lie about the system's surface.
    origin: 'N',
    phase: 'P1c',
    proof: 'scanners.test.mjs',
    testTitle: '[2.10] route scanner reports Express and Fastify registrations with method, path and line',
  },
  {
    id: '2.17',
    name: 'Honest coverage report',
    // A partition: analysed / gapped / not-analysed sum to the universe, and
    // the test fails on an uncounted file. No percentage anywhere, asserted
    // against the rendered text -- a percentage silently claims its
    // denominator is the whole system. Not-analysed files are NAMED; a
    // summary is where omissions go to hide.
    origin: 'N',
    phase: 'P1c',
    proof: 'evidence-graph.test.mjs',
    testTitle: 'coverage buckets every file exactly once, and the buckets sum to the whole (2.17)',
  },

  {
    id: '1.12',
    name: 'Stable semantic IDs',
    // The row says "mandatory for every object". Satisfied AT THE MODEL, not
    // by tightening the five authored schemas: requiring `id` there would
    // break every document ever written, every fixture and all 25 golden
    // digests, for a capability the model needs and authors do not.
    //
    // An authored id is used verbatim and claimed FIRST, so a derived id can
    // never displace one. A derived id is marked `authoredId: false`, because
    // it is stable only while the content it derives from is -- rename the
    // label and it changes. Position is part of the derivation, so two
    // components sharing a type and label are two ids, not one silent merge.
    origin: 'R',
    phase: 'P1d',
    proof: 'system-model.test.mjs',
    testTitle: '[1.12] every model object gets an id, and an authored id survives verbatim',
  },

  {
    id: '1.10',
    name: 'Agent contract (SKILL.md), scan-first',
    // SKILL.md is read by an agent that then makes promises to a user on its
    // behalf. A capability claimed there and absent from the CLI is not a
    // documentation slip -- it is an agent telling someone the tool can do
    // something it cannot.
    //
    // That was the live state when this row was written: SKILL.md advertised
    // pasted-Mermaid input and "convert/beautify Mermaid" while `grep -rn
    // mermaid packages/core --include=*.mjs` returned nothing at all. The
    // gate is mechanical -- every `mirofy <verb>` the document names must be a
    // verb the CLI dispatches -- so prose stays free to describe and is not
    // free to invent.
    origin: 'R',
    phase: 'P1',
    proof: 'agent-contract.test.mjs',
    testTitle: '[1.10] every capability SKILL.md claims maps to a real CLI verb',
  },
  {
    id: '1.13',
    name: 'Mermaid import',
    // Hand-written, because row 6.9 forbids runtime dependencies. That limits
    // how much syntax it understands, and the honest response is the scanner
    // rule applied unchanged: a line the reader cannot parse becomes a Gap
    // naming the line number, never a silently dropped node and never an
    // invented edge. An importer that quietly discards what it cannot read
    // produces a diagram confidently wrong about the very thing it was asked
    // to convert.
    //
    // flowchart -> architecture (needs no lanes, no positions);
    // sequenceDiagram -> sequence (y from message ORDER, real information);
    // stateDiagram -> lifecycle (one explicit lane, because a state diagram
    // has none and inventing several would invent domain structure).
    //
    // No positions are emitted: architecture imports declare
    // layout.mode "grid" so the renderer places them, rather than the
    // importer inventing an arrangement and presenting it as authored intent.
    origin: 'N',
    phase: 'P1',
    proof: 'mermaid-import.test.mjs',
    testTitle: '[1.13] a flowchart becomes an architecture document that validates',
  },
  {
    id: '1.14',
    name: 'System model (model.json)',
    // One inventory; diagrams become views of it. The same component
    // described by two documents is ONE model component carrying both
    // documents' evidence AND both labels -- a merge that keeps only the last
    // label seen is a silent overwrite dressed as consolidation.
    //
    // Provenance is resolved from cited evidence, and an object with no
    // evidence is `authored` rather than flattered into a stronger class.
    origin: 'N',
    phase: 'P1d',
    proof: 'system-model.test.mjs',
    testTitle: '[1.14] components sharing an id across documents merge into one, keeping both labels',
  },
  {
    id: '1.15',
    name: 'First-class engineering metadata',
    // `owner` and `deployment{regions, networkScope}` as real optional
    // fields. They were smuggled before -- owner read out of a component's
    // display `tag`, regions inferred from boundary membership -- which works
    // and is legible to nobody. Optional, with the fallbacks kept, because
    // every document authored before the fields existed uses the old shape;
    // golden is untouched, which is the proof they are additive.
    origin: 'N',
    phase: 'P1d',
    proof: 'engineering-metadata.test.mjs',
    testTitle: '[1.15] a component carries owner and deployment as real fields',
  },
  {
    id: '1.17',
    name: 'Human overrides recorded as authored',
    // An override is a person disagreeing with the analysis. If the
    // overridden object keeps saying `statically-derived`, a human decision
    // is wearing the authority of machine evidence -- so an override always
    // re-provenances to `authored`, and what it replaced stays on record so
    // the disagreement is inspectable rather than erased.
    //
    // An override naming an unknown id THROWS: a typo'd override that quietly
    // does nothing is the failure mode worth preventing.
    origin: 'N',
    phase: 'P1d',
    proof: 'system-model.test.mjs',
    testTitle: '[1.17] an override is recorded as authored even when it replaces derived provenance',
  },

  {
    id: '1.18',
    name: 'View compiler (bounded view IR with intent)',
    // P1.7 shipped with no matrix row of its own -- the roadmap's rows column
    // reads "--" -- so this row was created with the capability. A capability
    // delivered without a row is invisible to every gate downstream of the
    // matrix, which is exactly how 5.16 sat in PLANNED for a full phase after
    // it shipped.
    //
    // The contract (31-V1-ARCHITECTURE.md section 3): may select, group, name
    // and omit; may NOT invent a relationship absent from the model;
    // omissions are recorded, not silent. Every contract assertion runs
    // against a planner written specifically to VIOLATE it -- the default
    // planner is the one implementation guaranteed not to be the problem, so
    // proving the contract against it proves nothing.
    //
    // The AI lives behind this seam. It is not wired in yet: the seam plus a
    // deterministic default makes the contract enforceable and testable
    // without a network dependency, which row 6.9 forbids anyway.
    origin: 'N',
    phase: 'P1e',
    proof: 'view-compiler.test.mjs',
    testTitle: '[1.18] a planner cannot invent a relationship absent from the model',
  },

  {
    id: '4.14',
    name: 'Evidence-first visual language (six provenance treatments)',
    // 36-VISUAL-SYSTEM.md V4's binding constraint is that the six classes are
    // distinguishable WITHOUT COLOUR, because provenance is a trust signal
    // and roughly 8% of men have colour-vision deficiency. The test therefore
    // measures ONLY the non-colour channels (stroke-dasharray, stroke-width,
    // opacity) and ignores hue entirely: a set of treatments that differed
    // only by colour would pass a casual look and fail the requirement.
    //
    // Computed styles from a real browser, not the stylesheet text. Parsing
    // the CSS would prove a rule was written, not that it wins the cascade --
    // which is precisely where P1a's print-palette bug lived.
    //
    // `authored` carries no rule at all. It is what every unclaimed subject
    // resolves to, so styling it would restyle every document ever authored
    // in order to say "this is normal"; its distinctness is being the
    // untouched baseline.
    origin: 'N',
    phase: 'P1b',
    proof: 'provenance-visual.test.mjs',
    browser: true,
    testTitle: '[4.14] the six provenance treatments are pairwise distinct without colour, in every preset and both themes',
  },

  {
    id: '4.11',
    name: 'Shared compiler pipeline (composition gate parity)',
    // "Ends five-renderer drift", and the drift was already there: four
    // renderers called all seven composition gates while `sequence` called
    // six, silently missing cleanEndpointSideProblems. Nothing recorded
    // whether that was a decision or an oversight, and nothing would have
    // caught a second one.
    //
    // composition-pass.mjs is now the declared table and the renderers are
    // checked against it in BOTH directions: a gate dropped from a renderer
    // fails, and an exemption that is no longer true fails too, so the table
    // cannot rot into a list of excuses. Every exemption must carry a written
    // reason -- "this gate does not apply" is a claim about the diagram's
    // geometry, and writing it down is what separates a considered exemption
    // from a gate someone forgot to wire up.
    //
    // Sequence's exemption is real: messages run horizontally between fixed
    // lifelines at an authored `y`, the schema has no fromSide/toSide field,
    // and the renderer never reads one.
    origin: 'R',
    phase: 'P1',
    proof: 'composition-pass.test.mjs',
    testTitle: '[4.11] every renderer runs every composition gate it is not declared exempt from',
  },

  {
    id: '3.12',
    name: 'Constraint solver (dev-time)',
    // webcola does the force layout and overlap avoidance, as a
    // devDependency of packages/layout alone -- the rendered artifact keeps
    // row 6.9's zero-runtime-dependency promise.
    //
    // It does NOT do the pinning, and that was measured rather than assumed:
    // `node.fixed = 1` drifted a pinned node 100.8px and
    // `Descent.locks.add()` drifted it 123.2px over 60 iterations. `fixed` is
    // read by the d3 drag adaptor rather than by the descent. So pins are
    // enforced after the solve and asserted here; the gate was observed
    // failing by deleting that enforcement, which reproduces the drift.
    origin: 'N',
    phase: 'P2',
    proof: 'layout-solver.test.mjs',
    testTitle: '[3.12] the same view solves to the same coordinates twice',
  },

  {
    id: '3.13',
    name: 'repair --safe (makeFeasible pattern)',
    // Minimise displacement, solve feasibility, report what cannot be
    // satisfied, and NEVER touch topology, labels or semantics. That last
    // clause is what makes this safe to run on someone's file, so it is
    // enforced mechanically: the test strips every position from the input
    // and the output and demands the rest be identical. It was observed
    // failing on the tempting mistake -- a repair that also "tidied" a label.
    //
    // Feasibility means the REAL rule. Repair first separated boxes to zero
    // gap, which the validator still rejects: architecture's component rule
    // is rectsOverlap(a, b, 8), so touching boxes fail it. A repair that
    // reports success while the document still fails validation is the worst
    // possible outcome, so the clearance is targeted explicitly.
    //
    // `--safe` is required, not default: rewriting authored coordinates is a
    // real edit to someone's file and should take an explicit word.
    origin: 'N',
    phase: 'P2',
    proof: 'repair-safe.test.mjs',
    testTitle: '[3.13] repair never touches topology, labels, or semantics',
  },
  {
    id: '3.16',
    name: 'Straight-route port placement',
    // Row 3.7 gave fanned-out relationships distinct ports so they could not
    // collapse into one line. It spread them evenly about the side's centre:
    // correct about separation, indifferent about direction. An edge whose
    // counterpart sat 200px away still left from a port 14px off centre and
    // bent to reach it, and some of those edges could have been straight.
    //
    // So the ports are solved rather than spaced. Each port's ideal is the
    // coordinate that would make ITS edge straight -- where its counterpart
    // sits -- and the solve is the exact least-squares projection of those
    // ideals onto the side's band under a minimum separation. Closed form,
    // not an iteration with a budget, so the same diagram always produces the
    // same ports.
    //
    // Even spread is contained rather than replaced: when every counterpart
    // sits at the same coordinate no port can beat any other, and the
    // solution IS the even spread. A test pins that degenerate case to the
    // exact positions row 3.7 produced.
    //
    // Order is the other half, and it belongs to the sort rather than the
    // solve: endpoints are ordered by counterpart position, which is what
    // stops fan-out edges crossing, and the separation constraint carries
    // that order through. Observed failing on the tempting mistake -- ports
    // spread about the centre again -- which broke both behaviour tests while
    // every invariant test stayed green, since the old code satisfied those
    // invariants too.
    origin: 'N',
    phase: 'P2',
    proof: 'straight-route.test.mjs',
    testTitle: '[3.16] a port that can make its edge straight, does',
  },
  {
    id: '7.8',
    name: 'First-pass usable benchmark (scheduled, never per PR)',
    // The only number in this repo that moves without a commit, because it
    // measures what an external model does with the tool. That one fact
    // drives every requirement on the row.
    //
    // It must never gate a pull request. A contributor cannot see, reproduce
    // or fix a drop caused by a provider changing a model, so a required
    // check would fail them for someone else's deploy. The rule is enforced
    // rather than documented: a test reads the workflow's trigger block and
    // refuses `pull_request` and `push`. Observed failing on a planted
    // pull_request trigger.
    //
    // It must never report a rate it did not measure. When the author fails
    // often enough -- an outage, an expired key, a refusal -- the run comes
    // back `inconclusive` with a null rate rather than a low score, because a
    // depressed number attributed to this repo looks exactly like a
    // regression and someone will go hunting for the commit. Observed failing
    // on a planted `usable / total` that reported 20% during an outage.
    //
    // And it must never blame the tool for the author's failures, or the
    // author for the tool's. Those are separate outcome classes that are
    // never summed. A validation refusal arrives with the same exit code and
    // the same stage whichever it was, so the split is drawn on the
    // diagnostic code namespace -- `schema/*` is a malformed document,
    // anything else is a rejected composition. An end-to-end run caught that
    // one: every overlapping diagram was being filed as malformed, blaming
    // the author for the layout engine's verdict.
    //
    // The rate divides by every task, including ones the author lost, because
    // that is what a user experiences. Dividing by what the author managed to
    // answer would let a model that skipped its hard tasks post a perfect
    // score. Observed failing on exactly that divisor.
    origin: 'N',
    phase: 'P2',
    proof: 'benchmark-harness.test.mjs',
    testTitle: '[7.8] the benchmark workflow is not, and cannot become, a per-PR gate',
  },
  {
    id: '7.9',
    name: 'Replay pairs overlapping merged pull requests',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.9] overlapping merged pull requests pair only when their open intervals overlap, newest first, uncapped',
  },
  {
    id: '7.10',
    name: 'Replay reads the rework signal from author dates',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.10] the rework signal counts later commits on shared files by author date, and follow-up fixes touching both within 7 days',
  },
  {
    id: '7.11',
    name: 'Replay runs Lanes beside the same-file check on each pair from a clone, and removes the clone',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.11] replay rebuilds each overlapping pair from a cloned repository and reports Lanes beside the same-file check',
  },
  {
    id: '7.12',
    name: 'Replay skips a pull request it cannot fetch, with the reason, and goes on',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.12] a pull request whose head cannot be fetched is skipped with its reason and the run goes on',
  },
  {
    id: '7.13',
    name: 'Replay summarises what Lanes flags beyond the same-file check, as counts only',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.13] the replay summary counts what Lanes flags beyond the same-file check and what was reworked, with no score',
  },
  {
    id: '7.14',
    name: 'Replay reports its window, its repositories and the bias of its ground truth',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.14] the replay report names its window, its repositories and the bias of its ground truth',
  },
  {
    id: '7.15',
    name: 'Replay lists reworked pairs and skip reasons, counts same-file pairs Lanes left unproven, and escapes what it prints',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: [
      '[7.15] the report lists each reworked pair with its evidence, counts same-file reworked pairs Lanes left unproven, and groups skips per repository',
      '[7.15] the Markdown report escapes brackets, backticks and ampersands in prose cells',
    ],
  },
  {
    id: '7.16',
    name: 'Replay pairs only pull requests that merged into the default branch',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.16] only pull requests that merged into the default branch are paired; the others are counted per repository',
  },
  {
    id: '7.17',
    name: 'Replay re-renders its reports from a saved results file, offline',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.17] --render-only rebuilds the reports from a saved results file offline, and still refuses a test field',
  },
  {
    id: '7.18',
    name: 'Replay escapes a backslash first in report cells',
    origin: 'N',
    phase: 'P2',
    proof: 'replay.test.mjs',
    testTitle: '[7.18] the Markdown report escapes a backslash before anything else, so it cannot cancel another escape',
  },
  {
    id: '6.12',
    name: 'Attribution on artifacts',
    // The baseline this project forked ships none, and that is its single
    // largest unforced growth error: every diagram it rendered went into a
    // README, a slide or a chat with nothing on it saying what made it.
    //
    // Two surfaces, deliberately different. The viewer footer is DISMISSIBLE
    // -- the artifact belongs to whoever rendered it, and a banner they
    // cannot close is an imposition on someone else's document. The Share
    // Card is PERMANENT, because a card is the one artifact that travels
    // without its context: it lands somewhere nothing around it says where it
    // came from.
    //
    // Permanence is structural, not a promise. The card reserves a band and
    // draws attribution into it AFTER the diagram, so a large diagram cannot
    // paint over it. Observed failing on the reordering.
    //
    // Attribution says what made a diagram and never anything about the
    // diagram: a test refuses the words verified, validated, correct and
    // accurate in either string. It carries no URL either -- a link baked
    // into every shared artifact outlives the address it points at, and a
    // dead link is worse than a name.
    //
    // The footer's failure mode is the interesting one. localStorage throws
    // in sandboxed iframes and with cookies blocked; the catch returns null,
    // which reads as "not dismissed" and SHOWS attribution. Observed failing
    // on a catch that returned the dismissed value instead, which would have
    // turned a storage error into a silently unattributed artifact.
    //
    // The ordering assertion was itself vacuous at first: it matched
    // `ctx.drawImage(img,`, which also matches the plain PNG export earlier
    // in the same file, so it passed however the card was ordered. Anchored
    // on the card's own call.
    origin: 'N',
    phase: 'P3',
    proof: 'attribution.test.mjs',
    testTitle: '[6.12] card attribution is drawn after the diagram, so nothing can cover it',
  },
  {
    id: '6.13',
    name: '--format svg-static',
    // The interactive artifact is ~715 KB and earns it. None of that survives
    // where a diagram most needs to go: GitHub, a pull request, Notion and
    // Confluence all strip scripts and render an image, so the full artifact
    // shows nothing at all.
    //
    // The export is DERIVED from the rendered artifact, never laid out again.
    // A second layout path is a second thing to keep correct, and the first
    // time the two disagreed the static file would quietly stop being the
    // diagram it claims to be.
    //
    // Three things make it a file rather than a fragment: an XML declaration,
    // an explicit SVG namespace (inside HTML the parser supplies one; a file
    // on disk gets no such help and browsers refuse to paint it), and every
    // var(--token) resolved -- there is no :root left, so an unresolved
    // property is an element with no colour. Observed failing on a planted
    // missing namespace, which broke both the document test and the browser
    // test, and on a planted skip of variable resolution.
    origin: 'N',
    phase: 'P3',
    proof: 'svg-static.test.mjs',
    testTitle: '[6.13] the export is a standalone SVG document, not an HTML fragment',
  },
  {
    id: '4.15',
    name: 'Tree-shaken artifacts',
    // 685 of 818 stylesheet rules cannot match anything in the diagram --
    // toolbars, panels, docks, the export menu. Dropping them takes the file
    // from 715 KB to 27 KB, which is the difference between an artifact you
    // commit next to your code and one you do not.
    //
    // The danger is obvious: shaking is deletion with a nicer name, and a
    // smaller file is always one delete away. So the gate is not the size, it
    // is the completeness. Every rule in the FULL stylesheet that targets a
    // class the diagram actually uses must survive into the export, compared
    // set against set. Observed failing on a planted over-shake that kept
    // only single-class selectors.
    //
    // Viewer-only attributes go too -- data-node-id, tabindex, role, aria-*
    // are hooks for JavaScript that is not there.
    //
    // Two later findings sharpened this row.
    //
    // Because every data-* is stripped, a rule REQUIRING one can never match:
    // 149 of 183 selector parts in a real artifact. Those are unmatchable, not
    // merely unused, and dropping them took the export from 27 KB to 19 KB.
    // The completeness gate was sharpened to match -- "every rule that could
    // still match survives" -- and it now PROVES its premise by asserting the
    // output carries no data-* at all, rather than assuming it.
    //
    // And the export styled everything through a <style> block, carrying 100
    // class references and one fill attribute. Browsers handle that; Figma,
    // Canva and Illustrator do not reliably apply CSS inside an SVG, so the
    // diagram imported shape-correct and COLOUR-DEAD. Styles are now written
    // as presentation attributes as well. This is safe precisely because CSS
    // BEATS a presentation attribute in SVG: a browser renders exactly as
    // before, and the attributes speak only where the stylesheet is ignored.
    // An authored attribute is never overwritten -- observed failing on a
    // planted missing guard that emitted a duplicate `fill`, which is invalid
    // XML, and on a planted flatten of `transition`, which has no attribute
    // form at all.
    origin: 'N',
    phase: 'P3',
    proof: 'svg-static.test.mjs',
    testTitle: '[4.15] every rule that could still match survives',
  },
  {
    id: '6.19',
    name: 'explain (CLI graph queries)',
    // The questions anyone asks about a system they did not write: what calls
    // this, what is downstream, what touches the payment data, is anything
    // unreachable. A search tool answers by matching text and hoping; this
    // answers from the model built out of the evidence graph.
    //
    // Which makes the EMPTY answer the dangerous one. "Nothing calls
    // PaymentService" is useful if the scanner read every file and reckless if
    // six failed to parse, and the difference is invisible unless the answer
    // carries it. So every result -- every verb, without exception -- returns
    // an `incompleteness` block naming the unread files that could change it,
    // and says "not found, never does not exist" in those words. Observed
    // failing on a planted "always complete".
    //
    // A clean scan says so rather than staying silent, because "complete" is
    // information and an absent field reads as an oversight.
    //
    // `impact` is stated as REACHABILITY and refuses to be more. It reports
    // what is connected downstream; whether a change breaks any of it is a
    // judgement about a running system that this has no evidence for, so the
    // answer carries that boundary in writing and a test forbids the word
    // risk anywhere in the payload.
    //
    // An unknown component id is refused with a suggestion rather than
    // answered with zero -- "0 callers" for a typo is true, useless, and reads
    // as a fact about the system instead of about the spelling. Observed
    // failing on a planted lookup that answered anyway.
    //
    // Direction is the whole answer: callers and dependencies are the same
    // traversal read opposite ways, and swapping them yields a plausible list
    // that is a different fact. Observed failing on the swap.
    origin: 'N',
    phase: 'P5',
    proof: 'explain.test.mjs',
    testTitle: '[6.19] an empty result from a gappy scan is "not found", never "does not exist"',
  },
  {
    id: '3.15',
    name: 'assert (architecture rules as CI checks)',
    // A diagram says what the architecture looked like when it was drawn. A
    // rule says what it is allowed to become -- "only the API talks to the
    // database", "payments must not depend on analytics", "no cycles".
    //
    // Detecting a violation is the easy half. The half that matters is what to
    // say when the scan could not read everything, and the answer is a THIRD
    // outcome. A rule that found nothing over a scan with unread files has not
    // been shown to hold; the violation could be in one of them. `unproven` is
    // its own outcome, never counted among the passes even when tolerated, and
    // it fails the run unless someone writes --allow-unproven. Observed
    // failing on a planted "unproven is a pass".
    //
    // A selector matching nothing is an error rather than an empty pass. A
    // rule about a component that does not exist passes forever, and the day
    // someone renames the component is the day it silently stops protecting
    // anything. Observed failing on a planted empty-set selector.
    //
    // Scope came from running this against the repository's own model. A
    // sequence diagram records `api -> auth` and `auth -> api` because a
    // request gets a reply; read as a dependency graph that is a cycle, and
    // no-cycles reported six of them in a repository that has none. The rule
    // was right and the scope was missing, so rules now narrow by diagram
    // type.
    //
    // Cycles report the loop and not the path into it: a node that leads to a
    // cycle without being in it sends the reader somewhere that is not the
    // problem.
    //
    // ACKNOWLEDGED GAPS came later, from running this against its own
    // repository. Eight gaps here are permanent -- every one a dynamic import
    // whose base path is a variable, which no scanner can resolve without
    // guessing -- so every rule was unproven forever, and a rule that can
    // never be proven teaches people to pass --allow-unproven, which turns the
    // whole distinction off.
    //
    // So a gap can be acknowledged, and the design is entirely about making
    // that hard to abuse. An acknowledgement names ONE path with no wildcard;
    // it must quote part of the gap's reason, so one written for a dynamic
    // import stops applying the day that file fails to parse instead; it needs
    // a written argument of its own, not "wontfix"; and a rule that passes on
    // the strength of one SAYS SO rather than reading like a clean scan.
    //
    // Observed failing on all three shortcuts: matching by path alone,
    // accepting an empty reason, and letting an acknowledgement suppress a
    // violation that was in plain sight.
    origin: 'N',
    phase: 'P5',
    proof: 'assert-rules.test.mjs',
    testTitle: '[3.15] no violation over a scan with gaps is UNPROVEN, not passing',
  },
  {
    id: '6.18',
    name: 'MCP server (system model as agent context)',
    // An agent asked to change a codebase answers questions first: what calls
    // this, what is downstream, which components touch the payment data.
    // Today it answers with grep, which finds strings, cannot tell a call from
    // a comment, and has no way to report what it missed.
    //
    // This serves the SAME engine `explain` uses rather than a second
    // implementation that could disagree with it, so an agent and a human get
    // the same answer to the same question.
    //
    // The reason it is worth building rather than convenient: an agent that
    // reads "nothing calls PaymentService" and deletes it has done real damage
    // if six files failed to parse. So the incompleteness report is in the
    // TEXT an agent reads, not only the structured payload -- most clients
    // feed the prose to the model and drop the rest. Observed failing on a
    // planted silence.
    //
    // Tool descriptions are held to the same boundary as the answers. `impact`
    // says REACHABILITY and "not a prediction of breakage"; a test forbids
    // "will break", "guarantee" and "safe to" in any description, because a
    // description that oversells is how a careful engine produces a confident
    // wrong action.
    //
    // A bad component id returns tool content with isError, never a JSON-RPC
    // error: most clients never show a protocol error to the model, so an
    // error there is a silent failure the agent cannot correct. Observed
    // failing on a planted protocol error.
    //
    // Notifications draw no response -- the absence is the behaviour, and
    // answering one is a protocol violation clients report as a stray
    // message. Observed failing on a planted reply.
    //
    // The protocol is implemented directly, because row 6.9 keeps this
    // repository at zero runtime dependencies and MCP over stdio is
    // newline-delimited JSON-RPC 2.0.
    origin: 'N',
    phase: 'P5',
    proof: 'mcp-server.test.mjs',
    testTitle: '[6.18] a tool answer carries its incompleteness in the text an agent reads',
  },
  {
    id: '6.20',
    name: 'timeline (evolution across git history)',
    // The obvious implementation checks out every commit and re-scans. It is
    // also the wrong one: a full scan per commit, a clean worktree nobody has,
    // and an answer to a question nobody asked, since most components do not
    // change in most commits.
    //
    // The model knows which files each component cites; git knows which
    // commits touched which files. Joining those answers "what is moving" for
    // one `git log` per path.
    //
    // Which makes the naming the load-bearing part. This measures CITED-FILE
    // CHURN and says so: a commit that touched a cited file changed something
    // in that file, not necessarily the component's shape, relationships or
    // meaning. Claiming otherwise would be an assertion about intent that a
    // file path cannot support.
    //
    // A component with no citations is reported as UNKNOWN, in its own list,
    // never as an entry with zero commits. In a table "no commits" and "no
    // information" look identical and only one is a fact. Observed failing on
    // a planted zero-entry.
    //
    // A commit touching two cited files counts once. Counting per path would
    // make a component look twice as volatile as it is. Observed failing on
    // the planted double count.
    //
    // Run against this repository it reports 62 uncited components and no
    // history, which is correct and worth knowing: the model here is built
    // from authored documents whose sources name a document, not a path.
    origin: 'N',
    phase: 'P5',
    proof: 'timeline.test.mjs',
    testTitle: '[6.20] a component with no cited paths is UNKNOWN, not unchanged',
  },
  {
    id: '6.17',
    name: 'CI action (evidence drift on pull requests)',
    // On a pull request the useful question is not "is this safe to merge" --
    // no static tool can answer that -- but "what does this change say about
    // the system that the last one did not". A fact appeared, vanished, or
    // moved file. Those are checkable, and they are what a reviewer cannot see
    // in a forty-file diff.
    //
    // The design is mostly about what it REFUSES to say: no score, no risk
    // label, no merge recommendation. A reviewer reading "3 facts removed" can
    // go and look; one reading "medium risk" has a number nobody can defend,
    // and will either trust it or ignore it.
    //
    // Identity is the CLAIM -- subject, predicate, object -- and deliberately
    // not the fact id, revision or file. Those change on every scan of an
    // unchanged system, and folding them in would report the whole graph as
    // churned on every run, which conveys nothing.
    //
    // A move is one event, not a removal plus an addition, or a single file
    // rename would bury the real changes in noise.
    //
    // Gaps qualify a removal: "removed" and "no longer visible" call for
    // different reactions, and the caveat appears only when there are gaps
    // rather than as boilerplate nobody reads.
    //
    // The workflow has no failure path, asserted by absence. A drift check
    // that could go red would go red on every pull request that does any work,
    // and would be disabled by whoever it blocked first.
    //
    // The forbidden-word test needed correcting: it first failed on the
    // report's own "not a risk score", which would have pushed the disclaimer
    // out of the report to make the assertion pass. It now scans the findings
    // with the disclaimers removed.
    origin: 'N',
    phase: 'P5',
    proof: 'evidence-drift.test.mjs',
    testTitle: '[6.17] the report claims nothing about risk or merge safety',
  },
  {
    id: '6.27',
    name: 'GitHub Action (sticky PR report: drift and architecture rules)',
    // Row 6.17 put drift in a job summary, which a reviewer has to go looking
    // for. This puts it where the review happens: one comment per pull
    // request, found by a marker and edited in place on every push, so the
    // thread carries the current answer rather than a history of stale ones.
    // The architecture rules ride along.
    //
    // The asymmetry is the design. Drift is information and never counts
    // toward failure. Only a VIOLATED rule is counted, and only `fail-on:
    // rule-violation` turns that count into a red build. An UNPROVEN rule is
    // listed as unproven: not a violation, so it fails nothing, and not a
    // pass, because it has not been shown to hold. No rule file is said out
    // loud, since a comment silent about rules reads as "the rules passed".
    //
    // The rules that GATE are the base's, evaluated against the head's model.
    // Read from the head, a pull request could delete or loosen the rules
    // judging it; a changed file is evaluated too but shown as proposed and
    // never counted. Observed failing on a planted gate that read the head.
    //
    // `fail-on: none` means the job cannot fail, Mirofy's own breakage
    // included: no step runs under `bash -e`, failures are recorded and
    // reported, and only the opt-in gate exits non-zero. Pull-request text in
    // the comment cannot ping, link or inject HTML. Observed failing on a
    // planted unescaped mention.
    //
    // The trust model is asserted on the files: no workflow here triggers on
    // pull_request_target; the fork-safe pair keeps the pull_request half
    // read-only and the workflow_run half away from any pull request code; and
    // the action runs Mirofy from its own checkout, never `npm ci` in the
    // caller's tree.
    //
    // Names in the report come from the repository under review, which on a
    // pull request the author controls, so a backtick cannot close its code
    // span. Observed failing on a planted `a\`b` subject.
    origin: 'N',
    phase: 'P5',
    proof: 'pr-report.test.mjs',
    testTitle: '[6.27] an unproven rule is listed as unproven, never as passing, and not counted',
  },
  {
    id: '6.40',
    name: 'Architecture delta between two revisions (repository-derived, evidence-cited)',
    // Drift (6.17) lists changed facts; a reviewer reads a pull request as a
    // picture. This merges the base and head MODELS into one diagram where
    // every component and relationship is added, removed, changed or
    // unchanged, and each state cites the evidence that caused it at the
    // revision it came from: a removal cites the base, an addition the head.
    //
    // Identity is never guessed. A component matches only on its id, a
    // relationship only on its endpoints; a rename is a removal and an
    // addition, and when the two cite the same file a Gap says so instead of
    // claiming the rename. "Changed" is a label, a kind, or the SET of files
    // cited: line numbers are cited on each side but not compared, because
    // every edit above an import moves them. The repository-root module is
    // labelled with the checkout's directory name, so its label is not
    // compared either: two checkouts of one commit would otherwise differ.
    //
    // `mirofy delta --base <rev> --head <rev>` checks each revision out into
    // its own worktree, scans and models it, and removes the worktree again.
    origin: 'N',
    phase: 'P5',
    proof: 'architecture-delta-repo.test.mjs',
    testTitle: [
      '[6.40] every component and relationship is added, removed, changed or unchanged, citing the side it came from',
      '[6.40] a rename is never guessed: removal plus addition, and a gap when they share evidence',
      '[6.40] the delta is deterministic and independent of input order',
      '[6.40] a change the drawing budget cannot hold is named as omitted, never dropped',
      '[6.40] mirofy delta draws two revisions of a real repository, citing each at its commit',
      '[6.40] mirofy delta exits 2 on a usage error and 1 on a revision it cannot read',
    ],
  },
  {
    id: '6.41',
    name: 'Before / Delta / After view, delta marks, and Camo-safe SVGs',
    // The union is laid out ONCE, so the three views share one geometry and
    // switching between them moves nothing. A mark is never colour alone:
    // added is a heavy outline and a "+" badge, removed a dashed outline, a
    // struck label and a "−", changed a dotted outline and a "~", and the
    // state is in each node's accessible name. The switch is a labelled radio
    // group driven by arrow keys, Home and End, in all 12 locales, with the
    // diagram kept left to right in an Arabic page.
    //
    // The mark colours are measured like row 4.18: 3:1 against every preset's
    // canvas and node mask in both themes, and the badge glyph 4.5:1 against
    // its disc. axe-core first failed the dark page on a mid-transition
    // sample of the artifact's animated theme change; row 6.43 now
    // measures the settled page.
    //
    // The static SVGs for a pull request run nothing and fetch nothing: no
    // script, no foreignObject, no handler, no reference outside the file.
    origin: 'N',
    phase: 'P5',
    proof: 'architecture-delta-repo.test.mjs',
    testTitle: [
      '[6.41] the PR-comment SVGs have no script, no foreignObject and no reference outside themselves',
      '[6.41] the Before / Delta / After page is labelled, keyboard operable and translated',
      '[6.41] every delta string is translated in all 12 locales',
      '[6.41] the delta marks clear WCAG AA against every preset canvas in both themes',
    ],
  },
  {
    id: '6.42',
    name: 'Architecture delta in the pull-request comment',
    // An image in a comment needs a URL GitHub can fetch, and the action's
    // token is only trusted to comment, so the comment draws the delta as a
    // Mermaid block, which GitHub renders from text. The light and dark SVGs
    // and the interactive page ship in the workflow artifact. Labels from the
    // repository under review are reduced to a character set neither Mermaid
    // nor the fork-safe sanitiser will act on, which a planted `"]; click`
    // label with a URL and a mention tests. The text drift summary stays.
    origin: 'N',
    phase: 'P5',
    proof: 'architecture-delta-repo.test.mjs',
    testTitle: [
      '[6.42] the PR report draws the delta as Mermaid, marks never colour alone, text inert',
      '[6.42] the action draws the delta, ships it as an artifact and keeps the text summary',
    ],
  },
  {
    id: '6.43',
    name: 'Before / Delta / After in a real browser (keyboard, focus, axe)',
    // Which elements the browser stops painting, where focus goes and what is
    // announced as selected are runtime facts, so they are proved in Chrome:
    // arrow keys and End move the selection with focus following it, Before
    // stops painting what the head added and After what it removed, a change
    // in the list returns to Delta and focuses its node, and axe-core finds no
    // serious or critical violation in either theme. Defers without Chrome.
    origin: 'N',
    phase: 'P5',
    proof: 'architecture-delta.browser.test.mjs',
    browser: true,
    testTitle: [
      '[6.43] Before, Delta and After switch from the keyboard and show only that side',
      '[6.43] axe-core finds no serious or critical violation on the delta page, light or dark',
    ],
  },
  {
    id: '6.70',
    name: 'Scanner: TS/JS imports written over several lines',
    // The import adapter matched one line at a time, so `import {\n a,\n} from
    // './a.js'`, a multi-line `export { } from` and `require(\n './x')` were
    // never recorded, and `import(` with its specifier on the next line was
    // called computed. Imports are now matched over the whole file and cited
    // at the line of the specifier, which is the line that names the target.
    origin: 'N',
    phase: 'P1c',
    proof: 'scanners.test.mjs',
    testTitle: [
      '[6.70] imports written over several lines are read, with the specifier line',
      '[6.70] a multi-line export from and import type are read across lines',
      '[6.70] import matching over the whole file stays linear on code without semicolons',
    ],
  },
  {
    id: '6.71',
    name: 'Scanner: TS/JS lexer reads regex literals, template substitutions and comments',
    // A regex holding backticks inverted code and text for 160 lines of
    // mirofy.mjs and hid eight computed imports; an import-shaped regex in
    // judge/src/gaps.mjs was reported as a computed import. A slash is a regex
    // or a division by the token before it, and ${...} is code that may nest.
    origin: 'N',
    phase: 'P1c',
    proof: 'scanners.test.mjs',
    testTitle: [
      '[6.71] a regex literal holding quotes or backticks is not a string',
      '[6.71] an import-shaped regex is not an import',
      '[6.71] slashes that never close a regex keep the lexer linear',
      '[6.71] a regex after export default, and a CRLF line continuation, keep the state',
      '[6.71] nested templates, strings and braces inside ${...} are read as code',
      '[6.71] division is not mistaken for the start of a regex',
    ],
  },
  {
    id: '6.72',
    name: 'Scanner: a TS/JS file ending inside a template or comment is a Gap',
    // Everything after an unclosed template literal or block comment was read
    // as text, so its imports were unknown -- and silently absent. That is
    // now a Gap naming the line where the construct opened.
    origin: 'N',
    phase: 'P1c',
    proof: 'scanners.test.mjs',
    testTitle: '[6.72] a file that ends inside a template literal or comment is a Gap, not a quiet stop',
  },
  {
    id: '4.16',
    name: 'meridian preset (editorial visual language)',
    // Every inherited preset shares one habit: saturated component fills and
    // coloured arrows, which reads as a dashboard. A diagram that goes into a
    // design document, a review or a printout wants the opposite -- a
    // near-neutral ground, low-chroma fills, and arrows carrying no hue at
    // all, so colour means "what this node IS" and nothing competes with it.
    //
    // ADDED, never substituted. Every inherited preset renders byte-for-byte
    // as before; the 25 existing golden digests did not move and 5 were added.
    // A reader who liked `classic` still has `classic`.
    //
    // Measured rather than admired, because a palette that works on the
    // author's monitor and fails in a bright room is not a professional
    // palette. Body text clears 16:1 in both themes against a WCAG AAA floor
    // of 7; the weakest component stroke clears 5.8:1 against a graphics floor
    // of 3; the closest pair of semantic hues is 14 deltaE apart where the
    // just-noticeable difference is about 2.3. A restrained palette's real
    // risk is two component types collapsing into the same apparent colour --
    // worse than a garish one, because the reader cannot tell a database from
    // a queue and does not know it.
    //
    // The arrow colour is held at least 10 deltaE from every component hue: if
    // it drifted toward one, a relationship would start reading as a category.
    //
    // One correction: the "changed nothing" test first asserted a flat 32
    // tokens per preset and failed on `signal-flow`, which overrides 30 and 27
    // and inherits the rest. A preset is allowed to be partial; the counts are
    // now pinned per preset.
    origin: 'N',
    phase: 'P3',
    proof: 'tokens.test.mjs',
    testTitle: '[4.16] every meridian stroke and text pair clears its legibility floor',
  },
  {
    id: '4.18',
    name: 'Accessible palette, measured for every preset and theme',
    // Six presets in two themes is twelve palettes, and before this row only
    // two had any contrast check at all. Run against all twelve, 175 of 1,094
    // contrast pairs failed, in every one of them: classic light's amber and
    // orange strokes as node-tag text at 2.89 and 3.16:1, --text-dim at 2.31
    // to 4.02:1 in every theme, the classic light arrow at 2.50:1. 20 kind
    // pairs were under 15 dE00, and 54 were under 8 with simulated colour
    // vision deficiency, worst cloud against messagebus at 1.6 under
    // deuteranopia -- the same colour.
    //
    // What is measured is what is painted. Translucent fills are composited
    // over the opaque mask a node really sits on, the canvas is the
    // container's panel over the page (and both ends of signal-flow's
    // gradient, and editorial's tinted edge), and each pairing cites the
    // renderer or CSS rule that draws it. No renderer draws text at WCAG's
    // large size, so every text pair needs 4.5:1; boundaries and edges need
    // 3:1 against the canvas, and it is the STROKE that draws a node's
    // boundary, so the stroke is what is held to it.
    //
    // Fixed in the tokens, lightness and chroma first. Node kinds
    // stay 15 dE00 apart for typical vision and 8 under protanopia and
    // deuteranopia, except four named pairs (three okabe-ito, one editorial);
    // each must still be below the floor and must draw different sigils, or
    // the test fails. A companion test feeds the
    // audit the old amber stroke and an opaque fill and requires it to fail.
    origin: 'N',
    phase: 'P5',
    proof: 'palette-audit.test.mjs',
    testTitle: [
      '[4.18] every preset clears WCAG AA text and non-text contrast in both themes, translucent fills composited',
      '[4.18] the seven node kinds stay at least 15 dE00 apart in every preset and theme',
      '[4.18] under protanopia and deuteranopia each kind pair stays 8 dE00 apart or differs by its sigil',
      '[4.18] the audit rejects a palette that fails it',
    ],
  },
  {
    id: '6.25',
    name: 'draw.io / Excalidraw export (escape hatch)',
    // Every diagram tool eventually asks its users to trust it will still be
    // here next year. The honest answer is to make leaving cheap: a diagram
    // you can only edit in the tool that made it is a diagram held hostage.
    //
    // Two things are proved, and the second matters more.
    //
    // The output must OPEN. draw.io is checked as parseable XML with real
    // vertices and edges referencing node ids; Excalidraw as JSON whose arrows
    // are bound at both ends, because an unbound arrow does not move when the
    // reader drags a box and the first edit produces a broken diagram. An edge
    // pointing at a missing node is dropped rather than exported bound to an
    // id that is not there, which makes the file fail to load entirely.
    //
    // And the export must be HONEST. Conversion is lossy by necessity --
    // citations, provenance, guided views, boundary membership and authored
    // routing have no counterpart in either format -- and a converter that
    // stayed quiet hands someone a file that looks complete and is not. The
    // loss report is COMPUTED from the document, so a document with nothing to
    // lose reports nothing: a disclaimer printed unconditionally is noise, and
    // noise gets skipped on the day it matters. Observed failing on a planted
    // empty report.
    //
    // Labels like `API <prod>` and a title like `Checkout & "billing"` are
    // ordinary and lethal unescaped. Observed failing on a planted identity
    // escape.
    origin: 'N',
    phase: 'P5',
    proof: 'export-formats.test.mjs',
    testTitle: '[6.25] the export says what it could not carry, computed from the document',
  },
  {
    id: '6.26',
    name: 'Mermaid export (round-trips through the importer)',
    // Mermaid renders where people already write -- GitHub and GitLab
    // markdown, Notion, Obsidian -- so it is the cheapest way out, and because
    // row 1.13 reads it, the cheapest way back in. The proof is the ROUND
    // TRIP through that importer, not a parser written for the test: a
    // flowchart leaves and comes back with the same ids, types, labels and
    // edges, and with no Gap. A Mermaid file that renders but does not come
    // back is a one-way door nobody notices until they try it.
    //
    // Boundaries round-trip too: the importer reads subgraphs back as
    // boundaries, and before it did, every subgraph `end` came back as a
    // component called `end`. Entity codes are decoded on the way in, so a
    // label like `API <prod> "v2"` survives both directions. An id Mermaid's grammar cannot hold (`end`,
    // `a--b`, any hyphen in a state id) is renamed and the rename reported,
    // and an edge to a missing node is left out rather than drawn as an
    // invented one. Labels are escaped as entity codes in ONE pass: a first
    // attempt escaped `;` after `"`, turning `#quot;` into `#quot#59;`, and
    // the escaping test failed on it.
    origin: 'N',
    phase: 'P5',
    proof: 'mermaid-export.test.mjs',
    testTitle: '[6.26] a flowchart export round-trips through the Mermaid importer',
  },
  {
    id: '6.28',
    name: 'Print / PDF (viewer chrome stripped)',
    // Export -> Print / PDF calls window.print() and nothing else; the
    // browser's "Save as PDF" then keeps text as text and paths as paths, a
    // vector document no canvas export can produce, with no dependency and
    // no headless browser of ours. That makes the @media print stylesheet
    // the actual export, so this row reads the BUILT template: a print rule
    // that never reached template.html would print the toolbar, the finder
    // and the radar over the diagram.
    //
    // Stronger than 6.4-6.6 on one point: the click branch that routes
    // data-action="print" to window.print() is asserted, not only the
    // button. The click itself runs in viewer.browser.test.mjs (stubbed
    // print, real menu), which this row does not wait on.
    //
    // Observed failing before the change: no print item in the menu, and
    // the finder and radar hidden only through a .no-print class rather
    // than by name. In the browser suite, dropping the camera-transform
    // override failed [5.14b] on a stage zoomed to 300%.
    origin: 'N',
    phase: 'P5',
    proof: 'viewer-modules.test.mjs',
    testTitle: [
      'the export menu offers Print / PDF and dispatches it to window.print (6.28)',
      'the built template prints the stage with the viewer chrome stripped, light, landscape, evidence kept (6.28)',
    ],
  },
  {
    id: '6.29',
    name: 'Editable PowerPoint export (shapes, bound connectors, evidence in the notes)',
    // A deck is where a diagram goes to be argued about, and a screenshot in
    // one is dead on arrival. This writes real shapes and connectors BOUND to
    // them (`stCxn`/`endCxn`), so dragging a box drags its arrows: a title
    // slide, the whole diagram, then one slide per guided view with the rest
    // faded. Positions are the document's own pixels at 9525 EMU each.
    //
    // The ZIP and the OOXML are written by hand (zero dependencies), so the
    // test reads the archive back with its own walker -- local headers,
    // checksums, central directory -- rather than trusting the writer, checks
    // every part for well-formed markup, and every relationship for a target
    // in the package. CRC-32 is pinned to the standard check value.
    //
    // Evidence TRAVELS: each slide's speaker notes list its citations as
    // path:line@revision, with provenance. So this is the one exporter whose
    // loss report does not list citations or views -- it carries them -- and
    // a test fails if it claims to have lost them. Observed failing on a
    // planted unbound connector, a planted unescaped label, and a planted
    // citation loss line.
    origin: 'N',
    phase: 'P5',
    proof: 'pptx-export.test.mjs',
    testTitle: '[6.29] a deck exports with editable shapes, bound connectors and evidence in the notes',
  },
  {
    id: '6.30',
    name: 'Long image: the whole diagram as PNG, JPG or WebP, with a caption band',
    // The whole diagram, never the viewport, rendered in the page through the
    // same serializeSvg the share card uses -- no headless browser, no
    // dependency, no request. Under it a caption band: the title, the
    // verified repository@revision in full when the artifact has one, and
    // attribution, so the image still says where it came from.
    //
    // Browsers blank a canvas past their limits without an error. The scale
    // shrinks to the 16384px side cap and a 32-megapixel safe budget (the
    // budget is Mirofy's, below desktop Chrome's own limit), a render the
    // browser refused -- transparent where the background was painted -- is
    // retried at a genuinely smaller scale, and below half size it refuses
    // with a message rather than saving 5px text. A sparse, tall diagram is
    // not mistaken for a refused one: the browser test exports a 300x14000
    // two-node diagram.
    // A toBlob that encoded PNG when WebP was asked is saved as .png and
    // reported. Observed failing on a planted round-up in the fit (a 16385px
    // side) and on a planted .webp name for PNG bytes. The Chrome half --
    // a non-blank file of the reported size -- is in viewer.browser.test.mjs.
    origin: 'N',
    phase: 'P5',
    proof: 'long-image.test.mjs',
    testTitle: [
      '[6.30] the long image shrinks only to fit its canvas budget, refuses an illegible one, and names, types and cites the file honestly',
      'the long-image menu items are labelled, keyboard-reachable and translated in every locale (6.30)',
    ],
  },
  {
    id: '6.35',
    name: 'hotspots (churn × complexity × fan-in, from git history)',
    // A ranking read from one commit -- size times fan-in -- names the files
    // that are big and widely imported. Most are foundations, not problems.
    // The files that cost a team are complicated AND keep changing, which only
    // history shows: Tornhill's hotspot, churn multiplied by complexity, with
    // fan-in kept as a third factor because a churning file forty others import
    // puts all forty at risk.
    //
    // Deterministic by construction. The window is counted back from the
    // revision's own commit date, not from today, so a rerun on the same commit
    // gives the same list; history, sizes and blobs are read AT the revision;
    // ties break by revisions, lines, then path in code-unit order, never the
    // machine's locale. The formula is in every report and every factor is in
    // every item, so a score can be recomputed by hand.
    //
    // Complexity is indentation-weighted lines and is named as that, never as
    // cyclomatic. Indentation alone scored flat files zero and the product then
    // erased their churn: observed on the first fixture, where every file but
    // one scored 0.0000.
    //
    // The proof is a scripted repository with dated commits, a rename, a merge
    // and a sweep, and counts done by hand in the test's header.
    origin: 'N',
    phase: 'P5',
    proof: 'hotspots.test.mjs',
    testTitle: [
      '[6.35] churn counts come from the history at the revision, merges excluded and renames followed',
      '[6.35] the score is churn × complexity × reach, its formula is in the report, and ties break by name',
      '[6.35] whitespace complexity is lines weighted by indentation, counted the same way every time',
      '[6.35] the window is counted back from the revision, not from today',
    ],
  },
  {
    id: '6.36',
    name: 'change coupling, with hidden coupling named',
    // Two files that keep changing in the same commits are coupled whatever the
    // import graph says. code-maat's degree -- shared commits over the mean of
    // the two files' revisions -- with its thresholds, and commits over the
    // changeset limit left out, because a sweep makes every pair it touches
    // look coupled.
    //
    // HIDDEN is the finding no static tool can give: coupled, and the scan
    // recorded no dependency either way. It is claimed only where an import
    // names its target (JS/TS, Python, C and C++ files; Go packages) and the
    // scan read both files fully. Files of one Go, Java, Kotlin or C# package
    // share code with no import, so such a pair is SAME-PACKAGE; a language that
    // can use code with no import at all, an import the scanner could not
    // resolve, or a path alias such as @/lib/x makes the pair UNKNOWN -- the
    // three-outcome rule of `assert` applied to history. Go's import of a
    // package is credited to every file of it, not to the one file the scanner
    // cites. Observed: before this, every same-package Go pair and every pair
    // behind a tsconfig alias read as hidden.
    origin: 'N',
    phase: 'P5',
    proof: 'hotspots.test.mjs',
    testTitle: [
      '[6.36] change coupling finds the hidden pair: changed together, no dependency between them',
      '[6.36] a commit over the changeset limit is left out of coupling but still counts as a revision',
      '[6.36] coupling with a file the scanner could not fully read is unknown, never hidden',
      '[6.36] files of one Go package are same-package, never hidden, and share their package fan-in',
      '[6.36] a path alias is an unresolved import: its pair is unknown, never hidden',
    ],
  },
  {
    id: '6.37',
    name: 'hotspots gaps: shallow history, merges, generated files, unranked files',
    // History has limits a ranking must not paper over. A shallow clone makes
    // every count a lower bound; a --max-commits cut leaves part of the window
    // unread; merges are left out so a branch's changes are not counted twice;
    // files marked linguist-generated or linguist-vendored are the repository's
    // own declaration of what it did not write, as is a file whose first lines
    // say it is generated; a file with too few commits is UNRANKED, not ranked
    // low. Each is a named gap with its paths, and none is a silent omission.
    //
    // A shallow clone's boundary commit is left out: git reports it as adding
    // every file it holds, so counted it inflated every file's revisions and
    // lines, and "lower bound" was false. Observed on a --depth 3 clone, where a
    // test file ranked first on its boundary "add".
    origin: 'N',
    phase: 'P5',
    proof: 'hotspots.test.mjs',
    testTitle: [
      '[6.37] a shallow clone is a recorded gap, and merges, generated files and non-source are named',
      '[6.37] a file with too few commits is listed as unranked, not ranked low',
      '[6.37] --max-commits that cuts the window says so',
      '[6.37] numstat parsing reads renames and binaries from -z output',
      '[6.37] a file that says it was generated is excluded, and the gap names the marker',
    ],
  },
  {
    id: '6.38',
    name: 'hotspots on the CLI, as an offline page, and over MCP',
    // One analysis, three readers. Every number is measured at one revision:
    // a dirty or untracked-file checkout is scanned as a temporary clean
    // checkout of it, removed afterwards, and a subdirectory of a repository
    // is read with paths relative to it. Observed: five untracked importers
    // once raised a file's fan-in from 1 to 6, and a package directory of a
    // monorepo ranked nothing. The CLI prints the formula with the
    // ranking, refuses a bad flag, format or window with exit 2 rather than
    // guessing, and draws an ordinary architecture document -- coupling as the
    // dashed variant row 4.18 already proves in both themes -- so the page
    // needs no new colour to be readable. Over MCP the tool answers
    // asynchronously and, with no history to read, says so instead of
    // reporting an empty ranking.
    origin: 'N',
    phase: 'P5',
    proof: 'hotspots.test.mjs',
    testTitle: [
      '[6.38] mirofy hotspots prints the formula, the ranking and the hidden pair, and exits 0',
      '[6.38] mirofy hotspots refuses bad input with exit 2 and renders an offline page',
      '[6.38] hotspots over MCP answers asynchronously, and says so when it has no history',
      '[6.38] a subdirectory of a repository is ranked with paths relative to it',
      '[6.38] untracked and modified files never move a ranking measured at the revision',
      '[6.38] only the files hotspots itself wrote leave the checkout matching the revision',
      '[6.38] an edited manifest no inventory lists still means a clean checkout of the revision',
    ],
  },
  {
    id: '6.50',
    name: 'impact: a change set from git, and its reverse import closure with cited chains',
    // The blast-radius question every review asks, answered from the scan and
    // nothing else. The change set comes from git with renames detected and
    // deletions recorded, measured from the merge-base so a busy base branch
    // does not leak its own commits into the change. Every reached file
    // carries its depth and the chain of imports that leads to a changed
    // file, each link a file, line and revision. A deleted file is walked at
    // the base, because at the head nothing can import it; an import at the
    // head that still names it is reported by line.
    //
    // No risk score. A number nobody can recompute is the overstatement this
    // project refuses, and whether a change breaks an importer is a fact about
    // running code that a static scan does not have.
    origin: 'N',
    phase: 'P5',
    proof: 'impact.test.mjs',
    testTitle: [
      '[6.50] the change set is read from git with renames and deletions recorded, against the merge-base',
      '[6.50] the reverse closure has the depth and the cited chain of imports that leads to each file',
      '[6.50] a deleted file is walked at the base, and an import still naming it is reported',
    ],
  },
  {
    id: '6.51',
    name: 'impact: tests reached, cycles through the change, rules that select it',
    // Tests are files matching the test patterns that reach a changed file by
    // imports -- stated as reachability, never as coverage, because a test
    // that imports a module may never run the changed line. Cycles are the
    // shortest import cycle through each changed file. Rules are those whose
    // selectors pick a changed or reached component, with the outcome at the
    // base and at the head, so a change that turns a pass into a fail says so.
    origin: 'N',
    phase: 'P5',
    proof: 'impact.test.mjs',
    testTitle: [
      '[6.51] tests are the files matching the test patterns that import a changed file, stated as reachability, not coverage',
      '[6.51] an import cycle through a changed file is reported with each link cited',
      '[6.51] rules that select a touched component are listed with their outcome at the base and the head',
    ],
  },
  {
    id: '6.52',
    name: 'impact gaps: unresolved imports, implicit languages, caps',
    // A file whose import the scan could not resolve -- a computed specifier,
    // a path alias, a workspace package named by its package name -- may reach
    // a changed file or may not. It is listed as "may also be affected; not
    // proven", never folded into the closure and never dropped. A language
    // that can use code with no import line, a changed file no adapter reads,
    // a depth limit and the node cap are each a named gap: "nothing further"
    // and "not looked at" are told apart. Go imports a package, so it reaches
    // every non-test file of it.
    origin: 'N',
    phase: 'P5',
    proof: 'impact.test.mjs',
    testTitle: [
      '[6.52] an unresolved or computed import is may-also-affect, never folded into the closure or dropped',
      '[6.52] --depth and --max-files stop the walk and say so',
      '[6.52] the pure analysis walks a Go package import to every file of the package, and names implicit languages',
    ],
  },
  {
    id: '6.53',
    name: 'impact on the CLI (text, JSON, Markdown, an offline page) and over MCP',
    // The state scanned is the state named: a revision as a clean checkout of
    // it unless the checkout already matches, --staged as a copy of the index
    // (so an unstaged edit beside it changes nothing), --working-tree as the
    // working tree, untracked files included. With no --base and no
    // origin/HEAD the base is refused, not guessed. Bad input exits 2. The
    // page is an ordinary architecture document that passes the render
    // checks; the MCP tool is bounded by default and answers asynchronously.
    origin: 'N',
    phase: 'P5',
    proof: 'impact.test.mjs',
    testTitle: [
      '[6.53] --files, --staged and --working-tree choose the change set and the state that is scanned',
      '[6.53] mirofy impact prints the closure in text, JSON and Markdown, deterministically, and exits 0',
      '[6.53] mirofy impact refuses bad input with exit 2 and renders an offline page',
      '[6.53] change_impact over MCP answers asynchronously, and says so when it has no repository',
    ],
  },
  {
    id: '6.80',
    name: 'lanes reads a revision as a clean checkout and judges each side by its own rule file',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.80] readRevisionSide scans a revision as a clean checkout, whatever the working tree holds',
      '[6.80] ruleOutcomes judges each side by the rule file it is given',
    ],
  },
  {
    id: '6.81',
    name: 'merging two refs in memory writes no ref and no file, and is deterministic',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.81] mergeTrees reports a clean merge and a text conflict without changing any ref or file',
      '[6.81] mergeCommit gives the same sha for the same merge every time',
      '[6.81] mergeCommit gives the same sha whatever i18n.commitEncoding the user has set',
    ],
  },
  {
    id: '6.82',
    name: 'lanes verdicts: conflict, breaks together, coupled, unproven, independent, hubs and merge order',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.82] lanes limits and defaults are fixed numbers',
      '[6.82] rename and report break together: an import resolves to no file only in the merge',
      '[6.82] rename and conflict: a text conflict in src/app.js',
      '[6.82] report and docs are independent: nothing shared, nothing unread',
      '[6.82] report and docs are unproven when the computed import is not acknowledged',
      '[6.82] body and report are coupled: report imports what body changes, so body merges first',
      '[6.82] rename and body are coupled: body edits a file rename moves, and rename imports it at its new path',
      '[6.82] a gap the coupling walk meets in the merge makes the pair unproven unless the merge\'s rule file acknowledges it',
      '[6.82] cyc-a and cyc-b break together: a cycle between src/lib and src/fmt exists only in the merge',
      '[6.82] hub-a and hub-b are coupled by the file they share, and CHANGELOG.md is a hub',
      '[6.82] a pair that conflicts is still checked for coupling and its merge checks are unproven',
      '[6.82] the analysis is deterministic: the same input gives the same report',
      '[6.82] a heads-up note stays within NOTE_MAX_WORDS and says how many more',
      '[6.82] a cycle in the merge order is broken inside the cycle, never at a lane that only consumes it',
      '[6.82] a scan gap on a changed file is unproven with its citation at the lane that holds it',
    ],
  },
  {
    id: '6.83',
    name: 'lanes over a repository and over planned scopes, leaving no trace',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.83] lanesForRepository compares refs against their merge base and leaves no worktree or ref behind',
      '[6.83] lanesForRepository refuses a missing base, too few or duplicate refs, and unrelated histories',
      '[6.83] planned scopes report overlap and coupling at the base, and say no merge was checked',
      '[6.83] a lane that is the base itself is warned about, not silently independent',
      '[6.83] no refs and no scopes says to name them, and scope globs take backslashes',
    ],
  },
  {
    id: '6.84',
    name: 'mirofy lanes on the command line (text, JSON, Markdown, --ci, exit 2 on bad input)',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.84] mirofy lanes prints the pairs in text, JSON and Markdown, deterministically, and exits 0',
      '[6.84] mirofy lanes --ci exits 1 when a pair conflicts or breaks together',
      '[6.84] mirofy lanes refuses bad input with exit 2 and leaves nothing behind',
    ],
  },
  {
    id: '6.85',
    name: 'lanes --prove runs the command on each side and on the merge, and skips a side that reaches no tests',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-proof.test.mjs',
    testTitle: [
      '[6.85] proof shows rename and report break together: each passes alone, the merge fails',
      '[6.85] proof skips a side that reaches no tests instead of running the command with no arguments',
      '[6.85] {tests} expands to the given paths, each quoted for the platform shell',
    ],
  },
  {
    id: '6.86',
    name: 'lanes --prove leaves shared directories intact, stops a command at --timeout, and refuses bad flags',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-proof.test.mjs',
    testTitle: [
      '[6.86] a shared directory survives the run with its contents intact',
      '[6.86] a command that runs past --timeout is stopped and reported as timeout',
      '[6.86] mirofy lanes refuses --prove flags it cannot honour with exit 2',
      '[6.86] an interrupt in the middle of a run leaves the shared directory intact',
      '[6.86] a stale checkout that still holds a link is pruned without touching the linked directory',
    ],
  },
  {
    id: '6.87',
    name: 'lanes --test-pattern names which files count as tests, so {tests} expands to them',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-proof.test.mjs',
    testTitle: [
      '[6.87] --test-pattern names which files count as tests, so {tests} expands to them instead of skipping',
      '[6.87] mirofy lanes --test-pattern is repeatable, listed in usage, and refuses a missing value with exit 2',
    ],
  },
  {
    id: '6.88',
    name: 'only scan gaps that can hide an import leave a lanes pair unproven',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.88] a computed route path on a changed file does not leave a pair unproven; a computed import specifier does',
      '[6.88] hidesImports is false only for route reasons; every import, parse and unclosed-literal reason counts',
      '[6.88] a changed file that is not analysed and has only a route gap is still listed as notRead',
    ],
  },
  {
    id: '6.89',
    name: 'impact reports changed-file-gaps only for gaps that can hide an import',
    origin: 'N',
    phase: 'P5',
    proof: 'impact.test.mjs',
    testTitle: '[6.89] a changed file with only a computed route path has no changed-file-gaps; a computed import specifier does',
  },
  {
    id: '6.90',
    name: 'lanes judges each lane by its own changes, as it would land on the base',
    // Lanes once measured every lane from the merge base of all refs, so a
    // lane that forked later counted the base's drift as its own changes
    // (one real pull request: 10 files of its own, 291 counted). Now a lane's
    // changes run from its own fork point, it is scanned merged onto the base
    // tip, a lane that conflicts with the base by itself leaves its pairs
    // unproven (never a conflict with the other lane), and Proof runs on the
    // landed states. Lanes that already contain the base are unchanged.
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.90] lanes that fork from different points of the base are judged on their own changes, not the base\'s drift',
      '[6.90] a lane that does not land cleanly on the base makes its pairs unproven, naming it, and is never a conflict with the other lane',
      '[6.90] a text conflict between two lanes\' own edits is still a conflict when they fork from different points',
      '[6.90] proof runs each lane as it lands on the base, and the merge of the landed states',
      '[6.90] a lane the base already contains lands as the base, is warned about, and its pair merge is the other lane itself',
      '[6.90] a pair with a lane that does not land is unproven even when it is coupled, and the coupling is still listed',
    ],
  },
  {
    id: '6.91',
    name: 'lanes: a file both lanes change makes the pair at least coupled',
    // Two branches that edit one file, merge cleanly and share no import were
    // called independent. A replay on pmndrs/zustand found two such pairs that
    // later needed rework on that file. A non-empty overlap now makes a pair
    // coupled (conflict and breaks-together still win; a lane that does not
    // land still makes it unproven), and the views name the shared files.
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: '[6.91] a file both lanes change makes the pair coupled, with no import link, and the views name the file',
  },
  {
    id: '6.92',
    name: 'lanes: merge-check wording, shared files in lane notes, and Markdown paths that cannot break out',
    // The "first merged onto it" sentence was written for a lane that did not
    // land at all. It is now written only when a lane landed through a merge.
    // A lane note names the files another lane also changes. Every path in the
    // Markdown view is a code span whose fence is longer than any backtick run
    // inside it, so a path cannot break out or become a mention.
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.92] the merge-check sentence about lanes first merged onto the base is written only when a lane really landed through a merge',
      '[6.92] a lane note names the files another lane also changes, within the word limit',
      '[6.92] the Markdown view renders every path as a code span that no path can break out of, and no path becomes a mention',
    ],
  },
  {
    id: '6.93',
    name: 'lanes: Markdown places each name where it is built and never searches finished prose',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.93] a proof line puts each command in one code span even when it names a changed file',
      '[6.93] a lane named like a common word is code-spanned only where it is a lane, never inside other prose',
      '[6.93] a path is never matched inside a longer path that starts with it',
    ],
  },
  {
    id: '6.94',
    name: 'lanes hands the map the base model and each changed file\'s component, leaving the report unchanged',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-map.test.mjs',
    testTitle: [
      '[6.94] lanesForRepository hands the drawing the base model and the component of every changed file, and the report is unchanged',
      '[6.94] planned scopes are drawn from the base too, with letters in the order the scopes are given',
      '[6.94] a lane that changes only files no component owns maps them to no component, never to a guessed one',
    ],
  },
  {
    id: '6.95',
    name: 'the lanes map draws changed components first under a budget, marks collisions and places links on base relationships, and names what it cannot draw',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-map.test.mjs',
    testTitle: [
      '[6.95] a component two lanes change is one collision node carrying both letters',
      '[6.95] a coupling link is placed on the base relationship it runs along, and one inside a single component is listed, not drawn',
      '[6.95] the budget keeps changed components first and names every one it cannot draw',
      '[6.95] eight lanes get eight letters, in the order given, whatever order the report lists them',
      '[6.95] a lane that changes no component is reported off the map with its files, and an all-off-map run draws nothing',
      '[6.95] the selection is deterministic and ignores the order of the model\'s arrays',
      '[6.95] a file only a lane\'s own scan owns is drawn as that lane\'s, never the base\'s, and the model comes out sorted and labelled',
    ],
  },
  {
    id: '6.96',
    name: 'lanes map marks: a letter, a line style and a shape per lane, collisions and links named, contrast-measured, escaped and translated',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-map.test.mjs',
    testTitle: [
      '[6.96] every lane mark is a letter and a line style as well as a colour, and lanes past the fourth reuse a colour with a dashed outline and a square badge',
      '[6.96] a collision node says so in its accessible name, its outline and a glyph, and a link edge carries both letters',
      '[6.96] the lane marks clear WCAG AA against every preset canvas in both themes',
      '[6.96] every lanes string is translated in all 12 locales',
      '[6.96] names and labels with HTML specials are escaped everywhere on the page',
      '[6.96] a page with nothing to draw still holds the pairs table and says why there is no diagram',
      '[6.96] a conflicting pair is tabled with its conflicted files and no merge result, and the merge order says to rebase',
      '[6.96] the page states which Proof commands ran where, with each exit code and the escaped tail of their output',
    ],
  },
  {
    id: '6.97',
    name: 'mirofy lanes --format html writes one offline page of the base architecture with each lane lettered, refs and scopes alike',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-map.test.mjs',
    testTitle: [
      '[6.97] mirofy lanes --format html writes one offline page: the base drawn, each lane lettered in the order given, pairs tabled',
      '[6.97] mirofy lanes --format html draws planned scopes from the base, and a conflicting pair with no merge',
      '[6.97] html-only flags are refused without --format html, and a bad --budget, --theme or --lang exits 2',
      '[6.97] --lang renders the lanes page in that locale, right to left for Arabic, with the diagram kept left to right',
      '[6.97] mirofy lanes --json is unchanged by the map: no drawing data in the report',
      '[6.97] a verdict with no translation is shown as written, a lane named __proto__ prints no [object Object], and a missing base ref does not print the sha twice',
    ],
  },
  {
    id: '6.98',
    name: 'lanes and lanes_plan over MCP: structural only, never a command, unproven stated in the text',
    origin: 'N',
    phase: 'P5',
    proof: 'lanes-map.test.mjs',
    testTitle: [
      '[6.98] lanes and lanes_plan are advertised, structural only, and say they never run a command',
      '[6.98] lanes over MCP answers from the repository with gaps and unproven pairs in the text, and refuses a command',
      '[6.98] lanes_plan turns named globs into planned scopes, keeps their order, and takes backslashes',
      '[6.98] an agent-sent glob cannot stall the server: globs match without backtracking, meaning what they meant, and a glob over 512 characters is refused',
    ],
  },
  {
    // A claim is a statement about the architecture -- "ui does not reach
    // db", "app imports lib", "no cycle in core" -- answered from the scan
    // with assert's three outcomes. A claim about a component or file that
    // does not exist rejects the whole set: `no-path payments -> db` with no
    // `payments` would hold forever. `calls` is accepted and always
    // unproven, because there is no call graph to check it against.
    id: '6.99',
    name: 'structured claims: imports, dependencies, paths and cycles answered pass, fail or unproven with citations, and a claim about nothing is an error',
    origin: 'N',
    phase: 'P5',
    proof: 'claims.test.mjs',
    testTitle: [
      '[6.99] a claims file is read strictly: nine kinds, unknown fields and kinds refused, ids derived and unique',
      '[6.99] imports passes with every import line cited, at file and component level, and a glob endpoint goes through compileGlob',
      '[6.99] a claim naming a component or file that does not exist is an error, never a pass or a fail',
      '[6.99] a negative claim with an unread file in reach is unproven and names the gap, and passes only when the gap is acknowledged with a reason',
      '[6.99] path-exists and no-path answer with the cited chain, depends-on reads one relationship, and no-cycle is restricted to a selector',
      '[6.99] calls is always unproven and says Mirofy has no call graph, whatever the code holds',
      '[6.99] two hundred claims over a scan of 90,000 imports answer in under two seconds (six on CI, best of three), each claim reading only its own edges, component by component and file by file',
      '[6.99] the claims report is deterministic and never counts unproven as passing',
      '[6.99] path-exists and no-path with a file endpoint walk the imports file by file, in a one-package repository and through a chain that leaves its component and comes back',
      '[6.99] a file endpoint or scope over files no import reader reads is unproven and names them, never a fail',
      '[6.99] asset and data files count as read and importing nothing, so a file walk through an imported stylesheet answers, while a .vue file stays unread',
      '[6.99] a file with no extension is unread unless it is a known non-code name, so a bin script that requires the code holds a walk back',
      '[6.99] a component path-exists or no-path is held back by an unread .vue or .mdx file a component owns and by an import the scan could not resolve, each named',
      '[6.99] what no reader followed holds a component path or cycle answer back only in the components the tail reaches',
    ],
  },
  {
    // A missing route, package or service is the claim's answer, but only
    // where the reader's silence is evidence. The route reader knows six
    // receivers and composes no mount prefix, so route-exists never fails. A
    // Compose service that set only `environment:` used to produce no fact,
    // so each service is now declared with the line of its key, and a service
    // is absent only when every Compose file in the tree was read cleanly.
    id: '6.100',
    name: 'claims about routes, packages and Compose services: cited when found, unproven when absence is not evidence, and a service declared with its line',
    origin: 'N',
    phase: 'P5',
    proof: 'claims.test.mjs',
    testTitle: [
      '[6.100] the Compose reader records each service it declares, with the line of its key',
      '[6.100] service-exists passes with the line, fails only when every Compose file in the tree was read cleanly, and is unproven otherwise',
      '[6.100] route-exists never answers fail: it passes on a registration as written and is unproven when none is read',
      '[6.100] uses-package passes on an import of the package or a subpath, cites the line, and fails only with no gap that could hide an import',
      '[6.100] a Compose file that includes others, or a service that extends one, is a gap, so service-exists answers unproven, not fail',
      '[6.100] uses-package answers unproven, not fail, where a reader shortens the names it records or spells them otherwise: Java, .NET and PHP',
      '[6.100] uses-package answers unproven, not fail, for a Python or Ruby name the reader did not record, since a distribution or gem name is not what the code imports',
      '[6.100] a uses-package pass names the specifier the scan recorded, so a match in another ecosystem shows',
      '[6.100] a Compose file holding a second YAML document is a gap, so a service in either document is never a false fail',
      '[6.100] a claim between Compose services is held back by a gap in a Compose file, though no component owns that file',
      '[6.100] a repository- or component-scoped uses-package is unproven when the scope holds source no reader opens, naming those files, and a definite answer otherwise',
      '[6.100] a Python or Ruby file makes only a name that could be its distribution or gem unproven, and only when it imports a package at all',
      '[6.100] uses-package is unproven over .mdx and notebook source and over a file: scope holding files no reader opens, and a repository-wide answer is the same in any claim order',
    ],
  },
  {
    // `mirofy claims <file|->` and the MCP tool `check_claims` are one engine
    // behind two doors. Without --ci the command reports and exits 0; with
    // --ci a failed claim, and an unproven one unless --allow-unproven, exits
    // 1, and input it cannot read exits 2. A claim file or an agent supplies
    // every string it reads, so each is refused (control characters, length,
    // unknown field, count, a command argument) or rendered inert in text,
    // Markdown and JSON.
    id: '6.101',
    name: 'mirofy claims and check_claims over MCP: one engine, cited outcomes, --ci gating, hostile input refused or inert',
    origin: 'N',
    phase: 'P5',
    proof: 'claims.test.mjs',
    testTitle: [
      '[6.101] mirofy claims reads a file or stdin, prints each outcome with its citations, and exits 0 without --ci',
      '[6.101] --ci exits 1 on a failed claim and on an unproven one unless --allow-unproven, and 2 on claims it cannot read',
      '[6.101] --format json and markdown carry the same results, and hostile strings stay inert',
      '[6.101] check_claims over MCP answers from the session model with the unproven line in the text, and refuses an unknown component',
      '[6.101] an agent-sent glob in a claim is bounded: 512 characters at most, matched without backtracking',
      '[6.101] a rule file that is not a JSON object is refused with exit 2 naming it, never a crash',
    ],
  },
  {
    // The change receipt: one artefact for one change, built from the two
    // scans `impact` already makes (one per side). The delta, the reach, the
    // rules crossed (the head's rule file on both sides, the baseline beside
    // it applied and named) and the claims at the head, each cited. Proof runs
    // the user's own command on the base and on the head; the index or the
    // working tree becomes a dangling commit through a temporary index, so
    // the user's index, tree, refs and worktree list are as they were.
    id: '6.102',
    name: 'the change receipt: delta, reach, rules crossed and claims for the working tree, the index or a range, and Proof on a dangling snapshot, the checkout untouched',
    origin: 'N',
    phase: 'P5',
    proof: 'receipt.test.mjs',
    testTitle: [
      '[6.102] a receipt of a range carries the delta, the reach, the rules crossed and the claims, each cited at the head commit',
      '[6.102] the default receipt reads the working tree with untracked files and leaves the index, the tree and the refs untouched',
      '[6.102] --staged reads only the index, and a staged edit and an unstaged one to the same file are told apart',
      '[6.102] a baseline beside the rules marks a crossed rule\'s violation as known, and the receipt names the file it applied',
      '[6.102] Proof runs the user\'s command on the base and on a snapshot of the working tree, never in the checkout, and the snapshot is a dangling commit',
      '[6.102] a range is base..head or base...head, and a bad range, staged with a range, or an unusable Proof setting is refused before anything is scanned',
      '[6.102] a working tree with nothing changed is a receipt that says so, not an error',
      '[6.102] a rule about a component the change adds is judged at the head only, and one about a component it removes is crossed because it no longer applies',
      '[6.102] a rule the receipt cannot evaluate is refused naming it: an unknown kind, a missing limit, or a selector that matches nothing on either side',
      '[6.102] the Proof snapshot writes nothing beside the index with core.splitIndex on, leaves the receipt\'s own outputs out as literal paths, and names no scratch path when cleanup fails',
      '[6.102] the Proof verdict compares two completed runs only, and rules cross and improve in the order pass, unproven, fail',
      '[6.102] a rule about a component the change adds is crossed when the head does not show it holds, and stays unchanged with a note only when it passes there',
      '[6.102] the receipt\'s own output and a shared directory whose names start with two dots are still inside the repository',
      '[6.102] a baseline applied at the head leaves a rule about a removed component crossed as not-evaluable, and --ci stops on it',
      '[6.102] a violation that grows from the base to the head is crossed with its size at the base, and the gate stops on it as assert --baseline does',
      '[6.102] a change that edits its own gate says so in every format, and the gate stops on a removed rule file, a removed rule or an edited baseline unless allowed',
      '[6.102] a head Proof run skipped because the change reaches no test does not stop the gate, while one skipped for a path the shell cannot take still does',
      '[6.102] the Proof snapshot installs no signal handler, so an interrupt is never swallowed while git runs',
      '[6.102] Proof output names the temporary checkout <checkout>, never its path, and Markdown shows the output of runs that did not pass',
      '[6.102] a --baseline inside the repository that the change touches gates as the default one does, adopting rules with their baseline only warns, and removing the applied baseline stops the gate',
      '[6.102] a rule file or a --baseline inside the repository but outside the directory the receipt runs in is still part of the gate',
    ],
  },
  {
    // The receipt as a command and as an MCP tool. Text by default, JSON as the
    // engine returns it, and Markdown for a pull-request description, which is
    // re-rendered with shorter lists until it fits a body and stays inert with
    // hostile names. --ci exits 1 on a failed claim, a new or grown rule
    // violation, a rule that no longer applies, a change that edits its own
    // gate (unless --allow-gate-changes) or a failing Proof run at the head. Over MCP the
    // receipt is structural only: a command an agent sends is refused before
    // the host is called, and the host forces Proof off.
    id: '6.103',
    name: 'mirofy receipt as text, JSON and a pull-request description with --ci gating, and receipt over MCP structural only',
    origin: 'N',
    phase: 'P5',
    proof: 'receipt.test.mjs',
    testTitle: [
      '[6.103] mirofy receipt prints the change as text by default and as a pull-request description with --format markdown',
      '[6.103] --ci exits 1 on a failed claim, a new rule violation or a failing Proof run at the head, and 0 when every check holds',
      '[6.103] a gate file git ignores is not part of the change: a working-tree receipt neither warns nor stops on it',
      '[6.103] the markdown receipt fits a pull-request body however large the change, and stays inert with hostile names',
      '[6.103] receipt flags are checked: html-only flags, --staged with --range, --setup without --prove, and unknown flags exit 2',
      '[6.103] receipt over MCP is structural only: it refuses a command, never passes one to the host, and says how to run Proof',
      '[6.103] the same change gives the same receipt from the CLI and over MCP',
      '[6.103] --prove with --ci fails when the head gave no result (no snapshot could be made) unless --allow-unproven, and not when the change reaches no test or only the base did not complete',
      '[6.103] mirofy mcp answers receipt from the repository it stands in, naming the origin without credentials as mirofy receipt does',
      '[6.103] --ci stops on a change that edits its own gate unless --allow-gate-changes, the warning reaches every format, and receipt over MCP takes no such argument',
      '[6.103] a rule file that is not a JSON object exits 2 naming it, an absolute --rules inside the repository is read on each side and printed relative to it, and --baseline with no rule file at the head says it was not applied',
    ],
  },
  {
    // The receipt as one offline page. The delta is drawn exactly as `delta`
    // draws it (one union, every change a glyph and a line style), and under
    // it the changes, the reach, the rules crossed, the claims, Proof when it
    // ran, the gaps, the warnings and the commits, each a table or a list.
    // An unchanged architecture is not drawn and the page says so. Outcomes
    // are a glyph and a word, every repository- or claim-supplied string is
    // escaped, every string is in all 12 locales, and the page's own output
    // file is never part of the change it describes.
    id: '6.104',
    name: 'mirofy receipt --format html: one offline page of the change, drawn as a delta, translated, escaped, outcomes as glyph and word',
    origin: 'N',
    phase: 'P5',
    proof: 'receipt.test.mjs',
    testTitle: [
      '[6.104] mirofy receipt --format html writes one offline page: the delta drawn, and reach, rules, claims and gaps tabled',
      '[6.104] a receipt page with nothing to draw still holds every table and says why',
      '[6.104] every receipt string is translated in all 12 locales, and Arabic reads right to left with the diagram left to right',
      '[6.104] claim ids, rule reasons, file names and Proof output on the receipt page are escaped everywhere',
      '[6.104] a Proof run on the receipt page reads as a glyph and a translated word, and table code stays on one line',
      '[6.104] a violation that grew since the base shows its size there on the page, in the language of the page',
    ],
  },
  {
    id: '6.105',
    name: 'line-keeping readers: a YAML subset and JSON with comments, every key and value with its line, anything outside the subset a gap at its line',
    // Autorun cites a line for every fact. `JSON.parse` and a YAML library both
    // throw the line away, and neither reads what editors and workflow authors
    // actually write (comments, trailing commas, anchors), so two positional
    // readers keep it. They read a subset on purpose, with no dependency, and
    // turn what they cannot read into a gap naming its line rather than guess.
    origin: 'N',
    phase: 'P5',
    proof: 'autorun-readers.test.mjs',
    testTitle: [
      "[6.105] the YAML reader keeps every node's line: block mappings and sequences, quoted and plain scalars, flow collections on one line",
      '[6.105] literal and folded block scalars keep their text exactly, a hash sign inside them included, with chomping and indentation indicators',
      '[6.105] anchors, aliases, merge keys, tags, a second document and a flow collection over several lines are gaps naming the line, and the rest is read',
      '[6.105] the JSONC reader reads comments and trailing commas and gives every key and value its line',
      '[6.105] malformed JSON, CRLF files, a byte-order mark and 10,000 levels of nesting give a line, never a crash',
    ],
  },
  {
    id: '6.106',
    name: 'the autorun reader: hooks, MCP servers, tasks, devcontainer commands, install scripts, git hooks, workflow events and steps, and permission grants as cited facts, anything unread a gap with its line',
    // A checkout starts things nobody typed. Each is a statement in a file with
    // a line, so each is one config-derived fact; what the reader cannot read
    // (a YAML construct outside its subset, broken JSON, an oversized file, a
    // link) is a gap naming its line, and the rest of the file is still read.
    // The adapter is not in ADAPTERS: autorun is asked for, so every default
    // scan and digest stays byte-identical.
    origin: 'N',
    phase: 'P5',
    proof: 'autorun-adapter.test.mjs',
    testTitle: [
      '[6.106] agent settings: hooks by event with matcher and command, allow-lists, modes and MCP servers, each on its own line',
      '[6.106] workflows: pull_request_target, schedule crons, write permissions, every run step and every action reference',
      '[6.106] devcontainer string, array and object commands, initializeCommand marked as running on the host, folder-open tasks and automatic-task settings',
      '[6.106] git hooks from husky, .githooks, lefthook and pre-commit, and package lifecycle scripts at every package the walk finds',
      '[6.106] what autorun cannot read is a gap with its line: unsupported YAML, broken JSON, an oversized file, a symbolic link',
      '[6.106] facts are config-derived runs-automatically and grants-permission statements with the file and line, nothing else, in a stable order',
      '[6.106] files git ignores are not read and are listed as ignored, and node_modules is never walked',
    ],
  },
  {
    id: '6.107',
    name: 'hidden Unicode in agent instruction files and autorun files: bidi, zero-width, tag and variation-selector code points with line, column, and tag payloads decoded',
    // An instruction file is part of an agent's prompt, and a reviewer reads
    // it rendered. Tag characters spell ASCII no editor shows; bidi controls
    // reorder what is displayed; zero-width characters and variation selectors
    // hide inside words. Reported per run with line, column and code points,
    // a tag run with the text it spells. U+FE0E and U+FE0F (emoji
    // presentation) and a leading byte-order mark are ordinary and not reported.
    origin: 'N',
    phase: 'P5',
    proof: 'autorun-adapter.test.mjs',
    testTitle: [
      '[6.107] bidirectional controls, zero-width characters, tag characters and variation selectors are found with line, column and code point',
      '[6.107] a tag-character payload is decoded to the ASCII it spells, a leading byte-order mark and emoji presentation selectors are not reported',
      '[6.107] instruction files are searched wherever agents read them, plus every file the autorun reader read',
    ],
  },
  {
    id: '6.108',
    name: 'autorun attribution by git blame and the opt-in autorun scan: commit, author and date per cited line, uncommitted lines said, default scans byte-identical, the model unchanged',
    // Each cited line is attributed by one `git blame --porcelain` call per
    // file, dated in the author's own time zone, never carrying an e-mail
    // address; a line not committed yet says so rather than showing the
    // wall-clock time git fills in. The reader is opt-in for the scan
    // (`scanRepository({autorun})`, `scan --autorun`, `map --autorun`, or a
    // `no-new-autorun` rule in the root rule file), so every default scan,
    // graph and coverage file is byte-identical and the derived model is
    // unchanged.
    origin: 'N',
    phase: 'P5',
    proof: 'autorun.test.mjs',
    testTitle: [
      '[6.108] each cited line is attributed to its commit, author, date and summary by git blame, and an uncommitted line says not committed',
      '[6.108] attribution is skipped with --no-blame, said once outside a git repository, and said once for an untracked file',
      '[6.108] scanRepository adds autorun only when asked: the default scan, its graph and its coverage are byte-identical',
      '[6.108] scan --autorun writes the facts, the gaps and the autorun inventory into the evidence graph, and the derived model is unchanged',
    ],
  },
  {
    id: '6.109',
    name: 'rule no-new-autorun: every trigger and grant a violation, fingerprinted by file, kind and command so a baseline adopts it, unproven without an autorun scan, and crossed in a receipt',
    // Every automatic trigger and permission grant in the rule's lanes is a
    // violation, one per fingerprint (file, kind, event, name, detail and
    // command, whitespace normalised, no line), so a baseline adopts today's
    // and a moved, reflowed or CRLF line does not churn it, while a new
    // trigger fails and another copy of a known one grows. Without an autorun
    // scan, or over an autorun gap that can hold one of its lanes, the rule is
    // unproven; autorun gaps never make any other rule or claim unproven. The
    // receipt scans autorun on both sides when the head's rule file asks, and
    // every printer shows the violation as its file, line, trigger and command.
    origin: 'N',
    phase: 'P5',
    proof: 'autorun.test.mjs',
    testTitle: [
      '[6.109] no-new-autorun fails on every trigger and permission grant, restricted to the lanes named, each violation cited',
      "[6.109] a baseline accepts today's triggers by file, kind and command, not by line, so moving or reflowing a line does not churn it and a new trigger fails",
      '[6.109] no-new-autorun is unproven without an autorun scan or with an autorun gap in its lanes, and autorun gaps never make another rule unproven',
      '[6.109] a receipt reports a postinstall the change adds as a crossed no-new-autorun rule, scanning autorun on both sides because the rule asks',
      '[6.109] assert, SARIF, MCP assert and the pull-request report print an autorun violation as its file, line, trigger and command',
    ],
  },
  {
    id: '6.110',
    name: 'mirofy autorun as text, JSON and Markdown with --ci on hidden Unicode, and autorun over MCP: lanes, citations, attribution, every repository string inert',
    // The command prints each lane's triggers with the line that makes them
    // true, the commit that wrote it and what the file says it runs, then the
    // hidden Unicode and the gaps; JSON is the report itself, deterministic,
    // and Markdown fits a pull-request body. --ci fails only on hidden Unicode.
    // A command, an escape sequence or a bidi control in the repository is
    // written out as an escape in every format. Over MCP the host reads, a
    // command argument is refused, and the answer is text or Markdown plus JSON.
    origin: 'N',
    phase: 'P5',
    proof: 'autorun.test.mjs',
    testTitle: [
      "[6.110] mirofy autorun prints each lane's triggers with citation, command and attribution, then hidden Unicode and gaps",
      '[6.110] --format json is deterministic and sorted, and markdown starts with its marker and fits a pull-request body',
      '[6.110] --ci exits 1 on hidden Unicode only, never on triggers alone, and flags are checked',
      '[6.110] commands and payloads from the repository stay inert: control characters, ANSI escapes and bidi controls are escaped in text and markdown',
      '[6.110] autorun over MCP reads through the host, refuses a command argument, and answers text or markdown with the JSON',
    ],
  },
  {
    id: '6.111',
    name: 'mirofy autorun --format html: one offline map of the lanes, hidden Unicode first and shown as code points, translated, escaped, glyph and word',
    // The page is the report, laid out: the hidden Unicode first with each code
    // point written as text, a strip of triggers per lane, the seven lanes in
    // order with every trigger cited, its command and who wrote it, then the
    // gaps, the ignored files and the claim. It loads nothing, adds no colour
    // token, writes a glyph beside every word, is translated in all 12 locales
    // (Arabic right to left, code left to right) and escapes every string the
    // repository supplied, a long command collapsing to its first 200 characters.
    origin: 'N',
    phase: 'P5',
    proof: 'autorun.test.mjs',
    testTitle: [
      '[6.111] mirofy autorun --format html writes one offline page: lanes in order, each trigger cited with its command and attribution',
      '[6.111] hidden Unicode leads the page and shows each code point as text, never the character',
      '[6.111] every autorun string is translated in all 12 locales, and Arabic reads right to left with code left to right',
      '[6.111] commands, paths and names on the autorun page are escaped everywhere, and long commands are collapsed',
      '[6.111] repository names stay left to right in Arabic cells, cites break only before the revision, and the three invisible-character patterns agree',
    ],
  },
  {
    id: '6.112',
    name: 'the Mermaid importer reads every flowchart link with its line and kind, chains and & groups expanded, an arrow inside a quoted label not a link, nested subgraphs kept',
    // `verify` needs to know which line each arrow is on and what kind of link
    // it is. The importer reads a flowchart character by character, skipping
    // quoted text and node shapes, so `a --> b --> c` gives two edges, `d & e
    // --> f` gives two, and `A["x --> y"]` stays one box. Undirected and
    // bidirectional links are read and kinded; `--x` and `--o` stay gaps.
    origin: 'N',
    phase: 'P5',
    proof: 'verify-import.test.mjs',
    testTitle: [
      '[6.112] every flowchart link is read with its line and kind: directed, undirected and bidirectional',
      '[6.112] chains and & groups give one edge per pair, labels are read in every link form, and an arrow inside a quoted label is not a link',
      '[6.112] import keeps its document and gaps: links it cannot read stay gaps with their line, subgraphs nest, other diagram kinds have no flow',
      '[6.112] a link with an arrowhead before x or o is an edge, text after a bare id or a broken node is a gap',
      '[6.112] a 200,000-character line of unclosed labelled openers is read in linear time',
      '[6.112] & groups are bounded: a line drawing over 1,000 links, and every link line past 20,000 links in a block, is a gap with the reason, in bounded time',
      '[6.112] a trailing statement ; is read as Mermaid reads it, a shaped node whose id holds a space is a gap, and text after an accDescr block is a gap',
      '[6.112] a node line whose quotes do not pair, or whose label holds quotes around a link, is a gap, never one box swallowing a link',
    ],
  },
  {
    id: '6.113',
    name: 'verify reads every mermaid block of a file with its starting line and matches each box to a component by mapping, exact id, normalised name or path segment, ambiguity listed with its candidates',
    // Each arrow of a diagram is cited as `<file>:<line>`, so a Markdown file
    // is read for its fenced mermaid blocks (CommonMark fences, indentation
    // and front matter kept out, an unclosed fence read to the end and said)
    // and a box is matched to a component by the mapping file first, then its
    // exact id, its normalised name, then a segment of its directory. Two
    // components by one rule are listed, never guessed between; a stale
    // mapping is refused by name.
    origin: 'N',
    phase: 'P5',
    proof: 'verify.test.mjs',
    testTitle: [
      '[6.113] every mermaid block of a Markdown file is found with its starting line, front matter and list indentation kept out, CRLF read',
      '[6.113] an unclosed fence is read to the end of the file and said, a .mmd file is one block from line 1, and other files are refused',
      '[6.113] a large Markdown file is read in linear time',
      '[6.113] boxes match by the mapping file first, then exact id, then normalised name, then path segment',
      '[6.113] a box several components match by one rule is ambiguous with every candidate, and a box nothing matches is unmatched',
      '[6.113] the mapping file is checked: unknown fields, another schema version, a value that is not a component id or null, and a component that does not exist are refused by name',
      '[6.113] a mermaid fence inside a block quote or indented beyond 3 spaces is a file gap at its line, so the status cannot be matches, found in linear time',
    ],
  },
  {
    id: '6.114',
    name: 'verify judges each arrow through the claims engine: proven within --depth hops with cited hops, contradicted only with no path and nothing unread, unproven with the reason, and the dependencies the diagram leaves out',
    // An arrow `A --> B` is the claim "A depends on B", checked by the claims
    // engine's own path-exists: within --depth hops it is proven, with the
    // chain and one citation per hop; a longer path is unproven (indirect),
    // never contradicted; contradicted needs both boxes matched, no path at
    // any length and no unread file in reach, and names the reverse path when
    // the arrow is drawn backwards. Undirected and bidirectional links are
    // listed, never judged. Model relationships between drawn boxes that no
    // arrow shows are listed as omitted, with their citations.
    origin: 'N',
    phase: 'P5',
    proof: 'verify.test.mjs',
    testTitle: [
      '[6.114] an arrow is proven by a dependency path within --depth hops, with the chain and one citation per hop, and a longer path is indirect, never contradicted',
      '[6.114] an arrow is contradicted only with both ends matched, no path at any length and nothing unread in reach, and one drawn backwards names the reverse path',
      '[6.114] unmatched, ambiguous and same-component ends are unproven with their candidates, and undirected, bidirectional and outside links are listed, never judged',
      '[6.114] real dependencies between drawn boxes that the diagram leaves out are listed with their citations',
      '[6.114] every block is reported with its starting line: a sequence diagram is not checkable, unread lines carry their file line, styling lines are display only',
      '[6.114] an unread .vue or .mdx file a component owns holds a contradiction back: the arrow is unproven, blocked, naming the file',
      '[6.114] only what the tail reaches holds a contradiction back: a .vue file or an unresolved import elsewhere leaves the arrow contradicted',
      '[6.114] an import the scan could not resolve, a path alias, holds a contradiction back, cited at its line, over the working tree and over an existing scan',
      '[6.114] the canonical ; style is judged arrow by arrow, and an arrow after an accDescr block is an unread line, never display',
    ],
  },
  {
    id: '6.115',
    name: 'verify output: text and Markdown with every arrow cited, the diagram redrawn with verdict colours, glyphs and omitted dependencies, a deterministic badge, every diagram string escaped',
    // The report as text, Markdown, a redrawn flowchart and an SVG badge, all
    // pure functions of the report. Every arrow is listed with its verdict,
    // its diagram line and its code citations. The redraw keeps the diagram's
    // node ids, shapes and subgraphs, labels each arrow with a glyph and a
    // word, colours it from the viewer's palette and adds the omitted
    // dependencies dashed. Labels, ids, link text and the source path come
    // from a repository, so each format escapes them its own way: a label
    // cannot leave its quotes, add a click, a style or a %%{ directive, or
    // carry a control or bidirectional character raw. The badge is the same
    // bytes for the same report.
    origin: 'N',
    phase: 'P5',
    proof: 'verify.test.mjs',
    testTitle: [
      '[6.115] the redrawn diagram keeps every node id and label, colours each arrow by its verdict and adds omitted dependencies dashed',
      '[6.115] a hostile label cannot leave its quotes or add a directive, a click or a style to the redrawn diagram',
      '[6.115] text and markdown list every arrow with its verdict, its diagram line and its code citations, every diagram string inert',
      '[6.115] the badge names the commit last matched, or how many arrows are contradicted, in the same bytes every time',
      '[6.115] a node whose id the flow lexer reads as a keyword is renamed and its label keeps its braces inside the quotes',
      '[6.115] the Markdown table shows the detail of each arrow, its candidates and the acknowledgements a contradiction rests on, and a huge report still ends with the claim',
    ],
  },
  {
    id: '6.116',
    name: 'mirofy verify over the repository: the working tree scanned in place, cited at its commit when clean, text, JSON, Markdown and Mermaid output, a badge, --ci on a contradicted arrow, --model and --graph, bad input refused',
    // The command: the working tree is scanned in place and the diagram
    // checked against it. Citations name the HEAD commit only when the tree
    // differs from it in nothing but the files the command reads or writes
    // (the diagram, the mapping file, --out, --badge), and say working-tree
    // otherwise. Every output format, the badge written whatever the format,
    // files written only once the report is complete and the same bytes on a
    // second run. --ci exits 1 only on a contradicted arrow. --model and
    // --graph check against an existing scan. Every input it cannot read exits
    // 2 with the reason and writes nothing, and no path or diagram string in a
    // message reaches the terminal raw.
    origin: 'N',
    phase: 'P5',
    proof: 'verify.test.mjs',
    testTitle: [
      '[6.116] mirofy verify scans the repository in place and prints each arrow with its verdict and citations',
      '[6.116] --ci exits 1 on a contradicted arrow and 0 when every arrow is proven or unproven',
      '[6.116] --out, --badge and --format mermaid write their files without changing what is scanned, and a changed file is cited as the working tree',
      '[6.116] --model and --graph check against an existing scan, and every bad input exits 2 with the reason and writes nothing',
    ],
  },
  {
    id: '6.117',
    name: 'verify_diagram over MCP: Mermaid text checked against the session scan, read-only, commands and unknown arguments refused, diagram text inert',
    // The MCP tool: the arrows of Mermaid text sent by the agent are judged
    // against the scan the session already holds, and the answer is the text
    // and the JSON report. A command and an unknown argument are refused
    // before anything else, a session without an evidence graph and a stale
    // mapping are tool errors, and nothing is written or run. Labels, ids and
    // link text come back escaped in both parts.
    origin: 'N',
    phase: 'P5',
    proof: 'verify.test.mjs',
    testTitle: [
      '[6.117] verify_diagram checks Mermaid text against the session scan and answers the text and the JSON report',
      '[6.117] verify_diagram refuses a command, an unknown argument, a session without an evidence graph and a stale mapping, and keeps diagram text inert',
    ],
  },
  {
    id: '6.118',
    name: 'lanes takes display names, one rule file for every side and a shared scan cache, for comparing pull requests',
    // Three options for a caller that runs Lanes on one head against many
    // others: `names` so pairs read as given, `rulesPath` so one rule file
    // (the base's) judges every lane and merge, and `scans` so the base and a
    // repeated lane are scanned once across calls. Defaults are today's.
    origin: 'N',
    phase: 'P5',
    proof: 'lanes.test.mjs',
    testTitle: [
      '[6.118] lanes names each lane as given, and the pair, the notes and the merge order use the names',
      '[6.118] with rulesPath every lane and merge is judged by that one rule file, so a lane that deletes a rule cannot hide what breaks only together',
      '[6.118] a shared scans cache scans the base and a repeated lane once across calls',
      "[6.118] a shared scans cache never mixes rule files, replays a scan's warnings to each caller and drops a failed scan",
      '[6.118] names that is not a list is refused with ChangeSetError',
    ],
  },
  {
    id: '6.119',
    name: 'red flags for a pull request: many files, deleted tests, CI edited, new packages, automatic triggers and hidden Unicode added, each cited, none scored',
    // Six cited facts about a change from its merge base. The test patterns,
    // the CI paths and the threshold are constants a pull request cannot edit;
    // a rename is not a deletion; a flag that could not be read says why.
    origin: 'N',
    phase: 'P5',
    proof: 'pr-facts.test.mjs',
    testTitle: [
      '[6.119] a pull request that deletes a test, edits CI, adds a package, an install script and hidden Unicode raises those five flags, each item cited',
      '[6.119] more than 50 changed files is a flag listing them, and a quiet change raises none',
      '[6.119] a renamed test is not a deleted test, and a moved workflow is CI edited',
      '[6.119] when the autorun reader cannot run, its two flags say why and the other four still answer',
      '[6.119] a package.json that cannot be read at the head is a gap, never a clean answer',
      '[6.119] a file the autorun reader could not read at the head leaves its flags unchecked, or listed beside what was found',
      '[6.119] a file the change did not touch that cannot be read stays a listed gap and leaves the flags checked',
      '[6.119] the in-place head is read from the repository root, so a subdirectory run sees no new triggers',
      '[6.119] a missing autorun input leaves both autorun flags unchecked',
      '[6.119] a one-line package.json cites the file without a line, and nested CI and a deleted test directory are flagged',
    ],
  },
  {
    id: '6.120',
    name: 'reach and hotspots touched for a pull request, read under the base\'s rules, each part reported or said not checked',
    // Reach is import reachability from the merge base; the hotspots are the
    // base's own ranking, so the pull request's commits cannot rank its files.
    // The base's rule file judges both, so a pull request that breaks its own
    // rules still gets an answer. A part that fails says why and nothing else.
    origin: 'N',
    phase: 'P5',
    proof: 'pr-facts.test.mjs',
    testTitle: [
      '[6.120] reach counts the files and tests the change reaches by imports, each cited by its first link',
      '[6.120] hotspots touched are the changed files in the base\'s top 20, by rank, with no score',
      '[6.120] a pull request that breaks its own rule file still gets reach, from the base\'s rules',
      '[6.120] a shallow clone says its hotspots rest on a cut history, and each part fails on its own',
      '[6.120] a rule file the base cannot be read with is a stated reason for reach alone, naming the rule file and no scratch path',
      '[6.120] a base whose rule file is malformed leaves reach unchecked even when the head repairs it',
      '[6.120] the flags read when the base is its own merge base equal an independent read',
      '[6.120] a reason that carries the scratch copy of the rule file names the rule file instead, in either slash style',
    ],
  },
  {
    id: '6.121',
    name: 'collisions with open pull requests: lanes on this head and each other head into the same base, by recency within a count and time budget, every pull request not compared named with the reason',
    // The list of open pull requests is data the Action gives; nothing here
    // touches the network. The most recently updated are compared, up to the
    // count budget, and the cut is said; the time budget is read after each
    // pair, so a pair already running finishes and the rest are named with the
    // reason. A missing head, a shallow clone, a bad budget or no list is a
    // stated reason, never an omission and never a row of "independent".
    origin: 'N',
    phase: 'P5',
    proof: 'pr-facts.test.mjs',
    testTitle: [
      '[6.121] each open pull request into the base is compared with this head, conflicts and breaks-together first, with the lanes pair and its notes',
      '[6.121] the most recently updated are compared up to the limit, and the cut is said',
      '[6.121] a spent time budget leaves the rest not compared with the reason, after the pair already running',
      '[6.121] a pair lanes cannot compare is not compared with its error, and the others still run',
      '[6.121] a pull request listed twice, into another base or with a malformed head is skipped with the reason, and a bad limit is refused',
      '[6.121] a pull request on this head is not compared, and one with no changes carries the lanes note',
      '[6.121] no list, a stated gap, bad budgets and a shallow clone are reasons, never a throw',
    ],
  },
  {
    id: '6.122',
    name: 'the pull-request comment shows red flags, collisions, reach and hotspots touched, every value from a pull request inert, within the comment size limit',
    // The four parts sit after the rules and before the drift, each in the
    // summary line. A title, branch name, login, path, reason or note from a
    // pull request is a code span or inert prose: it cannot ping, link, inject
    // HTML or hide a character, and a pull-request number is a code span, so
    // the bot posts no cross-reference. Every list is cut to fit the comment;
    // the counts and the reasons stay, and every <details> is closed.
    origin: 'N',
    phase: 'P5',
    proof: 'pr-facts.test.mjs',
    testTitle: [
      '[6.122] the comment shows red flags, collisions, reach and hotspots after the rules, with the summary line and the footer',
      '[6.122] text from other pull requests cannot ping, link, inject HTML or hide characters',
      '[6.122] an oversized report fits the comment limit, keeps every count and reason, and closes every details',
      '[6.122] two conflicts sharing thousands of files keep every conflict and every not-compared reason, even in the shortest form',
      '[6.122] a part not checked says why in its section and in the summary',
      '[6.122] a flag lists what it could not read, and a collision shows its note, its gaps and a pull request listed twice',
    ],
  },
  {
    id: '6.123',
    name: 'pr-facts writes the facts of a pull request offline from a repository and a pulls file, and pr-report --facts adds them to the comment or says they were not gathered',
    // An Action helper beside pr-report. It reads a repository and a list the
    // Action fetched, writes the facts whole or not at all, and puts only
    // counts and one path where a log or a step output can show them.
    origin: 'N',
    phase: 'P5',
    proof: 'pr-facts.test.mjs',
    testTitle: [
      '[6.123] pr-facts writes the facts and the step outputs from a repository and a pulls file, offline',
      '[6.123] pr-report --facts puts the sections in the report, and a missing facts file is said',
      '[6.123] --refspecs lists the heads to fetch, and bad input exits 2 or is a stated reason',
    ],
  },
  {
    id: '6.124',
    name: 'the GitHub Action lists open pull requests into the same base, fetches their heads without writing a ref, and posts red flags, collisions, reach and hotspots; any failure is a stated reason, never a failed job',
    // The Action, not the CLI, reaches the network: `gh api` with the token in
    // GH_TOKEN only, and `git fetch` of each pull request's head with no
    // destination. A token that may not list, an empty token, no gh, a shallow
    // clone or a failed listing is a reason in the facts; gh's stderr is never
    // shown. The step's own script is run under bash with a stubbed gh.
    origin: 'N',
    phase: 'P5',
    proof: 'pr-facts.test.mjs',
    testTitle: [
      '[6.124] the action gathers PR facts in a step that cannot fail the job, with the token only in its environment and no ref written',
      '[6.124] the gather step turns a refused listing into a stated reason and compares fetched heads, exit 0 both times',
    ],
  },
  {
    id: '6.60',
    name: 'known-violation baselines for the rule gate',
    // A gate that fails on every violation a legacy repository already has is
    // a gate nobody turns on. `assert --update-baseline` records today's
    // violations; `--baseline` then fails only on a NEW one and lists the
    // recorded ones that are gone, for pruning.
    //
    // A fingerprint is rule id + kind + the components involved: no line, no
    // path, so an unrelated edit or a moved import leaves it alone, and it is
    // readable in a diff. A cycle is its strongly connected component, by
    // sorted member set: which elementary loops a search reports depends on
    // edge order, and fingerprinting those once called a live cycle "fixed"
    // and blamed an edge REMOVAL for an old one (both observed, both tested).
    // Growth gates like a new violation -- more imports along a forbidden
    // pair, a higher fan-in or fan-out, a component that gained members:
    // legacy debt may stay, not grow. `--update-baseline` drops only entries
    // confirmed fixed; unconfirmed ones are kept with their reasons.
    //
    // The baseline accepts violations, never missing evidence. An unproven
    // rule has no violation to accept, so it is never written and never
    // silenced. A recorded violation that is no longer found over a scan with
    // unacknowledged gaps is listed as not found, NOT confirmed fixed -- it may
    // have moved into a file the scan could not read. Entries for a removed
    // rule, a rule that changed kind, repeats and malformed entries are each a
    // named warning; an unreadable file is exit 2, never an empty baseline.
    origin: 'N',
    phase: 'P5',
    proof: 'rule-baseline.test.mjs',
    testTitle: [
      '[6.60] a baseline round-trips: written, read back, and byte-identical when rewritten',
      '[6.60] fingerprints survive an unrelated edit and a line shift, and name no line',
      '[6.60] only a new violation fails; known ones are shown and fixed ones are listed for pruning',
      '[6.60] a recorded fan-out that grows gates like a new violation',
      '[6.60] an unproven rule is never baselined and never silenced by one',
      '[6.60] stale entries, removed rules and malformed files are warned about, never ignored',
      '[6.60] --update-baseline keeps existing reasons and fills new ones',
      '[6.60] assert over MCP takes a baseline and still never covers unproven',
      '[6.60] a cycle is one strongly connected component: a hidden loop is never called fixed, and removing an edge never fails',
      '[6.60] a forbidden dependency records its imports, and more imports along it fail',
      '[6.60] written rule ids must be unique; id-less rules get an id from their content and evaluate as before',
    ],
  },
  {
    id: '6.61',
    name: 'SARIF 2.1.0 output for code scanning',
    // `assert --format sarif`. The three outcomes survive the translation: a
    // violation is an error located at the import its evidence cites (a
    // manifest without a line stays without one), with `file:line@revision`
    // in the message and the baseline's fingerprint, hashed, as its
    // partialFingerprint. An unproven rule is a NOTE at its own line in the
    // rule file with the unread files as related locations -- never an error,
    // never omitted. Baselined results carry baselineState and an external
    // suppression; a fixed one is an `absent` pass at its baseline line.
    // With a baseline, baselineState and suppressions are on EVERY result
    // (§3.27.23-24), and the validator enforces both cross-result rules.
    //
    // Checked by a structural validator written in the test, so no schema
    // library joins the tree. The validator is itself shown to reject a wrong
    // version, level, ruleIndex, region and a kind/level mismatch.
    origin: 'N',
    phase: 'P5',
    proof: 'rule-baseline.test.mjs',
    testTitle: [
      '[6.61] SARIF carries each violation with its rule, level, cited region and fingerprint',
      '[6.61] SARIF marks baselined, new, grown and fixed violations as SARIF intends',
      '[6.61] an unproven rule is a note at its rule line, naming the unread files, never an error',
      '[6.61] the validator rejects what SARIF consumers reject',
      '[6.61] the scan revision is read from the graph only when it is one revision',
      '[6.61] a violation\'s sites are its cited lines first, each file and line once',
      '[6.61] with a baseline, every SARIF result carries baselineState and suppressions, unproven and fixed included',
      '[6.61] SARIF URIs are percent-encoded relative references',
    ],
  },
  {
    id: '6.62',
    name: 'baselines and SARIF on the CLI and in the GitHub Action',
    // `mirofy assert` writes and reads the baseline and exits 1 only on a new
    // violation; SARIF keeps the text format's exit code. The Action takes
    // `baseline` and `sarif` inputs without changing any existing one, and
    // reads the baseline from the BASE like the rules, so a pull request
    // cannot list its own violations as known; a changed baseline is said out
    // loud. The report step is extracted from action.yml and run under bash,
    // not only grepped.
    origin: 'N',
    phase: 'P5',
    proof: 'rule-baseline.test.mjs',
    testTitle: [
      '[6.62] mirofy assert: a baseline turns a legacy failure into a pass, and a new violation fails',
      '[6.62] mirofy assert refuses a missing or unreadable baseline and an unknown format with exit 2',
      '[6.62] --update-baseline over unread files says unproven rules are not covered',
      '[6.62] pr-report gates on the base baseline, shows a changed one, and writes SARIF',
      '[6.62] the action takes baseline and sarif inputs, reads the baseline from the base, and keeps its old inputs',
      '[6.62] --update-baseline keeps entries it cannot confirm fixed, and says how many',
      '[6.62] the text summary counts known-only rules apart, and a baseline beside the rules is pointed out',
      '[6.62] mirofy assert evaluates two id-less rules of one kind, with one "assert:" on an error',
    ],
  },
  {
    id: '2.12',
    name: 'Docker Compose adapter',
    // A compose file is the closest thing most repositories have to a written
    // deployment topology, and it is configuration rather than code, so every
    // fact is config-derived. Calling it statically-derived would claim the
    // scanner read code and reached a conclusion, which it did not.
    //
    // Compose is YAML and row 6.9 keeps this repository at zero runtime
    // dependencies, so there is no parser to reach for. The adapter reads the
    // SUBSET compose files use for topology and turns everything else into a
    // Gap naming the line -- the scanner rule applied to its own limits. A
    // service silently dropped is a service missing from the diagram with
    // nothing to explain the hole. Observed failing on a planted silent read
    // of YAML anchors.
    //
    // The line it refuses to cross is the point of the row. `depends_on` is a
    // DECLARED dependency and becomes a fact. Two services sharing a network
    // are not recorded as talking to each other: a shared network is
    // permission, not communication, and drawing that difference wrongly is
    // worse than omitting it. Observed failing on a planted shares-network
    // fact.
    //
    // Absence of a compose file is not a gap. A gap means "there was something
    // here I could not read"; one per Docker-less repository would drown the
    // real ones.
    //
    // One bug caught by its own test: a block sequence must attach to the key
    // that opened it, not to the frame inside. Attached wrongly, `ports`
    // becomes an empty object -- present, plausible, and silently wrong.
    origin: 'N',
    phase: 'P4',
    proof: 'compose-adapter.test.mjs',
    testTitle: '[2.12] a shared network is not recorded as communication',
  },
  {
    id: '1.19',
    name: 'Model derived from the evidence graph',
    // The headline claim -- point it at a repository and it builds a model of
    // the system -- was not what happened. Components came only from AUTHORED
    // documents, and the graph was used solely to attach citations to names
    // that already matched. This repository's 987 scanned facts joined to
    // nothing, and `timeline` reported 62 of 62 components as uncited.
    //
    // Now a component is a package a manifest was found for, and a
    // relationship is an import that was read, carrying the file and line that
    // produced it. Against this repository that is 19 components and 21
    // relationships, all cited.
    //
    // A derived component's kind is `package`. The scanner knows a manifest
    // exists; it does not know whether something is a backend or a database,
    // and labelling it would dress a guess as a fact.
    //
    // Two imports of the same package are ONE edge with two citations, not two
    // edges; and a package importing its own files is the inside of a
    // component, not an edge between two.
    //
    // What is not modelled is reported with a reason. 734 of this
    // repository's dependency facts point at Node builtins, and drawing them
    // would bury the architecture -- so they are counted, not vanished.
    // Observed failing on a planted silent drop.
    origin: 'N',
    phase: 'P4',
    proof: 'derive-model.test.mjs',
    testTitle: '[1.19] what is not modelled is reported, with its reason',
  },
  {
    id: '1.20',
    name: 'View IR to a renderable document',
    // The other end of the same gap. `compile` wrote a view IR the renderer
    // refused -- `schemaVersion` against a required `schema_version`, `nodes`
    // against `components`, and no coordinates at all -- so the pipeline
    // stopped one step short of a diagram and the README documented a command
    // that could not work.
    //
    // Ids are made schema-safe consistently: a real id is `@mirofy/core`, the
    // schema requires ^[a-zA-Z][a-zA-Z0-9_-]*$, and renaming components
    // without renaming the edges yields a diagram of disconnected boxes that
    // is valid and wrong. Observed failing on exactly that.
    //
    // `package` is not a schema type, so it becomes `external` -- the type
    // that claims least -- with the original kept as a tag. Observed failing
    // on a planted guess of `backend`.
    //
    // Citations are kept only where a pinned repository can verify them, and
    // dropped with a count otherwise: a citation that cannot be checked is
    // worse than none. Observed failing on a planted emit-anyway.
    //
    // Placement is LAYERED rather than force-directed, because these views are
    // dependency DAGs whose edges all mean one directed thing; the physical
    // solver scattered them into routes that doubled back and the composition
    // gates rejected the result, correctly. Depth is the longest path, not the
    // shortest, or a node reachable both directly and through two hops lands
    // in column one with its long edge running backwards.
    origin: 'N',
    phase: 'P4',
    proof: 'derive-model.test.mjs',
    testTitle: '[1.20] ids are made schema-safe consistently, and edges follow',
  },
  {
    id: '1.21',
    name: 'A truncated citation list says what it was truncated from',
    // The schema allows a component three sources, because a passport of
    // forty-three links is not a passport. The layout truncates to fit --
    // and for several releases said nothing about it, so a node citing
    // three files and a node citing forty-three rendered identically. A
    // bound on the DRAWING had become a claim about the EVIDENCE.
    //
    // The receipt counted truncations already, which informs whoever RAN
    // the command, not whoever READS the diagram. So the total travels with
    // the shown few as `source_count`, through schema validation and
    // evidence verification, into the artifact.
    //
    // Worded as reaching the ARTIFACT, not the document: the document is an
    // intermediate, and both the validator and the evidence verifier have
    // refused a new field before -- the validator did on the first run of
    // this very row.
    origin: 'N',
    phase: 'P4',
    proof: 'citation-count.test.mjs',
    testTitle: '[1.21] the total reaches the artifact, not just the document',
  },
  {
    id: '1.22',
    name: 'Timeline diagram type (dated events and spans, derived time axis)',
    // A sixth typed domain. Nothing in a timeline is placed by hand: the
    // author says when a thing happened and what kind of thing it was, and
    // the layout chooses the tick unit, alternates and stacks the labels, and
    // cuts a long quiet stretch out of the axis. Its layout rules are pinned
    // in packages/core/test/timeline-layout.test.mjs; this row proves the
    // contract downstream of the renderer: kinds and commit evidence reach
    // the artifact, Mermaid gets its own `timeline` grammar in TIME order
    // (not document order), and draw.io keeps time as position. Observed
    // failing on periods written in document order, and on an unescaped
    // colon in a date-time period.
    origin: 'N',
    phase: 'P5',
    proof: 'timeline-diagram.test.mjs',
    testTitle: '[1.22] a timeline renders its kinds and commits, and exports to Mermaid timeline grammar in time order',
  },
  {
    id: '1.23',
    name: 'Entity-relationship diagrams (tables, keys, crow\'s-foot cardinality)',
    // The seventh type. Nothing is authored as geometry: entities carry
    // columns, not coordinates, and shared/erd-layout.mjs derives layers from
    // foreign-key direction. What makes an ERD readable is knowing WHICH
    // column joins, so the proof does not stop at "it rendered": it reads the
    // SVG back and checks every crow's-foot glyph sits on the card edge at
    // the row that declares the key (or the row the key names), with the
    // notation the cardinality and the key's nullability imply.
    //
    // Observed failing before it passed: moving each attach point one row
    // down failed this test with "attaches outside its row".
    origin: 'N',
    phase: 'P5',
    proof: 'erd-diagram.test.mjs',
    testTitle: '[1.23] ERD renders entities, columns and crow\'s-foot cardinality',
  },
  {
    id: '1.24',
    name: 'Tree diagram type (hierarchy, tidy layout, directory tree from code)',
    // A typed domain of its own. A tree's relationships are its nodes' parent
    // pointers, so a document that is not a tree -- no root, two roots, a
    // cycle, a parent that is not there -- is refused by name rather than
    // drawn as some other shape. The layout is the tool's (Reingold-Tilford
    // contours, children in declared order), so "no two cards overlap" is a
    // claim about this code, and the test checks it at 150 nodes in both
    // orientations instead of trusting the algorithm's reputation.
    //
    // From code, the tree is the scanner inventory grouped by directory:
    // git's ignore rules are the scanner's, not a second walk's, and each
    // directory cites a file the inventory found in it.
    origin: 'N',
    phase: 'P4',
    proof: 'tree-diagram.test.mjs',
    testTitle: [
      '[1.24] a tree validates its structure, lays out without overlap in both orientations, and exports as a flowchart',
      "[1.24] mirofy tree draws the inventory's directories with file counts and language badges, each verified against the pinned revision",
    ],
  },
  {
    id: '1.25',
    name: 'Class diagrams (UML compartments and end notation, supertypes above subtypes, hierarchy from code)',
    // The tenth type. Like the ERD nothing is authored as geometry:
    // shared/class-layout.mjs layers classes so every supertype sits above
    // its subtypes. What makes a class diagram trustworthy is its notation --
    // a triangle on the wrong end says the opposite -- so the proof reads the
    // SVG back and checks every relation's glyph is its kind's, at the right
    // end, touching the card edge, with dashes exactly on implements and
    // dependency, and every supertype's card above its subtypes'.
    //
    // From code, `mirofy class` reads supertype clauses lexically from TS/JS,
    // Java, Kotlin and C#, after the scanner's own comment and string
    // stripping; the test builds a repository with a declaration in a comment,
    // a supertype nothing declares (external), one declared twice and a
    // Kotlin supertype the syntax cannot classify (both Gaps), and checks
    // every citation at the pinned revision.
    //
    // Observed failing before it passed: drawing the extends triangle at the
    // subtype end failed with "to end"; reading TS `extends mixin(Base)` as a
    // supertype named `mixin` failed the gap list.
    origin: 'N',
    phase: 'P5',
    proof: 'class-diagram.test.mjs',
    testTitle: [
      '[1.25] a class diagram draws UML compartments, end notation and supertypes above subtypes, and exports classDiagram',
      // No '#' in the title: TAP escapes it, and the title check reads TAP.
      '[1.25] mirofy class reads supertypes from TS, Java, Kotlin and C-sharp declarations, citing each line at the pinned revision',
    ],
  },
  {
    id: '1.26',
    name: 'ERD from a repository (SQL migrations replayed in order, or schema.prisma; keys only, never names)',
    // The ERD type (row 1.23) drawn from code. `mirofy erd` replays SQL
    // migrations in path order -- Flyway by version, down migrations never
    // -- in Postgres, MySQL and SQLite syntax, or reads schema.prisma, which
    // is authoritative over the migrations it generated. A relationship is a
    // declared foreign key and nothing else: its cardinality comes from keys
    // (unique or whole-primary-key FK is 1:1, otherwise N:1), and a `user_id`
    // with no REFERENCES is counted in a summary gap, never drawn. Views,
    // triggers, DO blocks and an ALTER on a table nothing created are gaps at
    // their line. The proof builds repositories in three dialects' quoting
    // and a Prisma schema with a composite key and optional relations,
    // checks every table, column and key against its citation at the pinned
    // revision, renders the result, and refuses outputs that would replace
    // the document or a schema file.
    origin: 'N',
    phase: 'P5',
    proof: 'erd-from-schema.test.mjs',
    testTitle: [
      '[1.26] mirofy erd replays SQL migrations in Postgres, MySQL and SQLite syntax, citing each table, column and key at the pinned revision',
      '[1.26] mirofy erd reads schema.prisma over its own migrations, and records a second schema that disagrees',
      '[1.26] mirofy erd refuses an output that would replace its erd.json, a schema file, or an erd.json it did not write',
    ],
  },
  {
    id: '1.11',
    name: 'Authored positions honoured as hard constraints',
    // Row 1.11 says explicit pos:[x,y] authoring is "replaced by intent +
    // solver" with "manual pins still honoured as hard constraints". That
    // second clause is a promise to the person who typed the coordinates,
    // and a pin the solver may relocate is not a constraint -- it is a
    // suggestion with better marketing.
    //
    // Enforced after the solve, then anything the restoration collided with
    // is moved. The pin never is.
    origin: 'R',
    phase: 'P2',
    proof: 'layout-solver.test.mjs',
    testTitle: '[3.12] an authored position is a hard constraint and survives the solve exactly',
  },

  {
    id: '5.20',
    name: 'Evidence Passport for relationships',
    // Selecting a relationship focuses its SOURCE NODE, so the Passport was
    // showing that node's evidence while the user believed they were
    // inspecting the edge -- evidence attributed to the wrong subject, which
    // is worse than showing none. The edge's own class and sources now
    // replace it.
    //
    // Every assertion is against the fixture's exact values (path, line
    // range, revision, class), never that the panel is merely non-empty: a
    // panel rendering the WRONG file's evidence is non-empty too, and that is
    // precisely the defect this row exists to catch.
    //
    // browser: true, so it defers rather than falsely passing without Chrome.
    origin: 'N',
    phase: 'P1b',
    proof: 'evidence-passport.browser.test.mjs',
    browser: true,
    testTitle: "[5.20] selecting a relationship reports ITS evidence in the Passport, not its source node's",
  },
  {
    id: '5.21',
    name: 'Tree collapse (keyboard, announced, export-clean)',
    // Folding a subtree is a reading aid for a 150-node tree. The toggles are
    // drawn by the viewer, never the renderer, so a static export or a print
    // carries no dead buttons; a folded card leaves the tab order as well as
    // the screen, and the change is announced through a live region. Only a
    // real browser can show any of that, so this row defers without Chrome.
    origin: 'N',
    phase: 'P4',
    proof: 'tree.browser.test.mjs',
    browser: true,
    testTitle: '[5.21] a tree subtree collapses and expands from the keyboard, leaves the tab order, and is announced',
  },

  {
    id: '5.16',
    name: 'Modularized viewer source',
    // Delivered in P1a -- packages/viewer/src holds 19 modules and the
    // template is generated from them (check:template proves byte-identity)
    // -- and its proof tests were written then too, titled (5.16). The row
    // itself was never registered, so a shipped capability sat in PLANNED
    // for a full phase. Registered during the P1c roadmap sync that noticed
    // the discrepancy: the accounting gate can only catch what has a row.
    origin: 'R',
    phase: 'P1',
    proof: 'viewer-modules.test.mjs',
    testTitle: 'the viewer ships as 21 separate module files, not one blob (5.16)',
  },

  // Phase 3 — Layout validation gates
  {
    id: '3.1',
    name: 'Proper Crossing Gate (edge-vs-edge, showcase-only)',
    proof: 'negative-fixtures.test.mjs',
    // Renamed from "Clean Flow (no edge across unrelated node)": that name
    // was inherited from doc 32's row definition, but every test below it
    // actually proves edge-vs-edge crossing (cleanCrossingProblems /
    // composition/proper-crossing), which is showcase-only. The genuinely
    // named "no edge across unrelated node" capability is
    // cleanFlowProblems / clean-flow/edge-through-node, an always-on
    // correctness invariant with its own row below (3.1b) -- it was
    // uncovered entirely until now (see the build ledger's
    // "RESIDUAL PARKED" entry). The tests and testTitles here are
    // unchanged and remain sound for what they actually test.
    //
    // Three independent proofs: the standalone checker fires on the
    // authored violation; the real CLI's `validate` under --quality
    // showcase blocks delivery of the same unmodified fixture; and the real
    // CLI's `render` -- the one path with no checker fallback -- rejects it
    // on the strength of the render-time gate (geometry.mjs's
    // clean*Problems) alone. The third is required: `validate` always runs
    // the checker as a second stage, so a `validate`-only proof cannot tell
    // "the render-time gate works" from "the render-time gate was deleted
    // and the checker caught it anyway" (see negative-fixtures.test.mjs's
    // comment above the render-proof block for the gutting proof).
    testTitle: [
      'relationship_crossings fires on a genuine proper-crossing (3.1)',
      'CLI: showcase validate blocks delivery of a genuine proper-crossing (3.1)',
      'CLI: showcase render rejects a genuine proper-crossing with composition/proper-crossing (3.1)',
    ],
  },
  {
    id: '3.1b',
    name: 'Clean Flow Gate (no edge across unrelated node)',
    proof: 'negative-fixtures.test.mjs',
    // The row 3.1 was originally named for -- and was uncovered by the
    // matrix until now. cleanFlowProblems (clean-flow/edge-through-node) is
    // an always-on correctness invariant, active regardless of
    // quality_profile (unlike 3.1-3.5, which are showcase- or
    // enforced-marker-gated) and used by all five renderers.
    //
    // It has no equivalent in scripts/check-render-output.mjs (the
    // standalone post-render checker models only the nine checks named in
    // validation-gates.test.mjs's EXPECTED_CHECKS -- crossing, corridor,
    // label clearance, border run, route rhythm, etc -- clean-flow is not
    // among them), so the checker-reimplementation leg the other five rows
    // use does not exist for this gate, and packages/core (which the
    // checker lives under) may not be modified to add one. Three
    // independent proofs stand in its place instead: a direct, in-process
    // unit test of cleanFlowProblems itself (the only "independent
    // detector" this gate has); the real CLI's `validate` under --quality
    // showcase blocking delivery of the unmodified fixture; and the real
    // CLI's `render` rejecting it on the strength of the render-time gate
    // alone, with the specific clean-flow/edge-through-node code. All three
    // are gutting-proven independently of 3.1's cleanCrossingProblems proofs.
    testTitle: [
      'cleanFlowProblems fires on an edge routed through an unrelated node (3.1b)',
      'CLI: showcase validate blocks delivery of an edge routed through an unrelated node (3.1b)',
      'CLI: showcase render rejects an edge routed through an unrelated node with clean-flow/edge-through-node (3.1b)',
    ],
  },

  {
    id: '3.11',
    name: 'showcase false-negative fix (boundary overlap)',
    // A frame-vs-frame check existed, but ALL of it sat behind the opt-in
    // deployment-ownership profile. That gate's comment justifies the
    // exclusion for the MEMBERSHIP contract, and correctly -- ordinary
    // boundaries are sets, not an ownership tree, so orthogonal scopes may
    // share some components while each contains others.
    //
    // The same `continue` also skipped the pure GEOMETRY check, which has
    // nothing to do with membership semantics. Two frames that partially
    // overlap are a visual defect whatever their memberships mean: a
    // component in the intersection sits inside both borders and the reader
    // cannot tell which owns it. Under `showcase` -- the profile whose whole
    // job is refusing compositions that merely look plausible -- that went
    // unreported.
    //
    // Containment is deliberately untouched: nesting is what boundaries are
    // FOR, and flagging it would refuse this repository's own fixtures.
    origin: 'R',
    phase: 'P1',
    proof: 'frame-composition.test.mjs',
    testTitle: '[3.11] showcase reports boundary frames that partially overlap, with no deployment profile set',
  },
  {
    id: '3.2',
    name: 'Clean Label Gate (≥4 px)',
    proof: 'negative-fixtures.test.mjs',
    testTitle: [
      'label_route_clearance fires on a label sitting under 4px from an unrelated route (3.2)',
      'CLI: showcase validate blocks delivery of a sub-4px label/route clearance (3.2)',
      'CLI: showcase render rejects a sub-4px label/route clearance with composition/label-route-clearance (3.2)',
    ],
  },
  {
    id: '3.3',
    name: 'Ambiguous Corridor Gate (≥8 px lane)',
    proof: 'negative-fixtures.test.mjs',
    testTitle: [
      'relationship_corridors fires on two unrelated relationships sharing a >=8px corridor (3.3)',
      'CLI: showcase validate blocks delivery of an ambiguous >=8px corridor (3.3)',
      'CLI: showcase render rejects an ambiguous >=8px corridor with composition/ambiguous-corridor (3.3)',
    ],
  },
  {
    id: '3.4',
    name: 'Clear Container Corridor',
    proof: 'negative-fixtures.test.mjs',
    testTitle: [
      'container_border_runs fires on a relationship that runs along a boundary border instead of crossing it (3.4)',
      'CLI: showcase validate blocks delivery of a container border run (3.4)',
      'CLI: showcase render rejects a container border run with composition/container-border-run (3.4)',
    ],
  },
  {
    id: '3.5',
    name: 'Readable Route Rhythm (8/16 px)',
    proof: 'negative-fixtures.test.mjs',
    testTitle: [
      'route_rhythm fires on a cramped sub-16px interior turn (3.5)',
      'CLI: showcase validate blocks delivery of a cramped sub-16px interior turn (3.5)',
      'CLI: showcase render rejects a cramped sub-16px interior turn with composition/short-interior-segment (3.5)',
    ],
  },
  {
    id: '3.6',
    name: 'Endpoint side contract',
    proof: 'validation-gates.test.mjs',
    testTitle: 'an authored endpoint side that the route cannot honour is rejected (3.6)',
  },
  {
    id: '3.7',
    name: 'Automatic Port Spread',
    proof: 'validation-gates.test.mjs',
    testTitle: 'automatic fan-out spreads connections onto distinct, symmetric ports (3.7)',
  },
  {
    id: '3.8',
    name: 'Grid placement validation',
    proof: 'validation-gates.test.mjs',
    testTitle: 'grid placement validation rejects two components sharing a cell (3.8)',
  },
  {
    id: '3.9',
    name: 'deployment-ownership profile',
    proof: 'validation-gates.test.mjs',
    testTitle: 'the deployment-ownership engineering profile requires region and security-group boundaries (3.9)',
  },
  {
    id: '3.10',
    name: 'Structured diagnostics + supportedFixes',
    proof: 'validation-gates.test.mjs',
    testTitle: 'every diagnostic carries a code, a message, and a supportedFixes array (3.10)',
  },

  // Phase 4 — Renderers
  {
    id: '4.1',
    name: 'Five typed renderers',
    proof: 'render-smoke.test.mjs',
    testTitle: 'all five diagram modes render from their v1-baseline fixture',
  },
  {
    id: '4.2',
    name: 'geometry.mjs (38 exports)',
    proof: 'validation-gates.test.mjs',
    testTitle: 'geometry.mjs exposes exactly 38 named exports (4.2)',
  },
  {
    id: '4.3',
    name: 'Deterministic SVG output',
    proof: 'scripts/golden.mjs',
    // scripts/golden.mjs is a plain script (digest comparison against
    // fixtures/golden/manifest.json), not a node:test file -- there is no
    // TAP output for a testTitle to match against, and the coordinator's
    // fix-round-2 instructions explicitly allow leaving a row like this
    // file-level rather than pretending a title mechanism covers it. Its
    // exit code IS the whole proof (0/5 vs 5/5 printed by the script), so
    // file-level accounting is not a weaker signal here the way it was for
    // a 21-row test file -- one script, one row, one pass/fail.
  },
  {
    id: '4.4',
    name: '4 presets x 2 themes (8 combos)',
    proof: 'preset-matrix.test.mjs',
    // The first test proves the 4-preset half of the matrix, the second
    // the 2-theme half; together they are the "8 combos" claim.
    testTitle: [
      'every preset renders for every mode and declares itself on the document root',
      'both colour modes are defined in every rendered artifact',
    ],
  },
  {
    id: '4.5',
    name: 'Style Picker + S cycle',
    proof: 'preset-matrix.test.mjs',
    testTitle: 'the "S" key cycles the visual style via Mirofy.preset.cycle (4.5)',
  },
  {
    id: '4.6',
    name: '23 keyframe animations, 35 transitions',
    proof: 'validation-gates.test.mjs',
    testTitle: 'the shipped template carries 23 keyframe animations and 35 transition declarations (4.6)',
  },
  {
    id: '4.7',
    name: 'Semantic sigils',
    proof: 'validation-gates.test.mjs',
    testTitle: 'rendered nodes carry semantic sigils (4.7)',
  },
  {
    id: '4.8',
    name: 'Semantic Flow Tokens',
    proof: 'validation-gates.test.mjs',
    testTitle: 'the viewer runtime ships the Semantic Flow Token machinery in every artifact (4.8)',
  },
  {
    id: '4.9',
    name: 'Text fitting + legend',
    proof: 'validation-gates.test.mjs',
    // Legend half shared with 1.9; text-fitting half is its own test.
    testTitle: [
      'legend mode "hidden" omits the legend; "all" includes kinds absent from the diagram (1.9, 4.9)',
      'node text shrinks toward a legible minimum instead of overflowing (4.9)',
    ],
  },
  {
    id: '4.10',
    name: 'Zero SVG filters/gradients',
    proof: 'validation-gates.test.mjs',
    testTitle: 'no rendered mode emits an SVG filter or gradient element (4.10)',
  },
  {
    id: '4.12',
    name: 'Generated design tokens',
    // check-template.mjs (byte-identity of the rebuilt template against
    // packages/core/assets/template.html) is the real proof that the
    // generated palette reproduces the hand-written blocks exactly; it
    // isn't a node:test file, so it can't be named here. This row's
    // testTitle instead asserts the token *model* is coherent -- 10 blocks
    // (grew from 8 in P1a Task 7's okabe-ito dark/light pair), 32 distinct
    // properties -- which the byte check alone can't show.
    proof: 'tokens.test.mjs',
    testTitle: 'the token model covers 12 blocks and 32 distinct properties (4.12)',
  },
  {
    id: '4.13',
    name: 'Okabe-Ito colour-blind-safe preset',
    // The source project declined this preset on maintenance grounds: the palette was
    // eight duplicated hand-written CSS blocks. Task 6's generated token
    // model turned it into a data change; this row proves the published
    // Okabe-Ito hues actually land in the token model, not merely that
    // "some colour" is set.
    proof: 'tokens.test.mjs',
    testTitle: 'the Okabe-Ito palette uses the published CVD-safe hues (4.13)',
  },
  {
    id: '4.17',
    name: 'Repository code is drawn apart from third-party code',
    // The single most useful kind distinction on a repository map, and for
    // several releases it was found and then discarded: the scanner knew a
    // derived module from a `package:` node, the layout flattened both to
    // the schema type `external`, and every box came out identically grey.
    // Colour cannot carry this. Row 4.13 spends all seven of the
    // Okabe-Ito hues on the seven semantic roles, so an eighth would be
    // distinguishable to trichromats only -- which is the failure that
    // preset exists to prevent. Stroke pattern is the free channel:
    // no new token, every preset, both themes, every colour vision type.
    // The row is worded as "different paint", not "different class", because
    // distinct class names resolving to identical fill and stroke would be
    // the original defect with a new name on it.
    proof: 'module-vs-external.test.mjs',
    testTitle: '[4.17] and the two classes resolve to visibly different paint',
  },
  {
    id: '4.19',
    name: 'Waterfall diagrams (trace spans over time, critical path marked)',
    // A trace is read for three things: where the time went, what failed, and
    // what the end of the request waited on. So the row proves those from the
    // rendered artifact rather than from the model: bars placed by time on a
    // 1/2/5 axis, every error span carrying a glyph AND an outline (colour
    // alone is the failure the Okabe-Ito row exists to prevent), and the
    // critical-path mark on exactly the spans the documented backward walk
    // picks -- and not on all of them, which would mark nothing.
    //
    // Mermaid has no trace grammar. The export is a gantt with dateFormat x,
    // checked line by line against the task syntax; draw.io and Excalidraw
    // get boxes at each span's start and length. Each loss report names what
    // a waterfall loses in that format.
    origin: 'N',
    phase: 'P5',
    proof: 'waterfall.test.mjs',
    testTitle: [
      '[4.19] a waterfall draws spans on a time axis, marks errors by shape and highlights the critical path',
      '[4.19] a waterfall exports as a gantt chart, and as boxes at their start and length',
    ],
  },

  // Phase 5 — Viewer (interactive; proved only in the CI browser job, Task 9).
  // Each row's testTitle is verified individually against the TAP output of
  // viewer.browser.test.mjs -- see the note above and that file's own
  // header comment. 5.10 and 5.11 assert only the core mechanism named in
  // their row (chapter activation / Director Strip; the live<->still
  // switch) -- the fuller "Horizon / Follow Camera" and "Settled Flow"
  // sub-behaviours named in those rows are not separately asserted; this is
  // deliberate partial-but-real coverage, not a claim of exhaustive proof.
  {
    id: '5.1',
    name: 'Pan / zoom / reset · Semantic Camera',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.1] Pan/zoom/reset (Semantic Camera) actually changes the rendered svg scale',
  },
  {
    id: '5.2',
    name: 'Node Finder (search)',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.2] Node Finder toggles open and closed via btn-node-finder',
  },
  {
    id: '5.3',
    name: 'Focus + Semantic Passport',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.3] Focus + Semantic Passport opens on a real node click and reports the clicked node id',
  },
  {
    id: '5.4',
    name: 'Intent Trace',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.4] Intent Trace lights up on real keyboard focus of a node',
  },
  {
    id: '5.5',
    name: 'Route Probe + Route Journey',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.5] Route Probe toggles open and closed via btn-route-probe',
  },
  {
    id: '5.6',
    name: 'Authored Reachability (up/downstream)',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.6] Authored Reachability (upstream) renders a node/link-count receipt on the focused node',
  },
  {
    id: '5.7',
    name: 'Semantic Lens',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.7] Semantic Lens toggles open and closed via btn-semantic-lens',
  },
  {
    id: '5.8',
    name: 'Semantic Radar (minimap)',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.8] Semantic Radar (minimap) toggles open and closed via btn-overview-map',
  },
  {
    id: '5.9',
    name: 'Guided Views + Named Chapter Rail',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.9] guided views leave their boot-time hidden state once meta.views is populated',
  },
  {
    id: '5.10',
    name: 'Story Beats · Director Strip · Horizon · Follow Camera',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.10] activating a guided-view chapter sets data-story-active and builds the Director Strip trail',
  },
  {
    id: '5.11',
    name: 'Motion Governor + Settled Flow',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.11] Motion Governor flips html[data-motion] between live and still via btn-motion',
  },
  {
    id: '5.12',
    name: 'Presentation Stage',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.12] Presentation Stage sets and clears html[data-present] via btn-present',
  },
  {
    id: '5.13',
    name: 'Deep links (view/focus/route/reach/relation/beat)',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    testTitle: '[5.13] a hash-based focus deep link restores the Semantic Passport on load',
  },
  {
    id: '5.14',
    name: 'Print + embed modes',
    proof: 'viewer.browser.test.mjs',
    browser: true,
    // Two mechanisms (embed query-param and print media) share one row;
    // both titled tests must pass for this row to count. See
    // scripts/conformance.mjs, which accepts an array here for exactly
    // this case.
    testTitle: [
      '[5.14a] embed mode (?embed=1) sets data-embed and actually hides the toolbar chrome',
      '[5.14b] print media emulation hides the toolbar chrome',
    ],
  },
  {
    id: '5.17',
    name: 'data-* contract (renderer -> viewer/validator/tooling consumers)',
    // Not imported from the source project: added in P1a to close a gap the
    // import never covered -- nothing previously checked that renderer-
    // emitted data-* attributes agree with what the viewer, the post-render
    // validator, and the delta/visual-check tooling actually read.
    origin: 'N',
    phase: 'P1',
    proof: 'contract.test.mjs',
    testTitle: 'every data-* a renderer emits has a declared consumer (5.17)',
  },
  {
    id: '5.19',
    name: 'axe-core accessibility gate (all five visual presets)',
    // Not imported from the source project: added in P1a (Task 8) to prove
    // 37-ENGINEERING-STANDARDS.md's accessibility-floor commitment against a
    // real rendered artifact in real Chrome, rather than leaving it a
    // restated promise. browser: true for the same reason as the 14 rows
    // above -- accessibility.browser.test.mjs needs a real browser to run
    // axe-core, and is deferred-by-id (never silently "passing") without
    // MIROFY_CHROME.
    origin: 'N',
    phase: 'P1',
    proof: 'accessibility.browser.test.mjs',
    browser: true,
    testTitle: '[5.19] axe-core reports no serious or critical violations in the classic preset',
  },

  // Phase 6 — Delivery
  {
    id: '6.1',
    name: 'Atomic deliver + SHA-256 receipts',
    proof: 'delivery.test.mjs',
    // Two tests: SHA-256 receipt correctness, and atomicity (never
    // clobbers on a failed delivery). Both are the "Atomic + SHA-256" claim.
    testTitle: [
      'deliver writes a receipt whose SHA-256 hashes match the written files exactly (6.1)',
      'deliver never clobbers a previously delivered artifact when given invalid input, and leaves no staging directory (6.1)',
    ],
  },
  {
    id: '6.2',
    name: 'Last-good preview server',
    proof: 'delivery.test.mjs',
    testTitle: 'the preview server keeps serving the last verified artifact when a later edit becomes invalid (6.2)',
  },
  {
    id: '6.3',
    name: 'visual-check (4 viewports, pending)',
    proof: 'delivery.test.mjs',
    // Its proof file is delivery.test.mjs (a non-browser suite most of the
    // time), but the row's own test spawns the real `mirofy visual-check`
    // CLI, which needs a real Chrome/Chromium to inspect anything -- without
    // one, the test calls t.skip() rather than asserting. That makes 6.3
    // browser-dependent exactly like the 14 Phase-5 rows, even though it
    // does not live in viewer.browser.test.mjs; scripts/conformance.mjs
    // treats a `browser: true` row inside a shared suite the same way it
    // treats one in a browser-only suite (deferred by id, never silently
    // counted as passing, and never a title-check failure while deferred).
    // The imported visual-check CLI reads MIROFY_CHROME directly, which is
    // the same switch the other 14 gate on, so this row's Chrome discovery
    // needs no wiring of its own.
    browser: true,
    testTitle: 'visual-check inspects 4 viewports and reports its review as pending, never as passed (6.3)',
  },
  {
    id: '6.4',
    name: 'Exports: PNG·JPEG·WebP·SVG·WebM',
    proof: 'export-surface.test.mjs',
    // Partial coverage: the test asserts the six `<button data-format="…">`
    // elements are present in every rendered artifact's markup. It does not
    // click a button and does not prove the export dispatcher (template.
    // html's `menu.addEventListener('click', ...)` handler) actually runs --
    // no-opping that handler leaves this test green, because the buttons
    // are rendered regardless of whether anything listens for clicks on
    // them. Proving the click path would need a real browser; no test
    // anywhere in this repo does that today for exports. The test title
    // says "declares markup", not "exposes" or "wired", for this reason.
    note: 'Proves the six export-format buttons are present in markup, not that clicking one actually triggers an export. See export-surface.test.mjs\'s header comment.',
    testTitle: 'every rendered artifact declares markup for all six export formats (data-format buttons present; click dispatch not exercised)',
  },
  {
    id: '6.5',
    name: 'Share Card + Route + Reach cards',
    proof: 'export-surface.test.mjs',
    // Shared with 6.6: the same test checks every action button, share-card
    // and clipboard alike, in one pass -- markup presence only, same caveat
    // as 6.4 above (no-opping the click dispatcher leaves this green too).
    note: 'Proves the route/reach/copy share-card buttons carry the expected data-action markup, not that clicking one actually builds or copies a share card. See export-surface.test.mjs\'s header comment.',
    testTitle: 'share-card and clipboard action buttons carry the expected data-action markup in every artifact (present; click dispatch not exercised)',
  },
  {
    id: '6.6',
    name: 'Clipboard copy (PNG, share card)',
    proof: 'export-surface.test.mjs',
    note: 'Proves the copy/copy-share-card buttons carry the expected data-action markup, not that clicking one actually writes to the clipboard. See export-surface.test.mjs\'s header comment.',
    testTitle: 'share-card and clipboard action buttons carry the expected data-action markup in every artifact (present; click dispatch not exercised)',
  },
  {
    id: '6.7',
    name: 'compare (Before/Delta/After + receipt)',
    proof: 'delivery.test.mjs',
    testTitle: 'compare produces a Before/After delta receipt whose hashes match the real input files (6.7)',
  },
  {
    id: '6.8',
    name: 'CLI: render·validate·deliver·check·guide·brands·doctor·demo',
    proof: 'delivery.test.mjs',
    testTitle: 'the CLI exposes render, validate, deliver, check, guide, brands, doctor, and demo (6.8)',
  },
  {
    id: '6.9',
    name: 'Zero runtime dependencies',
    proof: 'delivery.test.mjs',
    testTitle: 'every workspace package.json has zero runtime dependencies (6.9)',
  },
  {
    id: '6.10',
    name: 'Deterministic ZIP packaging',
    proof: null,
    note: 'The source project\'s packaging tooling (scripts/build-zip.sh, scripts/package-smoke.mjs, .github/workflows/release.yml) was not part of Task 4\'s import scope (renderers, schemas, viewer, CLI only) and no task in this 11-task P0 plan (see tasks 8-11) adds ZIP packaging. There is no artifact in product-p0 to assert against. Deferred beyond P0 foundation.',
  },
];
