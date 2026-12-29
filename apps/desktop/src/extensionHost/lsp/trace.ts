/**
 * The LSP trace (`docs/language-servers.md`, "The LSP trace"): each
 * server's conversation with DevHub, as its connection saw each message
 * cross the server's pipes (`connection.ts`, the one recording point), and
 * what happened around it: the process's start, exit and restarts, its
 * stderr, DevHub's anomalies about it.
 *
 * - **One record per server** (name, root): a ring of the last
 *   `TRACE_ENTRIES` lines or `TRACE_CHARS` characters, whichever is less,
 *   in the host's memory only. It is never written anywhere; a page reads it
 *   (`lsp/trace/read`) and hears what is added (`lsp/trace/entries`).
 * - **The level.** Messages are recorded while a page wants them (its view
 *   is open, or `editor.lsp_trace`); otherwise a message costs a check or
 *   two. What the server says to the person (`window/logMessage`,
 *   `window/showMessage`, stderr) and what happens to its process are
 *   always kept, as the server's log always was, each at its own time; so
 *   is its last `initialize` in short (`LspTraceInit`, once per start), so
 *   a record from before recording began still says what the server is.
 * - **An anomaly said again** word for word is kept once, at its first
 *   time, counting the times (`repeats`) and the last (`lastAt`): a
 *   notification nothing hears is one finding per (server, method), not a
 *   line per message, and none is dropped.
 * - **Cut.** A string longer than `TRACE_STRING` characters, an array longer
 *   than `TRACE_ITEMS` and whatever is past `TRACE_NODES` values are cut,
 *   saying so in place and the payload's whole size; a method the page asks
 *   for whole (`LspTraceLevel.full`) is cut only past `TRACE_DEPTH` levels.
 * - **Redacted, by one rule** (`redact`, `redactText`): a value under a key
 *   that names a secret, every value of an environment, and a string shaped
 *   as a credential are replaced with `REDACTED` before they are kept, so
 *   no secret reaches the record, the page or a copy.
 * - **Paired.** A response names its request (`answers`, `elapsedMs`), a
 *   `$/cancelRequest` the request it cancels; a response to no request in
 *   the record, and a message that is not JSON-RPC, carry their `anomaly`.
 */

import { withoutQuery } from "../../model/urlText.js";
import { asRecord, isRecord, listIn } from "../../model/record.js";
import { firstSaid, cutTo } from "../../model/cutText.js";
import {
  CodeActionRequest,
  CompletionRequest,
  ConfigurationRequest,
  DidChangeTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DidSaveTextDocumentNotification,
  DocumentFormattingRequest,
  DocumentRangeFormattingRequest,
  DocumentSymbolRequest,
  ErrorCodes,
  ExecuteCommandRequest,
  HoverRequest,
  InitializeRequest,
  LSPErrorCodes,
  LogMessageNotification,
  PublishDiagnosticsNotification,
  RegistrationRequest,
  RenameRequest,
  SemanticTokensDeltaRequest,
  SemanticTokensRangeRequest,
  SemanticTokensRequest,
  ShowMessageNotification,
  ShowMessageRequest,
  SignatureHelpRequest,
  UnregistrationRequest,
  WillRenameFilesRequest,
  WorkspaceSymbolRequest,
} from "vscode-languageserver-protocol/node";
import { failureText } from "../../model/failure.js";
import { setCapped } from "./capped.js";
import { CANCEL_REQUEST, LSP_GONE, PROGRESS } from "./connection.js";
import { messageTypeOf, severityOf } from "./convert.js";
import { serverKey } from "./roots.js";
import { REDACTED, scrubSecrets } from "../../model/secretShapes.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  LSP_TRACE_ENTRIES as TRACE_ENTRIES,
  type LspTraceEntry,
  type LspTraceInit,
  type LspTraceLevel,
  type LspTraceStream,
  type LspDirection,
  type LspTraceSource,
} from "../../ipc/extensionHost.js";
import { fnv1a } from "../../model/fnv1a.js";

