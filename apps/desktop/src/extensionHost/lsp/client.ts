/**
 * The host's LSP client (`docs/editor-extensions.md`, "What the client
 * does"): the page's `doc/*` and `lsp/*` on one side, its servers on the
 * other.
 *
 * - **Its servers** are the ones main names in `host/configuration`: the
 *   settings' (`[editor.language_servers]`), and a part's, each
 *   with its `source`. Until main has answered, every page message waits
 *   for it, in order.
 * - **One server per (name, root).** A document of one of its languages
 *   starts it under the root its markers find (the nearest ancestor of the
 *   file holding one; else the Workspace's folder, as the server names it).
 *   It stops 1 minute after its last document closes.
 * - **The UI host's** (`folderOf` given): the `ui` parts' servers are
 *   DevHub's, one per name, fed by every Editor page, the paths as each
 *   page has them; each is told the folders of the Workspaces holding its
 *   documents, and one path from two pages is given the first only.
 * - **Documents** are named by the page's id, per page port; the host keeps
 *   each one's text (`DocText`) so a server started again is given it whole.
 *   A file no mount holds is not sent to a server in a container: said.
 * - **Server → client**: `showMessage`, progress, a question, a document to
 *   show and an edit to apply go to the page (`lsp/message`,
 *   `lsp/progress`, `lsp/ask`, `lsp/showDocument`, `lsp/applyEdit`).
 * - **The LSP trace** (`trace.ts`): each server's record, its messages
 *   while a page wants them (`lsp/trace/level`), its log messages, stderr
 *   and process always; a page reads it (`lsp/trace/read`) and hears what
 *   is added (`lsp/trace/entries`).
 */

import { existsSync, opendirSync, type Dir } from "node:fs";
import { dirname, join } from "node:path";

import {
  LSP_INLINE_EVENTS,
  RpcError,
  isRootMarkerGlob,
  RPC_ERRORS,
  type DocFile,
  type HostConfiguration,
  type HostLogLevel,
  type JsonValue,
  type LspAllDiagnostics,
  type LspDiagnostic,
  type LspInfo,
  type LspRequestFeature,
  type LspServerConfigWire,
  type LspServerInfo,
  type LspServerStatus,
  type RpcPeer,
} from "../../ipc/extensionHost.js";
import { LSPErrorCodes } from "vscode-languageserver-protocol/node";

import { CancellationTokenSource, ResponseError } from "./connection.js";
import {
  AnswerError,
  diagnosticsOf,
  fromLspRange,
  pathsOf,
  pathToUri,
  toLspRange,
  uriToPath,
  workspaceEditOf,
  type Paths,
} from "./convert.js";
import { DocText } from "./docText.js";
import type { LspPartHooks } from "../../ipc/extensionBroker.js";
import { programSettingsOf, type ProgramSetting } from "./interpreters.js";
import {
  LanguageServer,
  globRegex,
  type PartHookSet,
  type PartLink,
  type Outbound,
  type ServedDoc,
  type ServerEvents,
} from "./server.js";
import { LspTrace } from "./trace.js";

/** How long a server's question waits for the person. */
const ASK_TIMEOUT_MS = 30 * 60_000;

export interface LspClientOptions {
  /** Main's answer to `host/configuration`. */
  readonly configuration: Promise<HostConfiguration>;
  readonly outbound: Outbound;
  readonly now: () => number;
  readonly env: NodeJS.ProcessEnv;
  /** To main's log. */
  readonly log: (level: HostLogLevel, text: string) => void;
  /** Secrets known by value (the broker's), replaced in the LSP trace. */
  readonly redact?: (text: string) => string;
  /**
   * The UI host's: a Workspace's folder, asked of main. Given, the
   * servers are DevHub's — one per name, fed by every Editor page, told
   * the folder of each Workspace holding one of their documents — rather
   * than one per (name, root) of one Workspace.
   */
  readonly folderOf?: (workspace: string) => Promise<string | null>;
  /**
   * Whether a server's program may run, asked of main just before each
   * spawn (`host/program`): why not, or `undefined`.
   */
  readonly checkProgram: (
    server: string,
    argv: readonly string[],
    programs: readonly ProgramSetting[],
  ) => Promise<string | undefined>;
}

