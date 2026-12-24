/**
 * An extension's settings as its parts are given them (`ctx.settings`): the
 * trees and the run-time layer main told, what each part was last given of
 * them, and `settings.set`, which sets one for this run.
 */

import { isJsonObject } from "../../model/jsonValue.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  type BrokerExtension,
  PART_CALL_TIMEOUT_MS,
} from "../../ipc/extensionBroker.js";
import type { RpcPeer } from "../../ipc/extensionHost.js";
import {
  extensionPartSettings,
  extensionSettingKey,
  type PartSettingsWire,
} from "../../model/extensions/extensionSettings.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import {
  type LayerValues,
  type SettingValue,
  settingRefusal,
} from "../../model/settingLayers.js";
import { refused, type Caller } from "../../ipc/extensionAccess.js";
import type { Service } from "./access.js";
import type { Subscriptions } from "./subscriptions.js";

/** `#trees`' key for the person's tree (no Workspace id is empty). */
const PERSON_TREE = "";

/** One part in one place. */
interface GivenTo {
  readonly repository: string;
  readonly role: PartRole;
  /** `null` for a `ui` part. */
  readonly workspace: string | null;
}

function keyOf({ repository, role, workspace }: GivenTo): string {
  return JSON.stringify([repository, role, workspace]);
}

/** What the settings need of the broker. */
export interface SettingsBroker extends Pick<Subscriptions, "publish"> {
  serve(member: ApiMemberName, service: Service): void;
  main(): RpcPeer;
  extension(repository: string): BrokerExtension | undefined;
  /** The Workspace a caller serves; a `ui` part's is the page that last activated it. */
  workspaceOf(caller: Caller): string | null;
  /** The parts there are. */
  running(): Iterable<GivenTo>;
  setBufferSetting(
    caller: Caller,
    workspace: string,
    file: string,
    key: string,
    value: boolean | number | string | null,
  ): Promise<void>;
  /** A Workspace's tree is another one than before. */
  treeChanged(
    workspace: string,
    settings: { readonly [key: string]: JsonValue },
  ): void;
}

export class BrokerSettings {
  readonly #ports: SettingsBroker;
  /**
   * The settings trees main told (`broker/workspaceSettings`, by Workspace;
   * `broker/personSettings` at `PERSON_TREE`): what a part's settings are
   * read from.
   */
  readonly #trees = new Map<string, { readonly [key: string]: JsonValue }>();
  /** The settings' run-time layer main told (`broker/runSettings`): over the trees. */
  #run: LayerValues = { global: {}, languages: {} };
  /** What each part was last given of its settings, as JSON (`keyOf`). */
  readonly #given = new Map<string, string>();

  constructor(ports: SettingsBroker) {
    this.#ports = ports;
    ports.serve("settings.onDidChange", () => null);
    // `settings.set`: a part's own setting for this run, the value
    // `:setglobal` or `:setlanguage` would set (main's one run-time layer),
    // or with `file` the value `:setbuffer` would set in that file's
    // buffer, in the Editor page `ui.active` reads (the part's Workspace).
    ports.serve("settings.set", async (caller, args) => {
      const [name, given, options] = args;
      const { manifest } = caller.extension;
      if (typeof name !== "string" || !Object.hasOwn(manifest.settings, name))
        throw refused(
          `${JSON.stringify(name)} is not a setting of ${manifest.name}: its manifest declares ${Object.keys(manifest.settings).join(", ") || "none"}`,
        );
      const at = isJsonObject(options)
        ? (options as { readonly [key: string]: JsonValue })
        : {};
      const { languageId, file } = at;
      if (languageId !== undefined && typeof languageId !== "string")
        throw refused("languageId is a language's id");
      const key = extensionSettingKey(manifest, name);
      const why = settingRefusal(
        key,
        manifest.settings[name],
        given ?? undefined,
        file !== undefined
          ? "buffer"
          : languageId !== undefined
            ? "language"
            : "global",
        languageId,
      );
      if (why !== undefined) throw refused(why);
      // Of the type the manifest declares, which is one of these; `null` drops it.
      const value = (given ?? null) as SettingValue | null;
      if (file !== undefined) {
        if (typeof file !== "string") throw refused("file is a file's path");
        if (languageId !== undefined)
          throw refused(
            "a setting is set at a language or at a file, not both",
          );
        const workspace = ports.workspaceOf(caller);
        if (workspace === null)
          throw refused(
            "no Workspace's Editor has activated this part, so it has no file's buffer to set",
          );
        await ports.setBufferSetting(caller, workspace, file, key, value);
        return null;
      }
      await ports.main().request(
        "broker/setSetting",
        {
          key,
          value,
          language: languageId ?? null,
        },
        PART_CALL_TIMEOUT_MS,
      );
      return null;
    });
  }

  /** Main told a Workspace's tree. */
  workspaceTree(
    workspace: string,
    settings: { readonly [key: string]: JsonValue },
  ): void {
    const before = this.#trees.get(workspace);
    this.#trees.set(workspace, settings);
    // Main tells a tree each time one is read (`#treeFor`); a part hears
    // only a change, and the first tree told changes nothing it was given.
    if (
      before !== undefined &&
      JSON.stringify(before) !== JSON.stringify(settings)
    )
      this.#ports.treeChanged(workspace, settings);
    this.mayHaveChanged();
  }

  /** Main told the person's tree. */
  personTree(settings: { readonly [key: string]: JsonValue }): void {
    this.#trees.set(PERSON_TREE, settings);
    this.mayHaveChanged();
  }

  /** Main told the run-time layer. */
  runLayer(run: LayerValues): void {
    this.#run = run;
    this.mayHaveChanged();
  }

  /**
   * An extension's settings for a part of it (`extensionPartSettings`): from
   * its Workspace's tree, or the person's for a `ui` part, which serves
   * every Workspace, under the run-time layer (`broker/runSettings`);
   * remembered as what that part was given. The tree is
   * asked of main at every start, so a part never starts on a tree that was
   * not told (yet, or since a notification was lost).
   */
  async give(
    extension: BrokerExtension,
    role: PartRole,
    workspace: string | null,
  ): Promise<PartSettingsWire> {
    const key = workspace ?? PERSON_TREE;
    const held = this.#trees.get(key);
    const tree = await this.#ports
      .main()
      .request("broker/settingsTree", { workspace }, PART_CALL_TIMEOUT_MS);
    // One told meanwhile is newer than the answer.
    if (this.#trees.get(key) === held) this.#trees.set(key, tree);
    return this.#now(extension, role, workspace);
  }

  /** `give` from the trees the broker has, remembered as given. */
  #now(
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
      keyOf({ repository: extension.repository, role, workspace }),
      JSON.stringify(settings),
    );
    return settings;
  }

  /**
   * Each part that was given its settings and would be given other ones
   * now (a tree or a manifest changed) is told them
   * (`settings.onDidChange`).
   */
  mayHaveChanged(): void {
    for (const instance of this.#ports.running()) {
      const was = this.#given.get(keyOf(instance));
      const extension = this.#ports.extension(instance.repository);
      if (was === undefined || extension === undefined) continue;
      const settings = this.#now(extension, instance.role, instance.workspace);
      if (JSON.stringify(settings) === was) continue;
      this.#ports.publish(
        "settings.onDidChange",
        [settings as unknown as JsonValue],
        (subscription) =>
          subscription.repository === instance.repository &&
          subscription.role === instance.role &&
          subscription.workspace === instance.workspace,
      );
    }
  }
}
