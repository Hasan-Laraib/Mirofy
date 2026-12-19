# Viewer locales

Mirofy's Viewer chrome (toolbar, panels, Node Finder, Route Probe, Semantic
Passport, Lens, Radar, export menu, accessibility names and error messages)
ships in twelve locales:

| `meta.locale` | Language | Direction |
| --- | --- | --- |
| `en` | English (default) | left to right |
| `zh-CN` | Simplified Chinese | left to right |
| `ja` | Japanese | left to right |
| `ko` | Korean | left to right |
| `es` | Spanish | left to right |
| `de` | German | left to right |
| `fr` | French | left to right |
| `pt-BR` | Brazilian Portuguese | left to right |
| `ar` | Arabic | right to left (chrome only) |
| `zh-TW` | Traditional Chinese (Taiwan) | left to right |
| `ru` | Russian | left to right |
| `th` | Thai | left to right |

A locale translates only what the renderer itself writes. It never
translates your diagram: titles, labels, notes, cards and guided views stay
exactly as you authored them.

## Picking a locale

Set `meta.locale` in the diagram document:

```json
{
  "schema_version": 1,
  "diagram_type": "architecture",
  "meta": { "title": "Checkout", "locale": "ja" }
}
```

The value sets `<html lang>`, the page-title suffix, the default SVG
description and focus labels, the default legend labels and every fixed
Viewer string. Leaving it out means English. A value outside the table fails
schema validation rather than being guessed or quietly rewritten, so `pt` or
`zh-HK` is an error, not a fallback.

There is no browser-language detection. A rendered artifact is a file that
gets shared, and a file that changes language depending on who opens it is
a file two people cannot talk about.

## Right to left

`ar` writes `dir="rtl"` on the page, so the chrome mirrors: the toolbar moves
to the top left, the navigation dock to the bottom left, the Node Finder,
Route Probe and Semantic Passport open from the right, and previous/next
arrows point the reading direction. The chrome is laid out with CSS logical
properties (`inset-inline-start`, `padding-inline-end` and so on), so this is
the same stylesheet, not a second one.

The diagram does not mirror. Its SVG carries `direction="ltr"`, because an
architecture diagram's left-to-right flow is information the author laid
out, not text direction. Arabic labels inside the diagram still shape
correctly; they are simply placed where the layout put them.

Arrows between names use `←` in Arabic, and every name beside an arrow is
wrapped in first-strong isolate marks (`\u2068{from}\u2069 ← \u2068{to}\u2069`).
Without the isolates, two Latin node names around a neutral arrow merge into
one left-to-right run and the arrow appears to point backwards. Isolated, each
name keeps its own direction, the arrow follows the Arabic sentence, and
`from ← to` reads from right to left as "from, then to".

Horizontal strips (chapter list, story trail, route journey) and a narrow,
scrolling diagram stage use direction-aware scrolling, since browsers count
`scrollLeft` from the right edge in right-to-left boxes. A scrolling stage
opens at the diagram's left edge, where its flow starts. In the chapter list
and the route journey, the arrow keys follow reading order: `ArrowLeft` moves
to the next item. Arrow keys that pan the diagram or the radar stay spatial.

Panels whose side is chosen at runtime from measured geometry (the docked
Semantic Radar and Semantic Lens) keep choosing by measurement, which already
accounts for where everything else ended up.

## Fonts

Nothing is bundled. Each CJK locale, Arabic and Thai gets its own system fallback
stack (`Hiragino Sans`, `Yu Gothic` and `Noto Sans CJK JP` for Japanese;
`Apple SD Gothic Neo`, `Malgun Gothic` and `Noto Sans CJK KR` for Korean;
`Geeza Pro`, `Segoe UI` and `Noto Sans Arabic` for Arabic; `PingFang TC`,
`Microsoft JhengHei` and `Noto Sans CJK TC` for Traditional Chinese; `Thonburi`,
`Leelawadee UI` and `Noto Sans Thai` for Thai). Russian needs no stack of its
own: the Latin faces already carry Cyrillic. The order matters
for Japanese: Han characters are shared with Chinese, and a stack that named a
Chinese face first would draw kanji with Chinese glyph shapes. The same
reasoning gives Traditional Chinese its own stack, so `zh-TW` is not drawn with
Simplified glyph forms.

## How these translations were made

Everything beyond English and Simplified Chinese was **machine-drafted**, then
reviewed for consistent terminology within each locale: one word for *node*,
one for *relationship*, one for *route*, and so on, across all 531 strings.
They have not yet been reviewed by native speakers. Expect phrasing that is
correct but not what a native product would write.

**Corrections are welcome.** Open a pull request that edits the string in
`packages/core/renderers/shared/i18n.mjs`. A short note saying what was wrong
helps the next reviewer keep the terminology consistent.

Known simplifications:

- Plurals use two forms, `one` (count is exactly 1) and `other`. That is right
  for English, Spanish, German and Portuguese, close enough for French, and a
  simplification for Arabic, which has six plural categories, and for
  Russian, which has three. Where a count could take the wrong form, the Russian strings put the noun first
  (`Узлов: {count}`) so one string fits every number. Thai and Traditional
  Chinese have no plural forms.
- Keyboard shortcut letters (`T`, `S`, `F`, `/`) are physical keys and are not
  translated.

## Adding a locale

1. Add the tag to `SUPPORTED_LOCALES` in
   `packages/core/renderers/shared/i18n.mjs`, and to `RTL_LOCALES` if it reads
   right to left.
2. Append one string to every tuple in `MESSAGE_PAIRS`, in the same position
   as the tag. A short tuple throws at import, so a missing string cannot hide
   behind an English fallback.
3. Keep every `{placeholder}` of the English source, no more and no fewer.
   `packages/core/test/i18n.test.mjs` checks this for every key and every
   locale, and also fails a locale whose strings are mostly English. The same
   file checks two more things: leading and trailing whitespace matches the
   English string (some messages are joined to others), and an accessible name
   such as `viewer.passport.copy.focus` contains its button's visible label, so
   a speech user can say what they see. The usual shape is
   `<visible label>: <detail>`.
4. Add the tag to the `locale` enum in `packages/core/schemas/common.schema.json`
   and run `node packages/core/scripts/generate-validators.mjs`.
5. If the script needs its own fonts, add an `html:lang(...) body` stack to
   `packages/viewer/src/css/01-structure.css` (system faces only), then run
   `npm run build:template`.
6. Update the table above, the locale line in `README.md`, and
   `packages/core/SKILL.md`, then run `npm run check`.
