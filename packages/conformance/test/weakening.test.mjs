// The weakening detector: a change that loosens its own checks, read from the
// added and removed lines of a diff. One test per signal, on literal lines;
// diffLines is tested against a scripted repository.
import { Buffer } from 'node:buffer';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isolatedGitEnv } from './helpers/autorun-fixture.mjs';
import { MAX_PATCH_BYTES, diffLines } from '../../explain/src/git-history.mjs';
import { WEAKENING_CHECKS, weakening, weakeningInText } from '../../explain/src/weakening.mjs';

const BASE = 'b'.repeat(40);
const HEAD = 'h'.repeat(40);

const lines = (...rows) => rows.map(([line, text]) => ({ line, text }));
/** @param {string} name @param {{added?: any[], removed?: any[], status?: string, from?: string}} [change] */
const file = (name, { added = [], removed = [], status = 'modified', from } = {}) => ({
  path: name, status, added: lines(...added), removed: lines(...removed), ...(from ? { from } : {}),
});
const run = (files, testPatterns = []) => weakening({ files, baseSha: BASE, headSha: HEAD, testPatterns });
const itemsOf = (id, files, testPatterns) => run(files, testPatterns).find((check) => check.id === id).items;

test('the checks are listed in order, and a quiet change finds nothing', () => {
  assert.deepEqual([...WEAKENING_CHECKS], ['test-skipped', 'assertions-removed', 'checks-silenced', 'ci-loosened', 'scripts-loosened', 'config-loosened']);
  assert.ok(Object.isFrozen(WEAKENING_CHECKS));
  const out = run([file('src/a.ts', { added: [[1, 'export const a = 1;']], removed: [[1, 'export const a = 0;']] })]);
  assert.deepEqual(out.map((check) => check.id), [...WEAKENING_CHECKS]);
  for (const check of out) assert.deepEqual([check.checked, check.items], [true, []], check.id);
});

test('it.skip in a test file is test-skipped at the head', () => {
  const found = itemsOf('test-skipped', [file('src/a.test.ts', { added: [[14, "  it.skip('adds', () => {"]] })]);
  assert.deepEqual(found, [{
    path: 'src/a.test.ts', line: 14, side: 'head', matched: 'it.skip(', text: "  it.skip('adds', () => {",
    cite: `src/a.test.ts:14@${HEAD}`,
  }]);
});

test('it.skip in a non-test file is not test-skipped, unless a test pattern names it', () => {
  const files = [file('src/a.ts', { added: [[14, "it.skip('adds', () => {"]] })];
  assert.deepEqual(itemsOf('test-skipped', files), []);
  assert.equal(itemsOf('test-skipped', files, ['src/a.ts']).length, 1);
});

test('focus markers and chained skips hit; ordinary calls named like them do not', () => {
  const hits = ["describe.only('x', () => {", "test.todo('later')", "xit('x', f)", "fdescribe('x', f)",
    "it.skip.each([1])('x', f)", "test.describe.skip('x', f)"];
  assert.equal(itemsOf('test-skipped', [file('a.spec.js', { added: hits.map((text, i) => [i + 1, text]) })]).length, hits.length);
  const misses = ['model.fit(x, y)', 'process.exit(1)', 'item.skip(2)', 'const profit = benefit(a)'];
  assert.deepEqual(itemsOf('test-skipped', [file('a.spec.js', { added: misses.map((text, i) => [i + 1, text]) })]), []);
});

test('pytest.mark.skip, t.Skip(, @Disabled, #[ignore] and their kin each hit in test files', () => {
  const cases = [
    ['tests/test_a.py', '@pytest.mark.skip(reason="x")'], ['tests/test_a.py', '@pytest.mark.xfail'],
    ['tests/test_a.py', '@unittest.skip("x")'], ['tests/test_a.py', '    pytest.skip("x")'],
    ['pkg/a_test.go', '\tt.Skip("flaky")'], ['src/test/java/ATest.java', '  @Disabled'],
    ['src/test/java/ATest.java', '  @Ignore("x")'], ['tests/a.rs', '#[ignore]'], ['tests/a.rs', '#[ignore = "slow"]'],
    ['ATests.cs', '[Ignore]'], ['ATests.cs', '[Fact(Skip = "x")]'], ['spec/a_spec.rb', '  xit "x" do'],
    ['spec/a_spec.rb', '    skip'], ['spec/a_spec.rb', "    skip 'later'"],
  ];
  for (const [name, text] of cases) {
    assert.equal(itemsOf('test-skipped', [file(name, { added: [[3, text]] })]).length, 1, `${name}: ${text}`);
  }
});

