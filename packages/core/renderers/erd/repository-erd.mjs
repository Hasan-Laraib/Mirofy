// A repository's database schema, as an ERD document, read from source.
//
// WHAT IT READS. Two kinds of schema source:
//   - SQL files, replayed as migrations in path order (Flyway's `V<version>__`
//     files by version number, and a leading number compared as a number), in
//     Postgres, MySQL and SQLite syntax. The lexer knows `--`, `#` at the start
//     of a line and `/* */` comments, '' strings, $tag$ dollar quotes, and
//     "double", `backtick` and [bracket] quoted names, so a statement inside a
//     comment or a string is never read as one. Understood: CREATE TABLE
//     (columns, types, NOT NULL, inline and table-level PRIMARY KEY, UNIQUE,
//     REFERENCES and FOREIGN KEY, composite keys, IF NOT EXISTS), ALTER TABLE
//     (ADD/DROP/RENAME/MODIFY/CHANGE COLUMN, ALTER COLUMN TYPE and NOT NULL,
//     RENAME TO, ADD/DROP CONSTRAINT, DROP PRIMARY KEY, DROP FOREIGN KEY),
//     RENAME TABLE, DROP TABLE, CREATE UNIQUE INDEX and DROP INDEX.
//   - `*.prisma` files: `model` blocks (fields, `?`, `@id`, `@@id`, `@unique`,
//     `@@unique`, `@relation(fields: [...], references: [...])`). A list field
//     (`Post[]`) is the many side of a relation; it is not a column.
// When a Prisma schema is present it is authoritative: the SQL under its
// `migrations/` directory is generated from it and is skipped, with a note.
// Other SQL is still read, and a table set that disagrees with Prisma's is a
// Gap; Prisma is what is drawn.
//
// WHAT IT CLAIMS. A table is a CREATE TABLE (or a model) that survives the
// replay; a relationship is a declared foreign key. Cardinality comes only
// from keys: a foreign key is many-to-one; one whose columns are also UNIQUE,
// or are the whole primary key, is one-to-one; a nullable one is optional at
// the parent end (the renderer draws that from the column). A column named
// `user_id` with no REFERENCES is not a relationship -- that would be a guess
// -- and such columns are counted in one summary Gap. Pinned to a revision,
// every table, column and relationship cites the line of the statement that
// last shaped it.
//
// WHAT IT IGNORES, because it cannot change a table, its columns or its keys:
// data statements (INSERT, UPDATE, DELETE, SELECT, WITH, MERGE, COPY,
// TRUNCATE ...), transaction control (BEGIN, COMMIT ...), session settings
// (SET, PRAGMA, USE), privileges (GRANT, REVOKE), COMMENT ON, maintenance
// (ANALYZE, VACUUM), plain (non-unique) indexes, and extensions, schemas,
// sequences, roles, policies and non-enum types. Down migrations are not
// replayed: `*.down.sql`, Flyway `U` undo files, and anything after a dbmate
// `-- migrate:down` or goose `-- +goose Down` marker.
//
// WHAT IT REFUSES TO GUESS, each recorded as a Gap: a statement it does not
// understand (CREATE VIEW, a trigger, a function, a DO block, dynamic SQL,
// CREATE TABLE AS ...), at its line; an ALTER on a table no CREATE declared
// (a Gap, never a new table); a key that names a table or column nothing
// declares; a second CREATE TABLE of a table that exists (the first is kept);
// enum types (noted, not drawn as tables); Prisma's implicit many-to-many
// relations (the join table is not in the schema); tables beyond the cap.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The schema's caps. */
const MAX_GAPS = 200;
const MAX_TYPE = 48;
const MAX_NAME = 80;
export const DEFAULT_MAX_TABLES = 150;

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// ---------------------------------------------------------------------------
// Which files, in which order
// ---------------------------------------------------------------------------

export const isSqlFile = (file) => /\.sql$/i.test(file);
export const isPrismaFile = (file) => /\.prisma$/i.test(file);

/** A down migration: replaying it would undo the schema it belongs to. */
function downMigration(file) {
  const base = file.slice(file.lastIndexOf('/') + 1);
  return /(^|[._-])down\.sql$/i.test(base) || /^U\d[\w.]*__/.test(base);
}

// Flyway: V1__x.sql, V1_1__x.sql, V2.3__x.sql; repeatable R__x.sql run after.
const FLYWAY = /^([VR])((?:\d+[._]?)*\d*)__/;

/** The key a file name sorts by within its directory. */
function migrationKey(base) {
  const flyway = FLYWAY.exec(base);
  if (flyway) {
    const version = flyway[1] === 'V' ? flyway[2].split(/[._]/).filter(Boolean).map(Number) : null;
    return { group: flyway[1] === 'V' ? 1 : 2, version, base };
  }
  const leading = /^(\d+)/.exec(base);
  return { group: 0, number: leading ? BigInt(leading[1]) : null, base };
}

function compareBase(a, b) {
  const ka = migrationKey(a);
  const kb = migrationKey(b);
  if (ka.group !== kb.group) return ka.group - kb.group;
  if (ka.version && kb.version) {
    for (let i = 0; i < Math.max(ka.version.length, kb.version.length); i += 1) {
      const d = (ka.version[i] ?? 0) - (kb.version[i] ?? 0);
      if (d) return d;
    }
  }
  // A leading number compares as a number, so 2_x runs before 10_x; zero
  // padding (001_x < 002_y) sorts the same either way.
  if (ka.number !== undefined && ka.number !== null && kb.number !== undefined && kb.number !== null && ka.number !== kb.number) {
    return ka.number < kb.number ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Migration files in the order they run: by path, segment by segment, and
 * within one directory by migration key (Flyway versions numerically,
 * versioned before repeatable; a leading number as a number).
 */
export function orderMigrations(files) {
  return [...files].sort((a, b) => {
    const sa = a.split('/');
    const sb = b.split('/');
    for (let i = 0; i < Math.min(sa.length, sb.length); i += 1) {
      if (sa[i] === sb[i]) continue;
      if (i === sa.length - 1 && i === sb.length - 1) return compareBase(sa[i], sb[i]);
      return sa[i] < sb[i] ? -1 : 1;
    }
    return sa.length - sb.length;
  });
}

// ---------------------------------------------------------------------------
// The SQL lexer
// ---------------------------------------------------------------------------

/**
 * @typedef {{kind: 'word'|'ident'|'string'|'number'|'punct', value: string, line: number, quote?: string}} Token
 * @typedef {{tokens: Token[], line: number}} Statement
 */

const ROUTINE = new Set(['TRIGGER', 'FUNCTION', 'PROCEDURE', 'EVENT']);

/**
 * Split SQL text into statements of tokens.
 *
 * Statements end at the delimiter (`;`, or what a MySQL `DELIMITER` line set)
 * outside strings, quoted names and comments. A trigger or routine body
 * written with BEGIN ... END (SQLite, MySQL) keeps its inner semicolons, and
 * so does a goose StatementBegin/StatementEnd block. Lexing stops at a down
 * migration marker, and at an unterminated string or comment, which is
 * returned as `error` so the caller can record where reading stopped.
 *
 * @returns {Statement[] & {error?: {line: number, detail: string}}}
 */
export function sqlStatements(text) {
  /** @type {any} */
  const statements = [];
  let tokens = [];
  let line = 1;
  let i = 0;
  let delimiter = ';';
  let goose = false;
  const n = text.length;
  const atLineStart = (k) => { let j = k - 1; while (j >= 0 && (text[j] === ' ' || text[j] === '\t')) j -= 1; return j < 0 || text[j] === '\n'; };
  const close = () => {
    if (tokens.length) statements.push({ tokens, line: tokens[0].line });
    tokens = [];
  };
  const fail = (at, detail) => { statements.error = { line: at, detail }; };
  const count = (from, to) => { for (let k = from; k < to; k += 1) if (text[k] === '\n') line += 1; };

  while (i < n) {
    const ch = text[i];
    if (ch === '\n') { line += 1; i += 1; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v' || ch === '﻿') { i += 1; continue; }
    // A MySQL client DELIMITER line, at the start of a statement.
    if (!tokens.length && /^delimiter[ \t]/i.test(text.slice(i, i + 10))) {
      const eol = text.indexOf('\n', i);
      const rest = text.slice(i + 9, eol === -1 ? n : eol).trim();
      if (rest) delimiter = rest;
      i = eol === -1 ? n : eol;
      continue;
    }
    // Inside a goose StatementBegin block a semicolon is part of the statement.
    if (!(goose && delimiter === ';') && text.startsWith(delimiter, i)) {
      close();
      i += delimiter.length;
      continue;
    }
    if ((ch === '-' && text[i + 1] === '-') || (ch === '#' && atLineStart(i))) {
      const eol = text.indexOf('\n', i);
      const comment = text.slice(i + (ch === '#' ? 1 : 2), eol === -1 ? n : eol).trim();
      if (/^(?:migrate:down|\+goose\s+down)\b/i.test(comment)) { close(); return statements; }
      if (/^\+goose\s+statementbegin\b/i.test(comment)) goose = true;
      if (/^\+goose\s+statementend\b/i.test(comment)) { goose = false; close(); }
      i = eol === -1 ? n : eol;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      // Block comments nest, as Postgres and the SQL standard have them:
      // /* a /* b */ still a comment */.
      let depth = 0;
      let k = i;
      while (k < n) {
        if (text[k] === '/' && text[k + 1] === '*') { depth += 1; k += 2; continue; }
        if (text[k] === '*' && text[k + 1] === '/') { depth -= 1; k += 2; if (depth === 0) break; continue; }
        k += 1;
      }
      if (depth > 0) { fail(line, 'unterminated /* comment'); return statements; }
      count(i, k);
      i = k;
      continue;
    }
    const start = line;
    if (ch === "'" || ((ch === 'E' || ch === 'e') && text[i + 1] === "'" && !/[\w$]/.test(text[i - 1] ?? ''))) {
      // Backslash escapes only in Postgres E'' strings; elsewhere '' is the
      // only escape the standard and every dialect here agree on.
      const escapes = ch !== "'";
      let k = escapes ? i + 2 : i + 1;
      let value = '';
      for (;;) {
        if (k >= n) { fail(start, 'unterminated string'); return statements; }
        const c = text[k];
        if (escapes && c === '\\') { value += text[k + 1] ?? ''; k += 2; continue; }
        if (c === "'") {
          if (text[k + 1] === "'") { value += "'"; k += 2; continue; }
          break;
        }
        value += c;
        k += 1;
      }
      count(i, k);
      tokens.push({ kind: 'string', value, line: start });
      i = k + 1;
      continue;
    }
    if (ch === '"' || ch === '`') {
      let k = i + 1;
      let value = '';
      for (;;) {
        if (k >= n) { fail(start, `unterminated ${ch}quoted name`); return statements; }
        if (text[k] === ch) {
          if (text[k + 1] === ch) { value += ch; k += 2; continue; }
          break;
        }
        value += text[k];
        k += 1;
      }
      count(i, k);
      tokens.push({ kind: 'ident', value, line: start, quote: ch });
      i = k + 1;
      continue;
    }
    if (ch === '[') {
      // [name] is a quoted name (SQLite, SQL Server); int[] and int[3] are
      // Postgres array types. A name starts with a letter, _ or a space.
      const end = text.indexOf(']', i);
      const eol = text.indexOf('\n', i);
      if (/[A-Za-z_ \p{L}]/u.test(text[i + 1] ?? '') && end !== -1 && (eol === -1 || end < eol)) {
        tokens.push({ kind: 'ident', value: text.slice(i + 1, end), line: start, quote: '[' });
        i = end + 1;
        continue;
      }
    }
    if (ch === '$') {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 64));
      if (tag) {
        const end = text.indexOf(tag[0], i + tag[0].length);
        if (end === -1) { fail(start, 'unterminated dollar-quoted string'); return statements; }
        count(i, end);
        tokens.push({ kind: 'string', value: text.slice(i + tag[0].length, end), line: start });
        i = end + tag[0].length;
        continue;
      }
    }
    const word = /^[A-Za-z_\p{L}][\w$\p{L}\p{N}]*/u.exec(text.slice(i, i + 256));
    if (word) {
      tokens.push({ kind: 'word', value: word[0], line: start });
      i += word[0].length;
      continue;
    }
    const number = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 64));
    if (number) {
      tokens.push({ kind: 'number', value: number[0], line: start });
      i += number[0].length;
      continue;
    }
    tokens.push({ kind: 'punct', value: ch, line: start });
    i += 1;
  }
  close();
  return statements;
}

