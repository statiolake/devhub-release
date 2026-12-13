/**
 * One language server: one (name, root) of `docs/editor-extensions.md`,
 * "What the client does". It is started at its first document, given
 * `initialize` with this client's capabilities, fed its documents, asked the
 * page's requests, and answers what the server asks of the client.
 *
 * - **Its process** runs where the host runs: the program is resolved on
 *   the host's own `PATH` (a toolchain host's is the toolchain's), and one
 *   that is not found fails naming the directories searched.
 * - **A death** is met with a start again under the restart rule (5 in 3
 *   minutes, the hosts' `RestartBudget`), its documents opened again as
 *   they are now; past the rule it is `failed`, with its last stderr.
 * - **Back-pressure.** Reading its stdout stops while the host's own
 *   outbound is congested (`Outbound`), so a server's volume waits in its
 *   pipe rather than in the host's memory.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";

import {
  LSP_FEATURE_METHODS,
  type DocFile,
  type JsonValue,
  type LspFeature,
  type LspTriggeredFeature,
  type LspTriggers,
  type LspInstanceInfo,
  type LspRequestFeature,
  type LspServerConfigWire,
} from "../../ipc/extensionHost.js";
import { LSP_UNHOOKED, type LspLaunchWire } from "../../ipc/extensionBroker.js";
import {
  mergeSettings,
  type SettingsTree,
} from "../../model/workspaceSettings.js";
import {
  honouredSettings,
  programSettingsOf,
  settingsProgram,
  type ProgramSetting,
} from "./interpreters.js";
import { RestartBudget } from "../restarts.js";
import { EXCLUDED, watchRoot } from "./rootWatcher.js";
import {
  ApplyWorkspaceEditRequest,
  ConfigurationRequest,
  DidChangeConfigurationNotification,
  DidChangeTextDocumentNotification,
  DidChangeWatchedFilesNotification,
  DidChangeWorkspaceFoldersNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DidSaveTextDocumentNotification,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  LogMessageNotification,
  LSPErrorCodes,
  PublishDiagnosticsNotification,
  RegistrationRequest,
  ShowDocumentRequest,
  ShowMessageNotification,
  ShowMessageRequest,
  ShutdownRequest,
  TelemetryEventNotification,
  UnregistrationRequest,
  WorkDoneProgressCreateRequest,
  WorkspaceFoldersRequest,
  SemanticTokensRefreshRequest,
  SemanticTokensRegistrationType,
  InlayHintRefreshRequest,
  CodeLensRefreshRequest,
  DiagnosticRefreshRequest,
  InlineValueRefreshRequest,
  type InitializeParams,
} from "vscode-languageserver-protocol/node";

import {
  isObject,
  LspConnection,
  ResponseError,
  type CancellationToken,
} from "./connection.js";
import {
  AnswerError,
  answerOf,
  clientCapabilitiesWithout,
  disabledFeatures,
  featuresOf,
  featuresOfRegistration,
  triggersOf,
  triggersOfRegistration,
  pathToUri,
  requestParams,
  severityOfMessage,
  uriToPath,
  type Paths,
} from "./convert.js";
import type { DocText } from "./docText.js";
import type { TraceRing } from "./trace.js";
import {
  SemanticTokenStore,
  semanticProviderOf,
  type SemanticProvider,
} from "./semanticTokens.js";

type Json = unknown;

/** The host's own way out (its stdout), as the servers' readers heed it. */
export interface Outbound {
  readonly congested: boolean;
  /** Once, when it is not congested any more (at once if it is not). */
  onDrain(listener: () => void): void;
}

export const NEVER_CONGESTED: Outbound = {
  congested: false,
  onDrain: (listener) => listener(),
};

/** A document open in a server, as the client holds it. */
export interface ServedDoc {
  readonly file: DocFile;
  /** The server's path for it. */
  readonly path: string;
  readonly uri: string;
  readonly language: string;
  version: number;
  readonly text: DocText;
}

/** What a server tells the client it serves. */
export interface ServerEvents {
  /** Its state changed. */
  changed(server: LanguageServer): void;
  /** What it provides changed (it started, registered, or ended). */
  provides(server: LanguageServer): void;
  /** Its diagnostics of `path` (its own path) are new. */
  diagnostics(server: LanguageServer, path: string): void;
  message(
    server: LanguageServer,
    severity: "error" | "warning" | "info" | "log",
    text: string,
  ): void;
  progress(
    server: LanguageServer,
    progress: {
      token: string;
      title: string;
      message?: string;
      percentage?: number;
      done: boolean;
    },
  ): void;
  ask(
    server: LanguageServer,
    severity: "error" | "warning" | "info" | "log",
    text: string,
    actions: readonly string[],
  ): Promise<number | null>;
  showDocument(server: LanguageServer, params: Json): Promise<boolean>;
  applyEdit(server: LanguageServer, params: Json): Promise<Json>;
}

export interface LanguageServerOptions {
  readonly config: LspServerConfigWire;
  /** Its root, as the server names it. */
  readonly root: string;
  readonly paths: Paths;
  readonly events: ServerEvents;
  /** Its record in the LSP trace: its messages, its process, its stderr (`trace.ts`). */
  readonly trace: TraceRing;
  readonly outbound: Outbound;
  readonly now: () => number;
  /** The host's environment: the server's, `PATH` included. */
  readonly env: NodeJS.ProcessEnv;
  /** A part's server's: its parts' hold on it, through the broker. */
  readonly link?: PartLink;
  /**
   * Its workspace folders, as the server names them; `[root]` when not
   * given. A `ui` part's server in the UI host is told each Workspace's
   * that holds one of its documents (`setFolders`).
   */
  readonly folders?: readonly string[];
  /**
   * The settings tree now (`SETTINGS_LAYERS` above the extension's
   * defaults), over its own `settings`; none when not given.
   */
  readonly workspaceSettings?: () => SettingsTree;
  /** The Workspace's folder as the server names it: `${workspaceFolder}`; `root` when not given. */
  readonly folder?: string;
  /**
   * Whether its program may run, asked of main just before each spawn
   * (`host/program`): why not, or `undefined`. A rejection is no answer,
   * and it is not started.
   */
  readonly checkProgram: (
    argv: readonly string[],
    programs: readonly ProgramSetting[],
  ) => Promise<string | undefined>;
}