export { TRACE_ENTRIES };
/** The most characters (payloads' JSON and texts) one server's record keeps. */
export const TRACE_CHARS = 8 * 1024 * 1024;
/** A longer string is cut to this many characters. */
export const TRACE_STRING = 4_096;
/** A longer array is cut to this many items. */
export const TRACE_ITEMS = 100;
/** Values kept of one payload at most. */
export const TRACE_NODES = 20_000;
/** Values deeper than this in a payload are cut, asked for whole or not: what reads one goes as deep as it does. */
export const TRACE_DEPTH = 200;
/** How often what was recorded goes to the pages that want it. */
export const TRACE_FLUSH_MS = 100;
/** Messages kept whatever the level: what the server says to the person. */
export const ALWAYS_RECORDED: ReadonlySet<string> = new Set([
  LogMessageNotification.method,
  ShowMessageNotification.method,
]);

// ---- redaction -------------------------------------------------------------------

/** A key whose name ends so (lower case, separators dropped) holds a secret. */
const SECRET_KEY_ENDINGS = [
  "token",
  "secret",
  "password",
  "passwd",
  "passphrase",
  "authorization",
  "credential",
  "credentials",
  "cookie",
  "apikey",
  "privatekey",
  "devicecode",
  "usercode",
] as const;

/** LSP's own progress tokens: ids the protocol names, not secrets. */
const PROTOCOL_TOKENS: ReadonlySet<string> = new Set([
  "token",
  "workdonetoken",
  "partialresulttoken",
]);

/** An environment: every value of it is replaced, its names kept. */
const ENVIRONMENT_KEYS: ReadonlySet<string> = new Set(["env", "environment"]);

/** What `key` holds: a secret, an environment, or neither. */
export function keyHolds(key: string): "secret" | "environment" | undefined {
  const name = key.toLowerCase().replace(/[^a-z0-9]/gu, "");
  if (ENVIRONMENT_KEYS.has(name)) return "environment";
  if (PROTOCOL_TOKENS.has(name)) return undefined;
  return SECRET_KEY_ENDINGS.some((ending) => name.endsWith(ending))
    ? "secret"
    : undefined;
}

/**
 * `text` with every credential-shaped part replaced, and every secret
 * `known` by value (the broker's, in the UI host).
 */
export function redactText(
  text: string,
  known?: (text: string) => string,
): string {
  const out = known === undefined ? text : known(text);
  return out.length < 8 ? out : scrubSecrets(out);
}

/**
 * `text` redacted and, past `TRACE_STRING` characters unless `whole`, cut,
 * saying its length. A secret across the cut is redacted whole: what is
 * redacted runs past the cut by a margin.
 */
function keptText(
  text: string,
  whole: boolean,
  known: ((text: string) => string) | undefined,
): { readonly text: string; readonly cut: boolean } {
  if (whole || text.length <= TRACE_STRING)
    return { text: redactText(text, known), cut: false };
  const head = redactText(text.slice(0, TRACE_STRING + 512), known).slice(
    0,
    TRACE_STRING,
  );
  return {
    text: `${head}…[${String(text.length)} characters in all]`,
    cut: true,
  };
}

// ---- keeping a payload -------------------------------------------------------------

interface Keeping {
  /** Keep it whole: cut by its depth alone. */
  readonly whole: boolean;
  /** Secrets known by value. */
  readonly known: ((text: string) => string) | undefined;
  nodes: number;
  cut: boolean;
}

/** The JSON length of `value`, near enough (escapes are not counted). */
export function jsonSize(value: unknown): number {
  let size = 0;
  const waiting: unknown[] = [value];
  while (waiting.length > 0) {
    const one = waiting.pop();
    if (one === null || one === undefined) size += 4;
    else if (typeof one === "string") size += one.length + 2;
    else if (typeof one === "number") size += String(one).length;
    else if (typeof one === "boolean") size += one ? 4 : 5;
    else if (Array.isArray(one)) {
      size += 2 + Math.max(0, one.length - 1);
      for (const item of one) waiting.push(item);
    } else if (typeof one === "object") {
      const items = Object.entries(one).filter(
        ([, item]) => item !== undefined,
      );
      size += 2 + Math.max(0, items.length - 1);
      for (const [key, item] of items) {
        size += key.length + 3;
        waiting.push(item);
      }
    }
  }
  return size;
}

