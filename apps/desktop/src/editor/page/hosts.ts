/**
 * The Editor page's half of the extension hosts' mesh
 * (`docs/editor-extensions.md`, "Hosts and the one RPC").
 *
 * - **Ends.** Each of the page's ports, to the UI host or to one of its
 *   Workspace's hosts (by its roles), comes with a generation; a newer one
 *   replaces the page's end for that peer, and an older one is closed
 *   unused. On each new end the page asks `lsp/servers`: which servers the
 *   host runs for it, and the languages each takes.
 * - **Documents.** The controller says which buffers may be sent (a file's
 *   buffer, read, not in Monaco's large-file mode: never a `list` or `page`
 *   buffer, nor an untitled one) whenever it changes (`documents`). Each is
 *   opened in every host with a server that takes its language, whole, and
 *   then followed by its `ContentChange`s as they come, in order, under the
 *   page's own version (one count per buffer, growing while it is open
 *   anywhere). A file read again into a new model is the whole text again;
 *   a new language or a new name closes it and opens it again; a host whose
 *   servers change is given what it now takes, and loses what it does not.
 * - **Features.** `lsp/provides` says, per document, what each server
 *   provides; `lsp/diagnostics` its diagnostics. A request goes to every
 *   server that provides the feature, the Workspace's hosts first and the UI
 *   host after, and their answers are merged (`MERGE`).
 * - **Drops.** A host's state comes from main (`ExtensionHostStateWire`). A
 *   `disconnected` one is asked for again (`reconnect`) at the next request
 *   or the next document to open, once per drop; its new end then opens
 *   every document it takes again.
 *
 * Pure: no Monaco and no bridge. The controller gives it the documents and
 * the ports; `languageFeatures.ts` makes the core's port of it.
 */

import type { ContentChange, Disposable } from "../core/buffer";
import type { LspInfoView, LspServerRow } from "../core/context";
import { sortDiagnostics } from "../core/languageFeatures";
import type { EditorNotice } from "./notices";
import type {
  Answer,
  CodeAction,
  Completion,
  Diagnostic,
  Feature,
  Hover,
  InlineCompletions,
  Pending,
  RequestAt,
  RequestFeature,
  TriggeredFeature,
} from "../core/languageFeatures";
import {
  describePeer,
  LSP_FEATURE_METHODS,
  LSP_SERVERS_TIMEOUT_MS,
  RPC_ERRORS,
  RpcError,
  RpcPeer,
  type DocFile,
  type DocTextChange,
  type ExtensionHostEndWire,
  type ExtensionHostStateWire,
  type JsonValue,
  type LspDiagnostic,
  type LspApplied,
  type LspApplyEdit,
  type LspAsk,
  type LspFeature,
  type LspTriggers,
  type LspInlineEvent,
  type LspMessage,
  type LspProgress,
  type LspServerInfo,
  type LspServerStatus,
  type LspServers,
  type LspStanding,
  type LspShowDocument,
  type LspTraceLevel,
  type LspTraceStream,
  type RpcChannel,
} from "../../ipc/extensionHost";

/**
 * A page's `MessagePort` as a channel. Chromium says a port's end with its
 * `close` event, when the other end is closed or its process is gone.
 */
export function channelOfMessagePort(port: MessagePort): RpcChannel {
  return {
    post: (message) => {
      port.postMessage(message);
    },
    listen(onMessage, onClose) {
      port.addEventListener("message", (event) => {
        onMessage(event.data);
      });
      port.addEventListener("close", onClose);
      port.start();
    },
    close: () => {
      port.close();
    },
  };
}

// The wire's feature list is the core's, one fact in two languages: each
// side must name every one of the other's.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const FEATURES_MATCH: Same<LspFeature, Feature> = true;
void FEATURES_MATCH;

/** What a document's text is: the buffer's model, as the core reads it. */
export interface HostDocSource {
  getValue(): string;
  getEOL(): "\n" | "\r\n";
  onDidChangeContent(listener: (change: ContentChange) => void): Disposable;
}

/**
 * A buffer's text as its file is, for the hosts: its lines each ended, the
 * last one too, as `:w` writes them (`editor.fix_end_of_line`; `files.ts` `writtenText`). A
 * server reads a file, and one that checks the final line end (W292, eslint's
 * `eol-last`) is told the truth. Its changes are the buffer's, which never
 * reach past its last line, so the final line end stays where it is; an
 * edit a server makes through it is the buffer's end (`core/buffer.ts`
 * `fromDocument`).
 */
export function asFileText(source: HostDocSource): HostDocSource {
  return {
    getValue: () => source.getValue() + source.getEOL(),
    getEOL: () => source.getEOL(),
    onDidChangeContent: (listener) => source.onDidChangeContent(listener),
  };
}

/** A buffer the hosts may be sent. */
export interface HostDocument {
  /** Its buffer number. */
  readonly doc: number;
  readonly file: DocFile;
  /** Monaco's language id. */
  readonly language: string;
  /** Its model: a new one (a file read again) is the whole text again. */
  readonly source: HostDocSource;
  /**
   * A server's gate (`LspServerInfo.enabledBy`, a boolean setting's key)
   * resolved for this buffer: `undefined` while it is `true`, else where
   * it is set `false` (`buffer`, `typescript, editor-settings.toml`).
   * Absent: every gate is open.
   */
  readonly offBy?: (key: string) => string | undefined;
}

