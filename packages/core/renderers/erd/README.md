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
- A foreign key, or a relationship, that names an entity or column the
  document does not declare is an error with a code
  (`erd/fk-unknown-entity`, `erd/fk-unknown-column`,
  `erd/relationship-unknown-entity`), never a line quietly left out.

## Layout

There are no coordinates to author. `shared/erd-layout.mjs` layers entities by
foreign-key direction (a referenced table sits to the left of the tables that
reference it), orders each layer by barycentre, and lines each card's key row
up with the row it joins. Every vertical run of a route sits in a channel
between layers, and a route that skips a layer crosses it through a gap no
card occupies.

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
