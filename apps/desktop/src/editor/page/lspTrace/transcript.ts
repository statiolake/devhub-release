/**
 * The LSP trace copied for an assistant (`docs/editor-extensions.md` "The
 * LSP trace"): a compact, stable, line-oriented transcript, and the raw
 * JSON Lines. Both are made from the record as it is, already redacted by
 * the host, so a copy holds no secret the view does not.
 *
 * The transcript: a header per server (its name and version as its
 * `initialize` answered, its capabilities, root, host, DevHub's and
 * Electron's versions), then one line per message, oldest first:
 *
 * ```
 * +1.204 → textDocument/completion #7 main.go:5:3
 * +1.246 ← textDocument/completion #7 42ms 42 items, incomplete
 * +2.010 ! stderr: panic: runtime error
 * ```
 *
 * `→` is DevHub to the server, `←` the server to DevHub, `·` what DevHub
 * did, `!` stderr and anomalies; the time is seconds since the first line;
 * `#7` the JSON-RPC id. A message expanded in the view (or chosen to be
 * copied whole) is followed by its payload, indented, as JSON.
 */

import type { LspTraceEntry } from "../../../ipc/extensionHost";
import { requestState, serverInfoOf, tracePairs, type TraceRow } from "./model";
import type { TraceStream } from "./store";

export interface TranscriptVersions {
  readonly devhub?: string;
  readonly electron?: string;
}

/** DevHub's and Electron's versions, as the page's user agent says them. */
export function versionsOf(userAgent: string): TranscriptVersions {
  // Electron puts the app's own `name/version` just before Chrome's.
  const devhub = /(?:^|\s)\S+?\/([^\s/]+) Chrome\//u.exec(userAgent)?.[1];
  const electron = /\bElectron\/(\S+)/u.exec(userAgent)?.[1];
  return {
    ...(devhub === undefined ? {} : { devhub }),
    ...(electron === undefined ? {} : { electron }),
  };
}

function seconds(ms: number): string {
  return `+${(ms / 1000).toFixed(3)}`;
}

function idOf(entry: LspTraceEntry): string {
  return entry.id === undefined ? "" : ` #${String(entry.id)}`;
}

/** One message's line, after its time: `→ method #id 42ms summary`. */
export function lineOf(
  row: TraceRow,
  rows: ReadonlyMap<string, TraceRow>,
  now: number,
  pairs: ReturnType<typeof tracePairs>,
): string {
  const entry = row.entry;
  if (entry.kind === "system") {
    const mark = entry.source === "devhub" ? "·" : "!";
    return `${mark} ${entry.source ?? "system"}: ${entry.text ?? ""}`;
  }
  const arrow = entry.dir === "out" ? "→" : "←";
  const bits: string[] = [arrow];
  if (entry.kind === "error") bits.push("error");
  if (entry.kind === "malformed") bits.push("malformed");
  bits.push(`${entry.method ?? "?"}${idOf(entry)}`);
  if (entry.elapsedMs !== undefined) bits.push(`${String(entry.elapsedMs)}ms`);
  if (entry.summary !== "") bits.push(entry.summary);
  if (entry.cancels !== undefined) bits.push("(cancels it)");
  if (entry.kind === "request") {
    const state = requestState(row, rows, pairs, now);
    if (state.kind === "pending") bits.push("(pending)");
    if (state.kind === "unanswered") bits.push(`(${state.why})`);
    if (state.kind === "cancelled" && state.elapsedMs === undefined)
      bits.push("(cancelled)");
  }
  if (entry.cut === true)
    bits.push(`[cut, ${String(entry.size ?? "?")} chars in all]`);
  if (entry.anomaly !== undefined) bits.push(`!! ${entry.anomaly}`);
  return bits.join(" ");
}

function headerOf(stream: TraceStream, versions: TranscriptVersions): string[] {
  const info = serverInfoOf(stream);
  return [
    `# server: ${stream.server}${info.name === undefined ? "" : ` (${info.name}${info.version === undefined ? "" : ` ${info.version}`})`}`,
    `# root: ${stream.root}`,
    `# host: ${stream.host}`,
    `# capabilities: ${info.capabilities.length === 0 ? "(no initialize answer in the record)" : info.capabilities.join(", ")}`,
    `# DevHub ${versions.devhub ?? "?"}, Electron ${versions.electron ?? "?"}`,
  ];
}

/**
 * The transcript of `rows` (as the view shows them), the payloads of
 * `whole` written out. `streams` are every record, for the pairs.
 */
export function transcript(
  rows: readonly TraceRow[],
  streams: readonly TraceStream[],
  whole: ReadonlySet<string>,
  versions: TranscriptVersions,
  now: number,
): string {
  const lines = ["# DevHub LSP trace"];
  const shown = [
    ...new Map(rows.map((row) => [row.stream.key, row.stream])).values(),
  ];
  for (const stream of shown) lines.push(...headerOf(stream, versions));
  lines.push(
    "# → DevHub to the server, ← the server to DevHub, · DevHub, ! stderr or an anomaly; time in seconds since the first line; secrets are ‹redacted›",
  );
  if (rows.length === 0) {
    lines.push("(no messages)");
    return `${lines.join("\n")}\n`;
  }
  const pairs = tracePairs(streams);
  const byKey = new Map<string, TraceRow>();
  for (const stream of streams)
    for (const entry of stream.entries) {
      const key = `${stream.key}#${String(entry.seq)}`;
      byKey.set(key, { key, stream, entry });
    }
  const start = rows[0]!.entry.at;
  const named = shown.length > 1;
  for (const row of rows) {
    const who = named ? ` [${row.stream.server}]` : "";
    lines.push(
      `${seconds(row.entry.at - start)}${who} ${lineOf(row, byKey, now, pairs)}`,
    );
    if (whole.has(row.key) && row.entry.payload !== undefined)
      for (const line of JSON.stringify(row.entry.payload, null, 2).split("\n"))
        lines.push(`    ${line}`);
  }
  return `${lines.join("\n")}\n`;
}

/** The raw record of `rows`, one JSON object per line, each with its server, root and host. */
export function jsonLines(rows: readonly TraceRow[]): string {
  return rows
    .map((row) =>
      JSON.stringify({
        server: row.stream.server,
        root: row.stream.root,
        host: row.stream.host,
        ...row.entry,
      }),
    )
    .map((line) => `${line}\n`)
    .join("");
}