export interface PageHostsOptions {
  /** The page's next request after a drop (`reconnectExtensionHosts`). */
  reconnect(): void;
  /** Something a host sent that the page cannot take: said, never dropped. */
  anomaly(text: string): void;
  /**
   * A host that will not say its servers (`serversUnsaid`): said to the
   * person whole, the peer's own words as `technical`.
   */
  report(notice: EditorNotice): void;
  /** Servers, states, what is provided or diagnosed changed: draw again. */
  changed(): void;
  /** Milliseconds a request may wait at most (the core's deadlines are shorter). */
  readonly requestTimeoutMs?: number;
  /** Each new end to the UI host, for the extension pages' messages. */
  ui(rpc: RpcPeer): void;
  /** What a server asks of the client, carried out by the page. */
  readonly servers: PageServerPorts;
  /**
   * The LSP trace: what host `host` recorded since the last
   * (`lsp/trace/entries`), and each new end, whose record is read again.
   */
  traceEntries?(host: string, streams: readonly LspTraceStream[]): void;
  traceConnected?(host: string): void;
  /**
   * Buffer `doc` changed, now at `version` (`editor.onDidChange`):
   * every change with its range, a whole text's the old text's extent.
   */
  documentChanged?(
    doc: number,
    file: DocFile,
    version: number,
    changes: readonly Required<DocTextChange>[],
  ): void;
}

/** A server's messages and requests to the client, as the page carries them out. */
export interface PageServerPorts {
  /** `window/showMessage`. */
  message(message: LspMessage): void;
  /** `window/showMessageRequest`: the action chosen, or `null`. */
  ask(ask: LspAsk): Promise<number | null>;
  /** `window/showDocument`: whether it was shown. */
  showDocument(show: LspShowDocument): Promise<boolean>;
  /** `workspace/applyEdit`: the edit applier. */
  applyEdit(edit: LspApplyEdit): Promise<LspApplied>;
}

/**
 * How the answers of several servers are one: `concat`, every server's in
 * order; `hover`, the texts one after another; `completion`, every item,
 * incomplete if any is; `inline`, every ghost text item, each naming its
 * server; `first`, only the first server is asked (two
 * formatters, two renames or two outlines are not one).
 */
export const MERGE: Readonly<
  Record<RequestFeature, "concat" | "hover" | "completion" | "inline" | "first">
> = {
  definition: "concat",
  declaration: "concat",
  typeDefinition: "concat",
  implementation: "concat",
  references: "concat",
  codeAction: "concat",
  executeCommand: "first",
  hover: "hover",
  completion: "completion",
  completionResolve: "first",
  inlineCompletion: "inline",
  signatureHelp: "first",
  rename: "first",
  prepareRename: "first",
  rangeFormatting: "first",
  formatting: "first",
  documentSymbol: "first",
  semanticTokens: "first",
  semanticTokensRange: "first",
};

/** Between two hovers' texts. */
export const HOVER_SEPARATOR = "\n\n---\n\n";

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/**
 * What the page says when host `name` will not say its servers (its
 * `lsp/servers` failed): that the Workspace has no language servers, why
 * in the person's terms, and the one thing that starts its hosts again.
 * The peer's name and its own words are `technical`.
 */
export function serversUnsaid(name: string, failure: unknown): EditorNotice {
  const words = failure instanceof Error ? failure.message : String(failure);
  const timedOut =
    failure instanceof RpcError && failure.code === RPC_ERRORS.timedOut;
  const minutes = String(Math.round(LSP_SERVERS_TIMEOUT_MS / 60_000));
  return {
    summary: "このワークスペースでは言語サーバーが動いていません。",
    detail: timedOut
      ? `拡張機能のホストが ${minutes} 分待っても言語サーバーを知らせなかったため、補完や定義へのジャンプは使えません。DevHub を再起動すると、ホストを起動し直してもう一度用意します。`
      : "拡張機能のホストが DevHub から言語サーバーの設定を受け取れなかったため、補完や定義へのジャンプは使えません。DevHub を再起動すると、ホストを起動し直してもう一度受け取ります。",
    technical: `${name}: lsp/servers failed: ${words}`,
  };
}

/** A peer's key: `ui`, or a host's roles (`machine+toolchain`). */
function keyOf(roles: readonly string[]): string {
  return roles.join("+");
}

interface Connection {
  readonly key: string;
  readonly generation: number;
  readonly ui: boolean;
  readonly rpc: RpcPeer;
  /** Its servers, once it has said them. */
  servers: readonly LspServerInfo[] | undefined;
  /** What keeps servers from it (`LspServers.problems`). */
  problems: readonly string[];
  /** Per document, how each of its servers stands for it (`lsp/standing`). */
  readonly standings: Map<number, ReadonlyMap<string, LspStanding>>;
  /** Each server's work in progress (`$/progress`), by token. */
  readonly progress: Map<string, Map<string, LspProgress>>;
  /** The documents open in it: each buffer's id for this open. */
  readonly open: Map<number, number>;
  /** The buffer of each open id. */
  readonly byId: Map<number, number>;
  /** The next open's id: every id below it was given out on this port. */
  nextId: number;
  /** Per document, per server, what it provides. */
  readonly provides: Map<number, Map<string, ReadonlySet<Feature>>>;
  /** Per document, per server, its trigger characters (`lsp/provides`). */
  readonly triggers: Map<number, Map<string, LspTriggers>>;
  /** Per document, per server, its diagnostics. */
  readonly diagnostics: Map<number, Map<string, readonly LspDiagnostic[]>>;
  /** Per open document, the servers it is withheld from, as last sent. */
  readonly withheld: Map<number, string>;
}

interface Tracked {
  doc: HostDocument;
  version: number;
  eol: "\n" | "\r\n";
  subscription: Disposable;
}

