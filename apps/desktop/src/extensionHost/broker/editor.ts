/**
 * A Workspace's `editor` (`docs/extensions.md`, "The API"): the broker asks
 * the Workspace's Editor page over its port (`editor/*`), naming files as the
 * machine does; `open` is main's, which shows the page too.
 *
 * - **Which files.** Every file a part names, and every one it is told of,
 *   goes through `PartFiles`: one beyond the part's reach is refused going in
 *   and left out coming back, and one within it is named in the place it is
 *   going to.
 * - **No Editor page** (the hosts are up before it): `documents`
 *   is empty, `read` is the disk's (main), and `edit` and `listBuffer` are
 *   refused in words. Decorations and diagnostics are kept here and given
 *   to each Editor page of the Workspace as it attaches, so a reload or a
 *   page made later shows them; an extension configured away has its own
 *   cleared.
 * - **List buffers** are the broker's ids, each its extension's and its
 *   Workspace's: another extension's id is refused.
 */

import type {
  Decoration,
  Diagnostic,
  TextEdit,
} from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { RpcPeer } from "../../ipc/extensionHost.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import { read, refused, type Caller, type Service } from "./access.js";
import type { PartFiles } from "./partFiles.js";
import type { Subscriptions } from "./subscriptions.js";
import { workspaceIn } from "./services.js";

/** How long the Editor page may take to answer. */
const PAGE_TIMEOUT_MS = 30_000;

/** What the Editor's members need of the broker. */
export interface EditorBroker
  extends Pick<Subscriptions, "publish" | "subscriptionsOf"> {
  serve(member: ApiMemberName, service: Service): void;
  authorize(caller: Caller, member: ApiMemberName): void;
  /** The Workspace's Editor page, when one is attached. */
  page(workspace: string): RpcPeer | undefined;
  readonly files: PartFiles;
  /** Main answers `member` for `caller` (`ext/service`). */
  main(
    caller: Caller,
    member: ApiMemberName,
    args: readonly JsonValue[],
  ): Promise<JsonValue>;
}

/** One kept set of an extension's marks of a file. */
type Kept = {
  readonly workspace: string;
  readonly extension: string;
  readonly name: string;
  readonly file: string;
} & Marks;

type Marks =
  | { readonly kind: "decorations"; readonly items: readonly Decoration[] }
  | { readonly kind: "diagnostics"; readonly items: readonly Diagnostic[] };

export class BrokerEditor {
  readonly #broker: EditorBroker;
  /** Decorations and diagnostics as last set, by `keyOf`. */
  readonly #kept = new Map<string, Kept>();
  /** List buffers: the broker's id to its extension and Workspace. */
  readonly #lists = new Map<
    string,
    { readonly workspace: string; readonly extension: string }
  >();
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
    broker.serve("workspace.editor.onDidChange", (caller, args) => {
      workspaceIn(broker, caller, "workspace.editor.onDidChange", args);
      return null;
    });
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

