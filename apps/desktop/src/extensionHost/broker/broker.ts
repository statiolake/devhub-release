/**
 * The broker (`docs/editor-extensions.md`, "The broker"), in the UI host on
 * this Mac: every `part/*` and `ext/*` message goes through it. For each
 * call it
 *
 * - **knows the caller by the port it came in on**: a Workspace's host
 *   (its place told by main with the port, `HostPlaceWire`) or a `ui`
 *   part's Worker (its port is its identity). A host's word about which
 *   part is calling is believed only about the parts the broker started on
 *   that host: a forged caller gets that host's grants at most, and never
 *   the `ui` role;
 * - **checks the capability** (`API_MEMBERS`) against the manifest, the
 *   approval in the lock and, for a remote part, the per-host grants (`grantedAt`). A refusal is
 *   `RPC_ERRORS.permission` with the capability and the `hosts` line that
 *   would grant it, a `PermissionError` in the part;
 * - **forwards** it: to another part (activating it first), or to the
 *   service a later row serves the member with (`serve`). A member no row
 *   has built yet is refused naming the row;
 * - **logs** it (`callLog.ts`).
 *
 * Activation (`ext/activate` from a page, `startup` when a host connects, a
 * part another part calls) runs only what main configured, which is
 * what the person allowed; it has main deliver the extension to the part's place
 * (`ext/deliver`), and starts the part in its host (`part/start`) or, for
 * a `ui` part, in the runner (`part/runUi`). A part that dies is
 * started again under the restart rule (5 in 3 minutes), then is `down`.
 */

import type {
  BrokerConfig,
  BrokerExtension,
  ExtCallParams,
  ExtensionCommandWire,
  ExtensionInfoWire,
  HostPlaceWire,
  PartAddress,
  PartCallParams,
  PartInit,
  PartStateWire,
  RegisteredCommandWire,
} from "../../ipc/extensionBroker.js";
import {
  describePeer,
  RPC_ERRORS,
  RpcError,
  type HostPeer,
  type HostRole,
  type JsonValue,
  type RpcPeer,
} from "../../ipc/extensionHost.js";
import type { FileValues } from "../../model/settingLayers.js";
import {
  API_MEMBERS,
  BROKER_MESSAGES,
  effectiveCapabilities,
  extensionCommandWire,
  grantedAt,
  partPlace,
  extensionPartSettings,
  extensionSettingKey,
  partsForEvent,
  type PartSettingsWire,
  type ActivationEvent,
  type ApiMemberName,
  type Capability,
  type PartManifest,
  type CommandContextWire,
  type PartPlace,
  type PartRole,
} from "../../ipc/extensionManifest.js";
import { PART_CALL_TIMEOUT_MS } from "../parts/processes.js";
import { RestartBudget } from "../restarts.js";
import { Redactions } from "../../model/redactions.js";
import { CallLog, summarizeArguments } from "./callLog.js";
import { BrokerPages } from "./pages.js";
import { BrokerLanguages } from "./languages.js";
import { BrokerEditor } from "./editor.js";
import { BrokerServices } from "./services.js";
import { BrokerFrames } from "./frames.js";

/** Who called, as the broker knows it from the port. */
export interface Caller {
  readonly extension: BrokerExtension;
  readonly role: PartRole;
  /** The Workspace a machine or toolchain part serves; `null` for `ui`. */
  readonly workspace: string | null;
  readonly place: PartPlace;
  /** `machine@build-box`, for the log. */
  readonly label: string;
}

/** What a later row answers a member with. */
export type Service = (
  caller: Caller,
  args: readonly JsonValue[],
  subscription: string | undefined,
) => JsonValue | Promise<JsonValue>;

/**
 * A subscription's key: a part's ids are its own, so the same extension's
 * part in two Workspaces (two connections) must not share one.
 */
function subscriptionKey(
  connection: Connection,
  extension: string,
  role: PartRole,
  id: string,
): string {
  const workspace = connection.kind === "host" ? connection.workspace : "";
  return `${extension}\u0000${role}\u0000${workspace}\u0000${id}`;
}

/** The row that builds each member not built here. */
const NOT_BUILT: readonly (readonly [string, string])[] = [
  ["secrets.", "XT11"],
  ["storage.", "XT11"],
  ["workspace.storage.", "XT11"],
];

