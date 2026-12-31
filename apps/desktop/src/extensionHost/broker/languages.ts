import type { ExtensionKey } from "../../model/extensionKey.js";
import { isOneOf } from "../../model/oneOf.js";
import type { WorkspaceId } from "../../model/ids.js";
import { stringsIn } from "../../model/record.js";
import { isJsonObject, type JsonObject } from "../../model/jsonValue.js";
import type {
  PartRole,
  ServerLaunch,
  ServerLaunchOverride,
} from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  LSP_UNHOOKED,
  type BrokerExtension,
  type LspPartHooks,
  type LspPartMessage,
  type PartServer,
  PART_CALL_TIMEOUT_MS,
  type HookWay,
} from "../../ipc/extensionBroker.js";
import {
  isOpen,
  type LspServerStatus,
  type RpcError,
  type RpcPeer,
  refused,
  partOf,
} from "../../ipc/extensionHost.js";
import { declaresServer, PART_ROLES } from "../../model/extensions/manifest.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import type { SubscriptionView, MemberServices } from "./subscriptions.js";
import type { PlacedPart } from "../../ipc/extensionBroker.js";
import { placedPartKey, placedPartOf } from "./placedPart.js";

const HOOK_MEMBERS = [
  "languages.onNotification",
  "languages.onRequest",
  "languages.middleware",
  "languages.resolveLaunch",
] as const satisfies readonly ApiMemberName[];

export interface LanguagesBroker extends MemberServices {
  /** By the role it serves, whatever parts it runs. */
  hostServing(role: PartRole, workspaceId: WorkspaceId): RpcPeer | undefined;
  hostOf(part: PlacedPart): RpcPeer | undefined;
  extension(repository: ExtensionKey): BrokerExtension | undefined;
  ensure(part: PlacedPart): Promise<unknown>;
}

function launchOf(answer: JsonValue, server: string): ServerLaunchOverride {
  const bad = (why: string): RpcError =>
    refused(`the launch of ${server} a part resolved ${why}`);
  if (!isJsonObject(answer)) throw bad("is not an object");
  const record = answer;
  const out: {
    -readonly [K in keyof ServerLaunchOverride]: ServerLaunchOverride[K];
  } = {};
  const command = record["command"];
  if (command !== undefined) {
    if (
      !Array.isArray(command) ||
      command.length === 0 ||
      !command.every((one) => typeof one === "string" && one !== "")
    )
      throw bad("has a command that is not a list of words");
    out.command = command as string[];
  }
  const env = record["env"];
  if (env !== undefined) {
    if (
      !isJsonObject(env) ||
      !Object.values(env).every((one) => typeof one === "string")
    )
      throw bad("has an env that is not names to text");
    out.env = env as Record<string, string>;
  }
  return out;
}

const TONES = Object.keys({
  info: true,
  warning: true,
  error: true,
} satisfies Record<
  LspServerStatus["tone"],
  true
>) as readonly LspServerStatus["tone"][];

function statusOf(value: JsonValue | undefined): LspServerStatus | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value))
    throw refused("a status is an object, or nothing to clear it");
  const { text, tone, detail, serving } = value as JsonObject;
  if (typeof text !== "string" || text.trim() === "")
    throw refused("a status has a text");
  if (tone !== undefined && !isOneOf(TONES, tone))
    throw refused(`a status's tone is one of ${TONES.join(", ")}`);
  if (detail !== undefined && typeof detail !== "string")
    throw refused("a status's detail is text");
  if (serving !== undefined && typeof serving !== "boolean")
    throw refused("a status's serving is true or false");
  return {
    text,
    tone: tone ?? "info",
    ...(detail === undefined ? {} : { detail }),
    serving: serving ?? true,
  };
}

function ignoredOf(value: JsonValue | undefined): { [method: string]: string } {
  if (!isJsonObject(value))
    throw refused("ignoreNotifications takes an object of methods to reasons");
  const out: { [method: string]: string } = {};
  for (const [method, why] of Object.entries(value)) {
    if (method === "") throw refused("ignoreNotifications names each method");
    if (typeof why !== "string" || why.trim() === "")
      throw refused(`ignoreNotifications gives no reason for ${method}`);
    out[method] = why;
  }
  return out;
}

type ServerOwner = PlacedPart & PartServer;

function hookedMethods(one: SubscriptionView, hook: string): string[] {
  return stringsIn(one.args[2]).includes(hook) ? stringsIn(one.args[1]) : [];
}

function isHookOf(owner: ServerOwner, one: SubscriptionView): boolean {
  return (
    placedPartKey(one) === placedPartKey(owner) && one.args[0] === owner.server
  );
}

function ownerOf(
  { extension: { repository }, role, workspaceId: workspace }: Caller,
  server: string,
): ServerOwner {
  return { repository, role, workspaceId: workspace, server };
}

function serverKey(owner: ServerOwner): string {
  return placedPartKey(owner, owner.server);
}