interface Page {
  readonly rpc: RpcPeer;
  /** The configuration, and with `folderOf` its Workspace's folder: what its messages wait for. */
  readonly ready: Promise<Ready>;
  /** Its Workspace's folder (`folderOf`), once known. */
  folder: string | null;
  readonly docs: Map<number, OpenDoc>;
  /** `lsp/request` tokens: each one's cancellation (`$/cancelRequest`). */
  readonly tokens: Map<number, { readonly cancel: CancellationTokenSource }>;
}

interface OpenDoc extends ServedDoc {
  readonly page: Page;
  readonly id: number;
  readonly servers: LanguageServer[];
  /**
   * The servers (by name) the page withholds it from: their `enabledBy`
   * setting is `false` for it (`doc/open`'s `withheld`, `doc/withheld`).
   * It is not given to them, so nothing is asked of them for it.
   */
  withheld: ReadonlySet<string>;
}

interface Ready {
  /** Main's answer; its servers replaced by `host/servers`. */
  configuration: HostConfiguration;
  readonly paths: Paths;
}

/** How long a part's server's start waits for the broker's port. */
const BROKER_WAIT_MS = 30_000;
/** How long its launch may take: the part may start, and its approval wait on the person. */
const LAUNCH_TIMEOUT_MS = 10 * 60_000;

export class LspClient {
  readonly #options: LspClientOptions;
  readonly #ready: Promise<Ready>;
  #known: Ready | undefined;
  readonly #pages = new Set<Page>();
  readonly #servers = new Map<string, LanguageServer>();
  /**
   * Its Workspace is inactive (`host/suspend`): every server
   * is stopped, its documents kept, and a new one is not started.
   */
  #suspended = false;
  /** The stops `suspend` began, awaited before `resume` starts them again. */
  #suspending: Promise<unknown> = Promise.resolve();
  /** Every server's record (`trace.ts`). */
  readonly #trace: LspTrace;
  /** Files said not to be in the container, once each. */
  readonly #unmapped = new Set<string>();
  #disposed = false;
  /** The UI host's port, the broker's: a part's servers' way to their parts. */
  #broker: RpcPeer | undefined;
  /** What the parts hear, answer and hook, by server name (the broker's set). */
  readonly #partHooks = new Map<string, PartHookSet>();
  /** Launches waiting for the broker's port. */
  readonly #brokerWaiters: ((rpc: RpcPeer) => void)[] = [];
  /** What a server's part says of it (`languages.setStatus`), by server name. */
  readonly #partStatus = new Map<string, LspServerStatus>();