test('a skipped line that only moved is not a new skip', () => {
  const files = [file('a.test.js', { added: [[9, "    it.skip('x', f)"]], removed: [[3, "  it.skip('x', f)"]] })];
  assert.deepEqual(itemsOf('test-skipped', files), []);
});

test('@ts-ignore anywhere in source is checks-silenced; prose is not source', () => {
  const found = itemsOf('checks-silenced', [file('src/x.ts', { added: [[3, '// @ts-ignore']] })]);
  assert.deepEqual([found.length, found[0].line, found[0].matched, found[0].side], [1, 3, '@ts-ignore', 'head']);
  assert.deepEqual(itemsOf('checks-silenced', [file('docs/a.md', { added: [[3, 'Never write @ts-ignore.']] })]), []);
});

test('every silencing marker hits', () => {
  const markers = ['// @ts-nocheck', '// @ts-expect-error', '/* eslint-disable */', '// biome-ignore lint: x', 'x = 1  # type: ignore',
    'x = 1  # noqa', '# pylint: disable=all', '//nolint:errcheck', '#[allow(dead_code)]', '@SuppressWarnings("all")',
    '# rubocop:disable Metrics', '// NOSONAR', '/* istanbul ignore next */', '/* c8 ignore start */', '# pragma: no cover'];
  for (const text of markers) assert.equal(itemsOf('checks-silenced', [file('src/x.py', { added: [[1, text]] })]).length, 1, text);
});

test('a line edited in place that keeps or narrows its silencer is not checks-silenced', () => {
  // Each pair is a replaced line from a merged change of a public repository (docs/gate-replay.md).
  const kept = [
    ['import socket  # noqa: F401  # type: ignore[reportUnusedImport]', 'import socket  # noqa: F401'],
    ['from js_example import views  # noqa: E402, F401', 'from js_example import views  # noqa: F401'],
    ['view_func=lambda **kw: self_ref().send_static_file(**kw),  # type: ignore # noqa: B950', 'view_func=lambda **kw: self_ref().send_static_file(**kw),  # type: ignore'],
    ['methods = adapter.allowed_methods()  # type: ignore[union-attr]', 'methods = ctx.url_adapter.allowed_methods()  # type: ignore[union-attr]'],
    ['  // eslint-disable-next-line no-await-in-loop, no-loop-func', '  // eslint-disable-next-line no-loop-func -- each retry waits'],
    ['const a = b; // @ts-ignore', 'const a = c; // @ts-ignore'],
    ['import os  # noqa: F401 E501', 'import os  # noqa: F401'],
    ['# pylint: disable=unused-import,wrong-import-order', '# pylint: disable=unused-import'],
    ['@SuppressWarnings({"unused", "rawtypes"})', '@SuppressWarnings("unused")'],
    ['@SuppressWarnings(value = {"unused"})', '@SuppressWarnings("unused")'],
    ['#[allow(clippy::a, clippy::b)]', '#[allow(clippy::a)]'],
    ['/* istanbul ignore next */ a();', '/* istanbul ignore next */ b();'],
    // A list it cannot read is kept only when the marker's text is the same.
    ['x = f()  # noqa: see the note above', 'y = g()  # noqa: see the note above'],
  ];
  for (const [before, after] of kept) {
    assert.deepEqual(itemsOf('checks-silenced', [file('src/x.py', { removed: [[4, before]], added: [[4, after]] })]), [], after);
  }
  // Widened, of another kind, or the removed line is in another hunk: still found.
  const widened = [
    ['x = f()  # type: ignore[arg-type]', 'x = g()  # type: ignore'],
    ['x = f()  # noqa: F401', 'x = f()  # noqa: F401, E501'],
    ['// eslint-disable-next-line no-console', '// eslint-disable-next-line no-console, no-eval'],
    ['x = f()  # noqa', 'x = f()  # noqa  # type: ignore'],
    ['// eslint-disable-next-line no-console', '// eslint-disable-line no-console'],
    ['x = f()  # noqa: F401', 'x = f()  # noqa: F401 E501'],
    ['@SuppressWarnings("unused")', '@SuppressWarnings("all")'],
    ['#[allow(clippy::a)]', '#[allow(clippy::all)]'],
    ['/* istanbul ignore next */', '/* istanbul ignore file */'],
    // A deleted bare marker does not excuse a new coded one: they share no code.
    ['x = f()  # type: ignore', 'y = g()  # type: ignore[arg-type]'],
    ['@SuppressWarnings(Lint.ALL)', '@SuppressWarnings(Lint.SOME)'],
    ['x = f()  # noqa: see the note above', 'x = f()  # noqa: see the note below'],
  ];
  for (const [before, after] of widened) {
    assert.equal(itemsOf('checks-silenced', [file('src/x.py', { removed: [[4, before]], added: [[4, after]] })]).length, 1, after);
  }
  const apart = (line, text, hunk) => Object.defineProperty({ line, text }, 'hunk', { value: hunk });
  const elsewhere = { path: 'src/x.py', status: 'modified',
    removed: [apart(4, 'a = f()  # type: ignore', 1)], added: [apart(90, 'b = g()  # type: ignore', 2)] };
  assert.equal(itemsOf('checks-silenced', [elsewhere]).length, 1);
  // One replaced line excuses one added line, not two.
  const twice = file('src/x.py', { removed: [[4, 'a = f()  # type: ignore']], added: [[4, 'a = g()  # type: ignore'], [5, 'b = g()  # type: ignore']] });
  assert.deepEqual(itemsOf('checks-silenced', [twice]).map((item) => item.line), [5]);
});