/**
 * Re-join statements a routine body's semicolons split. The lexer cannot
 * tell a semicolon inside BEGIN ... END from one that ends a statement, so a
 * CREATE TRIGGER/FUNCTION/PROCEDURE keeps taking statements until its
 * BEGIN ... END (and CASE ... END) balance.
 */
function joinRoutines(statements) {
  const out = [];
  let open = null;
  let depth = 0;
  const walk = (tokens) => {
    for (let k = 0; k < tokens.length; k += 1) {
      const t = tokens[k];
      if (t.kind !== 'word') continue;
      const up = t.value.toUpperCase();
      const next = tokens[k + 1]?.kind === 'word' ? tokens[k + 1].value.toUpperCase() : '';
      if (up === 'BEGIN' || up === 'CASE') depth += 1;
      else if (up === 'END') {
        if (['IF', 'LOOP', 'WHILE', 'REPEAT'].includes(next)) { k += 1; continue; }
        depth -= 1;
        if (next === 'CASE') k += 1;
      }
    }
  };
  for (const statement of statements) {
    if (open) {
      open.tokens.push({ kind: 'punct', value: ';', line: statement.line }, ...statement.tokens);
      walk(statement.tokens);
      if (depth <= 0) { out.push(open); open = null; }
      continue;
    }
    const words = statement.tokens.slice(0, 8).filter((t) => t.kind === 'word').map((t) => t.value.toUpperCase());
    if (words[0] === 'CREATE' && words.some((w) => ROUTINE.has(w))) {
      depth = 0;
      walk(statement.tokens);
      if (depth > 0) { open = { tokens: [...statement.tokens], line: statement.line }; continue; }
    }
    out.push(statement);
  }
  if (open) out.push(open);
  return out;
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

// The default schemas: `public.users` in Postgres and `main.users` in SQLite
// are `users`. Any other qualifier is kept, because it names another schema.
const DEFAULT_SCHEMAS = new Set(['public', 'main']);

/** One identifier's lookup key: a double-quoted name is exact, others fold. */
const partKey = (token) => (token.quote === '"' ? token.value : token.value.toLowerCase());

/**
 * @typedef {{display: string, key: string, parts: Token[]}} Name
 */
function makeName(parts) {
  const kept = parts.length > 1 && DEFAULT_SCHEMAS.has(parts[0].value.toLowerCase()) ? parts.slice(1) : parts;
  return { display: kept.map((t) => t.value).join('.'), key: kept.map(partKey).join('.'), parts: kept };
}

// ---------------------------------------------------------------------------
// The schema state a replay builds
// ---------------------------------------------------------------------------

/**
 * @typedef {{path: string, line: number, label: string}} Cite
 * @typedef {{name: string, key: string, type: string, notNull: boolean, cite: Cite, unresolvedKey?: boolean, field?: string, dbName?: string}} Column
 * @typedef {{name: string|null, columns: Column[], cite: Cite}} KeySet
 * @typedef {{name: string|null, columns: Column[], ref: Table|null, refColumns: Column[]|null,
 *   pending: {name: Name, columns: string[]|null, dropped?: Cite}|null, cite: Cite}} ForeignKey
 * @typedef {{name: string, key: string, columns: Column[], pk: KeySet|null, uniques: KeySet[],
 *   fks: ForeignKey[], created: Cite, changed: Cite|null, order: number, dbName?: string, creating?: boolean}} Table
 */

class Schema {
  constructor() {
    /** @type {Table[]} */
    this.tables = [];
    /** @type {Array<{kind: string, path: string, detail: string}>} */
    this.gaps = [];
    /** @type {Map<string, {table: Table, set: KeySet}>} unique indexes by name */
    this.indexes = new Map();
    this.enums = [];
    this.order = 0;
    // Whether a Prisma map attribute made a drawn name differ from the model's.
    this.mapped = false;
  }

  /**
   * The table a name means. Exact first: an unquoted name was folded to
   * lower case when it was read (the Postgres rule) and a double-quoted one
   * kept as written, so `Mixed` finds `mixed`, never `"Mixed"`. Failing
   * that, a table that matches only when case is ignored: valid where the
   * database folds case (MySQL, SQLite), and a migration that ran is valid,
   * so one such table is the one it means. Two is not a choice to make: see
   * `ambiguous`.
   */
  find(name) {
    const exact = this.tables.find((t) => t.key === name.key);
    if (exact) return exact;
    const loose = this.loose(name);
    return loose.length === 1 ? loose[0] : null;
  }

  loose(name) {
    return this.tables.filter((t) => t.key.toLowerCase() === name.key.toLowerCase());
  }

  /** The tables a name could mean when it means none exactly, if more than one. */
  ambiguous(name) {
    if (this.tables.some((t) => t.key === name.key)) return null;
    const loose = this.loose(name);
    return loose.length > 1 ? loose : null;
  }

  /** Record why a statement's table was not found: absent, or ambiguous. */
  missing(name, cite, statement) {
    const tables = this.ambiguous(name);
    if (tables) {
      this.gap('ambiguous-name', cite, `${statement}: ${name.display} matches ${tables.length} tables that differ only in case (${tables.map((t) => t.name).join(', ')}); not applied`);
    } else {
      this.gap('undeclared-table', cite, `${statement}: no CREATE TABLE before it declares ${name.display}; not drawn`);
    }
  }

  gap(kind, cite, detail) {
    this.gaps.push({ kind, path: `${cite.path}:${cite.line}`, detail: clip(detail, 160) });
  }

  create(name, cite) {
    const table = { name: clip(name.display, 120), key: name.key, columns: [], pk: null, uniques: [], fks: [], created: cite, changed: null, order: this.order++ };
    this.tables.push(table);
    return table;
  }

  touch(table, cite) {
    if (cite !== table.created) table.changed = cite;
  }

  drop(table, cite, cascade) {
    this.tables = this.tables.filter((t) => t !== table);
    for (const [name, entry] of this.indexes) if (entry.table === table) this.indexes.delete(name);
    for (const other of this.tables) {
      for (const fk of [...other.fks]) {
        if (fk.ref !== table) continue;
        if (cascade) {
          // CASCADE drops the referencing constraints with the table.
          other.fks = other.fks.filter((f) => f !== fk);
          for (const column of fk.columns) column.cite = { ...cite, label: 'foreign key dropped' };
        } else {
          // Without it, only a database not enforcing keys (SQLite, MySQL
          // with checks off) lets this run, and the key is left naming a
          // table that is gone. It binds again if a table of that name is
          // created or renamed into place: the SQLite table rebuild.
          fk.pending = { name: { display: table.name, key: table.key, parts: [] }, columns: fk.refColumns.map((c) => c.name), dropped: cite };
          fk.ref = null;
          fk.refColumns = null;
        }
        this.touch(other, cite);
      }
    }
  }

  /** Resolve keys waiting for `table` by name. */
  bind(table) {
    for (const other of this.tables) {
      for (const fk of other.fks) {
        if (!fk.pending) continue;
        const wanted = fk.pending.name;
        if (wanted.key !== table.key && !(this.find(wanted) === table)) continue;
        this.resolve(other, fk, table);
      }
    }
  }

  /** Point a key at its parent, or record why it cannot be. */
  resolve(child, fk, parent) {
    const names = fk.pending.columns;
    let refColumns;
    if (names) {
      refColumns = names.map((name) => columnOf(parent, name));
      if (refColumns.some((c) => !c)) {
        const missing = names.filter((name) => !columnOf(parent, name));
        this.gap('fk-unresolved', fk.cite, `${child.name}.${fk.columns.map((c) => c.name).join(',')} references ${parent.name}(${missing.join(', ')}), which ${parent.name} does not declare; not drawn`);
        child.fks = child.fks.filter((f) => f !== fk);
        return;
      }
    } else if (parent.pk) {
      // REFERENCES t with no column list names t's primary key: the SQL
      // standard's rule, not a guess.
      refColumns = parent.pk.columns;
    } else {
      this.gap('fk-unresolved', fk.cite, `${child.name}.${fk.columns.map((c) => c.name).join(',')} references ${parent.name} with no column, and ${parent.name} has no primary key; not drawn`);
      child.fks = child.fks.filter((f) => f !== fk);
      return;
    }
    if (refColumns.length !== fk.columns.length) {
      this.gap('fk-unresolved', fk.cite, `${child.name}: a key of ${fk.columns.length} column(s) references ${refColumns.length} column(s) of ${parent.name}; not drawn`);
      child.fks = child.fks.filter((f) => f !== fk);
      return;
    }
    fk.ref = parent;
    fk.refColumns = refColumns;
    fk.pending = null;
  }
}

const columnOf = (table, name) => {
  const lower = name.toLowerCase();
  return table.columns.find((c) => c.name === name) ?? (table.columns.filter((c) => c.name.toLowerCase() === lower).length === 1
    ? table.columns.find((c) => c.name.toLowerCase() === lower) : undefined);
};

// ---------------------------------------------------------------------------
// The statement reader
// ---------------------------------------------------------------------------

class Cursor {
  /** @param {Token[]} tokens */
  constructor(tokens) {
    this.tokens = tokens;
    this.i = 0;
  }

  peek(offset = 0) { return this.tokens[this.i + offset]; }

  done() { return this.i >= this.tokens.length; }

  /** The upper-cased bare word at an offset, or ''. */
  word(offset = 0) {
    const t = this.peek(offset);
    return t && t.kind === 'word' ? t.value.toUpperCase() : '';
  }

  is(...words) { return words.every((w, k) => this.word(k) === w); }

  eat(...words) {
    if (!this.is(...words)) return false;
    this.i += words.length;
    return true;
  }

  punct(value, offset = 0) {
    const t = this.peek(offset);
    return Boolean(t && t.kind === 'punct' && t.value === value);
  }

  eatPunct(value) {
    if (!this.punct(value)) return false;
    this.i += 1;
    return true;
  }

  /** One identifier: a bare word or a quoted name. */
  ident() {
    const t = this.peek();
    if (!t || (t.kind !== 'word' && t.kind !== 'ident')) return null;
    this.i += 1;
    return t;
  }

  /** A possibly qualified name: a.b.c */
  name() {
    const first = this.ident();
    if (!first) return null;
    const parts = [first];
    while (this.punct('.') && this.peek(1) && (this.peek(1).kind === 'word' || this.peek(1).kind === 'ident')) {
      this.i += 1;
      parts.push(this.ident());
    }
    return makeName(parts);
  }

  /** Skip a balanced ( ... ) group starting here; returns its inner tokens. */
  group() {
    if (!this.punct('(')) return null;
    let depth = 0;
    const start = this.i;
    for (; this.i < this.tokens.length; this.i += 1) {
      const t = this.tokens[this.i];
      if (t.kind !== 'punct') continue;
      if (t.value === '(') depth += 1;
      else if (t.value === ')') {
        depth -= 1;
        if (depth === 0) {
          this.i += 1;
          return this.tokens.slice(start + 1, this.i - 1);
        }
      }
    }
    return null;
  }
}

/** Split tokens on commas at paren depth zero. */
function splitCommas(tokens) {
  const parts = [];
  let depth = 0;
  let current = [];
  for (const t of tokens) {
    if (t.kind === 'punct' && t.value === '(') depth += 1;
    if (t.kind === 'punct' && t.value === ')') depth -= 1;
    if (depth === 0 && t.kind === 'punct' && t.value === ',') {
      parts.push(current);
      current = [];
      continue;
    }
    current.push(t);
  }
  if (current.length) parts.push(current);
  return parts;
}

/** The column names of a ( a, b(10), c DESC ) list: the first name of each part. */
function columnList(tokens) {
  return splitCommas(tokens).map((part) => {
    const t = part[0];
    // An expression (lower(email)) is not a column: null marks it.
    if (!t || (t.kind !== 'word' && t.kind !== 'ident')) return null;
    if (part[1] && part[1].kind === 'punct' && part[1].value === '(' && t.kind === 'word') {
      // A MySQL prefix length, name(10), is still the column; a call is not.
      const inner = part.slice(2, -1);
      if (!(inner.length === 1 && inner[0].kind === 'number')) return null;
    }
    return t.value;
  });
}

// Words that end a column's type and begin its constraints.
const TYPE_STOP = new Set(['CONSTRAINT', 'NOT', 'NULL', 'PRIMARY', 'REFERENCES', 'UNIQUE', 'DEFAULT', 'CHECK', 'COLLATE',
  'GENERATED', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'COMMENT', 'ON', 'AS', 'IDENTITY', 'CHARSET', 'KEY', 'FIRST', 'AFTER',
  'INVISIBLE', 'VISIBLE', 'STORAGE', 'COMPRESSION']);

/** A type, as written, from tokens. */
function typeText(tokens) {
  let out = '';
  for (const t of tokens) {
    const value = t.kind === 'string' ? `'${t.value}'` : t.kind === 'ident' ? t.value : t.value;
    if (t.kind === 'punct') out += value;
    else if (out && !/[(,[.]$/.test(out)) out += ` ${value}`;
    else out += value;
  }
  return clip(out || '(no type)', MAX_TYPE);
}

/** Consume REFERENCES t [(cols)] [MATCH x] [ON DELETE|UPDATE action] [DEFERRABLE ...]. */
function readReferences(cur) {
  const target = cur.name();
  if (!target) return null;
  let columns = null;
  if (cur.punct('(')) columns = columnList(cur.group() ?? []);
  for (;;) {
    if (cur.eat('MATCH')) { cur.i += 1; continue; }
    if (cur.is('ON', 'DELETE') || cur.is('ON', 'UPDATE')) {
      cur.i += 2;
      if (cur.eat('SET', 'NULL') || cur.eat('SET', 'DEFAULT') || cur.eat('NO', 'ACTION')) continue;
      cur.i += 1;
      continue;
    }
    if (cur.eat('NOT', 'DEFERRABLE') || cur.eat('DEFERRABLE')) continue;
    if (cur.eat('INITIALLY')) { cur.i += 1; continue; }
    break;
  }
  return { target, columns };
}

/**
 * Read one column definition: name, type, and inline constraints.
 * @returns {{name: Token, type: string, notNull: boolean, pk: boolean, unique: boolean, refs: Array<{target: Name, columns: (string|null)[]|null}>, null: boolean} | null}
 */
function readColumnDef(tokens) {
  const cur = new Cursor(tokens);
  const name = cur.ident();
  if (!name) return null;
  const typeTokens = [];
  while (!cur.done()) {
    const w = cur.word();
    if (w && TYPE_STOP.has(w)) break;
    if (w === 'CHARACTER' && cur.word(1) === 'SET') break;
    if (cur.punct('(')) { typeTokens.push(...[cur.peek(), ...(cur.group() ?? []), { kind: 'punct', value: ')', line: 0 }]); continue; }
    typeTokens.push(cur.peek());
    cur.i += 1;
  }
  const column = { name, type: typeText(typeTokens), notNull: false, pk: false, unique: false, refs: [], null: false };
  while (!cur.done()) {
    if (cur.eat('CONSTRAINT')) { cur.ident(); continue; }
    if (cur.eat('NOT', 'NULL')) { column.notNull = true; continue; }
    if (cur.eat('NULL')) { column.null = true; continue; }
    if (cur.eat('PRIMARY', 'KEY')) { column.pk = true; continue; }
    if (cur.eat('UNIQUE')) { cur.eat('KEY'); column.unique = true; continue; }
    if (cur.eat('REFERENCES')) {
      const ref = readReferences(cur);
      if (ref) column.refs.push(ref);
      continue;
    }
    if (cur.eat('DEFAULT')) {
      // One operand: a group, a call, a signed literal, or a word.
      if (cur.punct('-') || cur.punct('+')) cur.i += 1;
      if (cur.punct('(')) cur.group();
      else {
        cur.i += 1;
        if (cur.punct('(')) cur.group();
      }
      continue;
    }
    if (cur.punct('(')) { cur.group(); continue; }
    cur.i += 1;
  }
  return column;
}

/** The kind of table constraint a definition starts, or null for a column. */
function constraintKind(cur) {
  const w = cur.word();
  if (w === 'CONSTRAINT') return 'named';
  if (w === 'PRIMARY' && cur.word(1) === 'KEY') return 'pk';
  if (w === 'FOREIGN' && cur.word(1) === 'KEY') return 'fk';
  if (w === 'UNIQUE') return 'unique';
  if (w === 'CHECK' && cur.punct('(', 1)) return 'ignore';
  if (w === 'EXCLUDE') return 'ignore';
  if (w === 'FULLTEXT' || w === 'SPATIAL') return 'ignore';
  if (w === 'KEY' || w === 'INDEX') {
    // `KEY idx (col)` and `INDEX (col)` are MySQL indexes; `key varchar(10)`
    // is a column named key. Same shape, told apart by the group: a type's
    // holds a number, an index's names a column.
    if (cur.punct('(', 1)) return cur.peek(2)?.kind === 'number' ? null : 'ignore';
    const next = cur.peek(1);
    if (next && (next.kind === 'word' || next.kind === 'ident')) {
      if (cur.word(2) === 'USING') return 'ignore';
      if (cur.punct('(', 2) && cur.peek(3)?.kind !== 'number') return 'ignore';
    }
  }
  if (w === 'LIKE') return 'like';
  return null;
}

/**
 * The SQL replay. Mutates `schema`; one call per file, in order.
 */
function replayFile(schema, file, text) {
  const lexed = sqlStatements(text);
  const statements = joinRoutines(lexed);
  for (const statement of statements) {
    try {
      replayStatement(schema, file, statement);
    } catch (error) {
      // A malformed statement is a gap at its line, never a crash that
      // takes the rest of the schema with it.
      schema.gap('unparsed-statement', { path: file, line: statement.line, label: '' }, `${leading(statement)}: not understood (${String(error.message).slice(0, 80)})`);
    }
  }
  const error = /** @type {any} */ (lexed).error;
  if (error) schema.gap('unparsed-statement', { path: file, line: error.line, label: '' }, `${error.detail}; the rest of ${file} is not read`);
}

/** The first few words of a statement, for a gap's detail. */
function leading(statement) {
  return statement.tokens.slice(0, 4).map((t) => (t.kind === 'string' ? "'…'" : t.value)).join(' ').toUpperCase().slice(0, 60);
}

// Statements that cannot change a table, its columns or its keys. Read past
// silently, and listed in the header comment above so a reader knows which.
const IGNORED_FIRST = new Set(['INSERT', 'UPDATE', 'DELETE', 'SELECT', 'WITH', 'VALUES', 'MERGE', 'REPLACE', 'COPY', 'TRUNCATE',
  'LOCK', 'UNLOCK', 'BEGIN', 'START', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'END', 'SET', 'RESET', 'PRAGMA', 'USE',
  'GRANT', 'REVOKE', 'COMMENT', 'ANALYZE', 'ANALYSE', 'VACUUM', 'REINDEX', 'CHECKPOINT', 'NOTIFY', 'LISTEN', 'UNLISTEN',
  'EXPLAIN', 'SHOW', 'DISCARD', 'DEALLOCATE', 'SECURITY', 'FLUSH', 'OPTIMIZE']);
const IGNORED_OBJECTS = new Set(['EXTENSION', 'SCHEMA', 'SEQUENCE', 'ROLE', 'USER', 'DATABASE', 'COLLATION', 'DOMAIN', 'POLICY',
  'PUBLICATION', 'SUBSCRIPTION', 'TABLESPACE', 'SERVER', 'STATISTICS', 'TEXT', 'GROUP', 'OPERATOR', 'CAST', 'CONVERSION', 'LANGUAGE', 'DEFAULT']);
// Objects whose definition is code or a query, never a table this draws.
const NOT_DRAWN_OBJECTS = new Set(['VIEW', 'MATERIALIZED', 'TRIGGER', 'FUNCTION', 'PROCEDURE', 'RULE', 'EVENT', 'AGGREGATE', 'FOREIGN']);

function replayStatement(schema, file, statement) {
  const cur = new Cursor(statement.tokens);
  const cite = (line, label) => ({ path: file, line, label });
  const here = cite(statement.line, '');
  const first = cur.word();
  if (!first) {
    schema.gap('unparsed-statement', here, `${leading(statement)}: not a statement this reads`);
    return;
  }
  if (IGNORED_FIRST.has(first)) return;

  if (first === 'CREATE') {
    cur.i += 1;
    cur.eat('OR', 'REPLACE');
    let temporary = false;
    while (['GLOBAL', 'LOCAL', 'TEMPORARY', 'TEMP', 'UNLOGGED'].includes(cur.word())) {
      if (cur.word() !== 'UNLOGGED' && cur.word() !== 'GLOBAL' && cur.word() !== 'LOCAL') temporary = true;
      cur.i += 1;
    }
    if (cur.is('TABLE')) { cur.i += 1; createTable(schema, cur, statement, file, temporary); return; }
    if (cur.is('UNIQUE') || cur.is('INDEX')) { createIndex(schema, cur, statement, file); return; }
    // Index kinds that never enforce uniqueness.
    if (['FULLTEXT', 'SPATIAL', 'BITMAP', 'CLUSTERED', 'NONCLUSTERED'].includes(cur.word())) return;
    if (cur.is('TYPE')) {
      cur.i += 1;
      const name = cur.name();
      if (name && cur.eat('AS', 'ENUM')) schema.enums.push({ name: name.display, cite: here });
      return;
    }
    if (IGNORED_OBJECTS.has(cur.word())) return;
    if (NOT_DRAWN_OBJECTS.has(cur.word()) || cur.is('DEFINER') || cur.word() === 'ALGORITHM' || cur.word() === 'SQL') {
      schema.gap('unparsed-statement', here, `${leading(statement)}: not a table, and what it does to tables is not read`);
      return;
    }
    schema.gap('unparsed-statement', here, `${leading(statement)}: not understood`);
    return;
  }
  if (first === 'ALTER') {
    cur.i += 1;
    if (cur.eat('TABLE')) { alterTable(schema, cur, statement, file); return; }
    if (cur.is('ONLINE') || cur.is('IGNORE')) { cur.i += 1; if (cur.eat('TABLE')) { alterTable(schema, cur, statement, file); return; } }
    if (IGNORED_OBJECTS.has(cur.word()) || cur.word() === 'TYPE' || cur.word() === 'INDEX') return;
    schema.gap('unparsed-statement', here, `${leading(statement)}: not understood`);
    return;
  }
  if (first === 'DROP') {
    cur.i += 1;
    cur.eat('TEMPORARY');
    if (cur.eat('TABLE')) {
      const ifExists = cur.eat('IF', 'EXISTS');
      const names = [];
      do { const name = cur.name(); if (name) names.push(name); } while (cur.eatPunct(','));
      const cascade = cur.eat('CASCADE');
      for (const name of names) {
        const table = schema.find(name);
        if (!table) {
          if (!ifExists || schema.ambiguous(name)) schema.missing(name, here, `DROP TABLE ${name.display}`);
          continue;
        }
        schema.drop(table, here, cascade);
      }
      return;
    }
    if (cur.eat('INDEX')) {
      cur.eat('CONCURRENTLY');
      cur.eat('IF', 'EXISTS');
      const name = cur.name();
      const entry = name && schema.indexes.get(name.key.toLowerCase());
      if (entry) {
        entry.table.uniques = entry.table.uniques.filter((u) => u !== entry.set);
        schema.indexes.delete(name.key.toLowerCase());
        for (const column of entry.set.columns) column.cite = cite(statement.line, 'unique dropped');
        schema.touch(entry.table, here);
      }
      return;
    }
    if (cur.is('TYPE')) {
      cur.i += 1;
      cur.eat('IF', 'EXISTS');
      const name = cur.name();
      if (name) schema.enums = schema.enums.filter((e) => e.name !== name.display);
      return;
    }
    if (cur.word() === 'SCHEMA' || cur.word() === 'DATABASE') {
      schema.gap('unparsed-statement', here, `${leading(statement)}: dropping a schema drops its tables, which are not tracked by schema`);
      return;
    }
    // Views, triggers, functions and the like were never drawn.
    if (IGNORED_OBJECTS.has(cur.word()) || NOT_DRAWN_OBJECTS.has(cur.word())) return;
    schema.gap('unparsed-statement', here, `${leading(statement)}: not understood`);
    return;
  }
  if (first === 'RENAME' && cur.word(1) === 'TABLE') {
    cur.i += 2;
    do {
      const from = cur.name();
      if (!from || !cur.eat('TO')) throw new Error('RENAME TABLE a TO b');
      const to = cur.name();
      const table = schema.find(from);
      if (!table) {
        schema.missing(from, here, `RENAME TABLE ${from.display}`);
        continue;
      }
      renameTable(schema, table, to, cite(statement.line, 'renamed'));
    } while (cur.eatPunct(','));
    return;
  }
  schema.gap('unparsed-statement', here, `${leading(statement)}: ${first === 'DO' || first === 'EXECUTE' || first === 'EXEC' || first === 'PREPARE' || first === 'CALL'
    ? 'code that runs here may change tables, and is not read' : 'not understood'}`);
}

function renameTable(schema, table, to, cite) {
  table.name = clip(to.display, 120);
  table.key = to.key;
  schema.touch(table, cite);
  schema.bind(table);
}

function createTable(schema, cur, statement, file, temporary) {
  const here = { path: file, line: statement.line, label: 'created' };
  const ifNotExists = cur.eat('IF', 'NOT', 'EXISTS');
  const name = cur.name();
  if (!name) throw new Error('CREATE TABLE with no name');
  if (temporary) return; // A temporary table is gone when the session ends.
  // Exact only: in Postgres "Users" and users are two tables.
  const existing = schema.tables.find((t) => t.key === name.key);
  if (existing) {
    // IF NOT EXISTS against a table that exists does nothing, by definition.
    if (!ifNotExists) {
      schema.gap('duplicate-table', here, `CREATE TABLE ${name.display} again; the one created at ${existing.created.path}:${existing.created.line} is kept`);
    }
    return;
  }
  if (!cur.punct('(')) {
    schema.gap('unparsed-statement', here, `CREATE TABLE ${name.display} ${cur.word() || '…'}: its columns come from a query or another table, and are not read`);
    return;
  }
  const body = cur.group();
  if (!body) throw new Error('unbalanced parentheses');
  const table = schema.create(name, here);
  // A key to this table from inside its own definition (a self reference)
  // waits until every column and the primary key are known.
  table.creating = true;
  for (const def of splitCommas(body)) {
    const defCur = new Cursor(def);
    const kind = constraintKind(defCur);
    if (kind === 'like') {
      schema.gap('unparsed-statement', { ...here, line: def[0].line }, `CREATE TABLE ${name.display} (LIKE …): copied columns are not read`);
      continue;
    }
    if (kind) {
      tableConstraint(schema, table, def, { path: file, line: def[0].line, label: '' }, false);
      continue;
    }
    addColumn(schema, table, def, { path: file, line: def[0].line, label: 'declared' }, false);
  }
  if (cur.word() === 'INHERITS') {
    schema.gap('unparsed-statement', here, `CREATE TABLE ${name.display} INHERITS: inherited columns are not drawn`);
  }
  table.creating = false;
  // Keys that named this table before it existed are what they meant.
  schema.bind(table);
}

function addColumn(schema, table, def, cite, altering) {
  const column = readColumnDef(def);
  if (!column) throw new Error('a column with no name');
  const name = clip(column.name.value, MAX_NAME);
  if (table.columns.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
    schema.gap('unparsed-statement', cite, `${table.name}.${name} is added twice; the first is kept`);
    return;
  }
  const record = { name, key: name.toLowerCase(), type: column.type, notNull: column.notNull || column.pk, cite };
  table.columns.push(record);
  if (column.pk) {
    if (table.pk) schema.gap('unparsed-statement', cite, `${table.name}: a second primary key at ${name}; the first is kept`);
    else table.pk = { name: null, columns: [record], cite };
  }
  if (column.unique) table.uniques.push({ name: null, columns: [record], cite });
  for (const ref of column.refs) addForeignKey(schema, table, [record], ref, cite);
  if (altering) schema.touch(table, cite);
}

function addForeignKey(schema, table, columns, ref, cite) {
  if (ref.columns && ref.columns.some((c) => c === null)) throw new Error('a key over an expression');
  const fk = { name: ref.constraint ?? null, columns, ref: null, refColumns: null, pending: { name: ref.target, columns: ref.columns }, cite: { ...cite, label: 'foreign key' } };
  table.fks.push(fk);
  const parent = schema.find(ref.target);
  if (parent && !parent.creating) schema.resolve(table, fk, parent);
}

/**
 * A table-level constraint: [CONSTRAINT name] PRIMARY KEY | UNIQUE | FOREIGN KEY | CHECK.
 * Inside CREATE TABLE the columns keep their own declaration lines; from an
 * ALTER, the statement is the last thing that shaped them.
 */
function tableConstraint(schema, table, def, cite, altering) {
  const cur = new Cursor(def);
  let constraint = null;
  if (cur.eat('CONSTRAINT')) {
    const id = cur.ident();
    constraint = id ? id.value : null;
  }
  const lookup = (names) => {
    const columns = names.map((n) => (n === null ? undefined : columnOf(table, n)));
    if (columns.some((c) => !c)) {
      const missing = names.filter((n, k) => !columns[k]).map((n) => n ?? '(expression)');
      schema.gap('unknown-column', cite, `${table.name}: a key names ${missing.join(', ')}, which ${table.name} does not declare; not drawn`);
      return null;
    }
    return columns;
  };
  const mark = (columns, label) => {
    if (!altering) return;
    for (const column of columns) column.cite = { ...cite, label };
    schema.touch(table, cite);
  };
  if (cur.eat('PRIMARY', 'KEY')) {
    while (cur.word() && !cur.punct('(')) cur.i += 1;
    const columns = lookup(columnList(cur.group() ?? []));
    if (!columns) return;
    if (table.pk) schema.gap('unparsed-statement', cite, `${table.name}: a second primary key; the first is kept`);
    else {
      table.pk = { name: constraint, columns, cite };
      for (const column of columns) column.notNull = true;
      mark(columns, 'primary key');
    }
    return;
  }
  if (cur.eat('UNIQUE')) {
    if (cur.word() === 'KEY' || cur.word() === 'INDEX') cur.i += 1;
    if (!cur.punct('(')) { const id = cur.ident(); if (!constraint && id) constraint = id.value; }
    while (cur.word() && !cur.punct('(')) cur.i += 1;
    const columns = lookup(columnList(cur.group() ?? []));
    if (!columns) return;
    const set = { name: constraint, columns, cite };
    table.uniques.push(set);
    if (constraint) schema.indexes.set(constraint.toLowerCase(), { table, set });
    mark(columns, 'unique');
    return;
  }
  if (cur.eat('FOREIGN', 'KEY')) {
    if (!cur.punct('(')) { const id = cur.ident(); if (!constraint && id) constraint = id.value; }
    const columns = lookup(columnList(cur.group() ?? []));
    if (!columns) return;
    if (!cur.eat('REFERENCES')) throw new Error('FOREIGN KEY with no REFERENCES');
    const ref = readReferences(cur);
    if (!ref) throw new Error('REFERENCES with no table');
    addForeignKey(schema, table, columns, { ...ref, constraint }, cite);
    mark(columns, 'foreign key');
    return;
  }
  // CHECK, EXCLUDE, a plain KEY/INDEX: no table, column or key changes.
  if (altering) return;
}

function createIndex(schema, cur, statement, file) {
  const here = { path: file, line: statement.line, label: 'unique' };
  const unique = cur.eat('UNIQUE');
  if (!cur.eat('CLUSTERED')) cur.eat('NONCLUSTERED');
  if (!cur.eat('INDEX')) throw new Error('CREATE UNIQUE with no INDEX');
  cur.eat('CONCURRENTLY');
  cur.eat('IF', 'NOT', 'EXISTS');
  const name = cur.word() === 'ON' ? null : cur.name();
  if (!cur.eat('ON')) throw new Error('CREATE INDEX with no ON');
  cur.eat('ONLY');
  const target = cur.name();
  if (!unique) return; // A plain index changes no key.
  if (cur.eat('USING')) cur.i += 1;
  const columns = columnList(cur.group() ?? []);
  const table = target && schema.find(target);
  if (!table) {
    if (target) schema.missing(target, here, `CREATE UNIQUE INDEX ON ${target.display}`);
    return;
  }
  // A partial index (WHERE ...) is unique over some rows, not all: it does
  // not make the column a key.
  while (!cur.done() && !cur.is('WHERE')) cur.i += 1;
  if (cur.is('WHERE')) return;
  if (columns.some((c) => c === null)) return; // an expression index keys no column
  const found = columns.map((n) => columnOf(table, n));
  if (found.some((c) => !c)) {
    schema.gap('unknown-column', here, `${table.name}: a unique index names a column ${table.name} does not declare`);
    return;
  }
  const set = { name: name?.display ?? null, columns: found, cite: here };
  table.uniques.push(set);
  if (name) schema.indexes.set(name.key.toLowerCase(), { table, set });
  for (const column of found) column.cite = here;
  schema.touch(table, here);
}

// ALTER TABLE actions that change nothing this draws.
const ALTER_IGNORED = new Set(['OWNER', 'ENABLE', 'DISABLE', 'ENGINE', 'AUTO_INCREMENT', 'CONVERT', 'DEFAULT', 'CHARACTER', 'CHARSET',
  'COLLATE', 'ALGORITHM', 'LOCK', 'REPLICA', 'CLUSTER', 'VALIDATE', 'FORCE', 'COMMENT', 'ROW_FORMAT', 'NO', 'INHERIT', 'OF', 'NOT',
  'ATTACH', 'DETACH', 'RESET', 'ORDER', 'KEY_BLOCK_SIZE', 'STATS_PERSISTENT', 'PACK_KEYS', 'CHECKSUM']);

function alterTable(schema, cur, statement, file) {
  const here = { path: file, line: statement.line, label: '' };
  cur.eat('IF', 'EXISTS');
  cur.eat('ONLY');
  const name = cur.name();
  if (!name) throw new Error('ALTER TABLE with no name');
  const table = schema.find(name);
  if (!table) {
    // Never a new table: something this did not read created it, and
    // drawing it from an ALTER would be drawing half a table.
    schema.missing(name, here, `ALTER TABLE ${name.display}`);
    return;
  }
  for (const action of splitCommas(cur.tokens.slice(cur.i))) alterAction(schema, table, action, statement, file);
}

function alterAction(schema, table, tokens, statement, file) {
  const cur = new Cursor(tokens);
  const at = (label) => ({ path: file, line: statement.line, label });
  const here = at('');
  const what = tokens.slice(0, 3).map((t) => t.value).join(' ').toUpperCase();
  const column = (label) => {
    const id = cur.ident();
    const found = id && columnOf(table, id.value);
    if (!found) schema.gap('unknown-column', here, `ALTER TABLE ${table.name} ${label} ${id?.value ?? '?'}: ${table.name} has no such column`);
    return found;
  };
  if (cur.eat('ADD')) {
    const kind = constraintKind(cur);
    if (kind === 'named' || kind === 'pk' || kind === 'fk' || kind === 'unique') {
      tableConstraint(schema, table, cur.tokens.slice(cur.i), here, true);
      return;
    }
    if (kind === 'ignore' || cur.is('INDEX') || cur.is('KEY') || cur.is('CHECK')) return;
    cur.eat('COLUMN');
    if (cur.eat('IF', 'NOT', 'EXISTS')) {
      const id = cur.peek();
      if (id && columnOf(table, id.value)) return;
    }
    if (cur.punct('(')) {
      // MySQL: ADD (a int, b int)
      for (const def of splitCommas(cur.group() ?? [])) addColumn(schema, table, def, at('added'), true);
      return;
    }
    addColumn(schema, table, cur.tokens.slice(cur.i), at('added'), true);
    return;
  }
  if (cur.eat('DROP')) {
    if (cur.eat('CONSTRAINT') || cur.eat('FOREIGN', 'KEY') || cur.is('INDEX') || cur.is('KEY') || cur.is('CHECK')) {
      const index = cur.eat('INDEX') || cur.eat('KEY');
      cur.eat('CHECK');
      cur.eat('IF', 'EXISTS');
      const id = cur.ident();
      if (!id) throw new Error('DROP CONSTRAINT with no name');
      dropConstraint(schema, table, id.value, here, index || what.startsWith('DROP CHECK'));
      return;
    }
    if (cur.eat('PRIMARY', 'KEY')) {
      if (table.pk) {
        for (const c of table.pk.columns) c.cite = at('primary key dropped');
        table.pk = null;
        schema.touch(table, here);
      }
      return;
    }
    if (cur.is('DEFAULT') || cur.is('NOT')) return;
    cur.eat('COLUMN');
    const ifExists = cur.eat('IF', 'EXISTS');
    const id = cur.ident();
    const found = id && columnOf(table, id.value);
    if (!found) {
      if (!ifExists) schema.gap('unknown-column', here, `ALTER TABLE ${table.name} DROP COLUMN ${id?.value ?? '?'}: ${table.name} has no such column`);
      return;
    }
    dropColumn(schema, table, found, here);
    return;
  }
  if (cur.eat('RENAME')) {
    if (cur.eat('TO') || cur.eat('AS')) {
      const to = cur.name();
      if (!to) throw new Error('RENAME TO with no name');
      renameTable(schema, table, to, at('renamed'));
      return;
    }
    if (cur.eat('CONSTRAINT') || cur.eat('INDEX') || cur.eat('KEY')) {
      const from = cur.ident();
      cur.eat('TO');
      const to = cur.ident();
      if (!from || !to) throw new Error('RENAME CONSTRAINT a TO b');
      for (const keyed of [table.pk, ...table.uniques, ...table.fks]) if (keyed && keyed.name === from.value) keyed.name = to.value;
      const entry = schema.indexes.get(from.value.toLowerCase());
      if (entry) { schema.indexes.delete(from.value.toLowerCase()); schema.indexes.set(to.value.toLowerCase(), entry); }
      return;
    }
    cur.eat('COLUMN');
    const found = column('RENAME COLUMN');
    if (!found) return;
    if (!cur.eat('TO')) throw new Error('RENAME COLUMN a TO b');
    const to = cur.ident();
    if (!to) throw new Error('RENAME COLUMN with no new name');
    found.name = clip(to.value, MAX_NAME);
    found.key = found.name.toLowerCase();
    found.cite = at('renamed');
    schema.touch(table, here);
    return;
  }
  if (cur.eat('ALTER')) {
    cur.eat('COLUMN');
    const found = column('ALTER COLUMN');
    if (!found) return;
    if (cur.eat('SET', 'NOT', 'NULL')) { found.notNull = true; found.cite = at('nullability'); schema.touch(table, here); return; }
    if (cur.eat('DROP', 'NOT', 'NULL')) { found.notNull = false; found.cite = at('nullability'); schema.touch(table, here); return; }
    if (cur.eat('SET', 'DATA', 'TYPE') || cur.eat('TYPE')) {
      const typeTokens = [];
      while (!cur.done() && !cur.is('USING') && !cur.is('COLLATE')) { typeTokens.push(cur.peek()); cur.i += 1; }
      found.type = typeText(typeTokens);
      found.cite = at('retyped');
      schema.touch(table, here);
      return;
    }
    if (cur.is('SET', 'DEFAULT') || cur.is('DROP', 'DEFAULT') || cur.is('SET', 'STATISTICS') || cur.is('SET', 'STORAGE')
      || cur.is('SET', 'COMPRESSION') || cur.is('SET') || cur.is('RESET') || cur.is('SET', 'VISIBLE') || cur.is('SET', 'INVISIBLE')) return;
    schema.gap('unparsed-statement', here, `ALTER TABLE ${table.name} ${what}: not understood`);
    return;
  }
  if (cur.eat('MODIFY') || cur.eat('CHANGE')) {
    const change = tokens[0].value.toUpperCase() === 'CHANGE';
    cur.eat('COLUMN');
    let found;
    if (change) {
      found = column('CHANGE COLUMN');
    } else {
      const id = cur.peek();
      found = id && columnOf(table, id.value);
      if (!found) schema.gap('unknown-column', here, `ALTER TABLE ${table.name} MODIFY ${id?.value ?? '?'}: ${table.name} has no such column`);
    }
    if (!found) return;
    const def = readColumnDef(cur.tokens.slice(cur.i));
    if (!def) throw new Error('MODIFY with no column definition');
    found.name = clip(def.name.value, MAX_NAME);
    found.key = found.name.toLowerCase();
    found.type = def.type;
    found.notNull = def.notNull || def.pk || Boolean(table.pk?.columns.includes(found));
    found.cite = at(change ? 'renamed' : 'redefined');
    if (def.pk && !table.pk) table.pk = { name: null, columns: [found], cite: here };
    if (def.unique) table.uniques.push({ name: null, columns: [found], cite: here });
    for (const ref of def.refs) addForeignKey(schema, table, [found], ref, here);
    schema.touch(table, here);
    return;
  }
  if (ALTER_IGNORED.has(cur.word()) || (cur.is('SET') && !cur.is('SET', 'SCHEMA'))) return;
  schema.gap('unparsed-statement', here, `ALTER TABLE ${table.name} ${what}: not understood`);
}

function dropConstraint(schema, table, name, cite, quiet) {
  const lower = name.toLowerCase();
  const same = (keyed) => keyed && keyed.name && keyed.name.toLowerCase() === lower;
  if (same(table.pk)) {
    for (const c of table.pk.columns) c.cite = { ...cite, label: 'primary key dropped' };
    table.pk = null;
  } else if (table.fks.some(same)) {
    for (const fk of table.fks.filter(same)) for (const c of fk.columns) c.cite = { ...cite, label: 'foreign key dropped' };
    table.fks = table.fks.filter((fk) => !same(fk));
  } else if (table.uniques.some(same)) {
    for (const set of table.uniques.filter(same)) for (const c of set.columns) c.cite = { ...cite, label: 'unique dropped' };
    table.uniques = table.uniques.filter((u) => !same(u));
    schema.indexes.delete(lower);
  } else {
    // A plain index, or a CHECK, keyed nothing; a constraint the database
    // named for itself (an unnamed key) cannot be matched by name.
    if (!quiet) schema.gap('unknown-constraint', cite, `ALTER TABLE ${table.name} DROP CONSTRAINT ${name}: no key of that name was declared; keys are drawn as they were`);
    return;
  }
  schema.touch(table, cite);
}

function dropColumn(schema, table, column, cite) {
  table.columns = table.columns.filter((c) => c !== column);
  // A dropped column takes every key that used it, here and in the tables
  // that referenced it.
  if (table.pk?.columns.includes(column)) table.pk = null;
  table.uniques = table.uniques.filter((u) => !u.columns.includes(column));
  table.fks = table.fks.filter((fk) => !fk.columns.includes(column));
  for (const other of schema.tables) {
    const before = other.fks.length;
    other.fks = other.fks.filter((fk) => !(fk.refColumns && fk.refColumns.includes(column)));
    if (other.fks.length !== before && other !== table) schema.touch(other, cite);
  }
  schema.touch(table, cite);
}

/**
 * Replay SQL files, in the order given, into a schema.
 * @param {Array<{path: string, text: string}>} sources
 */
export function replaySql(sources) {
  const schema = new Schema();
  for (const { path: file, text } of sources) replayFile(schema, file, text);
  for (const table of schema.tables) {
    for (const fk of [...table.fks]) {
      if (!fk.pending) continue;
      const candidates = schema.ambiguous(fk.pending.name);
      const why = candidates
        ? `which matches ${candidates.length} tables that differ only in case`
        : fk.pending.dropped
          ? `which was dropped at ${fk.pending.dropped.path}:${fk.pending.dropped.line}`
          : 'which no statement creates';
      schema.gap('fk-unresolved', fk.cite, `${table.name}.${fk.columns.map((c) => c.name).join(',')} references ${fk.pending.name.display}, ${why}; not drawn`);
      table.fks = table.fks.filter((f) => f !== fk);
      for (const column of fk.columns) column.unresolvedKey = true;
    }
  }
  return schema;
}

// ---------------------------------------------------------------------------
// Prisma
// ---------------------------------------------------------------------------

const PRISMA_SCALARS = new Set(['String', 'Boolean', 'Int', 'BigInt', 'Float', 'Decimal', 'DateTime', 'Json', 'Bytes']);

/** Blank // comments outside strings, keeping line structure. */
function stripPrismaComments(text) {
  return text.split('\n').map((line) => {
    let inString = false;
    for (let k = 0; k < line.length; k += 1) {
      const ch = line[k];
      if (ch === '\\' && inString) { k += 1; continue; }
      if (ch === '"') inString = !inString;
      else if (!inString && ch === '/' && line[k + 1] === '/') return line.slice(0, k);
    }
    return line;
  });
}

/** The [a, b] list given to a named argument, such as fields: [a, b]. */
const listArg = (args, name) => {
  const match = new RegExp(`(?:^|[,(\\s])${name}\\s*:\\s*\\[([^\\]]*)\\]`).exec(args);
  return match ? match[1].split(',').map((s) => s.trim()).filter(Boolean) : null;
};

/** The text inside the parentheses that follow `at` in `line`. */
function parenArgs(line, at) {
  const open = line.indexOf('(', at);
  if (open === -1) return '';
  let depth = 0;
  let inString = false;
  for (let k = open; k < line.length; k += 1) {
    const ch = line[k];
    if (ch === '"' && line[k - 1] !== '\\') inString = !inString;
    if (inString) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') { depth -= 1; if (depth === 0) return line.slice(open + 1, k); }
  }
  return line.slice(open + 1);
}

// The name a Prisma map attribute gives, map("x") or map(name: "x"), or null.
function mappedName(text) {
  return /@@?map\(\s*(?:name\s*:\s*)?"([^"]+)"/.exec(text)?.[1] ?? null;
}

/**
 * Read Prisma schema files into the same schema state the SQL replay builds.
 * @param {Array<{path: string, text: string}>} sources
 */
export function readPrisma(sources) {
  const schema = new Schema();
  const blocks = [];
  for (const { path: file, text } of sources) {
    const lines = stripPrismaComments(text);
    for (let k = 0; k < lines.length; k += 1) {
      const line = lines[k].trim();
      if (!line) continue;
      const head = /^(model|enum|view|type|generator|datasource)\s+([A-Za-z_]\w*)\s*\{\s*$/.exec(line);
      const cite = { path: file, line: k + 1, label: 'created' };
      // A block on one line. Its name is enough for an enum (the type is
      // declared, so a column of it is not unknown) and for the settings
      // blocks; a model's fields are not split out of one line.
      const oneLine = /^(model|enum|view|type|generator|datasource)\s+([A-Za-z_]\w*)\s*\{.*\}\s*$/.exec(line);
      if (oneLine) {
        if (oneLine[1] === 'model' || oneLine[1] === 'view' || oneLine[1] === 'type') {
          schema.gap('unparsed-prisma', cite, `${oneLine[1]} ${oneLine[2]} is written on one line; its fields are not read`);
        } else {
          blocks.push({ kind: oneLine[1], name: oneLine[2], cite, body: [], file });
        }
        continue;
      }
      if (!head) {
        schema.gap('unparsed-prisma', cite, `"${line.slice(0, 60)}": not a block this reads`);
        continue;
      }
      const body = [];
      let end = k + 1;
      for (; end < lines.length; end += 1) {
        if (lines[end].trim() === '}') break;
        body.push({ text: lines[end].trim(), line: end + 1 });
      }
      if (end >= lines.length) {
        schema.gap('unparsed-prisma', cite, `${head[1]} ${head[2]} never closes; the rest of ${file} is not read`);
        break;
      }
      blocks.push({ kind: head[1], name: head[2], cite, body, file });
      k = end;
    }
  }

  const enums = new Set(blocks.filter((b) => b.kind === 'enum').map((b) => b.name));
  const composite = new Set(blocks.filter((b) => b.kind === 'type').map((b) => b.name));
  const models = new Map();
  for (const block of blocks) {
    if (block.kind === 'enum') schema.enums.push({ name: block.name, cite: block.cite });
    if (block.kind === 'view') schema.gap('unparsed-prisma', block.cite, `view ${block.name}: a view is a query, not a table; not drawn`);
    if (block.kind === 'type') schema.gap('unparsed-prisma', block.cite, `type ${block.name}: a composite type is embedded, not a table; not drawn`);
    if (block.kind !== 'model') continue;
    if (models.has(block.name)) {
      schema.gap('duplicate-table', block.cite, `model ${block.name} is declared again; the first is kept`);
      continue;
    }
    models.set(block.name, block);
  }

  // Columns and keys first, relations once every model is known.
  const relationFields = [];
  for (const block of models.values()) {
    // The database name is drawn, because it is what the SQL, the database
    // and every other tool call the table; the model name follows in
    // parentheses when @@map makes them differ, so neither is lost.
    const tableMap = block.body.map((entry) => (entry.text.startsWith('@@map') ? mappedName(entry.text) : null)).find(Boolean);
    const display = tableMap && tableMap !== block.name ? `${tableMap} (${block.name})` : block.name;
    const table = schema.create({ display, key: tableMap ?? block.name, parts: [] }, block.cite);
    table.dbName = tableMap ?? block.name;
    if (tableMap && tableMap !== block.name) schema.mapped = true;
    block.table = table;
    for (const entry of block.body) {
      const cite = { path: block.file, line: entry.line, label: 'declared' };
      if (entry.text.startsWith('@@')) {
        const attr = /^@@(\w+)/.exec(entry.text)?.[1];
        const args = parenArgs(entry.text, 0);
        if (attr === 'id' || attr === 'unique') {
          const names = /^\s*\[([^\]]*)\]/.exec(args)?.[1].split(',').map((s) => s.trim()).filter(Boolean) ?? listArg(args, 'fields');
          entry.keyed = { attr, names, cite };
        } else if (!['index', 'map', 'schema', 'ignore', 'fulltext', 'shardKey'].includes(attr ?? '')) {
          schema.gap('unparsed-prisma', cite, `${block.name} ${entry.text.slice(0, 50)}: not read`);
        }
        continue;
      }
      const field = /^([A-Za-z_]\w*)\s+([A-Za-z_][\w.]*(?:\([^)]*\))?)(\[\])?(\?)?\s*(.*)$/.exec(entry.text);
      if (!field) {
        schema.gap('unparsed-prisma', cite, `${block.name}: "${entry.text.slice(0, 60)}" is not a field this reads`);
        continue;
      }
      const [, name, type, list, optional, attrs] = field;
      if (models.has(type)) {
        const relation = /(^|\s)@relation\b/.exec(attrs);
        const args = relation ? parenArgs(attrs, relation.index) : '';
        relationFields.push({ block, name, type, list: Boolean(list), cite, fields: listArg(args, 'fields'), references: listArg(args, 'references') });
        continue;
      }
      if (!PRISMA_SCALARS.has(type) && !enums.has(type) && !composite.has(type) && !type.startsWith('Unsupported(')) {
        schema.gap('unparsed-prisma', cite, `${block.name}.${name}: type ${type} is not a scalar, enum or model this schema declares`);
      }
      // Likewise a field's @map: the column name drawn, the field name kept.
      const columnMap = /(^|\s)@map\b/.test(attrs) ? mappedName(attrs.slice(attrs.search(/(^|\s)@map\b/))) : null;
      if (columnMap && columnMap !== name) schema.mapped = true;
      const column = { name: clip(columnMap && columnMap !== name ? `${columnMap} (${name})` : name, MAX_NAME), field: name, dbName: columnMap ?? name, key: name.toLowerCase(), type: clip(`${type.startsWith('Unsupported(') ? 'Unsupported' : type}${list ? '[]' : ''}`, MAX_TYPE), notNull: !optional, cite };
      table.columns.push(column);
      if (/(^|\s)@id\b/.test(attrs)) table.pk = { name: null, columns: [column], cite };
      if (/(^|\s)@unique\b/.test(attrs)) table.uniques.push({ name: null, columns: [column], cite });
    }
    for (const entry of block.body) {
      if (!entry.keyed) continue;
      const columns = (entry.keyed.names ?? []).map((n) => table.columns.find((c) => c.field === n));
      if (!entry.keyed.names || columns.some((c) => !c)) {
        schema.gap('unparsed-prisma', entry.keyed.cite, `${block.name} @@${entry.keyed.attr}: names a field the model does not declare`);
        continue;
      }
      if (entry.keyed.attr === 'id') table.pk = { name: null, columns, cite: entry.keyed.cite };
      else table.uniques.push({ name: null, columns, cite: entry.keyed.cite });
    }
  }

  const holdsKey = new Set();
  for (const rel of relationFields) {
    const { fields, references } = rel;
    if (!fields) continue;
    const table = rel.block.table;
    const parent = models.get(rel.type).table;
    const columns = fields.map((n) => table.columns.find((c) => c.field === n));
    const refColumns = (references ?? []).map((n) => parent.columns.find((c) => c.field === n));
    if (!references || columns.some((c) => !c) || refColumns.some((c) => !c) || columns.length !== refColumns.length) {
      schema.gap('fk-unresolved', rel.cite, `${rel.block.name}.${rel.name}: @relation fields and references do not name declared fields; not drawn`);
      continue;
    }
    table.fks.push({ name: null, columns, ref: parent, refColumns, pending: null, cite: { ...rel.cite, label: 'foreign key' } });
    holdsKey.add(`${rel.block.name}\u0000${rel.type}`);
  }
  // The other side of each relation holds no key. A list on both sides with
  // no key on either is Prisma's implicit many-to-many: its join table is
  // created by Prisma and is not in the schema, so it is noted, not drawn.
  const noted = new Set();
  for (const rel of relationFields) {
    if (rel.fields) continue;
    if (holdsKey.has(`${rel.type}\u0000${rel.block.name}`)) continue;
    const pair = [rel.block.name, rel.type].sort().join('\u0000');
    if (noted.has(pair)) continue;
    noted.add(pair);
    const other = relationFields.find((r) => r !== rel && r.block.name === rel.type && r.type === rel.block.name);
    if (rel.list && other?.list) {
      schema.gap('implicit-many-to-many', rel.cite, `${rel.block.name}.${rel.name} and ${rel.type}.${other.name}: an implicit many-to-many; its join table is not in the schema, so it is not drawn`);
    } else {
      schema.gap('fk-unresolved', rel.cite, `${rel.block.name}.${rel.name}: a relation to ${rel.type} with no @relation(fields) on either side; not drawn`);
    }
  }
  return schema;
}

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

// A column that reads as a key: `user_id`, `userId`, `UserID`.
const LOOKS_LIKE_KEY = /^(?:.+_[iI][dD]|.*[a-z0-9]I[dD])$/;

function entityId(name, taken) {
  let id = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!/^[A-Za-z]/.test(id)) id = `t-${id}`;
  if (id === 't-') id = 't';
  let unique = id;
  for (let n = 2; taken.has(unique); n += 1) unique = `${id}-${n}`;
  taken.add(unique);
  return unique;
}