/**
 * How one server stands for the buffer, as its status item shows it: an
 * icon, never words (`docs/design-language.md`, "Status line").
 *
 * - `serving`: it serves the buffer;
 * - `busy`: starting, stopping, being installed, or at work (`$/progress`);
 * - `off`: set off for the buffer, or stopped;
 * - `warning`: configured but not serving it (not started), or its part
 *   warns;
 * - `error`: it failed, or its part says an error.
 */
export type ServerItemState = "serving" | "busy" | "off" | "warning" | "error";

/** One server's status item: its name and state; the rest is its tooltip and what it opens. */
export interface ServerItem {
  readonly name: string;
  readonly state: ServerItemState;
  /** Its standing in words, its reason, its part's word: the tooltip. */
  readonly detail: string;
  /**
   * The command a press runs, as a binding names it
   * (`ext:<owner/repo>:<id>`): its part's (`LspServerInfo.statusCommand`).
   * Without one (nor a page), a press runs `:lsp info`.
   */
  readonly command?: string;
  /**
   * The extension (`owner/repo`) whose page a press opens in a card over
   * the word (`LspServerInfo.statusPage`). Never with `command`.
   */
  readonly page?: string;
}

/** The status bar's items of the hosts (`StatusBar.servers`, `.hosts`). */
export interface HostsStatus {
  readonly servers?: {
    /** The servers that take the buffer's language, in their order. */
    readonly items: readonly ServerItem[];
    /** Every server's standing and what keeps servers away: the language item's tooltip. */
    readonly detail: string;
    /** Something keeps servers away (a setting refused): the language item warns. */
    readonly problems: boolean;
  };
  readonly hosts?: { readonly label: string; readonly detail: string };
}

export class PageHosts {
  readonly #options: PageHostsOptions;
  readonly #connections = new Map<string, Connection>();
  /** The newest generation seen per peer, a used end or not. */
  readonly #generations = new Map<string, number>();
  readonly #states = new Map<string, ExtensionHostStateWire>();
  /** The disconnected hosts asked for again since they dropped. */
  readonly #asked = new Set<string>();
  readonly #tracked = new Map<number, Tracked>();
  #nextToken = 1;
  /** What the page wants of the LSP trace: told each host, and each new end first. */
  #traceLevel: LspTraceLevel = { on: false, full: [] };

  constructor(options: PageHostsOptions) {
    this.#options = options;
  }

  // ---- ends and states -------------------------------------------------------------

  /** One of the page's ends, as main handed it. */
  connect(end: ExtensionHostEndWire, channel: RpcChannel): void {
    const ui = end.peer.kind === "ui";
    const key = end.peer.kind === "ui" ? "ui" : keyOf(end.peer.roles);
    const newest = this.#generations.get(key);
    if (newest !== undefined && newest >= end.generation) {
      // Crossed a newer end on the way: never used.
      channel.close();
      return;
    }
    this.#generations.set(key, end.generation);
    const old = this.#connections.get(key);
    if (old !== undefined) this.#drop(old);
    const name = describePeer(
      end.peer.kind === "ui"
        ? { kind: "ui" }
        : {
            kind: "host",
            workspace: "このワークスペース",
            roles: end.peer.roles,
          },
    );
    const rpc = new RpcPeer(channel, {
      name,
      anomaly: (text) => this.#options.anomaly(text),
      timeoutMs: this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    });
    const connection: Connection = {
      key,
      generation: end.generation,
      ui,
      rpc,
      servers: undefined,
      problems: [],
      standings: new Map(),
      progress: new Map(),
      open: new Map(),
      byId: new Map(),
      nextId: 1,
      provides: new Map(),
      triggers: new Map(),
      diagnostics: new Map(),
      withheld: new Map(),
    };
    this.#connections.set(key, connection);
    // Before anything that starts a server: its start is recorded when the
    // page wants the trace from its start (`editor.lsp_trace`).
    rpc.notify("lsp/trace/level", this.#traceLevel);
    rpc.on("lsp/trace/entries", ({ streams }) => {
      this.#options.traceEntries?.(key, streams);
    });
    this.#options.traceConnected?.(key);
    if (ui) this.#options.ui(rpc);
    rpc.onClose(() => {
      if (this.#connections.get(key) !== connection) return;
      this.#connections.delete(key);
      this.#options.changed();
    });
    rpc.on("lsp/serversChanged", (said) => {
      this.#servers(connection, said);
    });
    rpc.on("lsp/standing", ({ doc: id, servers }) => {
      const doc = this.#bufferOf(connection, id, name);
      if (doc === undefined) return;
      connection.standings.set(
        doc,
        new Map(servers.map((one) => [one.name, one])),
      );
      this.#options.changed();
    });
    const ports = this.#options.servers;
    rpc.on("lsp/message", (message) => {
      ports.message(message);
    });
    rpc.on("lsp/progress", (progress) => {
      // A server's work in progress is its status item's, until it ends.
      const byToken = connection.progress.get(progress.server) ?? new Map();
      if (progress.done) byToken.delete(progress.token);
      else byToken.set(progress.token, progress);
      if (byToken.size === 0) connection.progress.delete(progress.server);
      else connection.progress.set(progress.server, byToken);
      this.#options.changed();
    });
    rpc.handle("lsp/ask", async (ask) => ({ choice: await ports.ask(ask) }));
    rpc.handle("lsp/showDocument", async (show) => ({
      success: await ports.showDocument(show),
    }));
    rpc.handle("lsp/applyEdit", (edit) => ports.applyEdit(edit));
    rpc.on("lsp/provides", ({ doc: id, servers }) => {
      const doc = this.#bufferOf(connection, id, name);
      if (doc === undefined) return;
      connection.provides.set(
        doc,
        new Map(servers.map((one) => [one.name, new Set(one.features)])),
      );
      connection.triggers.set(
        doc,
        new Map(servers.map((one) => [one.name, one.triggers ?? {}])),
      );
      this.#options.changed();
    });
    rpc.on("lsp/diagnostics", ({ doc: id, server, diagnostics }) => {
      const doc = this.#bufferOf(connection, id, name);
      if (doc === undefined) return;
      let byServer = connection.diagnostics.get(doc);
      if (byServer === undefined) {
        byServer = new Map();
        connection.diagnostics.set(doc, byServer);
      }
      byServer.set(server, diagnostics);
      this.#options.changed();
    });
    // A host still being readied (its extensions delivered, its packages
    // installed) answers once it is: waited for as long as it waits.
    rpc.request("lsp/servers", null, LSP_SERVERS_TIMEOUT_MS).then(
      (said) => {
        this.#servers(connection, said);
      },
      (failure: unknown) => {
        // A port replaced or closed meanwhile is no fault of the host's.
        if (rpc.closed) return;
        const notice = serversUnsaid(name, failure);
        // `:lsp info` and the status item say it as long as it holds.
        this.#servers(connection, {
          servers: [],
          problems: [notice.summary],
        });
        this.#options.report(notice);
      },
    );
  }

