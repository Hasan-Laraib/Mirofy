// Trace import: an OpenTelemetry (OTLP JSON) or Jaeger JSON export becomes a
// waterfall document.
//
// The same rule as the Mermaid importer: NEVER guess. A trace carries far more
// than a waterfall draws -- attributes, events, span kinds, resource tags --
// and every field this does not map is reported as a Gap naming where it was
// and how many spans carried it, never dropped in silence.
//
// What is mapped, and from where:
//
//   span id      OTLP spanId / Jaeger spanID, prefixed `s-` (ids must start
//                with a letter, and hex ids often do not)
//   parent       OTLP parentSpanId / Jaeger CHILD_OF reference
//   label        OTLP name / Jaeger operationName
//   service      OTLP resource attribute service.name / Jaeger process serviceName
//   start, end   OTLP start/endTimeUnixNano / Jaeger startTime and duration (µs),
//                written in µs from the trace's first start. Nanosecond epochs
//                exceed a double's integer range, so they are subtracted as
//                BigInt before they become numbers.
//   status       OTLP status.code ERROR / Jaeger tag error=true -> "error";
//                OTLP OK -> "ok"; unset stays unset
//   links        OTLP links / Jaeger FOLLOWS_FROM references within the trace
//
// Malformed or unexpected input is reported, not skipped: a field that should
// be a list and is not, a list entry that is not an object, a status code
// OpenTelemetry does not define, a Jaeger reference type other than CHILD_OF
// or FOLLOWS_FROM, a second CHILD_OF, a processID with no process, two spans
// with one id, two ids that would become the same document id, and a
// nanosecond time written as a JSON number past 2^53 (already rounded by the
// JSON parser, so it is refused rather than drawn wrong).
//
// What is NOT guessed: a service's palette kind (a trace does not say whether
// a service is a database), so services are written without one and drawn in
// the neutral role until someone who knows sets it.

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const describe = (value) => (value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : `${typeof value} ${JSON.stringify(value)}`);

/**
 * The object entries of a list, with their original indexes. A value that is
 * not a list, and an entry that is not an object, become Gap notes: nothing
 * under them is read, and the reader says so.
 *
 * @returns {Array<[object, number]>}
 */
function objectsAt(value, pointer, gaps) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    gaps.note(pointer, `expected a list, found ${describe(value)}; nothing under it was read`);
    return [];
  }
  const out = [];
  value.forEach((entry, index) => {
    if (isObject(entry)) out.push([entry, index]);
    else gaps.note(`${pointer}/${index}`, `expected an object, found ${describe(entry)}; it was skipped`);
  });
  return out;
}

/** A span id usable as a document id: letters, digits, `_` and `-` only. */
const spanKey = (raw) => `s-${String(raw).replace(/[^A-Za-z0-9_-]/g, '_')}`;

/** A service id from a service name. */
function serviceKey(name, taken) {
  const base = `svc-${String(name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'unnamed'}`;
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
  return key;
}

function otlpAttribute(attributes, key) {
  const found = (Array.isArray(attributes) ? attributes : []).find((attribute) => attribute?.key === key);
  const value = found?.value;
  if (!value || typeof value !== 'object') return undefined;
  return value.stringValue ?? value.intValue ?? value.boolValue ?? value.doubleValue;
}

/**
 * BigInt from an OTLP nanosecond field (a decimal string or a number), or a
 * reason it cannot be read.
 *
 * @returns {{value: bigint} | {problem: string}}
 */
function nanos(value, field) {
  if (typeof value === 'string' && /^\d+$/.test(value)) return { value: BigInt(value) };
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return { value: BigInt(value) };
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return { problem: `${field} ${value} is a JSON number past 2^53, so the JSON parser has already rounded it `
      + `(to the nearest ${2 ** Math.max(0, Math.floor(Math.log2(value)) - 52)} ns) -- `
      + 'export nanosecond times as strings, as the OTLP JSON encoding specifies' };
  }
  if (value === undefined || value === null) return { problem: `no ${field}` };
  return { problem: `${field} ${JSON.stringify(value)} is not a whole number of nanoseconds` };
}

