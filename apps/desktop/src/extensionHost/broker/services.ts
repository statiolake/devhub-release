/**
 * The members of `@devhub/api` that DevHub answers rather than another part
 * (`docs/editor-extensions.md`, "The broker"). The broker has
 * already checked the capability and the host's grant for each; what is
 * here is where the answer comes from:
 *
 * - **the Editor page**, pushed: its current window (`ui/active`) is kept
 *   per Workspace and answers `ui.active`; each change is told to the
 *   subscriptions of `ui.onDidChangeActive`, mapped by main into the
 *   subscriber's place (`ext/service`, so the toolchain's paths are the
 *   container's);
 * - **main** (`ext/service`): the clipboard, the browser, the Workspace's
 *   terminal, notifications and questions, the theme, other Workspaces,
 *   and secrets, storage, Agents, `devhub:` links. The broker adds the caller's
 *   Workspace and never anything else of its own;
 * - **itself**: the subscriptions (`ui.onDidChangeTheme`,
 *   `workspaces.onDidOpen`), which main's `broker/themeChanged` and a new
 *   Editor page of a Workspace publish.
 *
 * A Workspace's member (`workspace.terminal.run`) names its Workspace first:
 * a part's own is always allowed; any other needs `workspaces`.
 */

import type {
  ActiveEditorWire,
  MainServiceParams,
  WorkspaceInfoWire,
} from "../../ipc/extensionBroker.js";
import {
  RPC_ERRORS,
  RpcError,
  type JsonValue,
} from "../../ipc/extensionHost.js";
import type { ApiMemberName } from "../../ipc/extensionManifest.js";
import type { Caller, Service, SubscriptionView } from "./broker.js";
import type { Redactions } from "../../model/redactions.js";

/** What the services need of the broker. */
export interface ServicesBroker {
  serve(member: ApiMemberName, service: Service): void;
  publish(
    member: ApiMemberName,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
  ): void;
  subscriptionsOf(
    member: ApiMemberName,
    filter: (subscription: SubscriptionView) => boolean,
  ): readonly SubscriptionView[];
  /** Ask main (`ext/service`). */
  main(params: MainServiceParams): Promise<JsonValue>;
  /** The Workspace a caller serves; a `ui` part's is the page that last activated it. */
  workspaceOf(caller: Caller): string | null;
  /** Throws the refusal when `caller` may not use `member`. */
  authorize(caller: Caller, member: ApiMemberName): void;
  /** The Workspaces `caller`'s Agents may be reached in. */
  reach(caller: Caller): readonly string[];
  ask(
    member: ApiMemberName,
    message: string,
    args: readonly JsonValue[],
    filter: (subscription: SubscriptionView) => boolean,
    what: string,
  ): Promise<JsonValue>;
  /** A Workspace's facts, from main. */
  workspace(workspace: string): Promise<WorkspaceInfoWire>;
  /** An enabled extension's manifest name (its settings' prefix), by repository. */
  nameOf(repository: string): string | undefined;
  readonly redactions: Redactions;
}

/** The members main answers, with no more than the caller's Workspace and the arguments. */
const MAIN_MEMBERS = [
  "workspaces.list",
  "workspaces.get",
  "ui.notify",
  "ui.ask",
  "ui.input",
  "ui.pick",
  "ui.theme",
  "clipboard.write",
  "clipboard.read",
  "browser.open",
  "browser.pickElement",
  "workspace.terminal.run",
  "layout.pane",
  "storage.get",
  "storage.set",
  "workspace.storage.get",
  "workspace.storage.set",
  "workspace.settings.get",
  "workspace.settings.set",
  "agents.beside",
  "agents.list",
  "agents.send",
  "links.open",
  "workspace.editor.open",
  "workspace.attachContainer",
  "pages.show",
] as const satisfies readonly ApiMemberName[];

/** Of these, the ones whose first argument is a Workspace's id. */
const WORKSPACE_MEMBERS: ReadonlySet<string> = new Set([
  "workspace.terminal.run",
  "workspace.storage.get",
  "workspace.storage.set",
  "workspace.settings.get",
  "workspace.settings.set",
  "workspace.editor.open",
  "workspace.attachContainer",
  "pages.show",
]);

function refused(message: string): RpcError {
  return new RpcError({ code: RPC_ERRORS.refused, message });
}

/**
 * The Workspace a Workspace's member names first: a part's own is always
 * allowed; any other needs `workspaces`.
 */
