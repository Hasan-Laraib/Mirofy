# Tree renderer

`render-tree.mjs` draws a `diagram_type: "tree"` document: `nodes`, each with
an `id`, a `label` and, for every node but the root, a `parent`. Optional
`kind` (the shared component palette), `detail` (a second line), `badge` (a
corner pill, e.g. a language) and `sources`.

## Structure

Exactly one node omits `parent`. No root, several roots, a cycle, a node that
is its own parent or a `parent` naming no node are each refused with a
`tree/structure` diagnostic naming the nodes involved.

## Layout

`tree-layout.mjs` is a tidy layout (Reingold–Tilford with contours): every
subtree is laid out on its own, siblings are pushed apart until their
contours clear by 16px (28px between cousins), and each parent is centred over
its first and last child. Children keep their declared order, so the layout
is a pure function of the document. Connectors are orthogonal elbows bending
halfway across the gap between levels, so a family shares one bus line.

`meta.orientation`:

| value | behaviour |
|---|---|
| `top-down` | rows by depth |
| `left-right` | columns by depth; each column as wide as its widest card |
| `auto` (default) | top-down, unless that would be wider than **1440px**, then left-right |

1440px is about nine default cards: the widest row a desktop viewport shows at
1:1. Past it a top-down tree must be zoomed out until its labels are
unreadable, while a left-right tree grows downwards, which pages scroll well.

Cards size themselves to their text (112–280px). Only a label or detail that
does not fit 280px at the legible minimum (8px label, 6px detail) is an error.

## Viewer

The viewer (`packages/viewer/src/js/21-tree.js`) adds a collapse toggle to
every parent: Enter or Space folds or unfolds the subtree, folded cards leave
the tab order, and each change is announced in a live region. Toggles exist
only at runtime, so exports and prints carry the whole tree and no controls.

## From code

`mirofy tree <repo> [--depth 3]` groups the scanner's file inventory by
directory. See `repository-tree.mjs`.
