# ERD Renderer

Render `diagram_type: "erd"` JSON files into the standard Mirofy HTML
template.

```bash
node mirofy/renderers/erd/render-erd.mjs input.erd.json output.html
```

The renderer validates input against `mirofy/schemas/erd.schema.json` with the
bundled standalone validator. No dependency installation is required.

If `output.html` is omitted, the renderer uses `meta.output` from the JSON file
or falls back to `erd.html` in the current working directory.

## Input

```json
{
  "schema_version": 1,
  "diagram_type": "erd",
  "meta": { "title": "Billing" },
  "entities": [
    { "id": "accounts", "label": "accounts", "columns": [
      { "name": "id", "type": "uuid", "pk": true }
    ] },
    { "id": "invoices", "label": "invoices", "columns": [
      { "name": "id", "type": "uuid", "pk": true },
      { "name": "account_id", "type": "uuid", "fk": { "entity": "accounts", "column": "id" } },
      { "name": "paid_at", "type": "timestamptz", "nullable": true }
    ] }
  ],
  "relationships": [
    { "id": "account-invoices", "from": "accounts", "to": "invoices", "cardinality": "1:N", "label": "bills" }
  ]
}
```

- `kind` on an entity picks its palette role; the default is `database`.
- `cardinality` reads from `from` to `to`: `1:1`, `1:N`, `N:1` or `N:M`.
  The many side holds the foreign key: in `1:N` that is `to`, in `N:1` it
  is `from`. A key found only on the one side is the error
  `erd/cardinality-contradicts-fk`; the relationship is never drawn reversed.
  `1:1` and `N:M` may find their key on either side, or none.
- Every relationship has an `id`. Two relationships between the same pair of
  tables (billing and shipping address) have identical endpoints, so the id is
  the only stable thing focus, links and exports can name them by.
- A relationship between tables that do have keys, all of them already taken
  by earlier relationships, is `erd/relationship-without-key`: it would be a
  second line over a key that already has one.
- A foreign key, or a relationship, that names an entity or column the
  document does not declare is an error with a code
  (`erd/fk-unknown-entity`, `erd/fk-unknown-column`,
  `erd/relationship-unknown-entity`), never a line quietly left out.

## From a repository

`mirofy erd [repo] [output.html] [--revision R] [--out dir] [--max-tables 150]`
writes `erd.json` and renders it. `repository-erd.mjs` reads:

