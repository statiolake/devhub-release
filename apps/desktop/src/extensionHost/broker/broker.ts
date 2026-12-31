/**
 * The broker (`docs/extensions.md`, "The broker"), in the UI host on this Mac:
 * who is at each port, their calls checked, logged and passed on, and the parts
 * started, kept running and stopped.
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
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
  type PlacedPart,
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
  type ExtensionManifest,
  type PartManifest,
} from "../../model/extensions/manifest.js";
import {
  EXTENSION_RESTARTS,
  RestartBudget,
  spentInLog,
} from "../../model/restartBudget.js";
import { Redactions } from "../../model/redactions.js";
import {
  partCalled,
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
import type { OpenWorkspaceInfo } from "../../ipc/extensionBroker.js";
import { placedPartKey, placedPartOf } from "./placedPart.js";

interface AttachedHost extends Extract<HostPeer, { readonly kind: "host" }> {
  readonly rpc: RpcPeer;
  readonly place: HostPlaceWire;
  /**
   * The `partKey` of each part the broker started on this port, which alone a
   * host is believed about.
   */
  readonly started: Set<string>;
}

interface UiPartConnection {
  readonly kind: "uiPart";
  readonly rpc: RpcPeer;
  readonly repository: ExtensionKey;
  exited: string | undefined;
}

type Connection = AttachedHost | UiPartConnection;

function workspaceOn(connection: Connection): WorkspaceId | null {
  return connection.kind === "host" ? connection.workspaceId : null;
}

interface Instance extends PlacedPart {
  state: PartStateWire;
  message: string | undefined;
  connection: Connection | undefined;
  placeLabel: string;
  starting: Promise<Connection> | undefined;
  byTrust: boolean;
  readonly budget: RestartBudget;
}

function hostedIn({
  role,
  repository,
  workspaceId: workspace,
}: PlacedPart): WorkspaceId {
  if (workspace === null)
    throw new Error(`${partOf(role, repository)} is of no Workspace`);
  return workspace;
}

export interface BrokerOptions {
  readonly now: () => number;
  /** A line of the UI host's own log. */
  readonly log: (level: HostLogLevel, text: string) => void;
}

