/**
 * OTLP/HTTP JSON for traces (opentelemetry-proto's JSON mapping): span records into one ExportTraceServiceRequest.
 * No dependencies and no runtime APIs, so the Worker today and Node on the VPS later send the same bytes.
 */
export type AttrValue = string | number | boolean | readonly string[];

export interface SpanRecord {
  /** 32 hex characters. */
  traceId: string;
  /** 16 hex characters. */
  spanId: string;
  parentSpanId?: string;
  name: string;
  /** Milliseconds since the epoch. */
  start: number;
  end: number;
  attributes: Record<string, AttrValue | undefined>;
  /** Sets the span status to ERROR with this message. */
  error?: string;
}

const nanos = (ms: number) => (BigInt(Math.max(0, Math.round(ms))) * 1_000_000n).toString();

function anyValue(value: AttrValue): Record<string, unknown> {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  return { arrayValue: { values: value.map(item => ({ stringValue: item })) } };
}

export function otlpAttributes(record: Record<string, AttrValue | undefined>): { key: string; value: Record<string, unknown> }[] {
  return Object.entries(record)
    .filter((entry): entry is [string, AttrValue] => entry[1] !== undefined && !(Array.isArray(entry[1]) && entry[1].length === 0))
    .map(([key, value]) => ({ key, value: anyValue(value) }));
}

export function otlpTraces(resource: Record<string, AttrValue | undefined>, spans: readonly SpanRecord[], scope = { name: "qqbot", version: "1" }) {
  return {
    resourceSpans: [{
      resource: { attributes: otlpAttributes(resource) },
      scopeSpans: [{
        scope,
        spans: spans.map(span => ({
          traceId: span.traceId,
          spanId: span.spanId,
          ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
          name: span.name,
          // SPAN_KIND_INTERNAL
          kind: 1,
          startTimeUnixNano: nanos(span.start),
          endTimeUnixNano: nanos(Math.max(span.end, span.start)),
          attributes: otlpAttributes(span.attributes),
          // STATUS_CODE_ERROR / STATUS_CODE_UNSET
          status: span.error !== undefined ? { code: 2, message: span.error } : { code: 0 },
        })),
      }],
    }],
  };
}

export interface LogRecord {
  /** Milliseconds since the epoch: when the thing happened (a group message's arrival). */
  time: number;
  body: string;
  attributes: Record<string, AttrValue | undefined>;
  /** Optional link to a trace (32 hex characters). */
  traceId?: string;
}

/** OTLP/HTTP JSON for logs: the group message archive. */
export function otlpLogs(resource: Record<string, AttrValue | undefined>, records: readonly LogRecord[], scope = { name: "qqbot.archive", version: "1" }) {
  return {
    resourceLogs: [{
      resource: { attributes: otlpAttributes(resource) },
      scopeLogs: [{
        scope,
        logRecords: records.map(record => ({
          timeUnixNano: nanos(record.time),
          observedTimeUnixNano: nanos(Date.now()),
          // SEVERITY_NUMBER_INFO
          severityNumber: 9,
          severityText: "INFO",
          body: { stringValue: record.body },
          attributes: otlpAttributes(record.attributes),
          ...(record.traceId ? { traceId: record.traceId } : {}),
        })),
      }],
    }],
  };
}