  /** A host's state, as main says it. */
  state(state: ExtensionHostStateWire): void {
    const key = keyOf(state.roles);
    this.#states.set(key, state);
    if (state.state !== "disconnected") this.#asked.delete(key);
    this.#options.changed();
  }

  // ---- documents --------------------------------------------------------------------

  /** The buffers the hosts may be sent now, all of them. */
  documents(docs: readonly HostDocument[]): void {
    const now = new Map(docs.map((doc) => [doc.doc, doc]));
    for (const [number, tracked] of this.#tracked) {
      if (!now.has(number)) this.#untrack(tracked);
    }
    let opened = false;
    for (const doc of docs) {
      const tracked = this.#tracked.get(doc.doc);
      if (tracked === undefined) {
        this.#track(doc);
        opened = true;
        continue;
      }
      if (
        tracked.doc.language !== doc.language ||
        tracked.doc.file.on !== doc.file.on ||
        tracked.doc.file.path !== doc.file.path
      ) {
        for (const connection of this.#connections.values())
          this.#close(connection, doc.doc);
        tracked.doc = doc;
        this.#follow(tracked);
        tracked.version += 1;
        this.#openWherever(tracked);
        opened = true;
      } else if (tracked.doc.source !== doc.source) {
        const before = endOf(tracked.doc.source.getValue());
        tracked.doc = doc;
        this.#follow(tracked);
        this.#changed(tracked, [{ text: doc.source.getValue() }], before);
      } else tracked.doc = doc;
      this.#sendWithheld(tracked);
    }
    if (opened) this.#reconnectIfDropped();
  }

  /** Buffer `doc` was written (`didSave`). */
  saved(doc: number): void {
    for (const connection of this.#connections.values()) {
      const id = connection.open.get(doc);
      if (id !== undefined) connection.rpc.notify("doc/save", { doc: id });
    }
  }

  /** The version the hosts have of buffer `doc`, if it is sent. */
  version(doc: number): number | undefined {
    return this.#tracked.get(doc)?.version;
  }

  // ---- features ---------------------------------------------------------------------

  provides(doc: number, feature: Feature): boolean {
    return this.#providers(doc, feature).length > 0;
  }

  /**
   * The trigger characters of every server that provides `feature` for
   * `doc`, together (`LanguageFeatures.triggerCharacters`).
   */
  triggerCharacters(doc: number, feature: TriggeredFeature): readonly string[] {
    const all = new Set<string>();
    for (const { connection, server } of this.#providers(doc, feature)) {
      for (const one of connection.triggers.get(doc)?.get(server)?.[feature] ??
        [])
        all.add(one);
    }
    return [...all];
  }

  /**
   * An inline completion item of `server`'s was shown or partly accepted
   *: to the host that runs `server` for `doc` (`lsp/inline`), whose
   * parts may tell the server. One no host serves now is dropped: the
   * host went with its items.
   */
  inlineEvent(
    doc: number,
    server: string,
    event: Omit<LspInlineEvent, "doc" | "server">,
  ): void {
    const provider = this.#providers(doc, "inlineCompletion").find(
      (one) => one.server === server,
    );
    provider?.connection.rpc.notify("lsp/inline", {
      doc: provider.id,
      server,
      ...event,
    });
  }

  /** Every server's diagnostics of `doc`, sorted by where they start. */
  diagnostics(doc: number): readonly Diagnostic[] {
    const all: Diagnostic[] = [];
    for (const connection of this.#ordered()) {
      for (const list of connection.diagnostics.get(doc)?.values() ?? [])
        all.push(...list);
    }
    return sortDiagnostics(all);
  }

  /**
   * Every file's diagnostics the hosts' servers hold for this page
   * (`lsp/allDiagnostics`), one entry per server and file, as they come
   * (`languageServers.ts` `joinFileDiagnostics` joins and sorts them).
   */
  async allDiagnostics(): Promise<
    readonly { file: DocFile; diagnostics: readonly Diagnostic[] }[]
  > {
    this.#reconnectIfDropped();
    const answers = await Promise.all(
      this.#ordered()
        .filter((connection) => !connection.rpc.closed)
        .map((connection) =>
          connection.rpc.request("lsp/allDiagnostics", null),
        ),
    );
    return answers.flatMap(({ files }) => files);
  }

