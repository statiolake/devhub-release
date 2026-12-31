/**
 * An extension's settings as its parts are given them, and `settings.set`.
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import type { WorkspaceId } from "../../model/ids.js";
import { isJsonObject, sameJson } from "../../model/jsonValue.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import {
  type BrokerExtension,
  PART_CALL_TIMEOUT_MS,
} from "../../ipc/extensionBroker.js";
import { type RpcPeer, refused } from "../../ipc/extensionHost.js";
import {
  extensionPartSettings,
  extensionSettingKey,
  type PartSettingsWire,
  settingNotDeclared,
} from "../../model/extensions/extensionSettings.js";
import {
  type LayerValues,
  type SettingValue,
  settingRefusal,
  NO_VALUES,
} from "../../model/settingLayers.js";
import type { MemberServices } from "./subscriptions.js";
import type { PlacedPart } from "../../ipc/extensionBroker.js";
import { placedPartKey } from "./placedPart.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import type { BrokerServices, ServicesBroker } from "./services.js";
import type { BrokerEditor } from "./editor.js";

/** `#trees`' key for the person's tree (no Workspace id is empty). */
const PERSON_TREE = "";

export interface SettingsBroker
  extends Pick<MemberServices, "serve" | "publish"> {
  main(): RpcPeer;
  extension(repository: ExtensionKey): BrokerExtension | undefined;
  readonly workspaceOf: ServicesBroker["workspaceOf"];
  running(): Iterable<PlacedPart>;
  readonly setBufferSetting: BrokerEditor["setBufferSetting"];
  readonly treeChanged: BrokerServices["settingsChanged"];
}

export class BrokerSettings {
  readonly #ports: SettingsBroker;
  readonly #trees = new Map<string, SettingsTree>();
  #run: LayerValues = NO_VALUES;
  /** What each part was last given, as JSON, by `placedPartKey`. */
  readonly #given = new Map<string, string>();

  constructor(ports: SettingsBroker) {
    this.#ports = ports;
    ports.serve("settings.onDidChange", () => null);
    ports.serve("settings.set", async (caller, args) => {
      const [name, given, options] = args;
      const { manifest } = caller.extension;
      if (typeof name !== "string" || !Object.hasOwn(manifest.settings, name))
        throw refused(
          settingNotDeclared(name, manifest.name, manifest.settings),
        );
      const at = isJsonObject(options) ? (options as SettingsTree) : {};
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
      // Of the type the manifest declares, which is one of these.
      const value = (given ?? null) as SettingValue | null;
      if (file !== undefined) {
        if (typeof file !== "string") throw refused("file is a file's path");
        if (languageId !== undefined)
          throw refused(
            "a setting is set at a language or at a file, not both",
          );
        const workspaceId = ports.workspaceOf(caller);
        if (workspaceId === null)
          throw refused(
            "no Workspace's Editor has activated this part, so it has no file's buffer to set",
          );
        await ports.setBufferSetting(caller, workspaceId, file, key, value);
        return null;
      }
      await ports
        .main()
        .request(
          "broker/setSetting",
          { setting: [key, value, languageId ?? null] },
          PART_CALL_TIMEOUT_MS,
        );
      return null;
    });
  }

  workspaceTree(workspaceId: WorkspaceId, settings: SettingsTree): void {
    const before = this.#trees.get(workspaceId);
    this.#trees.set(workspaceId, settings);
    // Main tells a tree each time one is read; a part hears only a change, and
    // the first tree told changes nothing it was given.
    if (before !== undefined && !sameJson(before, settings))
      this.#ports.treeChanged(workspaceId, settings);
    this.mayHaveChanged();
  }

  personTree(settings: SettingsTree): void {
    this.#trees.set(PERSON_TREE, settings);
    this.mayHaveChanged();
  }

  runLayer(run: LayerValues): void {
    this.#run = run;
    this.mayHaveChanged();
  }

  /**
   * The tree is asked of main at every start: one told by notification may be
   * yet to come, or lost.
   */
  async give(
    extension: BrokerExtension,
    role: PartRole,
    workspaceId: WorkspaceId | null,
  ): Promise<PartSettingsWire> {
    const key = workspaceId ?? PERSON_TREE;
    const held = this.#trees.get(key);
    const tree = await this.#ports
      .main()
      .request("broker/settingsTree", { workspaceId }, PART_CALL_TIMEOUT_MS);
    // One told meanwhile is newer than the answer.
    if (this.#trees.get(key) === held) this.#trees.set(key, tree);
    return this.#now(extension, role, workspaceId);
  }

  #now(
    extension: BrokerExtension,
    role: PartRole,
    workspaceId: WorkspaceId | null,
  ): PartSettingsWire {
    const settings = extensionPartSettings(
      extension.manifest,
      this.#trees.get(workspaceId ?? PERSON_TREE) ?? {},
      this.#run,
    );
    this.#given.set(
      placedPartKey({ repository: extension.repository, role, workspaceId }),
      JSON.stringify(settings),
    );
    return settings;
  }

  /**
   * Each part that was given its settings, and would be given others now, is
   * told them.
   */
  mayHaveChanged(): void {
    for (const instance of this.#ports.running()) {
      const was = this.#given.get(placedPartKey(instance));
      const extension = this.#ports.extension(instance.repository);
      if (was === undefined || extension === undefined) continue;
      const settings = this.#now(
        extension,
        instance.role,
        instance.workspaceId,
      );
      if (JSON.stringify(settings) === was) continue;
      this.#ports.publish(
        "settings.onDidChange",
        [settings as unknown as JsonValue],
        (subscription) =>
          placedPartKey(subscription) === placedPartKey(instance),
      );
    }
  }
}