const sameSet = (a, b) => a.length === b.length && a.every((c) => b.includes(c));

/**
 * @param {string[]} files repo-relative POSIX paths, filtered as the scanner filters them
 * @param {{
 *   name: string,
 *   read: (file: string) => string|null,
 *   repository?: {url: string, revision: string},
 *   maxTables?: number,
 * }} options
 * @returns {{document: any, omitted: number, tables: number, sources: string[], kind: 'sql'|'prisma'|null}}
 */
export function repositoryErd(files, { name, read, repository, maxTables = DEFAULT_MAX_TABLES }) {
  const prismaFiles = files.filter(isPrismaFile).sort();
  const sqlFiles = files.filter(isSqlFile);
  const gaps = [];
  const load = (file) => {
    const text = read(file);
    if (text === null) gaps.push({ kind: 'unreadable', path: file, detail: 'could not be read as text' });
    return text === null ? null : { path: file, text };
  };

  // The SQL a Prisma schema generated: <dir>/migrations, or, for a
  // multi-file schema in prisma/schema/, prisma/migrations.
  const prismaDirs = new Set(prismaFiles.map((file) => {
    const dir = path.posix.dirname(file);
    return path.posix.basename(dir) === 'schema' ? path.posix.dirname(dir) : dir;
  }));
  const generated = (file) => [...prismaDirs].some((dir) => file.startsWith(dir === '.' ? 'migrations/' : `${dir}/migrations/`));

  const skippedDown = [];
  const replayable = [];
  for (const file of orderMigrations(sqlFiles)) {
    if (downMigration(file)) skippedDown.push(file);
    else replayable.push(file);
  }
  for (const file of skippedDown) gaps.push({ kind: 'source-skipped', path: file, detail: 'a down migration: replaying it would undo the schema, so it is not read' });

  let schema;
  /** @type {'sql'|'prisma'|null} */
  let kind = null;
  let sourcesRead = [];
  if (prismaFiles.length) {
    kind = 'prisma';
    const loaded = prismaFiles.map(load).filter(Boolean);
    sourcesRead = loaded.map((s) => s.path);
    schema = readPrisma(loaded);
    const skipped = replayable.filter(generated);
    const others = replayable.filter((file) => !generated(file));
    if (skipped.length) {
      const where = [...new Set(skipped.map((file) => file.slice(0, file.indexOf('/migrations/') + '/migrations'.length).replace(/^\//, '')))];
      gaps.push({
        kind: 'source-skipped',
        path: where.length === 1 ? where[0] : '.',
        detail: clip(`${plural(skipped.length, 'SQL file', 'SQL files')} under ${where.join(', ')} not read: schema.prisma is authoritative and generated them`, 160),
      });
    }
    if (others.length) {
      // A second, independent schema source. Prisma is drawn; a table set
      // that disagrees with it is recorded, never merged.
      const sql = replaySql(others.map(load).filter(Boolean));
      // Compared by database name: @@map("users") on model User agrees with
      // a SQL table users.
      const fold = (t) => (t.dbName ?? t.name).toLowerCase();
      const prismaNames = new Set(schema.tables.map(fold));
      const sqlNames = new Set(sql.tables.map(fold));
      const onlySql = sql.tables.filter((t) => !prismaNames.has(fold(t))).map((t) => t.name);
      const onlyPrisma = schema.tables.filter((t) => !sqlNames.has(fold(t))).map((t) => t.dbName ?? t.name);
      if (sql.tables.length && (onlySql.length || onlyPrisma.length)) {
        gaps.push({
          kind: 'sources-disagree',
          path: '.',
          detail: clip(`${plural(others.length, 'SQL file', 'SQL files')} outside the Prisma migrations declare a different schema (only in SQL: ${onlySql.join(', ') || 'none'}; only in Prisma: ${onlyPrisma.join(', ') || 'none'}); Prisma is drawn`, 160),
        });
      }
    }
  } else if (replayable.length) {
    kind = 'sql';
    const loaded = replayable.map(load).filter(Boolean);
    sourcesRead = loaded.map((s) => s.path);
    schema = replaySql(loaded);
  } else {
    schema = new Schema();
  }
  gaps.push(...schema.gaps);

  if (schema.enums.length) {
    const names = schema.enums.map((e) => e.name);
    gaps.push({ kind: 'enum-not-drawn', path: '.', detail: clip(`${plural(names.length, 'enum', 'enums')} noted, not drawn as tables (a column of one shows its name as the type): ${names.join(', ')}`, 160) });
  }

  // The cap. The most connected tables first, so a cut drops loners and
  // leaves rather than the tables that hold the picture together;
  // declaration order breaks ties.
  const tables = schema.tables;
  const degree = new Map(tables.map((t) => [t, 0]));
  for (const t of tables) for (const fk of t.fks) {
    degree.set(t, degree.get(t) + 1);
    degree.set(fk.ref, (degree.get(fk.ref) ?? 0) + 1);
  }
  const ranked = [...tables].sort((a, b) => degree.get(b) - degree.get(a) || a.order - b.order);
  const kept = new Set(ranked.slice(0, maxTables));
  const omitted = tables.length - kept.size;
  const allKeys = tables.flatMap((t) => t.fks.map((fk) => ({ table: t, fk })));
  const keys = allKeys.filter(({ table, fk }) => kept.has(table) && kept.has(fk.ref));
  if (omitted) {
    gaps.unshift({
      kind: 'node-cap',
      path: '.',
      detail: `${plural(omitted, 'table', 'tables')} and ${plural(allKeys.length - keys.length, 'relationship', 'relationships')} not drawn: an ERD here holds at most ${maxTables} tables`,
    });
  }
  // The summary of what this refused to guess: columns named like keys with
  // no key declared. Counted, never drawn.
  const keyLike = [];
  // Over the tables drawn only: a gap about a table the cap removed
  // describes nothing on the page.
  for (const table of schema.tables.filter((t) => kept.has(t))) {
    for (const column of table.columns) {
      if (!LOOKS_LIKE_KEY.test(column.dbName ?? column.name) || column.unresolvedKey) continue;
      if (table.fks.some((fk) => fk.columns.includes(column))) continue;
      keyLike.push(`${table.name}.${column.name}`);
    }
  }
  if (keyLike.length) {
    keyLike.sort();
    gaps.push({
      kind: 'undeclared-keys',
      path: '.',
      detail: clip(`${keyLike.length === 1 ? '1 column looks like a key but declares' : `${keyLike.length} columns look like keys but declare`} no foreign key, so no relationship is drawn: ${keyLike.join(', ')}`, 160),
    });
  }

  if (gaps.length > MAX_GAPS) {
    const rest = gaps.length - (MAX_GAPS - 1);
    gaps.splice(MAX_GAPS - 1, gaps.length, { kind: 'truncated', path: '.', detail: `${rest} more gaps of the kinds above, not listed` });
  }

  const cite = (c) => (repository ? { sources: [{ path: c.path, line: c.line, label: c.label || 'changed' }] } : {});
  const taken = new Set();
  const drawn = tables.filter((t) => kept.has(t));
  const ids = new Map(drawn.map((t) => [t, entityId(t.name, taken)]));
  const entities = drawn.map((table) => {
    // A column's key: the first drawn key that uses it.
    const fkOf = (column) => {
      for (const { fk } of keys.filter((k) => k.table === table)) {
        const at = fk.columns.indexOf(column);
        if (at !== -1) return { entity: ids.get(fk.ref), column: fk.refColumns[at].name };
      }
      return null;
    };
    const created = { ...table.created, label: 'created' };
    const sources = [created, ...(table.changed ? [{ ...table.changed, label: 'last changed' }] : [])];
    return {
      id: ids.get(table),
      label: table.name,
      provenance: 'statically-derived',
      ...(repository ? { sources: sources.map((s) => ({ path: s.path, line: s.line, label: s.label })) } : {}),
      columns: table.columns.map((column) => {
        const pk = Boolean(table.pk?.columns.includes(column));
        const unique = table.uniques.some((u) => u.columns.length === 1 && u.columns[0] === column);
        const fk = fkOf(column);
        return {
          name: column.name,
          type: column.type,
          ...(pk ? { pk: true } : {}),
          ...(unique && !pk ? { unique: true } : {}),
          ...(!column.notNull && !pk ? { nullable: true } : {}),
          ...(fk ? { fk } : {}),
          ...cite(column.cite),
        };
      }),
    };
  });

  // One relationship per key, from the table that holds it, ordered by the
  // key's first column so the renderer pairs each line with its own row
  // when two keys join the same tables.
  const ordered = [...keys].sort((a, b) => drawn.indexOf(a.table) - drawn.indexOf(b.table)
    || a.table.columns.indexOf(a.fk.columns[0]) - b.table.columns.indexOf(b.fk.columns[0]));
  const relationships = ordered.map(({ table, fk }, index) => {
    // One-to-one only when the key's columns are themselves unique: the
    // whole primary key, or a unique set. Anything else is many-to-one.
    const oneToOne = (table.pk && sameSet(table.pk.columns, fk.columns)) || table.uniques.some((u) => sameSet(u.columns, fk.columns));
    return {
      id: `r${index}`,
      from: ids.get(table),
      to: ids.get(fk.ref),
      cardinality: oneToOne ? '1:1' : 'N:1',
      provenance: 'statically-derived',
      ...cite(fk.cite),
    };
  });

  const where = repository ? `at ${repository.revision.slice(0, 7)}` : 'in the working tree (not cited: pass --revision to cite lines)';
  const from = kind === 'prisma' ? `the Prisma schema (${plural(sourcesRead.length, 'file', 'files')})` : `${plural(sourcesRead.length, 'SQL file', 'SQL files')} replayed in order`;
  const document = {
    schema_version: 1,
    diagram_type: 'erd',
    meta: {
      title: `${name} database schema`,
      subtitle: `Tables and declared foreign keys from ${from} ${where}${schema.mapped ? '; database names are drawn, with the Prisma model or field name in parentheses where @map differs' : ''}${omitted ? `; ${plural(omitted, 'table', 'tables')} not drawn (at most ${maxTables})` : ''}.`,
      ...(repository ? { repository } : {}),
    },
    entities,
    relationships,
    gaps,
  };
  return { document, omitted, tables: tables.length, sources: sourcesRead, kind };
}

/**
 * Schema files at a pinned revision, in one `git cat-file --batch` call: the
 * tables cited at a commit must be the commit's, not the working tree's.
 *
 * @param {string} root
 * @param {string} revision a full commit id
 * @param {string[]} files
 * @returns {(file: string) => string|null}
 */
export function readerAtRevision(root, revision, files) {
  const wanted = files.filter((file) => isSqlFile(file) || isPrismaFile(file));
  const contents = new Map();
  if (wanted.length) {
    const batch = spawnSync('git', ['cat-file', '--batch'], {
      cwd: root, input: wanted.map((file) => `${revision}:${file}`).join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024,
    });
    if (batch.status !== 0) throw new Error(`git cat-file --batch failed: ${String(batch.stderr).trim()}`);
    const out = batch.stdout;
    let at = 0;
    for (const file of wanted) {
      const eol = out.indexOf(10, at);
      if (eol === -1) break;
      const header = out.subarray(at, eol).toString('utf8');
      at = eol + 1;
      const parts = header.split(' ');
      if (parts[1] !== 'blob') continue;
      const size = Number(parts[2]);
      const body = out.subarray(at, at + size);
      at += size + 1;
      contents.set(file, body.includes(0) ? null : body.toString('utf8'));
    }
  }
  return (file) => (contents.has(file) ? contents.get(file) : null);
}

/** Schema files from the working tree. */
export function readerOfWorkingTree(root) {
  return (file) => {
    try {
      const body = fs.readFileSync(path.join(root, file));
      return body.includes(0) ? null : body.toString('utf8');
    } catch {
      return null;
    }
  };
}
