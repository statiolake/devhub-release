/**
 * The Editor page's half of the extension hosts' mesh (`docs/extensions.md`,
 * "Hosts and the one RPC").
 *
 * Pure: no Monaco and no bridge. The controller gives it the documents and the
 * ports; `languageFeatures.ts` makes the core's port of it.
 */

import type { Pos } from "../../../../../packages/extension-api/devhub";
import { isWhole } from "../../model/wholeNumber";
import type { Eol } from "../../model/eol";
import { type TextBuffer, type Disposable } from "../core/buffer";
import { endOfText } from "../core/cursors";
import { FEATURE_WORDS, type PendingAnswer } from "../core/languageFeatures";
import { sameFile, type FileRef } from "../../model/workspaceFile";
import {
  type DocOpen,
  EXTENSION_HOST_PORT_MESSAGE,
  type HostTrace,
  rolesText,
  describePeer,
  LSP_SERVERS_TIMEOUT_MS,
  RpcPeer,
  type DocTextChange,
  type ExtensionHostEndWire,
  type ExtensionHostStateWire,
  type LspApplied,
  type LspApplyEdit,
  type LspAsk,
  type LspTriggers,
  type LspInlineEvent,
  type LspMessage,
  type LspServers,
  type LspShowDocument,
  type LspTraceLevel,
  type RpcChannel,
  PAGE_REQUEST_TIMEOUT_MS,
  endKey,
} from "../../ipc/extensionHost";
import { Refusal } from "../../model/refusal";
import { fromServer, MERGE, mergeAnswers } from "./hostAnswers";
import {
  HostStanding,
  offOf,
  serversUnsaid,
  wants,
  workspaceFirst,
  type HostConnection,
} from "./hostStanding";
import {
  sortDiagnostics,
  type FeatureAnswer,
  type Diagnostic,
  type Feature,
  type RequestAt,
  type RequestFeature,
  type TriggeredFeature,
  type FileDiagnostics,
} from "../../model/languageRequests";
import type { LspTraceStore } from "./lspTrace/store";
import type { EditorController } from "./controller";

/**
 * Every Editor's and every page host's ends arrive at the document, marked with
 * whose they are: `take` hears the region `instance`'s.
 */
export function onExtensionHostEnd(
  instance: number,
  take: (end: ExtensionHostEndWire, channel: RpcChannel) => void,
): void {
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as {
      readonly type?: unknown;
      readonly instance?: unknown;
      readonly end?: ExtensionHostEndWire;
    } | null;
    if (event.source !== window || data?.type !== EXTENSION_HOST_PORT_MESSAGE)
      return;
    if (data.instance !== instance) return;
    const port = event.ports[0];
    if (port === undefined || data.end === undefined)
      throw new Error("an extension host's end came without its port");
    take(data.end, channelOfMessagePort(port));
  });
}

/**
 * Chromium says a port's end with its `close` event, when the other end is
 * closed or its process is gone.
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

/** The buffer's model, as the core reads it. */
export type HostDocSource = Pick<
  TextBuffer,
  "getValue" | "getEOL" | "onDidChangeContent"
>;

/**
 * A buffer's text as its file is, for the hosts: its lines each ended, the
 * last one too. A server reads a file, and one that checks the final line end
 * (W292, eslint's `eol-last`) is told there is one. It is always there, also
 * where `:w` leaves it out (`files.ts` `writtenText`: a file read with none,
 * `editor.fix_end_of_line` off; an empty one): what `:w` writes changes with
 * settings, which a server is told of by no change of the text. Its changes
 * are the buffer's, which never reach past its last line, so the final line
 * end stays where it is; an edit a server makes through it: `core/buffer.ts`
 * `fromDocument`.
 */
export function asFileText(source: HostDocSource): HostDocSource {
  return {
    getValue: () => source.getValue() + source.getEOL(),
    getEOL: () => source.getEOL(),
    onDidChangeContent: (listener) => source.onDidChangeContent(listener),
  };
}

export interface HostDocument {
  readonly doc: number;
  readonly file: FileRef;
  readonly language: string;
  readonly source: HostDocSource;
  /**
   * A server's gate (`LspServerInfo.enabledBy`) resolved for this buffer:
   * `undefined` while it is on, else where it is set `false` (`buffer`,
   * `typescript, editor-settings.toml`). Absent: every gate is open.
   */
  readonly offBy?: (key: string) => string | undefined;
}

export interface PageHostsOptions {
  reconnect(): void;
  /** Something a host sent that the page cannot take: said, never dropped. */
  anomaly(text: string): void;
  readonly report: EditorController["report"];
  /** Servers, states, or what is provided or diagnosed changed. */
  changed(): void;
  /** Milliseconds a request may wait at most (the core's deadlines are shorter). */
  readonly requestTimeoutMs?: number;
  ui(rpc: RpcPeer): void;
  readonly servers: PageServerPorts;
  /** A new end's record is read again. */
  readonly traceEntries?: LspTraceStore["entries"];
  traceConnected?(host: string): void;
  /** `changes` have each its range, a whole text's the old text's extent. */
  documentChanged?(
    doc: number,
    file: FileRef,
    version: number,
    changes: readonly Required<DocTextChange>[],
  ): void;
}

