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
every parent, placed in the DOM straight after its card so Tab reaches a card
and then its toggle. Enter or Space folds or unfolds the subtree; the toggle's
`aria-controls` names the child cards, folded cards leave the tab order, a
selection inside a folding subtree moves to the folded card, and each change is
announced in a live region (expanding counts only the cards actually shown).
Toggles exist only at runtime, so exports and prints carry the whole tree and
no controls.

## From code

`mirofy tree <repo> [--depth 3] [--repo-url <url> --revision <rev>]` groups
the scanner's file inventory by directory. See `repository-tree.mjs`.

- Unpinned, the inventory is the working tree, uncommitted files included, and
  the subtitle says so. Pinned, it is `git ls-tree -r <rev>` through the same
  filters, so the counts and the citations describe the same commit.
- Output defaults to `<repo>/scan/`, a directory the scanner skips, so a
  second run never counts the first run's files.
- Everything not drawn is a Gap in the document's `gaps`, listed in the
  artifact and marked on the card it hangs from: directories past `--depth` or
  past the 400-node cap (which fills breadth first and says it was the cap,
  not the depth), dot-directories, directories the scanner skips by name,
  symbolic links and submodules.
- Names too long for a 280px card are shortened in the middle, measured in
  text units after the badge's reserve, so CJK names and wide badges fit.
