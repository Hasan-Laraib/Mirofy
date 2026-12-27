// Hidden Unicode in text an agent or a build reads (row 6.107).
//
// An instruction file is read by a coding agent as part of its prompt, and a
// reviewer reads it rendered. Characters that render as nothing, or reorder
// what is around them, make the two readings differ: tag characters
// (U+E0000-U+E007F) spell ASCII an editor does not show, bidirectional controls
// swap the order text is displayed in, zero-width characters and variation
// selectors hide inside a word.
//
// This reports where they are and, for a tag run, what it spells. It reads a
// string and nothing else.

const BIDI = [[0x061C, 0x061C], [0x200E, 0x200F], [0x202A, 0x202E], [0x2066, 0x2069]];
const ZERO_WIDTH = [[0x200B, 0x200D], [0x2060, 0x2064], [0xFEFF, 0xFEFF]];
const TAG = [[0xE0000, 0xE007F]];
// U+FE0E and U+FE0F pick text or emoji presentation and are ordinary in
// emoji, so they are not reported; the rest of the block and the supplement are.
const VARIATION = [[0xFE00, 0xFE0D], [0xE0100, 0xE01EF]];

const inRanges = (cp, ranges) => ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

// Characters that change how a line is shown without showing themselves:
// format characters (bidi controls, zero-width, tags), variation selectors,
// and the line and paragraph separators. Wider than what is reported above on
// purpose: this is what output never holds raw. The scanner quotes repository
// keys in gap reasons with it, and packages/explain/src/autorun.mjs re-exports
// it as INVISIBLE. packages/core/autorun/autorun-view.mjs and
// packages/core/receipt/receipt-view.mjs keep their own copies (core imports
// nothing from explain or the scanner); a test pins that the three agree.
export const INVISIBLE = /[\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u2028\u2029]/gu;

/**
 * Every invisible character written as `\u{XXXX}`, nothing else changed.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function visible(value) {
  return String(value ?? '')
    .replace(INVISIBLE, (character) => `\\u{${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`);
}

/** The class of a code point, or null when it is not one autorun reports. */
function classOf(cp) {
  if (cp < 0x061C) return null;
  if (inRanges(cp, BIDI)) return 'bidi';
  if (inRanges(cp, ZERO_WIDTH)) return 'zero-width';
  if (inRanges(cp, TAG)) return 'tag';
  if (inRanges(cp, VARIATION)) return 'variation-selector';
  return null;
}

const label = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

/** The ASCII a tag run spells: U+E0020-U+E007E are the printable characters, the rest are skipped. */
function decodeTags(points) {
  let out = '';
  for (const cp of points) {
    if (cp >= 0xE0020 && cp <= 0xE007E) out += String.fromCharCode(cp - 0xE0000);
  }
  return out;
}

/**
 * Every run of hidden code points in `text`: consecutive code points of one
 * class on one line. A byte-order mark at the very start is not reported.
 *
 * @param {string} text
 * @returns {Array<{line: number, column: number, codePoints: string[], class: string, decoded: string|null}>}
 */
export function hiddenUnicodeIn(text) {
  const found = [];
  let line = 1;
  let column = 0;
  let offset = 0;
  let run = null;
  const close = () => {
    if (!run) return;
    found.push({
      line: run.line,
      column: run.column,
      codePoints: run.points.map(label),
      class: run.cls,
      decoded: run.cls === 'tag' ? decodeTags(run.points) : null,
    });
    run = null;
  };
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    if (cp === 0x0A) {
      close();
      line += 1;
      column = 0;
      offset += 1;
      continue;
    }
    column += 1;
    const cls = offset === 0 && cp === 0xFEFF ? null : classOf(cp);
    offset += ch.length;
    if (!cls) {
      close();
      continue;
    }
    if (run && run.cls !== cls) close();
    if (!run) run = { line, column, cls, points: [] };
    run.points.push(cp);
  }
  close();
  return found;
}

/**
 * Is this repository-relative path a file a coding agent reads as instructions?
 * AGENTS.md, CLAUDE.md, GEMINI.md and SKILL.md in any directory, the root
 * .cursorrules and .windsurfrules, .cursor/rules/**, .github/copilot-instructions.md,
 * .github/instructions/**\/*.md and .claude/**\/*.md. This is a test of a path;
 * what the autorun reader offers it is the repository walk (which skips every
 * dot directory) and the files under .claude, .cursor/rules and
 * .github/instructions, so an AGENTS.md under another dot directory is never
 * offered.
 *
 * @param {string} relPath
 * @returns {boolean}
 */
export function isInstructionFile(relPath) {
  const rel = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
  const base = rel.split('/').pop();
  if (['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'SKILL.md'].includes(base)) return true;
  if (rel === '.cursorrules' || rel === '.windsurfrules') return true;
  if (rel === '.github/copilot-instructions.md') return true;
  if (/^\.cursor\/rules\/.+/.test(rel)) return true;
  if (/^\.github\/instructions\/.+\.md$/.test(rel)) return true;
  if (/^\.claude\/.+\.md$/.test(rel)) return true;
  return false;
}