/** What the parts of a server's extension hear, answer and hook of it, by method. */
export interface PartHookSet {
  readonly notifications: ReadonlySet<string>;
  readonly requests: ReadonlySet<string>;
  readonly send: ReadonlySet<string>;
  readonly receive: ReadonlySet<string>;
  /** The notifications they deliberately do not hear, each with why: heard, no anomaly. */
  readonly ignored: ReadonlyMap<string, string>;
}

/** A part's server's way to its parts (`languages`), through the broker. */
export interface PartLink {
  /** The broker's set now; none when no part holds anything of it. */
  hooks(): PartHookSet | undefined;
  notification(method: string, params: Json): void;
  request(method: string, params: Json): Promise<Json>;
  hook(hook: "send" | "receive", method: string, value: Json): Promise<Json>;
  /** Its launch, asked of its part before each start (`resolveLaunch`): what to start instead, or `null`. */
  launch(launch: LspLaunchWire): Promise<{
    readonly command?: readonly string[];
    readonly env?: { readonly [name: string]: string };
  } | null>;
}

/** How long `shutdown` may take before `exit`, and `exit` before a kill. */
const SHUTDOWN_MS = 3_000;
const EXIT_MS = 2_000;

/** The last lines of stderr in a failure's message. */
const STDERR_LINES = 5;

export type ServerState = LspInstanceInfo["state"];