/**
 * Collects Gap notes, one per unmapped field, with how many spans carried it
 * and the first place it was seen.
 */
function gapCollector() {
  const byField = new Map();
  return {
    field(field, path, noun = 'span') {
      const entry = byField.get(field) ?? { path, count: 0, noun };
      entry.count += 1;
      byField.set(field, entry);
    },
    note(path, text) {
      byField.set(`note:${byField.size}`, { path, text });
    },
    list() {
      return [...byField.entries()].map(([field, entry]) => (entry.text
        ? { path: entry.path, text: entry.text }
        : { path: entry.path, text: `${field} on ${entry.count} ${entry.noun}(s) is not carried: a waterfall has no field for it` }));
    },
  };
}

// The fields each format's span carries that ARE mapped above; anything else
// on a span is a Gap. A list of what is read, not of what is skipped, so a
// field a future exporter adds is reported rather than silently ignored.
/** Past this many characters a label may not fit the default label column. */
const LONG_LABEL = 60;

const OTLP_READ = new Set(['traceId', 'spanId', 'parentSpanId', 'name', 'startTimeUnixNano', 'endTimeUnixNano', 'status', 'links']);
const JAEGER_READ = new Set(['traceID', 'spanID', 'operationName', 'references', 'startTime', 'duration', 'processID', 'tags']);

// OpenTelemetry status codes: 0 unset, 1 ok, 2 error, in either encoding.
/** @type {Map<unknown, string | undefined>} */
const OTLP_STATUS = new Map(/** @type {Array<[unknown, string | undefined]>} */ ([
  [0, undefined], ['STATUS_CODE_UNSET', undefined],
  [1, 'ok'], ['STATUS_CODE_OK', 'ok'],
  [2, 'error'], ['STATUS_CODE_ERROR', 'error'],
]));

function otlpStatus(status, pointer, gaps) {
  if (status === undefined || status === null) return undefined;
  if (!isObject(status)) {
    gaps.note(`${pointer}/status`, `status is ${describe(status)}, not an object with a code; the span's status was left unset`);
    return undefined;
  }
  for (const key of Object.keys(status)) {
    if (key !== 'code' && key !== 'message') gaps.field(`status.${key}`, `${pointer}/status/${key}`);
  }
  if (status.message) gaps.field('status.message', `${pointer}/status/message`);
  if (status.code === undefined) return undefined;
  if (!OTLP_STATUS.has(status.code)) {
    gaps.note(`${pointer}/status/code`, `status code ${JSON.stringify(status.code)} is not one OpenTelemetry defines `
      + '(0/STATUS_CODE_UNSET, 1/STATUS_CODE_OK, 2/STATUS_CODE_ERROR); the span\'s status was left unset');
    return undefined;
  }
  return OTLP_STATUS.get(status.code);
}

function fromOtlp(input, gaps) {
  const raw = [];
  for (const [resource, resourceIndex] of objectsAt(input.resourceSpans, '/resourceSpans', gaps)) {
    const attributesPointer = `/resourceSpans/${resourceIndex}/resource/attributes`;
    const attributes = objectsAt(resource.resource?.attributes, attributesPointer, gaps).map(([attribute]) => attribute);
    const service = otlpAttribute(attributes, 'service.name');
    if (attributes.some((attribute) => attribute.key !== 'service.name')) gaps.field('resource attributes', attributesPointer, 'resource');
    const scopeField = resource.scopeSpans !== undefined ? 'scopeSpans' : 'instrumentationLibrarySpans';
    for (const [scope, scopeIndex] of objectsAt(resource[scopeField], `/resourceSpans/${resourceIndex}/${scopeField}`, gaps)) {
      for (const [span, spanIndex] of objectsAt(scope.spans, `/resourceSpans/${resourceIndex}/${scopeField}/${scopeIndex}/spans`, gaps)) {
        const pointer = `/resourceSpans/${resourceIndex}/${scopeField}/${scopeIndex}/spans/${spanIndex}`;
        for (const key of Object.keys(span)) {
          if (OTLP_READ.has(key)) continue;
          const value = span[key];
          // Empty containers and zero counters carry nothing to lose.
          if (value === 0 || value === '' || value === null || (Array.isArray(value) && value.length === 0)) continue;
          gaps.field(key, `${pointer}/${key}`);
        }
        const start = nanos(span.startTimeUnixNano, 'startTimeUnixNano');
        const end = nanos(span.endTimeUnixNano, 'endTimeUnixNano');
        raw.push({
          pointer,
          traceId: span.traceId,
          id: span.spanId,
          parent: span.parentSpanId || undefined,
          name: span.name,
          service,
          start: 'value' in start ? start.value : null,
          end: 'value' in end ? end.value : null,
          timeProblem: ['problem' in start ? start.problem : null, 'problem' in end ? end.problem : null].filter(Boolean).join('; ') || undefined,
          status: otlpStatus(span.status, pointer, gaps),
          links: objectsAt(span.links, `${pointer}/links`, gaps).map(([link]) => ({ traceId: link.traceId, id: link.spanId })),
        });
      }
    }
  }
  // OTLP times are nanoseconds; the document is written in microseconds.
  return { raw, perMicro: 1000n };
}