function keep(value: unknown, keeping: Keeping, depth = 0): JsonValue {
  keeping.nodes++;
  if (!keeping.whole && keeping.nodes > TRACE_NODES) {
    keeping.cut = true;
    return `…[cut: more than ${String(TRACE_NODES)} values]`;
  }
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case "string": {
      const kept = keptText(value, keeping.whole, keeping.known);
      if (kept.cut) keeping.cut = true;
      return kept.text;
    }
    case "number":
    case "boolean":
      return value;
    case "object": {
      if (depth >= TRACE_DEPTH) {
        keeping.cut = true;
        return `…[cut: deeper than ${String(TRACE_DEPTH)} levels]`;
      }
      if (Array.isArray(value)) {
        const items = value as readonly unknown[];
        const kept =
          keeping.whole || items.length <= TRACE_ITEMS
            ? items
            : items.slice(0, TRACE_ITEMS);
        const out: JsonValue[] = kept.map((item) =>
          keep(item, keeping, depth + 1),
        );
        if (kept.length < items.length) {
          keeping.cut = true;
          out.push(`…[${String(items.length - kept.length)} more items]`);
        }
        return out;
      }
      const out: { [key: string]: JsonValue } = {};
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        const holds = keyHolds(key);
        if (holds === "secret") out[key] = item === null ? null : REDACTED;
        else if (holds === "environment")
          out[key] = isRecord(item)
            ? Object.fromEntries(Object.keys(item).map((k) => [k, REDACTED]))
            : REDACTED;
        else out[key] = keep(item, keeping, depth + 1);
      }
      return out;
    }
    default:
      return String(value);
  }
}

/** `value` as the record keeps it: redacted, and cut unless `whole`. */
export function redact(
  value: unknown,
  whole = false,
  known?: (text: string) => string,
): { readonly value: JsonValue; readonly cut: boolean } {
  const keeping: Keeping = { whole, known, nodes: 0, cut: false };
  const kept = keep(value, keeping);
  return { value: kept, cut: keeping.cut };
}

// ---- summaries -------------------------------------------------------------------

/** `value` as JSON, for the start of it to be shown: cut as the record is. */
const jsonOf = (value: unknown): string => JSON.stringify(redact(value).value);