export class LanguageServer {
  readonly config: LspServerConfigWire;
  readonly root: string;
  readonly #options: LanguageServerOptions;
  readonly #budget: RestartBudget;
  readonly docs = new Set<ServedDoc>();
  /** Its own diagnostics, as it sent them, by its path. */
  readonly diagnostics = new Map<string, readonly Json[]>();
  #state: ServerState = "starting";
  /** The generation whose program main is being asked about (`#run`). */
  #asking: number | undefined;
  /** A `recheck` came while it was asked: ask again once spawned. */
  #askAgain = false;
  #message: string | undefined;
  #restarts = 0;
  #process: ChildProcessWithoutNullStreams | undefined;
  #connection: LspConnection | undefined;
  #command: readonly string[];
  #static = new Set<LspFeature>();
  /** What its `disable` switches off: never provided, so never asked. */
  readonly #disabled: ReadonlySet<LspFeature>;
  readonly #registered = new Map<string, readonly LspFeature[]>();
  /** Trigger characters, from `initialize` and per registration id. */
  #staticTriggers: LspTriggers = {};
  readonly #registeredTriggers = new Map<string, LspTriggers>();
  /** The semantic tokens provider, from `initialize` and per registration id (the last one wins). */
  #staticSemantic: SemanticProvider | undefined;
  readonly #registeredSemantic = new Map<string, SemanticProvider>();
  /** Each document's last semantic tokens, server's and page's (`semanticTokens.ts`). */
  readonly #semantic = new SemanticTokenStore((line) => {
    this.#log(line);
  });
  readonly #watchers = new Map<string, readonly WatchPattern[]>();
  /** Its subscription to the root's shared watcher (`rootWatcher.ts`). */
  #watching: { refresh(): void; close(): void } | undefined;
  #stderrTail = "";
  #saveText = false;
  #folders: readonly string[];
  /** It takes `workspace/didChangeWorkspaceFolders` (said in `initialize` or registered). */
  #folderChanges = false;
  /** `TextDocumentSyncKind`: 0 none, 1 the whole text, 2 incremental. */
  #syncKind = 2;
  /** Set once DevHub stops it: its exit is nobody's news. */
  #stopping: Promise<void> | undefined;
  /**
   * What goes to it and comes from it waits in these, in order, while a
   * part's hook has a message (`middleware`); with none it is sent and
   * heard at once.
   */
  #outbox: Promise<void> = Promise.resolve();
  #outboxDepth = 0;
  #inbox: Promise<void> = Promise.resolve();
  #inboxDepth = 0;
  /** Each start and stop: a launch resolved for an earlier one is dropped. */
  #generation = 0;

  constructor(options: LanguageServerOptions) {
    this.#options = options;
    this.config = options.config;
    this.root = options.root;
    this.#folders = options.folders ?? [options.root];
    this.#command = options.config.command;
    this.#disabled = disabledFeatures(options.config.disable);
    this.#budget = new RestartBudget();
  }

  get name(): string {
    return this.config.name;
  }

  /** Its record in the LSP trace. */
  get trace(): TraceRing {
    return this.#options.trace;
  }

  get state(): ServerState {
    return this.#state;
  }

  get message(): string | undefined {
    return this.#message;
  }

  /** Its process's, while it has one. */
  get pid(): number | undefined {
    return this.#process?.pid;
  }

  /** How often it was started again after it died. */
  get restarts(): number {
    return this.#restarts;
  }

  /** What it provides now: none until it runs. */
  features(): readonly LspFeature[] {
    if (this.#state !== "running") return [];
    const all = new Set(this.#static);
    for (const features of this.#registered.values())
      for (const feature of features) all.add(feature);
    return [...all].filter((feature) => !this.#disabled.has(feature));
  }

  /** Its trigger characters now, by feature: none until it runs. */
  triggers(): LspTriggers {
    if (this.#state !== "running") return {};
    const all: Partial<Record<LspTriggeredFeature, string[]>> = {};
    for (const one of [
      this.#staticTriggers,
      ...this.#registeredTriggers.values(),
    ]) {
      for (const [feature, list] of Object.entries(one) as [
        LspTriggeredFeature,
        readonly string[],
      ][]) {
        if (this.#disabled.has(feature)) continue;
        all[feature] = [...new Set([...(all[feature] ?? []), ...list])];
      }
    }
    return all;
  }

  info(): LspInstanceInfo {
    return {
      name: this.name,
      root: this.root,
      state: this.#state,
      ...(this.#process?.pid === undefined ? {} : { pid: this.#process.pid }),
      command: this.#command,
      documents: [...this.docs].map((doc) => doc.file.path),
      restarts: this.#restarts,
      ...(this.#message === undefined ? {} : { message: this.#message }),
    };
  }

  /**
   * Start it: the command its settings choose (`interpreters.ts`), then, for
   * a part's server, the launch its part resolves (the part
   * is started first, so a `resolveLaunch` it registers in `activate` is
   * asked), then run.
   */
  start(): void {
    this.#stopping = undefined;
    this.#setState("starting", undefined);
    const generation = ++this.#generation;
    if (this.config.unavailable !== undefined) {
      this.#fail(`${this.name}: ${this.config.unavailable}`);
      return;
    }
    const settings = this.#settings();
    const chosen = settingsProgram(this.config.command, settings, this.#folder);
    if (chosen.kind === "failed") {
      this.#fail(`${this.name}: ${chosen.message}`);
      return;
    }
    let command = this.config.command;
    if (chosen.kind === "program") {
      command = [chosen.path, ...command.slice(1)];
      this.#log(`${chosen.path} is run, as the Workspace's ${chosen.why} says`);
    }
    const env = { ...(this.config.env ?? {}) };
    const link = this.#options.link;
    if (link === undefined) {
      this.#run(command, env, generation);
      return;
    }
    link
      .launch({ command, env, root: this.root, settings: this.#settings() })
      .then(
        (answer) => {
          if (generation !== this.#generation || this.#stopping !== undefined)
            return;
          if (answer !== null && answer.command !== undefined)
            this.#log(
              `${answer.command.join(" ")} is run, as its extension's part resolved`,
            );
          this.#run(
            answer?.command ?? command,
            {
              ...env,
              ...(answer?.env ?? {}),
            },
            generation,
          );
        },
        (failure: unknown) => {
          if (generation !== this.#generation || this.#stopping !== undefined)
            return;
          this.#fail(
            `${this.name}: its extension's part did not resolve its launch: ${text(failure)}`,
          );
        },
      );
  }

  /**
   * What it is answered from: its own defaults (a part's
   * `servers[].settings`, `SETTINGS_LAYERS`' lowest) under the settings
   * tree as given, with what DevHub honours of them.
   */
  #settings(): SettingsTree {
    return honouredSettings(
      mergeSettings(
        this.config.settings,
        this.#options.workspaceSettings?.() ?? {},
      ),
      this.#folder,
    );
  }

  get #folder(): string {
    return this.#options.folder ?? this.root;
  }

  /** The Workspace's settings changed: a running server is told. */
  settingsChanged(): void {
    if (this.#state !== "running") return;
    this.#notify(DidChangeConfigurationNotification.method, {
      settings: this.#settings(),
    });
  }

  /**
   * Its program found (an absolute path, or a name on `PATH`), asked of
   * main (`checkProgram`) and, allowed, run: the path asked about is the
   * path spawned, so nothing that appears in between runs.
   */
  #run(
    command: readonly string[],
    env: { readonly [name: string]: string },
    generation: number,
  ): void {
    const resolved = resolveProgram(command[0] ?? "", this.#options.env);
    if (resolved.kind === "missing") {
      this.#fail(
        `${this.name}: ${command[0] ?? ""} was not found on PATH (searched ${resolved.searched.length === 0 ? "nothing: PATH's absolute folders are none" : resolved.searched.join(", ")})`,
      );
      return;
    }
    if (!resolved.path.startsWith("/")) {
      this.#fail(
        `${this.name}: ${resolved.path} is a relative path, which names a program wherever the server starts; a server's program is an absolute path or a name on PATH`,
      );
      return;
    }
    const argv = [resolved.path, ...command.slice(1)];
    const stale = (): boolean =>
      generation !== this.#generation || this.#stopping !== undefined;
    this.#asking = generation;
    this.#askAgain = false;
    this.#options.checkProgram(argv, programSettingsOf(this.#settings())).then(
      (refused) => {
        if (stale()) return;
        this.#asking = undefined;
        if (refused !== undefined) {
          // Refused under a trust that changed while it was asked: asked
          // again, under the trust now.
          if (this.#askAgain) {
            this.#run(command, env, generation);
            return;
          }
          this.#fail(`${this.name} is not started: ${refused}${AGAIN}`);
          return;
        }
        this.#spawn(argv, env);
        // Trust changed while it was asked: asked again, now spawned.
        if (this.#askAgain) void this.recheck();
      },
      (failure: unknown) => {
        if (stale()) return;
        this.#asking = undefined;
        this.#fail(
          `${this.name} is not started: whether its program may run could not be asked of DevHub: ${text(failure)}${AGAIN}`,
        );
      },
    );
  }

  /**
   * Which folders are trusted changed (`host/recheck`): a spawned server's
   * program is asked again, and one now refused is stopped, saying why.
   */
  async recheck(): Promise<void> {
    // Being asked about: the answer may be of the trust before, so it is
    // asked again once spawned.
    if (this.#asking === this.#generation && this.#process === undefined) {
      this.#askAgain = true;
      return;
    }
    // Spawned (starting or running): asked here again.
    if (this.#process === undefined || this.#stopping !== undefined) return;
    const generation = this.#generation;
    let refused: string | undefined;
    try {
      refused = await this.#options.checkProgram(
        this.#command,
        programSettingsOf(this.#settings()),
      );
    } catch (failure: unknown) {
      refused = `whether its program may run could not be asked of DevHub: ${text(failure)}`;
    }
    if (refused === undefined || generation !== this.#generation) return;
    await this.stop();
    this.#fail(`${this.name} is stopped: ${refused}${AGAIN}`);
  }

  #spawn(
    argv: readonly string[],
    env: { readonly [name: string]: string },
  ): void {
    const command = argv;
    this.#command = [...argv];
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(argv[0] ?? "", command.slice(1), {
        cwd: existsSync(this.root) ? this.root : undefined,
        env: absolutePath({ ...this.#options.env, ...env }),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (failure: unknown) {
      this.#fail(`${this.name} could not be started: ${text(failure)}`);
      return;
    }
    this.#process = child;
    this.#stderrTail = "";
    const connection = new LspConnection({
      input: child.stdout,
      output: child.stdin,
      trace: this.#options.trace,
      anomaly: (line) => this.#anomaly(line),
      unhandled: (method) =>
        this.#anomaly(`it asked ${method}, which DevHub does not answer`),
      notLsp: (why) => {
        this.#anomaly(`its stdout is not LSP: ${why}`);
        child.kill("SIGKILL");
      },
    });
    this.#connection = connection;
    this.#install(connection);
    child.stdin.on("error", (error) => {
      this.#log(`[stdin] ${error.message}`);
    });
    // Back-pressure: after the reader's own `data` listener, the
    // chunk read, stop reading while the host's way out is full.
    child.stdout.on("data", () => {
      const outbound = this.#options.outbound;
      if (outbound.congested && !child.stdout.isPaused()) {
        child.stdout.pause();
        outbound.onDrain(() => child.stdout.resume());
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const textOf = chunk.toString("utf8");
      this.#stderrTail = (this.#stderrTail + textOf).slice(-8192);
      this.#options.trace.system("stderr", textOf);
    });
    let ended = false;
    const end = (how: string): void => {
      if (ended) return;
      ended = true;
      this.#exited(child, connection, how);
    };
    child.on("error", (error) => end(`could not be run: ${error.message}`));
    child.on("exit", (code, signal) =>
      end(
        signal === null
          ? `exited with code ${String(code)}`
          : `was killed by ${signal}`,
      ),
    );
    this.#log(
      `started: ${this.#command.join(" ")} (pid ${String(child.pid)}) in ${this.root}`,
    );
    void this.#initialize(connection);
  }

  /**
   * Its workspace folders now: a running server that takes
   * `workspace/didChangeWorkspaceFolders` is told what was added and
   * removed; one that does not keeps those of its `initialize`, said once
   * in its log; either way a start again is given these.
   */
  setFolders(folders: readonly string[]): void {
    const added = folders.filter((one) => !this.#folders.includes(one));
    const removed = this.#folders.filter((one) => !folders.includes(one));
    if (added.length + removed.length === 0) return;
    this.#folders = [...folders];
    if (this.#state !== "running") return;
    if (!this.#folderChanges) {
      this.#log(
        `its workspace folders are now ${folders.join(", ") || "none"}; it does not take workspace/didChangeWorkspaceFolders, so it is told at its next start`,
      );
      return;
    }
    this.#notify(DidChangeWorkspaceFoldersNotification.method, {
      event: {
        added: added.map(folderOf),
        removed: removed.map(folderOf),
      },
    });
  }

  /** Its workspace folders, as `initialize` and `workspace/workspaceFolders` give them. */
  get folders(): readonly string[] {
    return this.#folders;
  }

  /** A document of its language under its root. */
  open(doc: ServedDoc): void {
    this.docs.add(doc);
    if (this.#state === "running") this.#didOpen(doc);
  }

  /** `changes` are LSP's, incremental; a server that syncs whole texts is sent the text. */
  change(doc: ServedDoc, changes: readonly Json[]): void {
    if (this.#state !== "running" || !this.docs.has(doc)) return;
    if (this.#syncKind === 0) return;
    this.#notify(DidChangeTextDocumentNotification.method, {
      textDocument: { uri: doc.uri, version: doc.version },
      contentChanges:
        this.#syncKind === 1 ? [{ text: doc.text.text }] : changes,
    });
  }

  save(doc: ServedDoc): void {
    if (this.#state !== "running" || !this.docs.has(doc)) return;
    this.#notify(DidSaveTextDocumentNotification.method, {
      textDocument: { uri: doc.uri },
      ...(this.#saveText ? { text: doc.text.text } : {}),
    });
  }

  close(doc: ServedDoc): void {
    if (!this.docs.delete(doc)) return;
    this.#semantic.forget(doc.uri);
    if (this.#state === "running")
      this.#notify(DidCloseTextDocumentNotification.method, {
        textDocument: { uri: doc.uri },
      });
  }

  /**
   * Ask it `feature` of `doc`; cancelling `token` sends `$/cancelRequest`.
   * The answer is the core's `Answer`.
   */
  async request(
    feature: LspRequestFeature,
    doc: ServedDoc,
    at: JsonValue,
    token: CancellationToken,
  ): Promise<JsonValue> {
    const connection = this.#connection;
    if (this.#state !== "running" || connection === undefined)
      throw new ResponseError(
        LSPErrorCodes.RequestFailed,
        `${this.name} is ${this.#state}${this.#message === undefined ? "" : `: ${this.#message}`}`,
      );
    if (this.#disabled.has(feature))
      throw new ResponseError(
        LSPErrorCodes.RequestFailed,
        `${this.name}: ${feature} is switched off in its settings (disable)`,
      );
    if (feature === "semanticTokens") {
      const provider = this.#semanticProvider();
      if (provider === undefined)
        throw new AnswerError(`${this.name} gave no semantic token legend`);
      const previous = isObject(at) ? at["previousResultId"] : undefined;
      return (await this.#semantic.full(
        doc.uri,
        typeof previous === "string" ? previous : undefined,
        provider,
        (method, params) => this.#ask(connection, method, params, token, true),
        () => token.isCancellationRequested,
      )) as unknown as JsonValue;
    }
    const params = requestParams(
      feature,
      doc.uri,
      at,
      this.diagnostics.get(doc.path) ?? [],
      doc.version,
    );
    const result = await this.#ask(
      connection,
      LSP_FEATURE_METHODS[feature],
      params,
      token,
      true,
    );
    return answerOf(
      feature,
      result,
      this.#options.paths,
      (range) => doc.text.textIn(range),
      (pos) => doc.text.wordAt(pos),
      at,
      this.#semanticProvider()?.legend,
    ) as JsonValue;
  }

  /** Its semantic tokens provider: the last registration's, else `initialize`'s. */
  #semanticProvider(): SemanticProvider | undefined {
    return (
      [...this.#registeredSemantic.values()].at(-1) ?? this.#staticSemantic
    );
  }

  /** Stop it (`shutdown`, `exit`, a kill if it lingers); its exit is not a death. */
  stop(): Promise<void> {
    if (this.#stopping !== undefined) return this.#stopping;
    this.#generation++;
    const child = this.#process;
    const connection = this.#connection;
    this.#unwatch();
    if (
      child === undefined ||
      connection === undefined ||
      child.exitCode !== null
    ) {
      this.#stopping = Promise.resolve();
      this.#process = undefined;
      this.#connection = undefined;
      this.#setState("stopping", undefined);
      return this.#stopping;
    }
    this.#setState("stopping", undefined);
    this.#stopping = (async () => {
      const exited = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once("exit", () => resolve());
      });
      await Promise.race([
        connection.request(ShutdownRequest.method, null).catch(() => undefined),
        delay(SHUTDOWN_MS),
      ]);
      // Written before stdin ends: the library writes a turn later.
      await connection.notify(ExitNotification.method, null);
      child.stdin.end();
      await Promise.race([exited, delay(EXIT_MS)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    })();
    return this.#stopping;
  }

  /** The host is ending: kill it now, waiting for nothing. */
  kill(): void {
    this.#stopping ??= Promise.resolve();
    this.#generation++;
    this.#unwatch();
    this.#process?.kill("SIGTERM");
  }

  /** A part's own request to it (`languages.sendRequest`): as given, after what is queued. */
  partRequest(method: string, params: Json): Promise<Json> {
    const connection = this.#connection;
    if (this.#state !== "running" || connection === undefined)
      return Promise.reject(this.#notRunning());
    return this.#ask(connection, method, params, undefined, false);
  }

  /** A part's own notification to it (`languages.sendNotification`). */
  partNotify(method: string, params: Json): void {
    if (this.#state !== "running") throw this.#notRunning();
    this.#notify(method, params, false);
  }

  // ---- inside --------------------------------------------------------------

  #notRunning(): ResponseError {
    return new ResponseError(
      LSPErrorCodes.RequestFailed,
      `${this.name} is ${this.#state}${this.#message === undefined ? "" : `: ${this.#message}`}`,
    );
  }

  /** Whether a part hooks `method` going `way`. */
  #hooked(way: "send" | "receive", method: string): boolean {
    return (
      !LSP_UNHOOKED.has(method) &&
      (this.#options.link?.hooks()?.[way].has(method) ?? false)
    );
  }

  /** A notification of DevHub's (or, `hook` false, a part's own), in order. */
  #notify(method: string, params: Json, hook = true): void {
    const connection = this.#connection;
    if (connection === undefined) return;
    const hooked = hook && this.#hooked("send", method);
    if (this.#outboxDepth === 0 && !hooked) {
      void connection.notify(method, params);
      return;
    }
    this.#outboxDepth++;
    this.#outbox = this.#outbox.then(async () => {
      let sent = params;
      try {
        if (hooked)
          sent = await this.#options.link!.hook("send", method, params);
      } catch (failure: unknown) {
        // Sent as DevHub wrote it: a dropped `didChange` would leave the
        // server's copy of the document behind for good.
        this.#anomaly(
          `a part's hook on ${method} failed, so it was sent unhooked: ${text(failure)}`,
        );
      }
      try {
        void connection.notify(method, sent);
      } finally {
        this.#outboxDepth--;
      }
    });
  }

  /** A request, in order with the notifications; a part's hooks on it when `hook`. */
  async #ask(
    connection: LspConnection,
    method: string,
    params: Json,
    token: CancellationToken | undefined,
    hook: boolean,
  ): Promise<Json> {
    const hooked = hook && this.#hooked("send", method);
    let answer: Promise<Json>;
    if (this.#outboxDepth === 0 && !hooked) {
      answer = connection.request(method, params, token);
    } else {
      this.#outboxDepth++;
      // Written in its turn; the answer is not waited for in the queue.
      const turn = this.#outbox.then(async () => {
        const sent = hooked
          ? await this.#options.link!.hook("send", method, params)
          : params;
        return { answer: connection.request(method, sent, token) };
      });
      this.#outbox = turn.then(
        () => {
          this.#outboxDepth--;
        },
        (failure: unknown) => {
          this.#outboxDepth--;
          this.#anomaly(
            `${method} was not sent: a part's hook failed: ${text(failure)}`,
          );
        },
      );
      answer = (await turn).answer;
    }
    const result = await answer;
    if (!(hook && this.#hooked("receive", method))) return result;
    try {
      return await this.#options.link!.hook("receive", method, result);
    } catch (failure: unknown) {
      this.#anomaly(
        `the answer to ${method} was not read: a part's hook failed: ${text(failure)}`,
      );
      throw failure;
    }
  }

  /**
   * DevHub's own news of it to its parts (`LSP_INLINE_EVENTS`): heard
   * by the parts of its extension that listen for `method`, never sent to
   * the server. Whether anyone heard it.
   */
  tellParts(method: string, params: Json): boolean {
    const link = this.#options.link;
    if (!(link?.hooks()?.notifications.has(method) ?? false)) return false;
    link!.notification(method, params);
    return true;
  }

  /**
   * A notification from it: to DevHub's `listener` and the parts that hear
   * it, through their `receive` hooks, in order. Whether anyone heard it.
   */
  #heard(
    method: string,
    params: Json,
    listener: ((params: Json) => void) | undefined,
  ): boolean {
    const link = this.#options.link;
    const hooks = link?.hooks();
    const listened = hooks?.notifications.has(method) ?? false;
    if (listener === undefined && !listened)
      // Declared not heard, with why (`ignoreNotifications`): heard.
      return hooks?.ignored.has(method) ?? false;
    const deliver = (value: Json): void => {
      listener?.(value);
      if (listened) link?.notification(method, value);
    };
    const hooked = this.#hooked("receive", method);
    if (this.#inboxDepth === 0 && !hooked) {
      deliver(params);
      return true;
    }
    this.#inboxDepth++;
    this.#inbox = this.#inbox.then(async () => {
      try {
        deliver(hooked ? await link!.hook("receive", method, params) : params);
      } catch (failure: unknown) {
        this.#anomaly(
          `${method} was not heard: a part's hook failed: ${text(failure)}`,
        );
      } finally {
        this.#inboxDepth--;
      }
    });
    return true;
  }

  #setState(state: ServerState, message: string | undefined): void {
    const was = this.#state;
    this.#state = state;
    this.#message = message;
    this.#options.events.changed(this);
    if ((was === "running") !== (state === "running"))
      this.#options.events.provides(this);
  }

  /**
   * `initializationOptions`: the settings section the server takes there
   * (`initOptionsSection`), its own defaults under the tree,
   * over its part's `initializationOptions` (`initOptions`), the lowest
   * layer; those alone without a section.
   */
  #initOptions(): SettingsTree {
    const name = this.config.initOptionsSection;
    if (name === undefined) return this.config.initOptions;
    const from = section(this.#settings(), name);
    return mergeSettings(
      this.config.initOptions,
      isObject(from) ? (from as SettingsTree) : {},
    );
  }

  #fail(message: string): void {
    this.#log(message);
    this.#setState("failed", message);
  }

  /** A line of what DevHub did with it, to its trace. */
  #log(line: string): void {
    this.#options.trace.system("devhub", line);
  }

  /** Something wrong with it or its messages, to its trace. */
  #anomaly(line: string): void {
    this.#options.trace.system("anomaly", line);
  }

  async #initialize(connection: LspConnection): Promise<void> {
    const rootUri = pathToUri(this.root);
    const initOptions = this.#initOptions();
    let result: Json;
    try {
      const params: InitializeParams = {
        processId: process.pid,
        clientInfo: { name: "DevHub" },
        rootPath: this.root,
        rootUri,
        workspaceFolders: this.#folders.map(folderOf),
        capabilities: clientCapabilitiesWithout(this.config.disable),
        ...(Object.keys(initOptions).length === 0
          ? {}
          : { initializationOptions: initOptions }),
        trace: "off",
      };
      result = await connection.request(InitializeRequest.method, params);
    } catch (failure: unknown) {
      if (connection !== this.#connection || this.#stopping !== undefined)
        return;
      this.#log(`initialize failed: ${text(failure)}`);
      this.#process?.kill("SIGKILL");
      return;
    }
    if (connection !== this.#connection || this.#stopping !== undefined) return;
    const capabilities = isObject(result) ? result["capabilities"] : undefined;
    const encoding = isObject(capabilities)
      ? capabilities["positionEncoding"]
      : undefined;
    if (encoding !== undefined && encoding !== "utf-16") {
      this.#fail(
        `${this.name} speaks ${String(encoding)}; DevHub offers utf-16 alone`,
      );
      this.#process?.kill("SIGKILL");
      return;
    }
    this.#static = featuresOf(capabilities);
    this.#staticTriggers = triggersOf(capabilities);
    this.#staticSemantic = isObject(capabilities)
      ? semanticProviderOf(capabilities["semanticTokensProvider"])
      : undefined;
    const sync = isObject(capabilities)
      ? capabilities["textDocumentSync"]
      : undefined;
    const save = isObject(sync) ? sync["save"] : undefined;
    const kind =
      typeof sync === "number"
        ? sync
        : isObject(sync)
          ? sync["change"]
          : undefined;
    this.#syncKind = kind === 0 || kind === 1 ? kind : 2;
    const workspace = isObject(capabilities)
      ? capabilities["workspace"]
      : undefined;
    const folders = isObject(workspace)
      ? workspace["workspaceFolders"]
      : undefined;
    const changes = isObject(folders)
      ? folders["changeNotifications"]
      : undefined;
    this.#folderChanges = changes === true || typeof changes === "string";
    this.#saveText = isObject(save) && save["includeText"] === true;
    void connection.notify(InitializedNotification.method, {});
    const settings = this.#settings();
    if (Object.keys(settings).length > 0)
      this.#notify(DidChangeConfigurationNotification.method, { settings });
    this.#setState("running", undefined);
    for (const doc of this.docs) this.#didOpen(doc);
  }

  #didOpen(doc: ServedDoc): void {
    this.#notify(DidOpenTextDocumentNotification.method, {
      textDocument: {
        uri: doc.uri,
        languageId: doc.language,
        version: doc.version,
        text: doc.text.text,
      },
    });
  }

  #exited(
    child: ChildProcessWithoutNullStreams,
    connection: LspConnection,
    how: string,
  ): void {
    connection.end(`${this.name} ${how}`);
    if (this.#process !== child) return;
    this.#process = undefined;
    this.#connection = undefined;
    this.#registered.clear();
    this.#registeredTriggers.clear();
    this.#registeredSemantic.clear();
    this.#semantic.clear();
    this.#unwatch();
    this.#log(`${how}`);
    // Its diagnostics went with it.
    for (const path of [...this.diagnostics.keys()]) {
      this.diagnostics.delete(path);
      this.#options.events.diagnostics(this, path);
    }
    if (this.#stopping !== undefined) return;
    const last = this.#stderrTail
      .trimEnd()
      .split("\n")
      .slice(-STDERR_LINES)
      .join("\n");
    const message = `${this.name} ${how}${last === "" ? "" : `: ${last}`}`;
    if (this.#state === "failed") return;
    if (!this.#budget.take(this.#options.now())) {
      this.#fail(
        `${message} (it has been restarted as often as the rule allows: 5 times in 3 minutes)`,
      );
      return;
    }
    this.#restarts++;
    this.#log(`restarting (${String(this.#restarts)})`);
    this.start();
  }

  #install(connection: LspConnection): void {
    const events = this.#options.events;
    const link = this.#options.link;
    connection.onOther(
      (method, params) => this.#heard(method, params, undefined),
      (method, params) =>
        link?.hooks()?.requests.has(method)
          ? link.request(method, params)
          : undefined,
    );
    const hear = (method: string, listener: (params: Json) => void): void =>
      connection.onNotification(method, (params) => {
        this.#heard(method, params, listener);
      });
    // Kept in its trace as it came, whatever the level (`trace.ts`).
    hear(LogMessageNotification.method, () => undefined);
    hear(ShowMessageNotification.method, (params) => {
      if (!isObject(params) || typeof params["message"] !== "string") return;
      events.message(
        this,
        severityOfMessage(params["type"]),
        params["message"],
      );
    });
    hear(PublishDiagnosticsNotification.method, (params) => {
      if (!isObject(params) || typeof params["uri"] !== "string") return;
      const path = uriToPath(params["uri"]);
      if (path === undefined) return;
      const list = Array.isArray(params["diagnostics"])
        ? params["diagnostics"]
        : [];
      if (list.length === 0) this.diagnostics.delete(path);
      else this.diagnostics.set(path, list);
      events.diagnostics(this, path);
    });
    const progress = new Map<string, string>();
    hear("$/progress", (params) => {
      if (!isObject(params) || !isObject(params["value"])) return;
      const token = String(params["token"] as string | number);
      const value = params["value"];
      const kind = value["kind"];
      if (kind === "begin" && typeof value["title"] === "string")
        progress.set(token, value["title"]);
      const title = progress.get(token);
      if (title === undefined) return;
      if (kind === "end") progress.delete(token);
      events.progress(this, {
        token,
        title,
        ...(typeof value["message"] === "string"
          ? { message: value["message"] }
          : {}),
        ...(typeof value["percentage"] === "number"
          ? { percentage: value["percentage"] }
          : {}),
        done: kind === "end",
      });
    });
    hear(TelemetryEventNotification.method, () => undefined);
    connection.onRequest(WorkDoneProgressCreateRequest.method, () => null);
    connection.onRequest(ShowMessageRequest.method, async (params) => {
      if (!isObject(params)) return null;
      const actions = Array.isArray(params["actions"]) ? params["actions"] : [];
      const titles = actions.map((one) =>
        isObject(one) && typeof one["title"] === "string"
          ? one["title"]
          : String(one),
      );
      const choice = await events.ask(
        this,
        severityOfMessage(params["type"]),
        typeof params["message"] === "string" ? params["message"] : "",
        titles,
      );
      return choice === null ? null : (actions[choice] ?? null);
    });
    connection.onRequest(ShowDocumentRequest.method, async (params) => ({
      success: await events.showDocument(this, params),
    }));
    connection.onRequest(ApplyWorkspaceEditRequest.method, (params) =>
      events.applyEdit(this, params),
    );
    connection.onRequest(ConfigurationRequest.method, (params) => {
      const items =
        isObject(params) && Array.isArray(params["items"])
          ? params["items"]
          : [];
      const settings = this.#settings();
      return items.map((item) =>
        section(
          settings,
          isObject(item) && typeof item["section"] === "string"
            ? item["section"]
            : undefined,
        ),
      );
    });
    connection.onRequest(WorkspaceFoldersRequest.method, () =>
      this.#folders.map(folderOf),
    );
    connection.onRequest(RegistrationRequest.method, (params) => {
      const registrations =
        isObject(params) && Array.isArray(params["registrations"])
          ? params["registrations"]
          : [];
      for (const one of registrations) {
        if (
          !isObject(one) ||
          typeof one["id"] !== "string" ||
          typeof one["method"] !== "string"
        )
          continue;
        if (one["method"] === DidChangeWatchedFilesNotification.method) {
          this.#watch(one["id"], one["registerOptions"]);
          continue;
        }
        if (one["method"] === DidChangeWorkspaceFoldersNotification.method) {
          this.#folderChanges = true;
          continue;
        }
        const features = featuresOfRegistration(
          one["method"],
          one["registerOptions"],
        );
        if (features.length > 0) this.#registered.set(one["id"], features);
        const triggers = triggersOfRegistration(
          one["method"],
          one["registerOptions"],
        );
        if (Object.keys(triggers).length > 0)
          this.#registeredTriggers.set(one["id"], triggers);
        if (one["method"] === SemanticTokensRegistrationType.method) {
          const provider = semanticProviderOf(one["registerOptions"]);
          if (provider) this.#registeredSemantic.set(one["id"], provider);
        }
      }
      events.provides(this);
      return null;
    });
    connection.onRequest(UnregistrationRequest.method, (params) => {
      const list =
        isObject(params) && Array.isArray(params["unregisterations"])
          ? params["unregisterations"]
          : [];
      for (const one of list) {
        if (!isObject(one) || typeof one["id"] !== "string") continue;
        this.#registered.delete(one["id"]);
        this.#registeredTriggers.delete(one["id"]);
        this.#registeredSemantic.delete(one["id"]);
        if (this.#watchers.delete(one["id"]) && this.#watchers.size === 0)
          this.#unwatch();
      }
      events.provides(this);
      return null;
    });
    for (const refresh of [
      SemanticTokensRefreshRequest.method,
      InlayHintRefreshRequest.method,
      CodeLensRefreshRequest.method,
      DiagnosticRefreshRequest.method,
      InlineValueRefreshRequest.method,
    ])
      connection.onRequest(refresh, () => null);
  }

  // ---- file watching --------------------------------------------------------

  /**
   * `workspace/didChangeWatchedFiles`: the root's watcher where the host runs
   * (in a container, the bind mount's view, so a machine change is seen
   * through it), shared with the root's other servers and leaving out heavy
   * directories its patterns do not name (`rootWatcher.ts`); the changes its
   * globs match are sent in batches.
   */
  #watch(id: string, options: Json): void {
    const watchers =
      isObject(options) && Array.isArray(options["watchers"])
        ? options["watchers"]
        : [];
    const patterns: WatchPattern[] = [];
    for (const one of watchers) {
      if (!isObject(one)) continue;
      const glob = one["globPattern"];
      const kind = typeof one["kind"] === "number" ? one["kind"] : 7;
      if (typeof glob === "string")
        patterns.push(watchPattern(glob, undefined, kind));
      else if (isObject(glob) && typeof glob["pattern"] === "string") {
        const baseUri = glob["baseUri"];
        const base =
          typeof baseUri === "string"
            ? uriToPath(baseUri)
            : isObject(baseUri) && typeof baseUri["uri"] === "string"
              ? uriToPath(baseUri["uri"])
              : undefined;
        patterns.push(watchPattern(glob["pattern"], base, kind));
      }
    }
    this.#watchers.set(id, patterns);
    if (this.#watching !== undefined) {
      this.#watching.refresh();
      return;
    }
    this.#watching = watchRoot(this.root, {
      matches: (path, bit) =>
        [...this.#watchers.values()].some((list) =>
          list.some((pattern) => matchesPattern(pattern, this.root, path, bit)),
        ),
      included: () => {
        const names = new Set<string>();
        for (const list of this.#watchers.values())
          for (const pattern of list)
            for (const name of pattern.named) names.add(name);
        return names;
      },
      changed: (changes) => {
        if (this.#state !== "running") return;
        this.#notify(DidChangeWatchedFilesNotification.method, {
          changes: changes.map((change) => ({
            uri: pathToUri(change.path),
            type: change.type,
          })),
        });
      },
      log: (line) => this.#log(line),
    });
  }

  #unwatch(): void {
    this.#watching?.close();
    this.#watching = undefined;
  }
}

