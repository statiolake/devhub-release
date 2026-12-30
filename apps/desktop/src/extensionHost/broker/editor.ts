/**
 * A Workspace's `editor`, and the decorations and diagnostics, asked of its
 * Editor page (`docs/extensions.md`, "The Editor API").
 */

import type { ExtensionKey } from "../../model/page.js";
import type { WorkspaceId } from "../../model/ids.js";
import type {
  Decoration,
  Diagnostic,
} from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { type RpcPeer, refused } from "../../ipc/extensionHost.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import { read } from "./access.js";
import type { PartFiles } from "./partFiles.js";
import type { MemberServices } from "./subscriptions.js";
import type {
  BrokerNotifications,
  EditorMarksParams,
  WorkspaceExtension,
} from "../../ipc/extensionBroker.js";
import type { SettingValue } from "../../model/settingLayers.js";
import { ofWorkspace } from "./subscriptions.js";

const PAGE_TIMEOUT_MS = 30_000;

export interface EditorBroker
  extends Pick<MemberServices, "serve" | "publish" | "subscriptionsOf"> {
  page(workspace: WorkspaceId): RpcPeer | undefined;
  readonly files: PartFiles;
  main(
    caller: Caller,
    member: ApiMemberName,
    args: readonly JsonValue[],
  ): Promise<JsonValue>;
}

type Kept = Omit<EditorMarksParams<never>, "items"> & {
  readonly workspace: WorkspaceId;
} & Marks;

type Marks =
  | { readonly kind: "decorations"; readonly items: readonly Decoration[] }
  | { readonly kind: "diagnostics"; readonly items: readonly Diagnostic[] };

function notOpen(workspace: WorkspaceId, so: string): Error {
  return refused(`the Editor of ${workspace} is not open, so ${so}`);
}

export class BrokerEditor {
  readonly #broker: EditorBroker;
  /**
   * Decorations and diagnostics as last set, for an Editor page that attaches
   * later, by `#marks`' key.
   */
  readonly #kept = new Map<string, Kept>();
  /** Whose each list buffer is, by the broker's id for it. */
  readonly #lists = new Map<string, WorkspaceExtension>();
  #nextList = 1;

  constructor(broker: EditorBroker) {
    this.#broker = broker;
    broker.serve("workspace.editor.open", (caller, args) =>
      this.#open(caller, args),
    );
    broker.serve("workspace.editor.documents", (caller, args) =>
      this.#documents(caller, args),
    );
    broker.serve("workspace.editor.read", (caller, args) =>
      this.#read(caller, args),
    );
    broker.serve("workspace.editor.edit", (caller, args) =>
      this.#edit(caller, args),
    );
    broker.serve("workspace.editor.onDidChange", () => null);
    broker.serve("decorations.set", (caller, args) =>
      this.#marks(caller, "decorations", args),
    );
    broker.serve("diagnostics.set", (caller, args) =>
      this.#marks(caller, "diagnostics", args),
    );
    broker.serve("workspace.editor.listBuffer", (caller, args) =>
      this.#listBuffer(caller, args),
    );
    broker.serve("listBuffer.append", async (caller, args) => {
      const { page, id } = this.#list(caller, args[0]);
      await page.request(
        "editor/listAppend",
        { id, text: read.text(args[1], "the text") },
        PAGE_TIMEOUT_MS,
      );
      return null;
    });
    broker.serve("listBuffer.close", async (caller, args) => {
      const { page, id } = this.#list(caller, args[0]);
      this.#lists.delete(id);
      await page.request("editor/listClose", { id }, PAGE_TIMEOUT_MS);
      return null;
    });
  }

  /** `settings.set` at a file; `key` is the setting's whole name. */
  async setBufferSetting(
    caller: Caller,
    workspace: WorkspaceId,
    file: string,
    key: string,
    value: SettingValue | null,
  ): Promise<void> {
    const machine = await this.#broker.files.inward(caller, workspace, file);
    const page = this.#broker.page(workspace);
    if (page === undefined)
      throw refused(
        `${workspace} has no Editor page, so ${machine} has no buffer to set ${key} in`,
      );
    await page.request(
      "editor/setBufferSetting",
      { file: machine, key, value },
      PAGE_TIMEOUT_MS,
    );
  }

  pageAttached(workspace: WorkspaceId, page: RpcPeer): void {
    for (const kept of this.#kept.values()) {
      if (kept.workspace === workspace) this.#send(page, kept);
    }
    page.on("editor/changed", (change) => {
      void this.#changed(workspace, change);
    });
  }

  extensionGone(repository: ExtensionKey): void {
    for (const [key, kept] of this.#kept) {
      if (kept.repository !== repository) continue;
      this.#kept.delete(key);
      const page = this.#broker.page(kept.workspace);
      if (page !== undefined) this.#send(page, { ...kept, items: [] });
    }
    for (const [id, one] of this.#lists) {
      if (one.repository === repository) this.#lists.delete(id);
    }
  }

  // ---- the members -----------------------------------------------------------------