/** A URI's last part: `file:///a/b/main.go` → `main.go`. */
function baseOf(uri: unknown): string | undefined {
  if (typeof uri !== "string") return undefined;
  const path = withoutQuery(uri);
  const name = path.slice(path.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(name) || path;
  } catch {
    return name || path;
  }
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

function firstLine(text: string, max = 160): string {
  return cutTo(firstSaid(text), max);
}

/** `main.go:12:5`, of a position request's params. */
function where(params: Record<string, unknown>): string | undefined {
  const doc = asRecord(params["textDocument"]);
  const base = baseOf(doc?.["uri"] ?? params["uri"]);
  const position = asRecord(params["position"]);
  const range = asRecord(params["range"]);
  const at = position ?? asRecord(range?.["start"]);
  if (base === undefined) return undefined;
  if (at === undefined) return base;
  const line = typeof at["line"] === "number" ? at["line"] + 1 : "?";
  const column =
    typeof at["character"] === "number" ? at["character"] + 1 : "?";
  return `${base}:${String(line)}:${String(column)}${range !== undefined && position === undefined ? " (range)" : ""}`;
}

function docText(text: unknown): string {
  return typeof text === "string"
    ? `${String(text.length)} chars, fnv1a ${fnv1a(text)}`
    : "no text";
}

function paramsSummary(method: string, params: unknown): string {
  const p = asRecord(params);
  if (p === undefined)
    return Array.isArray(params)
      ? plural(params.length, "argument")
      : params === null || params === undefined
        ? ""
        : JSON.stringify(params);
  const doc = asRecord(p["textDocument"]);
  switch (method) {
    case DidOpenTextDocumentNotification.method:
      return `${baseOf(doc?.["uri"]) ?? "?"} v${String(doc?.["version"])} ${String(doc?.["languageId"])}, ${docText(doc?.["text"])}`;
    case DidChangeTextDocumentNotification.method: {
      const changes = listIn(p["contentChanges"]);
      const whole = changes.find(
        (one) => asRecord(one)?.["range"] === undefined,
      );
      const typed = changes.reduce<number>((n, one) => {
        const text = asRecord(one)?.["text"];
        return n + (typeof text === "string" ? text.length : 0);
      }, 0);
      return `${baseOf(doc?.["uri"]) ?? "?"} v${String(doc?.["version"])}, ${
        whole !== undefined
          ? `whole text, ${docText(asRecord(whole)?.["text"])}`
          : `${plural(changes.length, "change")}, ${String(typed)} chars inserted`
      }`;
    }
    case DidSaveTextDocumentNotification.method:
      return `${baseOf(doc?.["uri"]) ?? "?"}${p["text"] === undefined ? "" : `, ${docText(p["text"])}`}`;
    case PublishDiagnosticsNotification.method: {
      const list = listIn(p["diagnostics"]);
      const counts = new Map<string, number>();
      for (const one of list) {
        const severity = asRecord(one)?.["severity"];
        const name =
          typeof severity === "number"
            ? (severityOf(severity) ?? "?")
            : "unspecified";
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      return `${baseOf(p["uri"]) ?? "?"}${p["version"] === undefined ? "" : ` v${String(p["version"])}`}: ${
        list.length === 0
          ? "none"
          : [...counts].map(([name, n]) => `${String(n)} ${name}`).join(", ")
      }`;
    }
    case LogMessageNotification.method:
    case ShowMessageNotification.method:
    case ShowMessageRequest.method:
      return `${messageTypeOf(p["type"]) ?? "?"}: ${firstLine(String(p["message"]))}`;
    case PROGRESS: {
      const value = asRecord(p["value"]);
      const kind = String(value?.["kind"] ?? "?");
      const bits = [
        `${String(p["token"])} ${kind}`,
        typeof value?.["title"] === "string" ? `"${value["title"]}"` : "",
        typeof value?.["message"] === "string"
          ? firstLine(value["message"], 80)
          : "",
        typeof value?.["percentage"] === "number"
          ? `${String(value["percentage"])}%`
          : "",
      ];
      return bits.filter((bit) => bit !== "").join(" ");
    }
    case CANCEL_REQUEST:
      return `id ${String(p["id"])}`;
    case InitializeRequest.method: {
      const client = asRecord(p["clientInfo"]);
      return `${String(p["rootUri"] ?? p["rootPath"])}, ${String(client?.["name"] ?? "?")}`;
    }
    case ConfigurationRequest.method: {
      const items = listIn(p["items"]);
      return items
        .map((one) => String(asRecord(one)?.["section"] ?? "(all)"))
        .join(", ");
    }
    case RegistrationRequest.method:
    case UnregistrationRequest.method: {
      const list = (p["registrations"] ?? p["unregisterations"]) as unknown;
      return Array.isArray(list)
        ? list.map((one) => String(asRecord(one)?.["method"])).join(", ")
        : "";
    }
    case ExecuteCommandRequest.method:
      return String(p["command"]);
  }
  const at = where(p);
  if (at !== undefined) return at;
  return keysSummary(p);
}

/** An object's first keys, for one that nothing better is known of. */
function keysSummary(value: object): string {
  const keys = Object.keys(value);
  return `{${keys.slice(0, 6).join(", ")}${keys.length > 6 ? ", …" : ""}}`;
}

function resultSummary(method: string | undefined, result: unknown): string {
  if (result === null || result === undefined) return "null";
  if (Array.isArray(result)) {
    switch (method) {
      case CompletionRequest.method:
        return plural(result.length, "item");
      case CodeActionRequest.method:
        return plural(result.length, "action");
      case DocumentSymbolRequest.method:
      case WorkspaceSymbolRequest.method:
        return plural(result.length, "symbol");
      case DocumentFormattingRequest.method:
      case DocumentRangeFormattingRequest.method:
        return plural(result.length, "edit");
      default:
        return method?.startsWith("textDocument/") === true
          ? plural(result.length, "location")
          : plural(result.length, "item");
    }
  }
  const r = asRecord(result);
  if (r === undefined) return firstLine(jsonOf(result), 80);
  switch (method) {
    case InitializeRequest.method: {
      const info = asRecord(r["serverInfo"]);
      const capabilities = asRecord(r["capabilities"]);
      // A server need not say its name (pyright does not).
      const name =
        info?.["name"] === undefined
          ? ""
          : `${String(info["name"])}${info["version"] === undefined ? "" : ` ${String(info["version"])}`}, `;
      return `${name}${plural(Object.keys(capabilities ?? {}).length, "capability", "capabilities")}`;
    }
    case CompletionRequest.method: {
      const items = listIn(r["items"]);
      return `${plural(items.length, "item")}${r["isIncomplete"] === true ? ", incomplete" : ""}`;
    }
    case HoverRequest.method: {
      const contents = r["contents"];
      const text =
        typeof contents === "string"
          ? contents
          : typeof asRecord(contents)?.["value"] === "string"
            ? (asRecord(contents)!["value"] as string)
            : jsonOf(contents ?? "");
      return `${String(text.length)} chars`;
    }
    case SemanticTokensRequest.method:
    case SemanticTokensRangeRequest.method:
    case SemanticTokensDeltaRequest.method: {
      const data = r["data"];
      if (Array.isArray(data))
        return plural(Math.floor(data.length / 5), "token");
      const edits = r["edits"];
      return Array.isArray(edits) ? plural(edits.length, "edit") : "";
    }
    case SignatureHelpRequest.method: {
      const signatures = listIn(r["signatures"]);
      return plural(signatures.length, "signature");
    }
    case RenameRequest.method:
    case WillRenameFilesRequest.method: {
      const changes = asRecord(r["changes"]);
      const documentChanges = r["documentChanges"];
      const files = Array.isArray(documentChanges)
        ? documentChanges.length
        : Object.keys(changes ?? {}).length;
      return plural(files, "file");
    }
  }
  const at = where(r);
  if (at !== undefined) return at;
  return keysSummary(r);
}

/** The error codes the record names. */
const ERROR_NAMES: ReadonlyMap<unknown, string> = new Map<unknown, string>([
  [LSPErrorCodes.RequestCancelled, " cancelled"],
  [LSPErrorCodes.ContentModified, " content modified"],
  [ErrorCodes.MethodNotFound, " method not found"],
  [ErrorCodes.InternalError, " internal error"],
  [LSP_GONE, " server gone"],
]);

/** `-32601 method not found: …`. */
function errorSummary(error: unknown): string {
  const e = asRecord(error);
  const code = e?.["code"];
  const name = ERROR_NAMES.get(code) ?? "";
  return `${String(code)}${name}: ${firstLine(String(e?.["message"] ?? ""))}`;
}

/** One line of what a message says, read from it whole (before it is cut), redacted. */
export function summaryOf(
  kind: LspTraceEntry["kind"],
  method: string | undefined,
  payload: unknown,
  known?: (text: string) => string,
): string {
  let summary: string;
  try {
    summary =
      kind === "request" || kind === "notification"
        ? paramsSummary(method ?? "", payload)
        : kind === "response"
          ? resultSummary(method, payload)
          : kind === "error"
            ? errorSummary(payload)
            : firstLine(jsonOf(payload), 120);
  } catch (failure: unknown) {
    summary = `(not summarised: ${failureText(failure)})`;
  }
  return redactText(firstLine(summary, 240), known);
}

/** `name version`, of an `{ name, version }` (`clientInfo`, `serverInfo`). */
function nameOf(info: unknown): string | undefined {
  const one = asRecord(info);
  if (typeof one?.["name"] !== "string") return undefined;
  return typeof one["version"] === "string"
    ? `${one["name"]} ${one["version"]}`
    : one["name"];
}

/** A server's capabilities by name: those it has (not `false` or `null`), `Provider` dropped, sorted. */
export function capabilityNames(capabilities: unknown): string[] {
  return Object.entries(asRecord(capabilities) ?? {})
    .filter(([, value]) => value !== false && value !== null)
    .map(([name]) => name.replace(/Provider$/u, ""))
    .sort();
}

// ---- the record ------------------------------------------------------------------

/** What a connection records into (`LspConnectionOptions.trace`). */
export interface TraceSink {
  /** A message as it was written to the server (`out`) or read from it (`in`). */
  message(dir: LspDirection, message: unknown): void;
}

type Asked = Required<Pick<LspTraceEntry, "seq" | "at" | "method">> &
  Pick<LspTraceEntry, "doc">;

function idKey(dir: LspDirection, id: unknown): string {
  return `${dir}\0${typeof id}\0${String(id)}`;
}

function docOf(params: unknown): string | undefined {
  const p = asRecord(params);
  const uri = asRecord(p?.["textDocument"])?.["uri"] ?? p?.["uri"];
  return typeof uri === "string" ? uri : undefined;
}

function costOf(entry: LspTraceEntry): number {
  return (
    100 +
    entry.summary.length +
    (entry.text?.length ?? 0) +
    (entry.payload === undefined ? 0 : jsonSize(entry.payload))
  );
}

/** One server's record. */
export class TraceRing implements TraceSink {
  readonly server: string;
  readonly root: string;
  readonly #owner: LspTrace;
  #entries: LspTraceEntry[] = [];
  #costs: number[] = [];
  #chars = 0;
  #seq = 0;
  /** Requests sent and not answered yet, by direction and id. */
  readonly #asked = new Map<string, Asked>();
  /** A stderr line not ended yet. */
  #stderr = "";
  /** Its last `initialize`, in short; and the id of that request while unanswered. */
  #init: LspTraceInit | undefined;
  #initId: unknown;
  /** Each anomaly's line by its text, while the line is in the record: one said again counts there. */
  readonly #anomalies = new Map<string, number>();

  constructor(owner: LspTrace, server: string, root: string) {
    this.#owner = owner;
    this.server = server;
    this.root = root;
  }

  get entries(): readonly LspTraceEntry[] {
    return this.#entries;
  }

  /** Its last `initialize`, in short; none before its first start. */
  get init(): LspTraceInit | undefined {
    return this.#init;
  }

  /** How many characters it holds, as its limit counts them. */
  get chars(): number {
    return this.#chars;
  }

  message(dir: LspDirection, message: unknown): void {
    const m = asRecord(message);
    const method = typeof m?.["method"] === "string" ? m["method"] : undefined;
    // Its `initialize`, whatever the level: once per start.
    if (method === InitializeRequest.method && dir === "out") this.#asking(m!);
    else if (
      this.#initId !== undefined &&
      method === undefined &&
      dir === "in" &&
      m?.["id"] === this.#initId
    )
      this.#answered(m);
    if (!this.#owner.on) {
      // Off: nothing waits for its answer, and only what is always kept is.
      if (this.#asked.size > 0) this.#asked.clear();
      if (method === undefined || !ALWAYS_RECORDED.has(method)) return;
    }
    const at = Date.now();
    if (m === undefined) {
      this.#message({
        at,
        kind: "malformed",
        dir,
        payload: message,
        anomaly: "not a JSON-RPC object",
      });
      return;
    }
    const hasId = "id" in m;
    const id = m["id"] as string | number | null | undefined;
    if (method !== undefined) {
      const params = m["params"];
      const doc = docOf(params);
      if (hasId) {
        const seq = this.#seq + 1;
        // One never answered is let go past the record's own length.
        setCapped(
          this.#asked,
          idKey(dir, id),
          { seq, at, method, ...(doc === undefined ? {} : { doc }) },
          TRACE_ENTRIES,
        );
        this.#message({
          at,
          kind: "request",
          dir,
          method,
          id: id ?? null,
          payload: params,
          ...(doc === undefined ? {} : { doc }),
        });
        return;
      }
      const cancelled =
        method === CANCEL_REQUEST
          ? this.#asked.get(idKey(dir, asRecord(params)?.["id"]))
          : undefined;
      this.#message({
        at,
        kind: "notification",
        dir,
        method,
        payload: params,
        ...(doc === undefined ? {} : { doc }),
        ...(cancelled === undefined ? {} : { cancels: cancelled.seq }),
      });
      return;
    }
    if (hasId && ("result" in m || "error" in m)) {
      const key = idKey(dir === "out" ? "in" : "out", id);
      const asked = this.#asked.get(key);
      this.#asked.delete(key);
      const failed = "error" in m;
      this.#message({
        at,
        kind: failed ? "error" : "response",
        dir,
        id: id ?? null,
        payload: failed ? m["error"] : m["result"],
        ...(asked === undefined
          ? {
              anomaly:
                id === null
                  ? "it answers a request that could not be read"
                  : `no request ${String(id)} is in the record`,
            }
          : {
              method: asked.method,
              answers: asked.seq,
              elapsedMs: at - asked.at,
              ...(asked.doc === undefined ? {} : { doc: asked.doc }),
            }),
      });
      return;
    }
    this.#message({
      at,
      kind: "malformed",
      dir,
      ...(hasId ? { id: id ?? null } : {}),
      payload: message,
      anomaly: "neither a request, a notification nor a response",
    });
  }

  /** The server's process started, and what is said of it. */
  started(text: string): void {
    this.flushStderr();
    this.#system("devhub", text, { started: true });
  }

  /** A line of what happened around the conversation: always kept. */
  system(source: LspTraceSource, text: string): void {
    if (source === "stderr") {
      // Lines, as the server ended them; the rest waits for its end.
      const all = this.#stderr + text;
      const lines = all.split("\n");
      this.#stderr = lines.pop() ?? "";
      for (const line of lines)
        this.#system("stderr", line.replace(/\r$/u, ""));
      return;
    }
    this.flushStderr();
    this.#system(source, text);
  }

  /** The stderr line not ended yet, as it is (the process ended). */
  flushStderr(): void {
    if (this.#stderr === "") return;
    const line = this.#stderr;
    this.#stderr = "";
    this.#system("stderr", line);
  }

  /** Forget its lines (not what its last `initialize` said: the server is as it was). */
  clear(): void {
    this.#entries = [];
    this.#costs = [];
    this.#chars = 0;
    this.#asked.clear();
    this.#anomalies.clear();
  }

  #asking(m: Record<string, unknown>): void {
    const known = this.#owner.known;
    const params = asRecord(m["params"]);
    const root = params?.["rootUri"] ?? params?.["rootPath"];
    this.#initId = m["id"];
    this.#init = {
      at: Date.now(),
      client: redactText(nameOf(params?.["clientInfo"]) ?? "?", known),
      root: redactText(typeof root === "string" ? root : "(none)", known),
      initOptions: Object.keys(
        asRecord(params?.["initializationOptions"]) ?? {},
      ).sort(),
    };
  }

  #answered(m: Record<string, unknown>): void {
    this.#initId = undefined;
    const init = this.#init;
    if (init === undefined) return;
    if ("error" in m) {
      this.#init = {
        ...init,
        error: summaryOf(
          "error",
          InitializeRequest.method,
          m["error"],
          this.#owner.known,
        ),
      };
      return;
    }
    const result = asRecord(m["result"]);
    const server = nameOf(result?.["serverInfo"]);
    this.#init = {
      ...init,
      ...(server === undefined
        ? {}
        : { server: redactText(server, this.#owner.known) }),
      capabilities: capabilityNames(result?.["capabilities"]),
    };
  }

  #system(
    source: LspTraceSource,
    text: string,
    more: Pick<LspTraceEntry, "started"> = {},
  ): void {
    const at = Date.now();
    const kept = keptText(text, false, this.#owner.known).text;
    if (source === "anomaly") {
      const seq = this.#anomalies.get(kept);
      if (seq !== undefined && this.#again(seq, at)) return;
    }
    this.#push({
      seq: 0,
      at,
      kind: "system",
      source,
      summary: "",
      text: kept,
      ...more,
    });
    if (source === "anomaly") this.#anomalies.set(kept, this.#seq);
  }

  /** The anomaly at `seq` said again at `at`: counted on its line. Whether that line is still here. */
  #again(seq: number, at: number): boolean {
    const index = seq - (this.#entries[0]?.seq ?? seq + 1);
    const entry = this.#entries[index];
    if (entry?.seq !== seq) return false;
    const counted = { ...entry, repeats: (entry.repeats ?? 1) + 1, lastAt: at };
    this.#entries[index] = counted;
    this.#owner.added(this, counted);
    return true;
  }

  #message(
    entry: Omit<
      LspTraceEntry,
      "seq" | "summary" | "payload" | "size" | "cut"
    > & {
      readonly payload: unknown;
    },
  ): void {
    const whole =
      entry.method !== undefined && this.#owner.full.has(entry.method);
    const known = this.#owner.known;
    const { value, cut } = redact(entry.payload, whole, known);
    const { payload, ...rest } = entry;
    this.#push({
      ...rest,
      seq: 0,
      // A malformed message is summarised from what is kept: no key is read.
      summary: summaryOf(
        entry.kind,
        entry.method,
        entry.kind === "malformed" ? value : payload,
        known,
      ),
      ...(payload === undefined ? {} : { payload: value }),
      ...(cut ? { cut, size: jsonSize(payload) } : {}),
    });
  }

  #push(entry: LspTraceEntry): void {
    const numbered = { ...entry, seq: ++this.#seq };
    const cost = costOf(numbered);
    this.#entries.push(numbered);
    this.#costs.push(cost);
    this.#chars += cost;
    while (
      this.#entries.length > 1 &&
      (this.#entries.length > TRACE_ENTRIES || this.#chars > TRACE_CHARS)
    ) {
      const gone = this.#entries.shift();
      this.#chars -= this.#costs.shift() ?? 0;
      if (
        gone?.source === "anomaly" &&
        this.#anomalies.get(gone.text ?? "") === gone.seq
      )
        this.#anomalies.delete(gone.text ?? "");
    }
    this.#owner.added(this, numbered);
  }
}

