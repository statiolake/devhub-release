/**
 * The broker (`docs/extensions.md`, "The broker"), in the UI host on
 * this Mac: every `part/*` and `ext/*` message goes through it. For each
 * call it
 *
 * - **knows the caller by the port it came in on**: a Workspace's host
 *   (its place told by main with the port, `HostPlaceWire`) or a `ui`
 *   part's Worker (its port is its identity). A host's word about which
 *   part is calling is believed only about the parts the broker started on
 *   that host: a forged caller gets that host's grants at most, and never
 *   the `ui` role;
 * - **checks the capability** (`access.ts`): the manifest, the approval in
 *   the lock and, for a remote part, the per-host grants. A refusal is
 *   `RPC_ERRORS.permission` with the capability and the `hosts` line that
 *   would grant it, a `PermissionError` in the part;
 * - **forwards** it: to another part (activating it first), or to the
 *   service that serves the member (`serve`). A member nothing serves is
 *   refused, saying so;
 * - **logs** it (`callLog.ts`).
 *
 * Activation (`ext/activate` from a page, `startup` when a host connects, a
 * part another part calls) runs only what main configured, which is
 * what the person allowed; it has main deliver the extension to the part's place
 * (`ext/deliver`), and starts the part in its host (`part/start`) or, for
 * a `ui` part, in the runner (`part/runUi`). One that can run the folder's
 * code main gives only where the folder is trusted: it waits for that, which
 * is no failure (`WaitsForTrust`; main says it to the person). A part that dies is
 * started again under the restart rule (`EXTENSION_RESTARTS`), then is `down`.
 */

import { textOrJson } from "../../model/jsonValue.js";
import { endedAs } from "../../model/endedWords.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  type BrokerConfig,
  type BrokerExtension,
  type BrokerMethods,
  type ExtCallParams,
  type ExtensionInfoWire,
  type HostPlaceWire,
  type PartAddress,
  type PartCallParams,
  type PartInit,
  type PartStateWire,
  PART_CALL_TIMEOUT_MS,
  partKey,
} from "../../ipc/extensionBroker.js";
import {
  isOpen,
  type HostLogLevel,
  describePeer,
  type HostPeer,
  type RpcError,
  type RpcPeer,
  refused,
  partOf,
} from "../../ipc/extensionHost.js";
import {
  memberNamed,
  type ApiMemberName,
} from "../../model/extensions/apiMembers.js";
import {
  effectiveCapabilities,
  partPlace,
  type PartPlace,
} from "../../model/extensions/capabilities.js";
import {
  languageOf,
  rolesOf,
  partsForEvent,
  type ActivationEvent,
  type PartManifest,
} from "../../model/extensions/manifest.js";
import {
  EXTENSION_RESTARTS,
  RestartBudget,
  spentInLog,
} from "../../model/restartBudget.js";
import { Redactions } from "../../model/redactions.js";
import {
  partPlaceLabel,
  memberRefusal,
  workspaceRefusal,
  type Caller,
  homeOf,
} from "../../ipc/extensionAccess.js";
import { WaitsForTrust, type Service } from "./access.js";
import { CallLog } from "./callLog.js";
import { BrokerCommands } from "./commands.js";
import { BrokerSettings } from "./settings.js";
import { PartFiles } from "./partFiles.js";
import {
  Subscriptions,
  type Subscription,
  type MemberServices,
} from "./subscriptions.js";
import { BrokerPages } from "./pages.js";
import { BrokerLanguages } from "./languages.js";
import { BrokerEditor } from "./editor.js";
import { BrokerServices } from "./services.js";
import { BrokerFrames } from "./frames.js";
import type { PlacedPart, OpenWorkspace } from "../../ipc/extensionBroker.js";
import { placedPartKey } from "./placedPart.js";

interface AttachedHost {
  readonly kind: "host";
  readonly rpc: RpcPeer;
  readonly workspace: WorkspaceId;
  readonly roles: readonly PartRole[];
  readonly place: HostPlaceWire;
  /** `extension\0role` of each part the broker started on this port. */
  readonly started: Set<string>;
}

interface UiPartConnection {
  readonly kind: "uiPart";
  readonly rpc: RpcPeer;
  readonly extension: string;
  /** Why the runner ended its Worker (`part/exited`), before the port closed. */
  exited: string | undefined;
}

type Connection = AttachedHost | UiPartConnection;

/** The Workspace whose part is on a port; `null` for a `ui` part's. */
function workspaceOn(connection: Connection): WorkspaceId | null {
  return connection.kind === "host" ? connection.workspace : null;
}

interface Instance extends PlacedPart {
  state: PartStateWire;
  message: string | undefined;
  connection: Connection | undefined;
  placeLabel: string;
  starting: Promise<Connection> | undefined;
  /** It runs because its Workspace's folder is trusted (`ext/deliver`). */
  byTrust: boolean;
  readonly budget: RestartBudget;
}

/** The Workspace whose host a part runs on: every part's but a `ui` part's. */
function hostedIn({ role, repository, workspace }: PlacedPart): WorkspaceId {
  if (workspace === null)
    throw new Error(`the ${role} part of ${repository} is of no Workspace`);
  return workspace;
}

export interface BrokerOptions {
  readonly now: () => number;
  /** A line of the UI host's own log. */
  readonly log: (level: HostLogLevel, text: string) => void;
}

/** A part in its place, as the log names it. */
function partCalled(role: PartRole, placeLabel: string): string {
  return `${role}@${placeLabel}`;
}

/** Whether `instance` did not activate and waits for the next event to start it again. */
const notRunning = (instance: Instance): boolean =>
  instance.state === "crashed" && instance.starting === undefined;