  constructor(options: LspClientOptions) {
    this.#options = options;
    this.#trace = new LspTrace(options.redact);
    this.#ready = options.configuration.then((configuration) => {
      const ready = { configuration, paths: pathsOf(configuration.mounts) };
      this.#known = ready;
      return ready;
    });
    this.#ready.catch((failure: unknown) =>
      options.log(
        "error",
        `the host's configuration could not be had: ${text(failure)}`,
      ),
    );
  }

  /** A page's port: its documents and its requests; `workspace` the page's (the UI host's `folderOf` asks it). */
  attachPage(rpc: RpcPeer, workspace?: string): void {
    const folderOf = this.#options.folderOf;
    const page: Page = {
      rpc,
      docs: new Map(),
      tokens: new Map(),
      folder: null,
      ready:
        folderOf === undefined || workspace === undefined
          ? this.#ready
          : Promise.all([
              this.#ready,
              folderOf(workspace).catch((failure: unknown) => {
                this.#options.log(
                  "warn",
                  `the folder of ${workspace} could not be had, so its servers are told none: ${text(failure)}`,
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
      return { servers: this.#serverInfos() };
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
        const doc = this.#doc(page, params.doc, "doc/close");
        if (doc === undefined) return;
        page.docs.delete(params.doc);
        this.#close(doc);
      }),
    );
    // An inline completion item shown or partly accepted: to the
    // parts of its server's extension that listen.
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
    rpc.handle("lsp/request", async (params) => {
      await page.ready;
      const doc = page.docs.get(params.doc);
      if (doc === undefined)
        throw new RpcError({
          code: RPC_ERRORS.invalidParams,
          message: `document ${String(params.doc)} is not open here`,
        });
      const server = doc.servers.find((one) => one.name === params.server);
      if (server === undefined)
        throw new RpcError({
          code: RPC_ERRORS.invalidParams,
          message: `${params.server} does not serve ${doc.file.path}`,
        });
      const call = { cancel: new CancellationTokenSource() };
      page.tokens.set(params.token, call);
      try {
        return await server.request(
          params.feature as LspRequestFeature,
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
    });
    rpc.on("lsp/cancel", ({ token }) => {
      const call = page.tokens.get(token);
      // A token already answered crossed the cancel: nothing to do. The
      // library sends `$/cancelRequest` (once, however often it is asked).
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
      await Promise.all(
        chosen.map(async (one) => {
          await one.stop();
          if (!this.#disposed) one.start();
        }),
      );
      return { servers: unique(chosen.map((one) => one.name)) };
    });
    rpc.handle("lsp/stop", async ({ server }) => {
      const ready = await this.#ready;
      const chosen = this.#chosen(ready, server);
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

  /**
   * The Workspace is inactive (`host/suspend`): every server stops
   * (`shutdown`, `exit`), each keeping its documents for `resume`.
   */
  suspend(): void {
    if (this.#suspended || this.#disposed) return;
    this.#suspended = true;
    const servers = [...this.#servers.values()];
    this.#suspending = Promise.all(servers.map((one) => one.stop())).then(() =>
      this.#serversChanged(),
    );
  }

  /**
   * Active again (`host/resume`): every server starts again, initialized
   * afresh, and is given its documents again (`didOpen`, then its
   * diagnostics). One that does not come back is `failed`, shown by the
   * page's status bar like any.
   */
  resume(): void {
    if (!this.#suspended) return;
    this.#suspended = false;
    void this.#suspending.then(() => {
      if (this.#suspended || this.#disposed) return;
      for (const server of this.#servers.values()) server.start();
    });
  }

  /**
   * Its servers again (`host/servers`, the UI host's): a server no
   * longer named, or named with another command, is stopped and forgotten;
   * a new one is given every open document of its languages, as a page
   * opening them would; the pages hear the list (`lsp/serversChanged`).
   */
  reconfigure(servers: readonly LspServerConfigWire[]): void {
    void this.#ready.then(
      (ready) => {
        if (this.#disposed) return;
        const before = ready.configuration.servers;
        ready.configuration = { ...ready.configuration, servers };
        const same = (one: LspServerConfigWire): boolean =>
          servers.some((now) => JSON.stringify(now) === JSON.stringify(one));
        for (const server of [...this.#servers.values()])
          if (!same(server.config)) void this.#retire(server);
        const added = servers.filter(
          (one) =>
            !before.some((was) => JSON.stringify(was) === JSON.stringify(one)),
        );
        for (const page of this.#pages)
          for (const doc of page.docs.values()) {
            const configs = added.filter((one) => takes(one, doc.language));
            if (configs.length === 0) continue;
            this.#serve(ready, doc, configs);
            this.#sendProvides(doc);
          }
        this.#serversChanged();
      },
      () => undefined,
    );
  }

  /**
   * The Workspace's settings again (`host/workspaceSettings`):
   * kept for every start from now, and each running server told; with
   * `restart` (a value taken only on trust is gone), each is started again
   * on them, as `lsp/restart` does.
   */
  setWorkspaceSettings(
    settings: { readonly [key: string]: JsonValue },
    restart = false,
  ): void {
    void this.#ready.then(
      async (ready) => {
        if (this.#disposed) return;
        const before = programSettingsOf(ready.configuration.workspaceSettings);
        ready.configuration = {
          ...ready.configuration,
          workspaceSettings: settings,
        };
        // A program a server was started on is never changed under it: a
        // change of one starts each again, asking main for it (`host/program`).
        if (
          JSON.stringify(programSettingsOf(settings)) !== JSON.stringify(before)
        )
          restart = true;
        if (!restart) {
          for (const server of this.#servers.values()) server.settingsChanged();
          return;
        }
        await Promise.all(
          [...this.#servers.values()].map(async (server) => {
            await server.stop();
            if (!this.#disposed) server.start();
          }),
        );
      },
      () => undefined,
    );
  }

  /**
   * Which folders are trusted changed (`host/recheck`): each running
   * server's program is asked again, and one now refused is stopped.
   */
  recheck(): void {
    for (const server of this.#servers.values()) void server.recheck();
  }

  /** The host is ending: every server is killed now. */
  /**
   * The broker's port: a part's messages to its own servers
   * here, and what they hear, answer and hook of them.
   */
  attachBroker(rpc: RpcPeer): void {
    this.#broker = rpc;
    for (const waiter of this.#brokerWaiters.splice(0)) waiter(rpc);
    rpc.onClose(() => {
      if (this.#broker !== rpc) return;
      this.#broker = undefined;
      this.#partHooks.clear();
      for (const server of [...this.#partStatus.keys()])
        this.#setPartStatus(server, null);
    });
    rpc.handle("lsp/part/request", async (message) => {
      const server = this.#partServer(
        await this.#ready,
        message.extension,
        message.server,
      );
      try {
        return (await server.partRequest(
          message.method,
          message.params,
        )) as JsonValue;
      } catch (failure: unknown) {
        throw rpcErrorOf(failure);
      }
    });
    rpc.on("lsp/part/notify", (message) => {
      void this.#ready.then((ready) => {
        try {
          this.#partServer(ready, message.extension, message.server).partNotify(
            message.method,
            message.params,
          );
        } catch (failure: unknown) {
          this.#options.log(
            "warn",
            `${message.extension}'s ${message.method} to ${message.server} was not sent: ${text(failure)}`,
          );
        }
      });
    });
    rpc.on("lsp/part/hooks", (hooks) => {
      void this.#ready.then((ready) => {
        if (!this.#declares(ready, hooks.extension, hooks.server)) {
          this.#options.log(
            "warn",
            `the broker hooked ${hooks.server} for ${hooks.extension}, which declares no such server here`,
          );
          return;
        }
        const set = hookSetOf(hooks);
        if (set === undefined) this.#partHooks.delete(hooks.server);
        else this.#partHooks.set(hooks.server, set);
        this.#setPartStatus(hooks.server, hooks.status);
      });
    });
  }

  /**
   * A part's word on its server: the pages hear the servers again, and,
   * when whether it serves changed, what its documents are provided.
   */
  #setPartStatus(server: string, status: LspServerStatus | null): void {
    const before = this.#partStatus.get(server);
    if (JSON.stringify(before ?? null) === JSON.stringify(status)) return;
    if (status === null) this.#partStatus.delete(server);
    else this.#partStatus.set(server, status);
    this.#serversChanged();
    if ((before?.serving ?? true) === (status?.serving ?? true)) return;
    for (const one of this.#servers.values())
      if (one.name === server)
        for (const doc of one.docs) this.#sendProvides(doc as OpenDoc);
  }

  dispose(): void {
    this.#disposed = true;
    for (const server of this.#servers.values()) server.kill();
    this.#servers.clear();
  }

  // ---- documents ------------------------------------------------------------------

  #doc(page: Page, id: number, method: string): OpenDoc | undefined {
    const doc = page.docs.get(id);
    if (doc === undefined)
      this.#options.log(
        "warn",
        `the page sent ${method} for document ${String(id)}, which is not open`,
      );
    return doc;
  }

  #open(
    page: Page,
    ready: Ready,
    params: {
      doc: number;
      file: DocFile;
      language: string;
      version: number;
      text: string;
      withheld?: readonly string[];
    },
  ): void {
    if (page.docs.has(params.doc)) {
      this.#options.log(
        "warn",
        `the page opened document ${String(params.doc)} twice`,
      );
      return;
    }
    const configs = ready.configuration.servers.filter((one) =>
      takes(one, params.language),
    );
    const path = ready.paths.toServer(params.file);
    if (path === undefined) {
      if (configs.length > 0 && !this.#unmapped.has(params.file.path)) {
        this.#unmapped.add(params.file.path);
        const line = `${params.file.path} is in no mount of the container: ${configs.map((one) => one.name).join(", ")} cannot be given it`;
        this.#options.log("warn", line);
        page.rpc.notify("lsp/message", {
          server: configs[0]!.name,
          severity: "warning",
          text: line,
        });
      }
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
    };
    page.docs.set(params.doc, doc);
    this.#serve(ready, doc, configs);
  }

  /**
   * `doc` given to each of `configs`' servers, started if need be; not to
   * a `rootRequired` one when no root marker holds it.
   */
  #serve(
    ready: Ready,
    doc: OpenDoc,
    configs: readonly LspServerConfigWire[],
  ): void {
    for (const config of configs) {
      if (doc.withheld.has(config.name)) continue;
      const server = this.#serverFor(ready, config, doc);
      if (server === undefined) continue;
      // One URI is one document to a server: the UI host's servers are
      // fed by every Workspace's page, and two machines may each have the
      // same path. The second is not sent, and said.
      const same = [...server.docs].find(
        (one) => one.uri === doc.uri && one !== doc,
      );
      if (same !== undefined) {
        const line = `${doc.file.path} is open in another Workspace's Editor too, and ${server.name} serves one document per path: it is given the first one only`;
        server.trace.system("devhub", line);
        doc.page.rpc.notify("lsp/message", {
          server: server.name,
          severity: "warning",
          text: line,
        });
        continue;
      }
      doc.servers.push(server);
      server.open(doc);
      this.#foldersChanged(server);
      if (server.state === "running") {
        this.#sendProvides(doc);
        this.#sendDiagnostics(server, doc);
      }
    }
  }

  /**
   * The servers withheld from `doc` are now `names`: it is closed on each
   * newly withheld one (`didClose`, its diagnostics of it cleared, its
   * features gone from the page's provides) and given to each one no
   * longer withheld that takes its language.
   */
  #withhold(ready: Ready, doc: OpenDoc, names: readonly string[]): void {
    const before = doc.withheld;
    doc.withheld = new Set(names);
    for (const server of [...doc.servers]) {
      if (!doc.withheld.has(server.name)) continue;
      doc.servers.splice(doc.servers.indexOf(server), 1);
      server.close(doc);
      this.#foldersChanged(server);
      doc.page.rpc.notify("lsp/diagnostics", {
        doc: doc.id,
        server: server.name,
        diagnostics: [],
      });
    }
    const freed = ready.configuration.servers.filter(
      (one) =>
        before.has(one.name) &&
        !doc.withheld.has(one.name) &&
        takes(one, doc.language),
    );
    this.#serve(ready, doc, freed);
    this.#sendProvides(doc);
  }

  #close(doc: OpenDoc): void {
    // A server stays while its Workspace is active, documents or none: it
    // stops when the Workspace is inactive (`suspend`).
    for (const server of doc.servers) {
      server.close(doc);
      this.#foldersChanged(server);
    }
    doc.servers.length = 0;
  }

  /**
   * A DevHub server's workspace folders: the folder of each
   * Workspace holding one of its documents, in the order they came, the
   * last one kept while it has none.
   */
  #foldersChanged(server: LanguageServer): void {
    if (this.#options.folderOf === undefined) return;
    const folders = unique(
      [...server.docs].flatMap((one) => {
        const folder = (one as OpenDoc).page.folder;
        return folder === null ? [] : [folder];
      }),
    );
    if (folders.length > 0) server.setFolders(folders);
  }

  // ---- servers ---------------------------------------------------------------------

  #serverFor(
    ready: Ready,
    config: LspServerConfigWire,
    doc: OpenDoc,
  ): LanguageServer | undefined {
    const devhub = this.#options.folderOf !== undefined;
    const path = doc.path;
    const marked = devhub ? undefined : rootOf(path, config.rootMarkers);
    // `root_required` (lspconfig's `workspace_required`): no marker, no server.
    if (!devhub && config.rootRequired && marked === undefined)
      return undefined;
    const root = devhub
      ? (doc.page.folder ?? dirname(path))
      : (marked ?? this.#folder(ready) ?? dirname(path));
    const id = this.#idOf(config.name, root);
    const known = this.#servers.get(id);
    if (known !== undefined) {
      // A failed one is tried again for a new document only by `:lsp restart`.
      return known;
    }
    const link = this.#link(config);
    const server = new LanguageServer({
      config,
      root,
      folder: this.#folder(ready) ?? root,
      workspaceSettings: () => ready.configuration.workspaceSettings,
      paths: ready.paths,
      events: this.#events,
      trace: this.#trace.ring(config.name, root),
      outbound: this.#options.outbound,
      now: this.#options.now,
      env: this.#options.env,
      checkProgram: (argv, programs) =>
        this.#options.checkProgram(config.name, argv, programs),
      ...(link === undefined ? {} : { link }),
    });
    this.#servers.set(id, server);
    if (!this.#suspended) server.start();
    return server;
  }

  /** A server's key: (name, root), or the name alone for DevHub's. */
  #idOf(name: string, root: string): string {
    return this.#options.folderOf === undefined ? `${name}\0${root}` : name;
  }

  /** Whether `name` is a server of `extension`'s parts here (not the settings', not another's). */
  #declares(ready: Ready, extension: string, name: string): boolean {
    const config = ready.configuration.servers.find((one) => one.name === name);
    return (
      config?.source.kind === "part" && config.source.extension === extension
    );
  }

  /** `extension`'s running server `name`, for its parts; refused otherwise. */
  #partServer(ready: Ready, extension: string, name: string): LanguageServer {
    if (!this.#declares(ready, extension, name))
      throw new RpcError({
        code: RPC_ERRORS.invalidParams,
        message: `${extension} declares no server ${name} here`,
      });
    const instances = [...this.#servers.values()].filter(
      (one) => one.name === name,
    );
    const running = instances.filter((one) => one.state === "running");
    if (running.length === 1) return running[0]!;
    if (running.length > 1)
      throw new RpcError({
        code: RPC_ERRORS.invalidParams,
        message: `${name} runs at ${running.map((one) => one.root).join(", ")}: which one is not known`,
      });
    const one = instances[0];
    throw new RpcError({
      code: LSPErrorCodes.RequestFailed,
      message:
        one === undefined
          ? `${name} is not running: it starts with a document of its languages`
          : `${name} is ${one.state}${one.message === undefined ? "" : `: ${one.message}`}`,
    });
  }

  /** A part's server's way to its parts, through the broker. */
  #link(config: LspServerConfigWire): PartLink | undefined {
    if (config.source.kind !== "part") return undefined;
    const extension = config.source.extension;
    const server = config.name;
    const broker = (): RpcPeer => {
      const rpc = this.#broker;
      if (rpc === undefined || rpc.closed)
        throw new Error("the broker is not reachable");
      return rpc;
    };
    return {
      hooks: () => this.#partHooks.get(server),
      notification: (method, params) => {
        this.#broker?.notify("lsp/part/notification", {
          extension,
          server,
          method,
          params: params as JsonValue,
        });
      },
      request: async (method, params) =>
        broker().request("lsp/part/asked", {
          extension,
          server,
          method,
          params: params as JsonValue,
        }),
      hook: async (hook, method, value) =>
        broker().request("lsp/part/hook", {
          extension,
          server,
          method,
          params: value as JsonValue,
          hook,
        }),
      launch: async (launch) =>
        (await this.#brokerSoon(server)).request(
          "lsp/part/launch",
          { extension, server, launch },
          LAUNCH_TIMEOUT_MS,
        ),
    };
  }

  /**
   * The broker's port, waited for up to `BROKER_WAIT_MS` when it is not
   * attached yet (a host's first documents can come before it); a part's
   * server is not started without its launch being asked.
   */
  #brokerSoon(server: string): Promise<RpcPeer> {
    const rpc = this.#broker;
    if (rpc !== undefined && !rpc.closed) return Promise.resolve(rpc);
    return new Promise((resolve, reject) => {
      const waiter = (peer: RpcPeer): void => {
        clearTimeout(timer);
        resolve(peer);
      };
      const timer = setTimeout(() => {
        const at = this.#brokerWaiters.indexOf(waiter);
        if (at !== -1) this.#brokerWaiters.splice(at, 1);
        reject(
          new Error(
            `the broker was not reachable within ${String(BROKER_WAIT_MS / 1000)} s to ask ${server}'s launch`,
          ),
        );
      }, BROKER_WAIT_MS);
      this.#brokerWaiters.push(waiter);
    });
  }

  #folder(ready: Ready): string | undefined {
    const folder = ready.configuration.folder;
    return folder === null ? undefined : ready.paths.machineToServer(folder);
  }

  /** The running servers `name` picks (every one when `null`); an unknown name is an error. */
  #chosen(ready: Ready, name: string | null): LanguageServer[] {
    if (
      name !== null &&
      !ready.configuration.servers.some((one) => one.name === name)
    )
      throw new RpcError({
        code: RPC_ERRORS.invalidParams,
        message: `no server is named ${name} here`,
      });
    return [...this.#servers.values()].filter(
      (one) => name === null || one.name === name,
    );
  }

  /** Stop it and forget it: a document opened later starts it again. */
  async #retire(server: LanguageServer): Promise<void> {
    const id = this.#idOf(server.name, server.root);
    if (this.#servers.get(id) === server) this.#servers.delete(id);
    const docs = [...server.docs] as OpenDoc[];
    for (const doc of docs) {
      const at = doc.servers.indexOf(server);
      if (at >= 0) doc.servers.splice(at, 1);
    }
    await server.stop();
    for (const doc of docs) {
      this.#sendProvides(doc);
      doc.page.rpc.notify("lsp/diagnostics", {
        doc: doc.id,
        server: server.name,
        diagnostics: [],
      });
    }
    this.#serversChanged();
  }

  #serverInfos(): LspServerInfo[] {
    const servers = this.#known?.configuration.servers ?? [];
    return servers.map((config) => {
      const running = [...this.#servers.values()].filter(
        (one) => one.name === config.name,
      );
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
      const status = this.#partStatus.get(config.name);
      return {
        name: config.name,
        languages: config.languages,
        ...(config.enabledBy === undefined
          ? {}
          : { enabledBy: config.enabledBy }),
        state,
        ...(message === undefined ? {} : { message }),
        ...(status === undefined ? {} : { status }),
      };
    });
  }

  #serversChanged(): void {
    const servers = this.#serverInfos();
    for (const page of this.#pages)
      page.rpc.notify("lsp/serversChanged", { servers });
  }

  #sendProvides(doc: OpenDoc): void {
    doc.page.rpc.notify("lsp/provides", {
      doc: doc.id,
      servers: doc.servers
        .map((server) => {
          const triggers = server.triggers();
          // Withheld by its part (`serving: false`): it provides nothing now.
          const serving = this.#partStatus.get(server.name)?.serving ?? true;
          return {
            name: server.name,
            features: serving ? server.features() : [],
            ...(Object.keys(triggers).length > 0 ? { triggers } : {}),
          };
        })
        .filter((one) => one.features.length > 0),
    });
  }

  /** The server's diagnostics of `path` as the page's; `undefined` (logged as an anomaly) when they cannot be read. */
  #diagnosticsOf(
    server: LanguageServer,
    path: string,
  ): LspDiagnostic[] | undefined {
    try {
      return diagnosticsOf(server.diagnostics.get(path) ?? []);
    } catch (failure: unknown) {
      server.trace.system(
        "anomaly",
        `diagnostics of ${path} that cannot be read: ${text(failure)}`,
      );
      return undefined;
    }
  }

  #sendDiagnostics(server: LanguageServer, doc: OpenDoc): void {
    const diagnostics = this.#diagnosticsOf(server, doc.path);
    if (diagnostics === undefined) return;
    doc.page.rpc.notify("lsp/diagnostics", {
      doc: doc.id,
      server: server.name,
      diagnostics,
    });
  }

  /**
   * The pages holding one of the server's documents, else every page: a
   * UI host's server serves several Workspaces' pages, and one's
   * message is not another's.
   */
  #pagesOf(server: LanguageServer): ReadonlySet<Page> {
    const pages = new Set<Page>();
    for (const doc of server.docs) pages.add((doc as OpenDoc).page);
    return pages.size > 0 ? pages : this.#pages;
  }

  /** The first page holding one of the server's documents, else any. */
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
      const path =
        uri.startsWith("file:") && params["external"] !== true
          ? uriToPath(uri)
          : undefined;
      const selection = params["selection"];
      const { success } = await page.rpc.request(
        "lsp/showDocument",
        {
          server: server.name,
          target:
            path === undefined
              ? { kind: "external", uri }
              : { kind: "file", file: ready.paths.fromServer(path) },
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
      let edit: JsonValue;
      try {
        edit = workspaceEditOf(params["edit"], ready.paths) as JsonValue;
      } catch (failure: unknown) {
        return { applied: false, failureReason: text(failure) };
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

/**
 * The nearest ancestor of `path` holding one of `markers`, or `undefined`.
 * A glob marker (`isRootMarkerGlob`: `*.csproj`) is matched against each
 * directory's entries; a directory that cannot be listed holds none.
 */
export function rootOf(
  path: string,
  markers: readonly string[],
): string | undefined {
  if (markers.length === 0) return undefined;
  const names = markers.filter((marker) => !isRootMarkerGlob(marker));
  const globs = markers.filter(isRootMarkerGlob).map(globRegex);
  let dir = dirname(path);
  for (;;) {
    if (names.some((marker) => existsSync(join(dir, marker)))) return dir;
    if (globs.length > 0 && holdsMatch(dir, globs)) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/**
 * Whether one of `dir`'s entries matches one of `globs`, read one entry at a
 * time and stopped at the first match: a directory on the way up can be
 * huge (a shared `/tmp`), and its whole listing is read only when nothing
 * in it matches. A directory missing or not to be read holds none.
 */
function holdsMatch(dir: string, globs: readonly RegExp[]): boolean {
  let handle: Dir;
  try {
    handle = opendirSync(dir);
  } catch (failure: unknown) {
    if (unreadable(failure)) return false;
    throw failure;
  }
  try {
    for (
      let entry = handle.readSync();
      entry !== null;
      entry = handle.readSync()
    )
      if (globs.some((glob) => glob.test(entry!.name))) return true;
    return false;
  } catch (failure: unknown) {
    if (unreadable(failure)) return false;
    throw failure;
  } finally {
    handle.closeSync();
  }
}

function unreadable(failure: unknown): boolean {
  const code = (failure as NodeJS.ErrnoException).code;
  return (
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    code === "EACCES" ||
    code === "EPERM"
  );
}

function takes(config: LspServerConfigWire, language: string): boolean {
  return config.languages.includes(language) || config.languages.includes("*");
}

/** The broker's set for a server, none when it holds nothing. */
function hookSetOf(hooks: LspPartHooks): PartHookSet | undefined {
  if (
    hooks.notifications.length +
      hooks.requests.length +
      hooks.send.length +
      hooks.receive.length ===
    0
  )
    return undefined;
  return {
    notifications: new Set(hooks.notifications),
    requests: new Set(hooks.requests),
    send: new Set(hooks.send),
    receive: new Set(hooks.receive),
  };
}

function unique(names: readonly string[]): string[] {
  return [...new Set(names)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rpcErrorOf(failure: unknown): RpcError {
  if (failure instanceof RpcError) return failure;
  if (failure instanceof ResponseError)
    return new RpcError({ code: failure.code, message: failure.message });
  if (failure instanceof AnswerError)
    return new RpcError({
      code: RPC_ERRORS.internal,
      message: `the server's answer cannot be read: ${failure.message}`,
    });
  return new RpcError({ code: RPC_ERRORS.internal, message: text(failure) });
}

function text(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