/** A registration's pattern, with what is cheap to test before its regex. */
function watchPattern(
  glob: string,
  base: string | undefined,
  kind: number,
): WatchPattern {
  // The glob's leading segments with no wildcard: a path not under them
  // (relative to its base) cannot match.
  const segments = glob.split("/");
  const literal: string[] = [];
  for (const segment of segments.slice(0, -1)) {
    if (/[*?{}[\]]/u.test(segment)) break;
    literal.push(segment);
  }
  // The directories left out by default that it asks for by name.
  const named = new Set(
    [...(base?.split(sep) ?? []), ...segments].filter((name) =>
      EXCLUDED.has(name),
    ),
  );
  return {
    base,
    prefix: literal.join("/"),
    regex: globRegex(glob),
    kind,
    named,
  };
}

/** Whether a change of `path` of kind `bit` is one `pattern` registered for. */
export function matchesPattern(
  pattern: WatchPattern,
  root: string,
  path: string,
  bit: number,
): boolean {
  if ((pattern.kind & bit) === 0) return false;
  const base = pattern.base ?? root;
  const rel = relative(base, path);
  if (rel.startsWith("..") || isAbsolute(rel)) return pattern.regex.test(path);
  if (
    pattern.prefix !== "" &&
    rel !== pattern.prefix &&
    !rel.startsWith(`${pattern.prefix}/`)
  )
    return pattern.regex.test(path);
  return pattern.regex.test(rel) || pattern.regex.test(path);
}