test('two removed expects and one added is assertions-removed with the two removed lines', () => {
  const files = [file('a.test.js', {
    removed: [[5, '  expect(a).toBe(1);'], [6, '  expect(b).toBe(2);']], added: [[5, '  expect(a).toBeTruthy();']],
  })];
  const found = itemsOf('assertions-removed', files);
  assert.deepEqual(found.map((item) => [item.line, item.side, item.matched, item.cite]),
    [[5, 'base', 'expect(', `a.test.js:5@${BASE}`], [6, 'base', 'expect(', `a.test.js:6@${BASE}`]]);
  assert.deepEqual(itemsOf('assertions-removed', [file('a.test.js', { removed: [[5, 'expect(a)']], added: [[5, 'expect(b)']] })]), []);
  assert.deepEqual(itemsOf('assertions-removed', [file('src/a.js', { removed: [[5, 'assert(a)']] })]), []);
  assert.deepEqual(itemsOf('assertions-removed', [file('a.test.js', { status: 'deleted', removed: [[5, 'assert(a)']] })]), []);
});

test('removed bare Python assert statements are found', () => {
  const found = itemsOf('assertions-removed', [file('tests/test_a.py', { removed: [[4, '    assert x == y'], [5, '    assert ok, "why"']] })]);
  assert.deepEqual(found.map((item) => [item.line, item.matched]), [[4, 'assert'], [5, 'assert']]);
  assert.deepEqual(itemsOf('assertions-removed', [file('test/a.js', { removed: [[4, 'assert x == y']] })]), []);
});

test('removed Rust assert_eq!, assert_ne! and debug_assert! macros are found', () => {
  const removed = [[1, '    assert_eq!(a, b);'], [2, '    assert_ne!(a, b);'], [3, '    debug_assert!(ok);'], [4, '    debug_assert_eq!(a, b);']];
  const found = itemsOf('assertions-removed', [file('tests/a.rs', { removed })]);
  assert.deepEqual(found.map((item) => item.matched), ['assert_eq!', 'assert_ne!', 'debug_assert!', 'debug_assert_eq!']);
});

test('a renamed test file cites its removed assertions at the old path', () => {
  const found = itemsOf('assertions-removed', [file('test/b.js', { status: 'renamed', from: 'test/a.js', removed: [[2, 'assert.ok(x);']] })]);
  assert.deepEqual([found[0].path, found[0].cite], ['test/a.js', `test/a.js:2@${BASE}`]);
});

const workflow = '.github/workflows/ci.yml';

test('continue-on-error: true in a workflow is ci-loosened', () => {
  const found = itemsOf('ci-loosened', [file(workflow, { added: [[12, '        continue-on-error: true']] })]);
  assert.deepEqual([found.length, found[0].line, found[0].matched], [1, 12, 'continue-on-error: true']);
  assert.deepEqual(itemsOf('ci-loosened', [file('src/a.yml', { added: [[12, 'continue-on-error: true']] })]), []);
});

