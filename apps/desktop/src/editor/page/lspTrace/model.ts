/**
 * The LSP trace's view as data (`docs/language-servers.md` "The LSP trace").
 * Pure: `TraceView.tsx` draws it, `transcript.ts` copies it.
 */

import type { LspTraceEntry } from "../../../ipc/extensionHost";
import { hasTypedWords } from "../../../model/listFilter";
import type { TraceStream } from "./store";

/** A request unanswered this long is said to have no answer. */
export const TRACE_ANSWER_MS = 60_000;

export interface TraceRow {
  /** One line of one server: the stream's key and the line's `seq`. */
  readonly key: string;
  readonly stream: TraceStream;
  readonly entry: LspTraceEntry;
}

export type TraceKind = (typeof KINDS)[number];

const KINDS = ["request", "response", "notification", "system"] as const;

export function kindOf(entry: LspTraceEntry): TraceKind {
  switch (entry.kind) {
    case "request":
      return "request";
    case "response":
    case "error":
      return "response";
    case "notification":
      return "notification";
    // A message gone wrong is shown with the system's lines.
    case "malformed":
    case "system":
      return "system";
  }
}

export interface TraceFilter {
  /** By key; `undefined`: every one. */
  readonly streams?: ReadonlySet<string>;
  readonly kinds: ReadonlySet<TraceKind>;
  readonly text: string;
  readonly doc: string;
}

export const ALL_KINDS: ReadonlySet<TraceKind> = new Set(KINDS);

export function rowKey(stream: TraceStream, seq: number): string {
  return `${stream.key}#${String(seq)}`;
}

export function rowsByKey(
  streams: readonly TraceStream[],
): ReadonlyMap<string, TraceRow> {
  return new Map(
    streams.flatMap((stream) =>
      stream.entries.map((entry) => {
        const key = rowKey(stream, entry.seq);
        return [key, { key, stream, entry }] as const;
      }),
    ),
  );
}

export function traceRows(
  streams: readonly TraceStream[],
  filter: TraceFilter,
): TraceRow[] {
  const byText = filter.text.trim() !== "";
  const byDoc = filter.doc.trim() !== "";
  const rows: TraceRow[] = [];
  for (const stream of streams) {
    if (filter.streams !== undefined && !filter.streams.has(stream.key))
      continue;
    for (const entry of stream.entries) {
      if (!filter.kinds.has(kindOf(entry))) continue;
      if (byDoc && !hasTypedWords(filter.doc, entry.doc)) continue;
      if (
        byText &&
        !hasTypedWords(
          filter.text,
          entry.method,
          entry.summary,
          entry.text,
          entry.anomaly,
        )
      )
        continue;
      rows.push({ key: rowKey(stream, entry.seq), stream, entry });
    }
  }
  // Each stream is in order already; streams interleave by their hosts' clocks.
  return rows.sort(
    (a, b) =>
      a.entry.at - b.entry.at ||
      (a.stream.key === b.stream.key ? a.entry.seq - b.entry.seq : 0),
  );
}

export interface TracePairs {
  /** A request's response and a response's request, by row key. */
  readonly partner: ReadonlyMap<string, string>;
  /** A request's `$/cancelRequest`, by the request's key. */
  readonly cancelledBy: ReadonlyMap<string, string>;
  /** By a request's key: when its server started again after it. */
  readonly endedAt: ReadonlyMap<string, number>;
}

export function tracePairs(streams: readonly TraceStream[]): TracePairs {
  const partner = new Map<string, string>();
  const cancelledBy = new Map<string, string>();
  const endedAt = new Map<string, number>();
  for (const stream of streams) {
    const open: string[] = [];
    for (const entry of stream.entries) {
      const key = rowKey(stream, entry.seq);
      if (entry.kind === "request") open.push(key);
      if (entry.answers !== undefined) {
        const request = rowKey(stream, entry.answers);
        partner.set(request, key);
        partner.set(key, request);
      }
      if (entry.cancels !== undefined)
        cancelledBy.set(rowKey(stream, entry.cancels), key);
      // What the process before was asked is never answered.
      if (entry.started === true) {
        for (const one of open)
          if (!partner.has(one) && !endedAt.has(one))
            endedAt.set(one, entry.at);
        open.length = 0;
      }
    }
  }
  return { partner, cancelledBy, endedAt };
}

export type RequestState =
  | {
      readonly kind: "answered";
      readonly elapsedMs: number;
      readonly failed: boolean;
    }
  | { readonly kind: "cancelled"; readonly elapsedMs?: number }
  | { readonly kind: "pending"; readonly waitedMs: number }
  | {
      readonly kind: "unanswered";
      /** `silent`: nothing in `TRACE_ANSWER_MS`. */
      readonly why: "restarted" | "silent";
    };

const CANCELLED = -32800;

export function requestState(
  row: TraceRow,
  rows: ReadonlyMap<string, TraceRow>,
  pairs: TracePairs,
  now: number,
): RequestState {
  const answer = pairs.partner.get(row.key);
  const answered = answer === undefined ? undefined : rows.get(answer);
  if (answered !== undefined) {
    const { kind, payload, elapsedMs = 0 } = answered.entry;
    const failed = kind === "error";
    const error = payload as { code?: unknown } | undefined;
    if (failed && error?.code === CANCELLED)
      return { kind: "cancelled", elapsedMs };
    return { kind: "answered", elapsedMs, failed };
  }
  if (answer !== undefined)
    // The answer is known, and its line is gone.
    return { kind: "answered", elapsedMs: NaN, failed: false };
  if (pairs.cancelledBy.has(row.key)) return { kind: "cancelled" };
  if (pairs.endedAt.has(row.key))
    return { kind: "unanswered", why: "restarted" };
  const waited = now - row.entry.at;
  if (waited > TRACE_ANSWER_MS) return { kind: "unanswered", why: "silent" };
  return { kind: "pending", waitedMs: waited };
}
