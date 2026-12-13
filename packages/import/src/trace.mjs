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
// What is NOT guessed: a service's palette kind (a trace does not say whether
// a service is a database), so services are written without one and drawn in
// the neutral role until someone who knows sets it.

const asArray = (value) => (Array.isArray(value) ? value : []);

/** A span id usable as a document id. */
const spanKey = (raw) => `s-${String(raw).replace(/[^A-Za-z0-9_-]/g, '_')}`;

/** A service id from a service name. */
function serviceKey(name, taken) {
  const base = `svc-${String(name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'unnamed'}`;
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
  return key;
}

function otlpAttribute(attributes, key) {
  const found = asArray(attributes).find((attribute) => attribute?.key === key);
  const value = found?.value;
  if (!value || typeof value !== 'object') return undefined;
  return value.stringValue ?? value.intValue ?? value.boolValue ?? value.doubleValue;
}

/** BigInt from an OTLP nanosecond field (a decimal string or a number). */
function nanos(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return null;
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
const OTLP_READ = new Set(['traceId', 'spanId', 'parentSpanId', 'name', 'startTimeUnixNano', 'endTimeUnixNano', 'status', 'links']);
const JAEGER_READ = new Set(['traceID', 'spanID', 'operationName', 'references', 'startTime', 'duration', 'processID', 'tags']);

function fromOtlp(input, gaps) {
  const raw = [];
  const resources = asArray(input.resourceSpans);
  resources.forEach((resource, resourceIndex) => {
    const service = otlpAttribute(resource?.resource?.attributes, 'service.name');
    const otherResource = asArray(resource?.resource?.attributes).filter((attribute) => attribute?.key !== 'service.name');
    if (otherResource.length) gaps.field('resource attributes', `/resourceSpans/${resourceIndex}/resource/attributes`, 'resource');
    const scopes = asArray(resource?.scopeSpans ?? resource?.instrumentationLibrarySpans);
    scopes.forEach((scope, scopeIndex) => {
      asArray(scope?.spans).forEach((span, spanIndex) => {
        const pointer = `/resourceSpans/${resourceIndex}/scopeSpans/${scopeIndex}/spans/${spanIndex}`;
        for (const key of Object.keys(span ?? {})) {
          if (OTLP_READ.has(key)) continue;
          const value = span[key];
          // Empty containers and zero counters carry nothing to lose.
          if (value === 0 || value === '' || (Array.isArray(value) && value.length === 0)) continue;
          gaps.field(key, `${pointer}/${key}`);
        }
        const code = span?.status?.code;
        const status = code === 2 || code === 'STATUS_CODE_ERROR' ? 'error'
          : code === 1 || code === 'STATUS_CODE_OK' ? 'ok' : undefined;
        if (span?.status?.message) gaps.field('status.message', `${pointer}/status/message`);
        raw.push({
          pointer,
          traceId: span?.traceId,
          id: span?.spanId,
          parent: span?.parentSpanId || undefined,
          name: span?.name,
          service,
          start: nanos(span?.startTimeUnixNano),
          end: nanos(span?.endTimeUnixNano),
          status,
          links: asArray(span?.links).map((link) => ({ traceId: link?.traceId, id: link?.spanId })),
        });
      });
    });
  });
  // OTLP times are nanoseconds; the document is written in microseconds.
  return { raw, perMicro: 1000n };
}

function fromJaeger(input, gaps) {
  const traces = asArray(input.data);
  if (traces.length > 1) {
    gaps.note('/data', `${traces.length} traces in the file; only the first (${traces[0]?.traceID ?? 'unnamed'}) was imported`);
  }
  const trace = traces[0] ?? {};
  const processes = trace.processes ?? {};
  const raw = asArray(trace.spans).map((span, spanIndex) => {
    const pointer = `/data/0/spans/${spanIndex}`;
    for (const key of Object.keys(span ?? {})) {
      if (JAEGER_READ.has(key)) continue;
      const value = span[key];
      if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
      gaps.field(key, `${pointer}/${key}`);
    }
    const tags = asArray(span?.tags);
    const errorTag = tags.find((tag) => tag?.key === 'error');
    const otelStatus = tags.find((tag) => tag?.key === 'otel.status_code');
    const error = errorTag?.value === true || errorTag?.value === 'true' || otelStatus?.value === 'ERROR';
    const ok = !error && otelStatus?.value === 'OK';
    if (tags.some((tag) => tag?.key !== 'error' && tag?.key !== 'otel.status_code')) gaps.field('tags', `${pointer}/tags`);
    const references = asArray(span?.references);
    const childOf = references.find((reference) => reference?.refType === 'CHILD_OF');
    const start = Number.isSafeInteger(span?.startTime) ? BigInt(span.startTime) : null;
    const duration = Number.isSafeInteger(span?.duration) ? BigInt(span.duration) : null;
    return {
      pointer,
      traceId: span?.traceID,
      id: span?.spanID,
      parent: childOf?.spanID,
      name: span?.operationName,
      service: processes[span?.processID]?.serviceName,
      start,
      end: start !== null && duration !== null ? start + duration : null,
      status: error ? 'error' : ok ? 'ok' : undefined,
      links: references.filter((reference) => reference?.refType === 'FOLLOWS_FROM')
        .map((reference) => ({ traceId: reference?.traceID, id: reference?.spanID })),
    };
  });
  if (Object.values(processes).some((process) => asArray(process?.tags).length > 0)) {
    gaps.field('process tags', '/data/0/processes', 'trace');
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
  for (const span of read.raw) {
    if (span.id === undefined || span.id === null || span.id === '' || span.start === null || span.end === null) {
      gaps.note(span.pointer, 'span without an id, a start or an end was not imported');
      continue;
    }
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

  const ids = new Map(usable.map((span) => [String(span.id), spanKey(span.id)]));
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
