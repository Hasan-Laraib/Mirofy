// Scent: marks that fade. A mark is one small fact deposited at a path, with
// the evidence that justified it, and it weakens with time until a tidy-up
// removes it.
//
// Pure. Nothing here reads or writes a file or asks git; the store and the
// reader build on these functions. A record holds only shas, a path, a time
// and numbers: never a command, a prompt, file contents or a commit message.

import { Buffer } from 'node:buffer';

export const SCENT_VERSION = 1;
/** A mark weaker than this is removed at the next tidy-up. */
export const REMOVE_BELOW = 0.05;
/** The longest record line, in UTF-8 bytes. Longer lines are refused and read as gaps. */
export const MAX_RECORD_BYTES = 1024;
/** Half-lives in milliseconds, by `kind:source`. */
export const HALF_LIVES = Object.freeze({ 'alarm:revert': 30 * 86400e3 });

const RECORD_KEYS = Object.freeze(['v', 'kind', 'source', 'path', 't', 'deposit', 'halfLife', 'evidence']);
const EVIDENCE_KEYS = Object.freeze(['reverted', 'revert']);
const SHA = /^[0-9a-f]{40}$/;
const MAX_DEPOSIT = 10;

/**
 * @typedef {{v:1, kind:'alarm', source:'revert', path:string, t:string, deposit:number, halfLife:number, evidence:{reverted:string, revert:string}}} ScentRecord
 */

export class ScentError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ScentError';
  }
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const sameKeys = (value, keys) => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};
const roundTrips = (t) => {
  const ms = Date.parse(t);
  return Number.isFinite(ms) && new Date(ms).toISOString() === t;
};
/** @param {string} reason @returns {{ok:false, reason:string}} */
const fail = (reason) => ({ ok: false, reason });

/**
 * The identity of a mark: what backfill compares to stay idempotent.
 *
 * @param {ScentRecord} record
 * @returns {string}
 */
export function recordKey(record) {
  return `${record.kind}|${record.source}|${record.path}|${record.evidence.revert}`;
}

/**
 * @param {unknown} input
 * @returns {{ok:true, record:ScentRecord} | {ok:false, reason:string}}
 */
export function validRecord(input) {
  if (!isObject(input)) return fail('the line is not a JSON object');
  /** @type {any} */
  const value = input;
  if (!sameKeys(value, RECORD_KEYS)) return fail('the record does not have exactly the expected keys');
  if (value.v !== SCENT_VERSION) return fail('the record has an unknown version');
  if (value.kind !== 'alarm') return fail('the record has an unknown kind');
  if (value.source !== 'revert') return fail('the record has an unknown source');
  const p = value.path;
  if (typeof p !== 'string' || p === '' || p.startsWith('/') || p.includes('\\') || /^[A-Za-z]:/.test(p)
    || p.split('/').some((segment) => segment === '..' || segment === '.' || segment === '')) {
    return fail('the path is not a relative POSIX path inside the repository');
  }
  if (typeof value.t !== 'string' || !value.t.endsWith('Z') || !roundTrips(value.t)) {
    return fail('the time is not an ISO-8601 UTC time');
  }
  if (typeof value.deposit !== 'number' || !Number.isFinite(value.deposit) || value.deposit <= 0 || value.deposit > MAX_DEPOSIT) {
    return fail('the deposit is not a number above 0 and at most 10');
  }
  if (typeof value.halfLife !== 'number' || !Number.isFinite(value.halfLife) || value.halfLife <= 0) {
    return fail('the half-life is not a positive number');
  }
  const evidence = value.evidence;
  if (!isObject(evidence) || !sameKeys(evidence, EVIDENCE_KEYS)) return fail('the evidence does not have exactly the expected keys');
  if (typeof evidence.reverted !== 'string' || !SHA.test(evidence.reverted)
    || typeof evidence.revert !== 'string' || !SHA.test(evidence.revert)) {
    return fail('the evidence is not two full 40-character commit shas');
  }
  return {
    ok: true,
    record: {
      v: 1, kind: 'alarm', source: 'revert', path: p, t: value.t, deposit: value.deposit, halfLife: value.halfLife,
      evidence: { reverted: evidence.reverted, revert: evidence.revert },
    },
  };
}

/**
 * @param {string} text
 * @returns {{records: ScentRecord[], gaps: {line:number, reason:string}[]}}
 */
export function parseStore(text) {
  const records = [];
  const gaps = [];
  String(text).split(/\r?\n/).forEach((raw, index) => {
    if (raw.trim() === '') return;
    const line = index + 1;
    if (Buffer.byteLength(raw, 'utf8') > MAX_RECORD_BYTES) {
      gaps.push({ line, reason: `the line is longer than ${MAX_RECORD_BYTES} bytes` });
      return;
    }
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      gaps.push({ line, reason: 'the line is not valid JSON' });
      return;
    }
    const checked = validRecord(value);
    if (checked.ok === true) records.push(checked.record);
    else gaps.push({ line, reason: checked.reason });
  });
  return { records, gaps };
}

/**
 * The strength of one mark at `nowMs`. A clock before the mark clamps to the deposit.
 *
 * A record whose time cannot be read has strength 0.
 *
 * @param {ScentRecord} record
 * @param {number} nowMs
 * @returns {number}
 */
export function strengthOf(record, nowMs) {
  const age = Math.max(0, nowMs - Date.parse(record.t));
  const strength = record.deposit * 0.5 ** (age / record.halfLife);
  return Number.isFinite(strength) ? strength : 0;
}

/**
 * Drop repeated keys first (the first occurrence in store order is kept and
 * decides), then drop marks weaker than REMOVE_BELOW. A faded first record
 * therefore takes its later duplicates with it. Order is kept.
 *
 * @param {ScentRecord[]} records
 * @param {number} nowMs
 * @returns {{kept: ScentRecord[], removed: number}}
 */
export function tidy(records, nowMs) {
  const seen = new Set();
  const kept = [];
  for (const record of records) {
    const key = recordKey(record);
    if (seen.has(key)) continue;
    seen.add(key);
    if (strengthOf(record, nowMs) >= REMOVE_BELOW) kept.push(record);
  }
  return { kept, removed: records.length - kept.length };
}

/**
 * One line, keys in the documented order.
 *
 * @param {ScentRecord} record
 * @returns {string}
 */
export function serialise(record) {
  const line = JSON.stringify({
    v: record.v, kind: record.kind, source: record.source, path: record.path, t: record.t,
    deposit: record.deposit, halfLife: record.halfLife,
    evidence: { reverted: record.evidence.reverted, revert: record.evidence.revert },
  });
  if (Buffer.byteLength(line, 'utf8') > MAX_RECORD_BYTES) {
    throw new ScentError(`a record is longer than ${MAX_RECORD_BYTES} bytes and was not written`);
  }
  return line;
}