/** Where what is added goes: a page's port, as the client knows it. */
export interface TraceWatcher {
  readonly closed: boolean;
  notify(
    method: "lsp/trace/entries",
    params: { streams: LspTraceStream[] },
  ): void;
}

/** `entries` of `ring`'s record, as a page is told them. */
function streamOf(ring: TraceRing, entries: LspTraceEntry[]): LspTraceStream {
  return {
    server: ring.server,
    root: ring.root,
    entries,
    ...(ring.init === undefined ? {} : { init: ring.init }),
  };
}

/** Every server's record on this host, and the pages that want it. */
export class LspTrace {
  /** Secrets known by value (the broker's, in the UI host). */
  readonly known: ((text: string) => string) | undefined;
  readonly #rings = new Map<string, TraceRing>();
  readonly #pages = new Map<TraceWatcher, LspTraceLevel>();
  #on = false;
  #full: ReadonlySet<string> = new Set();
  readonly #queued = new Map<TraceRing, LspTraceEntry[]>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(known?: (text: string) => string) {
    this.known = known;
  }

  /** Whether messages are recorded now: some page wants them. */
  get on(): boolean {
    return this.#on;
  }

  /** The methods kept whole. */
  get full(): ReadonlySet<string> {
    return this.#full;
  }

  /** The record of (name, root), made the first time it is asked. */
  ring(server: string, root: string): TraceRing {
    const key = serverKey(server, root);
    let ring = this.#rings.get(key);
    if (ring === undefined) {
      ring = new TraceRing(this, server, root);
      this.#rings.set(key, ring);
    }
    return ring;
  }

  /** What `page` wants now (`lsp/trace/level`). */
  level(page: TraceWatcher, level: LspTraceLevel): void {
    this.#pages.set(page, level);
    this.#levelChanged();
  }

  /** `page` is gone. */
  forget(page: TraceWatcher): void {
    if (this.#pages.delete(page)) this.#levelChanged();
  }

  read(): LspTraceStream[] {
    return [...this.#rings.values()].map((ring) =>
      streamOf(ring, [...ring.entries]),
    );
  }

  clear(): void {
    for (const ring of this.#rings.values()) ring.clear();
    this.#queued.clear();
  }

  /** A line was added to `ring`: to the pages that want it, at the next flush. */
  added(ring: TraceRing, entry: LspTraceEntry): void {
    if (!this.#on) return;
    const queued = this.#queued.get(ring);
    if (queued === undefined) this.#queued.set(ring, [entry]);
    else queued.push(entry);
    if (this.#timer !== undefined) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#flush();
    }, TRACE_FLUSH_MS);
  }

  #flush(): void {
    if (this.#queued.size === 0) return;
    const streams = [...this.#queued].map(([ring, entries]) =>
      streamOf(ring, entries),
    );
    this.#queued.clear();
    for (const [page, level] of this.#pages)
      if (level.on && !page.closed)
        page.notify("lsp/trace/entries", { streams });
  }

  #levelChanged(): void {
    const levels = [...this.#pages.values()];
    const on = levels.some((one) => one.on);
    this.#full = new Set(
      levels.filter((one) => one.on).flatMap((one) => one.full),
    );
    if (on === this.#on) return;
    if (!on) this.#flush();
    this.#on = on;
    for (const ring of this.#rings.values())
      ring.system(
        "devhub",
        on
          ? "recording the conversation (a page wants the LSP trace)"
          : "no longer recording the conversation (no page wants the LSP trace)",
      );
    if (!on) this.#queued.clear();
  }
}