// The values Jaeger's OpenTelemetry bridge writes for otel.status_code, and
// the error tag's values. Anything else is reported, not interpreted.
/** @type {Map<unknown, string | undefined>} */
const JAEGER_OTEL_STATUS = new Map(/** @type {Array<[unknown, string | undefined]>} */ ([['OK', 'ok'], ['ERROR', 'error'], ['UNSET', undefined]]));
/** @type {Map<unknown, boolean>} */
const JAEGER_ERROR_TAG = new Map(/** @type {Array<[unknown, boolean]>} */ ([[true, true], ['true', true], [false, false], ['false', false]]));

function fromJaeger(input, gaps) {
  const traces = objectsAt(input.data, '/data', gaps);
  if (traces.length > 1) {
    gaps.note('/data', `${traces.length} traces in the file; only the first (${traces[0][0].traceID ?? 'unnamed'}) was imported`);
  }
  const [trace, traceIndex] = traces[0] ?? [{}, 0];
  const base = `/data/${traceIndex}`;
  let processes = {};
  if (trace.processes !== undefined && trace.processes !== null) {
    if (isObject(trace.processes)) processes = trace.processes;
    else gaps.note(`${base}/processes`, `processes is ${describe(trace.processes)}, not an object; no span has a service`);
  }
  const raw = objectsAt(trace.spans, `${base}/spans`, gaps).map(([span, spanIndex]) => {
    const pointer = `${base}/spans/${spanIndex}`;
    for (const key of Object.keys(span)) {
      if (JAEGER_READ.has(key)) continue;
      const value = span[key];
      if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
      gaps.field(key, `${pointer}/${key}`);
    }

    const tags = objectsAt(span.tags, `${pointer}/tags`, gaps).map(([tag]) => tag);
    let status;
    const errorTag = tags.find((tag) => tag.key === 'error');
    if (errorTag) {
      if (!JAEGER_ERROR_TAG.has(errorTag.value)) {
        gaps.note(`${pointer}/tags`, `error tag ${JSON.stringify(errorTag.value)} is neither true nor false; it was not read as a status`);
      } else if (JAEGER_ERROR_TAG.get(errorTag.value)) status = 'error';
    }
    const otelStatus = tags.find((tag) => tag.key === 'otel.status_code');
    if (otelStatus) {
      if (!JAEGER_OTEL_STATUS.has(otelStatus.value)) {
        gaps.note(`${pointer}/tags`, `otel.status_code ${JSON.stringify(otelStatus.value)} is not OK, ERROR or UNSET; it was not read as a status`);
      } else {
        const mapped = JAEGER_OTEL_STATUS.get(otelStatus.value);
        if (mapped === 'error') status = 'error';
        else if (mapped === 'ok' && status === 'error') {
          gaps.note(`${pointer}/tags`, 'the error tag says error and otel.status_code says OK; the span was imported as an error');
        } else if (mapped === 'ok') status = 'ok';
      }
    }
    if (tags.some((tag) => tag.key !== 'error' && tag.key !== 'otel.status_code')) gaps.field('tags', `${pointer}/tags`);

    const references = objectsAt(span.references, `${pointer}/references`, gaps);
    const childOf = references.filter(([reference]) => reference.refType === 'CHILD_OF');
    if (childOf.length > 1) {
      gaps.note(`${pointer}/references`, `span ${span.spanID} has ${childOf.length} CHILD_OF references; the first (${childOf[0][0].spanID}) `
        + 'is its parent, and a waterfall has one parent per span, so the others are not carried');
    }
    for (const [reference, referenceIndex] of references) {
      if (reference.refType !== 'CHILD_OF' && reference.refType !== 'FOLLOWS_FROM') {
        gaps.note(`${pointer}/references/${referenceIndex}`, `reference type ${JSON.stringify(reference.refType)} is neither CHILD_OF nor FOLLOWS_FROM; it was not carried`);
      }
    }

    let service;
    if (span.processID !== undefined) {
      if (Object.hasOwn(processes, span.processID) && isObject(processes[span.processID])) service = processes[span.processID].serviceName;
      else gaps.note(`${pointer}/processID`, `processID ${JSON.stringify(span.processID)} is not in the trace's processes; the span has no service`);
    }

    const start = Number.isSafeInteger(span.startTime) ? BigInt(span.startTime) : null;
    const duration = Number.isSafeInteger(span.duration) ? BigInt(span.duration) : null;
    return {
      pointer,
      traceId: span.traceID,
      id: span.spanID,
      parent: childOf[0]?.[0].spanID,
      name: span.operationName,
      service,
      start,
      end: start !== null && duration !== null ? start + duration : null,
      timeProblem: start === null || duration === null ? 'startTime and duration must be whole microseconds' : undefined,
      status,
      links: references.filter(([reference]) => reference.refType === 'FOLLOWS_FROM')
        .map(([reference]) => ({ traceId: reference.traceID, id: reference.spanID })),
    };
  });
  if (Object.values(processes).some((process) => Array.isArray(process?.tags) && process.tags.length > 0)) {
    gaps.field('process tags', `${base}/processes`, 'trace');
  }
  // Jaeger times are already microseconds.
  return { raw, perMicro: 1n };
}