export class BrokerLanguages {
  readonly #broker: LanguagesBroker;
  #ui: RpcPeer | undefined;
  /** What each part says of its servers (`languages.setStatus`), by `serverKey`. */
  readonly #statuses = new Map<
    string,
    { readonly owner: ServerOwner; readonly status: LspServerStatus }
  >();
  /** The notifications each part does not hear (`languages.ignoreNotifications`), by `serverKey`. */
  readonly #ignored = new Map<
    string,
    {
      readonly owner: ServerOwner;
      readonly ignored: LspPartHooks["ignored"];
    }
  >();

  constructor(broker: LanguagesBroker) {
    this.#broker = broker;
    broker.serve("languages.sendRequest", async (caller, args) => {
      const [server, method, params] = args;
      const host = this.#host(caller, server);
      return host.request(
        "lsp/part/request",
        this.#message(caller, server, method, params),
        PART_CALL_TIMEOUT_MS,
      );
    });
    broker.serve("languages.sendNotification", (caller, args) => {
      const [server, method, params] = args;
      this.#host(caller, server).notify(
        "lsp/part/notify",
        this.#message(caller, server, method, params),
      );
      return null;
    });
    broker.serve("languages.setStatus", (caller, args) => {
      const [server, status] = args;
      this.#host(caller, server);
      const checked = statusOf(status);
      this.#said(
        this.#statuses,
        ownerOf(caller, server as string),
        checked === null ? undefined : { status: checked },
      );
      return null;
    });
    broker.serve("languages.ignoreNotifications", (caller, args) => {
      const [server, methods] = args;
      this.#host(caller, server);
      const ignored = ignoredOf(methods);
      this.#said(
        this.#ignored,
        ownerOf(caller, server as string),
        Object.keys(ignored).length === 0 ? undefined : { ignored },
      );
      return null;
    });
    for (const member of HOOK_MEMBERS) {
      broker.serve(member, (caller, args) => {
        const server = args[0];
        this.#host(caller, server);
        if (
          typeof args[1] !== "string" &&
          member !== "languages.middleware" &&
          member !== "languages.resolveLaunch"
        )
          throw refused(`${member} takes a method name`);
        if (member === "languages.resolveLaunch" && caller.role === "ui")
          throw refused(
            "a ui part's server serves every Workspace, so its launch is DevHub's: resolveLaunch is a machine or toolchain part's",
          );
        if (member === "languages.middleware") {
          const lifecycle = stringsIn(args[1]).filter((one) =>
            LSP_UNHOOKED.has(one),
          );
          if (lifecycle.length > 0)
            throw refused(
              `${lifecycle.join(", ")} take no middleware: they are the lifecycle's`,
            );
        }
        this.#push({
          ...placedPartOf(caller),
          server: server as string,
        });
        return null;
      });
    }
  }

  attachHost(
    rpc: RpcPeer,
    workspaceId: WorkspaceId,
    started: (repository: ExtensionKey, role: PartRole) => boolean,
  ): void {
    this.#listen(rpc, workspaceId, (repository, role) =>
      role === "ui" ? false : started(repository, role),
    );
  }

  /**
   * The Workspace of a subscription to its servers is `null`, as a `ui` part's
   * is.
   */
  attachUi(rpc: RpcPeer): void {
    this.#ui = rpc;
    rpc.onClose(() => {
      if (this.#ui === rpc) this.#ui = undefined;
    });
    this.#listen(rpc, null, (_repository, role) => role === "ui");
  }

  #listen(
    rpc: RpcPeer,
    workspaceId: WorkspaceId | null,
    started: (repository: ExtensionKey, role: PartRole) => boolean,
  ): void {
    const roleOf = (message: PartServer): PartRole => {
      const role = this.#declaring(message.repository, message.server);
      if (role === undefined || !started(message.repository, role))
        throw refused(
          `the host spoke for ${message.server} of ${message.repository}, which no part it runs declares`,
        );
      return role;
    };
    const ours =
      (message: PartServer, role: PartRole) =>
      (subscription: SubscriptionView): boolean =>
        isHookOf(
          {
            repository: message.repository,
            role,
            workspaceId,
            server: message.server,
          },
          subscription,
        );
    const hears = (
      message: PartServer & { readonly method: string },
      role: PartRole,
    ) => {
      const its = ours(message, role);
      return (one: SubscriptionView): boolean =>
        its(one) && one.args[1] === message.method;
    };
    rpc.on("lsp/part/notification", (message) => {
      let role: PartRole;
      try {
        role = roleOf(message);
      } catch {
        return;
      }
      this.#broker.publish(
        "languages.onNotification",
        [message.params],
        hears(message, role),
      );
    });
    rpc.handle("lsp/part/asked", (message) => {
      const role = roleOf(message);
      return this.#broker.ask(
        "languages.onRequest",
        "languages.serverRequest",
        [message.params],
        hears(message, role),
        `${message.method} of ${message.server}`,
      );
    });
    rpc.handle("lsp/part/hook", async (message) => {
      const role = roleOf(message);
      const hooks = this.#broker.subscriptionsOf(
        "languages.middleware",
        (one) =>
          ours(message, role)(one) &&
          hookedMethods(one, message.hook).includes(message.method),
      );
      let value = message.params;
      for (const hook of hooks) {
        value = await this.#broker.ask(
          "languages.middleware",
          message.hook === "send" ? "languages.send" : "languages.receive",
          [message.method, value],
          (one) => one === hook,
          `the ${message.hook} hook of ${message.method}`,
        );
      }
      return value;
    });
    rpc.handle("lsp/part/launch", async (asked) => {
      // Not yet started, unlike the other messages: it is started here.
      const role = this.#declaring(asked.repository, asked.server);
      if (role === undefined || (role === "ui") !== (workspaceId === null))
        throw refused(
          `the host asked the launch of ${asked.server} of ${asked.repository}, which no part it serves declares`,
        );
      // Its server serves every Workspace: its launch is DevHub's.
      if (workspaceId === null) return null;
      await this.#broker.ensure({
        repository: asked.repository,
        role,
        workspaceId,
      });
      const hooks = this.#broker.subscriptionsOf(
        "languages.resolveLaunch",
        ours(asked, role),
      );
      let launch: ServerLaunch = asked.launch;
      let changed = false;
      for (const hook of hooks) {
        const answer = await this.#broker.ask(
          "languages.resolveLaunch",
          "languages.launch",
          [launch as unknown as JsonValue],
          (one) => one === hook,
          `the launch of ${asked.server}`,
        );
        if (answer === null || answer === undefined) continue;
        launch = { ...launch, ...launchOf(answer, asked.server) };
        changed = true;
      }
      return changed ? { command: launch.command, env: launch.env } : null;
    });
  }

  changed(subscription: SubscriptionView & { member: string }): void {
    if (
      !isOneOf(HOOK_MEMBERS, subscription.member) ||
      typeof subscription.args[0] !== "string"
    )
      return;
    const { repository, role, workspaceId: workspace } = subscription;
    this.#push({
      repository,
      role,
      workspaceId: workspace,
      server: subscription.args[0],
    });
  }

  ended(ended: PlacedPart): void {
    const part = placedPartKey(ended);
    for (const held of [this.#statuses, this.#ignored])
      for (const [key, { owner }] of held) {
        if (placedPartKey(owner) !== part) continue;
        held.delete(key);
        this.#push(owner);
      }
  }

  #said<Said extends object>(
    kept: Map<string, Said & { readonly owner: ServerOwner }>,
    owner: ServerOwner,
    said: Said | undefined,
  ): void {
    if (said === undefined) kept.delete(serverKey(owner));
    else kept.set(serverKey(owner), { ...said, owner });
    this.#push(owner);
  }

  #push(owner: ServerOwner): void {
    const { repository, role, workspaceId: workspace, server } = owner;
    // A part that ended takes its hooks with it, told to the host it ran on.
    const host =
      workspace === null ? this.#ui : this.#broker.hostServing(role, workspace);
    if (!isOpen(host)) return;
    const of = (member: ApiMemberName): readonly SubscriptionView[] =>
      this.#broker.subscriptionsOf(member, (one) => isHookOf(owner, one));
    const methods = (member: ApiMemberName, hook?: HookWay): string[] => [
      ...new Set(
        of(member).flatMap((one) =>
          hook === undefined
            ? stringsIn([one.args[1] ?? null])
            : hookedMethods(one, hook),
        ),
      ),
    ];
    host.notify("lsp/part/hooks", {
      repository,
      server,
      notifications: methods("languages.onNotification"),
      requests: methods("languages.onRequest"),
      send: methods("languages.middleware", "send"),
      receive: methods("languages.middleware", "receive"),
      status: this.#statuses.get(serverKey(owner))?.status ?? null,
      ignored: this.#ignored.get(serverKey(owner))?.ignored ?? {},
    });
  }

  #declaring(repository: ExtensionKey, server: string): PartRole | undefined {
    const manifest = this.#broker.extension(repository)?.manifest;
    if (manifest === undefined) return undefined;
    return PART_ROLES.find((role) =>
      declaresServer(manifest.parts[role], server),
    );
  }

  #host(caller: Caller, server: JsonValue | undefined): RpcPeer {
    if (typeof server !== "string")
      throw refused("a server is named by its id");
    const part = caller.extension.manifest.parts[caller.role];
    const who = partOf(caller.role, caller.extension.manifest.name);
    if (!declaresServer(part, server))
      throw refused(`${server} is not a server ${who} declares`);
    if (caller.workspaceId === null) {
      const ui = this.#ui;
      if (!isOpen(ui))
        throw refused(`the UI host's language servers are not reachable`);
      return ui;
    }
    const host = this.#broker.hostOf(placedPartOf(caller));
    if (!isOpen(host)) throw refused(`the host of ${who} is not connected`);
    return host;
  }

  #message(
    caller: Caller,
    server: JsonValue | undefined,
    method: JsonValue | undefined,
    params: JsonValue | undefined,
  ): LspPartMessage {
    if (typeof method !== "string")
      throw refused("a method is named by a string");
    return {
      repository: caller.extension.repository,
      server: server as string,
      method,
      params: params ?? null,
    };
  }
}