export interface WatchPattern {
  readonly base: string | undefined;
  /** The glob's leading literal directories, `/`-joined; `""`: none. */
  readonly prefix: string;
  readonly regex: RegExp;
  /** LSP's `WatchKind` bits: 1 create, 2 change, 4 delete. */
  readonly kind: number;
  /** The names of `EXCLUDED` it asks for by name. */
  readonly named: ReadonlySet<string>;
}

/** An LSP glob (`**`, `*`, `?`, `{a,b}`, `[…]`) as a regular expression. */
export function globRegex(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else out += ".*";
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "{") out += "(?:";
    else if (c === "}") out += ")";
    else if (c === "," && out.includes("(?:")) out += "|";
    else if (c === "[") {
      const end = glob.indexOf("]", i);
      if (end < 0) out += "\\[";
      else {
        out += `[${glob.slice(i + 1, end).replace(/^!/u, "^")}]`;
        i = end;
      }
    } else out += c.replace(/[.+^$()|\\]/gu, (m) => `\\${m}`);
  }
  return new RegExp(`^${out}$`, "u");
}

/** `workspace/configuration`: a dotted section of the settings, or all of them. */
export function section(
  settings: { readonly [key: string]: JsonValue },
  name: string | undefined,
): Json {
  if (name === undefined || name === "") return settings;
  let value: Json = settings;
  for (const part of name.split(".")) {
    if (!isObject(value)) return null;
    value = value[part];
  }
  return value ?? null;
}

