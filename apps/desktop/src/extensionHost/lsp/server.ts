/**
 * One language server: one (name, root) of `docs/language-servers.md`,
 * "What the client does". It is started at its first document, given
 * `initialize` with this client's capabilities, fed its documents, asked the
 * page's requests, and answers what the server asks of the client.
 *
 * - **Its process** runs where the host runs: the program is resolved on
 *   the host's own `PATH` (a toolchain host's is the toolchain's), and one
 *   that is not found fails naming the directories searched.
 * - **A death** is met with a start again under the hosts'
 *   restart rule (`EXTENSION_RESTARTS`), its documents opened again as
 *   they are now; past the rule it is `failed`, with its last stderr.
 * - **Back-pressure.** Reading its stdout stops while the host's own
 *   outbound is congested (`Outbound`), so a server's volume waits in its
 *   pipe rather than in the host's memory.
 */

import { stderrEnd } from "../../model/programSaid.js";
import { limitLength } from "../../model/amounts.js";
import { isMissing } from "../../model/isMissing.js";
import { later } from "../../model/later.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { endedWords } from "../../model/endedWords.js";
import { stillRuns } from "../../model/stillRuns.js";
import { isRecord, listIn, asRecord } from "../../model/record.js";
import {
  programSettingsOf,
  type ProgramSetting,
} from "../../model/workspaceSettings.js";
import { failureText } from "../../model/failure.js";
import type {
  FeatureAnswer,
  Feature,
  RequestAt,
  RequestFeature,
} from "../../model/languageRequests.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";

import { fileKey, type FileRef } from "../../model/workspaceFile.js";
import {
  type LspMessageSeverity,
  type LspTriggers,
  type LspInstanceInfo,
  type LspProgress,
  type LspServerFailure,
  type ProgramRefused,
} from "../../ipc/extensionHost.js";
import {
  mergeSettings,
  settingsSection,
  type SettingsTree,
} from "../../model/workspaceSettings.js";
import { honouredSettings, settingsProgram } from "./interpreters.js";
import {
  EXTENSION_RESTARTS,
  RestartBudget,
} from "../../model/restartBudget.js";
import { PartHooks, type PartLink } from "./partHooks.js";
import { absolutePath, resolveProgram } from "./program.js";
import { Provided } from "./provided.js";
import { setCapped } from "../../model/setCapped.js";
import { WatchedFiles } from "./watchedFiles.js";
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
  TextDocumentSyncKind,
  UnregistrationRequest,
  WorkDoneProgressCreateRequest,
  WorkspaceFoldersRequest,
  SemanticTokensRefreshRequest,
  InlayHintRefreshRequest,
  CodeLensRefreshRequest,
  DiagnosticRefreshRequest,
  InlineValueRefreshRequest,
  type InitializeParams,
} from "vscode-languageserver-protocol/node";

import {
  LspConnection,
  ResponseError,
  type CancellationToken,
  PROGRESS,
} from "./connection.js";
import {
  AnswerError,
  exchange,
  clientCapabilitiesWithout,
  pathToUri,
  severityOfMessage,
  uriToPath,
  type Paths,
  type VersionOf,
} from "./convert.js";
import type { DocText } from "./docText.js";
import type { TraceRing } from "./trace.js";
import { SemanticTokenStore } from "./semanticTokens.js";
import { baseName } from "../../model/pathNames.js";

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
  readonly file: FileRef;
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
    severity: LspMessageSeverity,
    text: string,
  ): void;
  progress(server: LanguageServer, progress: Omit<LspProgress, "server">): void;
  ask(
    server: LanguageServer,
    severity: LspMessageSeverity,
    text: string,
    actions: readonly string[],
  ): Promise<number | null>;
  showDocument(server: LanguageServer, params: unknown): Promise<boolean>;
  applyEdit(server: LanguageServer, params: unknown): Promise<unknown>;
}

/** Said, with why, where main did not answer whether its program may run. */
const CANNOT_ASK = "プログラムを実行してよいか DevHub に確かめられませんでした";

export interface LanguageServerOptions {
  readonly config: HostedServer;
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
  ) => Promise<ProgramRefused | undefined>;
}