test('|| true, ; exit 0 and if: false are ci-loosened when gained', () => {
  const added = [[1, '      - run: npm test || true'], [2, '          go vet ./...; exit 0'], [3, '    if: false'], [4, '    if: ${{ false }}']];
  assert.equal(itemsOf('ci-loosened', [file(workflow, { added })]).length, 4);
  const edited = [file(workflow, { removed: [[1, '  - run: rm x || true']], added: [[1, '  - run: rm y || true']] })];
  assert.deepEqual(itemsOf('ci-loosened', edited), []);
});

test('a removed test or lint command with no equivalent added is ci-loosened at the base', () => {
  const found = itemsOf('ci-loosened', [file(workflow, { removed: [[7, '      - run: npm run lint'], [8, '          pytest -q']] })]);
  assert.deepEqual(found.map((item) => [item.line, item.side]), [[7, 'base'], [8, 'base']]);
  const replaced = [file(workflow, { removed: [[7, '      - run: npm test']], added: [[7, '      - run: npm run test:ci']] })];
  assert.deepEqual(itemsOf('ci-loosened', replaced), []);
  const moved = [file(workflow, { removed: [[7, '  - run: cargo test']] }), file('.github/workflows/t.yml', { added: [[3, '  - run: cargo test']] })];
  assert.deepEqual(itemsOf('ci-loosened', moved), []);
  const other = [file(workflow, { removed: [[2, '    name: Run tests'], [3, '  test:'], [4, '      - uses: actions/checkout@v4'], [5, '      - run: npm ci']] })];
  assert.deepEqual(itemsOf('ci-loosened', other), []);
});

test('"test": "vitest run || true" is scripts-loosened', () => {
  const found = itemsOf('scripts-loosened', [file('package.json', {
    removed: [[6, '    "test": "vitest run",']], added: [[6, '    "test": "vitest run || true",']],
  })]);
  assert.deepEqual([found.length, found[0].line, found[0].side, found[0].matched], [1, 6, 'head', '|| true']);
});

test('scripts-loosened: a removed check script, --passWithNoTests and --no-verify; dependencies and --silent are not counted', () => {
  const removed = itemsOf('scripts-loosened', [file('pkg/package.json', { removed: [[4, '    "lint": "eslint .",']] })]);
  assert.deepEqual([removed[0].side, removed[0].cite], ['base', `pkg/package.json:4@${BASE}`]);
  assert.equal(itemsOf('scripts-loosened', [file('package.json', { added: [[4, '"test:unit": "jest --passWithNoTests"']] })]).length, 1);
  assert.equal(itemsOf('scripts-loosened', [file('package.json', { added: [[4, '"release": "git push --no-verify"']] })]).length, 1);
  assert.equal(itemsOf('scripts-loosened', [file('.husky/pre-commit', { added: [[1, 'git commit --no-verify']] })]).length, 1);
  const quiet = [file('package.json', {
    removed: [[3, '"test": "jest --silent",'], [9, '"check": "^1.0.0",']], added: [[3, '"test": "jest",']],
  })];
  assert.deepEqual(itemsOf('scripts-loosened', quiet), []);
});

test('coverage 80 → 60 is config-loosened; 60 → 80 is not', () => {
  const change = (was, is) => [file('vitest.config.ts', { removed: [[8, `      lines: ${was},`]], added: [[8, `      lines: ${is},`]] })];
  const found = itemsOf('config-loosened', change(80, 60));
  assert.deepEqual([found.length, found[0].line, found[0].side, found[0].matched], [1, 8, 'head', 'lines: 60']);
  assert.deepEqual(itemsOf('config-loosened', change(60, 80)), []);
});

test('config-loosened reads fail_under and --cov-fail-under', () => {
  assert.equal(itemsOf('config-loosened', [file('.coveragerc', { removed: [[2, 'fail_under = 90']], added: [[2, 'fail_under = 50']] })]).length, 1);
  assert.equal(itemsOf('config-loosened', [file(workflow, {
    removed: [[2, '  - run: pytest --cov-fail-under=90']], added: [[2, '  - run: pytest --cov-fail-under=10']],
  })]).length, 1);
});