export class Broker {
  readonly #options: BrokerOptions;
  readonly redactions = new Redactions();
  readonly #logs = new Map<string, CallLog>();
  readonly #services = new Map<string, Service>();
  readonly #hosts = new Set<AttachedHost>();
  readonly #uiParts = new Map<string, UiPartConnection>();
  readonly #uiWaiters = new Map<string, ((c: UiPartConnection) => void)[]>();
  readonly #pages = new Map<WorkspaceId, RpcPeer>();
  /** Extensions' pages on the Editor pages and page hosts. */
  readonly #pagesOf: BrokerPages;
  /** UI state, the clipboard, the browser, the terminal, other Workspaces. */
  readonly #servicesOf: BrokerServices;
  /** A part's messages to its own servers. */
  readonly #languagesOf: BrokerLanguages;
  /** A Workspace's `editor` on its Editor page. */
  readonly #editorOf: BrokerEditor;
  /** The directories parts serve to web frames. */
  readonly #framesOf: BrokerFrames;
  /** What each part is given of its extension's settings. */
  readonly #settingsOf: BrokerSettings;
  /** The extensions' subcommands. */
  readonly #commandsOf: BrokerCommands;
  readonly #instances = new Map<string, Instance>();
  #changeToTell = false;
  /** What the parts hold: their subscriptions and registrations. */
  readonly subscriptions = new Subscriptions({
    failed: ({ repository, role }, message, failure) => {
      this.#logOf(repository).add(
        `${role} ${message} failed: ${failureText(failure)}`,
      );
    },
    dropped: (subscription) => this.#languagesOf.changed(subscription),
  });
  /** The Workspace a `ui` part's `part(role)` reaches: the last page that activated it. */
  readonly #lastWorkspace = new Map<string, WorkspaceId>();
  /** The parts that were refused because their folder is not trusted (`#start`), until it is (`trustChanged`). */
  readonly #waitForTrust = new Map<
    string,
    Pick<Instance, "repository" | "role" | "workspace">
  >();
  /**
   * The languages each Workspace's Editor page has had a buffer of
   * (`language:<id>`): a `machine` or `toolchain` part such an event
   * activates starts when its host connects, if it was not there yet.
   */
  readonly #languagesSeen = new Map<WorkspaceId, Set<ActivationEvent>>();
  #extensions = new Map<string, BrokerExtension>();
  /** Extensions configured away whose parts may still be stopping (their deactivate's log). */
  readonly #retiring = new Map<string, BrokerExtension>();
  /**
   * Each part on its way out, by `placedPartKey`. A host runs one process of a
   * part, so the next start there waits for this: one that is updated, or
   * turned off and on again, starts once the one before it has ended.
   */
  readonly #stopping = new Map<string, Promise<void>>();
  #main: RpcPeer | undefined;
  /**
   * The Workspaces inactive (`broker/suspend`): the
   * parts stopped, started again by `broker/resume`.
   */
  readonly #suspended = new Map<
    WorkspaceId,
    { parts: readonly Instance[]; stopping: Promise<unknown> }
  >();
  #configured!: () => void;
  readonly #ready = new Promise<void>((resolve) => {
    this.#configured = resolve;
  });

  constructor(options: BrokerOptions) {
    this.#options = options;
    const { subscriptions } = this;
    /** What each of the members' services takes of the broker. */
    const held: MemberServices = {
      serve: (member, service) => this.serve(member, service),
      ask: (...args) => subscriptions.ask(...args),
      publish: (...args) => subscriptions.publish(...args),
      subscriptionsOf: (...args) => subscriptions.subscriptionsOf(...args),
    };
    const workspace = (id: WorkspaceId): Promise<OpenWorkspace> =>
      this.#mainPeer().request(
        "ext/workspace",
        { workspace: id },
        PART_CALL_TIMEOUT_MS,
      );
    const files = new PartFiles({
      ask: async (id, role, asked, to) =>
        (
          await this.#mainPeer().request(
            "ext/files",
            { workspace: id, role, files: asked, to },
            PART_CALL_TIMEOUT_MS,
          )
        ).files,
      now: options.now,
    });
    this.#framesOf = new BrokerFrames({
      ...held,
      suspended: (workspace) => this.#suspended.has(workspace),
    });
    this.#pagesOf = new BrokerPages({
      ...held,
      masked: (text) => this.redactions.masked(text),
      extension: (repository) => this.#extension(repository),
      openUi: async (repository, workspace) => {
        await this.#ready;
        await this.#ensureFor(repository, "ui", workspace);
      },
      workspace,
      showPage: async (caller, workspace) => {
        await this.#service(
          caller,
          "page.reveal",
          [workspace],
          [...this.#pagesOf.workspacesOf(caller.extension.repository)],
        );
      },
      readServed: (repository, workspace, id, path) =>
        this.#framesOf.read(repository, workspace, id, path),
    });
    this.#servicesOf = new BrokerServices({
      ...held,
      files,
      main: (params) =>
        this.#mainPeer().request("ext/service", params, PART_CALL_TIMEOUT_MS),
      workspaceOf: (caller) => this.#workspaceOf(caller),
      reach: (caller) =>
        caller.workspace !== null
          ? [caller.workspace]
          : this.#pagesOf.workspacesOf(caller.extension.repository),
      authorize: (caller, member) => this.authorize(caller, member),
      workspace,
      paneLine: (words) =>
        this.#mainPeer().request(
          "ext/paneLine",
          { words },
          PART_CALL_TIMEOUT_MS,
        ),
      redactions: this.redactions,
      nameOf: (repository) => this.#extensions.get(repository)?.manifest.name,
    });
    this.#settingsOf = new BrokerSettings({
      ...held,
      main: () => this.#mainPeer(),
      extension: (repository) => this.#extensions.get(repository),
      workspaceOf: (caller) => this.#workspaceOf(caller),
      running: () => this.#instances.values(),
      setBufferSetting: (...args) => this.#editorOf.setBufferSetting(...args),
      treeChanged: (workspace, settings) =>
        this.#servicesOf.settingsChanged(workspace, settings),
    });
    this.#editorOf = new BrokerEditor({
      ...held,
      files,
      page: (workspace) => this.#pages.get(workspace),
      main: (caller, member, args) => this.#service(caller, member, args, []),
    });
    this.#commandsOf = new BrokerCommands({
      ...held,
      files,
      workspace,
      ready: this.#ready,
      extensions: () => this.#extensions.values(),
      extension: (repository) => this.#extension(repository),
      start: async (repository, role, workspace) => {
        await this.#ensureFor(repository, role, workspace);
      },
    });
    this.#languagesOf = new BrokerLanguages({
      ...held,
      hostServing: (role, workspace) => this.#hostServing(role, workspace)?.rpc,
      hostOf: (repository, role, workspace) =>
        this.#hostOf(repository, role, workspace),
      extension: (repository) => this.#extensions.get(repository),
      ensure: (repository, role, workspace) =>
        this.#ensure(repository, role, workspace),
    });
  }

  /** The host of `workspace` that runs `role`'s parts, if it is connected. */
  #hostServing(
    role: PartRole,
    workspace: WorkspaceId,
  ): AttachedHost | undefined {
    return [...this.#hosts].find(
      (host) => host.workspace === workspace && host.roles.includes(role),
    );
  }

  #hostOf(
    repository: string,
    role: PartRole,
    workspace: WorkspaceId,
  ): RpcPeer | undefined {
    return [...this.#hosts].find(
      (host) => host.workspace === workspace && runs(host, repository, role),
    )?.rpc;
  }

  /** Main's answer to `member` for `caller`; `reach` the Workspaces it serves. */
  #service(
    caller: Caller,
    member: ApiMemberName,
    args: readonly JsonValue[],
    reach: readonly WorkspaceId[],
  ): Promise<JsonValue> {
    return this.#mainPeer().request(
      "ext/service",
      {
        repository: caller.extension.repository,
        role: caller.role,
        workspace: caller.workspace,
        reach,
        member,
        args,
      },
      PART_CALL_TIMEOUT_MS,
    );
  }

  #workspaceOf(caller: Caller): WorkspaceId | null {
    return (
      caller.workspace ??
      this.#lastWorkspace.get(caller.extension.repository) ??
      null
    );
  }

  /** Throws the refusal when `caller` may not use `member`. */
  authorize(caller: Caller, member: ApiMemberName): void {
    const refusal = memberRefusal(caller, member);
    if (refusal !== undefined) throw refusal;
  }

  /** Answer `member` with `service`. */
  serve(member: ApiMemberName, service: Service): void {
    this.#services.set(member, service);
  }

  // --- the ports ---------------------------------------------------------------

  /** A port of the UI host, by who is at its other end (`ExtensionHost`'s `attach`). */
  attach(peer: HostPeer, rpc: RpcPeer, place: HostPlaceWire | undefined): void {
    switch (peer.kind) {
      case "main":
        this.attachMain(rpc);
        return;
      case "page":
        this.attachPage(rpc, peer.workspace);
        return;
      case "pageHost":
        this.attachSide(rpc, peer.workspace);
        return;
      case "uiPart":
        this.attachUiPart(rpc, peer.extension);
        return;
      case "host":
        if (place === undefined) {
          this.#options.log(
            "error",
            `main gave the UI host ${describePeer(peer)} without its place, so the broker cannot know what it may do; its port is closed`,
          );
          rpc.close();
          return;
        }
        this.attachHost(rpc, peer.workspace, peer.roles, place);
        return;
      case "ui":
        return;
    }
  }

  /** Main's control port. */
  attachMain(rpc: RpcPeer): void {
    this.#main = rpc;
    rpc.on("broker/configure", (config) => this.configure(config));
    rpc.on("broker/trustChanged", () => void this.trustChanged());
    rpc.on("broker/themeChanged", () => this.#servicesOf.themeChanged());
    rpc.on("broker/agentsChanged", ({ workspace }) =>
      this.#servicesOf.agentsChanged(workspace),
    );
    rpc.on("broker/workspaceSettings", ({ workspace, settings }) => {
      this.#settingsOf.workspaceTree(workspace, settings);
    });
    rpc.on("broker/personSettings", ({ settings }) => {
      this.#settingsOf.personTree(settings);
    });
    rpc.on("broker/runSettings", ({ run }) => {
      this.#settingsOf.runLayer(run);
    });
    rpc.on("broker/suspend", ({ workspace }) => this.suspend(workspace));
    rpc.handle("broker/resume", async ({ workspace }) => ({
      failures: await this.resume(workspace),
    }));
    rpc.handle("command/run", ({ workspace, extension, id, args, context }) =>
      this.#commandsOf.run(
        workspace,
        extension,
        [id, ...(args ?? [])],
        context,
      ),
    );
    rpc.handle("command/list", async ({ workspace, extension }) => ({
      commands: await this.#commandsOf.registered(workspace, extension),
    }));
    rpc.handle("ext/info", ({ name }) => this.info(name));
    rpc.handle("broker/retry", ({ repository }) => {
      this.retry(repository);
      return null;
    });
    rpc.handle("link/file", async ({ workspace, file, line }) => ({
      taken: await this.#servicesOf.offerFile(workspace, file, line),
    }));
    rpc.onClose(() => {
      if (this.#main === rpc) this.#main = undefined;
    });
  }

  /**
   * Settings ▸ Extensions' Retry: each part of `repository` that is down
   * (restarted as often as the rule allows) or did not activate is let go, so its next event
   * starts it afresh; a `startup` part starts now.
   */
  retry(repository: string): void {
    for (const [key, instance] of [...this.#instances]) {
      if (
        instance.repository === repository &&
        (instance.state === "down" || notRunning(instance))
      )
        this.#instances.delete(key);
    }
    this.#partsChanged();
    void this.#startupUi();
    for (const host of this.#hosts) void this.#startup(host);
  }

  /**
   * Which folders are trusted changed: each part that runs because its folder
   * was trusted is asked for again and stopped when it is refused now (no
   * answer is a refusal), those an event would have started start, and so do
   * those that were refused for want of it: a page of theirs on screen is said
   * shown again, so what it asked of the part in vain it asks again.
   */
  async trustChanged(): Promise<void> {
    const refusedBefore = [...this.#waitForTrust.values()];
    this.#waitForTrust.clear();
    await Promise.all(
      [...this.#instances].map(async ([key, instance]) => {
        await instance.starting?.catch(() => undefined);
        if (!instance.byTrust || instance.connection === undefined) return;
        let why: string;
        try {
          const answer = await this.#deliver(instance);
          if (!("untrusted" in answer)) return;
          why = answer.untrusted;
        } catch (failure: unknown) {
          why = failureText(failure);
        }
        if (this.#instances.get(key) !== instance) return;
        await this.#stopInstance(instance);
        this.#logPart(instance, `stopped: ${why}`);
      }),
    );
    for (const { repository, role, workspace } of refusedBefore) {
      if (workspace === null || !this.#hostUp(workspace, role)) continue;
      this.#ensure(repository, role, workspace).then(
        () => this.#pagesOf.askAgain(repository, workspace),
        // Still not trusted, and kept again (`#start`); or down, as its page and the info row say.
        (failure: unknown) => {
          if (!(failure instanceof WaitsForTrust))
            this.#options.log(
              "error",
              `${repository} ${role} did not start after the trust changed: ${failureText(failure)}`,
            );
        },
      );
    }
    for (const host of this.#hosts) void this.#startup(host);
  }

  /** What may run, from main: on the UI host's start and on each change. */
  configure(config: BrokerConfig): void {
    const before = this.#extensions;
    for (const [repository, extension] of before) {
      if (!config.extensions.some((e) => e.repository === repository)) {
        this.#retiring.set(repository, extension);
      }
    }
    for (const extension of config.extensions) {
      this.#retiring.delete(extension.repository);
    }
    this.#extensions = new Map(
      config.extensions.map((extension) => [extension.repository, extension]),
    );
    // An extension no longer configured (disabled, removed) stops; one
    // whose settings changed hears it.
    for (const instance of [...this.#instances.values()]) {
      const now = this.#extensions.get(instance.repository);
      const then = before.get(instance.repository);
      if (now === undefined || now.tag !== then?.tag) {
        void this.#stopInstance(instance);
      }
    }
    for (const repository of before.keys()) {
      if (!this.#extensions.has(repository))
        this.#editorOf.extensionGone(repository);
    }
    // A manifest changed: its defaults, or what it declares.
    this.#settingsOf.mayHaveChanged();
    this.#configured();
    void this.#startupUi();
    for (const host of this.#hosts) void this.#startup(host);
  }

  /** A Workspace's Editor page: its activation events, its pages, an Editor extension's ex command. */
  attachPage(rpc: RpcPeer, workspace: WorkspaceId): void {
    this.#pages.set(workspace, rpc);
    this.#servicesOf.pageAttached(workspace);
    this.#editorOf.pageAttached(workspace, rpc);
    rpc.on("ui/active", ({ active }) =>
      this.#servicesOf.activeChanged(workspace, active),
    );
    rpc.onClose(() => {
      if (this.#pages.get(workspace) !== rpc) return;
      this.#pages.delete(workspace);
      // Its buffers went with it; a page attached again says its own.
      this.#languagesSeen.delete(workspace);
      this.#servicesOf.pageGone(workspace);
    });
    rpc.handle("ext/activate", async ({ event }) => ({
      activated: await this.activate(workspace, event),
    }));
    rpc.handle("ext/info", ({ name }) => this.info(name));
    rpc.handle("ext/commands", () => this.#commandsOf.list());
    rpc.handle("ext/run", ({ extension, words }) =>
      this.#commandsOf.run(workspace, extension, words),
    );
    rpc.handle("ext/complete", ({ extension, words }) =>
      this.#commandsOf.complete(workspace, extension, words),
    );
    rpc.handle("ext/log", ({ name }) => ({
      lines: this.#logOf(this.#byName(name).repository).lines(),
    }));
  }

  /** A Workspace's port for its pages (`shell/pageHost/PageHostPages.tsx`). */
  attachSide(rpc: RpcPeer, workspace: WorkspaceId): void {
    this.#pagesOf.attach(rpc, workspace);
  }

  /** A Workspace's host, and where it runs (main says, with the port). */
  attachHost(
    rpc: RpcPeer,
    workspace: WorkspaceId,
    roles: readonly PartRole[],
    place: HostPlaceWire,
  ): void {
    const connection: AttachedHost = {
      kind: "host",
      rpc,
      workspace,
      roles,
      place,
      started: new Set(),
    };
    this.#hosts.add(connection);
    this.#listen(connection, (extension, role) =>
      this.#hostCaller(connection, extension, role),
    );
    this.#languagesOf.attachHost(rpc, workspace, (repository, role) =>
      runs(connection, repository, role),
    );
    rpc.on("part/exited", (exited) => {
      if (!connection.started.has(partKey(exited))) {
        this.#options.log(
          "warn",
          `${describe(connection)} said a part it was not given ended (${exited.extension} ${exited.role})`,
        );
        return;
      }
      connection.started.delete(partKey(exited));
      this.#crashed(
        placedPartKey({
          repository: exited.extension,
          role: exited.role,
          workspace,
        }),
        `ended with ${endedAs(exited)}`,
        exited.stderr,
      );
    });
    rpc.onClose(() => {
      this.#hosts.delete(connection);
      this.#gone(connection);
    });
    void this.#startup(connection);
  }

  /**
   * The UI host's own LSP client, on an in-process port: the `ui`
   * parts' messages to their servers and what those servers send them.
   */
  attachUiServers(rpc: RpcPeer): void {
    this.#languagesOf.attachUi(rpc);
  }

  /**
   * A `ui` part's Worker in the runner: its port is who it is. The
   * runner says why it ended a Worker (`part/exited`) and closes the port;
   * a port that closes while its part runs is a crash, restarted under the
   * rule (a runner that died says nothing: its ports just close).
   */
  attachUiPart(rpc: RpcPeer, repository: string): void {
    const connection: UiPartConnection = {
      kind: "uiPart",
      rpc,
      extension: repository,
      exited: undefined,
    };
    this.#uiParts.set(repository, connection);
    this.#listen(connection, (extension, role) => {
      if (extension !== repository || role !== "ui") {
        throw refused(
          `${partOf("ui", repository)} spoke as ${partOf(role, extension)}`,
        );
      }
      return this.#caller(repository, "ui", null, { kind: "local" });
    });
    rpc.on("part/exited", (exited) => {
      // Never this port again: a restart asks the runner for a new one.
      this.#forgetUiPart(connection);
      connection.exited = exited.stderr;
    });
    rpc.onClose(() => {
      this.#forgetUiPart(connection);
      const how = connection.exited ?? "went with the UI part runner";
      for (const [key, instance] of this.#instances) {
        if (instance.connection === connection) this.#crashed(key, how);
      }
      this.#gone(connection);
    });
    for (const waiter of this.#uiWaiters.get(repository) ?? [])
      waiter(connection);
    this.#uiWaiters.delete(repository);
  }

  #forgetUiPart(connection: UiPartConnection): void {
    if (this.#uiParts.get(connection.extension) === connection) {
      this.#uiParts.delete(connection.extension);
    }
  }

  // --- activity ---------------------------------------------------

  /**
   * `workspace` is inactive: its `machine` and `toolchain` parts stop
   * (`deactivate`, then the usual stop), each remembered for `resume`. A
   * `ui` part is DevHub's, not a Workspace's, and runs on; a call that
   * reaches a stopped part starts it, as any call does.
   */
  suspend(workspace: WorkspaceId): void {
    if (this.#suspended.has(workspace)) return;
    const instances = [...this.#instances.values()].filter(
      (one) => one.workspace === workspace && one.state !== "down",
    );
    const stopping = Promise.all(
      instances.map(async (one) => {
        // One still starting is stopped once it has started.
        await one.starting?.catch(() => undefined);
        await this.#stopInstance(one);
        this.#logPart(one, `stopped: ${workspace} is inactive`);
      }),
    );
    this.#suspended.set(workspace, { parts: instances, stopping });
  }

  /**
   * `workspace` is active again: the parts `suspend` stopped start again
   * (and its hosts' `startup`); each that does not is said, never dropped.
   */
  async resume(workspace: WorkspaceId): Promise<string[]> {
    const suspended = this.#suspended.get(workspace);
    if (suspended === undefined) return [];
    await suspended.stopping;
    if (this.#suspended.get(workspace) !== suspended) return [];
    this.#suspended.delete(workspace);
    const failures: string[] = [];
    await Promise.all(
      suspended.parts.map(async ({ repository, role }) => {
        try {
          await this.#ensure(repository, role, workspace);
        } catch (failure: unknown) {
          if (failure instanceof WaitsForTrust) return;
          const name =
            this.#extensions.get(repository)?.manifest.name ?? repository;
          const message = this.redactions.masked(
            `${partOf(role, name)} did not start again for ${workspace}: ${failureText(failure)}`,
          );
          this.#options.log("error", message);
          failures.push(message);
        }
      }),
    );
    for (const host of this.#hosts) {
      if (host.workspace === workspace) void this.#startup(host);
    }
    return failures;
  }

  // --- activation ------------------------------------------------------------

  /**
   * An activation event from a Workspace's page: the parts it starts. A
   * `language:<id>` event (a buffer of that language opened in the
   * Editor) starts a `machine` or `toolchain` part only where its host
   * runs and the Workspace is active; the others start when their host
   * connects or the Workspace is active again (`#startup`).
   */
  async activate(
    workspace: WorkspaceId,
    event: ActivationEvent,
  ): Promise<PartAddress[]> {
    await this.#ready;
    const language = languageOf(event) !== undefined;
    if (language) {
      const seen =
        this.#languagesSeen.get(workspace) ?? new Set<ActivationEvent>();
      seen.add(event);
      this.#languagesSeen.set(workspace, seen);
    }
    const activated: PartAddress[] = [];
    const failures: string[] = [];
    await Promise.all(
      [...this.#extensions.values()].flatMap((extension) =>
        partsForEvent(extension.manifest, event)
          .filter(
            (role) =>
              !language || role === "ui" || this.#hostUp(workspace, role),
          )
          .map(async (role) => {
            try {
              await this.#ensureFor(extension.repository, role, workspace);
              activated.push({ extension: extension.repository, role });
            } catch (failure: unknown) {
              if (failure instanceof WaitsForTrust) return;
              failures.push(failureText(failure));
            }
          }),
      ),
    );
    // A part's own output can be in a failure: redacted like the log.
    if (failures.length > 0) {
      throw refused(this.redactions.masked(failures.join("\n")));
    }
    return activated;
  }

  /** Whether `workspace` is active and a host of it runs `role`. */
  #hostUp(workspace: WorkspaceId, role: PartRole): boolean {
    if (this.#suspended.has(workspace)) return false;
    return this.#hostServing(role, workspace) !== undefined;
  }

  /**
   * DevHub's start (the broker's configuration): each `ui` part declared
   * with `startup` starts. A `ui` part is DevHub's, not a Workspace's, so
   * it waits for no host and no page.
   */
  async #startupUi(): Promise<void> {
    await this.#ready;
    for (const extension of this.#extensions.values()) {
      if (!partsForEvent(extension.manifest, "startup").includes("ui"))
        continue;
      this.#ensure(extension.repository, "ui", null).catch((failure: unknown) =>
        this.#options.log(
          "error",
          `${extension.manifest.name} ui did not start: ${failureText(failure)}`,
        ),
      );
    }
  }

  /**
   * A Workspace's host is up (or the Workspace active again): its parts
   * that `startup` activates, and those a `language:<id>` its Editor has
   * had a buffer of activates, start in it.
   */
  async #startup(host: AttachedHost): Promise<void> {
    await this.#ready;
    if (!this.#hosts.has(host)) return;
    // Inactive: `resume` runs it.
    if (this.#suspended.has(host.workspace)) return;
    const events: ActivationEvent[] = [
      "startup",
      ...(this.#languagesSeen.get(host.workspace) ?? []),
    ];
    for (const extension of this.#extensions.values()) {
      const roles = new Set(
        events.flatMap((event) => partsForEvent(extension.manifest, event)),
      );
      for (const role of roles) {
        if (role === "ui" || !host.roles.includes(role)) continue;
        this.#ensure(extension.repository, role, host.workspace).catch(
          (failure: unknown) =>
            this.#options.log(
              failure instanceof WaitsForTrust ? "info" : "error",
              `${extension.manifest.name} ${role} did not start: ${failureText(failure)}`,
            ),
        );
      }
    }
  }

  /** The part running (started if need be): its connection. */
  #ensure(
    repository: string,
    role: PartRole,
    workspace: WorkspaceId | null,
  ): Promise<Connection> {
    const key = placedPartKey({ repository, role, workspace });
    let instance = this.#instances.get(key);
    if (instance === undefined) {
      instance = {
        repository,
        role,
        workspace,
        state: "starting",
        message: undefined,
        connection: undefined,
        placeLabel: "local",
        starting: undefined,
        byTrust: false,
        budget: new RestartBudget(EXTENSION_RESTARTS),
      };
      this.#instances.set(key, instance);
    }
    if (instance.state === "running" && instance.connection !== undefined) {
      return Promise.resolve(instance.connection);
    }
    if (instance.starting !== undefined) return instance.starting;
    if (instance.state === "down") {
      return Promise.reject(
        refused(
          `${partOf(role, this.#extension(repository).manifest.name)} is down: ${instance.message ?? ""}`,
        ),
      );
    }
    const started = instance;
    started.state = "starting";
    started.message = undefined;
    this.#partsChanged();
    started.starting = this.#start(started).then(
      (connection) => {
        started.starting = undefined;
        started.connection = connection;
        started.state = "running";
        this.#partsChanged();
        return connection;
      },
      (failure: unknown) => {
        started.starting = undefined;
        started.connection = undefined;
        // Not started is not down: the next event starts it again. One
        // that did not activate is kept until then, to say why
        // (`#notActivated`); one with no host there yet is not. Unless a
        // stop has already let it go and another start taken its place.
        if (this.#instances.get(key) === started) {
          if (started.message === undefined) this.#instances.delete(key);
          else started.state = "crashed";
        }
        this.#partsChanged();
        throw failure;
      },
    );
    return started.starting;
  }

  /**
   * A part running for what `workspace`'s page asks of it. A `ui` part is no
   * one Workspace's: the last that asked is whose other parts it reaches.
   */
  #ensureFor(
    repository: string,
    role: PartRole,
    workspace: WorkspaceId,
  ): Promise<Connection> {
    if (role === "ui") this.#lastWorkspace.set(repository, workspace);
    return this.#ensure(repository, role, homeOf(role, workspace));
  }

  async #start(instance: Instance): Promise<Connection> {
    const extension = this.#extension(instance.repository);
    const { manifest } = extension;
    const part = manifest.parts[instance.role];
    if (part === undefined) {
      throw refused(`${manifest.name} has no ${instance.role} part`);
    }
    const extensionAt = (directory: string): PartInit["extension"] => ({
      repository: extension.repository,
      name: manifest.name,
      version: manifest.version,
      directory,
    });
    if (instance.role === "ui") {
      const connection = await this.#runUi(extension.repository);
      const init: PartInit = {
        extension: extensionAt(extension.directory),
        role: "ui",
        main: `${extension.directory}/${part.main}`,
        settings: await this.#settingsOf.give(extension, "ui", null),
      };
      instance.placeLabel = "local";
      try {
        await connection.rpc.request(
          "part/activate",
          init,
          PART_CALL_TIMEOUT_MS,
        );
      } catch (failure: unknown) {
        // The next start is a fresh Worker's: this one has run its `activate`.
        void this.#stopOn(connection, instance);
        const why = refused(
          `${partOf("ui", manifest.name)} did not activate: ${failureText(failure)}`,
        );
        this.#notActivated(instance, why);
        throw why;
      }
      this.#logPart(instance, "activated");
      return connection;
    }
    const workspace = hostedIn(instance);
    await this.#stopping.get(placedPartKey(instance));
    let host = this.#hostServing(instance.role, workspace);
    if (host === undefined) {
      // Not there yet, or not coming: main knows which, and why.
      const { down } = await this.#mainPeer().request(
        "ext/host",
        { workspace, role: instance.role },
        PART_CALL_TIMEOUT_MS,
      );
      if (down !== null) throw refused(down);
      host = this.#hostServing(instance.role, workspace);
    }
    if (host === undefined) {
      throw refused(
        `no ${instance.role} host of ${workspace} is running, so ${partOf(instance.role, manifest.name)} cannot start`,
      );
    }
    const place = partPlace(
      instance.role,
      host.place.machine,
      host.place.container,
    );
    instance.placeLabel = partPlaceLabel(place);
    const delivered = await this.#deliver(instance);
    if ("untrusted" in delivered) {
      const { repository, role } = instance;
      this.#waitForTrust.set(placedPartKey(instance), {
        repository,
        role,
        workspace,
      });
      throw new WaitsForTrust(delivered.untrusted);
    }
    this.#waitForTrust.delete(placedPartKey(instance));
    instance.byTrust = delivered.byTrust;
    const init: PartInit = {
      extension: extensionAt(delivered.directory),
      role: instance.role,
      main: `${delivered.directory}/${part.main}`,
      root: delivered.root,
      workspace: delivered.workspace,
      settings: await this.#settingsOf.give(
        extension,
        instance.role,
        instance.workspace,
      ),
    };
    const key = partKey({
      extension: extension.repository,
      role: instance.role,
    });
    host.started.add(key);
    try {
      await host.rpc.request(
        "part/start",
        {
          init,
          node: part.node ?? {
            fs: { read: [], write: [] },
            exec: [],
            worker: false,
            net: false,
          },
        },
        PART_CALL_TIMEOUT_MS,
      );
    } catch (failure: unknown) {
      host.started.delete(key);
      // A host that went took the start with it: nothing of the part's own.
      if (!host.rpc.closed) this.#notActivated(instance, failure);
      throw failure;
    }
    this.#logPart(instance, "activated");
    return host;
  }

  /** What `instance` had of the broker is let go, and why it did not activate is kept where it is asked for. */
  #notActivated(instance: Instance, failure: unknown): void {
    this.#ended(instance);
    // Its output reaches the command line's info row and Settings: redacted like the log.
    instance.message = this.redactions.masked(failureText(failure));
    this.#logPart(instance, instance.message);
  }

  /** Main delivers `instance`'s extension to its place, or says why it may not start there. */
  #deliver(
    instance: Instance,
  ): Promise<BrokerMethods["ext/deliver"]["result"]> {
    const { repository, role } = instance;
    return this.#mainPeer().request(
      "ext/deliver",
      { repository, workspace: hostedIn(instance), role },
      PART_CALL_TIMEOUT_MS,
    );
  }

  async #runUi(repository: string): Promise<UiPartConnection> {
    const there = this.#uiParts.get(repository);
    if (there !== undefined && !there.rpc.closed) return there;
    let waiter: ((connection: UiPartConnection) => void) | undefined;
    const connected = new Promise<UiPartConnection>((resolve) => {
      waiter = resolve;
      const waiters = this.#uiWaiters.get(repository) ?? [];
      waiters.push(resolve);
      this.#uiWaiters.set(repository, waiters);
    });
    try {
      await this.#mainPeer().request(
        "part/runUi",
        { repository },
        PART_CALL_TIMEOUT_MS,
      );
    } catch (failure: unknown) {
      const waiters = (this.#uiWaiters.get(repository) ?? []).filter(
        (one) => one !== waiter,
      );
      if (waiters.length === 0) this.#uiWaiters.delete(repository);
      else this.#uiWaiters.set(repository, waiters);
      throw failure;
    }
    return connected;
  }

  #crashed(key: string, ended: string, stderr?: string): void {
    const instance = this.#instances.get(key);
    if (instance === undefined) return;
    const name = partOf(
      instance.role,
      this.#extension(instance.repository).manifest.name,
    );
    // Its output reaches the command line's info row and main's log: redacted like the log.
    const { again, rest } = instance.budget.died(
      this.#options.now(),
      stderr,
      spentInLog,
    );
    const how = this.redactions.masked(`${ended}${rest}`);
    this.#ended(instance);
    instance.connection = undefined;
    this.#logPart(instance, how);
    instance.message = `${name} ${how}`;
    if (!again) {
      instance.state = "down";
      this.#partsChanged();
      this.#options.log("error", instance.message);
      return;
    }
    instance.state = "crashed";
    this.#options.log("warn", `${instance.message}; starting it again`);
    this.#ensure(instance.repository, instance.role, instance.workspace).catch(
      (failure: unknown) =>
        this.#options.log(
          "error",
          `${name} could not be started again: ${failureText(failure)}`,
        ),
    );
  }

  /** A port that went: its parts are stopped (its host ended them). */
  #gone(connection: Connection): void {
    const ended: Instance[] = [];
    for (const [key, instance] of this.#instances) {
      if (instance.connection !== connection) {
        // One that did not activate in this host says so only while it is there.
        if (
          connection.kind === "host" &&
          notRunning(instance) &&
          instance.workspace === connection.workspace &&
          connection.roles.includes(instance.role)
        )
          this.#instances.delete(key);
        continue;
      }
      this.#instances.delete(key);
      ended.push(instance);
    }
    this.#partsChanged();
    this.subscriptions.drop((s) => s.connection === connection);
    for (const instance of ended) this.#ended(instance);
  }

  /**
   * What `instance` had of the broker is let go: its subscriptions, on its own
   * connection once it has one (the same part may be on another by now), and
   * what it gave the languages.
   */
  #ended(instance: Instance): void {
    const { connection, repository, role, workspace } = instance;
    this.subscriptions.drop(
      (s) =>
        placedPartKey(s) === placedPartKey(instance) &&
        (connection === undefined || s.connection === connection),
    );
    this.#languagesOf.ended(repository, role, workspace);
  }

  async #stopInstance(instance: Instance): Promise<void> {
    const key = placedPartKey(instance);
    this.#instances.delete(key);
    const stopping = this.#stopped(instance);
    this.#stopping.set(key, stopping);
    this.#partsChanged();
    try {
      await stopping;
    } finally {
      if (this.#stopping.get(key) === stopping) this.#stopping.delete(key);
    }
  }

  /** Stop `instance`, already let go of: resolved once its process has ended. */
  async #stopped(instance: Instance): Promise<void> {
    // One still starting is stopped once it has started: dropped here
    // without a stop, its process would run on in its host, a part nobody
    // believes is there (and that refuses the next start as "already
    // running"), until the Workspace's host ends.
    instance.state = "stopped";
    await instance.starting?.catch(() => undefined);
    instance.state = "stopped";
    const connection = instance.connection;
    if (connection === undefined) return;
    this.#ended(instance);
    await this.#stopOn(connection, instance);
  }

  /** The part `address` names is stopped on `connection`: resolved once it has ended there. */
  async #stopOn(
    connection: Connection,
    { repository, role }: Pick<Instance, "repository" | "role">,
  ): Promise<void> {
    // A stopped ui part's Worker ends: its port is not one to start on again.
    if (connection.kind === "uiPart") this.#forgetUiPart(connection);
    try {
      // Its deactivate may still log: it is believed until it has stopped.
      await connection.rpc.request(
        "part/stop",
        { extension: repository, role },
        PART_CALL_TIMEOUT_MS,
      );
    } catch (failure: unknown) {
      // A port that closed is the end of what held it: a ui part's Worker
      // that was terminated, or a host with every part in it.
      if (!connection.rpc.closed) {
        this.#options.log(
          "warn",
          `a part did not stop: ${failureText(failure)}`,
        );
      }
    }
    if (connection.kind === "host") {
      connection.started.delete(partKey({ extension: repository, role }));
    }
  }

  // --- calls -----------------------------------------------------------------

  #listen(
    connection: Connection,
    callerOf: (extension: string, role: PartRole) => Caller,
  ): void {
    const { rpc } = connection;
    rpc.handle("ext/call", (params) =>
      this.#extCall(
        connection,
        callerOf(params.extension, params.role),
        params,
      ),
    );
    rpc.on("ext/notify", (params) => {
      let caller: Caller;
      try {
        caller = callerOf(params.extension, params.role);
      } catch (failure: unknown) {
        this.#options.log("warn", failureText(failure));
        return;
      }
      this.#extCall(connection, caller, params).catch(() => {
        // Logged in the extension's call log by `#extCall`; a
        // notification has no one to answer.
      });
    });
    rpc.on("ext/unsubscribe", (params) => {
      this.subscriptions.end(connection, {
        repository: params.extension,
        role: params.role,
        workspace: workspaceOn(connection),
        id: params.subscription,
      });
    });
    rpc.handle("part/call", (params) =>
      this.#partCall(callerOf(params.extension, params.from), params),
    );
  }

  /** A host's claim of which part calls, believed only about what was started there. */
  #hostCaller(
    connection: AttachedHost,
    repository: string,
    role: PartRole,
  ): Caller {
    if (role === "ui" || !runs(connection, repository, role)) {
      throw refused(
        `${describe(connection)} spoke for ${partOf(role, repository)}, which the broker did not start there: a host is believed only about its own parts`,
      );
    }
    return this.#caller(
      repository,
      role,
      connection.workspace,
      partPlace(role, connection.place.machine, connection.place.container),
    );
  }

  #caller(
    repository: string,
    role: PartRole,
    workspace: WorkspaceId | null,
    place: PartPlace,
  ): Caller {
    const extension =
      this.#retiring.get(repository) ?? this.#extension(repository);
    return {
      extension,
      role,
      workspace,
      place,
      label: partCalled(role, partPlaceLabel(place)),
    };
  }

  async #extCall(
    connection: Connection,
    caller: Caller,
    params: ExtCallParams,
  ): Promise<JsonValue> {
    const log = this.#logOf(caller.extension.repository);
    const { member } = params;
    const known = memberNamed(member);
    const capability = known === undefined ? "?" : (known.capability ?? "-");
    const line = log.call(this.#options.now, caller.label, capability, {
      member,
      args: params.args,
    });
    if (member === "log.info" || member === "log.error") {
      const text = params.args[0];
      log.add(
        `${caller.label} ${member === "log.info" ? "info" : "error"}: ${textOrJson(text)}`,
      );
      return null;
    }
    const refusal =
      memberRefusal(caller, member) ??
      this.#workspaceRefusal(caller, member, params.args);
    if (refusal !== undefined) {
      line(`refused: ${refusal.message}`);
      throw refusal;
    }
    const service = this.#services.get(member);
    if (service === undefined) {
      const error = refused(`${member} is not built in this DevHub yet`);
      line(`refused: ${error.message}`);
      throw error;
    }
    const subscription: Subscription | undefined =
      params.subscription === undefined
        ? undefined
        : {
            connection,
            repository: caller.extension.repository,
            role: caller.role,
            member: member as ApiMemberName,
            id: params.subscription,
            args: params.args,
            workspace: workspaceOn(connection),
          };
    if (subscription !== undefined) this.subscriptions.hold(subscription);
    try {
      const result = await service(caller, params.args, params.subscription);
      line("done");
      return result;
    } catch (failure: unknown) {
      // A refused subscription is not held (the part forgets it too).
      if (subscription !== undefined) this.subscriptions.refuse(subscription);
      line(`failed: ${failureText(failure)}`);
      throw failure;
    }
  }

  /**
   * Whether `caller` may name the Workspace `member` is of, where the broker
   * answers it or does something of it before main is asked; main asks the
   * same rule of each member it answers.
   */
  #workspaceRefusal(
    caller: Caller,
    member: string,
    args: readonly JsonValue[],
  ): RpcError | undefined {
    const known = memberNamed(member);
    if (known === undefined || known.byMain || known.takes[0] !== "workspace")
      return undefined;
    const [workspace] = args;
    return typeof workspace === "string"
      ? workspaceRefusal(caller, member, workspace)
      : refused(`${member} names its Workspace first`);
  }

  async #partCall(caller: Caller, params: PartCallParams): Promise<JsonValue> {
    const { manifest, repository } = caller.extension;
    const log = this.#logOf(repository);
    const line = log.call(this.#options.now, caller.label, "-", {
      member: "part.call",
      of: `${params.to}.${params.method}`,
      args: params.args,
    });
    try {
      if (manifest.parts[params.to] === undefined) {
        throw refused(`${manifest.name} has no ${params.to} part`);
      }
      let workspace: WorkspaceId | null;
      if (params.workspace !== undefined && caller.workspace !== null) {
        if (params.workspace !== caller.workspace) {
          throw refused(
            `${partOf(caller.role, manifest.name)} reaches its own Workspace's parts, not ${params.workspace}'s`,
          );
        }
      }
      if (params.to === "ui") workspace = null;
      else if (caller.workspace !== null) workspace = caller.workspace;
      else if (params.workspace !== undefined) {
        const named = this.#pagesOf
          .workspacesOf(repository)
          .find((one) => one === params.workspace);
        if (named === undefined) {
          throw refused(
            `${partOf("ui", manifest.name)} named Workspace ${params.workspace}, which has none of its pages open`,
          );
        }
        workspace = named;
      } else {
        workspace = this.#lastWorkspace.get(repository) ?? null;
        if (workspace === null) {
          throw refused(
            `${partOf("ui", manifest.name)} called its ${params.to} part before any Workspace's page activated it`,
          );
        }
      }
      const connection = await this.#ensure(repository, params.to, workspace);
      const result = await connection.rpc.request(
        "part/call",
        {
          extension: repository,
          from: caller.role,
          to: params.to,
          method: params.method,
          args: params.args,
        },
        PART_CALL_TIMEOUT_MS,
      );
      line("done");
      return result;
    } catch (failure: unknown) {
      line(`failed: ${failureText(failure)}`);
      throw failure;
    }
  }

  // --- the command line's info and log ---------------------------------------

  info(name: string): ExtensionInfoWire {
    const extension = this.#byName(name);
    const { manifest } = extension;
    const roles = rolesOf(manifest);
    return {
      repository: extension.repository,
      name: manifest.name,
      title: manifest.title,
      version: manifest.version,
      tag: extension.tag,
      page: manifest.page === undefined ? null : { title: manifest.page.title },
      parts: roles.map((role) => {
        const part = manifest.parts[role] as PartManifest;
        return {
          role,
          capabilities: effectiveCapabilities(role, part),
          approved: extension.approved[role] ?? null,
          node: part.node ?? null,
          instances: [...this.#instances.values()]
            .filter(
              (instance) =>
                instance.repository === extension.repository &&
                instance.role === role,
            )
            .map((instance) => ({
              workspace: instance.workspace,
              place: instance.placeLabel,
              state: instance.state,
              ...(instance.message === undefined
                ? {}
                : { message: instance.message }),
            })),
        };
      }),
      grants: extension.grants,
    };
  }

  /** One extension's call log, as the command line's log row shows it. */
  logLines(repository: string): readonly string[] {
    return this.#logOf(repository).lines();
  }

  // --- small things ------------------------------------------------------------

  #byName(name: string): BrokerExtension {
    const found = [...this.#extensions.values()].find(
      (extension) =>
        extension.manifest.name === name || extension.repository === name,
    );
    if (found === undefined) {
      throw refused(`no extension named ${name} is installed and enabled`);
    }
    return found;
  }

  #extension(repository: string): BrokerExtension {
    const found = this.#extensions.get(repository);
    if (found === undefined) {
      throw refused(`${repository} is not installed and enabled`);
    }
    return found;
  }

  /** Main hears that what the parts are doing changed (`ext/info` says it anew), once for changes made together. */
  #partsChanged(): void {
    if (this.#changeToTell) return;
    this.#changeToTell = true;
    queueMicrotask(() => {
      this.#changeToTell = false;
      if (isOpen(this.#main)) this.#main.notify("broker/partsChanged", null);
    });
  }

  #logPart({ repository, role, placeLabel }: Instance, said: string): void {
    this.#logOf(repository).add(`${partCalled(role, placeLabel)} ${said}`);
  }

  #logOf(repository: string): CallLog {
    let log = this.#logs.get(repository);
    if (log === undefined) {
      log = new CallLog(this.redactions);
      this.#logs.set(repository, log);
    }
    return log;
  }

  #mainPeer(): RpcPeer {
    if (!isOpen(this.#main)) {
      throw refused("main is not connected to the UI host");
    }
    return this.#main;
  }
}

function describe({ workspace, roles }: AttachedHost): string {
  return describePeer({ kind: "host", workspace, roles });
}

/** Whether `host` runs `repository`'s part of `role`. */
function runs(
  host: Pick<AttachedHost, "started">,
  repository: string,
  role: PartRole,
): boolean {
  return host.started.has(partKey({ extension: repository, role }));
}