  // ---- :lsp --------------------------------------------------------------------

  /** `:lsp restart`, `:lsp stop`: on every host that has the server (all of them for `null`). */
  async act(
    method: "lsp/restart" | "lsp/stop",
    server: string | null,
  ): Promise<readonly string[]> {
    const hosts = this.#hostsOf(server);
    const done = await Promise.all(
      hosts.map((connection) => connection.rpc.request(method, { server })),
    );
    return [...new Set(done.flatMap((one) => one.servers))];
  }

  // ---- the LSP trace ----------------------------------------------------------------

  /** Whether `server` is a server of one of the hosts (an unknown name is an error). */
  knowsServer(server: string): void {
    this.#hostsOf(server);
  }

  /** The names of every host's servers, for completion. */
  serverNames(): readonly string[] {
    const names = new Set<string>();
    for (const connection of this.#connections.values())
      for (const one of connection.servers ?? []) names.add(one.name);
    return [...names].sort();
  }

  /** What the page wants recorded, told every host. */
  traceLevel(level: LspTraceLevel): void {
    this.#traceLevel = level;
    for (const connection of this.#connections.values())
      if (!connection.rpc.closed)
        connection.rpc.notify("lsp/trace/level", level);
  }

  /** Every host's record as it is now (one host's, given `host`). */
  async traceRead(
    host: string | undefined,
    failed: (failure: unknown) => void,
  ): Promise<readonly { host: string; streams: readonly LspTraceStream[] }[]> {
    const connections = [...this.#connections.values()].filter(
      (connection) =>
        !connection.rpc.closed &&
        (host === undefined || connection.key === host),
    );
    // One host that cannot answer is said, and the others' records shown.
    const read = await Promise.allSettled(
      connections.map(async (connection) => ({
        host: connection.key,
        streams: (await connection.rpc.request("lsp/trace/read", null)).streams,
      })),
    );
    const answers = [];
    for (const one of read)
      if (one.status === "fulfilled") answers.push(one.value);
      else failed(one.reason);
    return answers;
  }

  /** Every host forgets its record. */
  traceClear(): void {
    for (const connection of this.#connections.values())
      if (!connection.rpc.closed)
        connection.rpc.notify("lsp/trace/clear", null);
  }

  /** The hosts whose servers include `server` (every host for `null`); none is an error. */
  #hostsOf(server: string | null): Connection[] {
    const hosts = [...this.#connections.values()].filter(
      (connection) =>
        server === null ||
        (connection.servers ?? []).some((one) => one.name === server),
    );
    if (server !== null && hosts.length === 0)
      throw new Error(`ここに ${server} という言語サーバーはありません`);
    return hosts;
  }

  /**
   * Ask the servers that provide `feature` for `doc` (`provides` first).
   * With several, the answers are merged; the request fails only if every
   * server's does, with the first one's error.
   */
  request<F extends RequestFeature>(
    doc: number,
    feature: F,
    at: RequestAt<F>,
  ): Pending<Answer<F>> {
    this.#reconnectIfDropped();
    let providers = this.#providers(doc, feature);
    if (providers.length === 0)
      throw new Error(`page hosts: no server provides ${feature} here`);
    // A command, and a completion item to resolve, go back to the server that offered it.
    if (feature === "executeCommand" || feature === "completionResolve") {
      const server = (at as RequestAt<"executeCommand" | "completionResolve">)
        .server;
      providers = providers.filter((one) => one.server === server);
      if (providers.length === 0)
        throw new Error(`page hosts: ${server} does not serve this buffer`);
    }
    if (MERGE[feature] === "first") providers = providers.slice(0, 1);
    const asked = providers.map(({ connection, server, id }) => {
      const token = this.#nextToken++;
      return {
        connection,
        token,
        answer: connection.rpc.request("lsp/request", {
          doc: id,
          server,
          feature,
          at: at as unknown as JsonValue,
          token,
        }),
      };
    });
    let cancelled = false;
    let cancel!: (error: Error) => void;
    const stopped = new Promise<never>((_, reject) => {
      cancel = reject;
    });
    const merged = Promise.allSettled(asked.map((one) => one.answer)).then(
      (results) => {
        const answers: JsonValue[] = [];
        let failure: unknown;
        results.forEach((result, i) => {
          if (result.status !== "fulfilled") failure ??= result.reason;
          else if (feature === "codeAction")
            // Each action says who offered it: its command goes back there.
            answers.push(
              (result.value as unknown as CodeAction[]).map((one) => ({
                ...one,
                server: providers[i].server,
              })) as unknown as JsonValue,
            );
          else if (feature === "completion") {
            // So does each completion item, when its server resolves them.
            const { connection, server } = providers[i];
            const resolves =
              connection.provides
                .get(doc)
                ?.get(server)
                ?.has("completionResolve") === true;
            const answer = result.value as unknown as Completion;
            answers.push(
              (resolves
                ? {
                    ...answer,
                    items: answer.items.map((one) => ({
                      ...one,
                      resolveBy: server,
                    })),
                  }
                : answer) as unknown as JsonValue,
            );
          } else if (feature === "inlineCompletion")
            // So does each ghost text item: its command and its events.
            answers.push({
              items: (result.value as unknown as InlineCompletions).items.map(
                (one) => ({ ...one, server: providers[i].server }),
              ),
            } as unknown as JsonValue);
          else answers.push(result.value);
        });
        if (answers.length === 0) throw failure;
        return merge(feature, answers) as Answer<F>;
      },
    );
    // A late answer after a cancel is nobody's: it is ignored.
    merged.catch(() => undefined);
    return {
      server: providers.map((one) => one.server).join(", "),
      what: LSP_FEATURE_METHODS[feature],
      settled: Promise.race([merged, stopped]),
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        for (const one of asked)
          one.connection.rpc.notify("lsp/cancel", { token: one.token });
        cancel(new Error("cancelled"));
      },
    };
  }

  // ---- the status bar ---------------------------------------------------------------

  /**
   * How every server of every host the page holds stands for buffer
   * `doc` of `language` (`:lsp info`, the status item): what the hosts
   * said of it (`lsp/standing`), decided where its serving is decided.
   * `unsent` is why the page does not give the buffer to any host (not a
   * file, not read, too large): said for each server of its language.
   */
  view(
    doc: number,
    language: string,
    unsent?: string,
  ): Omit<LspInfoView, "buffer"> {
    const rows: LspServerRow[] = [];
    const problems: string[] = [];
    const tracked = this.#tracked.get(doc);
    for (const connection of this.#ordered()) {
      const host = connection.key;
      if (connection.servers === undefined) {
        problems.push(`${host}: 言語サーバーをまだ知らせていません`);
        continue;
      }
      for (const one of connection.problems) problems.push(`${host}: ${one}`);
      for (const server of connection.servers) {
        const row = {
          name: server.name,
          host,
          ...(server.from === undefined ? {} : { from: server.from }),
          ...(server.ignored === undefined ? {} : { ignored: server.ignored }),
        };
        if (!takes(server, language)) {
          rows.push({
            ...row,
            state: "none",
            reason: `${language} 用ではありません (対応: ${server.languages.join(", ")})`,
            forLanguage: false,
          });
          continue;
        }
        rows.push({
          ...row,
          ...this.#standing(connection, server, doc, tracked, unsent),
          forLanguage: true,
        });
      }
    }
    for (const [key, state] of this.#states) {
      if (state.state === "running" && this.#connections.has(key)) continue;
      problems.push(
        `${key}: ${HOST_STATE_WORDS[state.state]}${state.message === undefined ? "" : `: ${state.message}`}`,
      );
    }
    return { language, rows, problems };
  }

  /** `view`'s row for one server that takes the buffer's language. */
  #standing(
    connection: Connection,
    server: LspServerInfo,
    doc: number,
    tracked: Tracked | undefined,
    unsent: string | undefined,
  ): Omit<LspServerRow, "name" | "host" | "from" | "forLanguage"> {
    if (unsent !== undefined) return { state: "none", reason: unsent };
    if (tracked === undefined)
      return {
        state: "none",
        reason: "このバッファは言語サーバーに渡していません",
      };
    if (!this.#wants(connection, tracked.doc))
      return {
        state: "none",
        reason: `ファイルがコンテナの中にあるため、読めるのはツールチェーンのホストの言語サーバーだけです`,
      };
    // Where its gate is set off, which the host does not know.
    const off = offOf(tracked.doc, server);
    if (off !== undefined)
      return {
        state: "off",
        reason: `${server.enabledBy ?? "その設定"} が false です（${off}）`,
      };
    const standing = connection.standings.get(doc)?.get(server.name);
    if (standing === undefined)
      return {
        state: "none",
        reason: "ホストに送っているところです",
      };
    const work = [...(connection.progress.get(server.name)?.values() ?? [])].at(
      -1,
    );
    const { name: _name, ...rest } = standing;
    if (standing.state === "running" && work !== undefined)
      return { ...rest, reason: progressText(work) };
    // The part's word; its detail is the tooltip's (`status`), not the bar's.
    if (standing.state === "running" && server.status !== undefined)
      return { ...rest, reason: server.status.text };
    return rest;
  }

  /**
   * The status bar's items for buffer `doc` of `language`: every server
   * that takes the language, as `view` says it, configured or not
   * running included; and the hosts that dropped.
   */
  status(language: string, doc: number, unsent?: string): HostsStatus {
    const view = this.view(doc, language, unsent);
    const servers = view.rows.filter((row) => row.forLanguage);
    const lost = [...this.#states.values()].filter(
      (one) => one.state === "disconnected" || one.state === "down",
    );
    const statuses = new Map<string, LspServerStatus>();
    const working = new Set<string>();
    const commands = new Map<string, string>();
    const pages = new Map<string, string>();
    for (const connection of this.#connections.values()) {
      for (const one of connection.servers ?? []) {
        if (one.status !== undefined) statuses.set(one.name, one.status);
        if (one.statusCommand !== undefined)
          commands.set(one.name, one.statusCommand);
        if (one.statusPage !== undefined) pages.set(one.name, one.statusPage);
      }
      for (const [name, work] of connection.progress)
        if (work.size > 0) working.add(name);
    }
    // A part's detail is the tooltip's, under its server's line.
    const said = (one: LspServerRow) => {
      const more = statuses.get(one.name)?.detail;
      return `${one.name}（${SERVER_STATE_WORDS[one.state]}、${one.host}）${one.reason === undefined ? "" : `: ${one.reason}`}${more === undefined ? "" : `\n${more}`}`;
    };
    return {
      ...(servers.length === 0 && view.problems.length === 0
        ? {}
        : {
            servers: {
              items: servers.map((one) => {
                const command = commands.get(one.name);
                const page = pages.get(one.name);
                return {
                  name: one.name,
                  state: serverState(
                    one,
                    statuses.get(one.name),
                    working.has(one.name),
                  ),
                  detail: said(one),
                  ...(command === undefined ? {} : { command }),
                  ...(page === undefined ? {} : { page }),
                };
              }),
              detail: [...servers.map(said), ...view.problems].join("\n"),
              problems: view.problems.length > 0,
            },
          }),
      ...(lost.length === 0
        ? {}
        : {
            hosts: {
              label: lost.some((one) => one.state === "down")
                ? "ホスト停止"
                : "ホスト切断",
              detail: lost
                .map(
                  (one) =>
                    `${keyOf(one.roles)} ホストが${one.state === "down" ? "停止" : "切断"}${one.message === undefined ? "" : `: ${one.message}`}。${one.state === "disconnected" ? "次のリクエストで再び起動します。" : ""}`,
                )
                .join("\n"),
            },
          }),
    };
  }

  // ---- inside -----------------------------------------------------------------------

  /** The Workspace's hosts first, the UI host last. */
  #ordered(): Connection[] {
    return [...this.#connections.values()].sort(
      (a, b) => Number(a.ui) - Number(b.ui),
    );
  }

  #providers(
    doc: number,
    feature: Feature,
  ): { connection: Connection; server: string; id: number }[] {
    const found: { connection: Connection; server: string; id: number }[] = [];
    for (const connection of this.#ordered()) {
      const id = connection.open.get(doc);
      if (connection.rpc.closed || id === undefined) continue;
      for (const [server, features] of connection.provides.get(doc) ?? []) {
        if (features.has(feature)) found.push({ connection, server, id });
      }
    }
    return found;
  }

