/**
 * The members DevHub answers itself: main's passed on to it (`ext/service`),
 * and the UI state kept here (`docs/extensions.md`, "UI services and UI
 * state").
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import { settingsOfExtension } from "../../model/extensions/extensionSettings.js";
import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import type { CommandsBroker } from "./commands.js";
import type { WorkspaceId } from "../../model/ids.js";
import { refused, partOf } from "../../ipc/extensionHost.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  partKey,
  type ActiveEditorWire,
  type MainServiceParams,
  type PaneLineWire,
  type PlacedPart,
} from "../../ipc/extensionBroker.js";
import {
  API_MEMBERS,
  type ApiMemberName,
  isApiMember,
} from "../../model/extensions/apiMembers.js";
import { type Caller, hears } from "../../ipc/extensionAccess.js";
import { read } from "./access.js";
import { authorizePaneLine, terminalRunArgs } from "./programs.js";
import type { SubscriptionView, MemberServices } from "./subscriptions.js";
import type { Redactions } from "../../model/redactions.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import { placedPartOf } from "./placedPart.js";
import type { Broker } from "./broker.js";
import { ofWorkspace } from "./subscriptions.js";

export interface ServicesBroker
  extends MemberServices,
    Pick<CommandsBroker, "workspace" | "files"> {
  main(params: MainServiceParams): Promise<JsonValue>;
  workspaceOf(caller: Caller): WorkspaceId | null;
  readonly authorize: Broker["authorize"];
  reach(
    part: Pick<PlacedPart, "repository" | "workspaceId">,
  ): readonly WorkspaceId[];
  paneLine(words: readonly string[]): Promise<PaneLineWire | null>;
  nameOf(repository: ExtensionKey): string | undefined;
  readonly redactions: Redactions;
}

export class BrokerServices {
  readonly #broker: ServicesBroker;
  readonly #active = new Map<WorkspaceId, ActiveEditorWire | null>();
  /**
   * The Workspaces each subscriber of `ui.onDidChangeActive` was last told have
   * no current window: told once, so the cursor moving in a file beyond its
   * reach is not heard either.
   */
  readonly #toldNone = new WeakMap<SubscriptionView, Set<string>>();
  /** Those told as opened: once each, whatever pages come and go. */
  readonly #opened = new Set<WorkspaceId>();

  constructor(broker: ServicesBroker) {
    this.#broker = broker;
    for (const member of Object.keys(API_MEMBERS).filter(isApiMember))
      if (API_MEMBERS[member].byMain) this.#forward(member);
    broker.serve("workspace.terminal.run", async (caller, args) => {
      const member = "workspace.terminal.run";
      const workspaceId = read.workspace(args[0]);
      return broker.main(
        this.#asked(
          caller,
          member,
          await terminalRunArgs(broker, caller, workspaceId, args),
        ),
      );
    });
    broker.serve("layout.pane", async (caller, args) => {
      const words = read.texts(args[0], "the words of the pane line", "a word");
      await authorizePaneLine(broker, caller, words);
      return broker.main(this.#asked(caller, "layout.pane", args));
    });
    broker.serve("workspace.settings.onDidChange", () => null);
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
      const workspaceId = broker.workspaceOf(caller);
      if (workspaceId === null) return null;
      return this.#mapped(
        caller.role,
        workspaceId,
        caller.extension.repository,
      );
    });
    broker.serve("links.handleFile", (caller) => {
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
    this.#broker.serve(member, (caller, args) =>
      this.#broker.main(this.#asked(caller, member, args)),
    );
  }

  #asked(
    caller: Caller,
    member: ApiMemberName,
    args: readonly JsonValue[],
  ): MainServiceParams {
    return {
      ...placedPartOf(caller),
      reach: this.#broker.reach(placedPartOf(caller)),
      member,
      args,
    };
  }

  #secretReference(caller: Caller, slot: JsonValue | undefined): string {
    const { manifest, repository, secrets } = caller.extension;
    if (typeof slot !== "string") throw refused("a secret slot is a name");
    const declared = manifest.secrets.find((one) => one.slot === slot);
    if (declared === undefined) {
      throw refused(`${manifest.name} declares no secret slot "${slot}"`);
    }
    if (declared.part !== caller.role) {
      throw refused(
        `the secret slot "${slot}" belongs to ${partOf(declared.part, manifest.name)}, not its ${caller.role} part`,
      );
    }
    const ref = secrets[slot];
    if (ref === undefined) {
      throw refused(
        `the secret slot "${slot}" of ${manifest.name} is not mapped: add secrets = { ${slot} = "devhub://<namespace>/<name>" } under [extensions."${repository}"] in ${SETTINGS_FILE_NAME}, and register the value on the シークレット page of DevHub's Settings`,
      );
    }
    return ref;
  }

  async #mapped(
    role: Caller["role"],
    workspaceId: WorkspaceId,
    repository: ExtensionKey,
  ): Promise<JsonValue> {
    const active = this.#active.get(workspaceId);
    if (active === undefined || active === null) return null;
    // Its own settings, by name: another extension's are not its to read.
    const name = this.#broker.nameOf(repository);
    const settings =
      name === undefined ? {} : settingsOfExtension({ name }, active.settings);
    const info = await this.#broker.workspace(workspaceId);
    const [file, folder] = await this.#broker.files.outward(role, workspaceId, [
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

  /** Answers whether a holder took the link. */
  async offerFile(
    workspaceId: WorkspaceId,
    file: string,
    line: number | undefined,
  ): Promise<boolean> {
    const holders = this.#broker.subscriptionsOf("links.handleFile", (s) =>
      hears(s, workspaceId),
    );
    if (holders.length === 0) return false;
    const info = await this.#broker.workspace(workspaceId);
    for (const holder of holders) {
      const [named] = await this.#broker.files.outward(
        holder.role,
        workspaceId,
        [file],
      );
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

  pageAttached(workspaceId: WorkspaceId): void {
    if (this.#opened.has(workspaceId)) return;
    this.#opened.add(workspaceId);
    void this.#broker.workspace(workspaceId).then(
      (info) => {
        this.#broker.publish("workspaces.onDidOpen", [{ ...info }], () => true);
      },
      () => undefined,
    );
  }

  activeChanged(
    workspaceId: WorkspaceId,
    active: ActiveEditorWire | null,
  ): void {
    this.#active.set(workspaceId, active);
    void this.#tellActive(workspaceId);
  }

  pageGone(workspaceId: WorkspaceId): void {
    if (this.#active.get(workspaceId) === undefined) return;
    this.#active.set(workspaceId, null);
    void this.#tellActive(workspaceId);
  }

  async #tellActive(workspaceId: WorkspaceId): Promise<void> {
    const active = this.#active.get(workspaceId);
    const subscribers = this.#broker.subscriptionsOf(
      "ui.onDidChangeActive",
      (s) => hears(s, workspaceId),
    );
    const asked = new Map<string, Promise<JsonValue>>();
    for (const subscriber of subscribers) {
      // An answer is per role and extension: a file is named in the role's
      // place, and the settings are the extension's own.
      const key = partKey(subscriber);
      let mapped = asked.get(key);
      if (mapped === undefined) {
        mapped = this.#mapped(
          subscriber.role,
          workspaceId,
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
      if (this.#active.get(workspaceId) !== active) return;
      const none = this.#toldNone.get(subscriber) ?? new Set();
      this.#toldNone.set(subscriber, none);
      if (value !== null) none.delete(workspaceId);
      else if (none.has(workspaceId)) continue;
      else none.add(workspaceId);
      this.#broker.publish(
        "ui.onDidChangeActive",
        [value],
        (s) => s === subscriber,
      );
    }
  }

  themeChanged(): void {
    this.#broker.publish("ui.onDidChangeTheme", [], () => true);
  }

  agentsChanged(workspaceId: WorkspaceId): void {
    this.#broker.publish("agents.onDidChange", [workspaceId], (s) =>
      this.#broker.reach(s).includes(workspaceId),
    );
  }

  settingsChanged(workspaceId: WorkspaceId, settings: SettingsTree): void {
    this.#broker.publish(
      "workspace.settings.onDidChange",
      [settings],
      ofWorkspace(workspaceId),
    );
  }
}
