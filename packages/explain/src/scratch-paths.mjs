// Scratch paths never reach output. Mirofy's temporary checkouts and copies live
// in `mirofy-*` directories under the system temp directory; a git failure can
// quote one, and the name carries a process id, so it would also vary per run.

import fs from 'node:fs';
import os from 'node:os';

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The temp directory as the OS and the file system name it, with either slash and any letter case matched. */
function tempPattern() {
  const names = new Set();
  const add = (name) => {
    if (!name) return;
    const trimmed = name.replace(/[\\/]+$/, '');
    names.add(trimmed);
    names.add(trimmed.split('\\').join('/'));
  };
  add(os.tmpdir());
  try { add(fs.realpathSync.native(os.tmpdir())); } catch { /* not there */ }
  const alternatives = [...names].sort((a, b) => b.length - a.length)
    .map((name) => name.split(/[\\/]+/).map(escapeRegExp).join('[\\\\/]+'));
  return new RegExp(`(?:${alternatives.join('|')})[\\\\/]+mirofy-[^\\s'"\`]*`, 'gi');
}

/** `text` with every path to a `mirofy-*` directory under the system temp directory replaced by `<scratch>`. */
export function scrubScratchPaths(text) {
  return String(text).replace(tempPattern(), '<scratch>');
}