/**
 * Read a trace export into a waterfall document.
 *
 * @param {string|object} input  the JSON text, or the parsed object
 * @returns {{document: object, diagramType: 'waterfall', gaps: Array<{path: string, text: string}>}}
 */
export function importTrace(input) {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  const gaps = gapCollector();
  let read;
  if (Array.isArray(parsed?.resourceSpans)) read = fromOtlp(parsed, gaps);
  else if (Array.isArray(parsed?.data)) read = fromJaeger(parsed, gaps);
  else {
    throw new Error('import trace: not an OpenTelemetry (resourceSpans) or Jaeger (data[].spans) JSON export');
  }

  const usable = [];
  const firstSeen = new Map();
  for (const span of read.raw) {
    if (span.id === undefined || span.id === null || span.id === '') {
      gaps.note(span.pointer, 'span without an id was not imported');
      continue;
    }
    if (span.start === null || span.end === null) {
      gaps.note(span.pointer, `span ${span.id} was not imported: ${span.timeProblem ?? 'it has no start or end'}`);
      continue;
    }
    if (firstSeen.has(String(span.id))) {
      gaps.note(span.pointer, `span id ${span.id} appears again (first at ${firstSeen.get(String(span.id))}); a waterfall needs one span per id, `
        + 'so this copy was not imported');
      continue;
    }
    firstSeen.set(String(span.id), span.pointer);
    usable.push(span);
  }
  if (usable.length === 0) throw new Error('import trace: the export holds no span with an id, a start and an end');

  const traceIds = new Set(usable.map((span) => span.traceId).filter(Boolean));
  if (traceIds.size > 1) {
    gaps.note('/', `${traceIds.size} trace ids appear among the spans; they are drawn as one waterfall`);
  }

  /** @type {bigint} */
  const origin = usable.reduce((min, span) => (span.start < min ? span.start : min), usable[0].start);
  // Microseconds from the trace start. Divided in BigInt for the whole part
  // and in Number only for the sub-microsecond remainder, so no precision is
  // lost to the 2^53 ceiling on the way.
  const micros = (/** @type {bigint} */ value) => {
    const offset = value - origin;
    return Number(offset / read.perMicro) + Number(offset % read.perMicro) / Number(read.perMicro);
  };

  // Document ids allow letters, digits, `_` and `-`, so `a.b` and `a_b` would
  // both become `s-a_b`. The second gets a numbered suffix, and the note
  // says which, so a reader matching ids back to the trace is not misled.
  const ids = new Map();
  const keysTaken = new Map();
  for (const span of usable) {
    const base = spanKey(span.id);
    let key = base;
    for (let n = 2; keysTaken.has(key); n += 1) key = `${base}-${n}`;
    if (key !== base) {
      gaps.note(span.pointer, `span ids ${keysTaken.get(base)} and ${span.id} both become ${base} as document ids; `
        + `${span.id} is written as ${key}`);
    }
    keysTaken.set(key, String(span.id));
    ids.set(String(span.id), key);
  }
  const services = new Map();
  const taken = new Set();
  for (const span of usable) {
    if (span.service === undefined || services.has(span.service)) continue;
    const key = serviceKey(span.service, taken);
    taken.add(key);
    services.set(span.service, key);
  }

  const spans = usable.map((span) => {
    const out = {
      id: ids.get(String(span.id)),
      label: String(span.name ?? span.id),
      start: micros(span.start),
      end: micros(span.end),
    };
    if (span.parent !== undefined && span.parent !== '') {
      if (ids.has(String(span.parent))) out.parent = ids.get(String(span.parent));
      else gaps.note(`${span.pointer}`, `span ${span.id} names parent ${span.parent}, which is not in the export; it is drawn as a root`);
    }
    if (span.service !== undefined) out.service = services.get(span.service);
    if (span.status) out.status = span.status;
    return out;
  });

  // A child that starts before its parent is refused by the waterfall. In a
  // real trace it is nearly always clock skew between two hosts; the times are
  // the export's own and are not shifted to hide it.
  const byId = new Map(spans.map((span) => [span.id, span]));
  for (const [index, span] of spans.entries()) {
    if (span.end < span.start) {
      gaps.note(usable[index].pointer, `span ${usable[index].id} ends ${span.start - span.end} µs before it starts; `
        + 'the times are the export\'s own, and the waterfall refuses this span until they are corrected');
    }
    // The renderer shrinks a label down to 8px and refuses one that still
    // does not fit; a long operation name is the usual cause.
    if (span.label.length > LONG_LABEL) {
      gaps.note(usable[index].pointer, `span ${usable[index].id}'s label is ${span.label.length} characters; past about ${LONG_LABEL} `
        + 'it may not fit the label column -- shorten spans[].label or widen meta.viewBox[0]');
    }
  }
  for (const span of spans) {
    const parent = span.parent ? byId.get(span.parent) : undefined;
    if (parent && span.start < parent.start) {
      gaps.note(`/spans/${spans.indexOf(span)}`, `span ${span.id} starts ${parent.start - span.start} µs before its parent ${parent.id}, `
        + 'probably clock skew between hosts; the waterfall refuses this until the times are corrected');
    }
  }

  const links = [];
  for (const span of usable) {
    for (const link of span.links) {
      if (!ids.has(String(link.id))) {
        gaps.note(span.pointer, `span ${span.id} links to span ${link.id}, which is not in the export`);
        continue;
      }
      links.push({ from: ids.get(String(link.id)), to: ids.get(String(span.id)) });
    }
  }

  const root = spans.find((span) => span.parent === undefined) ?? spans[0];
  const traceId = [...traceIds][0];
  const document = {
    schema_version: 1,
    diagram_type: 'waterfall',
    meta: { title: traceId ? `${root.label} (trace ${String(traceId).slice(0, 8)})` : root.label },
    unit: 'us',
    ...(services.size ? { services: [...services.entries()].map(([name, id]) => ({ id, label: String(name) })) } : {}),
    spans,
    ...(links.length ? { links } : {}),
  };
  if (services.size) {
    gaps.note('/services', 'a trace does not say what kind of thing each service is; services are drawn in the neutral role until services[].kind is set');
  }
  return { document, diagramType: 'waterfall', gaps: gaps.list() };
}