export interface PageServerPorts {
  message(message: LspMessage): void;
  /** The answer is the action chosen, or `null`. */
  ask(ask: LspAsk): Promise<number | null>;
  showDocument(show: LspShowDocument): Promise<boolean>;
  applyEdit(edit: LspApplyEdit): Promise<LspApplied>;
}

interface Connection extends HostConnection {
  readonly generation: number;
  readonly rpc: RpcPeer;
  /** Each open buffer's id for this open. */
  readonly open: Map<number, number>;
  readonly byId: Map<number, number>;
  /** The next open's id: every id below it was given out on this port. */
  nextId: number;
  /** By document, then by server, as are `triggers` and `diagnostics`. */
  readonly provides: Map<number, Map<string, ReadonlySet<Feature>>>;
  readonly triggers: Map<number, Map<string, LspTriggers>>;
  readonly diagnostics: Map<number, Map<string, readonly Diagnostic[]>>;
  /** Per open document, the servers it is withheld from, as last sent. */
  readonly withheld: Map<number, string>;
}

interface Tracked {
  doc: HostDocument;
  version: number;
  eol: Eol;
  subscription: Disposable;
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
  readonly standing: HostStanding;
  #nextToken = 1;
  /** Told each host, and each new end first. */
  #traceLevel: LspTraceLevel = { on: false, full: [] };

  constructor(options: PageHostsOptions) {
    this.#options = options;
    this.standing = new HostStanding({
      connections: this.#connections,
      states: this.#states,
      document: (doc) => this.#tracked.get(doc)?.doc,
    });
  }

  // ---- ends and states -------------------------------------------------------------