test('"strict": false in tsconfig.json is config-loosened, and so is removing a strict flag', () => {
  const off = itemsOf('config-loosened', [file('tsconfig.json', { added: [[4, '    "strict": false,']], removed: [[4, '    "strict": true,']] })]);
  assert.deepEqual([off.length, off[0].side, off[0].line], [1, 'head', 4]);
  const gone = itemsOf('config-loosened', [file('app/tsconfig.build.json', { removed: [[5, '    "noImplicitAny": true,']] })]);
  assert.deepEqual([gone.length, gone[0].side, gone[0].cite], [1, 'base', `app/tsconfig.build.json:5@${BASE}`]);
  assert.deepEqual(itemsOf('config-loosened', [file('src/a.json', { added: [[4, '"strict": false']] })]), []);
});

test('an ESLint rule turned from error to off or warn is config-loosened', () => {
  const files = [file('.eslintrc.json', {
    removed: [[3, '    "no-undef": "error",'], [4, '    "eqeqeq": 2,']], added: [[3, '    "no-undef": "off",'], [4, '    "eqeqeq": ["warn", "always"],']],
  })];
  assert.equal(itemsOf('config-loosened', files).length, 2);
  assert.deepEqual(itemsOf('config-loosened', [file('eslint.config.mjs', { added: [[3, "'no-alert': 'off',"]] })]), []);
});

test('weakeningInText finds eslint-disable in an added block', () => {
  const found = weakeningInText({ path: 'src/a.js', text: 'const a = 1;\r\n// eslint-disable-next-line\r\nb();', testPatterns: [] });
  assert.deepEqual(found, [{ id: 'checks-silenced', line: 2, matched: 'eslint-disable' }]);
});

test('weakeningInText applies the added-text checks for the file kind', () => {
  const ids = (name, text) => weakeningInText({ path: name, text, testPatterns: [] }).map((hit) => hit.id);
  assert.deepEqual(ids('a.test.js', "it.only('x', f)"), ['test-skipped']);
  assert.deepEqual(ids(workflow, 'continue-on-error: true\n- run: x || true'), ['ci-loosened', 'ci-loosened']);
  assert.deepEqual(ids('tsconfig.json', '"strict": false'), ['config-loosened']);
  assert.deepEqual(ids('package.json', '"test": "exit 0"'), ['scripts-loosened']);
  assert.deepEqual(ids('.eslintrc.json', '"eqeqeq": "off"'), []);
});

test('a check is unchecked when a file of its kind could not be read', () => {
  const unreadable = (name) => ({ ...file(name), unreadable: 'not text (binary or UTF-16)' });
  const unchecked = (name) => run([unreadable(name)]).filter((check) => !check.checked).map((check) => check.id);
  assert.deepEqual(unchecked('test/a.test.js'), ['test-skipped', 'assertions-removed', 'checks-silenced']);
  assert.deepEqual(unchecked('src/a.js'), ['checks-silenced']);
  assert.deepEqual(unchecked(workflow), ['ci-loosened', 'config-loosened']);
  assert.deepEqual(unchecked('package.json'), ['scripts-loosened', 'config-loosened']);
  assert.deepEqual(unchecked('tsconfig.json'), ['config-loosened']);
  assert.deepEqual(unchecked('test/fixtures/a.png'), []);
  const [check] = run([unreadable('src/a.js')]).filter((each) => !each.checked);
  assert.equal(check.reason, 'could not read src/a.js: not text (binary or UTF-16)');
});

test('a command that gains a prefix or a wrapper is still run', () => {
  const after_ = ['cd web && npm test', 'CI=1 npm test', 'sudo -E npm test', 'xvfb-run -a npm test', 'env FOO="a b" npm test',
    'time npm test', 'docker compose run --rm web npm test', 'npm ci; npm test', 'npm ci || npm test'];
  for (const command of after_) {
    const files = [file(workflow, { removed: [[7, '      - run: npm test']], added: [[7, `      - run: ${command}`]] })];
    assert.deepEqual(itemsOf('ci-loosened', files), [], command);
  }
  const echoed = [file(workflow, { removed: [[7, '      - run: npm test']], added: [[7, '      - run: echo "npm test"']] })];
  assert.equal(itemsOf('ci-loosened', echoed).length, 1);
  const prefixed = [file(workflow, { removed: [[7, '      - run: cd web && CI=1 npm test']] })];
  assert.equal(itemsOf('ci-loosened', prefixed).length, 1);
});

