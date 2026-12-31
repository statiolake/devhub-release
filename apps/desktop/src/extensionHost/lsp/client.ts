/**
 * The host's LSP client (`docs/language-servers.md`, "What the client does"):
 * the pages' `doc/*` and `lsp/*` on one side, the servers main names in
 * `host/configuration` on the other.
 */

import { sameJson } from "../../model/jsonValue.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { isRecord } from "../../model/record.js";
import {
  takesLanguage,
  type LspStanding,
} from "../../model/languageServerStanding.js";
import { failureText } from "../../model/failure.js";
import type {
  FeatureAnswer,
  Diagnostic,
  RequestFeature,
  WorkspaceEdit,
} from "../../model/languageRequests.js";
import { dirname } from "node:path";

import { isWithin } from "../../model/pathWithin.js";
import {
  type ProgramAsked,
  LSP_INLINE_EVENTS,
  type DocOpen,
  type LspDocStanding,
  type HostConfiguration,
  type HostLogLevel,
  type LspAllDiagnostics,
  type LspInfo,
  type LspRequest,
  type LspServerFailure,
  type LspServerInfo,
  type LspServers,
  type ProgramRefused,
  type RpcPeer,
  invalidParams,
} from "../../ipc/extensionHost.js";

import { CancellationTokenSource } from "./connection.js";
import {
  diagnosticsOf,
  fromLspRange,
  pathsOf,
  pathToUri,
  toLspRange,
  rpcErrorOf,
  uriToPath,
  workspaceEditOf,
  type Paths,
} from "./convert.js";
import { DocText } from "./docText.js";
import {
  programSettingsOf,
  type SettingsTree,
} from "../../model/workspaceSettings.js";
import { isServing, PartServers } from "./partServers.js";
import { setCapped } from "../../model/setCapped.js";
import { rootOf, serverKey } from "./roots.js";
import {
  LanguageServer,
  type Outbound,
  type ServedDoc,
  type ServerEvents,
} from "./server.js";
import { LspTrace } from "./trace.js";

/** How long a server's question waits for the person. */
const ASK_TIMEOUT_MS = 30 * 60_000;

export interface LspClientOptions {
  readonly configuration: Promise<HostConfiguration>;
  readonly outbound: Outbound;
  readonly now: () => number;
  readonly env: NodeJS.ProcessEnv;
  readonly log: (level: HostLogLevel, text: string) => void;
  /** For the LSP trace (`redactText`). */
  readonly redact?: (text: string) => string;
  /**
   * The UI host's: a Workspace's folder, asked of main. Given, the servers are
   * DevHub's.
   */
  readonly folderOf?: (workspaceId: WorkspaceId) => Promise<string | null>;
  readonly checkProgram: (
    asked: ProgramAsked,
  ) => Promise<ProgramRefused | undefined>;
  readonly failing: (failures: readonly LspServerFailure[]) => void;
  readonly wanted: (servers: readonly string[]) => void;
}

interface Page {
  readonly rpc: RpcPeer;
  /** What its messages wait for: with `folderOf`, `folder` too. */
  readonly ready: Promise<Ready>;
  /** Its Workspace's folder (`folderOf`), once known. */
  folder: string | null;
  readonly docs: Map<number, OpenDoc>;
  /**
   * Its documents in no mount of the container, which no server here can be
   * given: kept to say so.
   */
  readonly unmapped: Map<number, Pick<DocOpen, "file" | "language">>;
  /** What `lsp/standing` last said of each document, by id. */
  readonly said: Map<number, string>;
  readonly tokens: Map<number, { readonly cancel: CancellationTokenSource }>;
}

interface OpenDoc extends ServedDoc {
  readonly page: Page;
  readonly id: number;
  readonly servers: LanguageServer[];
  /**
   * The servers (by name) the page withholds it from
   * (`HostedServer.enabledBy`).
   */
  withheld: ReadonlySet<string>;
  readonly placed: WeakMap<HostedServer, Placement>;
}

/** Whether `config`'s server may serve `doc` and none of its name does yet. */
const lacks = (doc: OpenDoc, config: HostedServer): boolean =>
  !doc.withheld.has(config.name) &&
  !doc.servers.some((one) => one.name === config.name);

function leave(doc: OpenDoc, server: LanguageServer): void {
  const at = doc.servers.indexOf(server);
  if (at >= 0) doc.servers.splice(at, 1);
}

/** Where a server's documents go: its instance for a root, or none and why. */
type Placement =
  | { readonly kind: "root"; readonly root: string; readonly id: string }
  | { readonly kind: "none"; readonly reason: string };

export interface Ready {
  /** Main's answer; its servers replaced by `host/servers`. */
  configuration: HostConfiguration;
  readonly paths: Paths;
}