interface HostConnection {
  readonly kind: "host";
  readonly rpc: RpcPeer;
  readonly workspace: string;
  readonly roles: readonly HostRole[];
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

type Connection = HostConnection | UiPartConnection;

interface Instance {
  readonly repository: string;
  readonly role: PartRole;
  readonly workspace: string | null;
  state: PartStateWire;
  message: string | undefined;
  connection: Connection | undefined;
  placeLabel: string;
  starting: Promise<Connection> | undefined;
  readonly budget: RestartBudget;
}

interface Subscription {
  readonly connection: Connection;
  readonly repository: string;
  readonly role: PartRole;
  readonly member: string;
  readonly id: string;
  /** The member's arguments (`commands.register`'s id). */
  readonly args: readonly JsonValue[];
  /** The Workspace its part serves; `null` for a `ui` part. */
  readonly workspace: string | null;
}

/** A subscription as a filter sees it. */
export interface SubscriptionView {
  repository: string;
  role: PartRole;
  id: string;
  args: readonly JsonValue[];
  workspace: string | null;
}

export interface BrokerOptions {
  readonly now: () => number;
  /** A line of the UI host's own log. */
  readonly log: (level: "info" | "warn" | "error", text: string) => void;
}

const partKey = (repository: string, role: PartRole): string =>
  `${repository}\u0000${role}`;

/** `#trees`' key for the person's tree (no Workspace id is empty). */
const PERSON_TREE = "";

const instanceKey = (
  repository: string,
  role: PartRole,
  workspace: string | null,
): string => `${repository}\u0000${role}\u0000${workspace ?? ""}`;

function refused(message: string): RpcError {
  return new RpcError({ code: RPC_ERRORS.refused, message });
}

function failureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function placeLabel(place: PartPlace): string {
  return place.kind === "local" ? "local" : place.hostKey;
}

function messageFor(member: ApiMemberName): string {
  const message = Object.entries(BROKER_MESSAGES).find(
    ([, entry]) => entry.for === member,
  )?.[0];
  if (message === undefined) throw new Error(`${member} has no message`);
  return message;
}

export class Broker {
  readonly #options: BrokerOptions;
  readonly redactions = new Redactions();
  readonly #logs = new Map<string, CallLog>();
  readonly #services = new Map<string, Service>();
  readonly #hosts = new Set<HostConnection>();
  readonly #uiParts = new Map<string, UiPartConnection>();
  readonly #uiWaiters = new Map<string, ((c: UiPartConnection) => void)[]>();
  readonly #pages = new Map<string, RpcPeer>();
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
  readonly #instances = new Map<string, Instance>();
  /**
   * The settings trees main told (`broker/workspaceSettings`, by Workspace;
   * `broker/personSettings` at `PERSON_TREE`): what a part's settings are
   * read from.
   */
  readonly #trees = new Map<string, { readonly [key: string]: JsonValue }>();
  /** The settings' run-time layer main told (`broker/runSettings`): over the trees. */
  #run: FileValues = { global: {}, languages: {} };
  /** What each part was last given of its settings, as JSON, by `instanceKey`. */
  readonly #given = new Map<string, string>();
  readonly #subscriptions = new Map<string, Subscription>();
  /** The Workspace a `ui` part's `part(role)` reaches: the last page that activated it. */
  readonly #lastWorkspace = new Map<string, string>();
  /**
   * The languages each Workspace's Editor page has had a buffer of
   * (`language:<id>`): a `machine` or `toolchain` part such an event
   * activates starts when its host connects, if it was not there yet.
   */
  readonly #languagesSeen = new Map<string, Set<ActivationEvent>>();
  #extensions = new Map<string, BrokerExtension>();
  /** Extensions configured away whose parts may still be stopping (their deactivate's log). */
  readonly #retiring = new Map<string, BrokerExtension>();
  #main: RpcPeer | undefined;
  /**
   * The Workspaces inactive (`broker/suspend`): the
   * `instanceKey` of each part stopped, started again by `broker/resume`.
   */
  readonly #suspended = new Map<
    string,
    { keys: Set<string>; stopping: Promise<unknown> }
  >();
  #configured!: () => void;
  readonly #ready = new Promise<void>((resolve) => {
    this.#configured = resolve;
  });

  constructor(options: BrokerOptions) {
    this.#options = options;
    this.#framesOf = new BrokerFrames({
      serve: (member, service) => this.serve(member, service),
      ask: (member, message, args, filter, what) =>
        this.ask(member, message, args, filter, what),
      suspended: (workspace) => this.#suspended.has(workspace),
    });
    this.#pagesOf = new BrokerPages({
      serve: (member, service) => this.serve(member, service),
      publish: (member, args, filter) => this.publish(member, args, filter),
      extension: (repository) => this.#extension(repository),
      openUi: async (repository, workspace) => {
        await this.#ready;
        this.#lastWorkspace.set(repository, workspace);
        await this.#ensure(repository, "ui", null);
      },
      workspace: (workspace) =>
        this.#mainPeer().request(
          "ext/workspace",
          { workspace },
          PART_CALL_TIMEOUT_MS,
        ),
      readServed: (repository, workspace, id, path) =>
        this.#framesOf.read(repository, workspace, id, path),
    });
    this.#servicesOf = new BrokerServices({
      serve: (member, service) => this.serve(member, service),
      publish: (member, args, filter) => this.publish(member, args, filter),
      subscriptionsOf: (member, filter) => this.subscriptionsOf(member, filter),
      main: (params) =>
        this.#mainPeer().request("ext/service", params, PART_CALL_TIMEOUT_MS),
      workspaceOf: (caller) => this.#workspaceOf(caller),
      reach: (caller) =>
        caller.workspace !== null
          ? [caller.workspace]
          : this.#pagesOf.workspacesOf(caller.extension.repository),
      ask: (member, message, args, filter, what) =>
        this.ask(member, message, args, filter, what),
      authorize: (caller, member) => this.authorize(caller, member),
      workspace: (workspace) =>
        this.#mainPeer().request(
          "ext/workspace",
          { workspace },
          PART_CALL_TIMEOUT_MS,
        ),
      redactions: this.redactions,
      nameOf: (repository) => this.#extensions.get(repository)?.manifest.name,
    });
    // `settings.set`: a part's own setting for this run, the value
    // `:setglobal` or `:setlanguage` would set (main's one run-time layer),
    // or with `file` the value `:setbuffer` would set in that file's
    // buffer, in the Editor page `ui.active` reads (the part's Workspace).
    this.serve("settings.set", async (caller, args) => {
      const [name, value, options] = args;
      const { manifest } = caller.extension;
      if (typeof name !== "string" || !Object.hasOwn(manifest.settings, name))
        throw refused(
          `${JSON.stringify(name)} is not a setting of ${manifest.name}: its manifest declares ${Object.keys(manifest.settings).join(", ") || "none"}`,
        );
      if (
        value !== null &&
        typeof value !== "boolean" &&
        typeof value !== "number" &&
        typeof value !== "string"
      )
        throw refused(`a setting's value is a boolean, a number or a string`);
      const at =
        typeof options === "object" &&
        options !== null &&
        !Array.isArray(options)
          ? (options as { readonly [key: string]: JsonValue })
          : {};
      const { languageId, file } = at;
      if (languageId !== undefined && typeof languageId !== "string")
        throw refused("languageId is a language's id");
      if (file !== undefined) {
        if (typeof file !== "string") throw refused("file is a file's path");
        if (languageId !== undefined)
          throw refused(
            "a setting is set at a language or at a file, not both",
          );
        const workspace = this.#workspaceOf(caller);
        if (workspace === null)
          throw refused(
            "no Workspace's Editor has activated this part, so it has no file's buffer to set",
          );
        await this.#editorOf.setBufferSetting(
          caller,
          workspace,
          file,
          extensionSettingKey(manifest, name),
          value,
        );
        return null;
      }
      await this.#mainPeer().request(
        "broker/setSetting",
        {
          key: extensionSettingKey(manifest, name),
          value,
          language: languageId ?? null,
        },
        PART_CALL_TIMEOUT_MS,
      );
      return null;
    });
    this.#editorOf = new BrokerEditor({
      serve: (member, service) => this.serve(member, service),
      publish: (member, args, filter) => this.publish(member, args, filter),
      subscriptionsOf: (member, filter) => this.subscriptionsOf(member, filter),
      authorize: (caller, member) => this.authorize(caller, member),
      page: (workspace) => this.#pages.get(workspace),
      paths: async (workspace, paths, to) =>
        (
          await this.#mainPeer().request(
            "ext/paths",
            { workspace, paths, to },
            PART_CALL_TIMEOUT_MS,
          )
        ).paths,
      main: (caller, member, args) =>
        this.#mainPeer().request(
          "ext/service",
          {
            repository: caller.extension.repository,
            role: caller.role,
            workspace: this.#workspaceOf(caller),
            reach: [],
            member,
            args,
          },
          PART_CALL_TIMEOUT_MS,
        ),
    });
    this.#languagesOf = new BrokerLanguages({
      serve: (member, service) => this.serve(member, service),
      publish: (member, args, filter) => this.publish(member, args, filter),
      subscriptionsOf: (member, filter) => this.subscriptionsOf(member, filter),
      ask: (member, message, args, filter, what) =>
        this.ask(member, message, args, filter, what),
      hostServing: (role, workspace) =>
        [...this.#hosts].find(
          (host) =>
            host.workspace === workspace &&
            (host.roles as readonly string[]).includes(role),
        )?.rpc,
      hostOf: (repository, role, workspace) =>
        this.#hostOf(repository, role, workspace),
      extension: (repository) => this.#extensions.get(repository),
      ensure: (repository, role, workspace) =>
        this.#ensure(repository, role, workspace),
    });
  }

  #hostOf(
    repository: string,
    role: PartRole,
    workspace: string,
  ): RpcPeer | undefined {
    return [...this.#hosts].find(
      (host) =>
        host.workspace === workspace &&
        host.started.has(partKey(repository, role)),
    )?.rpc;
  }

  #workspaceOf(caller: Caller): string | null {
    return (
      caller.workspace ??
      this.#lastWorkspace.get(caller.extension.repository) ??
      null
    );
  }

  /** Throws the refusal when `caller` may not use `member`. */
  authorize(caller: Caller, member: ApiMemberName): void {
    const refusal = this.#check(caller, member);
    if (refusal !== undefined) throw refusal;
  }

  /** The subscriptions of `member` that `filter` takes. */
  subscriptionsOf(
    member: ApiMemberName,
    filter: (subscription: SubscriptionView) => boolean,
  ): readonly SubscriptionView[] {
    return [...this.#subscriptions.values()].filter(
      (subscription) => subscription.member === member && filter(subscription),
    );
  }

  /**
   * Send `message` of `member` to the one subscription `filter` takes and
   * answer with what its part answers (a failure is the part's, in its
   * words). No such subscription is refused.
   */
  async ask(
    member: ApiMemberName,
    message: string,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    what: string,
  ): Promise<JsonValue> {
    const subscription = [...this.#subscriptions.values()].find(
      (one) => one.member === member && filter(one),
    );
    if (subscription === undefined) throw refused(`${what} is not registered`);
    return subscription.connection.rpc.request(
      "part/event",
      {
        extension: subscription.repository,
        role: subscription.role,
        message,
        subscription: subscription.id,
        args,
      },
      PART_CALL_TIMEOUT_MS,
    );
  }

  /** Answer `member` (a later row's service). */
  serve(member: ApiMemberName, service: Service): void {
    this.#services.set(member, service);
  }

  /**
   * Send a `BROKER_MESSAGES` entry to every subscription of `member` that
   * `filter` takes (a later row's events: `ui.didChangeActive`, …); `id`
   * is the part's subscription id, given to the member's service.
   */
  publish(
    member: ApiMemberName,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean = () => true,
  ): void {
    const message = messageFor(member);
    for (const subscription of this.#subscriptions.values()) {
      if (subscription.member !== member || !filter(subscription)) continue;
      subscription.connection.rpc
        .request(
          "part/event",
          {
            extension: subscription.repository,
            role: subscription.role,
            message,
            subscription: subscription.id,
            args,
          },
          PART_CALL_TIMEOUT_MS,
        )
        .catch((failure: unknown) => {
          this.#logOf(subscription.repository).add(
            `${this.#time()} ${subscription.role} ${message} failed: ${failureText(failure)}`,
          );
        });
    }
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
    rpc.on("broker/themeChanged", () => this.#servicesOf.themeChanged());
    rpc.on("broker/workspaceSettings", ({ workspace, settings }) => {
      const before = this.#trees.get(workspace);
      this.#trees.set(workspace, settings);
      // Main tells a tree each time one is read (`#treeFor`); a part hears
      // only a change, and the first tree told changes nothing it was given.
      if (
        before !== undefined &&
        JSON.stringify(before) !== JSON.stringify(settings)
      )
        this.#servicesOf.settingsChanged(workspace, settings);
      this.#settingsMayHaveChanged();
    });
    rpc.on("broker/personSettings", ({ settings }) => {
      this.#trees.set(PERSON_TREE, settings);
      this.#settingsMayHaveChanged();
    });
    rpc.on("broker/runSettings", ({ run }) => {
      this.#run = run;
      this.#settingsMayHaveChanged();
    });
    rpc.on("broker/suspend", ({ workspace }) => this.suspend(workspace));
    rpc.handle("broker/resume", async ({ workspace }) => ({
      failures: await this.resume(workspace),
    }));
    rpc.handle("command/run", ({ workspace, extension, id, args, context }) =>
      this.runCommand(workspace, extension, [id, ...(args ?? [])], context),
    );
    rpc.handle("command/list", async ({ workspace, extension }) => ({
      commands: await this.listCommands(workspace, extension),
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
   * (restarted as often as the rule allows) is let go, so its next event
   * starts it afresh; a `startup` part starts now.
   */
  retry(repository: string): void {
    for (const [key, instance] of [...this.#instances]) {
      if (instance.repository === repository && instance.state === "down")
        this.#instances.delete(key);
    }
    void this.#startupUi();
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
    this.#settingsMayHaveChanged();
    this.#configured();
    void this.#startupUi();
    for (const host of this.#hosts) void this.#startup(host);
  }

  /** A Workspace's Editor page: its activation events, its pages, an Editor extension's ex command. */
  attachPage(rpc: RpcPeer, workspace: string): void {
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
    rpc.handle("ext/commands", () => this.commands());
    rpc.handle("ext/run", ({ extension, words }) =>
      this.runCommand(workspace, extension, words),
    );
    rpc.handle("ext/complete", ({ extension, words }) =>
      this.completeCommand(workspace, extension, words),
    );
    rpc.handle("ext/log", ({ name }) => ({
      lines: this.#logOf(this.#byName(name).repository).lines(),
    }));
  }

  /** A Workspace's port for its pages (`shell/pageHost/PageHostPages.tsx`). */
  attachSide(rpc: RpcPeer, workspace: string): void {
    this.#pagesOf.attach(rpc, workspace);
  }

  /** A Workspace's host, and where it runs (main says, with the port). */
  attachHost(
    rpc: RpcPeer,
    workspace: string,
    roles: readonly HostRole[],
    place: HostPlaceWire,
  ): void {
    const connection: HostConnection = {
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
      connection.started.has(partKey(repository, role)),
    );
    rpc.on("part/exited", (exited) => {
      if (!connection.started.has(partKey(exited.extension, exited.role))) {
        this.#options.log(
          "warn",
          `${describe(connection)} said a part it was not given ended (${exited.extension} ${exited.role})`,
        );
        return;
      }
      connection.started.delete(partKey(exited.extension, exited.role));
      this.#crashed(
        instanceKey(exited.extension, exited.role, workspace),
        `${exited.signal === null ? `exited with code ${String(exited.code)}` : `was killed by ${exited.signal}`}${exited.stderr === "" ? "" : `: ${exited.stderr}`}`,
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
          `the ui part of ${repository} spoke as the ${role} part of ${extension}`,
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
  suspend(workspace: string): void {
    if (this.#suspended.has(workspace)) return;
    const instances = [...this.#instances.values()].filter(
      (one) => one.workspace === workspace && one.state !== "down",
    );
    const keys = new Set(
      instances.map((one) => instanceKey(one.repository, one.role, workspace)),
    );
    const stopping = Promise.all(
      instances.map(async (one) => {
        // One still starting is stopped once it has started.
        await one.starting?.catch(() => undefined);
        await this.#stopInstance(one);
        this.#logOf(one.repository).add(
          `${this.#time()} ${one.role}@${one.placeLabel} stopped: ${workspace} is inactive`,
        );
      }),
    );
    this.#suspended.set(workspace, { keys, stopping });
  }

  /**
   * `workspace` is active again: the parts `suspend` stopped start again
   * (and its hosts' `startup`); each that does not is said, never dropped.
   */
  async resume(workspace: string): Promise<string[]> {
    const suspended = this.#suspended.get(workspace);
    if (suspended === undefined) return [];
    await suspended.stopping;
    if (this.#suspended.get(workspace) !== suspended) return [];
    this.#suspended.delete(workspace);
    const failures: string[] = [];
    await Promise.all(
      [...suspended.keys].map(async (key) => {
        const [repository = "", role = "machine"] = key.split("\u0000");
        try {
          await this.#ensure(repository, role as PartRole, workspace);
        } catch (failure: unknown) {
          const name =
            this.#extensions.get(repository)?.manifest.name ?? repository;
          const message = this.redactions.apply(
            `the ${role} part of ${name} did not start again for ${workspace}: ${failureText(failure)}`,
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
    workspace: string,
    event: ActivationEvent,
  ): Promise<PartAddress[]> {
    await this.#ready;
    const language = event.startsWith("language:");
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
            if (role === "ui") {
              this.#lastWorkspace.set(extension.repository, workspace);
            }
            try {
              await this.#ensure(
                extension.repository,
                role,
                role === "ui" ? null : workspace,
              );
              activated.push({ extension: extension.repository, role });
            } catch (failure: unknown) {
              failures.push(failureText(failure));
            }
          }),
      ),
    );
    // A part's own output can be in a failure: redacted like the log.
    if (failures.length > 0) {
      throw refused(this.redactions.apply(failures.join("\n")));
    }
    return activated;
  }

  /** Whether `workspace` is active and a host of it runs `role`. */
  #hostUp(workspace: string, role: PartRole): boolean {
    if (this.#suspended.has(workspace)) return false;
    return [...this.#hosts].some(
      (host) =>
        host.workspace === workspace &&
        (host.roles as readonly string[]).includes(role),
    );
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
  async #startup(host: HostConnection): Promise<void> {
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
              "error",
              `${extension.manifest.name} ${role} did not start: ${failureText(failure)}`,
            ),
        );
      }
    }
  }

  /**
   * An extension's settings for a part of it (`extensionPartSettings`): from
   * its Workspace's tree, or the person's for a `ui` part, which serves
   * every Workspace, under the run-time layer (`broker/runSettings`);
   * remembered as what that part was given. The tree is
   * asked of main at every start, so a part never starts on a tree that was
   * not told (yet, or since a notification was lost).
   */
  async #settingsGiven(
    extension: BrokerExtension,
    role: PartRole,
    workspace: string | null,
  ): Promise<PartSettingsWire> {
    const key = workspace ?? PERSON_TREE;
    const held = this.#trees.get(key);
    const tree = await this.#mainPeer().request(
      "broker/settingsTree",
      { workspace },
      PART_CALL_TIMEOUT_MS,
    );
    // One told meanwhile is newer than the answer.
    if (this.#trees.get(key) === held) this.#trees.set(key, tree);
    return this.#settingsNow(extension, role, workspace);
  }

  /** `#settingsGiven` from the trees the broker has, remembered as given. */
  #settingsNow(
    extension: BrokerExtension,
    role: PartRole,
    workspace: string | null,
  ): PartSettingsWire {
    const settings = extensionPartSettings(
      extension.manifest,
      this.#trees.get(workspace ?? PERSON_TREE) ?? {},
      this.#run,
    );
    this.#given.set(
      instanceKey(extension.repository, role, workspace),
      JSON.stringify(settings),
    );
    return settings;
  }

  /**
   * Each part that was given its settings and would be given other ones
   * now (a tree or a manifest changed) is told them
   * (`settings.onDidChange`).
   */
  #settingsMayHaveChanged(): void {
    for (const [key, instance] of this.#instances) {
      const was = this.#given.get(key);
      const extension = this.#extensions.get(instance.repository);
      if (was === undefined || extension === undefined) continue;
      const settings = this.#settingsNow(
        extension,
        instance.role,
        instance.workspace,
      );
      if (JSON.stringify(settings) === was) continue;
      this.publish(
        "settings.onDidChange",
        [settings as unknown as JsonValue],
        (subscription) =>
          subscription.repository === instance.repository &&
          subscription.role === instance.role &&
          subscription.workspace === instance.workspace,
      );
    }
  }

  /** The part running (started if need be): its connection. */
  #ensure(
    repository: string,
    role: PartRole,
    workspace: string | null,
  ): Promise<Connection> {
    const key = instanceKey(repository, role, workspace);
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
        budget: new RestartBudget(),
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
          `the ${role} part of ${this.#extension(repository).manifest.name} is down: ${instance.message ?? ""}`,
        ),
      );
    }
    const started = instance;
    started.state = "starting";
    started.starting = this.#start(started).then(
      (connection) => {
        started.starting = undefined;
        started.connection = connection;
        started.state = "running";
        started.message = undefined;
        return connection;
      },
      (failure: unknown) => {
        started.starting = undefined;
        started.connection = undefined;
        // Not started is not down: the next event starts it again (a
        // host not there yet, activate threw). Unless a stop has
        // already let it go and another start taken its place.
        if (this.#instances.get(key) === started) this.#instances.delete(key);
        throw failure;
      },
    );
    return started.starting;
  }

  async #start(instance: Instance): Promise<Connection> {
    const extension = this.#extension(instance.repository);
    const { manifest } = extension;
    const part = manifest.parts[instance.role];
    if (part === undefined) {
      throw refused(`${manifest.name} has no ${instance.role} part`);
    }
    const log = this.#logOf(extension.repository);
    if (instance.role === "ui") {
      const connection = await this.#runUi(extension.repository);
      const init: PartInit = {
        extension: {
          repository: extension.repository,
          name: manifest.name,
          version: manifest.version,
          directory: extension.directory,
        },
        role: "ui",
        main: `${extension.directory}/${part.main}`,
        settings: await this.#settingsGiven(extension, "ui", null),
      };
      await connection.rpc.request("part/activate", init, PART_CALL_TIMEOUT_MS);
      instance.placeLabel = "local";
      log.add(`${this.#time()} ui@local activated`);
      return connection;
    }
    const workspace = instance.workspace ?? "";
    const host = [...this.#hosts].find(
      (candidate) =>
        candidate.workspace === workspace &&
        candidate.roles.includes(instance.role as HostRole),
    );
    if (host === undefined) {
      throw refused(
        `no ${instance.role} host of ${workspace} is running, so the ${instance.role} part of ${manifest.name} cannot start`,
      );
    }
    const place = partPlace(
      instance.role,
      host.place.machine,
      host.place.container,
    );
    instance.placeLabel = placeLabel(place);
    const delivered = await this.#mainPeer().request(
      "ext/deliver",
      { repository: extension.repository, workspace, role: instance.role },
      PART_CALL_TIMEOUT_MS,
    );
    const init: PartInit = {
      extension: {
        repository: extension.repository,
        name: manifest.name,
        version: manifest.version,
        directory: delivered.directory,
      },
      role: instance.role,
      main: `${delivered.directory}/${part.main}`,
      root: delivered.root,
      workspace: delivered.workspace,
      settings: await this.#settingsGiven(
        extension,
        instance.role,
        instance.workspace,
      ),
    };
    const key = partKey(extension.repository, instance.role);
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
      log.add(
        `${this.#time()} ${instance.role}@${instance.placeLabel} did not activate: ${failureText(failure)}`,
      );
      throw failure;
    }
    log.add(
      `${this.#time()} ${instance.role}@${instance.placeLabel} activated`,
    );
    return host;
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

  #crashed(key: string, said: string): void {
    const instance = this.#instances.get(key);
    if (instance === undefined) return;
    const name = `the ${instance.role} part of ${this.#extension(instance.repository).manifest.name}`;
    // Its output reaches the command line's info row and main's log: redacted like the log.
    const how = this.redactions.apply(said);
    instance.connection = undefined;
    this.#dropSubscriptions(
      (s) => s.repository === instance.repository && s.role === instance.role,
    );
    this.#languagesOf.ended(
      instance.repository,
      instance.role,
      instance.workspace,
    );
    this.#logOf(instance.repository).add(
      `${this.#time()} ${instance.role}@${instance.placeLabel} ${how}`,
    );
    if (!instance.budget.take(this.#options.now())) {
      instance.state = "down";
      instance.message = `${name} ${how} (it has been restarted as often as the rule allows: 5 times in 3 minutes)`;
      this.#options.log("error", instance.message);
      return;
    }
    instance.state = "crashed";
    instance.message = `${name} ${how}`;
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
      if (instance.connection !== connection) continue;
      this.#instances.delete(key);
      ended.push(instance);
    }
    this.#dropSubscriptions((s) => s.connection === connection);
    for (const instance of ended)
      this.#languagesOf.ended(
        instance.repository,
        instance.role,
        instance.workspace,
      );
  }

  async #stopInstance(instance: Instance): Promise<void> {
    const key = instanceKey(
      instance.repository,
      instance.role,
      instance.workspace,
    );
    this.#instances.delete(key);
    // One still starting is stopped once it has started: dropped here
    // without a stop, its process would run on in its host, a part nobody
    // believes is there (and that refuses the next start as "already
    // running"), until the Workspace's host ends.
    instance.state = "stopped";
    await instance.starting?.catch(() => undefined);
    instance.state = "stopped";
    const connection = instance.connection;
    if (connection === undefined) return;
    this.#dropSubscriptions(
      (s) =>
        s.connection === connection &&
        s.repository === instance.repository &&
        s.role === instance.role,
    );
    this.#languagesOf.ended(
      instance.repository,
      instance.role,
      instance.workspace,
    );
    // A stopped ui part's Worker ends: its port is not one to start on again.
    if (connection.kind === "uiPart") this.#forgetUiPart(connection);
    try {
      // Its deactivate may still log: it is believed until it has stopped.
      await connection.rpc.request(
        "part/stop",
        { extension: instance.repository, role: instance.role },
        PART_CALL_TIMEOUT_MS,
      );
    } catch (failure: unknown) {
      this.#options.log("warn", `a part did not stop: ${failureText(failure)}`);
    }
    if (connection.kind === "host") {
      connection.started.delete(partKey(instance.repository, instance.role));
    }
  }

  #dropSubscriptions(which: (subscription: Subscription) => boolean): void {
    for (const [key, subscription] of this.#subscriptions) {
      if (!which(subscription)) continue;
      this.#subscriptions.delete(key);
      this.#languagesOf.changed(subscription);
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
      const key = subscriptionKey(
        connection,
        params.extension,
        params.role,
        params.subscription,
      );
      const subscription = this.#subscriptions.get(key);
      if (subscription?.connection !== connection) return;
      this.#subscriptions.delete(key);
      this.#languagesOf.changed(subscription);
    });
    rpc.handle("part/call", (params) =>
      this.#partCall(callerOf(params.extension, params.from), params),
    );
  }

  /** A host's claim of which part calls, believed only about what was started there. */
  #hostCaller(
    connection: HostConnection,
    repository: string,
    role: PartRole,
  ): Caller {
    if (role === "ui" || !connection.started.has(partKey(repository, role))) {
      throw refused(
        `${describe(connection)} spoke for the ${role} part of ${repository}, which the broker did not start there: a host is believed only about its own parts`,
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
    workspace: string | null,
    place: PartPlace,
  ): Caller {
    const extension =
      this.#retiring.get(repository) ?? this.#extension(repository);
    return {
      extension,
      role,
      workspace,
      place,
      label: `${role}@${placeLabel(place)}`,
    };
  }

  /** Whether `caller` may use `member`: the reason it may not, or none. */
  #check(caller: Caller, member: string): RpcError | undefined {
    if (!(member in API_MEMBERS)) {
      return refused(`${member} is not a member of @devhub/api`);
    }
    const capability: Capability | null =
      API_MEMBERS[member as ApiMemberName].capability;
    if (capability === null) return undefined;
    const { manifest } = caller.extension;
    const part: PartManifest | undefined = manifest.parts[caller.role];
    const who = `the ${caller.role} part of ${manifest.name}`;
    const denied = (message: string, hostsLine?: string): RpcError =>
      new RpcError({
        code: RPC_ERRORS.permission,
        message,
        data: {
          capability,
          ...(hostsLine === undefined ? {} : { hostsLine }),
        },
      });
    if (
      part === undefined ||
      !effectiveCapabilities(caller.role, part).includes(capability)
    ) {
      return denied(
        `${member} needs "${capability}", which ${who} does not declare`,
      );
    }
    const approved = caller.extension.approved[caller.role] ?? [];
    if (!approved.includes(capability)) {
      return denied(
        `${member} needs "${capability}", which was not approved for ${who} ${manifest.version}`,
      );
    }
    const granted = grantedAt(
      caller.role,
      part,
      capability,
      caller.place,
      new Map(caller.extension.grants),
    );
    if (granted.granted) return undefined;
    return denied(
      granted.hostsLine === undefined
        ? `${member} needs "${capability}", which ${who} cannot have on ${placeLabel(caller.place)}`
        : `${member} needs "${capability}", which ${who} on ${placeLabel(caller.place)} has only by a grant: add ${granted.hostsLine} under [extensions."${caller.extension.repository}".hosts] in settings.toml`,
      granted.hostsLine,
    );
  }

  async #extCall(
    connection: Connection,
    caller: Caller,
    params: ExtCallParams,
  ): Promise<JsonValue> {
    const started = this.#options.now();
    const log = this.#logOf(caller.extension.repository);
    const { member } = params;
    const capability =
      member in API_MEMBERS
        ? (API_MEMBERS[member as ApiMemberName].capability ?? "-")
        : "?";
    const line = (outcome: string): void =>
      log.add(
        `${this.#time()} ${caller.label} ${capability} ${member}(${summarizeArguments(member, params.args)}) ${outcome} ${String(Math.round(this.#options.now() - started))} ms`,
      );
    if (member === "log.info" || member === "log.error") {
      const text = params.args[0];
      log.add(
        `${this.#time()} ${caller.label} ${member === "log.info" ? "info" : "error"}: ${typeof text === "string" ? text : JSON.stringify(text)}`,
      );
      return null;
    }
    const refusal = this.#check(caller, member);
    if (refusal !== undefined) {
      line(`refused: ${refusal.message}`);
      throw refusal;
    }
    const service = this.#serviceOf(member, connection);
    if (service === undefined) {
      const row = NOT_BUILT.find(([prefix]) => member.startsWith(prefix))?.[1];
      const error = refused(
        `${member} is not built in this DevHub yet${row === undefined ? "" : ` (${row})`}`,
      );
      line(`refused: ${error.message}`);
      throw error;
    }
    const key = subscriptionKey(
      connection,
      caller.extension.repository,
      caller.role,
      params.subscription ?? "",
    );
    if (params.subscription !== undefined) {
      this.#subscriptions.set(key, {
        connection,
        repository: caller.extension.repository,
        role: caller.role,
        member,
        id: params.subscription,
        args: params.args,
        workspace: connection.kind === "host" ? connection.workspace : null,
      });
    }
    try {
      const result = await service(caller, params.args, params.subscription);
      line("done");
      return result;
    } catch (failure: unknown) {
      // A refused subscription is not held (the part forgets it too).
      if (params.subscription !== undefined) this.#subscriptions.delete(key);
      line(`failed: ${failureText(failure)}`);
      throw failure;
    }
  }

  /** The services the broker builds itself; the rest are `serve`d by their rows. */
  #serviceOf(member: string, _connection: Connection): Service | undefined {
    if (member === "settings.onDidChange" || member === "commands.register")
      return () => null;
    return this.#services.get(member);
  }

  async #partCall(caller: Caller, params: PartCallParams): Promise<JsonValue> {
    const started = this.#options.now();
    const { manifest, repository } = caller.extension;
    const log = this.#logOf(repository);
    const line = (outcome: string): void =>
      log.add(
        `${this.#time()} ${caller.label} - part.call(${params.to}.${params.method}, ${summarizeArguments("", params.args)}) ${outcome} ${String(Math.round(this.#options.now() - started))} ms`,
      );
    try {
      if (manifest.parts[params.to] === undefined) {
        throw refused(`${manifest.name} has no ${params.to} part`);
      }
      let workspace: string | null;
      if (params.workspace !== undefined && caller.workspace !== null) {
        if (params.workspace !== caller.workspace) {
          throw refused(
            `the ${caller.role} part of ${manifest.name} reaches its own Workspace's parts, not ${params.workspace}'s`,
          );
        }
      }
      if (params.to === "ui") workspace = null;
      else if (caller.workspace !== null) workspace = caller.workspace;
      else if (params.workspace !== undefined) {
        if (
          !this.#pagesOf.workspacesOf(repository).includes(params.workspace)
        ) {
          throw refused(
            `the ui part of ${manifest.name} named Workspace ${params.workspace}, which has none of its pages open`,
          );
        }
        workspace = params.workspace;
      } else {
        workspace = this.#lastWorkspace.get(repository) ?? null;
        if (workspace === null) {
          throw refused(
            `the ui part of ${manifest.name} called its ${params.to} part before any Workspace's page activated it`,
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

  // --- the command line's info and log, the commands ------------------------------------------------------

  /** The enabled extensions' commands: palette entries, and an Editor extension's ex command. */
  commands(): { readonly commands: readonly ExtensionCommandWire[] } {
    return {
      commands: [...this.#extensions.values()].flatMap(
        (extension) => extensionCommandWire(extension) ?? [],
      ),
    };
  }

  /** The part that registers an extension's subcommands, started if need be. */
  async #commandPart(
    workspace: string,
    repository: string,
  ): Promise<{ extension: BrokerExtension; role: PartRole }> {
    await this.#ready;
    const extension = this.#extension(repository);
    const { command } = extension.manifest;
    if (command === undefined) {
      throw refused(`${extension.manifest.name} has no command`);
    }
    if (command.part === "ui") this.#lastWorkspace.set(repository, workspace);
    await this.#ensure(
      repository,
      command.part,
      command.part === "ui" ? null : workspace,
    );
    return { extension, role: command.part };
  }

  #registered(
    repository: string,
    role: PartRole,
    workspace: string,
  ): (subscription: SubscriptionView) => boolean {
    return (s) =>
      s.repository === repository &&
      s.role === role &&
      (role === "ui" || s.workspace === workspace);
  }

  /** `:{Ex} id args…`: its part started (the first command activates it), then `commands.run`. */
  async runCommand(
    workspace: string,
    repository: string,
    words: readonly string[],
    context?: CommandContextWire,
  ): Promise<null> {
    const { extension, role } = await this.#commandPart(workspace, repository);
    const [id, ...args] = words;
    const mine = this.#registered(repository, role, workspace);
    const known = this.subscriptionsOf("commands.register", mine).map((s) =>
      String(s.args[0]),
    );
    const name = extension.manifest.title;
    if (id === undefined) {
      throw refused(
        known.length === 0
          ? `${name} has no subcommands`
          : `${name} needs a subcommand: ${known.sort().join(", ")}`,
      );
    }
    if (!known.includes(id)) {
      throw refused(
        `${name} has no subcommand ${id}${known.length === 0 ? "" : ` (${known.sort().join(", ")})`}`,
      );
    }
    // A context is a task entry's task, or a file tree entry's paths: only
    // for an entry of that kind.
    if (context !== undefined) {
      const [kind, entries] =
        "task" in context
          ? (["command.task", extension.manifest.command?.task] as const)
          : ([
              "command.fileTree",
              extension.manifest.command?.fileTree,
            ] as const);
      if (!(entries ?? []).some((entry) => entry.id === id))
        throw refused(
          `${name} ${id} is not a ${kind} entry: it takes no ${"task" in context ? "task" : "paths"}`,
        );
    }
    // `run(args, context)`: the words after the id, and an entry's context.
    await this.ask(
      "commands.register",
      "commands.run",
      context === undefined ? [args] : [args, context as unknown as JsonValue],
      (s) => mine(s) && s.args[0] === id,
      `${name} ${id}`,
    );
    return null;
  }

  /** The commands `repository`'s part registers for `workspace`, by id, each with the title it gives. */
  async listCommands(
    workspace: string,
    repository: string,
  ): Promise<readonly RegisteredCommandWire[]> {
    // A part with nothing approved for its role registers nothing.
    const candidate = this.#extension(repository);
    const part = candidate.manifest.command?.part;
    if (part === undefined || candidate.approved[part] === undefined) return [];
    const { role } = await this.#commandPart(workspace, repository);
    const mine = this.#registered(repository, role, workspace);
    return this.subscriptionsOf("commands.register", mine)
      .map((s) => {
        const [id, title] = s.args;
        return {
          id: String(id),
          ...(typeof title === "string" ? { title } : {}),
        };
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** Tab on the word after `words` of `:{Ex}`: none before it, the ids of its subcommands; else the part's `complete` for the id's arguments typed so far. */
  async completeCommand(
    workspace: string,
    repository: string,
    words: readonly string[],
  ): Promise<{ readonly candidates: readonly string[] }> {
    // A part with nothing approved for its role completes nothing.
    const candidate = this.#extension(repository);
    const part = candidate.manifest.command?.part;
    if (part === undefined || candidate.approved[part] === undefined) {
      return { candidates: [] };
    }
    const { role } = await this.#commandPart(workspace, repository);
    const mine = this.#registered(repository, role, workspace);
    const [id, ...args] = words;
    if (words.length === 0) {
      return {
        candidates: this.subscriptionsOf("commands.register", mine)
          .map((s) => String(s.args[0]))
          .sort(),
      };
    }
    const answer = await this.ask(
      "commands.register",
      "commands.complete",
      [args],
      (s) => mine(s) && s.args[0] === id,
      `${repository} ${String(id)}`,
    );
    return {
      candidates: Array.isArray(answer)
        ? answer.filter((a): a is string => typeof a === "string")
        : [],
    };
  }

  info(name: string): ExtensionInfoWire {
    const extension = this.#byName(name);
    const { manifest } = extension;
    const roles = (["ui", "machine", "toolchain"] as const).filter(
      (role) => manifest.parts[role] !== undefined,
    );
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

  #logOf(repository: string): CallLog {
    let log = this.#logs.get(repository);
    if (log === undefined) {
      log = new CallLog(this.redactions);
      this.#logs.set(repository, log);
    }
    return log;
  }

  #mainPeer(): RpcPeer {
    if (this.#main === undefined || this.#main.closed) {
      throw refused("main is not connected to the UI host");
    }
    return this.#main;
  }

  #time(): string {
    return new Date().toISOString().slice(11, 23);
  }
}

function describe(connection: HostConnection): string {
  return `the ${connection.roles.join("+")} host of ${connection.workspace}`;
}