export type Resolved =
  | { readonly kind: "found"; readonly path: string }
  | { readonly kind: "missing"; readonly searched: readonly string[] };

/** A program by name on `PATH`, or a path as it is. */
export function resolveProgram(name: string, env: NodeJS.ProcessEnv): Resolved {
  if (name.includes("/")) return { kind: "found", path: name };
  // Only PATH's absolute folders: `.` or `node_modules/.bin` would be
  // wherever the server starts, a repository's folder.
  const searched = (env["PATH"] ?? "")
    .split(delimiter)
    .filter((dir) => dir.startsWith("/"));
  for (const dir of searched) {
    const path = join(dir, name);
    try {
      accessSync(path, constants.X_OK);
      return { kind: "found", path };
    } catch {
      // Not here: the next.
    }
  }
  return { kind: "missing", searched };
}

/** What a refusal ends with: how it is asked again. */
const AGAIN = " (starting it again, :lsp restart, asks again)";

/** A server's `PATH` when none of the one it would have is absolute. */
export const FALLBACK_PATH = "/usr/bin:/bin";

/**
 * `env` with its `PATH` holding only absolute folders: a server's own
 * `#!/usr/bin/env node`, or a program it runs by name, would otherwise find
 * one in `.` or `node_modules/.bin` of the folder it runs in. One with
 * none left, or none at all, is `FALLBACK_PATH`, not an empty one (which
 * some shells and `execvp` read as the current folder). Applied to the
 * environment as spawned, after the wire's and a `resolveLaunch`'s.
 */
export function absolutePath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = (env["PATH"] ?? "")
    .split(delimiter)
    .filter((dir) => dir.startsWith("/"))
    .join(delimiter);
  return { ...env, PATH: kept === "" ? FALLBACK_PATH : kept };
}

function folderOf(path: string): { uri: string; name: string } {
  return { uri: pathToUri(path), name: basename(path) };
}

function basename(path: string): string {
  return (
    path
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? path
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function text(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
