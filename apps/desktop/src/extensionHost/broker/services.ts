/**
 * The members of `@devhub/api` that DevHub answers rather than another part
 * (`docs/extensions.md`, "The broker"). The broker has
 * already checked the capability and the host's grant for each; what is
 * here is where the answer comes from:
 *
 * - **the Editor page**, pushed: its current window (`ui/active`) is kept
 *   per Workspace and answers `ui.active`; each change is told to the
 *   subscriptions of `ui.onDidChangeActive`. Its file is named in the
 *   asking part's place (`PartFiles`), and a window on one beyond the
 *   part's reach is no window to it;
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

import type { WorkspaceInfo } from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type {
  ActiveEditorWire,
  MainServiceParams,
  PaneLineWire,
} from "../../ipc/extensionBroker.js";
import {
  API_MEMBERS,
  type ApiMemberName,
  isApiMember,
} from "../../model/extensions/apiMembers.js";
import { read, refused, type Caller, type Service } from "./access.js";
import { authorizePaneLine, terminalRunArgs } from "./programs.js";
import type { PartFiles } from "./partFiles.js";
import type { SubscriptionView, Subscriptions } from "./subscriptions.js";
import type { Redactions } from "../../model/redactions.js";

/** What the services need of the broker. */
export interface ServicesBroker
  extends Pick<Subscriptions, "ask" | "publish" | "subscriptionsOf"> {
  serve(member: ApiMemberName, service: Service): void;
  /** Ask main (`ext/service`). */
  main(params: MainServiceParams): Promise<JsonValue>;
  /** The Workspace a caller serves; a `ui` part's is the page that last activated it. */
  workspaceOf(caller: Caller): string | null;
  /** Throws the refusal when `caller` may not use `member`. */
  authorize(caller: Caller, member: ApiMemberName): void;
  /** The Workspaces a part's Agents may be reached in. */
  reach(part: {
    readonly workspace: string | null;
    readonly extension: { readonly repository: string };
  }): readonly string[];
  /** A Workspace's facts, from main. */
  workspace(workspace: string): Promise<WorkspaceInfo>;
  /** What a `pane` line would do, from main, which reads it. */
  paneLine(words: readonly string[]): Promise<PaneLineWire | null>;
  /** An enabled extension's manifest name (its settings' prefix), by repository. */
  nameOf(repository: string): string | undefined;
  readonly redactions: Redactions;
  readonly files: PartFiles;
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
  /**
   * The Workspaces each subscriber of `ui.onDidChangeActive` was last told
   * have no current window: told once, so the cursor moving in a file beyond
   * its reach is not heard either.
   */
  readonly #toldNone = new WeakMap<SubscriptionView, Set<string>>();
  /** Workspaces whose Editor page has been seen: told once as opened. */
  readonly #opened = new Set<string>();

  constructor(broker: ServicesBroker) {
    this.#broker = broker;
    for (const member of Object.keys(API_MEMBERS).filter(isApiMember))
      if (API_MEMBERS[member].byMain) this.#forward(member);
    // What starts a program: where it may (`programs.ts`).
    broker.serve("workspace.terminal.run", async (caller, args) => {
      const member = "workspace.terminal.run";
      const workspace = workspaceIn(broker, caller, member, args);
      return broker.main(
        this.#asked(
          caller,
          member,
          await terminalRunArgs(broker, caller, workspace, args),
        ),
      );
    });
    broker.serve("layout.pane", async (caller, args) => {
      const words = read.texts(args[0], "the words of the pane line", "a word");
      await authorizePaneLine(broker, caller, words);
      return broker.main(this.#asked(caller, "layout.pane", args));
    });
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
    // One extension runs that holds `links` (`extensionConflict`).
    broker.serve("links.handleFile", (caller) => {
      // Machine paths: a toolchain part is not asked.
      if (caller.role === "toolchain") {
        throw refused(
          "links.handleFile takes machine paths: register it in a ui or machine part",
        );
      }
      return null;
    });
    broker.serve("ui.onDidChangeActive", () => null);
    broker.serve("ui.onDidChangeTheme", () => null);
    broker.serve("agents.onDidChange", () => null);
    broker.serve("workspaces.onDidOpen", () => null);
  }

  #forward(member: ApiMemberName): void {
    this.#broker.serve(member, (caller, args) => {
      if (API_MEMBERS[member].takes[0] === "workspace")
        workspaceIn(this.#broker, caller, member, args);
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
        `the secret slot "${slot}" of ${manifest.name} is not mapped: add secrets = { ${slot} = "devhub://<namespace>/<name>" } under [extensions."${repository}"] in settings.toml, and register the value on the シークレット page of DevHub's Settings`,
      );
    }
    return ref;
  }

  /** `ui.active` for `role`: the page's answer, in that part's place; `null` for a file beyond its reach. */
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
    const info = await this.#broker.workspace(workspace);
    const [file, folder] = await this.#broker.files.outward(role, workspace, [
      active.file,
      info.folder,
    ]);
    if (file === null || file === undefined) return null;
    return {
      ...active,
      settings,
      workspace: { ...info, folder: folder ?? info.folder },
      file,
    } as unknown as JsonValue;
  }

  /**
   * A file link followed in `workspace`'s pages: offered to the
   * extension that holds `links.handleFile`, which takes it or passes it on
   * (`false`); the holder's own failure is the error. A file beyond its
   * reach is not offered.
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
      const [named] = await this.#broker.files.outward(holder.role, workspace, [
        file,
      ]);
      if (named === null || named === undefined) continue;
      const taken = await this.#broker.ask(
        "links.handleFile",
        "links.file",
        line === undefined ? [{ ...info }, named] : [{ ...info }, named, line],
        (s) => s === holder,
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
        this.#broker.publish("workspaces.onDidOpen", [{ ...info }], () => true);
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
    const active = this.#active.get(workspace);
    const subscribers = this.#broker.subscriptionsOf(
      "ui.onDidChangeActive",
      (s) => s.workspace === workspace || s.workspace === null,
    );
    const asked = new Map<string, Promise<JsonValue>>();
    for (const subscriber of subscribers) {
      // An answer is per role and extension: a file is named in the role's
      // place, and the settings are the extension's own.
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
      // Changed again meanwhile: that change tells it.
      if (this.#active.get(workspace) !== active) return;
      const none = this.#toldNone.get(subscriber) ?? new Set();
      this.#toldNone.set(subscriber, none);
      if (value !== null) none.delete(workspace);
      else if (none.has(workspace)) continue;
      else none.add(workspace);
      this.#broker.publish(
        "ui.onDidChangeActive",
        [value],
        (s) => s === subscriber,
      );
    }
  }

  /** main: the theme changed. */
  themeChanged(): void {
    this.#broker.publish("ui.onDidChangeTheme", [], () => true);
  }

  /** main: a Workspace's Agents changed: told to the parts that may list them. */
  agentsChanged(workspace: string): void {
    this.#broker.publish("agents.onDidChange", [workspace], (s) =>
      this.#broker
        .reach({
          workspace: s.workspace,
          extension: { repository: s.repository },
        })
        .includes(workspace),
    );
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