/** How long `shutdown` may take before `exit`, and `exit` before a kill. */
const SHUTDOWN_MS = 3_000;
const EXIT_MS = 2_000;

/** The most pieces of work one server has under way at once: past it the oldest is taken as over. */
const PROGRESS_MOST = 1_000;

/**
 * How long `initialize` may go unanswered before it is said. A big project's
 * server may need longer, so it is said and never ended for it: whether to
 * wait on or start it again is the person's to decide.
 */
export const INITIALIZE_LATE_MS = 3 * 60_000;

export type ServerState = LspInstanceInfo["state"];

export class LanguageServer {
  readonly config: HostedServer;
  readonly root: string;
  readonly #options: LanguageServerOptions;
  readonly #budget: RestartBudget;
  readonly docs = new Set<ServedDoc>();
  /** Its own diagnostics, as it sent them, by its path. */
  readonly diagnostics = new Map<string, readonly unknown[]>();
  /** Until its first start as after a stop: it has no process. */
  #state: ServerState = "stopping";
  /** The generation whose program main is being asked about (`#run`). */
  #asking: number | undefined;
  /** A `recheck` came while it was asked: ask again once spawned. */
  #askAgain = false;
  #message: string | undefined;
  /** Whose trust it waits for while `untrusted` (`ProgramRefused.folder`). */
  #waitsFor: string | null = null;
  /** Why it does not run (`failure`). */
  #failure: Omit<LspServerFailure, "server"> | undefined;
  #restarts = 0;
  #process: ChildProcessWithoutNullStreams | undefined;
  #connection: LspConnection | undefined;
  #command: readonly string[];
  readonly #provided: Provided;
  /** Each document's last semantic tokens, server's and page's (`semanticTokens.ts`). */
  readonly #semantic = new SemanticTokenStore((line) => {
    this.#log(line);
  });
  readonly #watched: WatchedFiles;
  #unfollowed: string | undefined;
  #stderrTail = "";
  #saveText = false;
  #folders: readonly string[];
  /** Those it was last told: at `initialize`, or since. */
  #toldFolders: readonly string[] = [];
  /** It takes `workspace/didChangeWorkspaceFolders` (said in `initialize` or registered). */
  #folderChanges = false;
  /** `TextDocumentSyncKind`: 0 none, 1 the whole text, 2 incremental. */
  #syncKind: TextDocumentSyncKind = TextDocumentSyncKind.Incremental;
  /** Set once DevHub stops it: its exit is nobody's news. */
  #stopping: Promise<void> | undefined;
  readonly #parts: PartHooks;
  /** Each start and stop: a launch resolved for an earlier one is dropped. */
  #generation = 0;

  constructor(options: LanguageServerOptions) {
    this.#options = options;
    this.config = options.config;
    this.root = options.root;
    this.#folders = options.folders ?? [options.root];
    this.#command = options.config.command;
    this.#provided = new Provided(options.config.disable);
    this.#parts = new PartHooks(options.link, (line) => {
      this.#anomaly(line);
    });
    this.#watched = new WatchedFiles(options.root, {
      changed: (changes) => {
        if (!this.#live) return;
        this.#notify(DidChangeWatchedFilesNotification.method, {
          changes: changes.map((change) => ({
            uri: pathToUri(change.path),
            type: change.type,
          })),
        });
      },
      log: (line) => this.#log(line),
      unfollowed: (said) => {
        if (said === this.#unfollowed) return;
        this.#unfollowed = said;
        this.#options.events.changed(this);
      },
    });
    this.#budget = new RestartBudget(EXTENSION_RESTARTS);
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

  /** Whose trust it waits for, while `untrusted`: a folder, or `null` for the Workspace's own. */
  get waitsFor(): string | null {
    return this.#waitsFor;
  }

  /**
   * Why it does not run, from its failing until it runs; none for what main
   * decided and says itself (`#refused`).
   */
  get failure(): Omit<LspServerFailure, "server"> | undefined {
    return this.#failure;
  }

  /** That folders of its root cannot be followed for it, in the person's words, while they cannot. */
  get unfollowed(): string | undefined {
    return this.#unfollowed;
  }

  /** Its process's, while it has one. */
  get pid(): number | undefined {
    return this.#process?.pid;
  }

  /** How often it was started again after it died. */
  get restarts(): number {
    return this.#restarts;
  }

  /** It runs, its handshake done: only then is it told or asked anything. */
  get #live(): boolean {
    return this.#state === "running";
  }

  /** What it provides now: none until it runs. */
  features(): readonly Feature[] {
    if (!this.#live) return [];
    return this.#provided.features();
  }

  /** Its trigger characters now, by feature: none until it runs. */
  triggers(): LspTriggers {
    if (!this.#live) return {};
    return this.#provided.triggers();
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

  /** Start it, unless it is started: two restarts that waited for one stop make one process. */
  start(): void {
    if (this.#state === "starting" || this.#live) return;
    this.#begin();
  }

  /** Whether what start `generation` asked for is of no use now: started again since, or stopping. */
  #stale(generation: number): boolean {
    return generation !== this.#generation || this.#stopping !== undefined;
  }

  /**
   * A start: the command its settings choose (`interpreters.ts`), then, for
   * a part's server, the launch its part resolves (the part
   * is started first, so a `resolveLaunch` it registers in `activate` is
   * asked), then run.
   */
  #begin(): void {
    this.#stopping = undefined;
    this.#setState("starting", undefined);
    const generation = ++this.#generation;
    if (this.config.unavailable !== undefined) {
      this.#refused(`${this.name}: ${this.config.unavailable}`);
      return;
    }
    const settings = this.#settings();
    const chosen = settingsProgram(this.config.command, settings, this.#folder);
    if (chosen.kind === "failed") {
      this.#fail(chosen.reason, chosen.detail);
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
          if (this.#stale(generation)) return;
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
          if (this.#stale(generation)) return;
          this.#fail(
            "拡張機能のパートが起動のしかたを決められませんでした",
            `: ${failureText(failure)}`,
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
    if (!this.#live) return;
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
        `プログラム ${command[0] ?? ""} が PATH にありません`,
        `（${resolved.searched.length === 0 ? "PATH に絶対パスのフォルダがないため、どこも探していません" : `探した場所: ${resolved.searched.join(", ")}`}）`,
      );
      return;
    }
    if (!resolved.path.startsWith("/")) {
      this.#fail(
        "プログラムが相対パスで指定されています。絶対パスか PATH 上の名前で指定してください",
        `（${resolved.path} が指すプログラムは、言語サーバーが起動する場所によって変わります）`,
      );
      return;
    }
    const argv = [resolved.path, ...command.slice(1)];
    const stale = (): boolean => this.#stale(generation);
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
          this.#turnedDown("を起動しません", refused);
          return;
        }
        this.#spawn(argv, env);
        // Trust changed while it was asked: asked again, now spawned.
        if (this.#askAgain) void this.recheck();
      },
      (failure: unknown) => {
        if (stale()) return;
        this.#asking = undefined;
        this.#fail(CANNOT_ASK, `: ${failureText(failure)}${AGAIN}`);
      },
    );
  }

  /**
   * Which folders are trusted changed (`host/recheck`): a spawned server's
   * program is asked again, and one now refused is stopped, saying why. One
   * that waited for trust is started, which asks again.
   */
  async recheck(): Promise<void> {
    // Being asked about: the answer may be of the trust before, so it is
    // asked again once spawned.
    if (this.#asking === this.#generation && this.#process === undefined) {
      this.#askAgain = true;
      return;
    }
    if (this.#state === "untrusted") {
      this.start();
      return;
    }
    // Spawned (starting or running): asked here again.
    if (this.#process === undefined || this.#stopping !== undefined) return;
    const generation = this.#generation;
    let refused: ProgramRefused | undefined;
    try {
      refused = await this.#options.checkProgram(
        this.#command,
        programSettingsOf(this.#settings()),
      );
    } catch (failure: unknown) {
      refused = {
        kind: "refused",
        reason: `${CANNOT_ASK}: ${failureText(failure)}`,
      };
    }
    if (refused === undefined || generation !== this.#generation) return;
    await this.stop();
    this.#turnedDown("を停止しました", refused);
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
      this.#fail(
        "プログラムを起動できませんでした",
        `: ${failureText(failure)}`,
      );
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
      this.#log(`[stdin] ${failureText(error)}`);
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
    // Decoded by the stream: a character may lie across two chunks.
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.#stderrTail = stderrEnd(this.#stderrTail, chunk);
      this.#options.trace.system("stderr", chunk);
    });
    let ended = false;
    const end = (how: string, detail = ""): void => {
      if (ended) return;
      ended = true;
      this.#exited(child, connection, how, detail);
    };
    child.on("error", (error) => {
      const program = baseName(argv[0] ?? "");
      end(
        isMissing(error)
          ? `プログラム ${program} がありません`
          : `プログラム ${program} を実行できません`,
        `: ${failureText(error)}`,
      );
    });
    child.on("exit", (code, signal) => {
      end(`プログラムが${endedWords({ code, signal })} で終了しました`);
    });
    this.#options.trace.started(
      `started: ${this.#command.join(" ")} (pid ${String(child.pid)}) in ${this.root}`,
    );
    void this.#initialize(connection);
  }

  /**
   * Its workspace folders now: a running server that takes
   * `workspace/didChangeWorkspaceFolders` is told what was added and
   * removed, one still starting once it runs; one that does not keeps those
   * of its `initialize`, said in its log. Either way a start again is given
   * these.
   */
  setFolders(folders: readonly string[]): void {
    const now = this.#folders;
    if (
      folders.length === now.length &&
      folders.every((one) => now.includes(one))
    )
      return;
    this.#folders = [...folders];
    if (this.#live) this.#tellFolders();
  }

  /** It is told its folders now, where they are others than it was told. */
  #tellFolders(): void {
    const folders = this.#folders;
    const told = this.#toldFolders;
    const added = folders.filter((one) => !told.includes(one));
    const removed = told.filter((one) => !folders.includes(one));
    if (added.length + removed.length === 0) return;
    if (!this.#folderChanges) {
      this.#log(
        `its workspace folders are now ${folders.join(", ") || "none"}; it does not take workspace/didChangeWorkspaceFolders, so it is told at its next start`,
      );
      return;
    }
    this.#toldFolders = folders;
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
    if (this.#live) this.#didOpen(doc);
  }

  /** `changes` are LSP's, incremental; a server that syncs whole texts is sent the text. */
  change(doc: ServedDoc, changes: readonly unknown[]): void {
    if (!this.#live || !this.docs.has(doc)) return;
    if (this.#syncKind === TextDocumentSyncKind.None) return;
    this.#notify(DidChangeTextDocumentNotification.method, {
      textDocument: { uri: doc.uri, version: doc.version },
      contentChanges:
        this.#syncKind === TextDocumentSyncKind.Full
          ? [{ text: doc.text.text }]
          : changes,
    });
  }

  save(doc: ServedDoc): void {
    if (!this.#live || !this.docs.has(doc)) return;
    this.#notify(DidSaveTextDocumentNotification.method, {
      textDocument: { uri: doc.uri },
      ...(this.#saveText ? { text: doc.text.text } : {}),
    });
  }

  close(doc: ServedDoc): void {
    if (!this.docs.delete(doc)) return;
    this.#semantic.forget(doc.uri);
    if (this.#live)
      this.#notify(DidCloseTextDocumentNotification.method, {
        textDocument: { uri: doc.uri },
      });
  }

  /**
   * Ask it `feature` of `doc`; cancelling `token` sends `$/cancelRequest`.
   * The answer is the feature's own (`Requests`).
   */
  async request<F extends RequestFeature>(
    feature: F,
    doc: ServedDoc,
    at: RequestAt<F>,
    token: CancellationToken,
  ): Promise<FeatureAnswer<F>> {
    const connection = this.#connection;
    if (!this.#live || connection === undefined) throw this.notRunning();
    if (this.#provided.disabled.has(feature))
      throw new ResponseError(
        LSPErrorCodes.RequestFailed,
        `${this.name}: ${feature} is switched off in its settings (disable)`,
      );
    const ask = (method: string, params: unknown): Promise<unknown> =>
      this.#parts.ask(connection, method, params, token, true);
    return await exchange(feature, at, {
      uri: doc.uri,
      version: doc.version,
      diagnostics: this.diagnostics.get(doc.path) ?? [],
      paths: this.#options.paths,
      versions: () => this.versions(),
      textIn: (range) => doc.text.textIn(range),
      wordAt: (pos) => doc.text.wordAt(pos),
      legend: () => this.#provided.semantic()?.legend,
      ask,
      tokens: (previousResultId) => {
        const provider = this.#provided.semantic();
        if (provider === undefined)
          throw new AnswerError(`${this.name} gave no semantic token legend`);
        return this.#semantic.full(
          doc.uri,
          previousResultId,
          provider,
          ask,
          () => token.isCancellationRequested,
        );
      },
    });
  }

  /**
   * The versions its documents have now, kept as they are. What it does not
   * follow (another server's language, `TextDocumentSyncKind.None`) has none:
   * it reads the file on the disk.
   */
  versions(): VersionOf {
    const had = new Map<string, number>();
    if (this.#syncKind !== TextDocumentSyncKind.None)
      for (const doc of this.docs) had.set(fileKey(doc.file), doc.version);
    return (file) => had.get(fileKey(file));
  }

  /** Stop it (`shutdown`, `exit`, a kill if it lingers); its exit is not a death. */
  stop(): Promise<void> {
    if (this.#stopping !== undefined) return this.#stopping;
    this.#generation++;
    const child = this.#process;
    const connection = this.#connection;
    this.#watched.stop();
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
        if (!stillRuns(child)) resolve();
        else child.once("exit", () => resolve());
      });
      await Promise.race([
        connection.request(ShutdownRequest.method, null).catch(() => undefined),
        later(SHUTDOWN_MS),
      ]);
      // Written before stdin ends: the library writes a turn later.
      await connection.notify(ExitNotification.method, null);
      child.stdin.end();
      await Promise.race([exited, later(EXIT_MS)]);
      if (stillRuns(child)) {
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
    this.#watched.stop();
    this.#process?.kill("SIGTERM");
  }

  /** A part's own request to it (`languages.sendRequest`): as given, after what is queued. */
  partRequest(method: string, params: unknown): Promise<unknown> {
    const connection = this.#connection;
    if (!this.#live || connection === undefined)
      return Promise.reject(this.notRunning());
    return this.#parts.ask(connection, method, params, undefined, false);
  }

  /** A part's own notification to it (`languages.sendNotification`). */
  partNotify(method: string, params: unknown): void {
    if (!this.#live) throw this.notRunning();
    this.#notify(method, params, false);
  }

  // ---- inside --------------------------------------------------------------

  /** Why it cannot be asked anything now. */
  notRunning(): ResponseError {
    return new ResponseError(
      LSPErrorCodes.RequestFailed,
      `${this.name} is ${this.#state}${this.#message === undefined ? "" : `: ${this.#message}`}`,
    );
  }

  /** A notification of DevHub's (or, `hook` false, a part's own) to its process, while it has one. */
  #notify(method: string, params: unknown, hook = true): void {
    if (this.#connection !== undefined)
      this.#parts.notify(this.#connection, method, params, hook);
  }

  /** DevHub's own news of it, to its parts (`PartHooks.tellParts`). */
  tellParts(method: string, params: unknown): boolean {
    return this.#parts.tellParts(method, params);
  }

  #setState(state: ServerState, message: string | undefined): void {
    const was = this.#state;
    this.#state = state;
    this.#message = message;
    if (state === "running") this.#failure = undefined;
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
    const from = settingsSection(this.#settings(), name);
    return mergeSettings(
      this.config.initOptions,
      isRecord(from) ? (from as SettingsTree) : {},
    );
  }

  /** It does not run: `reason` is all a notice draws of it (`LspServerFailure`), `detail` what its status and trace say after that. */
  #fail(reason: string, detail = ""): void {
    const message = `${this.name}: ${reason}${detail}`;
    this.#log(message);
    this.#failure = { message, reason };
    this.#setState("failed", message);
  }

  /** It does not run because main says so, and tells the person itself. */
  #refused(message: string): void {
    this.#log(message);
    this.#failure = undefined;
    this.#setState("failed", message);
  }

  /** Main's answer that it may not run: it waits for a folder's trust, or is refused. */
  #turnedDown(what: string, refused: ProgramRefused): void {
    if (refused.kind === "refused") {
      this.#refused(`${this.name} ${what}: ${refused.reason}${AGAIN}`);
      return;
    }
    this.#log(`${this.name} ${what}: ${refused.reason}`);
    this.#failure = undefined;
    this.#waitsFor = refused.folder;
    this.#setState("untrusted", refused.reason);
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
    const late = setTimeout(() => {
      this.#late(connection);
    }, INITIALIZE_LATE_MS);
    let result: unknown;
    this.#toldFolders = this.#folders;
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
      this.#log(`initialize failed: ${failureText(failure)}`);
      this.#process?.kill("SIGKILL");
      return;
    } finally {
      clearTimeout(late);
    }
    if (connection !== this.#connection || this.#stopping !== undefined) return;
    const capabilities = isRecord(result) ? result["capabilities"] : undefined;
    const encoding = isRecord(capabilities)
      ? capabilities["positionEncoding"]
      : undefined;
    if (encoding !== undefined && encoding !== "utf-16") {
      this.#fail(
        `文字位置の単位が ${String(encoding)} です。DevHub は utf-16 にしか対応していません`,
      );
      this.#process?.kill("SIGKILL");
      return;
    }
    this.#provided.initialized(capabilities);
    const sync = isRecord(capabilities)
      ? capabilities["textDocumentSync"]
      : undefined;
    const save = isRecord(sync) ? sync["save"] : undefined;
    const kind =
      typeof sync === "number"
        ? sync
        : isRecord(sync)
          ? sync["change"]
          : undefined;
    this.#syncKind =
      kind === TextDocumentSyncKind.None || kind === TextDocumentSyncKind.Full
        ? kind
        : TextDocumentSyncKind.Incremental;
    const workspace = isRecord(capabilities)
      ? capabilities["workspace"]
      : undefined;
    const folders = isRecord(workspace)
      ? workspace["workspaceFolders"]
      : undefined;
    const changes = isRecord(folders)
      ? folders["changeNotifications"]
      : undefined;
    this.#folderChanges = changes === true || typeof changes === "string";
    this.#saveText = isRecord(save) && save["includeText"] === true;
    void connection.notify(InitializedNotification.method, {});
    const settings = this.#settings();
    if (Object.keys(settings).length > 0)
      this.#notify(DidChangeConfigurationNotification.method, { settings });
    this.#setState("running", undefined);
    this.#tellFolders();
    for (const doc of this.docs) this.#didOpen(doc);
  }

  /** It has not answered `initialize` for `INITIALIZE_LATE_MS`: still starting, and said. */
  #late(connection: LspConnection): void {
    if (connection !== this.#connection || this.#stopping !== undefined) return;
    this.#anomaly(
      `it has not answered initialize for ${limitLength(INITIALIZE_LATE_MS, "en")}; DevHub waits on (:lsp restart ${this.name} starts it again)`,
    );
    this.#setState(
      "starting",
      `${limitLength(INITIALIZE_LATE_MS)}たっても起動が終わっていません。大きなプロジェクトではさらにかかることがあるため、そのまま待っています。変わらなければ :lsp restart ${this.name} で起動し直してください（記録は :lsp trace ${this.name}）`,
    );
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
    detail: string,
  ): void {
    const said = `${this.name}: ${how}${detail}`;
    connection.end(said);
    if (this.#process !== child) return;
    this.#process = undefined;
    this.#connection = undefined;
    this.#provided.ended();
    this.#semantic.clear();
    this.#watched.stop();
    this.#log(said);
    // Its diagnostics went with it.
    for (const path of [...this.diagnostics.keys()]) {
      this.diagnostics.delete(path);
      this.#options.events.diagnostics(this, path);
    }
    if (this.#stopping !== undefined) return;
    if (this.#state === "failed") return;
    const { again, rest } = this.#budget.died(
      this.#options.now(),
      this.#stderrTail,
    );
    if (!again) {
      this.#fail(`起動し直しても、${how}`, `${detail}${rest}`);
      return;
    }
    this.#restarts++;
    this.#log(`restarting (${String(this.#restarts)})`);
    this.#begin();
  }

  #install(connection: LspConnection): void {
    const events = this.#options.events;
    const link = this.#options.link;
    connection.onOther(
      (method, params) => this.#parts.heard(method, params, undefined),
      (method, params) =>
        link?.hooks()?.requests.has(method)
          ? link.request(method, params)
          : undefined,
    );
    const hear = (method: string, listener: (params: unknown) => void): void =>
      connection.onNotification(method, (params) => {
        this.#parts.heard(method, params, listener);
      });
    // Kept in its trace as it came, whatever the level (`trace.ts`).
    hear(LogMessageNotification.method, () => undefined);
    hear(ShowMessageNotification.method, (params) => {
      if (!isRecord(params) || typeof params["message"] !== "string") return;
      events.message(
        this,
        severityOfMessage(params["type"]),
        params["message"],
      );
    });
    hear(PublishDiagnosticsNotification.method, (params) => {
      if (!isRecord(params) || typeof params["uri"] !== "string") return;
      const path = uriToPath(params["uri"]);
      if (path === undefined) return;
      const list: unknown = params["diagnostics"];
      if (!Array.isArray(list)) {
        this.#anomaly(
          `the diagnostics it published of ${path} are not a list, so those before stay`,
        );
        return;
      }
      if (list.length === 0) this.diagnostics.delete(path);
      else this.diagnostics.set(path, list);
      events.diagnostics(this, path);
    });
    const progress = new Map<string, string>();
    hear(PROGRESS, (params) => {
      if (!isRecord(params) || !isRecord(params["value"])) return;
      const token = String(params["token"] as string | number);
      const value = params["value"];
      const kind = value["kind"];
      if (kind === "begin" && typeof value["title"] === "string") {
        const gone = setCapped(progress, token, value["title"], PROGRESS_MOST);
        // Said to be over, for one the pages would show for ever.
        if (gone !== undefined)
          events.progress(this, { token: gone[0], title: gone[1], done: true });
      }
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
      if (!isRecord(params)) return null;
      const actions = listIn(params["actions"]);
      const titles = actions.map((one) =>
        isRecord(one) && typeof one["title"] === "string"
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
      const items = listIn(asRecord(params)?.["items"]);
      const settings = this.#settings();
      return items.map((item) =>
        settingsSection(
          settings,
          isRecord(item) && typeof item["section"] === "string"
            ? item["section"]
            : undefined,
        ),
      );
    });
    connection.onRequest(WorkspaceFoldersRequest.method, () =>
      this.#folders.map(folderOf),
    );
    connection.onRequest(RegistrationRequest.method, (params) => {
      const registrations = listIn(asRecord(params)?.["registrations"]);
      for (const one of registrations) {
        if (
          !isRecord(one) ||
          typeof one["id"] !== "string" ||
          typeof one["method"] !== "string"
        )
          continue;
        if (one["method"] === DidChangeWatchedFilesNotification.method) {
          this.#watched.register(one["id"], one["registerOptions"]);
          continue;
        }
        if (one["method"] === DidChangeWorkspaceFoldersNotification.method) {
          this.#folderChanges = true;
          if (this.#live) this.#tellFolders();
          continue;
        }
        this.#provided.register(
          one["id"],
          one["method"],
          one["registerOptions"],
        );
      }
      events.provides(this);
      return null;
    });
    connection.onRequest(UnregistrationRequest.method, (params) => {
      const list = listIn(asRecord(params)?.["unregisterations"]);
      for (const one of list) {
        if (!isRecord(one) || typeof one["id"] !== "string") continue;
        this.#provided.unregister(one["id"]);
        this.#watched.unregister(one["id"]);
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
}

/** What a refusal ends with: how it is asked again. */
const AGAIN = " (:lsp restart で起動し直すと、もう一度確かめます)";

function folderOf(path: string): { uri: string; name: string } {
  return { uri: pathToUri(path), name: baseName(path) };
}