export function workspaceIn(
  broker: Pick<ServicesBroker, "authorize">,
  caller: Caller,
  member: ApiMemberName,
  args: readonly JsonValue[],
): string {
  const id = args[0];
  if (typeof id !== "string") {
    throw refused(`${member} names its Workspace first`);
  }
  if (caller.role !== "ui" && id === caller.workspace) return id;
  broker.authorize(caller, "workspaces.get");
  return id;
}

export class BrokerServices {
  readonly #broker: ServicesBroker;
  /** Each Workspace's Editor page's current window, as it last said. */
  readonly #active = new Map<string, ActiveEditorWire | null>();
  /** Workspaces whose Editor page has been seen: told once as opened. */
  readonly #opened = new Set<string>();

  constructor(broker: ServicesBroker) {
    this.#broker = broker;
    for (const member of MAIN_MEMBERS) this.#forward(member);
    broker.serve("workspace.settings.onDidChange", (caller, args) => {
      workspaceIn(broker, caller, "workspace.settings.onDidChange", args);
      return null;
    });
    broker.serve("secrets.get", async (caller, args) => {
      const name = this.#secretReference(caller, args[0]);
      const value = await broker.main(
        this.#asked(caller, "secrets.get", [name]),
      );
      // Handed out: never in a line from now on.
      if (typeof value === "string") broker.redactions.add(value);
      return value;
    });
    broker.serve("secrets.set", (caller, args) => {
      const name = this.#secretReference(caller, args[0]);
      const value = args[1];
      if (typeof value === "string") broker.redactions.add(value);
      return broker.main(
        this.#asked(caller, "secrets.set", [name, value ?? null]),
      );
    });
    broker.serve("ui.active", async (caller) => {
      const workspace = broker.workspaceOf(caller);
      if (workspace === null) return null;
      return this.#mapped(caller.role, workspace, caller.extension.repository);
    });
    broker.serve("links.handleFile", (caller, _args, subscription) => {
      // Machine paths: a toolchain part is not asked.
      if (caller.role === "toolchain") {
        throw refused(
          "links.handleFile takes machine paths: register it in a ui or machine part",
        );
      }
      const holder = broker.subscriptionsOf(
        "links.handleFile",
        (s) => s.repository !== caller.extension.repository,
      )[0];
      if (holder !== undefined && subscription !== undefined) {
        throw refused(
          `${holder.repository} already handles file links: only one extension may`,
        );
      }
      return null;
    });
    broker.serve("ui.onDidChangeActive", () => null);
    broker.serve("ui.onDidChangeTheme", () => null);
    broker.serve("workspaces.onDidOpen", () => null);
  }

