// The Mermaid blocks of a file (row 6.113): where each starts, so every arrow
// of a diagram can be cited as `<file>:<line>`.
//
// A Markdown file yields each fenced block whose info string starts with
// `mermaid`, found by CommonMark's fence rules for an indent of at most three
// spaces (the fence character and length decide the closer). Every fence is
// tracked, not only Mermaid ones, so a ```mermaid line quoted inside a ```js
// block is text, not a diagram. A `.mmd` or `.mermaid` file is one block from
// line 1. One pass over the lines, no backtracking: a large file costs its size.
//
// A mermaid fence this does not read, inside a block quote (`> ```mermaid`) or
// indented four spaces or more (a fence in a list item, which GitHub draws), is
// a file gap at its line: a diagram that was not read is said, never skipped.

import path from 'node:path';
import { inert } from './autorun.mjs';
import { VerifyError } from './verify-match.mjs';

export const DIAGRAM_EXTENSIONS = Object.freeze({
  markdown: Object.freeze(['.md', '.markdown', '.mdx']),
  mermaid: Object.freeze(['.mmd', '.mermaid']),
});

/** 'markdown' or 'mermaid' by extension; anything else is refused, the name inert (it is the caller's input). */
export function diagramKind(file) {
  const extension = path.extname(String(file)).toLowerCase();
  if (DIAGRAM_EXTENSIONS.markdown.includes(extension)) return 'markdown';
  if (DIAGRAM_EXTENSIONS.mermaid.includes(extension)) return 'mermaid';
  throw new VerifyError(`verify: ${inert(file)} is not a Markdown or Mermaid file; pass .md, .markdown, .mdx, .mmd or .mermaid`);
}

const OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const INFO_WORD = /^[ \t]*([^ \t]*)/;

const splitLines = (text) => String(text).split(/\r\n?|\n/);

/** The line index just past a leading `---` ... `---` (or `...`) block, or 0 when there is none. */
function frontMatterEnd(lines) {
  if (lines[0]?.trimEnd() !== '---') return 0;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trimEnd();
    if (line === '---' || line === '...') return i + 1;
  }
  return 0;
}

/** Drops up to `width` leading spaces. */
const dedent = (line, width) => {
  let cut = 0;
  while (cut < width && line.charCodeAt(cut) === 32) cut += 1;
  return cut === 0 ? line : line.slice(cut);
};

/** Leading YAML front matter of a block is blanked, line numbers kept. */
function blankFrontMatter(lines) {
  const end = frontMatterEnd(lines);
  return end === 0 ? lines : [...Array(end).fill(''), ...lines.slice(end)];
}

/**
 * Whether a line opens a mermaid fence once block quote markers and any indent
 * are set aside: `> ```mermaid`, `      ~~~ Mermaid`. One walk, no backtracking.
 */
function looksLikeMermaidFence(line) {
  let i = 0;
  while (i < line.length && (line[i] === '>' || line[i] === ' ' || line[i] === '\t')) i += 1;
  const fence = line.slice(i, i + 3);
  if (fence !== '```' && fence !== '~~~') return false;
  i += 3;
  while (i < line.length && line[i] === fence[0]) i += 1;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
  return line.slice(i, i + 7).toLowerCase() === 'mermaid';
}

/** The file gap of a mermaid fence the block scan does not read. */
export const unreadFenceReason = (line) => `a mermaid block at line ${line} is inside a block quote or indented beyond 3 spaces and was not read`;

/**
 * `{blocks: [{index, startLine, fenceLine, text}], gaps: [{line, reason}]}`.
 * `startLine` is the file line of the block's first content line; `fenceLine`
 * is the opening fence's line, null for a whole Mermaid file.
 */
export function mermaidBlocks(text, { markdown }) {
  const lines = splitLines(text);
  if (!markdown) {
    return { blocks: [{ index: 0, startLine: 1, fenceLine: null, text: blankFrontMatter(lines).join('\n') }], gaps: [] };
  }
  const blocks = [];
  const gaps = [];
  let i = frontMatterEnd(lines);
  while (i < lines.length) {
    const open = OPEN.exec(lines[i]);
    if (open === null || (open[2][0] === '`' && open[3].includes('`'))) {
      if (looksLikeMermaidFence(lines[i])) gaps.push({ line: i + 1, reason: unreadFenceReason(i + 1) });
      i += 1;
      continue;
    }
    const [, indent, fence, info] = open;
    const mermaid = INFO_WORD.exec(info)[1].toLowerCase() === 'mermaid';
    const fenceLine = i + 1;
    const body = [];
    let closed = false;
    i += 1;
    while (i < lines.length) {
      const close = CLOSE.exec(lines[i]);
      if (close !== null && close[1][0] === fence[0] && close[1].length >= fence.length) {
        closed = true;
        i += 1;
        break;
      }
      if (mermaid) body.push(dedent(lines[i], indent.length));
      i += 1;
    }
    if (!mermaid) continue;
    if (!closed) {
      if (body.at(-1) === '') body.pop();
      gaps.push({ line: fenceLine, reason: `the mermaid block opened at line ${fenceLine} is never closed; it was read to the end of the file` });
    }
    blocks.push({ index: blocks.length, startLine: fenceLine + 1, fenceLine, text: blankFrontMatter(body).join('\n') });
  }
  gaps.sort((a, b) => a.line - b.line);
  return { blocks, gaps };
}