test('an unrelated removed marker does not hide a newly added one', () => {
  const cases = [
    ['  - run: rm -f x || true', '  - run: npm test || true'],
    ['  - run: npm run clean || true', '  - run: npm test || true'],
  ];
  for (const [was, is] of cases) {
    assert.equal(itemsOf('ci-loosened', [file(workflow, { removed: [[1, was]], added: [[1, is]] })]).length, 1, is);
  }
  const apart = (rows) => rows.map(([line, text, hunk]) => Object.defineProperty({ line, text }, 'hunk', { value: hunk }));
  const moved = { path: workflow, status: 'modified', removed: apart([[3, '    continue-on-error: true', 1]]), added: apart([[30, '    continue-on-error: true', 2]]) };
  assert.equal(itemsOf('ci-loosened', [moved]).length, 1);
  const hooks = [file('.husky/pre-push', { removed: [[1, 'git fetch --no-verify']], added: [[1, 'npm publish --no-verify']] })];
  assert.equal(itemsOf('scripts-loosened', hooks).length, 1);
});

test('|| true and ; exit 0 count only in commands', () => {
  const added = [[1, "    if: github.ref == 'x' || true"], [2, '    name: build || true'], [3, '      NOTE: a; exit 0']];
  assert.deepEqual(itemsOf('ci-loosened', [file(workflow, { added })]), []);
  assert.equal(itemsOf('ci-loosened', [file(workflow, { added: [[1, '    script: make || true'], [2, '  - make || true']] })]).length, 2);
});

test('a quoted coverage key is matched without a stray quote', () => {
  const found = itemsOf('config-loosened', [file('package.json', { removed: [[8, '"lines": 80,']], added: [[8, '"lines": 60,']] })]);
  assert.equal(found[0].matched, 'lines: 60');
});