  /**
   * `settings.set` at a file: the extension's setting `key` (in full)
   * as that file's buffer's own value in `workspace`'s Editor page
   * (`null` drops it); refused without an Editor page.
   */
  async setBufferSetting(
    caller: Caller,
    workspace: string,
    file: string,
    key: string,
    value: boolean | number | string | null,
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

  /** An Editor page of `workspace` attached: what is kept for it, drawn there. */
  pageAttached(workspace: string, page: RpcPeer): void {
    for (const kept of this.#kept.values()) {
      if (kept.workspace === workspace) this.#send(page, kept);
    }
    page.on("editor/changed", (change) => {
      void this.#changed(workspace, change);
    });
  }

  /** An extension configured away: its decorations and diagnostics cleared, its lists forgotten. */
  extensionGone(extension: string): void {
    for (const [key, kept] of this.#kept) {
      if (kept.extension !== extension) continue;
      this.#kept.delete(key);
      const page = this.#broker.page(kept.workspace);
      if (page !== undefined) this.#send(page, { ...kept, items: [] });
    }
    for (const [id, one] of this.#lists) {
      if (one.extension === extension) this.#lists.delete(id);
    }
  }

  // ---- the members -----------------------------------------------------------------

  async #open(caller: Caller, args: readonly JsonValue[]): Promise<JsonValue> {
    const member = "workspace.editor.open";
    const workspace = workspaceIn(this.#broker, caller, member, args);
    const file = await this.#broker.files.inward(
      caller,
      workspace,
      read.text(args[1], "the file"),
    );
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
    const workspace = workspaceIn(
      this.#broker,
      caller,
      "workspace.editor.documents",
      args,
    );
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
    const workspace = workspaceIn(
      this.#broker,
      caller,
      "workspace.editor.read",
      args,
    );
    const file = await this.#broker.files.inward(
      caller,
      workspace,
      read.text(args[1], "the file"),
    );
    const page = this.#broker.page(workspace);
    if (page !== undefined) {
      const { buffer } = await page.request(
        "editor/read",
        { file },
        PAGE_TIMEOUT_MS,
      );
      if (buffer !== null) return buffer;
    }
    // No buffer: the file on the machine, read by main where it really is.
    return this.#broker.main(caller, "workspace.editor.read", args);
  }

  async #edit(caller: Caller, args: readonly JsonValue[]): Promise<JsonValue> {
    const workspace = workspaceIn(
      this.#broker,
      caller,
      "workspace.editor.edit",
      args,
    );
    const asked = read.text(args[1], "the file");
    const file = await this.#broker.files.inward(caller, workspace, asked);
    const edits = read.items("workspace.editor.edit", "edits", args);
    const version = read.options(args[3])["version"];
    if (typeof version !== "number") {
      throw refused("editor.edit needs the version it was made for");
    }
    const page = this.#broker.page(workspace);
    if (page === undefined) {
      throw refused(
        `the Editor of ${workspace} is not open, so ${asked} has no buffer to edit`,
      );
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
    const member = `${kind}.set` as const;
    const workspace = workspaceIn(this.#broker, caller, member, args);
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
      extension: caller.extension.repository,
      name,
      file,
      ...marks,
    };
    const key = [workspace, kept.extension, kind, name, file].join("\u0000");
    if (marks.items.length === 0) this.#kept.delete(key);
    else this.#kept.set(key, kept);
    const page = this.#broker.page(workspace);
    if (page !== undefined) this.#send(page, kept);
    return null;
  }

  #send(page: RpcPeer, kept: Kept): void {
    const params = {
      extension: kept.extension,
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
    const workspace = workspaceIn(
      this.#broker,
      caller,
      "workspace.editor.listBuffer",
      args,
    );
    const title = read.text(args[1], "the title");
    const body = read.text(args[2], "the text");
    const o = read.options(args[3]);
    const page = this.#broker.page(workspace);
    if (page === undefined) {
      throw refused(
        `the Editor of ${workspace} is not open, so the list buffer "${title}" cannot be shown: show its Editor first`,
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
      extension: caller.extension.repository,
    });
    return id;
  }

  /** A list buffer of the caller's extension, on its Workspace's Editor page. */
  #list(
    caller: Caller,
    value: JsonValue | undefined,
  ): { readonly page: RpcPeer; readonly id: string } {
    const id = read.text(value, "the list buffer");
    const one = this.#lists.get(id);
    if (one === undefined || one.extension !== caller.extension.repository) {
      throw refused(`${id} is not a list buffer of this extension`);
    }
    const page = this.#broker.page(one.workspace);
    if (page === undefined) {
      this.#lists.delete(id);
      throw refused(`${id} went with its Editor page`);
    }
    return { page, id };
  }

  /** A buffer changed: told to each subscriber of its Workspace, in its place. */
  async #changed(
    workspace: string,
    change: {
      readonly file: string;
      readonly version: number;
      readonly changes: readonly TextEdit[];
    },
  ): Promise<void> {
    const subscribers = this.#broker.subscriptionsOf(
      "workspace.editor.onDidChange",
      (s) => s.args[0] === workspace,
    );
    for (const subscriber of subscribers) {
      let file: string | null | undefined;
      try {
        [file] = await this.#broker.files.outward(subscriber.role, workspace, [
          change.file,
        ]);
      } catch {
        // A Workspace main no longer knows: nothing to tell.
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