  #servers(connection: Connection, { servers, problems }: LspServers): void {
    if (this.#connections.get(connection.key) !== connection) return;
    connection.servers = servers;
    connection.problems = problems ?? [];
    for (const tracked of this.#tracked.values()) {
      const want = this.#wants(connection, tracked.doc);
      const open = connection.open.has(tracked.doc.doc);
      if (want && !open) this.#open(connection, tracked);
      else if (!want && open) this.#close(connection, tracked.doc.doc);
      else if (open) this.#sendWithheld(tracked);
    }
    this.#options.changed();
  }

  #wants(connection: Connection, doc: HostDocument): boolean {
    // A container file is the toolchain's alone: a host on the
    // machine would read its path as the machine's.
    if (
      doc.file.on === "toolchain" &&
      !connection.key.split("+").includes("toolchain")
    )
      return false;
    return (connection.servers ?? []).some((server) =>
      takes(server, doc.language),
    );
  }

  #track(doc: HostDocument): void {
    const tracked: Tracked = {
      doc,
      version: 1,
      eol: doc.source.getEOL(),
      subscription: { dispose: () => undefined },
    };
    this.#tracked.set(doc.doc, tracked);
    this.#follow(tracked);
    this.#openWherever(tracked);
  }

  #untrack(tracked: Tracked): void {
    tracked.subscription.dispose();
    this.#tracked.delete(tracked.doc.doc);
    for (const connection of this.#connections.values())
      this.#close(connection, tracked.doc.doc);
  }

  /** Hear the document's model, and only its current one. */
  #follow(tracked: Tracked): void {
    tracked.subscription.dispose();
    const source = tracked.doc.source;
    tracked.eol = source.getEOL();
    tracked.subscription = source.onDidChangeContent((change) => {
      if (this.#tracked.get(tracked.doc.doc) !== tracked) return;
      if (tracked.doc.source !== source) return;
      if (change.eol !== tracked.eol) {
        // The line ends changed (`:set editor.line_ending`): every line did.
        tracked.eol = change.eol;
        const all = source.getValue();
        this.#changed(tracked, [{ text: all }], endOf(all));
        return;
      }
      this.#changed(
        tracked,
        change.changes.map((one) => ({ range: one.range, text: one.text })),
      );
    });
  }

  /** `before`: the end of the text a whole-text change replaces. */
  #changed(
    tracked: Tracked,
    changes: readonly DocTextChange[],
    before?: { readonly lineNumber: number; readonly column: number },
  ): void {
    tracked.version += 1;
    this.#options.documentChanged?.(
      tracked.doc.doc,
      tracked.doc.file,
      tracked.version,
      changes.map((one) => ({
        text: one.text,
        range: one.range ?? {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: before?.lineNumber ?? 1,
          endColumn: before?.column ?? 1,
        },
      })),
    );
    for (const connection of this.#connections.values()) {
      const id = connection.open.get(tracked.doc.doc);
      if (id === undefined) continue;
      connection.rpc.notify("doc/change", {
        doc: id,
        version: tracked.version,
        changes,
      });
    }
  }

  #openWherever(tracked: Tracked): void {
    for (const connection of this.#connections.values()) {
      if (this.#wants(connection, tracked.doc)) this.#open(connection, tracked);
    }
  }

  #open(connection: Connection, tracked: Tracked): void {
    if (connection.rpc.closed) return;
    const { doc, file, language, source } = tracked.doc;
    const id = connection.nextId++;
    connection.open.set(doc, id);
    connection.byId.set(id, doc);
    const withheld = withheldFrom(connection, tracked.doc);
    connection.withheld.set(doc, withheld.join("\n"));
    connection.rpc.notify("doc/open", {
      doc: id,
      file,
      language,
      version: tracked.version,
      text: source.getValue(),
      eol: tracked.eol,
      ...(withheld.length === 0 ? {} : { withheld }),
    });
  }

  /**
   * The servers each host withholds the document from, sent where they
   * changed (`doc/withheld`): its gates are read again at each sync.
   */
  #sendWithheld(tracked: Tracked): void {
    for (const connection of this.#connections.values()) {
      const id = connection.open.get(tracked.doc.doc);
      if (id === undefined || connection.rpc.closed) continue;
      const withheld = withheldFrom(connection, tracked.doc);
      const key = withheld.join("\n");
      if (connection.withheld.get(tracked.doc.doc) === key) continue;
      connection.withheld.set(tracked.doc.doc, key);
      // Its features and diagnostics are the host's to send again.
      connection.rpc.notify("doc/withheld", { doc: id, withheld });
      this.#options.changed();
    }
  }

  #close(connection: Connection, doc: number): void {
    const id = connection.open.get(doc);
    if (id === undefined) return;
    connection.open.delete(doc);
    connection.byId.delete(id);
    connection.provides.delete(doc);
    connection.triggers.delete(doc);
    connection.diagnostics.delete(doc);
    connection.withheld.delete(doc);
    connection.standings.delete(doc);
    connection.rpc.notify("doc/close", { doc: id });
    this.#options.changed();
  }

  /**
   * The buffer a host's message names by its open id. One for an open that
   * has closed since crossed the `doc/close` (a server's last, empty
   * diagnostics): dropped, as a frame that crossed its port's end is. One
   * never given out is an anomaly.
   */
  #bufferOf(
    connection: Connection,
    id: number,
    name: string,
  ): number | undefined {
    const doc = connection.byId.get(id);
    if (doc !== undefined) return doc;
    if (!(Number.isInteger(id) && id >= 1 && id < connection.nextId)) {
      this.#options.anomaly(
        `${name} named document ${String(id)}, which the page never opened there`,
      );
    }
    return undefined;
  }

  #drop(connection: Connection): void {
    this.#connections.delete(connection.key);
    connection.rpc.close();
    this.#options.changed();
  }

  /** A `disconnected` host is asked for again, once per drop. */
  #reconnectIfDropped(): void {
    let ask = false;
    for (const [key, state] of this.#states) {
      if (state.state !== "disconnected" || this.#asked.has(key)) continue;
      this.#asked.add(key);
      ask = true;
    }
    if (ask) this.#options.reconnect();
  }
}