function rolePart(
  { name, parts }: ExtensionManifest,
  role: PartRole,
): PartManifest {
  const part = parts[role];
  if (part === undefined) throw refused(`${name} has no ${role} part`);
  return part;
}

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
  readonly #pagesOf: BrokerPages;
  readonly #servicesOf: BrokerServices;
  readonly #languagesOf: BrokerLanguages;
  readonly #editorOf: BrokerEditor;
  readonly #framesOf: BrokerFrames;
  readonly #settingsOf: BrokerSettings;
  readonly #commandsOf: BrokerCommands;
  readonly #instances = new Map<string, Instance>();
  #changeToTell = false;
  readonly subscriptions = new Subscriptions({
    failed: ({ repository, role }, message, failure) => {
      this.#logOf(repository).add(
        `${role} ${message} failed: ${failureText(failure)}`,
      );
    },
    dropped: (subscription) => this.#languagesOf.changed(subscription),
  });
  /** By repository, the Workspace whose page last activated its `ui` part. */
  readonly #lastWorkspace = new Map<string, WorkspaceId>();
  /**
   * The parts main would not start yet (`WaitsForTrust`), by `placedPartKey`.
   */
  readonly #waitForTrust = new Map<string, PlacedPart>();
  /**
   * The `language:<id>` events each Workspace's Editor page has said, for a
   * host that connects later (`#startup`).
   */
  readonly #languagesSeen = new Map<WorkspaceId, Set<ActivationEvent>>();
  #extensions = new Map<ExtensionKey, BrokerExtension>();
  /** Extensions configured away whose parts may still be stopping (their deactivate's log). */
  readonly #retiring = new Map<ExtensionKey, BrokerExtension>();
  /**
   * Each part on its way out, by `placedPartKey`: the next start there waits
   * for it, as a host runs one process of a part.
   */
  readonly #stopping = new Map<string, Promise<void>>();
  #main: RpcPeer | undefined;
  /**
   * The inactive Workspaces (`broker/suspend`), and the parts to start again;
   * `resuming` once `broker/resume` has come, while the parts are still
   * stopping.
   */
  readonly #suspended = new Map<
    WorkspaceId,
    {
      readonly parts: readonly Instance[];
      readonly stopping: Promise<unknown>;
      resuming: boolean;
    }
  >();
  #configured!: () => void;
  readonly #ready = new Promise<void>((resolve) => {
    this.#configured = resolve;
  });

  constructor(options: BrokerOptions) {
    this.#options = options;
    const { subscriptions } = this;
    const held: MemberServices = {
      serve: (member, service) => this.serve(member, service),
      ask: (...args) => subscriptions.ask(...args),
      publish: (...args) => subscriptions.publish(...args),
      subscriptionsOf: (...args) => subscriptions.subscriptionsOf(...args),
    };
    const workspace = (id: WorkspaceId): Promise<OpenWorkspaceInfo> =>
      this.#mainPeer().request(
        "ext/workspace",
        { workspaceId: id },
        PART_CALL_TIMEOUT_MS,
      );
    const files = new PartFiles({
      ask: async (id, role, asked, to) =>
        (
          await this.#mainPeer().request(
            "ext/files",
            { workspaceId: id, role, files: asked, to },
            PART_CALL_TIMEOUT_MS,
          )
        ).files,
      now: options.now,
    });
    this.#framesOf = new BrokerFrames({
      ...held,
      suspended: (workspaceId) => this.#suspended.has(workspaceId),
    });
    this.#pagesOf = new BrokerPages({
      ...held,
      masked: (text) => this.redactions.masked(text),
      extension: (repository) => this.#extension(repository),
      openUi: async (repository, workspaceId) => {
        await this.#ready;
        await this.#ensureFor({ repository, role: "ui" }, workspaceId);
      },
      workspace,
      showPage: async (caller, workspaceId) => {
        await this.#service(
          caller,
          "page.reveal",
          [workspaceId],
          [...this.#pagesOf.workspacesOf(caller.extension.repository)],
        );
      },
      readServed: (repository, workspaceId, id, path) =>
        this.#framesOf.read(repository, workspaceId, id, path),
    });
    this.#servicesOf = new BrokerServices({
      ...held,
      files,
      main: (params) =>
        this.#mainPeer().request("ext/service", params, PART_CALL_TIMEOUT_MS),
      workspaceOf: (caller) => this.#workspaceOf(caller),
      reach: ({ repository, workspaceId: workspace }) =>
        workspace !== null
          ? [workspace]
          : this.#pagesOf.workspacesOf(repository),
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
      treeChanged: (workspaceId, settings) =>
        this.#servicesOf.settingsChanged(workspaceId, settings),
    });
    this.#editorOf = new BrokerEditor({
      ...held,
      files,
      page: (workspaceId) => this.#pages.get(workspaceId),
      main: (caller, member, args) => this.#service(caller, member, args, []),
    });
    this.#commandsOf = new BrokerCommands({
      ...held,
      files,
      workspace,
      ready: this.#ready,
      extensions: () => this.#extensions.values(),
      extension: (repository) => this.#extension(repository),
      start: async (part, workspaceId) => {
        await this.#ensureFor(part, workspaceId);
      },
    });
    this.#languagesOf = new BrokerLanguages({
      ...held,
      hostServing: (role, workspaceId) =>
        this.#hostServing(role, workspaceId)?.rpc,
      hostOf: (part) => this.#hostOf(part),
      extension: (repository) => this.#extensions.get(repository),
      ensure: (part) => this.#ensure(part),
    });
  }

  #hostServing(
    role: PartRole,
    workspaceId: WorkspaceId,
  ): AttachedHost | undefined {
    return [...this.#hosts].find(
      (host) => host.workspaceId === workspaceId && host.roles.includes(role),
    );
  }

  #hostOf(part: PlacedPart): RpcPeer | undefined {
    return [...this.#hosts].find(
      (host) => host.workspaceId === part.workspaceId && runs(host, part),
    )?.rpc;
  }

  #service(
    caller: Caller,
    member: ApiMemberName,
    args: readonly JsonValue[],
    reach: readonly WorkspaceId[],
  ): Promise<JsonValue> {
    return this.#mainPeer().request(
      "ext/service",
      {
        ...placedPartOf(caller),
        reach,
        member,
        args,
      },
      PART_CALL_TIMEOUT_MS,
    );
  }

  #workspaceOf(caller: Caller): WorkspaceId | null {
    return (
      caller.workspaceId ??
      this.#lastWorkspace.get(caller.extension.repository) ??
      null
    );
  }

  authorize(caller: Caller, member: ApiMemberName): void {
    const refusal = memberRefusal(caller, member);
    if (refusal !== undefined) throw refusal;
  }

  serve(member: ApiMemberName, service: Service): void {
    this.#services.set(member, service);
  }

  // --- the ports ---------------------------------------------------------------

  attach(peer: HostPeer, rpc: RpcPeer, place: HostPlaceWire | undefined): void {
    switch (peer.kind) {
      case "main":
        this.attachMain(rpc);
        return;
      case "page":
        this.attachPage(rpc, peer.workspaceId);
        return;
      case "pageHost":
        this.attachPageHost(rpc, peer.workspaceId);
        return;
      case "uiPart":
        this.attachUiPart(rpc, peer.repository);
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
        this.attachHost(rpc, peer.workspaceId, peer.roles, place);
        return;
      case "ui":
        return;
    }
  }

  attachMain(rpc: RpcPeer): void {
    this.#main = rpc;
    rpc.on("broker/configure", (config) => this.configure(config));
    rpc.on("broker/trustChanged", () => void this.trustChanged());
    rpc.on("broker/themeChanged", () => this.#servicesOf.themeChanged());
    rpc.on("broker/agentsChanged", ({ workspaceId: workspace }) =>
      this.#servicesOf.agentsChanged(workspace),
    );
    rpc.on(
      "broker/workspaceSettings",
      ({ workspaceId: workspace, settings }) => {
        this.#settingsOf.workspaceTree(workspace, settings);
      },
    );
    rpc.on("broker/personSettings", ({ settings }) => {
      this.#settingsOf.personTree(settings);
    });
    rpc.on("broker/runSettings", ({ run }) => {
      this.#settingsOf.runLayer(run);
    });
    rpc.on("broker/suspend", ({ workspaceId: workspace }) =>
      this.suspend(workspace),
    );
    rpc.handle("broker/resume", async ({ workspaceId: workspace }) => ({
      failures: await this.resume(workspace),
    }));
    rpc.handle(
      "command/run",
      ({ workspaceId: workspace, repository, id, args, context }) =>
        this.#commandsOf.run(
          workspace,
          repository,
          [id, ...(args ?? [])],
          context,
        ),
    );
    rpc.handle(
      "command/list",
      async ({ workspaceId: workspace, repository }) => ({
        commands: await this.#commandsOf.registered(workspace, repository),
      }),
    );
    rpc.handle("ext/info", ({ name }) => this.info(name));
    rpc.handle("broker/retry", ({ repository }) => {
      this.retry(repository);
      return null;
    });
    rpc.handle("link/file", async ({ workspaceId: workspace, file, line }) => ({
      taken: await this.#servicesOf.offerFile(workspace, file, line),
    }));
    rpc.onClose(() => {
      if (this.#main === rpc) this.#main = undefined;
    });
  }

  /** `broker/retry`; a `startup` part starts now. */
  retry(repository: ExtensionKey): void {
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
   * `broker/trustChanged`. Main not answering is a refusal: the part is
   * stopped.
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
          if (answer.kind === "delivered") return;
          why = answer.why;
        } catch (failure: unknown) {
          why = failureText(failure);
        }
        if (this.#instances.get(key) !== instance) return;
        await this.#stopInstance(instance);
        this.#logPart(instance, `stopped: ${why}`);
      }),
    );
    for (const part of refusedBefore) {
      const { repository, role, workspaceId: workspace } = part;
      if (workspace === null || !this.#hostUp(workspace, role)) continue;
      this.#ensure(part).then(
        () => this.#pagesOf.askAgain(repository, workspace),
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

  attachPage(rpc: RpcPeer, workspaceId: WorkspaceId): void {
    this.#pages.set(workspaceId, rpc);
    this.#servicesOf.pageAttached(workspaceId);
    this.#editorOf.pageAttached(workspaceId, rpc);
    rpc.on("ui/active", ({ active }) =>
      this.#servicesOf.activeChanged(workspaceId, active),
    );
    rpc.onClose(() => {
      if (this.#pages.get(workspaceId) !== rpc) return;
      this.#pages.delete(workspaceId);
      // Its buffers went with it; a page attached again says its own.
      this.#languagesSeen.delete(workspaceId);
      this.#servicesOf.pageGone(workspaceId);
    });
    rpc.handle("ext/activate", async ({ event }) => ({
      activated: await this.activate(workspaceId, event),
    }));
    rpc.handle("ext/info", ({ name }) => this.info(name));
    rpc.handle("ext/commands", () => this.#commandsOf.list());
    rpc.handle("ext/run", ({ repository, words }) =>
      this.#commandsOf.run(workspaceId, repository, words),
    );
    rpc.handle("ext/complete", ({ repository, words }) =>
      this.#commandsOf.complete(workspaceId, repository, words),
    );
    rpc.handle("ext/log", ({ name }) => ({
      lines: this.logLines(this.#byName(name).repository),
    }));
  }

  attachPageHost(rpc: RpcPeer, workspaceId: WorkspaceId): void {
    this.#pagesOf.attach(rpc, workspaceId);
  }

  attachHost(
    rpc: RpcPeer,
    workspaceId: WorkspaceId,
    roles: readonly PartRole[],
    place: HostPlaceWire,
  ): void {
    const connection: AttachedHost = {
      kind: "host",
      rpc,
      workspaceId,
      roles,
      place,
      started: new Set(),
    };
    this.#hosts.add(connection);
    this.#listen(connection, (repository, role) =>
      this.#hostCaller(connection, repository, role),
    );
    this.#languagesOf.attachHost(rpc, workspaceId, (repository, role) =>
      runs(connection, { repository, role }),
    );
    rpc.on("part/exited", (exited) => {
      if (!connection.started.has(partKey(exited))) {
        this.#options.log(
          "warn",
          `${describePeer(connection)} said a part it was not given ended (${exited.repository} ${exited.role})`,
        );
        return;
      }
      connection.started.delete(partKey(exited));
      this.#crashed(
        placedPartKey({
          repository: exited.repository,
          role: exited.role,
          workspaceId,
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

  attachUiServers(rpc: RpcPeer): void {
    this.#languagesOf.attachUi(rpc);
  }

  /**
   * The runner says why it ended a Worker (`part/exited`) before the port
   * closes; a runner that died says nothing, its ports just close.
   */
  attachUiPart(rpc: RpcPeer, repository: ExtensionKey): void {
    const connection: UiPartConnection = {
      kind: "uiPart",
      rpc,
      repository,
      exited: undefined,
    };
    this.#uiParts.set(repository, connection);
    this.#listen(connection, (extension, role) => {
      if (extension !== repository || role !== "ui") {
        throw refused(
          `${partOf("ui", repository)} spoke as ${partOf(role, extension)}`,
        );
      }
      return this.#caller(
        { repository, role, workspaceId: null },
        { kind: "local" },
      );
    });
    rpc.on("part/exited", (exited) => {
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
    if (this.#uiParts.get(connection.repository) === connection) {
      this.#uiParts.delete(connection.repository);
    }
  }

  // --- activity ---------------------------------------------------

  suspend(workspaceId: WorkspaceId): void {
    const already = this.#suspended.get(workspaceId);
    if (already !== undefined) {
      // Inactive again before it was up: what stops stays stopped.
      already.resuming = false;
      return;
    }
    const instances = [...this.#instances.values()].filter(
      (one) => one.workspaceId === workspaceId && one.state !== "down",
    );
    const stopping = Promise.all(
      instances.map(async (one) => {
        await this.#stopInstance(one);
        this.#logPart(one, `stopped: ${workspaceId} is inactive`);
      }),
    );
    this.#suspended.set(workspaceId, {
      parts: instances,
      stopping,
      resuming: false,
    });
  }

  async resume(workspaceId: WorkspaceId): Promise<string[]> {
    const suspended = this.#suspended.get(workspaceId);
    if (suspended === undefined) return [];
    suspended.resuming = true;
    await suspended.stopping;
    if (this.#suspended.get(workspaceId) !== suspended || !suspended.resuming)
      return [];
    this.#suspended.delete(workspaceId);
    const failures: string[] = [];
    await Promise.all(
      suspended.parts.map(async ({ repository, role }) => {
        try {
          await this.#ensure({ repository, role, workspaceId });
        } catch (failure: unknown) {
          if (failure instanceof WaitsForTrust) return;
          const name =
            this.#extensions.get(repository)?.manifest.name ?? repository;
          const message = this.redactions.masked(
            `${partOf(role, name)} did not start again for ${workspaceId}: ${failureText(failure)}`,
          );
          this.#options.log("error", message);
          failures.push(message);
        }
      }),
    );
    for (const host of this.#hosts) {
      if (host.workspaceId === workspaceId) void this.#startup(host);
    }
    return failures;
  }

  // --- activation ------------------------------------------------------------

  /**
   * The parts `event` starts; those of a `language:<id>` whose host is not up
   * start with it (`#startup`).
   */
  async activate(
    workspaceId: WorkspaceId,
    event: ActivationEvent,
  ): Promise<PartAddress[]> {
    await this.#ready;
    const language = languageOf(event) !== undefined;
    if (language) {
      const seen =
        this.#languagesSeen.get(workspaceId) ?? new Set<ActivationEvent>();
      seen.add(event);
      this.#languagesSeen.set(workspaceId, seen);
    }
    const activated: PartAddress[] = [];
    const failures: string[] = [];
    await Promise.all(
      [...this.#extensions.values()].flatMap((extension) =>
        partsForEvent(extension.manifest, event)
          .filter(
            (role) =>
              !language || role === "ui" || this.#hostUp(workspaceId, role),
          )
          .map(async (role) => {
            try {
              const part = { repository: extension.repository, role };
              await this.#ensureFor(part, workspaceId);
              activated.push(part);
            } catch (failure: unknown) {
              if (failure instanceof WaitsForTrust) return;
              failures.push(failureText(failure));
            }
          }),
      ),
    );
    if (failures.length > 0) {
      throw refused(this.redactions.masked(failures.join("\n")));
    }
    return activated;
  }

  #hostUp(workspaceId: WorkspaceId, role: PartRole): boolean {
    if (this.#suspended.has(workspaceId)) return false;
    return this.#hostServing(role, workspaceId) !== undefined;
  }

  async #startupUi(): Promise<void> {
    await this.#ready;
    for (const extension of this.#extensions.values()) {
      if (!partsForEvent(extension.manifest, "startup").includes("ui"))
        continue;
      this.#ensure({
        repository: extension.repository,
        role: "ui",
        workspaceId: null,
      }).catch((failure: unknown) =>
        this.#options.log(
          "error",
          `${extension.manifest.name} ui did not start: ${failureText(failure)}`,
        ),
      );
    }
  }

  async #startup(host: AttachedHost): Promise<void> {
    await this.#ready;
    if (!this.#hosts.has(host)) return;
    // Inactive: `resume` runs it.
    if (this.#suspended.has(host.workspaceId)) return;
    const events: ActivationEvent[] = [
      "startup",
      ...(this.#languagesSeen.get(host.workspaceId) ?? []),
    ];
    for (const extension of this.#extensions.values()) {
      const roles = new Set(
        events.flatMap((event) => partsForEvent(extension.manifest, event)),
      );
      for (const role of roles) {
        if (role === "ui" || !host.roles.includes(role)) continue;
        this.#ensure({
          repository: extension.repository,
          role,
          workspaceId: host.workspaceId,
        }).catch((failure: unknown) =>
          this.#options.log(
            failure instanceof WaitsForTrust ? "info" : "error",
            `${extension.manifest.name} ${role} did not start: ${failureText(failure)}`,
          ),
        );
      }
    }
  }

  #ensure({
    repository,
    role,
    workspaceId: workspace,
  }: PlacedPart): Promise<Connection> {
    const key = placedPartKey({ repository, role, workspaceId: workspace });
    let instance = this.#instances.get(key);
    if (instance === undefined) {
      instance = {
        repository,
        role,
        workspaceId: workspace,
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
        // A stop may have let it go meanwhile, and another start have taken its
        // place.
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

  #ensureFor(part: PartAddress, workspaceId: WorkspaceId): Promise<Connection> {
    if (part.role === "ui")
      this.#lastWorkspace.set(part.repository, workspaceId);
    return this.#ensure({
      ...part,
      workspaceId: homeOf(part.role, workspaceId),
    });
  }

  async #start(instance: Instance): Promise<Connection> {
    const extension = this.#extension(instance.repository);
    const { manifest } = extension;
    const part = rolePart(manifest, instance.role);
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
    const workspaceId = hostedIn(instance);
    await this.#stopping.get(placedPartKey(instance));
    let host = this.#hostServing(instance.role, workspaceId);
    if (host === undefined) {
      const { down } = await this.#mainPeer().request(
        "ext/host",
        { workspaceId, role: instance.role },
        PART_CALL_TIMEOUT_MS,
      );
      if (down !== null) throw refused(down);
      host = this.#hostServing(instance.role, workspaceId);
    }
    if (host === undefined) {
      throw refused(
        `no ${instance.role} host of ${workspaceId} is running, so ${partOf(instance.role, manifest.name)} cannot start`,
      );
    }
    const place = partPlace(
      instance.role,
      host.place.machine,
      host.place.container,
    );
    instance.placeLabel = partPlaceLabel(place);
    const delivered = await this.#deliver(instance);
    if (delivered.kind === "untrusted") {
      const { repository, role } = instance;
      this.#waitForTrust.set(placedPartKey(instance), {
        repository,
        role,
        workspaceId,
      });
      throw new WaitsForTrust(delivered.why);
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
        instance.workspaceId,
      ),
    };
    const key = partKey({
      repository: extension.repository,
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

  #notActivated(instance: Instance, failure: unknown): void {
    this.#ended(instance);
    // Its output reaches the command line's info row and Settings: redacted like the log.
    instance.message = this.redactions.masked(failureText(failure));
    this.#logPart(instance, instance.message);
  }

  #deliver(
    instance: Instance,
  ): Promise<BrokerMethods["ext/deliver"]["result"]> {
    const { repository, role } = instance;
    return this.#mainPeer().request(
      "ext/deliver",
      { repository, workspaceId: hostedIn(instance), role },
      PART_CALL_TIMEOUT_MS,
    );
  }

  async #runUi(repository: ExtensionKey): Promise<UiPartConnection> {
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
    this.#ensure(instance).catch((failure: unknown) =>
      this.#options.log(
        "error",
        `${name} could not be started again: ${failureText(failure)}`,
      ),
    );
  }

  #gone(connection: Connection): void {
    const ended: Instance[] = [];
    for (const [key, instance] of this.#instances) {
      if (instance.connection !== connection) {
        // One that did not activate in this host says so only while it is there.
        if (
          connection.kind === "host" &&
          notRunning(instance) &&
          instance.workspaceId === connection.workspaceId &&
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
   * What `instance` had of the broker is let go. Once it has a connection, only
   * what it has on that one: the same part may be on another by now.
   */
  #ended(instance: Instance): void {
    const { connection } = instance;
    this.subscriptions.drop(
      (s) =>
        placedPartKey(s) === placedPartKey(instance) &&
        (connection === undefined || s.connection === connection),
    );
    this.#languagesOf.ended(instance);
    if (instance.role === "ui") this.#pagesOf.ended(instance.repository);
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

  async #stopped(instance: Instance): Promise<void> {
    // One still starting is stopped once it has started: dropped without a
    // stop, its process would run on in its host unknown, and refuse the next
    // start as "already running", until the Workspace's host ends.
    instance.state = "stopped";
    await instance.starting?.catch(() => undefined);
    instance.state = "stopped";
    const connection = instance.connection;
    if (connection === undefined) return;
    this.#ended(instance);
    await this.#stopOn(connection, instance);
  }

  async #stopOn(
    connection: Connection,
    { repository, role }: PartAddress,
  ): Promise<void> {
    // A stopped ui part's Worker ends, and its port with it.
    if (connection.kind === "uiPart") this.#forgetUiPart(connection);
    try {
      await connection.rpc.request(
        "part/stop",
        { repository, role },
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
      connection.started.delete(partKey({ repository, role }));
    }
  }

  // --- calls -----------------------------------------------------------------

  #listen(
    connection: Connection,
    callerOf: (repository: ExtensionKey, role: PartRole) => Caller,
  ): void {
    const { rpc } = connection;
    rpc.handle("ext/call", (params) =>
      this.#extCall(
        connection,
        callerOf(params.repository, params.role),
        params,
      ),
    );
    rpc.on("ext/notify", (params) => {
      let caller: Caller;
      try {
        caller = callerOf(params.repository, params.role);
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
        repository: params.repository,
        role: params.role,
        workspaceId: workspaceOn(connection),
        id: params.subscription,
      });
    });
    rpc.handle("part/call", (params) =>
      this.#partCall(callerOf(params.repository, params.from), params),
    );
  }

  #hostCaller(
    connection: AttachedHost,
    repository: ExtensionKey,
    role: PartRole,
  ): Caller {
    if (role === "ui" || !runs(connection, { repository, role })) {
      throw refused(
        `${describePeer(connection)} spoke for ${partOf(role, repository)}, which the broker did not start there: a host is believed only about its own parts`,
      );
    }
    return this.#caller(
      { repository, role, workspaceId: connection.workspaceId },
      partPlace(role, connection.place.machine, connection.place.container),
    );
  }

  #caller(
    { repository, role, workspaceId: workspace }: PlacedPart,
    place: PartPlace,
  ): Caller {
    const extension =
      this.#retiring.get(repository) ?? this.#extension(repository);
    return {
      extension,
      role,
      workspaceId: workspace,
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
            workspaceId: workspaceOn(connection),
          };
    if (subscription !== undefined) this.subscriptions.hold(subscription);
    try {
      const result = await service(caller, params.args, params.subscription);
      line("done");
      return result;
    } catch (failure: unknown) {
      if (subscription !== undefined) this.subscriptions.refuse(subscription);
      line(`failed: ${failureText(failure)}`);
      throw failure;
    }
  }

  /**
   * Of a member main answers alone, main asks this itself
   * (`main/extensions/services.ts`).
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
      rolePart(manifest, params.to);
      let workspaceId: WorkspaceId | null;
      if (params.workspace !== undefined && caller.workspaceId !== null) {
        if (params.workspace !== caller.workspaceId) {
          throw refused(
            `${partOf(caller.role, manifest.name)} reaches its own Workspace's parts, not ${params.workspace}'s`,
          );
        }
      }
      if (params.to === "ui") workspaceId = null;
      else if (caller.workspaceId !== null) workspaceId = caller.workspaceId;
      else if (params.workspace !== undefined) {
        const named = this.#pagesOf
          .workspacesOf(repository)
          .find((one) => one === params.workspace);
        if (named === undefined) {
          throw refused(
            `${partOf("ui", manifest.name)} named Workspace ${params.workspace}, which has none of its pages open`,
          );
        }
        workspaceId = named;
      } else {
        workspaceId = this.#lastWorkspace.get(repository) ?? null;
        if (workspaceId === null) {
          throw refused(
            `${partOf("ui", manifest.name)} called its ${params.to} part before any Workspace's page activated it`,
          );
        }
      }
      const connection = await this.#ensure({
        repository,
        role: params.to,
        workspaceId,
      });
      const result = await connection.rpc.request(
        "part/call",
        {
          repository,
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
              workspaceId: instance.workspaceId,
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

  logLines(repository: ExtensionKey): readonly string[] {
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

  #extension(repository: ExtensionKey): BrokerExtension {
    const found = this.#extensions.get(repository);
    if (found === undefined) {
      throw refused(`${repository} is not installed and enabled`);
    }
    return found;
  }

  /** Said once for changes made together. */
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

  #logOf(repository: ExtensionKey): CallLog {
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

function runs(host: Pick<AttachedHost, "started">, part: PartAddress): boolean {
  return host.started.has(partKey(part));
}
