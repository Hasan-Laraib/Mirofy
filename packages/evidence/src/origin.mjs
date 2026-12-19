// The repository's origin remote, read once and stripped of credentials.
//
// Every page and report that cites a repository writes its URL into a file
// that gets shared. A CI checkout often keeps `https://user:token@host/...` as
// its origin, so the raw `git remote get-url origin` must never reach output.
// Every command reads the origin through here, and `withoutCredentials` is the
// one place that knows how to strip it.

import { spawnSync } from 'node:child_process';

/**
 * A remote URL with any credentials taken out. `https://user:token@host/o/r`
 * is what a CI checkout often leaves in .git/config, and pages, reports and the
 * delta write the repository URL into JSON, HTML and markdown. Only the
 * conventional `git` ssh user survives, because forges name repositories by it and it is no secret.
 */
export function withoutCredentials(remote) {
  const raw = String(remote ?? '').trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let url;
    try { url = new URL(raw); } catch { return null; }
    url.password = '';
    if (!(url.protocol === 'ssh:' && url.username === 'git')) url.username = '';
    return url.href;
  }
  // scp-style: [user@]host:path. Anything before the last @ of the host part is
  // userinfo; keep it only when it is the plain `git` user.
  const scp = /^([^/:]+)@([^/:@]+):(.*)$/.exec(raw);
  if (scp) return scp[1] === 'git' ? raw : `${scp[2]}:${scp[3]}`;
  if (raw.includes('@')) return null;
  return raw;
}

/**
 * The origin remote of the repository at `cwd` without userinfo (the plain
 * `git` user of an ssh remote is kept), or null when there is none or it
 * cannot be made safe.
 *
 * @param {string} cwd
 * @returns {string|null}
 */
export function originRemote(cwd) {
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' });
  if (remote.status !== 0 || !String(remote.stdout ?? '').trim()) return null;
  return withoutCredentials(remote.stdout);
}

/**
 * The origin as an https web URL, where citations link: an ssh or scp-style
 * remote becomes `https://host/path`, an https one loses `.git`. Null for any
 * other shape, and never carries credentials.
 *
 * @param {string} cwd
 * @returns {string|null}
 */
export function originWebUrl(cwd) {
  const origin = originRemote(cwd);
  if (!origin) return null;
  const scp = /^git@([\w.-]+):([\w./-]+?)(?:\.git)?$/.exec(origin);
  if (scp) return `https://${scp[1]}/${scp[2]}`;
  const ssh = /^ssh:\/\/git@([\w.-]+)(?::\d+)?\/([\w./-]+?)(?:\.git)?\/?$/.exec(origin);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return /^https:\/\//.test(origin) ? origin.replace(/\/$/, '').replace(/\.git$/, '') : null;
}
