/**
 * The LSP trace's view, as data (`docs/editor-extensions.md` "The LSP
 * trace"): the servers' records as one conversation, filtered; each
 * request with its response or its cancellation; a request's state.
 * Pure: `TraceView.tsx` draws it, `transcript.ts` copies it.
 */

import type { LspTraceEntry } from "../../../ipc/extensionHost";
import type { TraceStream } from "./store";

/** A request with no answer this long is said to have none. */
export const TRACE_ANSWER_MS = 60_000;

/** One line of the view. */
export interface TraceRow {
  /** The stream's key and the line's `seq`: one line of one server. */
  readonly key: string;
  readonly stream: TraceStream;
  readonly entry: LspTraceEntry;
}

/** The view's kinds, as its toggles name them. */
export type TraceKind = "request" | "response" | "notification" | "system";

export function kindOf(entry: LspTraceEntry): TraceKind {
  switch (entry.kind) {
    case "request":
      return "request";
    case "response":
    case "error":
      return "response";
    case "notification":
      return "notification";
    // A malformed message is a message gone wrong: shown with the system's.
    case "malformed":
    case "system":
      return "system";
  }
}

export interface TraceFilter {
  /** The streams shown, by key; `undefined`: every one. */
  readonly streams?: ReadonlySet<string>;
  readonly kinds: ReadonlySet<TraceKind>;
  /** In the method, the summary or a system line, ignoring case. */
  readonly text: string;
  /** In the document's URI, ignoring case. */
  readonly doc: string;
}

export const ALL_KINDS: ReadonlySet<TraceKind> = new Set([
  "request",
  "response",
  "notification",
  "system",
]);

export function rowKey(stream: TraceStream, entry: LspTraceEntry): string {
  return `${stream.key}#${String(entry.seq)}`;
}

/** Every line that passes `filter`, oldest first (by time, then by place). */
export function traceRows(
  streams: readonly TraceStream[],
  filter: TraceFilter,
): TraceRow[] {
  const text = filter.text.trim().toLowerCase();
  const doc = filter.doc.trim().toLowerCase();
  const rows: TraceRow[] = [];
  for (const stream of streams) {
    if (filter.streams !== undefined && !filter.streams.has(stream.key))
      continue;
    for (const entry of stream.entries) {
      if (!filter.kinds.has(kindOf(entry))) continue;
      if (doc !== "" && !(entry.doc ?? "").toLowerCase().includes(doc))
        continue;
      if (
        text !== "" &&
        !`${entry.method ?? ""}\n${entry.summary}\n${entry.text ?? ""}\n${entry.anomaly ?? ""}`
          .toLowerCase()
          .includes(text)
      )
        continue;
      rows.push({ key: rowKey(stream, entry), stream, entry });
    }
  }
  // Each stream is in order already; streams interleave by their hosts' clocks.
  return rows.sort(
    (a, b) =>
      a.entry.at - b.entry.at ||
      (a.stream.key === b.stream.key ? a.entry.seq - b.entry.seq : 0),
  );
}

/** Which lines belong together: a request and its response, a request and its cancellation. */
export interface TracePairs {
  /** A request's response, a response's request, by row key. */
  readonly partner: ReadonlyMap<string, string>;
  /** A request's `$/cancelRequest`, by the request's key. */
  readonly cancelledBy: ReadonlyMap<string, string>;
  /** Each request's key: when its server started again after it (`started:` of DevHub's), the start's time. */
  readonly endedAt: ReadonlyMap<string, number>;
}

export function tracePairs(streams: readonly TraceStream[]): TracePairs {
  const partner = new Map<string, string>();
  const cancelledBy = new Map<string, string>();
  const endedAt = new Map<string, number>();
  for (const stream of streams) {
    const open: string[] = [];
    for (const entry of stream.entries) {
      const key = rowKey(stream, entry);
      if (entry.kind === "request") open.push(key);
      if (entry.answers !== undefined) {
        const request = `${stream.key}#${String(entry.answers)}`;
        partner.set(request, key);
        partner.set(key, request);
      }
      if (entry.cancels !== undefined)
        cancelledBy.set(`${stream.key}#${String(entry.cancels)}`, key);
      // The process started again: what it was asked before is never answered.
      if (entry.source === "devhub" && entry.text?.startsWith("started: ")) {
        for (const one of open)
          if (!partner.has(one) && !endedAt.has(one))
            endedAt.set(one, entry.at);
        open.length = 0;
      }
    }
  }
  return { partner, cancelledBy, endedAt };
}

/** What became of a request. */
export type RequestState =
  | {
      readonly kind: "answered";
      readonly elapsedMs: number;
      readonly failed: boolean;
    }
  | { readonly kind: "cancelled"; readonly elapsedMs?: number }
  | { readonly kind: "pending"; readonly waitedMs: number }
  | { readonly kind: "unanswered"; readonly why: string };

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
    const error = answered.entry.payload as { code?: unknown } | undefined;
    if (answered.entry.kind === "error" && error?.code === CANCELLED)
      return { kind: "cancelled", elapsedMs: answered.entry.elapsedMs ?? 0 };
    return {
      kind: "answered",
      elapsedMs: answered.entry.elapsedMs ?? 0,
      failed: answered.entry.kind === "error",
    };
  }
  if (answer !== undefined)
    // Answered, the answer filtered out of view.
    return { kind: "answered", elapsedMs: NaN, failed: false };
  if (pairs.cancelledBy.has(row.key)) return { kind: "cancelled" };
  if (pairs.endedAt.has(row.key))
    return {
      kind: "unanswered",
      why: "never answered: the server started again",
    };
  const waited = now - row.entry.at;
  if (waited > TRACE_ANSWER_MS)
    return {
      kind: "unanswered",
      why: `no answer in ${String(Math.round(TRACE_ANSWER_MS / 1000))} s`,
    };
  return { kind: "pending", waitedMs: waited };
}

/** The `initialize` answer in a stream, its server's name, version and capabilities. */
export function serverInfoOf(stream: TraceStream): {
  readonly name?: string;
  readonly version?: string;
  readonly capabilities: readonly string[];
} {
  for (let i = stream.entries.length - 1; i >= 0; i--) {
    const entry = stream.entries[i]!;
    if (entry.kind !== "response" || entry.method !== "initialize") continue;
    const result = entry.payload as
      | {
          serverInfo?: { name?: unknown; version?: unknown };
          capabilities?: Record<string, unknown>;
        }
      | undefined;
    const info = result?.serverInfo;
    return {
      ...(typeof info?.name === "string" ? { name: info.name } : {}),
      ...(typeof info?.version === "string" ? { version: info.version } : {}),
      capabilities: Object.entries(result?.capabilities ?? {})
        .filter(([, value]) => value !== false && value !== null)
        .map(([name]) => name.replace(/Provider$/u, ""))
        .sort(),
    };
  }
  return { capabilities: [] };
}