  connect(end: ExtensionHostEndWire, channel: RpcChannel): void {
    const ui = end.peer.kind === "ui";
    const key = endKey(end.peer);
    const newest = this.#generations.get(key);
    if (newest !== undefined && newest >= end.generation) {
      // Crossed a newer end on the way: never used.
      channel.close();
      return;
    }
    this.#generations.set(key, end.generation);
    const old = this.#connections.get(key);
    if (old !== undefined) this.#drop(old);
    const name = describePeer(end.peer);
    const rpc = new RpcPeer(channel, {
      name,
      anomaly: (text) => this.#options.anomaly(text),
      timeoutMs: this.#options.requestTimeoutMs ?? PAGE_REQUEST_TIMEOUT_MS,
    });
    const connection: Connection = {
      key,
      generation: end.generation,
      ui,
      toolchain:
        end.peer.kind === "host" && end.peer.roles.includes("toolchain"),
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
    const servers = (said: LspServers): void => {
      this.#servers(connection, said);
    };
    rpc.on("lsp/serversChanged", servers);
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
    rpc
      .request("lsp/servers", null, LSP_SERVERS_TIMEOUT_MS)
      .then(servers, (failure: unknown) => {
        // A port replaced or closed meanwhile is no fault of the host's.
        if (rpc.closed) return;
        const notice = serversUnsaid(name, failure);
        // `:lsp info` and the status item say it as long as it holds.
        this.#servers(connection, {
          servers: [],
          problems: [notice.summary],
        });
        this.#options.report(notice);
      });
  }

  state(state: ExtensionHostStateWire): void {
    const key = rolesText(state.roles);
    this.#states.set(key, state);
    if (state.state !== "disconnected") this.#asked.delete(key);
    this.#options.changed();
  }

  // ---- documents --------------------------------------------------------------------

  /** `docs` are all of them: one not named is closed. */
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
        !sameFile(tracked.doc.file, doc.file)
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

  saved(doc: number): void {
    for (const connection of this.#connections.values()) {
      const id = connection.open.get(doc);
      if (id !== undefined) connection.rpc.notify("doc/save", { doc: id });
    }
  }

  sent(
    doc: number,
  ): Pick<DocOpen, "text" | "version" | "language"> | undefined {
    const tracked = this.#tracked.get(doc);
    return (
      tracked && {
        text: tracked.doc.source.getValue(),
        version: tracked.version,
        language: tracked.doc.language,
      }
    );
  }

  version(doc: number): number | undefined {
    return this.#tracked.get(doc)?.version;
  }

  // ---- features ---------------------------------------------------------------------

  provides(doc: number, feature: Feature): boolean {
    return this.#providers(doc, feature).length > 0;
  }

  triggerCharacters(doc: number, feature: TriggeredFeature): readonly string[] {
    const all = new Set<string>();
    for (const { connection, server } of this.#providers(doc, feature)) {
      for (const one of connection.triggers.get(doc)?.get(server)?.[feature] ??
        [])
        all.add(one);
    }
    return [...all];
  }

  /** An item no host serves now is dropped: the host went with its items. */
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

  diagnostics(doc: number): readonly Diagnostic[] {
    const all: Diagnostic[] = [];
    for (const connection of workspaceFirst(this.#connections)) {
      for (const list of connection.diagnostics.get(doc)?.values() ?? [])
        all.push(...list);
    }
    return sortDiagnostics(all);
  }

  /**
   * One entry per server and file, as they come (`joinFileDiagnostics` joins
   * and sorts them).
   */
  async allDiagnostics(): Promise<readonly FileDiagnostics[]> {
    this.#reconnectIfDropped();
    const answers = await Promise.all(
      workspaceFirst(this.#connections)
        .filter((connection) => !connection.rpc.closed)
        .map((connection) =>
          connection.rpc.request("lsp/allDiagnostics", null),
        ),
    );
    return answers.flatMap(({ files }) => files);
  }

  // ---- :lsp --------------------------------------------------------------------

  /** Done on every host that has the server (all of them for `null`). */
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

  /** An unknown name is an error. */
  knowsServer(server: string): void {
    this.#hostsOf(server);
  }

  serverNames(): readonly string[] {
    const names = new Set<string>();
    for (const connection of this.#connections.values())
      for (const one of connection.servers ?? []) names.add(one.name);
    return [...names].sort();
  }

  traceLevel(level: LspTraceLevel): void {
    this.#traceLevel = level;
    for (const connection of this.#connections.values())
      if (!connection.rpc.closed)
        connection.rpc.notify("lsp/trace/level", level);
  }

  /** Every host's record, or `host`'s alone. */
  async traceRead(
    host: string | undefined,
    failed: (failure: unknown) => void,
  ): Promise<readonly HostTrace[]> {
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

  traceClear(): void {
    for (const connection of this.#connections.values())
      if (!connection.rpc.closed)
        connection.rpc.notify("lsp/trace/clear", null);
  }

  /** Every host for `null`; none is an error. */
  #hostsOf(server: string | null): Connection[] {
    const hosts = [...this.#connections.values()].filter(
      (connection) =>
        server === null ||
        (connection.servers ?? []).some((one) => one.name === server),
    );
    if (server !== null && hosts.length === 0)
      throw new Refusal(`ここに ${server} という言語サーバーはありません`);
    return hosts;
  }

  /** The caller asks `provides` first: with no server for `feature` this throws. */
  request<F extends RequestFeature>(
    doc: number,
    feature: F,
    at: RequestAt<F>,
  ): PendingAnswer<FeatureAnswer<F>> {
    this.#reconnectIfDropped();
    let providers = this.#providers(doc, feature);
    if (providers.length === 0)
      throw new Error(`page hosts: no server provides ${feature} here`);
    // A command, and a completion item to resolve, go back to the server that offered it.
    if ("server" in at) {
      const { server } = at;
      providers = providers.filter((one) => one.server === server);
      if (providers.length === 0)
        throw new Error(
          `page hosts: ${String(server)} does not serve this buffer`,
        );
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
          at,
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
        const answers: FeatureAnswer<F>[] = [];
        let failure: unknown;
        results.forEach((result, i) => {
          if (result.status !== "fulfilled") failure ??= result.reason;
          else {
            const { connection, server } = providers[i];
            answers.push(
              fromServer(feature, result.value, {
                server,
                resolves:
                  connection.provides
                    .get(doc)
                    ?.get(server)
                    ?.has("completionResolve") === true,
              }),
            );
          }
        });
        if (answers.length === 0) throw failure;
        return mergeAnswers(feature, answers);
      },
    );
    // A late answer after a cancel is nobody's: it is ignored.
    merged.catch(() => undefined);
    return {
      server: providers.map((one) => one.server).join(", "),
      what: FEATURE_WORDS[feature],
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

  // ---- inside -----------------------------------------------------------------------

  #providers(doc: number, feature: Feature): Provider[] {
    const found: Provider[] = [];
    for (const connection of workspaceFirst(this.#connections)) {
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
      const want = wants(connection, tracked.doc);
      const open = connection.open.has(tracked.doc.doc);
      if (want && !open) this.#open(connection, tracked);
      else if (!want && open) this.#close(connection, tracked.doc.doc);
      else if (open) this.#sendWithheld(tracked);
    }
    this.#options.changed();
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
    before?: Pos,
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
      if (wants(connection, tracked.doc)) this.#open(connection, tracked);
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
   * The gates are read again at each sync, so what is withheld is sent only
   * where it changed.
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
    if (!(isWhole(id, 1) && id < connection.nextId)) {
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

function withheldFrom(connection: Connection, doc: HostDocument): string[] {
  return (connection.servers ?? [])
    .filter((server) => offOf(doc, server) !== undefined)
    .map((server) => server.name);
}

/** `id` is the document's number at that host. */
interface Provider {
  readonly connection: Connection;
  readonly server: string;
  readonly id: number;
}

const endOf = (text: string): Pos =>
  endOfText(text, { lineNumber: 1, column: 1 });