  async #named(caller: Caller, args: readonly JsonValue[]) {
    const workspace = read.workspace(args[0]);
    const file = await this.#broker.files.inward(
      caller,
      workspace,
      read.text(args[1], "the file"),
    );
    return { workspace, file };
  }

  async #open(caller: Caller, args: readonly JsonValue[]): Promise<JsonValue> {
    const member = "workspace.editor.open";
    const { workspace, file } = await this.#named(caller, args);
    return this.#broker.main(caller, member, [
      workspace,
      file,
      ...args.slice(2),
    ]);
  }

  async #documents(
    caller: Caller,
    args: readonly JsonValue[],
  ): Promise<JsonValue> {
    const workspace = read.workspace(args[0]);
    const page = this.#broker.page(workspace);
    if (page === undefined) return [];
    const { documents } = await page.request(
      "editor/documents",
      null,
      PAGE_TIMEOUT_MS,
    );
    const named = await this.#broker.files.outward(
      caller.role,
      workspace,
      documents.map((one) => one.file),
    );
    const out: JsonValue[] = [];
    documents.forEach((one, index) => {
      const file = named[index];
      if (file !== null && file !== undefined) out.push({ ...one, file });
    });
    return out;
  }

  async #read(caller: Caller, args: readonly JsonValue[]): Promise<JsonValue> {
    const { workspace, file } = await this.#named(caller, args);
    const page = this.#broker.page(workspace);
    if (page !== undefined) {
      const { buffer } = await page.request(
        "editor/read",
        { file },
        PAGE_TIMEOUT_MS,
      );
      if (buffer !== null) return buffer;
    }
    // No buffer: main reads the file, where it really is.
    return this.#broker.main(caller, "workspace.editor.read", args);
  }

  async #edit(caller: Caller, args: readonly JsonValue[]): Promise<JsonValue> {
    const workspace = read.workspace(args[0]);
    const asked = read.text(args[1], "the file");
    const file = await this.#broker.files.inward(caller, workspace, asked);
    const edits = read.items("workspace.editor.edit", "edits", args);
    const version = read.options(args[3])["version"];
    if (typeof version !== "number") {
      throw refused("editor.edit needs the version it was made for");
    }
    const page = this.#broker.page(workspace);
    if (page === undefined) {
      throw notOpen(workspace, `${asked} has no buffer to edit`);
    }
    await page.request(
      "editor/edit",
      { file, edits, version },
      PAGE_TIMEOUT_MS,
    );
    return null;
  }

  async #marks(
    caller: Caller,
    kind: "decorations" | "diagnostics",
    args: readonly JsonValue[],
  ): Promise<JsonValue> {
    const workspace = read.workspace(args[0]);
    const name = read.text(
      args[1],
      kind === "decorations" ? "the namespace" : "the source",
    );
    const file = await this.#broker.files.inward(
      caller,
      workspace,
      read.text(args[2], "the file"),
    );
    const marks: Marks =
      kind === "decorations"
        ? { kind, items: read.items("decorations.set", kind, args) }
        : { kind, items: read.items("diagnostics.set", kind, args) };
    const kept: Kept = {
      workspace,
      repository: caller.extension.repository,
      name,
      file,
      ...marks,
    };
    const key = [workspace, kept.repository, kind, name, file].join("\u0000");
    if (marks.items.length === 0) this.#kept.delete(key);
    else this.#kept.set(key, kept);
    const page = this.#broker.page(workspace);
    if (page !== undefined) this.#send(page, kept);
    return null;
  }

  #send(page: RpcPeer, kept: Kept): void {
    const params = {
      repository: kept.repository,
      name: kept.name,
      file: kept.file,
    };
    if (kept.kind === "decorations")
      page.notify("editor/decorations", { ...params, items: kept.items });
    else page.notify("editor/diagnostics", { ...params, items: kept.items });
  }

  async #listBuffer(
    caller: Caller,
    args: readonly JsonValue[],
  ): Promise<JsonValue> {
    const workspace = read.workspace(args[0]);
    const title = read.text(args[1], "the title");
    const body = read.text(args[2], "the text");
    const o = read.options(args[3]);
    const page = this.#broker.page(workspace);
    if (page === undefined) {
      throw notOpen(
        workspace,
        `the list buffer "${title}" cannot be shown: show its Editor first`,
      );
    }
    const id = `list-${String(this.#nextList++)}`;
    await page.request(
      "editor/listBuffer",
      {
        id,
        title,
        text: body,
        ...(typeof o["language"] === "string"
          ? { language: o["language"] }
          : {}),
        ...(o["follow"] === true ? { follow: true } : {}),
      },
      PAGE_TIMEOUT_MS,
    );
    this.#lists.set(id, {
      workspace,
      repository: caller.extension.repository,
    });
    return id;
  }

  #list(
    caller: Caller,
    value: JsonValue | undefined,
  ): { readonly page: RpcPeer; readonly id: string } {
    const id = read.text(value, "the list buffer");
    const one = this.#lists.get(id);
    if (one === undefined || one.repository !== caller.extension.repository) {
      throw refused(`${id} is not a list buffer of this extension`);
    }
    const page = this.#broker.page(one.workspace);
    if (page === undefined) {
      this.#lists.delete(id);
      throw refused(`${id} went with its Editor page`);
    }
    return { page, id };
  }

  async #changed(
    workspace: WorkspaceId,
    change: BrokerNotifications["editor/changed"],
  ): Promise<void> {
    const subscribers = this.#broker.subscriptionsOf(
      "workspace.editor.onDidChange",
      ofWorkspace(workspace),
    );
    for (const subscriber of subscribers) {
      let file: string | null | undefined;
      try {
        [file] = await this.#broker.files.outward(subscriber.role, workspace, [
          change.file,
        ]);
      } catch {
        continue;
      }
      if (file === null || file === undefined) continue;
      this.#broker.publish(
        "workspace.editor.onDidChange",
        [{ ...change, file } as unknown as JsonValue],
        (s) => s === subscriber,
      );
    }
  }
}