- **SQL migrations**, `*.sql`, replayed in path order. Within a directory a
  leading number compares as a number, and Flyway's `V<version>__` files run
  by version, repeatable `R__` files after them. Down migrations are never
  replayed: `*.down.sql`, Flyway `U` undo files, and anything after a dbmate
  `-- migrate:down` or goose `-- +goose Down` marker. The lexer knows
  Postgres, MySQL and SQLite syntax: `--`, `#` and `/* */` comments, `''`
  strings, `$tag# ERD Renderer

Render `diagram_type: "erd"` JSON files into the standard Mirofy HTML
template.

```bash
node mirofy/renderers/erd/render-erd.mjs input.erd.json output.html
```

The renderer validates input against `mirofy/schemas/erd.schema.json` with the
bundled standalone validator. No dependency installation is required.

If `output.html` is omitted, the renderer uses `meta.output` from the JSON file
or falls back to `erd.html` in the current working directory.

## Input

```json
{
  "schema_version": 1,
  "diagram_type": "erd",
  "meta": { "title": "Billing" },
  "entities": [
    { "id": "accounts", "label": "accounts", "columns": [
      { "name": "id", "type": "uuid", "pk": true }
    ] },
    { "id": "invoices", "label": "invoices", "columns": [
      { "name": "id", "type": "uuid", "pk": true },
      { "name": "account_id", "type": "uuid", "fk": { "entity": "accounts", "column": "id" } },
      { "name": "paid_at", "type": "timestamptz", "nullable": true }
    ] }
  ],
  "relationships": [
    { "id": "account-invoices", "from": "accounts", "to": "invoices", "cardinality": "1:N", "label": "bills" }
  ]
}
```

- `kind` on an entity picks its palette role; the default is `database`.
- `cardinality` reads from `from` to `to`: `1:1`, `1:N`, `N:1` or `N:M`.
  The many side holds the foreign key: in `1:N` that is `to`, in `N:1` it
  is `from`. A key found only on the one side is the error
  `erd/cardinality-contradicts-fk`; the relationship is never drawn reversed.
  `1:1` and `N:M` may find their key on either side, or none.
- Every relationship has an `id`. Two relationships between the same pair of
  tables (billing and shipping address) have identical endpoints, so the id is
  the only stable thing focus, links and exports can name them by.
- A relationship between tables that do have keys, all of them already taken
  by earlier relationships, is `erd/relationship-without-key`: it would be a
  second line over a key that already has one.
- A foreign key, or a relationship, that names an entity or column the
  document does not declare is an error with a code
  (`erd/fk-unknown-entity`, `erd/fk-unknown-column`,
  `erd/relationship-unknown-entity`), never a line quietly left out.

 dollar quotes, `"double"`, `` `backtick` `` and
  `[bracket]` quoted names, MySQL `DELIMITER` lines, and trigger bodies
  written with `BEGIN ... END`.
- **`*.prisma`**: `model` blocks, with `?`, `@id`, `@@id`, `@unique`,
  `@@unique` and `@relation(fields: [...], references: [...])`. A list field
  (`Post[]`) is the many side of a relation, not a column. When a Prisma
  schema is present it is what is drawn, and the SQL under its `migrations/`
  is skipped with a note; any other SQL is replayed only to compare, and a
  table set that disagrees is a gap. A one-line `enum` or settings block is read by
  its name; a one-line `model` is a gap, its fields unread.

Statements understood: CREATE TABLE (columns, types, NOT NULL, inline and
table-level PRIMARY KEY, UNIQUE, REFERENCES and FOREIGN KEY, composite keys,
IF NOT EXISTS), ALTER TABLE (ADD, DROP, RENAME, MODIFY and CHANGE COLUMN,
ALTER COLUMN TYPE and NOT NULL, RENAME TO, ADD and DROP CONSTRAINT, DROP
PRIMARY KEY, DROP FOREIGN KEY), RENAME TABLE, DROP TABLE, CREATE UNIQUE
INDEX and DROP INDEX. Read past silently, because none can change a table,
its columns or its keys: data statements (INSERT, UPDATE, DELETE, SELECT,
WITH, MERGE, COPY, TRUNCATE), transaction control, session settings (SET,
PRAGMA, USE), GRANT and REVOKE, COMMENT ON, ANALYZE and VACUUM, plain
indexes, and extensions, schemas, sequences, roles, policies and non-enum
types. Everything else is a gap at its line: a view, a trigger, a function, a
`DO` block, `EXECUTE`, `CREATE TABLE ... AS`, and an ALTER on a table no
CREATE declared, which is never drawn as a new table.

Names: an unquoted identifier folds to lower case and a double-quoted one is
kept exactly (the Postgres rule), and an exact match always wins, so
`REFERENCES Mixed` binds `mixed`, not `"Mixed"`. A name that matches no table
exactly but one when case is ignored (MySQL and SQLite fold case) binds that
table; one that matches two is an `ambiguous-name` gap, and nothing is bound.
`CREATE TABLE` checks for an existing table by exact name only. `public.`
(Postgres) and `main.` (SQLite), the default schemas, are dropped from a name;
any other qualifier stays. From Prisma, the database names `@@map` and
`@map` declare are drawn, with the model or field name in parentheses where
they differ, and a second SQL schema is compared against those database names.
Block comments nest, as in Postgres. An output path ending in `.sql` or
`.prisma` is refused (exit 2): the page is HTML.

Relationships come only from declared keys, one per foreign key, drawn from
the table that holds it. A key whose columns are also unique, or are the
whole primary key, is `1:1`; any other is `N:1`; a nullable key column is
drawn optional. A column named like a key (`user_id`, `authorId`) with no
key declared is never an edge: all of them are counted in one
`undeclared-keys` gap. Enums are noted in a gap, not drawn as tables, and a
Prisma implicit many-to-many is a gap because its join table is not in the
schema. The most connected tables are kept when the cap (150 by default)
cuts, and the cut is a gap. Pinned (`--revision`, or a clean checkout, which
is cited at `HEAD`), each entity cites the line that created it and the
line that last changed it, each column the line that last shaped it, and each
relationship the line that declared its key. The gaps are shown beside the
diagram.

## Layout

There are no coordinates to author. `shared/erd-layout.mjs` layers entities by
foreign-key direction (a referenced table sits to the left of the tables that
reference it), orders each layer by barycentre, and lines each card's key row
up with the row it joins. Every vertical run of a route sits in a channel
between layers, and a route that skips a layer crosses it through a gap no
card occupies.

### Labels

Relationship labels are placed by the layout, along their own route: on the
line, or just beside it, nearest the middle, never within a glyph's reach
(22px) of either end, and never over a card, a glyph or another label. Each
channel between layers is widened so the widest label in it fits on a
straight run with that clearance at both ends. A dense schema can still run
out of room; the render then fails with `erd/label-no-room`, naming the
labels, rather than stacking them. The fix it suggests is the real one: drop
labels whose meaning the key column already says, or split the schema into
several diagrams. The conformance tests render 25 tables with a label on
every relationship.

## Notation

Each relationship ends at the row that implements it: the foreign-key column
on one side, the column it references on the other. With no key declared, it
ends at the table header.

| Glyph | Meaning | When |
|---|---|---|
| `\|\|` | exactly one | the "1" end of a relationship whose key is `NOT NULL` |
| `o\|` | zero or one | the "1" end when the key is nullable; the key holder of a 1:1 |
| `o<` | zero or many | every "N" end |

The many end is never drawn as one-or-many: a schema can require a child to
have a parent, but nothing in it requires a parent to have children.