function takes(server: LspServerInfo, language: string): boolean {
  return server.languages.some((one) => one === "*" || one === language);
}

function merge(
  feature: RequestFeature,
  answers: readonly JsonValue[],
): unknown {
  switch (MERGE[feature]) {
    case "first":
      return answers[0];
    case "concat":
      return answers.flatMap((one) => one as readonly JsonValue[]);
    case "hover": {
      const hovers = answers.filter(
        (one) => one !== null,
      ) as unknown as Hover[];
      if (hovers.length === 0) return null;
      return {
        markdown: hovers.map((one) => one.markdown).join(HOVER_SEPARATOR),
        ...(hovers[0].range === undefined ? {} : { range: hovers[0].range }),
      } satisfies Hover;
    }
    case "inline":
      return {
        items: (answers as unknown as InlineCompletions[]).flatMap(
          (one) => one.items,
        ),
      } satisfies InlineCompletions;
    case "completion": {
      const lists = answers as unknown as Completion[];
      return {
        items: lists.flatMap((one) => one.items),
        incomplete: lists.some((one) => one.incomplete),
      } satisfies Completion;
    }
  }
}

/** A server's state for a buffer in a person's words. */
const SERVER_STATE_WORDS: Readonly<Record<LspServerRow["state"], string>> = {
  running: "実行中",
  starting: "起動中",
  stopping: "停止中",
  stopped: "停止",
  failed: "失敗",
  installing: "インストール中",
  off: "オフ",
  none: "未起動",
};