export class LspClient {
  readonly #options: LspClientOptions;
  readonly #ready: Promise<Ready>;
  #known: Ready | undefined;
  readonly #pages = new Set<Page>();
  readonly #servers = new Map<string, LanguageServer>();
  #suspended = false;
  /** The stops `suspend` began, awaited before `resume` starts them again. */
  #suspending: Promise<unknown> = Promise.resolve();
  readonly #trace: LspTrace;
  /**
   * By server name and path, the files outside the Workspace's folder that a
   * server named: the root of the instance that did last.
   */
  readonly #named = new Map<string, string>();
  /** Files said not to be in the container, once each. */
  readonly #unmapped = new Set<string>();
  /** On their way out (`#retire`), until their processes have ended. */
  readonly #retiring = new Set<LanguageServer>();
  #disposed = false;
  /** The instances (by id, each with its server's name) `:lsp stop` stopped. */
  readonly #stopped = new Map<string, string>();
  readonly #parts: PartServers;
  readonly #ofDevHub: boolean;
  #publishing = false;

  constructor(options: LspClientOptions) {
    this.#options = options;
    this.#ofDevHub = options.folderOf !== undefined;
    this.#trace = new LspTrace(options.redact);
    this.#ready = options.configuration.then((configuration) => {
      const ready = { configuration, paths: pathsOf(configuration.mounts) };
      this.#known = ready;
      return ready;
    });
    this.#ready.catch((failure: unknown) =>
      options.log(
        "error",
        `the host's configuration could not be had: ${failureText(failure)}`,
      ),
    );
    this.#parts = new PartServers({
      ready: this.#ready,
      instances: (name) => this.#instances(name),
      statusChanged: (server, serving) => {
        this.#serversChanged();
        if (!serving) return;
        for (const one of this.#instances(server))
          for (const doc of one.docs) this.#sendProvides(doc as OpenDoc);
      },
      log: options.log,
    });
  }

  /** `workspace` is the page's, which the UI host's `folderOf` is asked of. */
  attachPage(rpc: RpcPeer, workspaceId?: WorkspaceId): void {
    const folderOf = this.#options.folderOf;
    const page: Page = {
      rpc,
      docs: new Map(),
      unmapped: new Map(),
      said: new Map(),
      tokens: new Map(),
      folder: null,
      ready:
        folderOf === undefined || workspaceId === undefined
          ? this.#ready
          : Promise.all([
              this.#ready,
              folderOf(workspaceId).catch((failure: unknown) => {
                this.#options.log(
                  "warn",
                  `the folder of ${workspaceId} could not be had, so its servers are told none: ${failureText(failure)}`,
                );
                return null;
              }),
            ]).then(([ready, folder]) => {
              page.folder = folder;
              return ready;
            }),
    };
    this.#pages.add(page);
    rpc.onClose(() => {
      this.#pages.delete(page);
      this.#trace.forget(rpc);
      for (const doc of [...page.docs.values()]) this.#close(doc);
      page.docs.clear();
      page.unmapped.clear();
      this.#publish();
    });
    const after = (f: (ready: Ready) => void): void => {
      void page.ready.then(
        (ready) => {
          if (!rpc.closed && !this.#disposed) f(ready);
        },
        () => undefined,
      );
    };
    rpc.handle("lsp/servers", async () => {
      await this.#ready;
      return this.#serversNow();
    });
    rpc.on("doc/open", (params) =>
      after((ready) => this.#open(page, ready, params)),
    );
    rpc.on("doc/change", (params) =>
      after(() => {
        const doc = this.#doc(page, params.doc, "doc/change");
        if (doc === undefined) return;
        doc.version = params.version;
        doc.text.apply(params.changes);
        const changes = params.changes.map((change) =>
          change.range === undefined
            ? { text: change.text }
            : { range: toLspRange(change.range), text: change.text },
        );
        for (const server of doc.servers) server.change(doc, changes);
      }),
    );
    rpc.on("doc/save", (params) =>
      after(() => {
        const doc = this.#doc(page, params.doc, "doc/save");
        if (doc !== undefined)
          for (const server of doc.servers) server.save(doc);
      }),
    );
    rpc.on("doc/withheld", (params) =>
      after((ready) => {
        const doc = this.#doc(page, params.doc, "doc/withheld");
        if (doc !== undefined) this.#withhold(ready, doc, params.withheld);
      }),
    );
    rpc.on("doc/close", (params) =>
      after(() => {
        page.said.delete(params.doc);
        if (page.unmapped.delete(params.doc)) return;
        const doc = this.#doc(page, params.doc, "doc/close");
        if (doc === undefined) return;
        page.docs.delete(params.doc);
        this.#close(doc);
        this.#publish();
      }),
    );
    rpc.on("lsp/inline", (params) =>
      after(() => {
        const doc = this.#doc(page, params.doc, "lsp/inline");
        const server = doc?.servers.find((one) => one.name === params.server);
        if (doc !== undefined && server === undefined) {
          this.#options.log(
            "warn",
            `the page told ${params.server} of an inline completion of ${doc.file.path}, which it does not serve`,
          );
          return;
        }
        server?.tellParts(LSP_INLINE_EVENTS[params.kind], {
          item: params.item,
          ...(params.acceptedLength === undefined
            ? {}
            : { acceptedLength: params.acceptedLength }),
        });
      }),
    );
    rpc.handle(
      "lsp/request",
      async <F extends RequestFeature>(
        params: LspRequest<F>,
      ): Promise<FeatureAnswer<F>> => {
        await page.ready;
        const doc = page.docs.get(params.doc);
        if (doc === undefined)
          throw invalidParams(
            `document ${String(params.doc)} is not open here`,
          );
        const server = doc.servers.find((one) => one.name === params.server);
        if (server === undefined)
          throw invalidParams(
            `${params.server} does not serve ${doc.file.path}`,
          );
        const call = { cancel: new CancellationTokenSource() };
        page.tokens.set(params.token, call);
        try {
          return await server.request(
            params.feature,
            doc,
            params.at,
            call.cancel.token,
          );
        } catch (failure: unknown) {
          throw rpcErrorOf(failure);
        } finally {
          page.tokens.delete(params.token);
          call.cancel.dispose();
        }
      },
    );
    rpc.on("lsp/cancel", ({ token }) => {
      const call = page.tokens.get(token);
      // The library sends `$/cancelRequest` once, however often it is asked.
      call?.cancel.cancel();
    });
    rpc.handle("lsp/info", async (): Promise<LspInfo> => {
      await this.#ready;
      return {
        servers: this.#serverInfos(),
        instances: [...this.#servers.values()].map((server) => server.info()),
      };
    });
    rpc.handle("lsp/restart", async ({ server }) => {
      const ready = await this.#ready;
      const chosen = this.#chosen(ready, server);
      await this.#startAgain(chosen);
      const again = [...this.#stopped].filter(
        ([, name]) => server === null || name === server,
      );
      for (const [id] of again) this.#stopped.delete(id);
      if (again.length > 0) this.#serveAll(ready);
      return {
        servers: unique([
          ...chosen.map((one) => one.name),
          ...again.map(([, name]) => name),
        ]),
      };
    });
    rpc.handle("lsp/stop", async ({ server }) => {
      const ready = await this.#ready;
      const chosen = this.#chosen(ready, server);
      for (const one of chosen) this.#stopped.set(this.#keyOf(one), one.name);
      await Promise.all(chosen.map((one) => this.#retire(one)));
      return { servers: unique(chosen.map((one) => one.name)) };
    });
    rpc.handle("lsp/allDiagnostics", async () => {
      const ready = await this.#ready;
      const files: LspAllDiagnostics["files"][number][] = [];
      for (const server of this.#servers.values()) {
        if (!this.#pagesOf(server).has(page)) continue;
        for (const path of server.diagnostics.keys()) {
          const diagnostics = this.#diagnosticsOf(server, path);
          if (diagnostics === undefined || diagnostics.length === 0) continue;
          files.push({
            file: ready.paths.fromServer(path),
            server: server.name,
            diagnostics,
          });
        }
      }
      return { files };
    });
    // Not after `ready`: a page's level comes first, so a server's start is
    // recorded when the page wants it from its start.
    rpc.on("lsp/trace/level", (level) => {
      this.#trace.level(rpc, level);
    });
    rpc.on("lsp/trace/clear", () => {
      this.#trace.clear();
    });
    rpc.handle("lsp/trace/read", () =>
      Promise.resolve({ streams: this.#trace.read() }),
    );
  }

  get #resting(): boolean {
    return this.#suspended || this.#disposed;
  }

  suspend(): void {
    if (this.#resting) return;
    this.#suspended = true;
    const servers = [...this.#servers.values()];
    this.#suspending = Promise.all(servers.map((one) => one.stop())).then(() =>
      this.#serversChanged(),
    );
  }

  resume(): void {
    if (!this.#suspended) return;
    this.#suspended = false;
    void this.#suspending.then(() => {
      for (const server of this.#servers.values()) this.#start(server);
    });
  }

  reconfigure(
    servers: readonly HostedServer[],
    problems?: readonly string[],
  ): void {
    void this.#ready.then(
      (ready) => {
        if (this.#disposed) return;
        const before = ready.configuration.servers;
        const { problems: _before, ...kept } = ready.configuration;
        ready.configuration = {
          ...kept,
          servers,
          ...(problems === undefined ? {} : { problems }),
        };
        const among = (
          list: readonly HostedServer[],
          one: HostedServer,
        ): boolean => list.some((each) => sameJson(each, one));
        for (const server of [...this.#servers.values()])
          if (!among(servers, server.config)) void this.#retire(server);
        const added = servers.filter((one) => !among(before, one));
        for (const doc of this.#docs()) {
          const configs = added.filter((one) =>
            takesLanguage(one, doc.language),
          );
          if (configs.length === 0) continue;
          this.#serve(ready, doc, configs);
          this.#sendProvides(doc);
        }
        this.#serversChanged();
      },
      () => undefined,
    );
  }

  setWorkspaceSettings(settings: SettingsTree, restart = false): void {
    void this.#ready.then(
      async (ready) => {
        if (this.#disposed) return;
        const before = programSettingsOf(ready.configuration.workspaceSettings);
        ready.configuration = {
          ...ready.configuration,
          workspaceSettings: settings,
        };
        // A program a server was started on is never changed under it.
        if (!sameJson(programSettingsOf(settings), before)) restart = true;
        if (!restart) {
          for (const server of this.#servers.values()) server.settingsChanged();
          return;
        }
        await this.#startAgain([...this.#servers.values()]);
      },
      () => undefined,
    );
  }

  recheck(): void {
    for (const server of this.#servers.values()) void server.recheck();
  }

  attachBroker(rpc: RpcPeer): void {
    this.#parts.attach(rpc);
  }

  dispose(): void {
    this.#disposed = true;
    for (const server of [...this.#servers.values(), ...this.#retiring])
      server.kill();
    this.#servers.clear();
  }

  // ---- documents ------------------------------------------------------------------

  #doc(page: Page, id: number, method: string): OpenDoc | undefined {
    const doc = page.docs.get(id);
    if (doc === undefined && !page.unmapped.has(id))
      this.#options.log(
        "warn",
        `the page sent ${method} for document ${String(id)}, which is not open`,
      );
    return doc;
  }

  #open(page: Page, ready: Ready, params: DocOpen): void {
    if (page.docs.has(params.doc)) {
      this.#options.log(
        "warn",
        `the page opened document ${String(params.doc)} twice`,
      );
      return;
    }
    const configs = serversOf(ready, params.language);
    const unavailable = configs.filter((one) => one.unavailable !== undefined);
    if (unavailable.length > 0)
      this.#options.wanted(unavailable.map((one) => one.name));
    const path = ready.paths.toServer(params.file);
    if (path === undefined) {
      page.unmapped.set(params.doc, {
        language: params.language,
        file: params.file,
      });
      if (configs.length > 0 && !this.#unmapped.has(params.file.path)) {
        this.#unmapped.add(params.file.path);
        this.#options.log(
          "warn",
          `${params.file.path} is in no mount of the container: ${configs.map((one) => one.name).join(", ")} cannot be given it`,
        );
      }
      this.#publish();
      return;
    }
    const doc: OpenDoc = {
      page,
      id: params.doc,
      file: params.file,
      path,
      uri: pathToUri(path),
      language: params.language,
      version: params.version,
      text: new DocText(params.text),
      servers: [],
      withheld: new Set(params.withheld ?? []),
      placed: new WeakMap(),
    };
    page.docs.set(params.doc, doc);
    this.#serve(ready, doc, configs);
    this.#publish();
  }

  /**
   * `doc` given to each of `configs`' servers it is placed with, started if
   * need be. A server made now is given every open document placed with it too,
   * so an instance `:lsp stop` stopped has its documents again.
   */
  #serve(ready: Ready, doc: OpenDoc, configs: readonly HostedServer[]): void {
    for (const config of configs) {
      if (config.installing !== undefined || !lacks(doc, config)) continue;
      const place = this.#placement(ready, config, doc);
      if (place.kind === "none") continue;
      if (config.untrusted !== undefined) {
        this.#options.wanted([config.name]);
        continue;
      }
      const made = !this.#servers.has(place.id);
      const server = this.#serverFor(ready, config, place);
      this.#join(server, doc);
      if (!made) continue;
      for (const other of this.#docs()) {
        if (
          other === doc ||
          !lacks(other, config) ||
          !takesLanguage(config, other.language)
        )
          continue;
        const there = this.#placement(ready, config, other);
        if (there.kind === "root" && there.id === place.id)
          this.#join(server, other);
      }
    }
  }

  #join(server: LanguageServer, doc: OpenDoc): void {
    // Two Workspaces on two machines may each have the same path.
    const same = sameUriDoc(doc, server);
    if (same !== undefined) {
      server.trace.system("devhub", sameUriText(doc, server));
      return;
    }
    doc.servers.push(server);
    server.open(doc);
    this.#foldersChanged(server);
    if (server.state === "running") {
      this.#sendProvides(doc);
      this.#sendDiagnostics(server, doc);
    }
  }

  #serveAll(ready: Ready): void {
    for (const doc of this.#docs()) {
      this.#serve(ready, doc, serversOf(ready, doc.language));
      this.#sendProvides(doc);
    }
    this.#publish();
  }

  /**
   * The servers withheld from `doc` are now `names`: it is closed on each newly
   * withheld one, its diagnostics and features gone from the page, and given to
   * each one freed.
   */
  #withhold(ready: Ready, doc: OpenDoc, names: readonly string[]): void {
    const before = doc.withheld;
    doc.withheld = new Set(names);
    for (const server of [...doc.servers]) {
      if (!doc.withheld.has(server.name)) continue;
      leave(doc, server);
      server.close(doc);
      this.#foldersChanged(server);
      this.#showDiagnostics(server, doc, []);
    }
    const freed = serversOf(ready, doc.language).filter(
      (one) => before.has(one.name) && !doc.withheld.has(one.name),
    );
    this.#serve(ready, doc, freed);
    this.#sendProvides(doc);
    this.#publish();
  }

  #close(doc: OpenDoc): void {
    for (const server of doc.servers) {
      server.close(doc);
      this.#foldersChanged(server);
    }
    doc.servers.length = 0;
  }

  /** The last folder stays while the server has none. */
  #foldersChanged(server: LanguageServer): void {
    if (!this.#ofDevHub) return;
    const folders = unique(
      [...server.docs].flatMap((one) => {
        const folder = (one as OpenDoc).page.folder;
        return folder === null ? [] : [folder];
      }),
    );
    if (folders.length > 0) server.setFolders(folders);
  }

  // ---- servers ---------------------------------------------------------------------

  /**
   * The one decision of a document's root, kept for the document (`placed`) so
   * `lsp/standing` says what was decided.
   */
  #placement(ready: Ready, config: HostedServer, doc: OpenDoc): Placement {
    const known = doc.placed.get(config);
    if (known !== undefined) return known;
    const devhub = this.#ofDevHub;
    const path = doc.path;
    const marked = devhub
      ? undefined
      : (this.#named.get(namedKey(config.name, path)) ??
        rootOf(path, config.rootMarkers));
    let place: Placement;
    if (!devhub && config.rootRequired && marked === undefined)
      place = {
        kind: "none",
        reason: `root_required: ${config.rootMarkers.join(", ")} のどれも ${dirname(path)} とその上のフォルダにありません`,
      };
    else {
      const root = devhub
        ? (doc.page.folder ?? dirname(path))
        : (marked ?? this.#folder(ready) ?? dirname(path));
      place = { kind: "root", root, id: this.#idOf(config.name, root) };
    }
    doc.placed.set(config, place);
    return place;
  }

  #serverFor(
    ready: Ready,
    config: HostedServer,
    place: Extract<Placement, { kind: "root" }>,
  ): LanguageServer {
    const { root, id } = place;
    const known = this.#servers.get(id);
    if (known !== undefined) {
      // A failed one is tried again only by `:lsp restart`.
      return known;
    }
    this.#stopped.delete(id);
    const link = this.#parts.link(config);
    const server = new LanguageServer({
      config,
      root,
      folder: this.#folder(ready) ?? root,
      workspaceSettings: () => ready.configuration.workspaceSettings,
      paths: this.#pathsOf(ready, config.name, root),
      events: this.#events,
      trace: this.#trace.ring(config.name, root),
      outbound: this.#options.outbound,
      now: this.#options.now,
      env: this.#options.env,
      checkProgram: (argv, programs) =>
        this.#options.checkProgram({
          server: config.name,
          root,
          argv,
          programs,
        }),
      ...(link === undefined ? {} : { link }),
    });
    this.#servers.set(id, server);
    this.#start(server);
    return server;
  }

  /**
   * `ready.paths` for one server, remembering the files outside the Workspace's
   * folder that it names (`#named`). One already open that waits for the trust
   * of its own root is given to it at once.
   */
  #pathsOf(ready: Ready, name: string, root: string): Paths {
    if (this.#ofDevHub) return ready.paths;
    return {
      ...ready.paths,
      fromServer: (path) => {
        const folder = this.#folder(ready);
        const key = namedKey(name, path);
        if (
          folder !== undefined &&
          !isWithin(path, folder) &&
          this.#named.get(key) !== root
        ) {
          setCapped(this.#named, key, root, NAMED_MOST);
          this.#freeWaiting(ready, name, path);
        }
        return ready.paths.fromServer(path);
      },
    };
  }

  #freeWaiting(ready: Ready, name: string, path: string): void {
    for (const doc of this.#docs()) {
      if (doc.path !== path) continue;
      const waiting = doc.servers.find(
        (one) => one.name === name && one.state === "untrusted",
      );
      if (waiting === undefined) continue;
      leave(doc, waiting);
      waiting.close(doc);
      doc.placed.delete(waiting.config);
      this.#serve(ready, doc, [waiting.config]);
      if (waiting.docs.size === 0) void this.#retire(waiting);
      this.#publish();
    }
  }

  /**
   * The one place that says whether a server may run now: not one let go of
   * meanwhile (`#retire`), and none while the Workspace is inactive (`resume`
   * starts those).
   */
  #start(server: LanguageServer): void {
    if (this.#resting) return;
    if (this.#servers.get(this.#keyOf(server)) !== server) return;
    server.start();
  }

  async #startAgain(servers: readonly LanguageServer[]): Promise<void> {
    await Promise.all(
      servers.map(async (server) => {
        await server.stop();
        this.#start(server);
      }),
    );
  }

  /** A server's key: (name, root), or the name alone for DevHub's. */
  #idOf(name: string, root: string): string {
    return serverKey(name, this.#ofDevHub ? undefined : root);
  }

  #keyOf(server: LanguageServer): string {
    return this.#idOf(server.name, server.root);
  }

  #instances(name: string): LanguageServer[] {
    return [...this.#servers.values()].filter((one) => one.name === name);
  }

  *#docs(): Generator<OpenDoc> {
    for (const page of this.#pages) yield* page.docs.values();
  }

  #folder(ready: Ready): string | undefined {
    const folder = ready.configuration.folder;
    return folder === null ? undefined : ready.paths.machineToServer(folder);
  }

  /** The servers `name` picks, every one when `null`. */
  #chosen(ready: Ready, name: string | null): LanguageServer[] {
    if (
      name !== null &&
      !ready.configuration.servers.some((one) => one.name === name)
    )
      throw invalidParams(`no server is named ${name} here`);
    return name === null ? [...this.#servers.values()] : this.#instances(name);
  }

  async #retire(server: LanguageServer): Promise<void> {
    const id = this.#keyOf(server);
    if (this.#servers.get(id) === server) this.#servers.delete(id);
    const docs = [...server.docs] as OpenDoc[];
    for (const doc of docs) leave(doc, server);
    this.#retiring.add(server);
    try {
      await server.stop();
    } finally {
      this.#retiring.delete(server);
    }
    for (const doc of docs) {
      this.#sendProvides(doc);
      this.#showDiagnostics(server, doc, []);
    }
    this.#serversChanged();
  }

  #serverInfos(): LspServerInfo[] {
    const servers = this.#known?.configuration.servers ?? [];
    return servers.map((config) => {
      const running = this.#instances(config.name);
      const failed = running.find((one) => one.state === "failed");
      const state: LspServerInfo["state"] =
        failed !== undefined
          ? "failed"
          : running.some((one) => one.state === "starting")
            ? "starting"
            : running.some((one) => one.state === "running")
              ? "running"
              : "idle";
      const message = failed?.message;
      const status = this.#parts.status(config.name);
      const ignored = this.#parts.ignored(config.name);
      return {
        name: config.name,
        languages: config.languages,
        from:
          config.source.kind === "settings"
            ? "settings"
            : config.source.repository,
        ...(config.enabledBy === undefined
          ? {}
          : { enabledBy: config.enabledBy }),
        ...(config.statusCommand === undefined
          ? {}
          : { statusCommand: config.statusCommand }),
        ...(config.statusPage === undefined
          ? {}
          : { statusPage: config.statusPage }),
        state,
        ...(message === undefined ? {} : { message }),
        ...(status === undefined ? {} : { status }),
        ...(ignored.length === 0
          ? {}
          : {
              ignored: ignored.map(([method, reason]) => ({ method, reason })),
            }),
      };
    });
  }

  /** What main was last told (`failing`), as JSON. */
  #failingSaid = "[]";

  #sayFailing(): void {
    if (this.#disposed) return;
    // One name under two roots fails for the same reason: said once.
    const failures = new Map<string, LspServerFailure>();
    for (const { name, failure } of this.#servers.values())
      if (failure !== undefined)
        failures.set(`${name}\0${failure.message}`, {
          server: name,
          ...failure,
        });
    const said = JSON.stringify([...failures.values()]);
    if (said === this.#failingSaid) return;
    this.#failingSaid = said;
    this.#options.failing([...failures.values()]);
  }

  #serversChanged(): void {
    this.#sayFailing();
    const now = this.#serversNow();
    for (const page of this.#pages) page.rpc.notify("lsp/serversChanged", now);
    this.#publish();
  }

  #serversNow(): LspServers {
    const unfollowed = new Set(
      [...this.#servers.values()].flatMap((one) => one.unfollowed ?? []),
    );
    const problems = [
      ...(this.#known?.configuration.problems ?? []),
      ...unfollowed,
    ];
    return {
      servers: this.#serverInfos(),
      ...(problems.length === 0 ? {} : { problems }),
    };
  }

  /**
   * `lsp/standing` to each page, for each document it changed for: once, after
   * everything of this turn that may have changed it.
   */
  #publish(): void {
    if (this.#publishing) return;
    this.#publishing = true;
    queueMicrotask(() => {
      this.#publishing = false;
      const ready = this.#known;
      if (ready === undefined || this.#disposed) return;
      for (const page of this.#pages) {
        if (page.rpc.closed) continue;
        const tell = (standing: LspDocStanding): void => {
          const text = JSON.stringify(standing.servers);
          if (page.said.get(standing.doc) === text) return;
          page.said.set(standing.doc, text);
          page.rpc.notify("lsp/standing", standing);
        };
        for (const doc of page.docs.values())
          tell({
            doc: doc.id,
            servers: serversOf(ready, doc.language).map((one) =>
              this.#standing(ready, one, doc),
            ),
          });
        for (const [id, doc] of page.unmapped)
          tell({
            doc: id,
            servers: serversOf(ready, doc.language).map((one) => ({
              name: one.name,
              state: "none" as const,
              reason: `${doc.file.path} はコンテナのどのマウントにもないため、コンテナの言語サーバーには渡せません`,
            })),
          });
      }
    });
  }

  #standing(ready: Ready, config: HostedServer, doc: OpenDoc): LspStanding {
    const name = config.name;
    if (config.installing !== undefined)
      return { name, state: "installing", reason: config.installing };
    if (doc.withheld.has(name))
      return {
        name,
        state: "off",
        reason: `この文書では ${config.enabledBy ?? "その設定"} が false です`,
      };
    const place = this.#placement(ready, config, doc);
    if (place.kind === "none")
      return { name, state: "none", reason: place.reason };
    if (config.untrusted !== undefined)
      return { name, state: "untrusted", reason: config.untrusted };
    const server = this.#servers.get(place.id);
    if (server === undefined)
      return this.#stopped.has(place.id)
        ? {
            name,
            state: "stopped",
            reason:
              ":lsp stop で止めました。:lsp restart か、この言語の文書を開くと起動し直します",
          }
        : // Not made: only a moment before `#serve` makes it, or past a
          // failure to make it, said in the host's log.
          {
            name,
            state: "none",
            reason: "この文書のためにはまだ起動していません",
          };
    const instance = {
      root: server.root,
      ...(server.pid === undefined ? {} : { pid: server.pid }),
      documents: server.docs.size,
      restarts: server.restarts,
    };
    if (!doc.servers.includes(server)) {
      const same = sameUriDoc(doc, server);
      return {
        name,
        state: "none",
        reason:
          same === undefined
            ? "この文書は渡されていません"
            : sameUriText(doc, server),
        ...instance,
      };
    }
    switch (server.state) {
      case "failed":
        return {
          name,
          state: "failed",
          ...(server.message === undefined ? {} : { reason: server.message }),
          ...instance,
        };
      case "untrusted":
        return {
          name,
          state: "untrusted",
          ...(server.message === undefined ? {} : { reason: server.message }),
          ...(server.waitsFor === null ? {} : { folder: server.waitsFor }),
          ...instance,
        };
      case "stopping":
        return this.#suspended
          ? {
              name,
              state: "stopped",
              reason:
                "ワークスペースが非アクティブなので止めています。アクティブになると起動し直します",
              ...instance,
            }
          : { name, state: "stopping", ...instance };
      case "starting":
        return {
          name,
          state: "starting",
          ...(server.message === undefined
            ? {}
            : { reason: server.message, late: true as const }),
          ...instance,
        };
      case "running": {
        const status = this.#parts.status(name);
        if (status !== undefined && !isServing(status))
          return {
            name,
            state: "off",
            reason: `拡張機能が止めています: ${status.text}${status.detail === undefined ? "" : ` (${status.detail})`}`,
            ...instance,
          };
        return {
          name,
          state: "running",
          ...(config.disable.length === 0
            ? {}
            : { reason: `disable: ${config.disable.join(", ")}` }),
          ...instance,
        };
      }
    }
  }

  #sendProvides(doc: OpenDoc): void {
    doc.page.rpc.notify("lsp/provides", {
      doc: doc.id,
      servers: doc.servers
        .map((server) => {
          const triggers = server.triggers();
          const serving = isServing(this.#parts.status(server.name));
          return {
            name: server.name,
            features: serving ? server.features() : [],
            ...(Object.keys(triggers).length > 0 ? { triggers } : {}),
          };
        })
        .filter((one) => one.features.length > 0),
    });
  }

  /** `undefined`, said in the trace, when they cannot be read. */
  #diagnosticsOf(
    server: LanguageServer,
    path: string,
  ): Diagnostic[] | undefined {
    try {
      return diagnosticsOf(server.diagnostics.get(path) ?? []);
    } catch (failure: unknown) {
      server.trace.system(
        "anomaly",
        `diagnostics of ${path} that cannot be read: ${failureText(failure)}`,
      );
      return undefined;
    }
  }

  #sendDiagnostics(server: LanguageServer, doc: OpenDoc): void {
    const diagnostics = this.#diagnosticsOf(server, doc.path);
    if (diagnostics !== undefined)
      this.#showDiagnostics(server, doc, diagnostics);
  }

  #showDiagnostics(
    server: LanguageServer,
    doc: OpenDoc,
    diagnostics: readonly Diagnostic[],
  ): void {
    doc.page.rpc.notify("lsp/diagnostics", {
      doc: doc.id,
      server: server.name,
      diagnostics,
    });
  }

  /**
   * The pages holding one of the server's documents, else every page: one
   * Workspace's message is not another's.
   */
  #pagesOf(server: LanguageServer): ReadonlySet<Page> {
    const pages = new Set<Page>();
    for (const doc of server.docs) pages.add((doc as OpenDoc).page);
    return pages.size > 0 ? pages : this.#pages;
  }

  #pageOf(server: LanguageServer): Page | undefined {
    for (const doc of server.docs) return (doc as OpenDoc).page;
    return this.#pages.values().next().value;
  }

  readonly #events: ServerEvents = {
    changed: () => this.#serversChanged(),
    provides: (server) => {
      for (const doc of server.docs) this.#sendProvides(doc as OpenDoc);
    },
    diagnostics: (server, path) => {
      for (const doc of server.docs)
        if (doc.path === path) this.#sendDiagnostics(server, doc as OpenDoc);
    },
    message: (server, severity, message) => {
      for (const page of this.#pagesOf(server))
        page.rpc.notify("lsp/message", {
          server: server.name,
          severity,
          text: message,
        });
    },
    progress: (server, progress) => {
      for (const page of this.#pagesOf(server))
        page.rpc.notify("lsp/progress", { server: server.name, ...progress });
    },
    ask: async (server, severity, message, actions) => {
      const page = this.#pageOf(server);
      if (page === undefined) return null;
      const { choice } = await page.rpc.request(
        "lsp/ask",
        { server: server.name, severity, text: message, actions },
        ASK_TIMEOUT_MS,
      );
      return choice;
    },
    showDocument: async (server, params) => {
      const page = this.#pageOf(server);
      const ready = this.#known;
      if (page === undefined || ready === undefined || !isRecord(params))
        return false;
      const uri = params["uri"];
      if (typeof uri !== "string") return false;
      const path = params["external"] === true ? undefined : uriToPath(uri);
      const selection = params["selection"];
      const { success } = await page.rpc.request(
        "lsp/showDocument",
        {
          server: server.name,
          target:
            path === undefined
              ? { kind: "external", uri }
              : {
                  kind: "file",
                  file: this.#pathsOf(
                    ready,
                    server.name,
                    server.root,
                  ).fromServer(path),
                },
          ...(isRecord(selection)
            ? { selection: fromLspRange(selection) }
            : {}),
          takeFocus: params["takeFocus"] === true,
        },
        ASK_TIMEOUT_MS,
      );
      return success;
    },
    applyEdit: async (server, params) => {
      const page = this.#pageOf(server);
      const ready = this.#known;
      if (page === undefined || ready === undefined || !isRecord(params))
        return {
          applied: false,
          failureReason: "no Editor page is there to apply it",
        };
      let edit: WorkspaceEdit;
      try {
        // Nothing was asked: what it was last sent is the newest it can have
        // made this for.
        edit = workspaceEditOf(params["edit"], ready.paths, server.versions());
      } catch (failure: unknown) {
        return { applied: false, failureReason: failureText(failure) };
      }
      return page.rpc.request(
        "lsp/applyEdit",
        {
          server: server.name,
          ...(typeof params["label"] === "string"
            ? { label: params["label"] }
            : {}),
          edit,
        },
        ASK_TIMEOUT_MS,
      );
    },
  };
}

/** Past it the oldest is placed as any file is. */
const NAMED_MOST = 10_000;

function namedKey(name: string, path: string): string {
  return `${name}\0${path}`;
}

/** Another document of `doc`'s URI, which `server` has already. */
const sameUriDoc = (
  doc: ServedDoc,
  server: LanguageServer,
): ServedDoc | undefined =>
  [...server.docs].find((one) => one.uri === doc.uri && one !== doc);

function sameUriText(doc: ServedDoc, server: LanguageServer): string {
  return `${doc.file.path} は別のワークスペースのエディタでも開いています。${server.name} が受け持つ文書はパスごとに 1 つで、先に開いたほうだけを渡しています`;
}

function serversOf({ configuration }: Ready, language: string): HostedServer[] {
  return configuration.servers.filter((one) => takesLanguage(one, language));
}

function unique(names: readonly string[]): string[] {
  return [...new Set(names)];
}