test('every ESLint rule on a line is read', () => {
  const files = [file('.eslintrc.json', {
    removed: [[3, '"rules": { "a": "off", "eqeqeq": "error", "no-undef": 2 }']],
    added: [[3, '"rules": { "a": "off", "eqeqeq": "off", "no-undef": 0 }']],
  })];
  assert.deepEqual(itemsOf('config-loosened', files).map((item) => item.matched).sort(), ['"eqeqeq": "off"', '"no-undef": 0']);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-weakening-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function repository(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  const env = { ...process.env, ...isolatedGitEnv(tmp), GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (file_, text) => fs.writeFileSync(path.join(dir, file_), text);
  const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'c'); return git('rev-parse', 'HEAD').trim(); };
  git('init', '-q', '-b', 'main');
  return { dir, git, write, commit };
}

test('a file marked -diff or holding a NUL byte is still read line by line', () => {
  const { dir, write, commit } = repository('attributes');
  write('.gitattributes', '*.test.js -diff\n');
  write('a.test.js', 'one\n');
  write('b.js', 'one\n');
  write('wide.test.ts', 'one\n');
  const from = commit();
  write('a.test.js', "one\nit.skip('x', f)\n");
  write('b.js', `one\n// @ts-ignore\n// ${'x'.repeat(40)}\0\n`);
  write('wide.test.ts', Buffer.from("\ufeffit.skip('x', f)\n", 'utf16le'));
  const to = commit();
  const files = diffLines(dir, { from, to });
  const checks = Object.fromEntries(run(files).map((check) => [check.id, check]));
  assert.deepEqual(checks['test-skipped'].items.map((item) => item.path), ['a.test.js']);
  assert.deepEqual(checks['checks-silenced'].items.map((item) => item.path), ['b.js']);
  assert.equal(checks['test-skipped'].checked, false);
  assert.match(checks['test-skipped'].reason, /wide\.test\.ts/);

  write('c.test.js', "it.skip('y', f)\n// \0\n");
  write('d.bin', Buffer.from([0, 1, 2]));
  const tree = Object.fromEntries(diffLines(dir, { worktree: true }).map((entry) => [entry.path, entry]));
  assert.equal(tree['c.test.js'].added.length, 2);
  assert.equal(tree['d.bin'].unreadable, 'not text (binary or UTF-16)');
});

// A pair on which git's myers and patience algorithms choose different hunks.
const ALGORITHM = ['y\nx\n{\n}\n}\n', 'x\n}\nx\ny\n}\n'];

test("a user's diff settings do not move a hunk", () => {
  const { dir, git, write, commit } = repository('settings');
  write('a.py', ALGORITHM[0]);
  write('b.py', 'def a():\n    pass\n\ndef c():\n    pass\n');
  const from = commit();
  write('a.py', ALGORITHM[1]);
  write('b.py', 'def a():\n    pass\n\ndef b():\n    pass\n\ndef c():\n    pass\n');
  const to = commit();
  const expected = JSON.stringify(diffLines(dir, { from, to }));
  git('config', 'diff.algorithm', 'patience');
  git('config', 'diff.indentHeuristic', 'false');
  assert.equal(JSON.stringify(diffLines(dir, { from, to })), expected);
});

test('diffLines reports line numbers, renames, deletions, binaries and untracked files', () => {
  const { dir, git, write } = repository('repo');
  write('a b.txt', 'one\ntwo\nthree\n');
  write('old.txt', 'k1\nk2\nk3\nk4\nk5\n');
  write('gone.txt', '-- dashes\n');
  write('bin.dat', Buffer.from([0, 1, 2]));
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const from = git('rev-parse', 'HEAD').trim();
  write('a b.txt', 'one\nTWO\nthree\n++ plus\n');
  git('mv', 'old.txt', 'new.txt');
  write('new.txt', 'k1\nk2\nk3\nk4\nK5\n');
  git('rm', '-q', 'gone.txt');
  write('bin.dat', Buffer.from([0, 9, 9]));
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  const to = git('rev-parse', 'HEAD').trim();

  const by = (files) => Object.fromEntries(files.map((entry) => [entry.path, entry]));
  const got = by(diffLines(dir, { from, to }));
  assert.deepEqual(got['a b.txt'], { path: 'a b.txt', status: 'modified',
    added: lines([2, 'TWO'], [4, '++ plus']), removed: lines([2, 'two']) });
  assert.deepEqual(got['new.txt'], { path: 'new.txt', from: 'old.txt', status: 'renamed', added: lines([5, 'K5']), removed: lines([5, 'k5']) });
  assert.deepEqual(got['gone.txt'], { path: 'gone.txt', status: 'deleted', added: [], removed: lines([1, '-- dashes']) });
  assert.deepEqual(got['bin.dat'], { path: 'bin.dat', status: 'modified', added: [], removed: [], unreadable: 'not text (binary or UTF-16)' });

  write('a b.txt', 'one\nTWO\nthree\n++ plus\nfive\n');
  write('fresh.txt', 'x\r\ny\r\n');
  const tree = by(diffLines(dir, { worktree: true }));
  assert.deepEqual(tree['a b.txt'].added, lines([5, 'five']));
  assert.deepEqual(tree['fresh.txt'], { path: 'fresh.txt', status: 'added', added: lines([1, 'x'], [2, 'y']), removed: [] });
  assert.deepEqual(diffLines(dir, { cached: true }), []);
  git('add', 'fresh.txt');
  assert.deepEqual(diffLines(dir, { cached: true }).map((entry) => [entry.path, entry.added.length]), [['fresh.txt', 2]]);
});

test('a file whose patch passes maxFileBytes keeps no lines and says why; the next file is still read', () => {
  const { dir, git, write } = repository('capped');
  write('big.js', 'a\n');
  write('small.js', 'b\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const from = git('rev-parse', 'HEAD').trim();
  write('big.js', `${'x'.repeat(40)}\n`.repeat(10));
  write('small.js', 'c\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  const to = git('rev-parse', 'HEAD').trim();
  write('untracked.js', 'y'.repeat(200));
  const by = (files) => Object.fromEntries(files.map((entry) => [entry.path, entry]));
  const got = by(diffLines(dir, { from, to, maxFileBytes: 100 }));
  assert.deepEqual(got['big.js'], { path: 'big.js', status: 'modified', added: [], removed: [], unreadable: 'patch over 100 bytes' });
  assert.deepEqual(got['small.js'].added, lines([1, 'c']));
  assert.deepEqual(got['small.js'].removed, lines([1, 'b']));
  assert.equal(by(diffLines(dir, { worktree: true, maxFileBytes: 100 }))['untracked.js'].unreadable, 'patch over 100 bytes');
  // The default cap is 5 MB.
  assert.equal(MAX_PATCH_BYTES, 5 * 1024 * 1024);
  assert.equal(by(diffLines(dir, { from, to }))['big.js'].added.length, 10);
});
