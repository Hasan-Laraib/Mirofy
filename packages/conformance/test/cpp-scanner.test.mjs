// The C and C++ include adapter (row 2.22).
//
// Same two halves as every other adapter test: the facts it must find, and the
// Gap it must record where analysis honestly stops. An adapter that only ever
// emits facts has not been shown to obey the rule.
//
// C is the language where "resolve the import" is most tempting to fake: the
// rule lives in compiler flags, not in the source. So every test here pins
// lookup to something that is actually in the repository -- the including
// file's directory, or a directory the build files name -- and everything else
// is either a system/third-party header named by the language's own rule, or
// a Gap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  cppAdapter, CPP_EXTENSIONS, includeDirs, includeSearchPaths, stripComments,
} from '../../scanner/src/adapters/cpp.mjs';
import { runAdapter } from '../../scanner/src/adapter.mjs';
import { classifyTarget } from '../../model/src/derive.mjs';

const REVISION = 'c'.repeat(40);
const NL = String.fromCharCode(10);
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

/** A throwaway git repository. git, because the walk asks it what to ignore. */
function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-cpp-'));
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  return root;
}

const scan = (repoRoot) => runAdapter(cppAdapter, { repoRoot, revision: REVISION });

test('[2.22] a quoted include resolves to a file that is there, or it is a Gap', async () => {
  const repoRoot = makeRepo({
    'src/a.c': ['#include <stdio.h>', '', '#include "b.h"', '#include "missing.h"', ''].join(NL),
    'src/b.h': '#pragma once' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  const edge = facts.find((fact) => fact.object === 'src/b.h');
  assert.ok(edge, `the header beside the file is found: ${JSON.stringify(facts)}`);
  assert.equal(edge.subject, 'src/a.c');
  assert.equal(edge.predicate, 'depends-on');
  assert.equal(edge.provenance, 'statically-derived');
  assert.deepEqual(edge.location, { path: 'src/a.c', lines: [3, 3] });

  // Resolving nowhere is not "probably a system header". The quoted form says
  // the author expected a file they control, and it is not there.
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.equal(gaps[0].path, 'src/a.c');
  assert.match(gaps[0].reason, /missing\.h/);
  assert.match(gaps[0].reason, /line 4/);
  assert.ok(!facts.some((fact) => /missing/.test(fact.object)),
    'and no edge is invented for it');
});

test('[2.22] the extension list is the one the brief names, headers included', () => {
  assert.deepEqual([...CPP_EXTENSIONS].sort(),
    ['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx', '.inl', '.ipp']);
});

test('[2.22] a quoted include resolves through include_directories in CMakeLists.txt', async () => {
  const repoRoot = makeRepo({
    'CMakeLists.txt': [
      'cmake_minimum_required(VERSION 3.20)',
      'project(demo C)',
      'include_directories(include)',
      'add_executable(demo src/main.c)',
      '',
    ].join(NL),
    'src/main.c': '#include "util/x.h"' + NL,
    'include/util/x.h': '#pragma once' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['include/util/x.h']);
  assert.deepEqual(facts[0].location.lines, [1, 1]);
});

test('[2.22] the including file\'s own directory is searched before the include dirs', async () => {
  // The order every C compiler uses for the quoted form. Reversing it would
  // send a local `config.h` to a same-named header somewhere else.
  const repoRoot = makeRepo({
    'CMakeLists.txt': 'include_directories(include)' + NL,
    'src/a.c': '#include "config.h"' + NL,
    'src/config.h': '' + NL,
    'include/config.h': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['src/config.h']);
});

test('[2.22] angle-bracket includes are system or third-party headers unless an include dir holds them', async () => {
  const repoRoot = makeRepo({
    'CMakeLists.txt': 'target_include_directories(app PUBLIC include PRIVATE ${GEN_DIR} $<BUILD_INTERFACE:gen>)' + NL,
    'src/main.cpp': [
      '#include <stdio.h>',
      '#include <boost/asio.hpp>',
      '#include <app/api.hpp>',
      '',
    ].join(NL),
    'include/app/api.hpp': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, [], 'a skipped variable or generator expression only narrows lookup');
  assert.deepEqual(facts.map((fact) => fact.object).sort(), [
    'include/app/api.hpp',        // found in a directory the build declares
    'package:cpp:boost/asio.hpp', // not in the repository: named, not drawn
    'package:cpp:stdio.h',
  ]);
  assert.equal(classifyTarget('package:cpp:stdio.h').kind, 'node-builtin',
    'counted and named rather than drawn, like every other language\'s standard library');
});

test('[2.22] an angle-bracket include is NOT looked up beside the including file', async () => {
  // `<b.h>` searches the include path only. Finding it next door would be a
  // lookup the compiler does not do.
  const repoRoot = makeRepo({
    'src/a.c': '#include <b.h>' + NL,
    'src/b.h': '' + NL,
  });
  const { facts } = await scan(repoRoot);
  assert.deepEqual(facts.map((fact) => fact.object), ['package:cpp:b.h']);
});

test('[2.22] a computed include is a Gap, never a guess', async () => {
  const repoRoot = makeRepo({
    'a.c': ['#define MACRO_HEADER "b.h"', '#include MACRO_HEADER', ''].join(NL),
    'b.h': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /computed include/);
  assert.match(gaps[0].reason, /line 2/);
});

test('[2.22] a header found in two include dirs is a Gap naming both', async () => {
  // Which one wins is decided by the order of -I flags, and the union of every
  // CMakeLists.txt in a repository has no order a compiler ever sees.
  const repoRoot = makeRepo({
    'CMakeLists.txt': 'include_directories(one two)' + NL,
    'src/a.c': '#include "common.h"' + NL,
    'one/common.h': '' + NL,
    'two/common.h': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /one\/common\.h/);
  assert.match(gaps[0].reason, /two\/common\.h/);
});

test('[2.22] an include inside a comment is not a fact, and one inside a string is not either', async () => {
  const repoRoot = makeRepo({
    'a.c': [
      '// #include "ghost1.h"',
      '/*',
      '#include "ghost2.h"',
      '*/',
      'const char *s = "/* not a comment";',
      '#include <stdlib.h> /* trailing */',
      // A digit separator opens no character literal, so the comment after
      // it is still a comment and the include inside it is still prose.
      'int n = 1\'000; /*',
      '#include "ghost3.h"',
      '*/',
      '#include <string.h>',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['package:cpp:stdlib.h', 'package:cpp:string.h']);
  assert.deepEqual(facts[0].location.lines, [6, 6], 'the line number survives the blanking');
  assert.deepEqual(facts[1].location.lines, [10, 10]);
});

test('[2.22] stripComments keeps every newline, keeps string contents, and knows raw strings', () => {
  const source = [
    'a', '// gone', '/* also', 'gone */', 'b "keep // this"',
    'auto r = R"x(a " /* still string */ )x";', '// gone too', '',
  ].join(NL);
  const stripped = stripComments(source);
  assert.equal(stripped.split(NL).length, source.split(NL).length,
    'a blanking pass that loses a newline moves every citation after it');
  assert.ok(stripped.includes('keep // this'), 'a double slash inside a string literal is not a comment');
  assert.ok(stripped.includes('/* still string */'), 'a raw string can hold a quote and a comment opener');
  assert.ok(!stripped.includes('gone too'), 'and the comment after the raw string is still a comment');
});

test('[2.22] a CRLF checkout is read, not silently skipped', async () => {
  const repoRoot = makeRepo({
    'src/a.cpp': ['#include "b.hpp"', '#include <vector>', ''].join(CRLF),
    'src/b.hpp': '#pragma once' + CRLF,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['src/b.hpp', 'package:cpp:vector']);
  assert.deepEqual(facts[1].location.lines, [2, 2]);
});

test('[2.22] headers are inventoried and scanned for their own includes', async () => {
  const repoRoot = makeRepo({
    'lib/a.h': '#include "b.h"' + NL,
    'lib/b.h': '' + NL,
    'README.md': '#include "nothing.h"' + NL,
  });
  const { facts, inventory } = await scan(repoRoot);
  assert.deepEqual(inventory, ['lib/a.h', 'lib/b.h']);
  assert.deepEqual(facts.map((fact) => `${fact.subject} -> ${fact.object}`), ['lib/a.h -> lib/b.h']);
});

test('[2.22] an empty repository reads nothing and reports nothing', async () => {
  const result = await scan(makeRepo({}));
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});

test('[2.22] a repository with no C or C++ reads nothing and reports nothing', async () => {
  const repoRoot = makeRepo({ 'index.js': 'export const x = 1;' + NL });
  const result = await scan(repoRoot);
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});

test('[2.22] an include that climbs out of the repository is a Gap, not a file outside it', async () => {
  const repoRoot = makeRepo({ 'a.c': '#include "../../etc/passwd.h"' + NL });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
});

test('[2.22] includeDirs reads literal relative paths from CMake and compile_commands.json', () => {
  const repoRoot = makeRepo({
    'CMakeLists.txt': [
      '# include_directories(commented/out)',
      'include_directories(BEFORE SYSTEM include "quoted dir")',
      'add_subdirectory(lib)',
      '',
    ].join(NL),
    'lib/CMakeLists.txt': [
      'target_include_directories(core',
      '  PUBLIC',
      '    public',
      '    $<INSTALL_INTERFACE:also/skipped>',
      '    /usr/include',
      '  PRIVATE ../shared)',
      '',
    ].join(NL),
  });
  // Written once the root is known: compile_commands.json holds absolute
  // paths, and one inside the repository is exactly what is being tested.
  fs.writeFileSync(path.join(repoRoot, 'compile_commands.json'), JSON.stringify([
    {
      directory: path.join(os.tmpdir(), 'elsewhere'),
      file: 'x.c',
      arguments: ['cc', `-I${path.join(repoRoot, 'third_party')}`, '-I', '/usr/local/include', '-c', 'x.c'],
    },
    { directory: repoRoot, file: 'y.c', command: 'cc -Igen -I ./tools/inc -c y.c' },
  ]));

  const files = ['CMakeLists.txt', 'lib/CMakeLists.txt', 'compile_commands.json'];
  assert.deepEqual(includeDirs(repoRoot, files).sort(), [
    'gen', 'include', 'lib/public', 'quoted dir', 'shared', 'third_party', 'tools/inc',
  ]);
});

test('[2.22] ${CMAKE_CURRENT_SOURCE_DIR} and ${CMAKE_CURRENT_LIST_DIR} are this CMakeLists.txt\'s directory', () => {
  // Outside a function or macro both name the directory the file is in, which
  // the repository states. Any other variable is configuration and stays
  // skipped -- PROJECT_SOURCE_DIR depends on which project() is in effect.
  const repoRoot = makeRepo({
    'lib/CMakeLists.txt': [
      'target_include_directories(core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)',
      'include_directories(${CMAKE_CURRENT_LIST_DIR})',
      'include_directories(${CMAKE_CURRENT_SOURCE_DIR}/${SUBDIR})',
      'include_directories(${PROJECT_SOURCE_DIR}/proj ${CMAKE_SOURCE_DIR}/top)',
      'include_directories(prefix${CMAKE_CURRENT_SOURCE_DIR}/odd)',
      // CMake concatenates: this is `libinclude` and `lib-x`, not lib/include.
      'include_directories(${CMAKE_CURRENT_SOURCE_DIR}include ${CMAKE_CURRENT_LIST_DIR}-x)',
      '',
    ].join(NL),
  });
  assert.deepEqual(includeDirs(repoRoot, ['lib/CMakeLists.txt']).sort(), ['lib', 'lib/include']);
});

test('[2.22] include calls inside a function() or macro() body are not read', () => {
  // There ${CMAKE_CURRENT_SOURCE_DIR} is the CALLER's directory, and even a
  // literal path is relative to it. Only running CMake can say which that is.
  const repoRoot = makeRepo({
    'CMakeLists.txt': [
      'function(add_lib name)',
      '  target_include_directories(${name} PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/fn_expanded)',
      '  include_directories(fn_literal)',
      'endfunction()',
      'MACRO(setup)',
      '  include_directories(macro_literal)',
      'ENDMACRO()',
      'include_directories(top)',
      '',
    ].join(NL),
  });
  assert.deepEqual(includeDirs(repoRoot, ['CMakeLists.txt']), ['top']);
});

test('[2.22] -isystem serves both include forms, and -iquote serves the quoted form only', async () => {
  const repoRoot = makeRepo({
    'src/a.c': ['#include "q.h"', '#include <q.h>', '#include <s.h>', '#include "s.h"', ''].join(NL),
    'quote/q.h': '' + NL,
    'sys/s.h': '' + NL,
  });
  fs.writeFileSync(path.join(repoRoot, 'compile_commands.json'), JSON.stringify([
    { directory: repoRoot, file: 'src/a.c', command: 'cc -iquote quote -isystem sys -c src/a.c' },
    { directory: repoRoot, file: 'src/b.c', arguments: ['cc', '-iquotequote', '-isystemsys', '-c', 'src/b.c'] },
  ]));
  execFileSync('git', ['add', '-A'], { cwd: repoRoot, stdio: 'ignore' });
  assert.deepEqual(includeSearchPaths(repoRoot, ['compile_commands.json']),
    { dirs: ['sys'], quoteDirs: ['quote'] });

  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => `${fact.location.lines[0]} ${fact.object}`), [
    '1 quote/q.h',      // -iquote: the quoted form finds it
    '2 package:cpp:q.h', // and the angle form does not look there
    '3 sys/s.h',        // -isystem: both forms
    '4 sys/s.h',
  ]);
});

test('[2.22] $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}...> is read; $<INSTALL_INTERFACE:...> is not', async () => {
  // The CMake idiom for "my own headers, while building me": hiredis writes
  // exactly this. Skipping it recorded every `<hiredis.h>` in its own examples
  // as a third-party package -- a silent wrong edge, worse than a gap. The
  // install form names a path under the install prefix, which is not in the
  // repository at all, so it stays unread.
  const repoRoot = makeRepo({
    'CMakeLists.txt': [
      'add_library(foo foo.c)',
      'target_include_directories(foo PUBLIC $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}>',
      '  $<INSTALL_INTERFACE:include/foo>)',
      '',
    ].join(NL),
    'lib/CMakeLists.txt': 'target_include_directories(bar PUBLIC "$<BUILD_INTERFACE:${CMAKE_CURRENT_LIST_DIR}/include>")' + NL,
    'foo.h': 'int foo(void);' + NL,
    'lib/include/bar.h': '' + NL,
    'examples/a.c': ['#include <foo.h>', '#include <bar.h>', ''].join(NL),
  });
  assert.deepEqual(includeDirs(repoRoot, ['CMakeLists.txt', 'lib/CMakeLists.txt']).sort(), ['', 'lib/include']);
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object).sort(), ['foo.h', 'lib/include/bar.h']);
});

test('[2.22] a generator expression whose inner path is not this directory stays unread', () => {
  // A relative path inside $<BUILD_INTERFACE:...> is not made absolute by
  // target_include_directories the way a plain one is, and a nested
  // expression or a list is evaluation. Narrowing lookup is the honest outcome.
  const repoRoot = makeRepo({
    'CMakeLists.txt': [
      'target_include_directories(foo PUBLIC $<BUILD_INTERFACE:gen>',
      '  $<BUILD_INTERFACE:${GEN_DIR}> $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/a;${CMAKE_CURRENT_SOURCE_DIR}/b>',
      '  $<$<CONFIG:Debug>:${CMAKE_CURRENT_SOURCE_DIR}/debug>)',
      '',
    ].join(NL),
  });
  assert.deepEqual(includeDirs(repoRoot, ['CMakeLists.txt']), []);
});

test('[2.22] a quoted include of a standard header the repository lacks is the standard header', async () => {
  // `#include "limits.h"` falls back to the angle-form search when nothing is
  // beside the file -- that is the language rule, not a guess -- and the
  // name is one the C or C++ standard library defines. It is recorded as
  // `<limits.h>` would be. Any other unresolved quoted name stays a Gap.
  const repoRoot = makeRepo({
    'sds.c': ['#include "limits.h"', '#include "cstdio"', '#include "testhelp.h"', ''].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts.map((fact) => fact.object).sort(), ['package:cpp:cstdio', 'package:cpp:limits.h']);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /testhelp\.h/);
});

test('[2.22] a quoted standard-header name the repository does hold resolves to that file', async () => {
  const repoRoot = makeRepo({ 'src/a.c': '#include "limits.h"' + NL, 'src/limits.h': '' + NL });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['src/limits.h']);
});