  #forward(member: ApiMemberName): void {
    this.#broker.serve(member, (caller, args) => {
      this.#scope(caller, member, args);
      return this.#broker.main(this.#asked(caller, member, args));
    });
  }

  #asked(
    caller: Caller,
    member: ApiMemberName,
    args: readonly JsonValue[],
  ): MainServiceParams {
    return {
      repository: caller.extension.repository,
      role: caller.role,
      workspace: this.#broker.workspaceOf(caller),
      reach: this.#broker.reach(caller),
      member,
      args,
    };
  }

  /**
   * The secret reference of a slot (`devhub://…` or `op://…`): declared in
   * the manifest for this part and mapped in settings. Anything else is
   * refused saying what to write.
   */
  #secretReference(caller: Caller, slot: JsonValue | undefined): string {
    const { manifest, repository, secrets } = caller.extension;
    if (typeof slot !== "string") throw refused("a secret slot is a name");
    const declared = manifest.secrets.find((one) => one.slot === slot);
    if (declared === undefined) {
      throw refused(`${manifest.name} declares no secret slot "${slot}"`);
    }
    if (declared.part !== caller.role) {
      throw refused(
        `the secret slot "${slot}" belongs to the ${declared.part} part of ${manifest.name}, not its ${caller.role} part`,
      );
    }
    const ref = secrets[slot];
    if (ref === undefined) {
      throw refused(
        `the secret slot "${slot}" of ${manifest.name} is not mapped: add secrets = { ${slot} = "devhub://<namespace>/<name>" } under [extensions."${repository}"] in settings.toml, and put the value in with \`devhub --tell secrets set devhub://<namespace>/<name>\``,
      );
    }
    return ref;
  }

  #scope(
    caller: Caller,
    member: ApiMemberName,
    args: readonly JsonValue[],
  ): void {
    if (WORKSPACE_MEMBERS.has(member))
      workspaceIn(this.#broker, caller, member, args);
  }

  /** `ui.active` for `role`: main maps the page's answer into that part's place. */
  async #mapped(
    role: Caller["role"],
    workspace: string,
    repository: string,
  ): Promise<JsonValue> {
    const active = this.#active.get(workspace);
    if (active === undefined || active === null) return null;
    // Its own settings, by name: another extension's are not its to read.
    const prefix = `${this.#broker.nameOf(repository) ?? ""}.`;
    const settings = Object.fromEntries(
      Object.entries(active.settings).flatMap(([key, value]) =>
        key.startsWith(prefix) ? [[key.slice(prefix.length), value]] : [],
      ),
    );
    return this.#broker.main({
      repository,
      role,
      workspace,
      reach: [],
      member: "ui.active",
      args: [{ ...active, settings } as unknown as JsonValue],
    });
  }

  /**
   * A file link followed in `workspace`'s pages: offered to the
   * extension that holds `links.handleFile`, which takes it or passes it on
   * (`false`); the holder's own failure is the error.
   */
  async offerFile(
    workspace: string,
    file: string,
    line: number | undefined,
  ): Promise<boolean> {
    const holders = this.#broker.subscriptionsOf(
      "links.handleFile",
      (s) => s.workspace === workspace || s.workspace === null,
    );
    if (holders.length === 0) return false;
    const info = await this.#broker.workspace(workspace);
    for (const holder of holders) {
      const taken = await this.#broker.ask(
        "links.handleFile",
        "links.file",
        line === undefined
          ? [info as unknown as JsonValue, file]
          : [info as unknown as JsonValue, file, line],
        (s) => s.id === holder.id && s.repository === holder.repository,
        `the file link handler of ${holder.repository}`,
      );
      if (taken === true) return true;
    }
    return false;
  }

  /** An Editor page came: it is a Workspace opened, once. */
  pageAttached(workspace: string): void {
    if (this.#opened.has(workspace)) return;
    this.#opened.add(workspace);
    void this.#broker.workspace(workspace).then(
      (info) => {
        this.#broker.publish(
          "workspaces.onDidOpen",
          [info as unknown as JsonValue],
          () => true,
        );
      },
      () => undefined,
    );
  }

  /** The Editor page's current window changed (`ui/active`). */
  activeChanged(workspace: string, active: ActiveEditorWire | null): void {
    this.#active.set(workspace, active);
    void this.#tellActive(workspace);
  }

  /** The Editor page's port closed: no current window there. */
  pageGone(workspace: string): void {
    if (this.#active.get(workspace) === undefined) return;
    this.#active.set(workspace, null);
    void this.#tellActive(workspace);
  }

  async #tellActive(workspace: string): Promise<void> {
    const subscribers = this.#broker.subscriptionsOf(
      "ui.onDidChangeActive",
      (s) => s.workspace === workspace || s.workspace === null,
    );
    const asked = new Map<string, Promise<JsonValue>>();
    for (const subscriber of subscribers) {
      // A mapping is per role and extension: main maps by the Workspace's
      // toolchain, and a `ui` part is told of every Workspace.
      const key = `${subscriber.repository}\u0000${subscriber.role}`;
      let mapped = asked.get(key);
      if (mapped === undefined) {
        mapped = this.#mapped(
          subscriber.role,
          workspace,
          subscriber.repository,
        );
        asked.set(key, mapped);
      }
      let value: JsonValue;
      try {
        value = await mapped;
      } catch {
        // A Workspace main no longer knows: nothing to tell.
        continue;
      }
      this.#broker.publish(
        "ui.onDidChangeActive",
        [value],
        (s) => s.id === subscriber.id && s.repository === subscriber.repository,
      );
    }
  }

  /** main: the theme changed. */
  themeChanged(): void {
    this.#broker.publish("ui.onDidChangeTheme", [], () => true);
  }

  /** main: a Workspace's settings changed. */
  settingsChanged(
    workspace: string,
    settings: { readonly [key: string]: JsonValue },
  ): void {
    this.#broker.publish(
      "workspace.settings.onDidChange",
      [settings],
      (subscription) => subscription.args[0] === workspace,
    );
  }
}