/** A host not (yet) connected to the page, in a person's words. */
const HOST_STATE_WORDS: Readonly<
  Record<ExtensionHostStateWire["state"], string>
> = {
  starting: "ホストを起動しています。言語サーバーはまだわかりません",
  running: "ホストは動いていますが、このページにはまだつながっていません",
  disconnected: "ホストとの接続が切れています。次の要求で起動し直します",
  down: "ホストは止まっています",
};

/** Where a server's gate is off for the document; `undefined`: it is on. */
function offOf(doc: HostDocument, server: LspServerInfo): string | undefined {
  if (server.enabledBy === undefined || doc.offBy === undefined)
    return undefined;
  return doc.offBy(server.enabledBy);
}

/** The servers of `connection` whose gate is off for `doc`, by name. */
function withheldFrom(connection: Connection, doc: HostDocument): string[] {
  return (connection.servers ?? [])
    .filter((server) => offOf(doc, server) !== undefined)
    .map((server) => server.name);
}

/** How a server stands for the buffer, as its status item's icon says it (`ServerItemState`). */
function serverState(
  one: LspServerRow,
  status: LspServerStatus | undefined,
  working: boolean,
): ServerItemState {
  if (status?.tone === "error" || one.state === "failed") return "error";
  if (
    one.state === "starting" ||
    one.state === "stopping" ||
    one.state === "installing" ||
    (one.state === "running" && working)
  )
    return "busy";
  if (status?.tone === "warning" || one.state === "none") return "warning";
  if (one.state === "off" || one.state === "stopped") return "off";
  return "serving";
}

/** `$/progress` as the status item says it: `Indexing: 12/40 40%`. */
function progressText(progress: LspProgress): string {
  return [
    progress.title,
    progress.message === undefined ? "" : `: ${progress.message}`,
    progress.percentage === undefined
      ? ""
      : ` ${String(Math.round(progress.percentage))}%`,
  ].join("");
}

/** The position after the last character of `text`. */
function endOf(text: string): {
  readonly lineNumber: number;
  readonly column: number;
} {
  const lines = text.split(/\r\n|\n/u);
  return {
    lineNumber: lines.length,
    column: (lines[lines.length - 1]?.length ?? 0) + 1,
  };
}
