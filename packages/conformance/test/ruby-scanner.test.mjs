// The Ruby require adapter (row 2.25).
//
// Same two halves as every other adapter test: the facts it must find, and the
// Gap it must record where analysis honestly stops.
//
// Ruby has two lookups, and the test keeps them apart. `require_relative` is
// relative to the file that says it, which the source states. `require` walks
// $LOAD_PATH, which is runtime state -- so it is resolved only against the
// directories the repository itself names (`lib`, and a gemspec's
// require_paths), and a name found nowhere in the repository is a package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  rubyAdapter, loadPaths, testLoadPaths, stripComments,
} from '../../scanner/src/adapters/ruby.mjs';
import { runAdapter } from '../../scanner/src/adapter.mjs';
import { classifyTarget } from '../../model/src/derive.mjs';

const REVISION = 'e'.repeat(40);
const NL = String.fromCharCode(10);
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

/** A throwaway git repository. git, because the walk asks it what to ignore. */
function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-ruby-'));
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  return root;
}

const scan = (repoRoot) => runAdapter(rubyAdapter, { repoRoot, revision: REVISION });
const objects = (facts) => facts.map((fact) => fact.object);

test('[2.25] require_relative resolves against the file, require against the load path', async () => {
  const repoRoot = makeRepo({
    'app/controllers/users_controller.rb': [
      "require_relative '../models/user'",
      "require_relative '../models/missing'",
      "require 'acme/client'",
      "require 'json'",
      '',
    ].join(NL),
    'app/models/user.rb': 'class User; end' + NL,
    'lib/acme/client.rb': 'module Acme; end' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(objects(facts), ['app/models/user.rb', 'lib/acme/client.rb', 'package:gem:json']);
  const edge = facts[0];
  assert.equal(edge.subject, 'app/controllers/users_controller.rb');
  assert.equal(edge.predicate, 'depends-on');
  assert.equal(edge.provenance, 'statically-derived');
  assert.deepEqual(edge.location, { path: 'app/controllers/users_controller.rb', lines: [1, 1] });
  assert.deepEqual(facts[1].location.lines, [3, 3]);

  // A relative require that lands on nothing is a Gap at its own line, never
  // an edge to a file that is not there.
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.equal(gaps[0].path, 'app/controllers/users_controller.rb');
  assert.match(gaps[0].reason, /^require_relative at line 2 names "\.\.\/models\/missing", which /);
  assert.equal(classifyTarget('package:gem:json').kind, 'external-package');
});

test('[2.25] autoload with a literal path resolves like require; a computed one is a Gap', async () => {
  // `autoload :Client, 'acme/client'` loads that file on first use of the
  // constant: the same $LOAD_PATH lookup require does, deferred.
  const repoRoot = makeRepo({
    'lib/acme.rb': [
      'module Acme',
      "  autoload :Client, 'acme/client'",
      '  autoload(:Server, "acme/server")',
      '  autoload :Other, File.join(__dir__, name)',
      '  def self.autoload?(name) = false',
      'end',
      '',
    ].join(NL),
    'lib/acme/client.rb': 'module Acme; class Client; end; end' + NL,
    'lib/acme/server.rb': 'module Acme; class Server; end; end' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(objects(facts), ['lib/acme/client.rb', 'lib/acme/server.rb']);
  assert.deepEqual(facts.map((fact) => fact.location), [
    { path: 'lib/acme.rb', lines: [2, 2] }, { path: 'lib/acme.rb', lines: [3, 3] },
  ]);
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.match(gaps[0].reason, /^autoload at line 4 is a computed autoload \(File\.join\(__dir__, name\)\)/);
});

test('[2.25] a require that names no repository file is a package, by its top segment', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': ["require 'net/http'", "require 'active_support/core_ext/hash'", "require 'rails'", ''].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['package:gem:net', 'package:gem:active_support', 'package:gem:rails']);
});

test('[2.25] a gem is an external package even where its name is a Node builtin', () => {
  // `require 'net/http'` and the `http` gem share names with Node's builtins.
  // Read as bare `package:http`, the real gem was hidden as a node-builtin.
  for (const name of ['http', 'net', 'zlib', 'json']) {
    assert.deepEqual(classifyTarget(`package:gem:${name}`), { kind: 'external-package', name });
  }
});

test('[2.25] the .rb suffix may be written or left off, and parentheses too', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': [
      "require_relative 'b.rb'",
      "require_relative('b')",
      'require_relative "b"',
      "require('acme/c.rb')",
      "require 'acme/c' if defined?(Acme)",
      "require 'acme/c' unless ENV['X']",
      '',
    ].join(NL),
    'lib/b.rb': '' + NL,
    'lib/acme/c.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['lib/b.rb', 'lib/b.rb', 'lib/b.rb', 'lib/acme/c.rb', 'lib/acme/c.rb', 'lib/acme/c.rb']);
  assert.deepEqual(facts.map((fact) => fact.location.lines[0]), [1, 2, 3, 4, 5, 6]);
});

test('[2.25] File.expand_path with __dir__ or __FILE__ is deterministic, and resolves', async () => {
  // `__FILE__` is the file itself, so `'../x'` against it is the file's own
  // directory plus x. `__dir__` is the directory, so `'x'` is beside it.
  const repoRoot = makeRepo({
    'bin/tool': '' + NL,
    'bin/run.rb': [
      "require File.expand_path('../helper', __FILE__)",
      "require File.expand_path('helper', __dir__)",
      'require File.expand_path("../lib/acme", __dir__)',
      "require File.expand_path('helper', File.dirname(__FILE__))",
      "require(File.expand_path('../../lib/acme', __FILE__))",
      '',
    ].join(NL),
    'bin/helper.rb': '' + NL,
    'lib/acme.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['bin/helper.rb', 'bin/helper.rb', 'lib/acme.rb', 'bin/helper.rb', 'lib/acme.rb']);
});

test('[2.25] a computed require is a Gap, never a guess', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': [
      'require some_var',
      'require "acme/#{name}"',
      "require File.expand_path('x', base)",
      "require 'acme/' + name",
      'require_relative path',
      '',
    ].join(NL),
    'lib/acme/x.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 5, JSON.stringify(gaps));
  gaps.forEach((gap, index) => {
    assert.match(gap.reason, /computed require/);
    assert.match(gap.reason, new RegExp(`at line ${index + 1} `));
  });
});

test('[2.25] a require found in two load-path directories is a Gap naming both', async () => {
  const repoRoot = makeRepo({
    'gems/one/one.gemspec': 'Gem::Specification.new { |s| s.name = "one" }' + NL,
    'gems/two/two.gemspec': 'Gem::Specification.new { |s| s.require_paths = ["src"] }' + NL,
    'gems/one/lib/shared.rb': '' + NL,
    'gems/two/src/shared.rb': '' + NL,
    'app.rb': "require 'shared'" + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.match(gaps[0].reason, /gems\/one\/lib\/shared\.rb/);
  assert.match(gaps[0].reason, /gems\/two\/src\/shared\.rb/);
});

test('[2.25] spec and test are on the load path, as lib is', async () => {
  const repoRoot = makeRepo({
    'spec/spec_helper.rb': '' + NL,
    'spec/a_spec.rb': "require 'spec_helper'" + NL,
    'test/test_helper.rb': '' + NL,
    'test/a_test.rb': "require 'test_helper'" + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => `${fact.subject} -> ${fact.object}`),
    ['spec/a_spec.rb -> spec/spec_helper.rb', 'test/a_test.rb -> test/test_helper.rb']);
});

test('[2.25] a deeper file sharing a gem\'s name is not that gem', async () => {
  // `require 'logger'` is Ruby's logger. `lib/acme/logger.rb` is reached as
  // `acme/logger`; matching it by file name would be the guess.
  const repoRoot = makeRepo({
    'lib/acme/logger.rb': '' + NL,
    'lib/acme.rb': ["require 'logger'", "require 'acme/logger'", ''].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['package:gem:logger', 'lib/acme/logger.rb']);
});

test('[2.25] a namespaced name the repository holds off the load path is a Gap, not a gem', async () => {
  // Rails puts app/services on the load path at run time; nothing the adapter
  // reads says so. `package:gem:billing` would claim a published copy of the
  // repository's own code. A single segment stays a gem (see logger above).
  const repoRoot = makeRepo({
    'app/services/billing/charge.rb': '' + NL,
    'app/services/logger.rb': '' + NL,
    'app/jobs/charge_job.rb': ["require 'billing/charge'", "require 'logger'", ''].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(objects(facts), ['package:gem:logger']);
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.equal(gaps[0].reason, 'require at line 1 names "billing/charge", which is in this repository '
    + '(app/services/billing/charge.rb) but not on a declared load path');
});

test('[2.25] testLoadPaths reads .rspec and Rake::TestTask libs', async () => {
  const repoRoot = makeRepo({
    '.rspec': ['--require spec_helper', '-I support', '-Iextra:more', '--default-path checks', ''].join(NL),
    'Rakefile': [
      'Rake::TestTask.new do |t|',
      "  t.libs << 'tlib'",
      "  t.libs.push('pushed', name)",
      '  t.libs += Dir["computed"]',
      'end',
      '',
    ].join(NL),
    'gems/x/tasks/test.rake': "Rake::TestTask.new { |t| t.libs = %w[inner] }" + NL,
    'support/helper.rb': '' + NL,
    'checks/a.rb': "require 'helper'" + NL,
  });
  assert.deepEqual(testLoadPaths(repoRoot, ['.rspec', 'Rakefile', 'gems/x/tasks/test.rake']),
    ['support', 'extra', 'more', 'checks', 'tlib', 'pushed', 'gems/x/tasks/inner', 'spec', 'test']);
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.filter((fact) => fact.subject === 'checks/a.rb').map((fact) => fact.object),
    ['support/helper.rb']);
});

test('[2.25] require relative to the working directory, or climbing out, is a Gap', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': ["require './lib/b'", "require_relative '../../outside'", "require '/etc/x'", ''].join(NL),
    'lib/b.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 3, JSON.stringify(gaps));
  assert.match(gaps[0].reason, /working directory/);
  assert.match(gaps[1].reason, /climbs above the repository root/);
});

test('[2.25] loadPaths gives lib and every gemspec require_paths literal', () => {
  const repoRoot = makeRepo({
    'acme.gemspec': [
      'Gem::Specification.new do |spec|',
      "  # spec.require_paths = ['commented']",
      "  spec.require_paths = ['lib', \"ext/acme\"]",
      '  spec.require_paths << "more"',
      '  spec.require_paths += Dir["computed/*"]',
      'end',
      '',
    ].join(NL),
    'sub/sub.gemspec': 'Gem::Specification.new { |s| s.require_paths = %w[src ../shared] }' + NL,
    'plain/plain.gemspec': 'Gem::Specification.new { |s| s.name = "plain" }' + NL,
    'single/single.gemspec': "Gem::Specification.new { |s| s.require_path = 'code' }" + NL,
  });
  const files = ['acme.gemspec', 'sub/sub.gemspec', 'plain/plain.gemspec', 'single/single.gemspec'];
  assert.deepEqual(loadPaths(repoRoot, files),
    ['lib', 'ext/acme', 'more', 'sub/src', 'shared', 'plain/lib', 'single/code']);
  assert.deepEqual(loadPaths(repoRoot, []), ['lib']);
});

test('[2.25] .rb, .rake, .gemspec, Rakefile, Gemfile and config.ru are inventoried', async () => {
  const repoRoot = makeRepo({
    'Rakefile': "require 'rake/testtask'" + NL,
    'Gemfile': ["source 'https://rubygems.org'", "gem 'rails', require: false", ''].join(NL),
    'lib/tasks/db.rake': "require_relative '../acme'" + NL,
    'lib/acme.rb': '' + NL,
    'lib/acme/version.rb': '' + NL,
    'README.md': "require 'nothing'" + NL,
    'acme.gemspec': "require_relative 'lib/acme/version'" + NL,
    'config.ru': ["require_relative 'lib/acme'", 'run Acme::App', ''].join(NL),
  });
  const { facts, gaps, inventory } = await scan(repoRoot);
  assert.deepEqual(inventory, ['Gemfile', 'Rakefile', 'acme.gemspec', 'config.ru', 'lib/acme.rb',
    'lib/acme/version.rb', 'lib/tasks/db.rake']);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => `${fact.subject} -> ${fact.object}`).sort(), [
    'Rakefile -> package:gem:rake',
    'acme.gemspec -> lib/acme/version.rb',
    'config.ru -> lib/acme.rb',
    'lib/tasks/db.rake -> lib/acme.rb',
  ]);
});

test('[2.25] requires inside def and task blocks are read, Kernel.require too, and send is computed', async () => {
  const repoRoot = makeRepo({
    'lib/tasks/db.rake': [
      'task :migrate do',
      "  require 'sequel'",
      'end',
      'def load_all',
      "  require_relative '../acme'",
      "  Kernel.require 'pg'",
      "  ::Kernel.require('mysql2')",
      'end',
      "send(:require, 'yaml')",
      'public_send :require_relative, name',
      '',
    ].join(NL),
    'lib/acme.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts.map((fact) => `${fact.location.lines[0]} ${fact.object}`),
    ['2 package:gem:sequel', '5 lib/acme.rb', '6 package:gem:pg', '7 package:gem:mysql2']);
  assert.equal(gaps.length, 2, JSON.stringify(gaps));
  assert.match(gaps[0].reason, /^require at line 9 is a computed require \(send\(:require, 'yaml'\)\)/);
  assert.match(gaps[1].reason, /^require_relative at line 10 is a computed require/);
});

test('[2.25] a literal that never closes is a Gap, never a silent stop', async () => {
  // Each probe either reads the require after it, or says it could not.
  const probes = {
    // A division read as a regex ends at the line, so the next line is code.
    'lib/division.rb': ['half = total /2', "require 'a'", ''].join(NL),
    // A shift read as a heredoc never finds its tag.
    'lib/shift.rb': ['list <<FOO', "require 'c'", ''].join(NL),
    'lib/quote.rb': ["require 'before'", "x = 'oops", 'require "after"', ''].join(NL),
    'lib/percent.rb': ['s = %q(open', "require 'after'", ''].join(NL),
  };
  const { facts, gaps } = await scan(makeRepo(probes));
  const factsOf = (rel) => facts.filter((fact) => fact.subject === rel).map((fact) => fact.object);
  const gapsOf = (rel) => gaps.filter((gap) => gap.path === rel).map((gap) => gap.reason);
  assert.deepEqual(factsOf('lib/division.rb'), ['package:gem:a']);
  assert.deepEqual(gapsOf('lib/division.rb'), []);
  assert.deepEqual(factsOf('lib/shift.rb'), []);
  assert.deepEqual(gapsOf('lib/shift.rb'),
    ['literal opened at line 1 never closes; requires after it were not read']);
  assert.deepEqual(factsOf('lib/quote.rb'), ['package:gem:before']);
  assert.deepEqual(gapsOf('lib/quote.rb'),
    ['literal opened at line 2 never closes; requires after it were not read']);
  assert.deepEqual(gapsOf('lib/percent.rb'),
    ['literal opened at line 1 never closes; requires after it were not read']);
});

test('[2.25] a require inside a comment, =begin block, heredoc or string is not a fact', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': [
      "# require 'ghost1'",
      "x = 1 # require 'ghost2'",
      '=begin',
      "require 'ghost3'",
      '=end',
      'msg = "require \'ghost4\'"',
      "sql = <<~SQL",
      "  require 'ghost5'",
      'SQL',
      "other = <<-'EOS'.strip",
      "  require 'ghost6' # #{x}",
      '  EOS',
      "re = /require 'ghost7'/",
      "h = { require: 'ghost8' }",
      "obj.require 'ghost9'",
      "def require(name) = name",
      "s = %q(require 'ghost10')",
      "require 'real'",
      '',
    ].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['package:gem:real']);
  assert.deepEqual(facts[0].location.lines, [18, 18], 'the line number survives the blanking');
});

