// A timeline DIAGRAM from git history: releases from tags, incidents from
// commits whose subject says revert, hotfix or incident.
//
// This is the counterpart of timeline.mjs (cited-file churn, a report) that
// produces a typed `timeline` document the renderer draws. It is a pure
// function of what git said -- the git reading lives in git-log.mjs -- so the
// tests drive it with a fixed history.
//
// What it claims, and no more:
//   - a tag is a release, dated by its tag date (the creator date git records),
//     and cites the commit it points at;
//   - a commit whose SUBJECT matches revert/hotfix/incident is marked an
//     incident, dated by its committer date, and cites itself.
// A subject is what a person typed, so "incident" here means "a commit that
// says it is about one". The detail line says so on every such event rather
// than presenting a keyword match as an incident record.

const asArray = (value) => (Array.isArray(value) ? value : []);

/** Subjects that mark a commit as incident-related. Word-bounded, case-blind. */
export const INCIDENT_PATTERN = /\b(revert|hotfix|incident)\b/i;

const MAX_LABEL = 80;

function label(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim() || '(no subject)';
  return clean.length > MAX_LABEL ? `${clean.slice(0, MAX_LABEL - 1)}…` : clean;
}

/**
 * git's ISO 8601 as a UTC minute, the precision the axis draws. Only a stamp
 * with an explicit offset is read: Date.parse would take one without an offset
 * in this machine's zone, and the same history would land on different minutes
 * on different machines.
 */
function utcMinute(iso) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(String(iso ?? ''))) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return `${new Date(ms).toISOString().slice(0, 16)}Z`;
}

function slug(text) {
  return String(text).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z]+/, '').slice(0, 48) || 'x';
}

/**
 * @param {object} options
 * @param {Array<{name: string, sha: string, date: string, missing?: boolean}>} options.tags
 *   `missing`: the commit the tag points at is not in this clone
 * @param {Array<{sha: string, date: string, subject: string}>} options.commits
 * @param {boolean} [options.shallow] the clone is shallow, so older history is absent
 * @param {string} [options.title]
 * @param {number} [options.limit] most recent events to keep (the schema allows 200)
 * @returns {{document: object, gaps: string[], skipped: Array<{name: string, reason: string}>}}
 *   `gaps` are what the timeline cannot show, in words; each is also in the
 *   document's subtitle, so a reader of the diagram sees them, not only the
 *   person who ran the command.
 */
export function buildHistoryTimeline({ tags, commits, shallow = false, title = 'Release history', limit = 60 }) {
  const events = [];
  /** @type {Array<{name: string, reason: string}>} */
  const skipped = [];
  for (const tag of asArray(tags)) {
    if (tag.missing) {
      skipped.push({ name: tag.name, reason: `its commit ${String(tag.sha).slice(0, 12)} is not in this clone${shallow ? ' (shallow history)' : ''}` });
      continue;
    }
    const at = utcMinute(tag.date);
    if (!at) { skipped.push({ name: tag.name, reason: `git gave no readable tag date (${tag.date || 'empty'})` }); continue; }
    if (!/^[0-9a-f]{7,40}$/.test(String(tag.sha))) { skipped.push({ name: tag.name, reason: 'it does not point at a commit' }); continue; }
    events.push({
      id: `tag-${slug(tag.name)}`, label: label(tag.name), at, kind: 'release', lane: 'releases',
      commit: tag.sha, provenance: 'statically-derived',
      detail: `git tag ${label(tag.name)} → release; date = the tag's creatordate.`,
    });
  }
  for (const commit of asArray(commits)) {
    if (!INCIDENT_PATTERN.test(String(commit.subject ?? ''))) continue;
    const at = utcMinute(commit.date);
    if (!at || !/^[0-9a-f]{7,40}$/.test(String(commit.sha))) {
      skipped.push({ name: String(commit.sha).slice(0, 12), reason: 'git gave no readable committer date or sha' });
      continue;
    }
    // A keyword in a message is a guess about what the commit was, so it is
    // `inferred`, not derived: nothing in git records an incident.
    events.push({
      id: `commit-${String(commit.sha).slice(0, 12)}`, label: label(commit.subject), at, kind: 'incident', lane: 'incidents',
      commit: commit.sha, provenance: 'inferred',
      detail: `Commit subject matches ${INCIDENT_PATTERN.source.replace(/\\b/g, '')}; read from the message, not an incident record.`,
    });
  }

  // Ids must be unique; two tags that slug alike keep both, numbered. The
  // numbered id is checked against every id too: tags v1.0 and v1/0 both slug
  // to tag-v1-0, and the second's tag-v1-0-2 is also the slug of tag v1-0-2.
  const taken = new Set();
  const natural = new Set(events.map((event) => event.id));
  for (const event of events) {
    if (!taken.has(event.id)) { taken.add(event.id); continue; }
    let n = 2;
    while (taken.has(`${event.id}-${n}`) || natural.has(`${event.id}-${n}`)) n += 1;
    event.id = `${event.id}-${n}`;
    taken.add(event.id);
  }

  events.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const total = events.length;
  const kept = events.slice(Math.max(0, total - limit));

  const gaps = [];
  if (shallow) gaps.push('shallow clone: commits and tags older than its depth are missing');
  if (!asArray(tags).length) gaps.push('no tags: the repository has no git tags, so there are no releases');
  else if (!events.some((event) => event.kind === 'release')) gaps.push(`no tag could be placed (${skipped.length} left out)`);
  else if (skipped.length) gaps.push(`${skipped.length} tag(s) or commit(s) left out`);

  const head = total > kept.length
    ? `The ${kept.length} most recent of ${total} events read from git tags and commit subjects`
    : `${total} event(s) read from git tags and commit subjects`;
  const subtitle = gaps.length ? `${head}. Gaps: ${gaps.join('; ')}.` : head;

  return {
    document: {
      schema_version: 1,
      diagram_type: 'timeline',
      meta: { title, subtitle },
      lanes: [{ id: 'releases', label: 'Releases (tags)' }, { id: 'incidents', label: 'Reverts and hotfixes' }],
      events: kept,
    },
    gaps,
    skipped,
  };
}