test('[2.25] stripComments keeps every newline and every string', () => {
  const source = ['a # gone', '=begin', 'gone', '=end', 'b "keep # this"', "c = 'x' # gone too", ''].join(NL);
  const stripped = stripComments(source);
  assert.equal(stripped.split(NL).length, source.split(NL).length);
  assert.ok(stripped.includes('keep # this'), 'a hash inside a string literal is not a comment');
  assert.ok(!stripped.includes('gone'));
});

test('[2.25] a CRLF checkout is read, not silently skipped', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': ["require_relative 'b'", '=begin', "require 'ghost'", '=end', 'x = <<~T', "require 'ghost'", 'T', "require 'json'", ''].join(CRLF),
    'lib/b.rb': '' + CRLF,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['lib/b.rb', 'package:gem:json']);
  assert.deepEqual(facts[1].location.lines, [8, 8]);
});

test('[2.25] an empty repository reads nothing and reports nothing', async () => {
  const result = await scan(makeRepo({}));
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});

test('[2.25] a repository with no Ruby reads nothing and reports nothing', async () => {
  const result = await scan(makeRepo({ 'index.js': "require('json')" + NL }));
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});

test('[2.25] each sub-project puts its own spec, test and lib on the load path', async () => {
  // sinatra-contrib/spec/*_spec.rb says `require 'spec_helper'`, run by rspec
  // from sinatra-contrib, where its own spec/ is on the load path. Only the
  // root's spec/ was added, so all 15 became `package:gem:spec_helper` -- a
  // silent wrong edge. Each file gets the conventional directories of the
  // nearest directory holding a gemspec, Gemfile or Rakefile: a run from one
  // sub-project does not see another's spec/, so three spec_helpers are not
  // an ambiguity.
  const repoRoot = makeRepo({
    'spec/spec_helper.rb': '' + NL,
    'spec/root_spec.rb': "require 'spec_helper'" + NL,
    'sub/sub.gemspec': 'Gem::Specification.new { |s| s.name = "sub" }' + NL,
    'sub/spec/spec_helper.rb': '' + NL,
    'sub/spec/a_spec.rb': "require 'spec_helper'" + NL,
    'other/Gemfile': "source 'https://rubygems.org'" + NL,
    'other/lib/other_thing.rb': '' + NL,
    'other/test/test_helper.rb': "require 'other_thing'" + NL,
    'other/test/b_test.rb': "require 'test_helper'" + NL,
    'other/spec/spec_helper.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => `${fact.subject} -> ${fact.object}`).sort(), [
    'other/test/b_test.rb -> other/test/test_helper.rb',
    'other/test/test_helper.rb -> other/lib/other_thing.rb',
    'spec/root_spec.rb -> spec/spec_helper.rb',
    'sub/spec/a_spec.rb -> sub/spec/spec_helper.rb',
  ]);
});

test('[2.25] a computed require quotes the argument, not the syntax after it', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': [
      "Dir['x/*.rb'].each { |f| require f }",
      'require lib if lib',
      'require(path) unless loaded',
      'require "#{engine}" if x',
      '',
    ].join(NL),
  });
  const { gaps } = await scan(repoRoot);
  assert.deepEqual(gaps.map((gap) => gap.reason.match(/computed require \((.*)\): the file/)[1]),
    ['f', 'lib', 'path', '"#{engine}"']);
});
